/**
 * pm2 în mod cluster: mai multe procese ale aplicației pe același server (vezi ecosystem.config.js). Fiecare are memoria lui, deci:
 *  - munca de fundal (cronurile din instrumentation.ts, coada integrării) o face DOAR procesul principal (`NODE_APP_INSTANCE` = 0, dat de pm2);
 *  - un proces care schimbă date ținute în memorie le anunță pe celelalte printr-un fișier mic din logs/cluster/ (un fișier pe subiect, rescris la fiecare schimbare);
 *    ele îl citesc înainte să servească din cache, deci modificarea se vede imediat în toate procesele, fără baza de date și fără alte servicii.
 * Fără pm2 (dev, `npm run start`, Vercel) variabila lipsește: proces unic, nimic de anunțat, nicio scriere pe disc.
 */
import fs from "node:fs";
import path from "node:path";

const shared = (): boolean => process.env.NODE_APP_INSTANCE !== undefined && !process.env.VERCEL;
const instance = (): string => process.env.NODE_APP_INSTANCE ?? "0";
const dir = (): string => path.join(process.cwd(), "logs", "cluster");

export const inCluster = (): boolean => shared();
/** Procesul care face munca de fundal. Fără pm2 e singurul proces. */
export const isPrimaryInstance = (): boolean => instance() === "0";
/** Câte procese are aplicația (dat de ecosystem.config.js). */
export const instanceCount = (): number => Math.max(1, Math.floor(Number(process.env.CRM_INSTANCES)) || 1);

type State = { seen: Map<string, string>; seq: number; timers: Map<string, ReturnType<typeof setTimeout>> };
const g = globalThis as unknown as { __cluster?: State };
const S: State = (g.__cluster ??= { seen: new Map(), seq: 0, timers: new Map() });

function read(file: string): string {
  try {
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

/** Scriere atomică (fișier temporar + redenumire): un cititor nu vede niciodată jumătate de fișier. Nu aruncă. */
function write(name: string, body: string): void {
  try {
    fs.mkdirSync(dir(), { recursive: true });
    const file = path.join(dir(), name);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error(`[cluster] nu am putut scrie ${name}:`, e instanceof Error ? e.message : e);
  }
}

/** Marcajul curent al unui subiect („” fără pm2 sau dacă nu s-a anunțat nimic): se schimbă la fiecare anunț, din orice proces. */
export const stampOf = (topic: string): string => (shared() ? read(path.join(dir(), topic)) : "");

/** Anunță celelalte procese că datele subiectului s-au schimbat. Se apelează DUPĂ ce scrierea în baza de date s-a terminat. */
export function announce(topic: string): void {
  if (!shared()) return;
  const before = S.seen.get(topic);
  const unread = before !== undefined && stampOf(topic) !== before; // alt proces a anunțat, iar aici încă nu s-a preluat: rămâne de preluat
  const stamp = `${instance()}.${process.pid}.${Date.now()}.${++S.seq}`;
  write(topic, stamp);
  if (!unread) S.seen.set(topic, stamp);
}

/** true o singură dată după ce ALT proces a anunțat subiectul. Fiecare subiect are un singur loc care îl verifică. */
export function changedElsewhere(topic: string): boolean {
  if (!shared()) return false;
  const now = stampOf(topic);
  const before = S.seen.get(topic);
  S.seen.set(topic, now);
  return before !== undefined && before !== now;
}

/** Publică starea acestui proces (cifrele paginii de integrare), cel mult o dată pe secundă. */
export function publishState(name: string, get: () => unknown): void {
  if (!shared() || S.timers.has(name)) return;
  const t = setTimeout(() => {
    S.timers.delete(name);
    write(`${name}.${instance()}.json`, JSON.stringify({ pid: process.pid, data: get() }));
  }, 1000);
  t.unref?.();
  S.timers.set(name, t);
}

/** Stările publicate de CELELALTE procese care încă rulează. */
export function peerStates<T>(name: string): T[] {
  if (!shared()) return [];
  const out: T[] = [];
  for (let i = 0; i < instanceCount(); i++) {
    if (String(i) === instance()) continue;
    try {
      const { pid, data } = JSON.parse(read(path.join(dir(), `${name}.${i}.json`))) as { pid: number; data: T };
      process.kill(pid, 0); // aruncă dacă procesul care a scris fișierul nu mai există (rămas de la o pornire veche)
      out.push(data);
    } catch {
      // procesul nu a publicat încă nimic
    }
  }
  return out;
}
