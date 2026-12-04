import "server-only";
import { announce, changedElsewhere } from "./cluster";

/**
 * Hărțile mici păstrate în memorie pentru paginile de detaliu (nume de utilizatori / echipe / proiecte / categorii — vezi `taskLookups` în lib/queries/tasks.ts — și lista de categorii)
 * se golesc imediat ce se scrie pe User / Team / Project / Category (extensia Prisma din lib/prisma.ts), nu doar la expirarea timpului. Singurul import e lib/cluster.ts (anunțul către celelalte procese), ca să poată fi folosit din lib/prisma.ts.
 * O încărcare pornită înainte de scriere nu mai ajunge în memorie (epocă). Starea stă pe `globalThis` (pachetele Next de producție nu partajează variabilele de modul).
 */
const g = globalThis as unknown as { __lookupEpoch?: number; __apptEpoch?: number; __clientEpoch?: number; __clientSearchEpoch?: number; __taskLookups?: unknown; __categoryList?: unknown };

const lookup = (): number => g.__lookupEpoch ?? 0;
const appt = (): number => g.__apptEpoch ?? 0;
const client = (): number => g.__clientEpoch ?? 0;
const search = (): number => g.__clientSearchEpoch ?? 0;

function dropLookups(): void {
  g.__lookupEpoch = lookup() + 1;
  g.__apptEpoch = appt() + 1;
  g.__taskLookups = undefined;
  g.__categoryList = undefined;
}

/** Preia o scriere făcută în alt proces din cluster. De apelat înainte de a citi direct `__taskLookups` / `__categoryList`. */
export function syncLookups(): void {
  if (changedElsewhere("lookup")) dropLookups();
}

export function lookupEpoch(): number {
  syncLookups();
  return lookup();
}

/** Epoca programărilor (lib/services/appointment-cache.ts): crește la orice scriere pe Appointment și pe User/Team/Project/Category (numele din liste). */
export function apptEpoch(): number {
  syncLookups();
  if (changedElsewhere("appt")) g.__apptEpoch = appt() + 1;
  return appt();
}
export function bumpApptEpoch(): void {
  g.__apptEpoch = appt() + 1;
  announce("appt");
}

/** Epoca listei de clienți (lib/services/client-cache.ts): crește la orice scriere pe Client. */
export function clientEpoch(): number {
  if (changedElsewhere("client")) g.__clientEpoch = client() + 1;
  return client();
}
export function bumpClientEpoch(): void {
  g.__clientEpoch = client() + 1;
  announce("client");
}

/** Epoca indexului de căutare a clienților (lib/services/client-search.ts): crește doar la ce schimbă rezultatul căutării — client creat / șters sau cu nume / telefon schimbat. */
export function clientSearchEpoch(): number {
  if (changedElsewhere("client-search")) g.__clientSearchEpoch = search() + 1;
  return search();
}
export function bumpClientSearchEpoch(): void {
  g.__clientSearchEpoch = search() + 1;
  announce("client-search");
}

export function clearLookupMemory(): void {
  dropLookups();
  announce("lookup");
}
