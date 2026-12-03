import "server-only";
import type { Document } from "mongodb";
import { col } from "../mongo-raw";
import { SEEN, type SeenRow } from "./integration";
import { lorawanMatcher } from "./lorawan";

/**
 * „De la care contoare vin datele”: TOATE contoarele care au trimis prin integrare, pe pagini (pentru lista derulantă din pagina Integrare), cele mai recente primele.
 * Citire ușoară: index pe `last`, pagini de câteva zeci de rânduri, filtru după număr, rezultate reținute câteva secunde pe server. Doar citire.
 * Plătitorul vine din potrivirea cu contoarele din CRM (aceeași ca la extragerea LoRaWAN).
 */
export type SeenPage = { total: number; skip: number; rows: SeenRow[] };
const TTL_MS = 4000;
const cache = new Map<string, { at: number; v: SeenPage }>();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `onlyPending`: doar contoarele care nu sunt încă în CRM (volumul lor așteaptă un plătitor). */
export async function seenPage(skip: number, limit: number, q = "", onlyPending = false): Promise<SeenPage> {
  const sk = Math.max(0, Math.min(5_000_000, Math.floor(skip) || 0));
  const lim = Math.max(1, Math.min(200, Math.floor(limit) || 100));
  const t = q.trim().slice(0, 60);
  const key = `${sk}|${lim}|${t}|${onlyPending ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;

  const coll = await col<Document>(SEEN);
  const filter: Document = t ? { $or: [{ _id: new RegExp(esc(t), "i") }, { eui: new RegExp(esc(t), "i") }] } : {};
  if (onlyPending) filter.pend = true;
  const [total, docs, classify] = await Promise.all([
    t || onlyPending ? coll.countDocuments(filter) : coll.estimatedDocumentCount(),
    coll.find(filter, { projection: { n: 1, last: 1, vol: 1, name: 1 } }).sort({ last: -1 }).skip(sk).limit(lim).toArray(),
    lorawanMatcher(),
  ]);
  const now = new Date();
  const rows: SeenRow[] = docs.map((d) => {
    const id = String(d._id);
    const c = classify({ name: id, volume: 1, ts: now });
    return { id, name: String(d.name ?? id), branch: c.kind === "found" ? c.hits[0]?.name ?? null : null, n: Number(d.n) || 0, last: Number(d.last) || 0, vol: typeof d.vol === "number" ? d.vol : null, known: c.kind === "found" };
  });
  const v: SeenPage = { total, skip: sk, rows };
  cache.set(key, { at: Date.now(), v });
  if (cache.size > 60) cache.delete(cache.keys().next().value as string);
  return v;
}
