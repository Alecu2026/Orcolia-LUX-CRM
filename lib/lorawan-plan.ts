import { LORAWAN_SOURCE, lwIndex, type LorawanRow, type LorawanStats } from "./lorawan";

/**
 * Calculul pur (fără baze de date) al citirilor și marcajelor LoRaWAN, folosit de extragerea zilnică și de mesajele primite pe API (vezi lib/services/lorawan.ts).
 */
/** EJSON pentru comenzile brute MongoDB: date și ObjectId. */
export const D = (d: Date) => ({ $date: d.toISOString() });
export const OID = (id: string | null) => (id && /^[0-9a-f]{24}$/i.test(id) ? { $oid: id } : null);

export type PlanRow = { id: string; contor: string; clientId: string | null; curr: number | null; currDate: string | null };
export type Known<R extends PlanRow = PlanRow> = { row: R; lw: LorawanRow; current: boolean };
export type Existing = {
  markedBy: Map<string, { volume: number; ts: Date; period: string | null; status: string; updatedAt: Date }>;
  readBy: Map<string, { value: number; source: string | null; readAt?: Date }>;
  lastBefore: Map<string, { value: number; readAt: Date }>;
};
/** Ce s-a întâmplat cu fiecare contor din CRM: citire salvată, neschimbată, citire de teren deja făcută (nu se suprascrie), transmisie din altă lună, oră în viitor. */
export type PlanOutcome = "saved" | "unchanged" | "field" | "stale" | "future";

/**
 * Calculul (în memorie, fără scrieri) al citirilor și marcajelor LoRaWAN: același pentru extragerea zilnică și pentru mesajele primite pe API (lib/services/integration.ts).
 * Citirea lunii se salvează doar dacă transmisia e din luna curentă, nu există o citire de teren (cititor / portal) și indexul rotunjit s-a schimbat; dacă indexul e același, dar transmisia e mai nouă,
 * se actualizează doar data citirii (readAt).
 */
export function planWrites(known: Known[], ex: Existing, period: string, now: Date, stats: LorawanStats): { readingOps: object[]; markOps: object[]; touched: Set<string>; outcomes: PlanOutcome[] } {
  const { markedBy, readBy, lastBefore } = ex;
  const readingOps: object[] = [];
  const markOps: object[] = [];
  const touched = new Set<string>();
  const outcomes: PlanOutcome[] = [];
  const nowMs = now.getTime();
  for (const { row, lw, current } of known) {
    let savedPeriod: string | null = markedBy.get(row.id)?.period ?? null;
    let outcome: PlanOutcome = "stale";
    if (current) {
      const ex = readBy.get(row.id);
      if (ex && ex.source == null) {
        stats.skippedField++;
        outcome = "field";
      } else if (ex && ex.source === LORAWAN_SOURCE && ex.value === lwIndex(lw.volume)) {
        stats.unchanged++;
        savedPeriod = period;
        outcome = "unchanged";
        // același index, dar o transmisie MAI NOUĂ: indexul rămâne, iar data citirii urmează ultima transmisie (nu o mutăm niciodată înapoi și nu acceptăm o oră din viitor)
        const t = lw.ts.getTime();
        if (ex.readAt && t > ex.readAt.getTime() && t <= nowMs + 10 * 60_000) {
          readingOps.push({ q: { meterId: row.id, period }, u: { $set: { readAt: D(lw.ts), updatedAt: D(now) } }, upsert: false });
          touched.add(row.clientId ?? "");
        }
      } else if (lw.ts.getTime() > nowMs + 10 * 60_000) {
        stats.errors++; // ora transmisiei e în viitor (ceasul dispozitivului)
        outcome = "future";
      } else {
        // indexul anterior: cel mai recent între 1C și o citire dintr-o lună dinainte
        let prev: number | null = row.curr;
        let prevDate = row.currDate;
        const lf = lastBefore.get(row.id);
        if (lf) {
          const fd = lf.readAt.toISOString().slice(0, 10);
          if (!prevDate || fd > prevDate) {
            prev = lf.value;
            prevDate = fd;
          }
        }
        if (prev != null && lwIndex(lw.volume) < prev) stats.lowerThanPrev++;
        readingOps.push({
          q: { meterId: row.id, period },
          u: {
            $set: {
              contor: row.contor, clientId: OID(row.clientId), value: lwIndex(lw.volume), prevValue: prev, readAt: D(lw.ts), lat: null, lng: null, accuracy: null, distanceM: null,
              userId: null, userName: "LoRaWAN", source: LORAWAN_SOURCE, verifiedAt: null, disputedAt: null, disputeNote: null, updatedAt: D(now),
            },
            $setOnInsert: { createdAt: D(now), avgConsum: null },
          },
          upsert: true,
        });
        stats.saved++;
        savedPeriod = period;
        touched.add(row.clientId ?? "");
        outcome = "saved";
      }
    }
    outcomes.push(outcome);
    const status = current ? "matched" : "stale";
    const cur = markedBy.get(row.id);
    if (!cur || cur.volume !== lw.volume || cur.ts.getTime() !== lw.ts.getTime() || cur.period !== savedPeriod || cur.status !== status) {
      markOps.push({
        q: { _id: row.id },
        u: { $set: { contor: lw.name, clientId: OID(row.clientId), volume: lw.volume, ts: D(lw.ts), period: savedPeriod, status, updatedAt: D(now) }, $setOnInsert: { createdAt: D(now) } },
        upsert: true,
      });
    } else if (nowMs - cur.updatedAt.getTime() > 7 * 86_400_000) {
      // neschimbat de mult: se reînnoiește „văzut”, ca să nu fie uitat după 45 de zile
      markOps.push({ q: { _id: row.id }, u: { $set: { updatedAt: D(now) } }, upsert: false });
    }
  }
  return { readingOps, markOps, touched, outcomes };
}
