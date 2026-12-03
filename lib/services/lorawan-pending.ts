import "server-only";
import { createHash } from "node:crypto";
import type { Document } from "mongodb";
import { DEMO } from "../demo";
import { LORAWAN_LABEL, lwIndex, normalizeMeterName } from "../lorawan";
import type { MeterTuple } from "../meters";
import { scadaKey, scadaKeysFor } from "../scada-meters";
import { col } from "../mongo-raw";

/**
 * Contoarele LoRaWAN care NU sunt încă în CRM (nu au abonat în 1C): cele care transmit prin API (lib/services/integration.ts), cu ultimul volum în așteptarea unui plătitor (`integration_seen`, `pend: true`),
 * și TOATE celelalte dispozitive din SCADA (ThingsBoard), chiar dacă n-au transmis niciodată (fără volum): trebuie să se vadă în listă și pe hartă, cele inactive în roșu.
 * Apar în lista „Contoare” ca rânduri cu sursa „LoRaWAN fără abonat în 1C” (id „l:<număr>”, fără plătitor, doar de citit) și dispar singure de acolo când contorul apare în 1C (rândul 1C îl înlocuiește).
 * Lista se reține 60 s; versiunea ei (care intră în versiunea listei de contoare) se schimbă când se schimbă mulțimea contoarelor și, cât timp există contoare în așteptare, din 30 în 30 de minute
 * (ca volumele să se actualizeze fără ca lista de 49.000 de contoare să fie refăcută la fiecare mesaj).
 */
const SEEN = process.env.INTEGRATION_SEEN_COLLECTION || "integration_seen";
const SCADA = "scada_meters";
const TTL_MS = 60_000;
const BUCKET_MS = 30 * 60_000;

/** `vol` / `vt` lipsesc la dispozitivele cunoscute doar din SCADA; `la` / `lo` = poziția din SCADA (dacă există). */
export type PendingMeter = { key: string; contor: string; vol: number | null; vt: number | null; addr: string | null; la: number | null; lo: number | null };
export type PendingMap = { version: string; rows: PendingMeter[] };

const g = globalThis as unknown as { __pendingMeters?: { at: number; val: PendingMap; p: Promise<PendingMap> | null } };
const EMPTY: PendingMap = { version: "p0", rows: [] };

async function load(): Promise<PendingMap> {
  const seen = await col<Document>(SEEN);
  const docs = await seen.find({ pend: true, vol: { $type: "number" }, vt: { $type: "number" } }, { projection: { name: 1, vol: 1, vt: 1 } }).limit(20_000).toArray();
  // SCADA: adresa și poziția fiecărui dispozitiv; dispozitivele care nu sunt în `docs` devin rânduri fără volum
  const scada = new Map<string, { name: string; addr: string | null; la: number | null; lo: number | null }>();
  try {
    for await (const d of (await col<Document>(SCADA)).find({}, { projection: { name: 1, addr: 1, la: 1, lo: 1 } }).batchSize(5000)) {
      scada.set(String(d._id), { name: typeof d.name === "string" ? d.name : String(d._id), addr: typeof d.addr === "string" ? d.addr : null, la: typeof d.la === "number" ? d.la : null, lo: typeof d.lo === "number" ? d.lo : null });
    }
  } catch {
    /* fără SCADA: rămân doar contoarele din integrare, fără adresă */
  }
  const rows: PendingMeter[] = [];
  const have = new Set<string>();
  for (const d of docs) {
    const k = scadaKey(String(d._id));
    have.add(k);
    const sc = scada.get(k);
    rows.push({ key: String(d._id), contor: normalizeMeterName(String(d.name ?? d._id)), vol: Number(d.vol), vt: Number(d.vt), addr: sc?.addr ?? null, la: sc?.la ?? null, lo: sc?.lo ?? null });
  }
  for (const [k, sc] of scada) if (!have.has(k)) rows.push({ key: k, contor: normalizeMeterName(sc.name), vol: null, vt: null, addr: sc.addr, la: sc.la, lo: sc.lo });
  if (!rows.length) return EMPTY;
  rows.sort((a, b) => a.contor.localeCompare(b.contor, "ro", { numeric: true }));
  // volumele se schimbă la mesaje: cât timp există contoare în așteptare (cu volum), versiunea se schimbă din 30 în 30 de minute; mulțimea dispozitivelor din SCADA se schimbă rar
  const bucket = docs.length ? Math.floor(Date.now() / BUCKET_MS) : 0;
  const version = `p${rows.length}.${createHash("sha1").update(rows.map((r) => r.key + (r.addr ?? "") + (r.la ?? "")).join("|") + ":" + bucket).digest("hex").slice(0, 10)}`;
  return { version, rows };
}

/** Contoarele în așteptare (cu volum), din memorie; o eroare de citire nu strică lista de contoare (se folosește ultima valoare bună, sau nimic). */
export async function getPendingMeters(): Promise<PendingMap> {
  if (DEMO || !process.env.DATABASE_URL) return EMPTY;
  const s = g.__pendingMeters;
  if (s && Date.now() - s.at < TTL_MS) return s.val;
  if (s?.p) return s.p;
  const p = load()
    .catch((e) => {
      console.error("[lorawan-pending] citirea a eșuat:", e instanceof Error ? e.message : e);
      return g.__pendingMeters?.val ?? EMPTY;
    })
    .then((val) => {
      g.__pendingMeters = { at: Date.now(), val, p: null };
      return val;
    });
  g.__pendingMeters = { at: s?.at ?? 0, val: s?.val ?? EMPTY, p };
  return p;
}

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Chisinau", year: "numeric", month: "2-digit", day: "2-digit" });

/** Cheile (numărul contorului, fără „S” și fără zerouri) ale contoarelor deja existente în lista de contoare: un contor în așteptare care a apărut între timp în 1C nu se mai arată de două ori. */
export function existingKeys(rows: ArrayLike<{ 2: string }>): Set<string> {
  const have = new Set<string>();
  for (let i = 0; i < rows.length; i++) for (const k of scadaKeysFor(rows[i][2])) have.add(k);
  return have;
}

/** Rândul din lista de contoare pentru un contor LoRaWAN fără abonat în 1C (sursa 2). Indexul e volumul rotunjit la întreg, ca la orice citire LoRaWAN. */
export function pendingTuple(p: PendingMeter, metro: Map<string, string>, issues: Map<string, string>): MeterTuple {
  const id = `l:${p.key}`;
  return [
    id, null, p.contor, "Fără abonat în 1C", null, null,
    p.addr, null, null, null, null, null,
    null, null, p.vol == null ? null : lwIndex(p.vol), p.vt == null ? null : dayFmt.format(new Date(p.vt)), null,
    LORAWAN_LABEL, null, null, null, null,
    null, 1, 2,
    // partea plătitorului: nimic (telefon, email, cont portal, casnic, factură…), apoi sector, sector 1C, verificare metrologică, neregulă
    null, null, 0, 0,
    null, null, null, null, null,
    null,
    null,
    metro.get(id) ?? null,
    issues.get(id) ?? null,
  ];
}
