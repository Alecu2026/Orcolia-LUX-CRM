import "server-only";
import type { Document } from "mongodb";
import { overlayAntennas, type LivePair } from "../antene-overlay";
import { KM_EDGES, NO_QUERY, bandOf, passes, queryActive, queryString, type GwQuery } from "../gw-filter";
import { col } from "../mongo-raw";
import { GATEWAYS, GW_DEV, type DevGateway, type GwDetail, type GwDevice, type GwLines, type GwRow, type GwState, type GwSummary } from "./gateways";
import { getMeterActivity } from "./meter-activity";
import { distanceKm, scadaKey } from "../scada-meters";
import { SCADA_COLLECTION } from "./scada-meters";

/**
 * Pagina „Antene” (test, doar super-admin): antenele și contoarele auzite de fiecare. Punctul de plecare e preluarea unică din SCADA (poziția fiecărui contor, antena ultimului mesaj,
 * semnalul), iar mesajele primite prin Integrare API o țin la zi (vezi lib/antene-overlay.ts). Formele răspunsurilor sunt cele ale hărții de antene din moldovagaz (GwSummary / GwDetail),
 * ca să meargă aceeași componentă. Doar citire din baza noastră; nu atinge SCADA.
 *  - o antenă „aude” contoarele al căror ultim mesaj a trecut prin ea (nu și cele pe care le aude uneori, dar nu ultima dată);
 *  - starea antenei: după cel mai nou mesaj auzit (activă < 1 h, lentă < 24 h, altfel oprită).
 */
const ONLINE_MS = 3_600_000, SLOW_MS = 24 * 3_600_000;
const MAX_LINES = 10_000;
const stateOf = (last: number, now: number): GwState => (now - last < ONLINE_MS ? "on" : now - last < SLOW_MS ? "slow" : "off");
const r1 = (x: number) => Math.round(x * 10) / 10;

let linkCache: { at: number; p: Promise<ReturnType<typeof overlayAntennas>> } | null = null;
/** contoarele și antenele (preluarea SCADA + datele vii), ținute 30 s și folosite de toate răspunsurile */
function links(): Promise<ReturnType<typeof overlayAntennas>> {
  const now = Date.now();
  if (linkCache && now - linkCache.at < 30_000) return linkCache.p;
  const p = (async () => {
    const [docs, gws, pairs] = await Promise.all([
      (await col<Document>(SCADA_COLLECTION)).find({}, { projection: { name: 1, la: 1, lo: 1, km: 1, act: 1, gw: 1 } }).limit(60_000).toArray(),
      (await col<Document>(GATEWAYS)).find({}, { projection: { name: 1, la: 1, lo: 1, last: 1 } }).toArray(),
      (await col<Document>(GW_DEV)).find({}, { projection: { g: 1, m: 1, last: 1, rl: 1, sl: 1 } }).batchSize(5000).toArray(),
    ]);
    return overlayAntennas(docs, gws, pairs as unknown as LivePair[]);
  })();
  linkCache = { at: now, p };
  p.catch(() => { if (linkCache?.p === p) linkCache = null; });
  return p;
}

/** Lista antenelor cu câte contoare aud, semnalul mediu și ultima activitate. */
export async function antenneSummary(): Promise<GwSummary> {
  const now = Date.now();
  const { meters, antennas } = await links();
  const agg = new Map<string, { n: number; last: number; rs: number; nr: number; ss: number; ns: number }>();
  for (const m of meters) {
    if (!m.gw) continue;
    let g = agg.get(m.gw);
    if (!g) agg.set(m.gw, (g = { n: 0, last: 0, rs: 0, nr: 0, ss: 0, ns: 0 }));
    g.n++;
    g.last = Math.max(g.last, m.at);
    if (m.rssi !== null) { g.rs += m.rssi; g.nr++; }
    if (m.snr !== null) { g.ss += m.snr; g.ns++; }
  }
  const rows: GwRow[] = [...antennas].map(([id, a]): GwRow => {
    const g = agg.get(id);
    const last = Math.min(now, Math.max(a.heard, g?.last ?? 0)), n = g?.n ?? 0;
    return {
      id, name: a.name, la: a.la, lo: a.lo, n, last, state: stateOf(last, now),
      devices: n, primary: n, exclusive: 0, rssi: g?.nr ? r1(g.rs / g.nr) : null, snr: g?.ns ? r1(g.ss / g.ns) : null,
    };
  });
  rows.sort((a, b) => b.devices - a.devices);
  const c = (s: GwState) => rows.filter((r) => r.state === s).length;
  return { total: rows.length, located: rows.filter((r) => r.la !== null).length, on: c("on"), slow: c("slow"), off: c("off"), rows, at: now };
}

export type AntenneMeters = {
  /** antenele care apar la contoare (indicele din `g`) */
  gw: { id: string; name: string }[];
  /** coloane paralele, un contor pe poziție: poziție (la ~1 m), numărul contorului, indicele antenei care l-a auzit (-1 = niciuna) și semnalul (0 = necunoscut), distanța până la ea în km (-1 = necunoscută) și ora ultimului mesaj (ms, 0 = necunoscută), pentru filtrul hărții; `a` = ultima activitate a contorului (ms, 0 = necunoscută), pentru culoarea punctului */
  la: number[]; lo: number[]; n: string[]; g: number[]; rs: number[]; km: number[]; t: number[]; a: number[];
};
let ptsCache: { at: number; v: AntenneMeters } | null = null;
/** Toate contoarele cu poziție (≈8 000), pentru punctele și grupurile de pe hartă. Se reține 60 s (ultima activitate se schimbă). */
export async function antenneMeters(): Promise<AntenneMeters> {
  const now = Date.now();
  if (ptsCache && now - ptsCache.at < 60_000) return ptsCache.v;
  const [{ meters, antennas }, activity] = await Promise.all([links(), getMeterActivity()]);
  const v: AntenneMeters = { gw: [], la: [], lo: [], n: [], g: [], rs: [], km: [], t: [], a: [] };
  const at = new Map<string, number>();
  for (const m of meters) {
    if (m.la === null || m.lo === null) continue;
    let gi = -1;
    if (m.gw) { gi = at.get(m.gw) ?? -1; if (gi < 0) { gi = v.gw.length; at.set(m.gw, gi); v.gw.push({ id: m.gw, name: antennas.get(m.gw)?.name ?? m.gw }); } }
    v.la.push(Math.round(m.la * 1e5) / 1e5); v.lo.push(Math.round(m.lo * 1e5) / 1e5);
    v.n.push(m.name); v.g.push(gi); v.rs.push(m.rssi === null ? 0 : Math.round(m.rssi));
    v.km.push(m.km ?? -1); v.t.push(m.at);
    v.a.push(activity.m[m.key] ?? 0);
  }
  ptsCache = { at: now, v };
  return v;
}

const matchCache = new Map<string, { at: number; v: Record<string, number> }>();
/** Câte contoare din filtru (rază + perioadă) are fiecare antenă; antenele fără niciun contor în filtru lipsesc. */
export async function antenneMatches(q: GwQuery): Promise<Record<string, number>> {
  const key = queryString(q), hit = matchCache.get(key);
  if (hit && Date.now() - hit.at < 10_000) return hit.v;
  const out: Record<string, number> = {};
  for (const m of (await links()).meters) if (m.gw && passes(q, m.km, m.at)) out[m.gw] = (out[m.gw] ?? 0) + 1;
  matchCache.set(key, { at: Date.now(), v: out });
  if (matchCache.size > 40) matchCache.delete(matchCache.keys().next().value as string);
  return out;
}

/** Tablourile pentru linii (contoarele cele mai apropiate primele): coordonate la ~1 m și RSSI întreg (0 = necunoscut). */
function linesOf(byKm: GwDevice[]): GwLines {
  const n = Math.min(byKm.length, MAX_LINES), la = new Array<number>(n), lo = new Array<number>(n), rs = new Array<number>(n);
  for (let i = 0; i < n; i++) { const d = byKm[i]; la[i] = Math.round((d.la as number) * 1e5) / 1e5; lo[i] = Math.round((d.lo as number) * 1e5) / 1e5; rs[i] = d.rssi === null ? 0 : Math.round(d.rssi); }
  return { la, lo, rs };
}

/** Detaliile unei antene: contoarele auzite (cu poziție, distanță, semnal), liniile spre ele, cel mai apropiat / îndepărtat, cel mai bun / slab semnal. Filtrul (rază + perioadă) restrânge liniile și numărătorile. */
export async function antenneDetail(id: string, lite = false, q: GwQuery = NO_QUERY): Promise<GwDetail | null> {
  const row = (await antenneSummary()).rows.find((r) => r.id === id);
  if (!row) return null;
  const all: GwDevice[] = (await links()).meters.filter((m) => m.gw === id).map((m) => ({
    id: m.key, name: m.name, branch: null, la: m.la, lo: m.lo, km: m.km, rssi: m.rssi, snr: m.snr, n: 1, last: m.at, ts: m.act, volume: null,
  }));
  const inF = queryActive(q) ? all.filter((d) => passes(q, d.km, d.last)) : all;
  const bands = new Array<number>(KM_EDGES.length + 1).fill(0);
  let bandsUnknown = 0;
  const pq: GwQuery = { ...q, kmin: 0, kmax: null };
  for (const d of all) { if (!passes(pq, d.km, d.last)) continue; if (d.km === null) bandsUnknown++; else bands[bandOf(d.km)]++; }
  const byKm = inF.filter((d) => d.km !== null && d.la !== null).sort((a, b) => (a.km as number) - (b.km as number));
  const withRssi = inF.filter((d) => d.rssi !== null).sort((a, b) => (b.rssi as number) - (a.rssi as number));
  return {
    gateway: row, devicesTotal: all.length, devicesIn: inF.length, bands, bandsUnknown, recent: [],
    nearest: byKm[0] ?? null, farthest: byKm.length ? byKm[byKm.length - 1] : null,
    strongest: withRssi[0] ?? null, weakest: withRssi.length ? withRssi[withRssi.length - 1] : null,
    lines: linesOf(byKm), linesTotal: byKm.length,
    list: lite ? [] : [...inF].sort((a, b) => b.last - a.last).slice(0, 3000),
  };
}

export type AntenneDevice = { meter: { name: string; address: string | null; la: number | null; lo: number | null; last: number }; gateways: DevGateway[] };

/**
 * Antenele care aud un contor (pentru săgețile contor → antene de pe hartă și cardul contorului): toate antenele prin care au trecut mesajele lui (datele primite prin API) plus antena ultimului lui mesaj
 * din SCADA. Principală = antena ultimului mesaj. Null dacă numărul nu e un contor cunoscut.
 */
export async function antenneDevice(contor: string): Promise<AntenneDevice | null> {
  const key = scadaKey(contor);
  if (!key || !/^[0-9A-Za-z_-]{1,40}$/.test(key)) return null;
  const now = Date.now();
  const [{ meters, antennas }, act, doc, pairs] = await Promise.all([
    links(),
    getMeterActivity(),
    (await col<Document>(SCADA_COLLECTION)).findOne({ _id: key as never }, { projection: { addr: 1 } }),
    (await col<Document>(GW_DEV)).find({ m: { $regex: "^s?0*" + key + "$", $options: "i" } as never }, { projection: { g: 1, n: 1, nr: 1, rs: 1, ns: 1, ss: 1, last: 1, rl: 1, sl: 1 } }).toArray(),
  ]);
  const m = meters.find((x) => x.key === key);
  if (!m) return null;
  type Acc = { n: number; nr: number; rs: number; ns: number; ss: number; last: number; rl: number | null; sl: number | null };
  const by = new Map<string, Acc>();
  for (const p of pairs) {
    const g = typeof p.g === "string" ? p.g.toLowerCase() : "";
    if (!g) continue;
    const a = by.get(g) ?? { n: 0, nr: 0, rs: 0, ns: 0, ss: 0, last: 0, rl: null, sl: null };
    a.n += Number(p.n) || 0; a.nr += Number(p.nr) || 0; a.rs += Number(p.rs) || 0; a.ns += Number(p.ns) || 0; a.ss += Number(p.ss) || 0;
    if ((Number(p.last) || 0) >= a.last) { a.last = Number(p.last) || 0; a.rl = typeof p.rl === "number" ? p.rl : a.rl; a.sl = typeof p.sl === "number" ? p.sl : a.sl; }
    by.set(g, a);
  }
  // antena ultimului mesaj intră mereu (și când n-are încă perechi în datele API)
  if (m.gw && !by.has(m.gw)) by.set(m.gw, { n: 1, nr: 0, rs: 0, ns: 0, ss: 0, last: m.at, rl: m.rssi, sl: m.snr });
  const gateways: DevGateway[] = [...by].map(([id, a]) => {
    const ant = antennas.get(id);
    const heard = Math.min(now, Math.max(a.last, ant?.heard ?? 0));
    const km = m.la !== null && m.lo !== null && ant && ant.la !== null && ant.lo !== null ? Math.round(distanceKm(m.la, m.lo, ant.la, ant.lo) * 100) / 100 : null;
    return {
      id, name: ant?.name ?? id, la: ant?.la ?? null, lo: ant?.lo ?? null, km,
      rssi: a.nr ? r1(a.rs / a.nr) : a.rl, snr: a.ns ? r1(a.ss / a.ns) : a.sl,
      n: a.n, last: a.last, state: stateOf(heard, now), primary: id === m.gw,
    };
  });
  gateways.sort((x, y) => Number(y.primary) - Number(x.primary) || (y.rssi ?? -999) - (x.rssi ?? -999) || y.n - x.n);
  return { meter: { name: m.name, address: typeof doc?.addr === "string" ? doc.addr : null, la: m.la, lo: m.lo, last: act.m[key] ?? 0 }, gateways };
}
