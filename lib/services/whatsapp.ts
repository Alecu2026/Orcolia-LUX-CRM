import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "../prisma";
import { env } from "../env";
import { DEMO } from "../demo";
import { isPrimaryInstance } from "../cluster";
import { DEFAULT_TZ, todayKey, zonedToUtc } from "../date";
import { withDeliveryMeta, logDelivery } from "../delivery-log";
import { phonesOf } from "../payer-notify";
import { WahaError, checkNumber, getSession, sendText, typing } from "../waha";
import { MAX_BODY, MAX_PER_BATCH } from "../whatsapp-limits";
import { shortMsgId, BURST, WARM_FACTOR, isWaPace, limitsAt, type WaPace } from "../wa-campaigns";
import { recordOutgoing } from "./wa-chat";
import { notifyUsers } from "./notifications";

/**
 * MESAJE WHATSAPP PRIN WAHA — o coadă, nu trimitere pe loc.
 * WhatsApp blochează numerele care trimit multe mesaje deodată, așa că un mesaj nu pleacă la apăsarea butonului: se pune în coadă (`WhatsappMessage`, stare QUEUED),
 * iar un proces de fundal (pornit din instrumentation.ts, doar în procesul principal) trimite UNUL câte unul, cu o pauză la întâmplare între ele
 * (WAHA_MIN_DELAY_SECONDS … WAHA_MAX_DELAY_SECONDS) și cel mult WAHA_DAILY_LIMIT pe zi. Înaintea fiecărui mesaj verifică dacă numărul are WhatsApp și arată „scrie…”.
 * WAHA oprit sau telefon deconectat ⇒ mesajele rămân în coadă și pleacă singure după reconectare. O repornire a serverului în mijlocul unui trimis
 * NU retrimite mesajul (ar ajunge de două ori la client): îl marchează „eșuat”, ca să-l poți retrimite tu.
 */

const MAX_ATTEMPTS = 3;

export type WhatsappRecipient = { phone: string; name?: string | null; clientId?: string | null };
export type QueueResult = { ok: true; queued: number; skipped: { who: string; reason: string }[]; campaignId: string } | { ok: false; error: string };

const ID_RE = /^[0-9a-f]{24}$/i;
const clean = (s: string) => s.replace(/\r\n/g, "\n").trim();

/** `{nume}` din text se înlocuiește cu numele destinatarului. Fără nume, cuvântul dispare și punctuația rămâne curată („Bună ziua, {nume}!” → „Bună ziua!”). */
export const personalize = (body: string, name: string | null | undefined) => {
  const n = (name ?? "").trim();
  const out = n ? body.replace(/\{nume\}/gi, n) : body.replace(/[ \t]*\{nume\}/gi, "").replace(/,(?=\s*[!.?:;]|\s*$)/gm, "");
  return out.replace(/[ \t]+\n/g, "\n").replace(/ {2,}/g, " ").trim();
};

/** Pune mesajele în coadă. Numerele se normalizează (069123456 → +37369123456), dublurile și numerele greșite se sar și se raportează. */
export async function enqueueWhatsapp(user: { id: string; name: string }, input: { recipients: WhatsappRecipient[]; text: string }): Promise<QueueResult> {
  if (DEMO) return { ok: false, error: "Mod demo: conectează o bază de date." };
  const text = clean(String(input.text ?? ""));
  if (!text) return { ok: false, error: "Scrie mesajul." };
  if (text.length > MAX_BODY) return { ok: false, error: "Mesajul e prea lung (maxim 1000 de caractere)." };
  const list = Array.isArray(input.recipients) ? input.recipients : [];
  if (!list.length) return { ok: false, error: "Alege cel puțin un destinatar." };
  if (list.length > MAX_PER_BATCH) return { ok: false, error: "Cel mult 500 de destinatari odată." };

  const campaignId = `wa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const skipped: { who: string; reason: string }[] = [];
  const seen = new Set<string>();
  const rows: { to: string; toName: string | null; clientId: string | null; body: string }[] = [];
  for (const r of list) {
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : null;
    const who = name ?? String(r.phone ?? "").slice(0, 40);
    const phone = phonesOf(String(r.phone ?? ""))[0];
    if (!phone) { skipped.push({ who, reason: "Număr invalid" }); continue; }
    if (seen.has(phone)) { skipped.push({ who, reason: "Număr repetat" }); continue; }
    seen.add(phone);
    const body = personalize(text, name);
    if (!body) { skipped.push({ who, reason: "Mesaj gol" }); continue; }
    rows.push({ to: phone, toName: name, clientId: r.clientId && ID_RE.test(r.clientId) ? r.clientId : null, body });
  }
  if (!rows.length) return { ok: false, error: "Niciun număr valid între destinatari." };
  await prisma.whatsappMessage.createMany({ data: rows.map((r) => ({ ...r, status: "QUEUED", campaignId, userId: user.id, userName: user.name })) });
  kick();
  return { ok: true, queued: rows.length, skipped, campaignId };
}

export type ApiItem = { phone: string; text: string; name: string | null };

/**
 * Mesaje primite de la o altă aplicație (POST /api/whatsapp/send): fiecare cu numărul și textul lui. Pleacă din aceeași coadă, în ritmul setat pe server.
 * Cu o cheie de idempotență (antet Idempotency-Key), aceeași cerere trimisă a doua oară nu pune mesajele din nou în coadă.
 */
export async function enqueueApi(items: ApiItem[], key?: string | null): Promise<(QueueResult & { duplicate?: boolean }) | { ok: false; error: string }> {
  if (DEMO) return { ok: false, error: "Mod demo: conectează o bază de date." };
  if (!items.length) return { ok: false, error: "Niciun mesaj de trimis." };
  if (items.length > MAX_PER_BATCH) return { ok: false, error: "Cel mult 500 de mesaje într-o cerere." };
  const campaignId = key ? `api-${createHash("sha1").update(key).digest("hex").slice(0, 20)}` : `api-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  if (key) {
    const have = await prisma.whatsappMessage.count({ where: { campaignId } });
    if (have) return { ok: true, queued: have, skipped: [], campaignId, duplicate: true };
  }
  const skipped: { who: string; reason: string }[] = [];
  const seen = new Set<string>();
  const rows: { to: string; toName: string | null; body: string }[] = [];
  for (const it of items) {
    // un câmp poate avea mai multe numere („069123456, 079654321”): fiecare primește mesajul
    const phones = phonesOf(it.phone);
    const text = clean(it.text);
    if (!phones.length) { skipped.push({ who: it.phone.slice(0, 40), reason: "Număr invalid" }); continue; }
    for (const phone of phones) {
      if (!text) { skipped.push({ who: phone, reason: "Mesaj gol" }); continue; }
      if (text.length > MAX_BODY) { skipped.push({ who: phone, reason: "Mesaj prea lung (maxim 1000 de caractere)" }); continue; }
      const body = personalize(text, it.name);
      if (!body) { skipped.push({ who: phone, reason: "Mesaj gol" }); continue; }
      const dedupe = `${phone}\n${body}`;
      if (seen.has(dedupe)) { skipped.push({ who: phone, reason: "Mesaj repetat" }); continue; }
      seen.add(dedupe);
      rows.push({ to: phone, toName: it.name, body });
    }
  }
  if (!rows.length) return { ok: false, error: "Niciun mesaj valid." };
  await prisma.whatsappMessage.createMany({ data: rows.map((r) => ({ ...r, status: "QUEUED", campaignId, source: "api", userName: "API" })) });
  kick();
  return { ok: true, queued: rows.length, skipped, campaignId };
}

/**
 * Pune în coadă mesaje DEJA randate (textul e gata, cu datele plătitorului), pentru Notificări plătitori / clienți. Aceeași campanie nu se pune de două ori
 * pentru același client (retrimiterea unui lot e sigură). Când mesajul pleacă (sau eșuează definitiv), se scrie și în jurnalul de notificări.
 */
export async function queueRendered(
  user: { id: string; name: string },
  campaignId: string,
  source: "payers" | "clients" | "test",
  rows: { to: string; toName: string | null; clientId: string | null; body: string }[],
  /** Ritmul ales în Notificări (altfel pleacă în ritmul setat pe server): ritm, orele de trimitere. */
  pacing?: { pace: WaPace; windowStart: number; windowEnd: number },
): Promise<{ queued: number; duplicates: Set<string> }> {
  if (pacing && source !== "test" && !(await prisma.waCampaign.findUnique({ where: { key: campaignId }, select: { id: true } }))) {
    // primul lot al campaniei înregistrează ritmul (lotul următor îl găsește); două loturi deodată: unul pierde la indexul unic și e ignorat
    await prisma.waCampaign
      .create({ data: { key: campaignId, name: source === "clients" ? "Notificare clienți" : "Notificare plătitori", text: rows[0]?.body ?? "", pace: pacing.pace, windowStart: pacing.windowStart, windowEnd: pacing.windowEnd, createdById: user.id, createdByName: user.name } })
      .catch(() => undefined);
  }
  const ids = rows.map((r) => r.clientId).filter((x): x is string => !!x);
  const dup = ids.length ? await prisma.whatsappMessage.findMany({ where: { campaignId, clientId: { in: ids } }, select: { clientId: true } }) : [];
  const duplicates = new Set(dup.map((d) => d.clientId as string));
  const fresh = rows.filter((r) => !r.clientId || !duplicates.has(r.clientId));
  if (fresh.length) {
    await prisma.whatsappMessage.createMany({ data: fresh.map((r) => ({ ...r, body: r.body.slice(0, MAX_BODY), status: "QUEUED", campaignId, source, userId: user.id, userName: user.name })) });
    kick();
  }
  return { queued: fresh.length, duplicates };
}

/** Începutul zilei de azi (ora firmei), ca limita pe zi să se reseteze la miezul nopții de acolo. */
const startOfToday = () => zonedToUtc(todayKey(DEFAULT_TZ), "00:00", DEFAULT_TZ);

export type WhatsappStats = { queued: number; sentToday: number; failedToday: number; dailyLimit: number; minutesLeft: number };

export async function whatsappStats(): Promise<WhatsappStats> {
  if (DEMO) return { queued: 0, sentToday: 0, failedToday: 0, dailyLimit: env.whatsapp.dailyLimit, minutesLeft: 0 };
  const since = startOfToday();
  const [queued, sentToday, failedToday] = await Promise.all([
    prisma.whatsappMessage.count({ where: { status: { in: ["QUEUED", "SENDING"] } } }),
    prisma.whatsappMessage.count({ where: { status: "SENT", sentAt: { gte: since } } }),
    prisma.whatsappMessage.count({ where: { status: "FAILED", createdAt: { gte: since } } }),
  ]);
  const avg = (env.whatsapp.minDelay + Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) / 2;
  return { queued, sentToday, failedToday, dailyLimit: env.whatsapp.dailyLimit, minutesLeft: Math.ceil((queued * (avg + 3)) / 60) };
}

// ───────── procesul de fundal ─────────

type State = { started: boolean; timer: ReturnType<typeof setTimeout> | null; running: boolean; pausedUntil: number };
const g = globalThis as unknown as { __whatsapp?: State };
const st = (): State => (g.__whatsapp ??= { started: false, timer: null, running: false, pausedUntil: 0 });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const between = (a: number, b: number) => a + Math.random() * Math.max(0, b - a);

/** Trezește bucla (pentru alte servicii: o campanie nouă sau reluată). */
export const kickWhatsapp = (): void => kick();

/** Trezește bucla când apare un mesaj nou (în procesul care l-a pus; în cluster, celelalte procese îl găsesc la următoarea verificare, în câteva secunde). */
function kick() {
  const s = st();
  if (!s.started || s.running) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => void loop(), 200);
}

const lastSession = { at: 0, working: false };
async function working(): Promise<boolean> {
  if (Date.now() - lastSession.at > 10_000) {
    lastSession.working = (await getSession()).state === "WORKING";
    lastSession.at = Date.now();
  }
  return lastSession.working;
}

function hourNow(): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: DEFAULT_TZ }).format(new Date())) % 24;
}

/** Cei care au mai vorbit cu noi (campaniile către conversații): se numără separat de cei noi, cu plafoane de WARM_FACTOR ori mai mari. */
const isWarm = (warm: boolean) => (warm ? { warm: true } : { OR: [{ warm: false }, { warm: null }, { warm: { isSet: false } }] });

/** Plafonul pe zi și pe oră al unei campanii cu ritm propriu nu e atins pentru acest fel de destinatar. */
async function capOk(warm: boolean, l: { daily: number; hourly: number }): Promise<boolean> {
  const f = warm ? WARM_FACTOR : 1;
  const base = { status: "SENT", source: { in: ["campaign", "payers", "clients"] }, AND: [isWarm(warm)] };
  const [today, hour] = await Promise.all([
    prisma.whatsappMessage.count({ where: { ...base, sentAt: { gte: startOfToday() } } }),
    prisma.whatsappMessage.count({ where: { ...base, sentAt: { gte: new Date(Date.now() - 3_600_000) } } }),
  ]);
  return today < l.daily * f && hour < l.hourly * f;
}

/** Ce campanii nu au voie să trimită acum: oprite temporar sau în afara orelor lor de trimitere (doar cele cu ritm propriu, adică din „Campanie nouă”); și ritmul celor care au unul. */
async function campaignRules(): Promise<{ blocked: string[]; paced: Map<string, WaPace> }> {
  const recs = await prisma.waCampaign.findMany({ where: { status: { in: ["RUNNING", "PAUSED"] } }, select: { key: true, status: true, pace: true, windowStart: true, windowEnd: true } });
  const hour = hourNow();
  const blocked: string[] = [];
  const paced = new Map<string, WaPace>();
  for (const r of recs) {
    if (r.status === "PAUSED") blocked.push(r.key);
    else if (r.pace && !(hour >= r.windowStart && hour < r.windowEnd)) blocked.push(r.key);
    else if (r.pace) paced.set(r.key, isWaPace(r.pace) ? r.pace : "prudent");
  }
  return { blocked, paced };
}

/** O campanie „în desfășurare” fără nimic în coadă e terminată; cel care a pornit-o e anunțat. */
async function finishCampaigns(): Promise<void> {
  const running = await prisma.waCampaign.findMany({ where: { status: "RUNNING" }, select: { key: true, name: true, createdById: true, total: true } });
  for (const c of running) {
    if ((await prisma.whatsappMessage.count({ where: { campaignId: c.key, status: { in: ["QUEUED", "SENDING"] } } })) > 0) continue;
    const done = await prisma.waCampaign.updateMany({ where: { key: c.key, status: "RUNNING" }, data: { status: "DONE", finishedAt: new Date() } });
    if (done.count !== 1) continue;
    const [sent, failed] = await Promise.all([prisma.whatsappMessage.count({ where: { campaignId: c.key, status: "SENT" } }), prisma.whatsappMessage.count({ where: { campaignId: c.key, status: "FAILED" } })]);
    if (c.createdById) await notifyUsers([c.createdById], { title: `📣 Campania „${c.name}” s-a terminat`, body: `Trimise: ${sent} din ${c.total}${failed ? ` · eșuate: ${failed}` : ""}`, url: `/whatsapp/campanii/${c.key}` }).catch(() => undefined);
  }
}

/** Mesaje trimise la rând din campanii cu ritm propriu (după câteva, o pauză lungă) și eșecuri la rând (după 3, WhatsApp stă 6 ore). */
const run = { sinceRest: 0, restAfter: 0, fails: 0, lastFinish: 0 };

/** Un mesaj din coadă; întoarce cât să aștepte până la următorul pas (ms). */
async function step(): Promise<number> {
  const s = st();
  if (Date.now() - run.lastFinish > 30_000) { run.lastFinish = Date.now(); await finishCampaigns().catch((e) => console.error("[whatsapp] campanii:", (e as Error).message)); }
  if (Date.now() < s.pausedUntil) return Math.min(60_000, s.pausedUntil - Date.now());
  const { blocked, paced } = await campaignRules();
  // primul mesaj din coadă care are voie acum (campaniile oprite sau în afara orelor sunt sărite; cele cu ritm propriu își respectă plafoanele)
  const candidates = await prisma.whatsappMessage.findMany({ where: { status: "QUEUED", ...(blocked.length ? { campaignId: { notIn: blocked } } : {}) }, orderBy: { createdAt: "asc" }, take: 60, select: { id: true, campaignId: true, warm: true } });
  let next: { id: string } | null = null;
  let pace: WaPace | null = null;
  for (const c of candidates) {
    const p = c.campaignId ? paced.get(c.campaignId) : undefined;
    if (!p) { next = c; break; }
    if (await capOk(!!c.warm, limitsAt(p))) { next = c; pace = p; break; }
  }
  if (!next) return candidates.length ? 60_000 : 4_000;
  if (!(await working())) return 20_000;
  const sentToday = await prisma.whatsappMessage.count({ where: { status: "SENT", sentAt: { gte: startOfToday() } } });
  if (sentToday >= env.whatsapp.dailyLimit) return 5 * 60_000;
  // se „ia” mesajul: un singur proces îl trimite
  const claimed = await prisma.whatsappMessage.updateMany({ where: { id: next.id, status: "QUEUED" }, data: { status: "SENDING", attempts: { increment: 1 } } });
  if (claimed.count !== 1) return 200;
  const m = await prisma.whatsappMessage.findUnique({ where: { id: next.id } });
  if (!m) return 200;
  // cine a cerut „stop” nu mai primește nimic din campanii (blocările și raportările sunt ce strică conturile)
  if (m.source === "campaign" && (await prisma.whatsappMessage.count({ where: { to: m.to, optOut: true } })) > 0) {
    await prisma.whatsappMessage.update({ where: { id: m.id }, data: { status: "CANCELLED", error: "A cerut să nu i se mai scrie." } });
    return 200;
  }

  const t0 = Date.now();
  const log = (status: "SENT" | "FAILED", extra: { error?: string; providerId?: string | null }) =>
    withDeliveryMeta(
      { kind: "whatsapp.message", source: "timer", toClientId: m.clientId, toName: m.toName, fromUserId: m.userId, fromName: m.userName, campaignId: m.campaignId },
      () => logDelivery({ channel: "WHATSAPP", status, to: m.to, body: m.body, error: extra.error ?? null, providerId: extra.providerId ?? null, durationMs: Date.now() - t0 }),
    );
  // mesajele din Notificări apar și în jurnalul de notificări al plătitorilor, cu rezultatul real (nu doar „pus în coadă”)
  const journal = async (status: "SENT" | "FAILED", error: string | null) => {
    if ((m.source !== "payers" && m.source !== "clients") || !m.clientId || !m.campaignId) return;
    await prisma.payerNotificationLog
      .create({ data: { campaignId: m.campaignId, clientId: m.clientId, clientName: m.toName ?? m.to, channel: "WHATSAPP", to: m.to, status, error, subject: null, body: m.body, userId: m.userId, userName: m.userName ?? "—" } })
      .catch((e) => console.error("[whatsapp] jurnal:", (e as Error).message));
    if (status === "SENT") await prisma.client.updateMany({ where: { id: m.clientId }, data: { lastNotifiedAt: new Date() } }).catch(() => undefined);
  };
  try {
    const found = await checkNumber(m.to);
    if (!found.exists) throw new WahaError("Numărul nu are WhatsApp.", "api", 404);
    await typing(found.chatId, true);
    await sleep(between(1200, 3500));
    const providerId = await sendText(found.chatId, m.body);
    await typing(found.chatId, false);
    // msgRef: id-ul scurt, cu care se potrivesc confirmările de citire și răspunsurile primite la webhook (vezi wa-chat.ts)
    await prisma.whatsappMessage.update({ where: { id: m.id }, data: { status: "SENT", sentAt: new Date(), error: null, ...(providerId ? { providerId, msgRef: shortMsgId(providerId) || undefined } : {}) } });
    await log("SENT", { providerId });
    await journal("SENT", null);
    // apare și în conversația din „Mesaje”; o greșeală aici nu strică trimiterea
    await recordOutgoing(found.chatId, providerId, m.body, m.toName, m.userName);
    run.fails = 0;
    if (!pace) return between(env.whatsapp.minDelay, Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) * 1000;
    // campanie cu ritm propriu: pauza ritmului ales și, după câteva mesaje la rând, o odihnă lungă (ca un om; ritmul constant e un semnal de automatizare)
    if (process.env.CAMPAIGN_FAST === "1") return 200; // doar la teste: fără pauze
    const l = limitsAt(pace);
    if (!run.restAfter) run.restAfter = Math.round(between(BURST.min, BURST.max));
    run.sinceRest++;
    if (l.rest && run.sinceRest >= run.restAfter) {
      run.sinceRest = 0;
      run.restAfter = Math.round(between(BURST.min, BURST.max));
      return between(BURST.restMin, BURST.restMax) * 60_000;
    }
    return between(l.min, l.max) * 1000;
  } catch (e) {
    const err = e instanceof WahaError ? e : new WahaError(e instanceof Error ? e.message : "Eroare necunoscută.", "network");
    // WAHA căzut / WhatsApp a limitat contul: mesajul nu e vina lui, se întoarce în coadă (de 3 ori cel mult) și se așteaptă
    const retry = (err.kind === "network" || err.kind === "limit") && m.attempts < MAX_ATTEMPTS;
    await prisma.whatsappMessage.update({ where: { id: m.id }, data: retry ? { status: "QUEUED", error: err.message.slice(0, 300) } : { status: "FAILED", error: err.message.slice(0, 300) } });
    if (!retry) {
      await log("FAILED", { error: err.message });
      await journal("FAILED", err.message.slice(0, 200));
    }
    lastSession.at = 0;
    if (pace && !retry) {
      // 3 eșecuri la rând într-o campanie cu ritm propriu: WhatsApp stă 6 ore și cel care a pornit campania e anunțat (poate contul e limitat sau sesiunea a căzut)
      if (++run.fails >= 3) {
        run.fails = 0;
        s.pausedUntil = Date.now() + 6 * 3_600_000;
        const c = m.campaignId ? await prisma.waCampaign.findUnique({ where: { key: m.campaignId }, select: { createdById: true, name: true } }).catch(() => null) : null;
        if (c?.createdById) await notifyUsers([c.createdById], { title: `⚠️ Campania „${c.name}”: WhatsApp oprit 6 ore`, body: `3 trimiteri la rând au eșuat (${err.message.slice(0, 120)}). Verifică contul înainte să continui.`, url: `/whatsapp/campanii/${m.campaignId}` }).catch(() => undefined);
        return 60_000;
      }
    }
    if (err.kind === "limit") {
      s.pausedUntil = Date.now() + 60 * 60_000;
      return 60_000;
    }
    return err.kind === "network" ? 30_000 : between(env.whatsapp.minDelay, Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) * 1000;
  }
}

async function loop() {
  const s = st();
  if (s.running) return;
  s.running = true;
  let wait = 4_000;
  try {
    wait = await step();
  } catch (e) {
    console.error("[whatsapp] coada:", (e as Error).message);
    wait = 15_000;
  } finally {
    s.running = false;
    s.timer = setTimeout(() => void loop(), wait);
    s.timer.unref?.();
  }
}

/** Pornește procesul de fundal (o singură dată pe proces, doar cu WAHA configurat). Ce era „în trimitere” la o repornire se marchează eșuat, nu se retrimite. */
export function startWhatsappWorker(): void {
  const s = st();
  if (s.started || !env.whatsapp.enabled || !isPrimaryInstance()) return;
  s.started = true;
  void prisma.whatsappMessage
    .updateMany({ where: { status: "SENDING" }, data: { status: "FAILED", error: "Întrerupt de o repornire a serverului: verifică în WhatsApp dacă a plecat, apoi retrimite." } })
    .catch((e) => console.error("[whatsapp] la pornire:", (e as Error).message))
    .finally(() => kick());
}
