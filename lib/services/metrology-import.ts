import "server-only";
import { prisma } from "../prisma";
import { meterIdsOf } from "../queries/meters";
import { todayKey, DEFAULT_TZ } from "../date";
import { cleanMetrologyDate, daysUntil, earliestKey, metrologyDate, metrologyDueKey, metrologyKey, metrologyStage, metrologyStageKey, metrologyVerifiedKey, METROLOGY_STAGES } from "../metrology";
import { dropMetrologyCache } from "./metrology";
import { invalidatePayers } from "./payer-cache";

/**
 * Verificarea metrologică din 1C: pentru fiecare contor ACTIV cu „СледующаяПоверка” (scadența următoarei verificări), scrie data verificării (= scadența − 5 ani) în `MeterMetrology`
 * și ține la zi `Client.metrologyDueAt` (coloana și filtrul din Plătitori).
 *
 *  - datele din 1C câștigă mereu, ca la telefon, email și nume: o dată introdusă manual de personal e înlocuită cu cea din 1C când diferă (rândul devine „din 1C”: `userId` gol);
 *  - un contor fără dată în 1C nu șterge nimic;
 *  - la rândurile CREATE acum din 1C, etapele de notificare deja atinse se marchează ca trimise: prima încărcare în masă nu trimite deodată SMS / email la sute de plătitori;
 *    etapele următoare (30 și 10 zile) pleacă normal, iar o dată schimbată ulterior de 1C reia etapele de la capăt.
 */
export type MetrologyRecord = { clientId: string | null; contPersonal: string | null; nrContract: string | null; nume: string | null; meters: unknown };
export type MetrologyImportResult = { created: number; updated: number; unchanged: number; /** din cele `updated`: câte erau introduse manual și au fost înlocuite cu data din 1C */ replacedManual: number; clientsUpdated: number };

const CHUNK = 400;
/** Etapele de notificare deja atinse pentru scadența (verificare + 5 ani), marcate ca trimise. */
const reachedStages = (verified: string, today: string): string[] => {
  const due = metrologyDueKey(verified);
  const stage = metrologyStage(daysUntil(due, today));
  return stage ? METROLOGY_STAGES.filter((s) => s >= stage).map((s) => metrologyStageKey(due, s)) : [];
};
const chunks = <T,>(a: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

export async function syncMetrologyFromOneC(records: MetrologyRecord[]): Promise<MetrologyImportResult> {
  const res: MetrologyImportResult = { created: 0, updated: 0, unchanged: 0, replacedManual: 0, clientsUpdated: 0 };
  const wanted = new Map<string, { contor: string; clientId: string | null; due: string }>();
  const removed = new Set<string>();
  for (const rec of records) {
    for (const { id, meter } of meterIdsOf({ contPersonal: rec.contPersonal, nrContract: rec.nrContract, nume: rec.nume, meters: rec.meters, readings: [], lines: [] })) {
      if (meter.dataScoatere) { removed.add(id); continue; }
      const due = cleanMetrologyDate(meter.urmatoareaVerificare ?? null);
      if (due) wanted.set(id, { contor: meter.contor, clientId: rec.clientId, due });
    }
  }
  if (wanted.size === 0) return res;

  const existing = new Map<string, { id: string; verified: string | null; userId: string | null; clientId: string | null }>();
  for (const ids of chunks([...wanted.keys()], CHUNK)) {
    const rows = await prisma.meterMetrology.findMany({ where: { meterId: { in: ids } }, select: { id: true, meterId: true, verifiedAt: true, userId: true, clientId: true } });
    for (const r of rows) existing.set(r.meterId, { id: r.id, verified: metrologyKey(r.verifiedAt), userId: r.userId, clientId: r.clientId });
  }

  const today = todayKey(DEFAULT_TZ);
  const creates: { meterId: string; contor: string; clientId: string | null; verifiedAt: Date; notified: string[] }[] = [];
  const updates: { id: string; data: { contor: string; clientId: string | null; verifiedAt: Date; notified: string[]; userId: null; userName: null } }[] = [];
  const touched = new Set<string>();
  for (const [meterId, w] of wanted) {
    const verified = metrologyVerifiedKey(w.due);
    const old = existing.get(meterId);
    if (old) {
      if (old.verified === verified) { res.unchanged++; continue; }
      // prima preluare a unei date introduse manual: etapele deja atinse nu se retrimit (altfel prima sincronizare ar anunța în masă); o dată schimbată ulterior de 1C reia etapele
      if (old.userId) res.replacedManual++;
      updates.push({ id: old.id, data: { contor: w.contor, clientId: w.clientId, verifiedAt: metrologyDate(verified), notified: old.userId ? reachedStages(verified, today) : [], userId: null, userName: null } });
    } else {
      creates.push({ meterId, contor: w.contor, clientId: w.clientId, verifiedAt: metrologyDate(verified), notified: reachedStages(verified, today) });
    }
    if (w.clientId) touched.add(w.clientId);
    if (old?.clientId && old.clientId !== w.clientId) touched.add(old.clientId);
  }

  for (const part of chunks(creates, CHUNK)) {
    const r = await prisma.meterMetrology.createMany({ data: part.map((c) => ({ ...c, clientId: c.clientId ?? undefined })) });
    res.created += r.count;
  }
  for (const part of chunks(updates, 25)) {
    await Promise.all(part.map((u) => prisma.meterMetrology.update({ where: { id: u.id }, data: { ...u.data, clientId: u.data.clientId ?? undefined } })));
    res.updated += part.length;
  }
  if (creates.length === 0 && updates.length === 0) return res;

  // scadența plătitorului = cea mai apropiată dintre contoarele lui active
  for (const ids of chunks([...touched], 300)) {
    const [rows, clients] = await Promise.all([
      prisma.meterMetrology.findMany({ where: { clientId: { in: ids } }, select: { clientId: true, meterId: true, verifiedAt: true } }),
      prisma.client.findMany({ where: { id: { in: ids } }, select: { id: true, metrologyDueAt: true } }),
    ]);
    const keys = new Map<string, (string | null)[]>();
    for (const r of rows) {
      if (!r.clientId || removed.has(r.meterId)) continue;
      const k = metrologyKey(r.verifiedAt);
      (keys.get(r.clientId) ?? keys.set(r.clientId, []).get(r.clientId)!).push(k ? metrologyDueKey(k) : null);
    }
    const changes = clients.map((c) => ({ c, due: earliestKey(keys.get(c.id) ?? []) })).filter((x) => metrologyKey(x.c.metrologyDueAt) !== x.due);
    for (const part of chunks(changes, 25)) {
      await Promise.all(part.map((x) => prisma.client.update({ where: { id: x.c.id }, data: { metrologyDueAt: x.due ? metrologyDate(x.due) : null } }).catch(() => {})));
      res.clientsUpdated += part.length;
    }
  }
  dropMetrologyCache();
  if (res.clientsUpdated) await invalidatePayers();
  return res;
}
