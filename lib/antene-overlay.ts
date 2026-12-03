import { distanceKm, scadaKey, validPos } from "./scada-meters";

/**
 * Pagina „Antene”: preluarea (unică) din SCADA e punctul de plecare, iar mesajele primite prin Integrare API o țin la zi. Pentru fiecare contor: dacă un mesaj venit prin API
 * e mai nou decât cel din SCADA, antena, semnalul și ora se iau din el (la același moment, antena cu semnalul cel mai bun). Pozițiile contoarelor rămân cele din SCADA. Cod pur.
 */
export type SnapDoc = { _id: unknown; name?: unknown; la?: unknown; lo?: unknown; km?: unknown; act?: unknown; gw?: { id?: unknown; name?: unknown; la?: unknown; lo?: unknown; rssi?: unknown; snr?: unknown; at?: unknown } | null };
export type LiveGw = { _id: unknown; name?: unknown; la?: unknown; lo?: unknown; last?: unknown };
export type LivePair = { g?: unknown; m?: unknown; last?: unknown; rl?: unknown; sl?: unknown };

export type MeterLink = { key: string; name: string; la: number | null; lo: number | null; km: number | null; gw: string | null; rssi: number | null; snr: number | null; /** ultimul mesaj prin antenă (ms) */ at: number; /** ultima activitate din SCADA (ms) */ act: number };
export type Antenna = { name: string; la: number | null; lo: number | null; /** ultimul mesaj auzit, din datele API (ms) */ heard: number };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const id = (v: unknown): string => (typeof v === "string" ? v.toLowerCase() : "");

export function overlayAntennas(docs: readonly SnapDoc[], liveGws: readonly LiveGw[], pairs: readonly LivePair[]): { meters: MeterLink[]; antennas: Map<string, Antenna> } {
  const antennas = new Map<string, Antenna>();
  for (const d of docs) {
    const gid = id(d.gw?.id);
    if (!gid) continue;
    const pos = validPos(d.gw?.la, d.gw?.lo);
    const a = antennas.get(gid);
    if (!a) antennas.set(gid, { name: String(d.gw?.name || gid), la: pos?.[0] ?? null, lo: pos?.[1] ?? null, heard: 0 });
    else if (a.la === null && pos) { a.la = pos[0]; a.lo = pos[1]; }
  }
  for (const g of liveGws) {
    const gid = id(g._id);
    if (!gid) continue;
    const pos = validPos(g.la, g.lo);
    const a = antennas.get(gid) ?? { name: String(g.name || gid), la: null, lo: null, heard: 0 };
    if (pos) { a.la = pos[0]; a.lo = pos[1]; }
    a.heard = Math.max(a.heard, num(g.last) ?? 0);
    antennas.set(gid, a);
  }
  // cel mai nou mesaj al fiecărui contor din datele API
  const best = new Map<string, { g: string; last: number; rssi: number | null; snr: number | null }>();
  for (const p of pairs) {
    const gid = id(p.g), key = typeof p.m === "string" ? scadaKey(p.m) : "", last = num(p.last) ?? 0;
    if (!gid || !key || last <= 0) continue;
    const e = best.get(key), rssi = num(p.rl);
    if (!e || last > e.last || (last === e.last && (rssi ?? -999) > (e.rssi ?? -999))) best.set(key, { g: gid, last, rssi, snr: num(p.sl) });
  }
  const meters = docs.map((d): MeterLink => {
    const key = String(d._id);
    const pos = validPos(d.la, d.lo);
    const m: MeterLink = {
      key, name: String(d.name ?? key).replace(/^s(?=\d)/i, ""), la: pos?.[0] ?? null, lo: pos?.[1] ?? null, km: num(d.km),
      gw: id(d.gw?.id) || null, rssi: num(d.gw?.rssi), snr: num(d.gw?.snr), at: Number(d.gw?.at) || 0, act: Number(d.act) || 0,
    };
    const live = best.get(key);
    if (live && live.last > m.at) {
      m.gw = live.g; m.rssi = live.rssi; m.snr = live.snr; m.at = live.last;
      const a = antennas.get(live.g);
      if (!a) antennas.set(live.g, { name: live.g, la: null, lo: null, heard: live.last });
      const at = antennas.get(live.g) as Antenna;
      m.km = pos && at.la !== null && at.lo !== null ? Math.round(distanceKm(pos[0], pos[1], at.la, at.lo) * 100) / 100 : null;
    }
    return m;
  });
  return { meters, antennas };
}
