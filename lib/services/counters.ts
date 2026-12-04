import "server-only";
import type { Document } from "mongodb";
import { countersOf, lostOf, newStream, observe, summarize, type CStream, type PrevRun } from "../integration-counter";
import { col } from "../mongo-raw";

/**
 * Verificarea continuității (vezi lib/integration-counter.ts): numerele de pe mesaje se înregistrează la PRIMIRE, după ce mesajele au fost salvate durabil și
 * înainte de răspunsul „primit”. Starea fluxurilor stă în colecția `integration_counters` (un document pe flux), nu în memorie: în cluster mesajele aceluiași flux ajung la procese
 * diferite. Fiecare actualizare e „citește, aplică, scrie dacă nimeni n-a scris între timp” (câmpul `rev`); dacă scrierea eșuează, cererea eșuează (⇒ se reîncearcă).
 */
export const COUNTERS = process.env.INTEGRATION_COUNTERS_COLLECTION || "integration_counters";
const g = globalThis as unknown as { __counters?: { chain: Promise<unknown> } };
const st = () => (g.__counters ??= { chain: Promise.resolve() });

/** Scrierile procesului trec printr-o coadă, în ordinea sosirii (nu se calcă între ele; cu alte procese le arbitrează `rev`). */
function queued(run: () => Promise<unknown>): Promise<unknown> {
  const s = st();
  const next = s.chain.then(run);
  s.chain = next.catch(() => undefined);
  return next;
}

type Stored = Omit<CStream, "id"> & { _id: string; rev?: number };
const fromDoc = ({ _id, rev: _rev, ...rest }: Stored): CStream => ({ ...(rest as Omit<CStream, "id">), id: String(_id) });
type Found = ReturnType<typeof countersOf>[number];

async function applyStream(id: string, list: Found[], now: number): Promise<void> {
  const coll = await col<Document>(COUNTERS);
  for (let attempt = 0; attempt < 50; attempt++) {
    const doc = (await coll.findOne({ _id: id as never })) as unknown as Stored | null;
    let cur: CStream | null = doc ? fromDoc(doc) : null;
    for (const f of list) {
      if (!cur) cur = newStream(f.stream, f.field, f.value, now);
      else if (observe(cur, f.value, now) === "restart") {
        // expeditorul și-a șters contorul și o ia de la capăt: seria veche rămâne ca rezumat, seria nouă începe de la acest număr
        const fresh: CStream = newStream(f.stream, f.field, f.value, now);
        fresh.prev = [...(cur.prev ?? []), summarize(cur)].slice(-5);
        cur = fresh;
      }
    }
    const { id: _id, ...rest } = cur as CStream;
    const next = { ...rest, rev: (doc?.rev ?? 0) + 1 };
    const writeConcern = { w: 1 as const, j: true };
    try {
      if (!doc) {
        await coll.insertOne({ _id: id as never, ...next }, { writeConcern });
        return;
      }
      const res = await coll.replaceOne({ _id: id as never, rev: (doc.rev ?? null) as never }, next, { writeConcern });
      if (res.matchedCount) return;
    } catch (e) {
      if ((e as { code?: number }).code !== 11000) throw e; // alt proces a creat fluxul chiar acum: reluăm
    }
    await new Promise((r) => setTimeout(r, Math.random() * 20));
  }
  throw new Error(`[integration] starea fluxului ${id} se schimbă prea des`);
}

/** Înregistrează numerele din mesajele tocmai salvate. Aruncă dacă starea nu se poate salva. */
export async function trackCounters(items: unknown[], now: number): Promise<void> {
  const found = items.flatMap(countersOf);
  if (!found.length) return;
  const byStream = new Map<string, Found[]>();
  for (const f of found) {
    const list = byStream.get(f.stream);
    if (list) list.push(f);
    else byStream.set(f.stream, [f]);
  }
  await queued(() => Promise.all([...byStream].map(([id, list]) => applyStream(id, list, now))));
}

export type CounterRow = {
  id: string; field: string; first: number; last: number; expected: number; received: number; lost: number; dup: number; late: number;
  gaps: { from: number; to: number; size: number; at: number }[]; hiddenGaps: number; firstAt: number; lastAt: number;
  /** seriile anterioare (repornite automat când numărul a scăzut) */
  prev: PrevRun[];
};

export async function counterReport(): Promise<{ streams: CounterRow[] }> {
  const docs = (await (await col<Document>(COUNTERS)).find({}).toArray()) as unknown as Stored[];
  const rows = docs.map(fromDoc).map((s): CounterRow => {
    const gaps = s.missing.slice(-100).reverse().map(([from, to, at]) => ({ from, to, size: to - from + 1, at }));
    return {
      id: s.id, field: s.field, first: s.first, last: s.max, expected: s.max - s.first + 1, received: s.received, lost: lostOf(s), dup: s.dup, late: s.late,
      gaps, hiddenGaps: Math.max(0, s.missing.length - gaps.length) + (s.dropped ? 1 : 0), firstAt: s.firstAt, lastAt: s.lastAt, prev: s.prev ?? [],
    };
  });
  rows.sort((a, b) => b.lastAt - a.lastAt);
  return { streams: rows };
}

/** „Test nou”: șterge un flux (sau toate). */
export async function resetCounters(id: string | "all"): Promise<void> {
  await queued(async () => {
    const coll = await col<Document>(COUNTERS);
    if (id === "all") await coll.deleteMany({});
    else await coll.deleteOne({ _id: id as never });
  });
}
