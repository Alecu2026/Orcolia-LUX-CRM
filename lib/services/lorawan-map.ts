import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "../prisma";
import { DEMO } from "../demo";
import { announce, changedElsewhere } from "../cluster";
import { currentPeriod } from "../meter-readings";

/**
 * Contoarele marcate LoRaWAN, pentru lista de contoare: id-ul contorului din CRM → ultimul volum primit și luna citirii salvate.
 * Mică (câteva mii de rânduri), ținută scurt în memorie; după fiecare extragere se golește (`invalidateLorawanMap`).
 */
export type LorawanEntry = { volume: number; ts: number; period: string | null };
export type LorawanMap = { version: string; map: Map<string, LorawanEntry> };

const TTL_MS = 60_000;
const g = globalThis as unknown as { __lorawanMap?: { val: LorawanMap | null; at: number; p: Promise<LorawanMap> | null } };
const slot = () => (g.__lorawanMap ??= { val: null, at: 0, p: null });

async function load(): Promise<LorawanMap> {
  const rows = await prisma.lorawanMeter.findMany({
    select: { id: true, volume: true, ts: true, period: true },
  });
  const map = new Map<string, LorawanEntry>();
  for (const r of rows) map.set(r.id, { volume: r.volume, ts: r.ts.getTime(), period: r.period });
  // Versiunea depinde DOAR de mulțimea contoarelor LoRaWAN (și de lună), nu de volumele / orele lor: lista de contoare folosește doar apartenența („e contor LoRaWAN”), iar volumele se
  // schimbă la fiecare mesaj primit prin API — dacă ar intra în versiune, lista de 49.000 de contoare s-ar reface în fiecare minut.
  const ids = createHash("sha1").update([...map.keys()].sort().join("|")).digest("hex").slice(0, 12);
  // luna intră în versiune: la trecerea în luna nouă citirea veche nu mai e „curentă”
  return { version: `${map.size}.${ids}.${currentPeriod()}`, map };
}

export async function getLorawanMap(): Promise<LorawanMap> {
  if (DEMO) return { version: "demo", map: new Map() };
  const s = slot();
  if (changedElsewhere("lorawan-map")) s.at = 0;
  if (s.val && Date.now() - s.at < TTL_MS) return s.val;
  if (s.p) return s.p;
  s.p = load()
    .then((v) => {
      s.val = v;
      s.at = Date.now();
      return v;
    })
    .catch((e) => {
      console.error("[lorawan] harta contoarelor:", e);
      return s.val ?? { version: "err", map: new Map<string, LorawanEntry>() };
    })
    .finally(() => {
      s.p = null;
    });
  return s.p;
}

export function invalidateLorawanMap(): void {
  const s = slot();
  s.val = null;
  s.at = 0;
  announce("lorawan-map");
}
