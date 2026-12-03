import "server-only";
import type { Document } from "mongodb";
import { DEMO } from "../demo";
import type { ActivityMap } from "../meter-activity";
import { col } from "../mongo-raw";
import { prisma } from "../prisma";
import { scadaKey, scadaKeysFor } from "../scada-meters";
import { SEEN } from "./integration";
import { SCADA_COLLECTION } from "./scada-meters";

/**
 * Ultima activitate a fiecărui contor LoRaWAN, din ce avem în baza noastră; se ia cel mai nou moment din:
 *  - mesajele primite prin Integrare API (în timp real);
 *  - contoarele LoRaWAN din CRM (extragerea zilnică și mesajele aplicate);
 *  - preluarea unică din SCADA (punctul de plecare: de atunci încoace datele vin din primele două).
 * Strat separat de lista de contoare (se schimbă des), ținut 60 s în memorie. Doar citire.
 */
export type MeterActivity = { at: number; m: ActivityMap };
const TTL_MS = 60_000;
const g = globalThis as unknown as { __meterActivity?: { val: MeterActivity | null; p: Promise<MeterActivity> | null } };
const slot = () => (g.__meterActivity ??= { val: null, p: null });

async function load(): Promise<MeterActivity> {
  const now = Date.now();
  const m: ActivityMap = {};
  const put = (key: string, last: number) => {
    if (!key) return;
    const t = last > 0 ? Math.min(last, now) : 0; // ceasul contorului poate merge înainte
    if (m[key] === undefined || t > m[key]) m[key] = t;
  };
  const scada = (await col<Document>(SCADA_COLLECTION)).find({}, { projection: { act: 1, "gw.at": 1 } }).batchSize(5000);
  for await (const d of scada) put(String(d._id), Math.max(Number(d.act) || 0, Number(d.gw?.at) || 0));
  const seen = (await col<Document>(SEEN)).find({}, { projection: { name: 1, last: 1 } }).batchSize(5000);
  for await (const d of seen) put(scadaKey(String(d.name ?? d._id)), Number(d.last) || 0);
  for (const r of await prisma.lorawanMeter.findMany({ select: { contor: true, ts: true } })) for (const k of scadaKeysFor(r.contor)) put(k, r.ts.getTime());
  return { at: now, m };
}

export async function getMeterActivity(): Promise<MeterActivity> {
  if (DEMO) return { at: Date.now(), m: {} };
  const s = slot();
  if (s.val && Date.now() - s.val.at < TTL_MS) return s.val;
  s.p ??= load()
    .then((v) => (s.val = v))
    .catch((e) => {
      console.error("[activitate] eșuat:", e);
      return s.val ?? { at: Date.now(), m: {} };
    })
    .finally(() => {
      s.p = null;
    });
  return s.p;
}
