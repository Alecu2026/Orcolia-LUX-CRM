import "server-only";
import type { Document, ObjectId } from "mongodb";
import { mergeMsgs, isStaleUplink, parseMessage, volumeOf, type IntegrationMsg } from "../integration";
import { nameKey, uplinkVia } from "../integration-uplink";
import type { LorawanRow } from "../lorawan";
import { col } from "../mongo-raw";
import { isPrimaryInstance, peerStates, publishState } from "../cluster";
import { trackCounters } from "./counters";
import { existingUplinks, trackOf, trackUplinks, type Channel, type UplinkTrack } from "./uplinks";
import { recordGateways } from "./gateways";
import { applyLorawanFromIntegration, lorawanMatcher, type PlanOutcome } from "./lorawan";

/**
 * INTEGRARE — primirea mesajelor de contor direct de la rețeaua LoRaWAN / antene, FĂRĂ să se piardă niciunul.
 *
 *  1. `accept`: mesajele validate se salvează DURABIL într-o „cutie de intrare” (colecția `integration_inbox`, scriere cu jurnal) și abia APOI se răspunde „primit”.
 *     Dacă salvarea eșuează, nu se răspunde cu succes ⇒ expeditorul reîncearcă. Dacă cutia e prea plină, se răspunde 503 + Retry-After (presiune înapoi, nu pierdere).
 *  2. Un proces de fundal (pornit din instrumentation.ts) golește cutia în pachete: îmbină mesajele aceluiași contor în ordinea sosirii; cele cu volum devin citirea lunii
 *     (aceleași reguli ca extragerea LoRaWAN zilnică: lib/services/lorawan.ts) și abia apoi se șterg din cutie.
 *  3. Aplicarea e IDEMPOTENTĂ (aceeași citire nu se rescrie, un mesaj mai vechi decât cel aplicat nu dă indexul înapoi): dacă serverul cade între aplicare și ștergere,
 *     mesajele se aplică din nou la repornire fără efecte duble. Ce nu se poate aplica (eroare de date) merge în `integration_dead`, nu blochează restul.
 *     Eroare de bază de date ⇒ pauză cu întârziere crescătoare, mesajele rămân în cutie.
 *  4. Un contor care NU e (încă) în CRM — de ex. nu e în 1C — se primește și se prelucrează la fel, cu tot cu volum: ultimul volum se ține pe contor în `integration_seen` (`pend: true`), iar când contorul
 *     primește plătitor în CRM (apare în 1C), volumul se aplică singur ca citire (`applyPending`, în fiecare minut). Nu se ignoră și nu se refuză nimic.
 *  5. Tot ce nu se poate prelucra deloc (alt format, mesaj fără numele contorului, uplink doar cu impulsuri) se PĂSTREAZĂ în `integration_raw`, cu motivul, și se poate relua.
 */
export const INBOX = process.env.INTEGRATION_INBOX_COLLECTION || "integration_inbox";
export const DEAD = process.env.INTEGRATION_DEAD_COLLECTION || "integration_dead";
/** tot ce nu se potrivește cu formatul de contor (sau contorul nu se cunoaște), păstrat pentru procesare ulterioară */
export const RAW = process.env.INTEGRATION_RAW_COLLECTION || "integration_raw";
const RAW_MAX_CHARS = 256 * 1024;
/** evidența contoarelor care au trimis date prin integrare: { _id: număr contor, n: câte mesaje, last: ultimul moment, name, eui, ultimele valori } */
export const SEEN = process.env.INTEGRATION_SEEN_COLLECTION || "integration_seen";
const MAX_INBOX = Number(process.env.INTEGRATION_MAX_INBOX) > 0 ? Number(process.env.INTEGRATION_MAX_INBOX) : 500_000;
/** câte zile se păstrează datele care nu s-au putut aplica (90) și uplink-urile doar cu impulsuri (30: pot fi multe, la fiecare transmisie) */
const RAW_DAYS = Number(process.env.INTEGRATION_RAW_DAYS) > 0 ? Number(process.env.INTEGRATION_RAW_DAYS) : 90;
const NOVOL_DAYS = Number(process.env.INTEGRATION_NOVOL_DAYS) > 0 ? Number(process.env.INTEGRATION_NOVOL_DAYS) : 30;
const BATCH = 1000;
const IDLE_MS = 250;

/** Motivele păstrării (aceleași texte în listă și în filtrul paginii). */
/** mesaje păstrate înainte ca contoarele necunoscute să fie prelucrate direct; se mută singure la prelucrare */
export const REASON_UNKNOWN = "contor necunoscut (numărul nu există în CRM printre contoarele active)";
export const REASON_REMOVED = "contor scos din uz în CRM";
/** mesaj fără numele contorului, cu un devEUI încă necunoscut: se reia când devEUI-ul e învățat dintr-un mesaj cu nume */
export const REASON_NOID = "contor neidentificat (mesajul nu are numele contorului, iar devEUI-ul nu e cunoscut încă)";
export const REASON_NOVOL = "uplink fără volum (doar impulsuri): CRM-ul nu are calibrarea contorului";
/** motivele care se pot rezolva singure (apare contorul în CRM): doar acestea se reiau automat, în fiecare minut */
const AUTO_RETRY = [REASON_UNKNOWN, REASON_REMOVED, REASON_NOID, REASON_NOVOL];

type InboxDoc = { _id: ObjectId; id: string; at: number; m: IntegrationMsg };
type Ev = { at: number; id: string; name: string; status: string };
type Totals = { rxMqtt: number; rxHttp: number; duplicates: number; received: number; rejected: number; kept: number; processed: number; saved: number; unchanged: number; noVolume: number; skipped: number; dead: number; busy: number };
type State = {
  started: boolean; running: boolean; reprocessing: boolean; sweeping: boolean; timer: ReturnType<typeof setTimeout> | null; failDelay: number; lastError: string | null;
  t: Totals; sec: Map<number, { rx: number; ok: number; m: number; h: number }>; events: Ev[]; lastBatch: { n: number; ms: number; at: number } | null; batchMs: number[];
  depth: { at: number; n: number }; indexed: boolean;
};
const g = globalThis as unknown as { __integ?: State };
function st(): State {
  return (g.__integ ??= {
    started: false, running: false, reprocessing: false, sweeping: false, timer: null, failDelay: 0, lastError: null,
    t: { rxMqtt: 0, rxHttp: 0, duplicates: 0, received: 0, rejected: 0, kept: 0, processed: 0, saved: 0, unchanged: 0, noVolume: 0, skipped: 0, dead: 0, busy: 0 },
    sec: new Map(), events: [], lastBatch: null, batchMs: [], depth: { at: 0, n: 0 }, indexed: false,
  });
}
const bucket = (s: State, now: number) => {
  const k = Math.floor(now / 1000);
  let b = s.sec.get(k);
  if (!b) {
    b = { rx: 0, ok: 0, m: 0, h: 0 };
    s.sec.set(k, b);
    if (s.sec.size > 180) for (const x of s.sec.keys()) if (x < k - 150) s.sec.delete(x);
  }
  return b;
};
const pushEv = (s: State, e: Ev) => {
  s.events.push(e);
  if (s.events.length > 100) s.events.splice(0, s.events.length - 100);
};

/* ───────── identificarea contorului: numărul din nume (potrivit cu contoarele din CRM), sau devEUI-ul învățat ───────── */
type Kind = "found" | "unmatched" | "removed" | "placeholder";
type Resolver = { kindOf: (n: string) => Kind; byEui: (e: string) => string | null; payerOf: (n: string) => string | null };
const rg = globalThis as unknown as { __integEui?: { at: number; map: Map<string, string> | null; loading: Promise<void> | null } };
const EUI_TTL_MS = 60_000;
/** devEUI → număr de contor, din evidența contoarelor (`integration_seen`): uplink-urile au și nume, și devEUI, deci evenimentele fără nume se potrivesc după devEUI. */
async function euiMap(): Promise<Map<string, string>> {
  const r = (rg.__integEui ??= { at: 0, map: null, loading: null });
  if ((!r.map || Date.now() - r.at > EUI_TTL_MS) && !r.loading) {
    r.loading = (async () => {
      const m = new Map<string, string>();
      for await (const d of (await col<Document>(SEEN)).find({ eui: { $type: "string" } }, { projection: { eui: 1 } }).batchSize(5000)) m.set(String(d.eui), String(d._id));
      // ce s-a învățat între timp (încă nescris) rămâne
      if (r.map) for (const [k, v] of r.map) if (!m.has(k)) m.set(k, v);
      r.map = m;
      r.at = Date.now();
    })().finally(() => { r.loading = null; });
    r.loading.catch(() => undefined);
  }
  if (!r.map) await r.loading;
  return r.map ?? new Map();
}
const learnEui = (eui: string, n: string) => rg.__integEui?.map?.set(eui, n);

async function resolver(): Promise<Resolver> {
  const [classify, eui] = await Promise.all([lorawanMatcher(), euiMap()]);
  const now = new Date();
  const memo = new Map<string, ReturnType<typeof classify>>();
  const cl = (n: string) => {
    let c = memo.get(n);
    if (!c) memo.set(n, (c = classify({ name: n, volume: 1, ts: now })));
    return c;
  };
  return {
    kindOf: (n) => cl(n).kind,
    byEui: (e) => eui.get(e) ?? null,
    payerOf: (n) => { const c = cl(n); return c.kind === "found" ? c.hits[0]?.name ?? null : null; },
  };
}

/** Numărul de contor al unui mesaj: din nume (fără „S”), altfel după devEUI. null = fără identificare. */
const numberOf = (msg: IntegrationMsg, r: Resolver): string | null => msg.nameKey ?? (msg.eui ? r.byEui(msg.eui) : null);

/**
 * Răspunsul primirii: `accepted` = mesaje primite ȘI SALVATE (toate cele din cerere: expeditorul poate trece la următorul), `applied` = câte merg acum la aplicare pe contoare (contor cunoscut),
 * `kept` = câte au rămas păstrate pentru procesare ulterioară (contor necunoscut, alt format…; se reiau singure). Un mesaj păstrat NU e refuzat: e salvat, deci `accepted` îl cuprinde.
 * `duplicates` = uplink-uri primite deja (pe celălalt canal, MQTT sau HTTP, sau reîncercate): se salvează în evidența canalelor, dar nu se prelucrează a doua oară.
 */
export type AcceptResult = { received: number; accepted: number; applied: number; kept: number; duplicates?: number; reasons?: string[] };
export class BusyError extends Error {
  constructor(public retryAfter: number) { super("cutia de intrare e plină"); }
}

async function depth(): Promise<number> {
  const s = st(), now = Date.now();
  if (now - s.depth.at < 1000) return s.depth.n;
  const n = await (await col(INBOX)).estimatedDocumentCount();
  s.depth = { at: now, n };
  return n;
}

type Kept = { at: number; reason: string; raw: unknown; truncated?: true; exp: Date };
/** Un element păstrat pentru procesare ulterioară: conținutul original (tăiat dacă e foarte mare), motivul și data după care se șterge singur. */
function keptDoc(raw: unknown, reason: string, at: number): Kept {
  let body: unknown = raw;
  let truncated = false;
  try {
    const t = typeof raw === "string" ? raw : JSON.stringify(raw);
    if (t !== undefined && t.length > RAW_MAX_CHARS) { body = t.slice(0, RAW_MAX_CHARS); truncated = true; }
  } catch {
    body = String(raw).slice(0, RAW_MAX_CHARS);
    truncated = true;
  }
  const exp = new Date(at + (reason === REASON_NOVOL ? NOVOL_DAYS : RAW_DAYS) * 86_400_000);
  return { at, reason, raw: body, ...(truncated ? { truncated: true as const } : {}), exp };
}

/**
 * Clasifică mesajele: tot ce are numărul contorului merge în cutia de intrare — contor cunoscut SAU NU (cel necunoscut își ține volumul în așteptare până primește plătitor), cu volum sau fără
 * (cadrele fără volum — configurare, doar impulsuri — intră în evidența contorului: ultimele valori, antenă, semnal). În lista păstrată rămâne doar ce nu se poate lega de niciun contor:
 * mesaj fără numele contorului și cu un devEUI încă necunoscut (se reia singur când devEUI-ul e învățat) sau într-un format necunoscut (vezi accept).
 */
function route(items: { raw: unknown; msg: IntegrationMsg }[], r: Resolver, now: number): { docs: { id: string; at: number; m: IntegrationMsg }[]; kept: Kept[] } {
  const docs: { id: string; at: number; m: IntegrationMsg }[] = [];
  const kept: Kept[] = [];
  for (const { msg, raw } of items) {
    const n = numberOf(msg, r);
    if (msg.eui && msg.nameKey) learnEui(msg.eui, msg.nameKey);
    if (!n) { kept.push(keptDoc(raw, REASON_NOID, now)); continue; }
    // orice mesaj cu numărul contorului se prelucrează și NU rămâne în lista păstrată: volumul, impulsurile, antena și semnalul se țin la zi pe contor (integration_seen)
    docs.push({ id: n, at: now, m: { ...msg, id: n } });
  }
  return { docs, kept };
}

/**
 * Salvează DURABIL tot ce a primit. Mesajele valide merg în cutia de intrare (se aplică pe contoare); orice altceva (alt format, contor necunoscut, text) se păstrează
 * în `integration_raw`, cu motivul, pentru procesare ulterioară — nu se refuză. Aruncă (⇒ fără răspuns de succes) doar dacă salvarea eșuează sau cutia e plină.
 */
export async function accept(items: unknown[], channel: Channel | null = null): Promise<AcceptResult> {
  const s = st();
  const now = Date.now();
  const b = bucket(s, now);
  s.t.received += items.length;
  b.rx += items.length;
  // pe canale (MQTT / HTTP), pentru graficele pe secundă: canalul impus de rută / antet, altfel cel din format (HTTP = integrarea ChirpStack cu base64 / objectJSON)
  let nHttp = 0;
  for (const it of items) if ((channel ?? (typeof it === "object" && it !== null && !Array.isArray(it) ? uplinkVia(it as Record<string, unknown>) : "mqtt")) === "http") nHttp++;
  b.h += nHttp;
  b.m += items.length - nHttp;
  s.t.rxHttp += nHttp;
  s.t.rxMqtt += items.length - nHttp;
  const invalid: Kept[] = [];
  const parsed: { msg: IntegrationMsg; raw: unknown }[] = [];
  for (const it of items) {
    const p = parseMessage(it, now);
    if (p.ok) parsed.push({ msg: p.msg, raw: it });
    else invalid.push(keptDoc(it, p.error, now));
  }
  // canalul (MQTT / HTTP) și dublurile: același uplink (devEUI + fCnt + fPort + payload) primit pe celălalt canal sau reîncercat se prelucrează O SINGURĂ DATĂ; evidența lui pe canale se ține oricum
  const tracked: UplinkTrack[] = [];
  const keyOf = new Map<{ msg: IntegrationMsg; raw: unknown }, string>();
  for (const p of parsed) {
    const tr = trackOf(p.msg, p.raw, channel);
    if (tr) { tracked.push(tr); keyOf.set(p, tr.key); }
  }
  const already = await existingUplinks([...new Set(tracked.map((x) => x.key))]);
  const inRequest = new Set<string>();
  let duplicates = 0;
  const fresh = parsed.filter((p) => {
    const k = keyOf.get(p);
    if (!k) return true;
    if (already.has(k) || inRequest.has(k)) { duplicates++; return false; }
    inRequest.add(k);
    return true;
  });
  const routed = fresh.length ? route(fresh, await resolver(), now) : { docs: [], kept: [] };
  const docs = routed.docs;
  const kept = [...invalid, ...routed.kept];
  if (docs.length || kept.length) {
    if (docs.length && (await depth()) + docs.length > MAX_INBOX) {
      s.t.busy++;
      throw new BusyError(Math.min(30, 2 + Math.floor((await depth()) / 20_000)));
    }
    const wc = { w: 1 as const, j: true };
    if (docs.length) {
      const inbox = await col<Document>(INBOX);
      for (let i = 0; i < docs.length; i += 1000) await inbox.insertMany(docs.slice(i, i + 1000) as never, { ordered: false, writeConcern: wc });
      s.depth.n += docs.length;
    }
    if (kept.length) {
      const raw = await col<Document>(RAW);
      for (let i = 0; i < kept.length; i += 1000) await raw.insertMany(kept.slice(i, i + 1000).map((k) => ({ ...k, createdAt: new Date(now) })) as never, { ordered: false, writeConcern: wc });
      s.t.kept += kept.length;
    }
    if (docs.length) kick();
  }
  // evidența pe canale (abia după ce mesajele sunt salvate: o dublură nu trebuie să dispară dacă salvarea a eșuat) și numerele de pe mesaje (verificarea continuității)
  await trackUplinks(tracked, now);
  await trackCounters(items, now);
  s.t.duplicates += duplicates;
  const keptOnly = kept.filter((k) => k.reason !== REASON_NOVOL).length;
  s.t.rejected += keptOnly;
  b.ok += docs.length;
  for (const d of docs.slice(0, 20)) pushEv(s, { at: now, id: d.id, name: d.m.name ?? d.id, status: "primit" });
  for (const k of kept.filter((x) => x.reason !== REASON_NOVOL).slice(0, 5)) pushEv(s, { at: now, id: "", name: k.reason.slice(0, 60), status: "păstrat" });
  publish();
  const reasons = [...new Set(kept.map((k) => k.reason))].slice(0, 5);
  return { received: items.length, accepted: items.length, applied: docs.length, kept: keptOnly, ...(duplicates ? { duplicates } : {}), ...(reasons.length ? { reasons } : {}) };
}

/**
 * Reia din `integration_raw` ce se poate aplica acum (de ex. după ce a apărut contorul în CRM sau am adaptat formatul): ce trece validarea și are acum un contor cunoscut
 * merge în cutia de intrare și se șterge din păstrare; restul rămâne. Parcurge pagină cu pagină (nu doar primele mesaje: cele de la contoare necunoscute rămân în față și nu au voie
 * să blocheze restul). `onlyReasons` = doar acele motive (reluarea automată: doar contoarele necunoscute). O singură rulare pe moment.
 */
const PAGE = 2000;
export async function reprocessKept(maxScan = 200_000, onlyReasons: string[] | null = null): Promise<{ moved: number; remaining: number }> {
  const s = st();
  const raw = await col<Document>(RAW);
  if (s.reprocessing) return { moved: 0, remaining: await raw.estimatedDocumentCount() };
  s.reprocessing = true;
  let moved = 0;
  try {
    const now = Date.now();
    const r = await resolver();
    const inbox = await col<Document>(INBOX);
    let after: unknown = null, scanned = 0;
    const base: Document = onlyReasons ? { reason: { $in: onlyReasons } } : {};
    while (scanned < maxScan) {
      const page = await raw.find(after ? { ...base, _id: { $gt: after } as never } : base).sort({ _id: 1 }).limit(PAGE).toArray();
      if (!page.length) break;
      after = page[page.length - 1]._id;
      scanned += page.length;
      const moveIds: unknown[] = [];
      const docs: { id: string; at: number; m: IntegrationMsg }[] = [];
      for (const k of page) {
        const p = parseMessage(k.raw, now);
        if (!p.ok) continue;
        const n = numberOf(p.msg, r);
        if (!n) continue;
        docs.push({ id: n, at: now, m: { ...p.msg, id: n } });
        moveIds.push(k._id);
      }
      if (docs.length) {
        await inbox.insertMany(docs as never, { ordered: false, writeConcern: { w: 1, j: true } });
        await raw.deleteMany({ _id: { $in: moveIds } as never });
        s.depth.n += docs.length;
        moved += docs.length;
        kick();
      }
    }
  } finally {
    s.reprocessing = false;
  }
  return { moved, remaining: await raw.estimatedDocumentCount() };
}

/**
 * Volumele în așteptare: contoarele care au trimis date, dar nu erau încă în CRM (nu aveau plătitor). Ultimul lor volum (`integration_seen`: vol, vt, pend: true) se aplică ca citire a lunii
 * de îndată ce contorul apare în CRM — aceleași reguli ca la orice altă citire (luna curentă, fără să calce o citire de teren). Rulează în fiecare minut; cost mic: contoarele încă necunoscute
 * doar se potrivesc (fără scrieri). Întoarce câte s-au aplicat.
 */
export async function applyPending(): Promise<number> {
  const s = st();
  if (s.sweeping) return 0;
  s.sweeping = true;
  try {
    const coll = await col<Document>(SEEN);
    const docs = await coll.find({ pend: true, vol: { $type: "number" }, vt: { $type: "number" } }, { projection: { vol: 1, vt: 1 } }).limit(5000).toArray();
    if (!docs.length) return 0;
    const { results } = await applyLorawanFromIntegration(docs.map((d) => ({ name: String(d._id), volume: Number(d.vol), ts: new Date(Number(d.vt)) })));
    const done = docs.filter((d) => results.get(String(d._id))?.kind === "found");
    if (done.length) {
      await coll.updateMany({ _id: { $in: done.map((d) => d._id) } as never }, { $set: { pend: false } });
      for (const d of done.slice(0, 20)) pushEv(s, { at: Date.now(), id: String(d._id), name: String(d._id), status: "plătitor atribuit: citire aplicată" });
      s.t.saved += done.length;
    }
    return done.length;
  } finally {
    s.sweeping = false;
  }
}

/* ───────── procesul care golește cutia ───────── */
const STATUS: Record<PlanOutcome, string> = { saved: "citire salvată", unchanged: "neschimbat", field: "citire de teren", stale: "altă lună", future: "oră în viitor" };

async function drainOnce(): Promise<number> {
  const s = st();
  const inbox = await col<InboxDoc>(INBOX);
  const t0 = Date.now();
  const docs = await inbox.find({}).sort({ _id: 1 }).limit(BATCH).toArray();
  if (docs.length === 0) return 0;

  // același contor de mai multe ori în pachet: se îmbină în ordinea sosirii
  const by = new Map<string, IntegrationMsg>();
  for (const d of docs) by.set(d.id, by.has(d.id) ? mergeMsgs(by.get(d.id)!, d.m) : d.m);

  // ce s-a aplicat deja pe fiecare contor (ultimul volum aplicat, ultimul cadru): un mesaj mai vechi nu are voie să dea indexul înapoi
  const seenColl = await col<Document>(SEEN);
  const prior = new Map<string, Document>();
  for (const x of await seenColl.find({ _id: { $in: [...by.keys()] } as never }, { projection: { vt: 1, fc: 1, ft: 1, pv: 1 } }).toArray()) prior.set(String(x._id), x);

  const rows: LorawanRow[] = [];
  const dead: { id: string; error: string; m: IntegrationMsg; at: number }[] = [];
  const noVol = new Set<string>();
  const stale = new Set<string>();
  for (const [id, msg] of by) {
    try {
      const p = prior.get(id);
      if (p && typeof p.fc === "number" && typeof p.ft === "number" && isStaleUplink({ fcnt: msg.fcnt, pulse: msg.pulse?.v ?? null, t: msg.tel.fCnt?.t ?? Date.now() }, { fcnt: p.fc, t: p.ft, pulse: typeof p.pv === "number" ? p.pv : null })) {
        stale.add(id); // retransmitere a unui cadru deja primit
        continue;
      }
      const vol = volumeOf(msg);
      if (!vol) { noVol.add(id); continue; }
      if (p && typeof p.vt === "number" && vol.t < p.vt) { stale.add(id); continue; } // volum mai vechi decât cel aplicat deja
      rows.push({ name: id, volume: vol.v, ts: new Date(vol.t) });
    } catch (e) {
      dead.push({ id, error: (e as Error).message.slice(0, 300), m: msg, at: Date.now() });
    }
  }

  let saved = 0, unchanged = 0, skipped = 0;
  const foundIds = new Set<string>();
  if (rows.length) {
    const { results } = await applyLorawanFromIntegration(rows);
    for (const lw of rows) {
      const res = results.get(lw.name);
      if (res?.kind === "found") foundIds.add(lw.name);
      const outs = res?.hits.map((h) => h.outcome) ?? [];
      const status = res?.kind !== "found" ? (res?.kind === "removed" ? "scos din uz" : "nu e în CRM încă") : outs.includes("saved") ? STATUS.saved : outs.includes("unchanged") ? STATUS.unchanged : STATUS[outs[0] ?? "stale"];
      if (outs.includes("saved")) saved++;
      else if (outs.includes("unchanged")) unchanged++;
      else skipped++;
      pushEv(s, { at: Date.now(), id: lw.name, name: lw.name, status });
    }
  }
  for (const id of [...noVol].slice(0, 10)) pushEv(s, { at: Date.now(), id, name: id, status: "fără volum" });
  if (dead.length) await (await col<Document>(DEAD)).insertMany(dead.map((d) => ({ ...d, createdAt: new Date() })) as never);

  // evidența contoarelor care trimit date (pentru pagina Integrare): un $inc pe contor + ultimele valori, într-o singură scriere în bloc
  const per = new Map<string, { n: number; last: number }>();
  for (const d of docs) {
    const e = per.get(d.id) ?? { n: 0, last: 0 };
    e.n++;
    e.last = Math.max(e.last, ...Object.values(d.m.tel).map((x) => x.t), d.m.pulse?.t ?? 0);
    per.set(d.id, e);
  }
  const applied = new Set(rows.map((r) => r.name));
  await seenColl.bulkWrite(
    [...per].map(([id, e]) => {
      const m = by.get(id)!;
      const vol = applied.has(id) ? volumeOf(m) : null;
      const set: Document = { name: id, at: Date.now() };
      if (m.eui) set.eui = m.eui;
      if (vol) {
        set.vol = vol.v;
        // contor încă necunoscut în CRM: volumul rămâne în așteptare și se aplică singur când contorul primește plătitor (applyPending)
        set.pend = !foundIds.has(id);
      }
      if (m.pulse) set.pulse = m.pulse.v;
      for (const k of ["rssi", "loRaSNR", "battery", "temp", "ieType"]) if (m.tel[k]) set[`tel.${k}`] = m.tel[k].v;
      const max: Document = { last: e.last };
      if (vol) max.vt = vol.t;
      if (typeof m.fcnt === "number" && !stale.has(id)) { set.fc = m.fcnt; set.ft = m.tel.fCnt?.t ?? e.last; if (m.pulse) set.pv = m.pulse.v; }
      return { updateOne: { filter: { _id: id as never }, update: { $inc: { n: e.n }, $max: max, $set: set }, upsert: true } };
    }) as never,
    { ordered: false },
  );
  // antenele care au auzit mesajele (pentru statisticile antenelor); o eroare aici nu oprește aplicarea mesajelor
  try {
    await recordGateways(docs, Date.now());
  } catch (e) {
    console.error("[integration] evidența antenelor a eșuat:", (e as Error).message);
  }
  // abia acum se șterg din cutie (dacă ceva a eșuat mai sus, mesajele rămân și se reiau)
  await inbox.deleteMany({ _id: { $in: docs.map((d) => d._id) } });

  const ms = Date.now() - t0;
  s.t.processed += docs.length; s.t.saved += saved; s.t.unchanged += unchanged; s.t.skipped += skipped + stale.size; s.t.noVolume += noVol.size; s.t.dead += dead.length;
  s.lastBatch = { n: docs.length, ms, at: Date.now() };
  s.batchMs.push(ms);
  if (s.batchMs.length > 100) s.batchMs.shift();
  s.depth.n = Math.max(0, s.depth.n - docs.length);
  publish();
  return docs.length;
}

async function loop(): Promise<void> {
  const s = st();
  if (s.running) return;
  s.running = true;
  try {
    for (;;) {
      const n = await drainOnce();
      s.failDelay = 0;
      s.lastError = null;
      if (n < BATCH) break; // cutia e (aproape) goală; mesajele noi trezesc procesul prin kick()
    }
  } catch (e) {
    s.lastError = (e as Error).message;
    s.failDelay = Math.min(30_000, s.failDelay ? s.failDelay * 2 : 1000);
    console.error("[integration] aplicarea mesajelor a eșuat, reîncerc:", (e as Error).message);
  } finally {
    s.running = false;
    schedule(s.failDelay || IDLE_MS * 4);
  }
}
function schedule(ms: number) {
  const s = st();
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    s.timer = null;
    void loop();
  }, ms);
  s.timer.unref?.();
}
/** Trezește procesul acum (apelat după ce mesaje noi au intrat în cutie). În cluster cutia o golește doar procesul principal (altfel același mesaj s-ar aplica de două ori); celelalte doar salvează, iar el verifică cutia în fiecare secundă. */
export function kick(): void {
  if (!isPrimaryInstance()) return;
  const s = st();
  if (!s.running) schedule(0);
}

/** Pornește procesul de fundal (o singură dată pe proces). La pornire golește și ce a rămas în cutie dinainte de o repornire. */
export function startIntegrationWorker(): void {
  const s = st();
  if (s.started || !isPrimaryInstance()) return;
  s.started = true;
  void (async () => {
    try {
      const inbox = await col<Document>(INBOX);
      await inbox.createIndex({ id: 1 }); // pentru diagnostic; golirea se face după _id
      await (await col<Document>(DEAD)).createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 86_400 });
      const raw = await col<Document>(RAW);
      // fiecare mesaj păstrat are data lui de ștergere (`exp`): 90 de zile, uplink-urile doar cu impulsuri 30
      await raw.createIndex({ exp: 1 }, { expireAfterSeconds: 0 });
      await raw.createIndex({ reason: 1, _id: 1 });
      const seenColl = await col<Document>(SEEN);
      await seenColl.createIndex({ last: -1 });
      await seenColl.createIndex({ pend: 1 }, { sparse: true });
      s.indexed = true;
    } catch (e) {
      console.error("[integration] indecși:", (e as Error).message);
    }
    kick();
    // datele păstrate pentru că nu se cunoștea contorul se reiau automat: la 5 s după pornire și apoi în fiecare minut (contorul poate apărea între timp în CRM)
    const retry = () => void reprocessKept(200_000, AUTO_RETRY).catch((e) => console.error("[integration] reluarea datelor păstrate:", (e as Error).message));
    // volumele contoarelor încă necunoscute se aplică singure când contorul primește plătitor în CRM
    const sweep = () => void applyPending().catch((e) => console.error("[integration] volumele în așteptare:", (e as Error).message));
    setTimeout(retry, 5_000).unref?.();
    setTimeout(sweep, 8_000).unref?.();
    setInterval(retry, 60_000).unref?.();
    setInterval(sweep, 60_000).unref?.();
  })();
}

/* ───────── în cluster: fiecare proces primește o parte din mesaje, deci cifrele se publică și se adună ───────── */
type Shared = Pick<State, "started" | "lastError" | "t" | "events" | "lastBatch" | "batchMs"> & { sec: [number, { rx: number; ok: number; m: number; h: number }][] };
function snapshot(): Shared {
  const s = st();
  return { started: s.started, lastError: s.lastError, t: s.t, events: s.events, lastBatch: s.lastBatch, batchMs: s.batchMs, sec: [...s.sec] };
}
const publish = () => publishState("integration", snapshot);
function mergeStates(parts: Shared[]) {
  const t = { ...parts[0].t };
  const sec: State["sec"] = new Map();
  for (const [i, p] of parts.entries()) {
    if (i > 0) for (const k of Object.keys(t) as (keyof Totals)[]) t[k] += p.t[k] ?? 0;
    for (const [k, b] of p.sec) {
      const x = sec.get(k);
      sec.set(k, x ? { rx: x.rx + b.rx, ok: x.ok + b.ok, m: x.m + b.m, h: x.h + b.h } : { ...b });
    }
  }
  const batches = parts.flatMap((p) => (p.lastBatch ? [p.lastBatch] : [])).sort((a, b) => b.at - a.at);
  return {
    started: parts.some((p) => p.started), lastError: parts.find((p) => p.lastError)?.lastError ?? null, t, sec,
    events: parts.flatMap((p) => p.events).sort((a, b) => a.at - b.at), lastBatch: batches[0] ?? null, batchMs: parts.flatMap((p) => p.batchMs),
  };
}

export type IntegrationStats = {
  enabled: boolean; startedWorker: boolean; depth: number; oldestAgeMs: number | null; lastError: string | null;
  totals: Totals;
  perSecond: { rx: number[]; ok: number[]; mqtt: number[]; http: number[] }; rateRx10: number; rateOk10: number; rateMqtt10: number; rateHttp10: number;
  lastBatch: { n: number; ms: number; at: number } | null; batchP50: number | null; batchP95: number | null;
  events: Ev[]; maxInbox: number; deadCount: number; keptCount: number;
  /** contoare care trimit date, dar nu sunt încă în CRM (volumul lor așteaptă un plătitor) */
  pendingMeters: number;
};
export async function integrationStats(): Promise<IntegrationStats> {
  const s = mergeStates([snapshot(), ...peerStates<Shared>("integration")]);
  const inbox = await col<InboxDoc>(INBOX);
  const [n, oldest, deadCount, keptCount, pendingMeters] = await Promise.all([inbox.estimatedDocumentCount(), inbox.find({}, { projection: { at: 1 } }).sort({ _id: 1 }).limit(1).next(), (await col<Document>(DEAD)).estimatedDocumentCount(), (await col<Document>(RAW)).estimatedDocumentCount(), (await col<Document>(SEEN)).countDocuments({ pend: true })]);
  const nowK = Math.floor(Date.now() / 1000);
  const rx: number[] = [], ok: number[] = [], mqtt: number[] = [], http: number[] = [];
  for (let k = nowK - 59; k <= nowK; k++) {
    const b = s.sec.get(k);
    rx.push(b?.rx ?? 0);
    ok.push(b?.ok ?? 0);
    mqtt.push(b?.m ?? 0);
    http.push(b?.h ?? 0);
  }
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const sorted = [...s.batchMs].sort((a, b) => a - b);
  const pct = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
  return {
    enabled: integrationEnabled(), startedWorker: s.started, depth: n, oldestAgeMs: oldest?.at ? Date.now() - oldest.at : null, lastError: s.lastError,
    totals: { ...s.t },
    perSecond: { rx, ok, mqtt, http }, rateRx10: Math.round((sum(rx.slice(-10)) / 10) * 10) / 10, rateOk10: Math.round((sum(ok.slice(-10)) / 10) * 10) / 10,
    rateMqtt10: Math.round((sum(mqtt.slice(-10)) / 10) * 10) / 10, rateHttp10: Math.round((sum(http.slice(-10)) / 10) * 10) / 10,
    lastBatch: s.lastBatch, batchP50: pct(0.5), batchP95: pct(0.95), events: s.events.slice(-40).reverse(), maxInbox: MAX_INBOX, deadCount, keptCount, pendingMeters,
  };
}

/** Integrarea e pornită doar cu un token de cel puțin 24 de caractere în configurația serverului. */
export const integrationEnabled = (): boolean => (process.env.INTEGRATION_TOKEN ?? "").trim().length >= 24;

export type SeenRow = { id: string; name: string; branch: string | null; n: number; last: number; vol: number | null; /** contorul e în CRM (are plătitor) */ known: boolean };
export type KeptRow = { key: string; deviceName: string; app: string; n: number; last: number; meter: string | null; branch: string | null };
export type IntegrationDevices = { seenTotal: number; seen: SeenRow[]; keptDevices: number; keptMatched: number; keptMessages: number; kept: KeptRow[] };

/** „De la care contoare ia date”: câte contoare au trimis prin integrare + ce s-a păstrat, grupat pe dispozitiv, cu contorul din CRM cu care se potrivește. */
export async function integrationDevices(limit = 1000): Promise<IntegrationDevices> {
  const seenColl = await col<Document>(SEEN);
  const seenTotal = await seenColl.estimatedDocumentCount();
  const seen: SeenRow[] = []; // lista completă, pe pagini, vine din /api/integration/devices?skip=… (lib/services/seen.ts)

  const raw = await col<Document>(RAW);
  // agregarea parcurge tot ce e păstrat: se reține 10 s, ca interogările la 10 s ale mai multor utilizatori să nu o repete
  const gc = globalThis as unknown as { __keptGroups?: { at: number; v: Document[] } };
  if (!gc.__keptGroups || Date.now() - gc.__keptGroups.at > 10_000) {
    gc.__keptGroups = {
      at: Date.now(),
      v: await raw.aggregate([
        { $match: { "raw.devEUI": { $exists: true } } },
        { $group: { _id: { $toLower: "$raw.devEUI" }, n: { $sum: 1 }, deviceName: { $first: "$raw.deviceName" }, app: { $first: "$raw.applicationName" }, last: { $max: "$at" } } },
        { $sort: { n: -1 } },
      ], { allowDiskUse: true }).toArray(),
    };
  }
  const groups = gc.__keptGroups.v;
  const r = await resolver();
  let keptMatched = 0, keptMessages = 0;
  const kept: KeptRow[] = [];
  for (const gr of groups) {
    const n = nameKey(typeof gr.deviceName === "string" ? gr.deviceName : "") ?? r.byEui(String(gr._id));
    const found = n ? r.kindOf(n) === "found" : false;
    if (found) keptMatched++;
    keptMessages += gr.n;
    if (kept.length < limit) kept.push({ key: String(gr._id), deviceName: String(gr.deviceName ?? ""), app: String(gr.app ?? ""), n: gr.n, last: gr.last ?? 0, meter: found ? n : null, branch: found && n ? r.payerOf(n) : null });
  }
  return { seenTotal, seen, keptDevices: groups.length, keptMatched, keptMessages, kept };
}

/** Verificare fără scriere: validează mesajul și arată ce s-ar întâmpla (contorul din CRM, plătitorul, citirea). */
export async function checkMessage(x: unknown): Promise<{ ok: true; id: string; status: string; summary: unknown } | { ok: false; error: string }> {
  const p = parseMessage(x);
  if (!p.ok) return p;
  const r = await resolver();
  const n = numberOf(p.msg, r);
  if (!n) return { ok: false, error: "contor necunoscut: trimite numele contorului (ex. S09840657) sau un devEUI deja cunoscut" };
  const kind = r.kindOf(n);
  const vol0 = volumeOf(p.msg);
  if (kind !== "found") {
    // contor încă necunoscut în CRM: mesajul se primește și se prelucrează; volumul așteaptă plătitorul
    return { ok: true, id: n, status: "pending", summary: { contor: n, volum_m3: vol0?.v ?? null, nota: kind === "removed" ? "contorul e scos din uz în CRM: mesajul se primește, volumul rămâne în așteptare" : "contorul nu e încă în CRM (nu are plătitor): mesajul se primește și volumul rămâne în așteptare; se aplică singur ca citire când contorul apare în CRM" } };
  }
  const vol = volumeOf(p.msg);
  if (!vol) return { ok: true, id: n, status: "fără volum", summary: { contor: n, volum: null, impulsuri: p.msg.pulse?.v ?? null, telemetrie: p.msg.tel, nota: "mesajul se primește (evidența contorului), dar fără volum nu se face citire" } };
  const { results } = await applyLorawanFromIntegration([{ name: n, volume: vol.v, ts: new Date(vol.t) }], { dryRun: true });
  const res = results.get(n);
  const outs = res?.hits.map((h) => h.outcome) ?? [];
  return {
    ok: true, id: n, status: outs.includes("saved") ? "saved" : outs.includes("unchanged") ? "unchanged" : outs[0] ?? "stale",
    summary: { contor: n, volum_m3: vol.v, index: Math.round(vol.v), moment: new Date(vol.t).toISOString(), contoareCRM: res?.hits.map((h) => ({ contor: h.contor, plătitor: h.name, adresă: h.address, rezultat: STATUS[h.outcome] })) ?? [] },
  };
}
