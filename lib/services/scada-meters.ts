import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Document } from "mongodb";
import sharp from "sharp";
import { DEMO } from "../demo";
import { col } from "../mongo-raw";
import { SCADA_KEYS, scadaKeysFor, toDoc, toInfo, type ScadaDoc, type ScadaInfo } from "../scada-meters";
import { latestTimeseries, queryDevices, scadaConfigured, timeseriesPage } from "../scada-tb";
import { deletePrivate, publicRoot, readPrivate, storePrivate } from "../storage";

/**
 * Datele contoarelor LoRaWAN din SCADA (ThingsBoard, doar CITIRE): locația, adresa de montare, antena care aude contorul și poza. Pentru TOATE contoarele (≈8000), nu doar pentru unul.
 *
 *  - `scada_meters` (un document pe contor, _id = numărul contorului fără „S” și fără zerouri în față): poziție, adresă, antenă (nume, semnal, distanță), referința pozei.
 *    Legătura cu un contor din CRM e numărul lui (vezi lib/scada-meters.ts): orice contor nou apare singur, imediat ce există în SCADA, fără nicio potrivire făcută de mână.
 *  - Datele (≈8 s pentru 8000 de contoare) se aduc o dată pe zi, la 22:30 (ora firmei), sau la cerere. Pozele sunt mari (4–5 MB fiecare în SCADA): se aduc pe rând, în fundal, doar noaptea
 *    (22:00–06:00) și DOAR dacă în mediu e SCADA_PHOTO_PULL=1; fiecare se convertește în WebP (cel mult 800 px, ≈25 KB; originalul din SCADA are 4–5 MB) și se păstrează în stocarea privată (UPLOAD_DIR/private/scada), servită doar după autentificare.
 *  - Un contor fără poză în SCADA se reîncearcă după 7 zile. Cheile de rețea ale contoarelor (AppKey, NwkSKey…) nu se cer și nu se păstrează niciodată.
 */
export const SCADA_COLLECTION = "scada_meters";
const STATE_COLLECTION = "scada_state";
const STATE_ID = "main";
const PHOTO_FOLDER = "scada";
const PHOTO_MAX_PX = Number(process.env.SCADA_PHOTO_MAX_PX) > 0 ? Number(process.env.SCADA_PHOTO_MAX_PX) : 800;
const PHOTO_CONCURRENCY = 3;
/** galeria (toate pozele din istoric): mai mari decât poza principală, ca să se poată citi indexul la zoom; implicit 1280 px, calitate 100 (≈250–400 KB fiecare, ≈9–16 GB în total) */
const GAL_MAX_PX = Number(process.env.SCADA_GALLERY_MAX_PX) > 0 ? Number(process.env.SCADA_GALLERY_MAX_PX) : 1280;
const GAL_QUALITY = Number(process.env.SCADA_GALLERY_QUALITY) >= 30 ? Math.min(100, Number(process.env.SCADA_GALLERY_QUALITY)) : 100;
/** amprenta setărilor galeriei: o galerie făcută cu alte setări se refac (și fișierele vechi se șterg) */
const GAL_VERSION = `${GAL_MAX_PX}-${GAL_QUALITY}`;
const GAL_CONCURRENCY = 2;
/** poze cerute o dată (4 × ≈5 MB): răspunsurile rămân de câteva zeci de MB */
const GAL_PAGE = 4;
const GAL_MAX_PAGES = 12;
const PHOTO_PAUSE_MS = 150;
const PHOTO_MIN_FREE_GB = Number(process.env.SCADA_PHOTO_MIN_FREE_GB) >= 0 ? Number(process.env.SCADA_PHOTO_MIN_FREE_GB) : 3;
/** după atâtea erori la același contor, poza lui nu se mai cere */
const PHOTO_MAX_ERRORS = 5;
const NIGHT_FROM = 22, NIGHT_TO = 6;
/** SCADA_PHOTO_PULL: „1” = pozele se aduc doar noaptea (22:00–06:00); „always” = oricând (pentru aducerea în masă) */
const photoPullOn = (): boolean => process.env.SCADA_PHOTO_PULL === "1" || process.env.SCADA_PHOTO_PULL === "always";
const PHOTO_TICK_BUDGET_MS = 3 * 60_000;

const deviceTypes = (): string[] => (process.env.SCADA_DEVICE_TYPES || "ACCahul_AXIOMA_W1_DP").split(",").map((s) => s.trim()).filter(Boolean);

type St = { running: boolean; photoRunning: boolean; galleryRunning: boolean; cache: { at: number; geo: Map<string, { la: number | null; lo: number | null; addr: string | null }> } | null };
const g = globalThis as unknown as { __scada?: St };
const st = (): St => (g.__scada ??= { running: false, photoRunning: false, galleryRunning: false, cache: null });

export type ScadaState = {
  lastRunAt: number | null; lastOk: boolean; lastTrigger: string; message: string; lastRunDay: string;
  lastPhotoAt: number | null; lastPhotoMessage: string;
  lastGalleryAt: number | null; lastGalleryMessage: string;
};
const emptyState = (): ScadaState => ({ lastRunAt: null, lastOk: true, lastTrigger: "", message: "", lastRunDay: "", lastPhotoAt: null, lastPhotoMessage: "", lastGalleryAt: null, lastGalleryMessage: "" });

async function readState(): Promise<ScadaState> {
  const d = await (await col<Document>(STATE_COLLECTION)).findOne({ _id: STATE_ID as never });
  return { ...emptyState(), ...(d ? (d as unknown as Partial<ScadaState>) : {}) };
}
async function saveState(patch: Partial<ScadaState>): Promise<void> {
  await (await col<Document>(STATE_COLLECTION)).updateOne({ _id: STATE_ID as never }, { $set: patch }, { upsert: true });
}

const tzFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Chisinau", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function localParts(d: Date): { day: string; hour: number; minute: number } {
  const p = Object.fromEntries(tzFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

export type SyncResult = { ok: true; message: string; total: number } | { ok: false; error: string };

/** Aduce din SCADA datele tuturor contoarelor (poziție, adresă, antenă) și le pune la zi în `scada_meters`; pozele deja luate rămân. O singură rulare pe moment. */
export async function syncScadaData(trigger: "timer" | "manual"): Promise<SyncResult> {
  if (DEMO) return { ok: false, error: "Mod demo." };
  if (!scadaConfigured()) return { ok: false, error: "Lipsesc SCADA_URL / SCADA_USER / SCADA_PASS în configurația serverului." };
  const s = st();
  if (s.running) return { ok: false, error: "O sincronizare rulează deja." };
  s.running = true;
  const t0 = Date.now();
  try {
    const coll = await col<Document>(SCADA_COLLECTION);
    await coll.createIndex({ syncedAt: 1 });
    let total = 0, withPos = 0, withAddr = 0, withGw = 0, skipped = 0;
    for await (const page of queryDevices(deviceTypes(), SCADA_KEYS)) {
      const ops = [];
      for (const e of page) {
        const d = toDoc(e, t0);
        if (!d) { skipped++; continue; }
        total++;
        if (d.la !== null) withPos++;
        if (d.addr) withAddr++;
        if (d.gw) withGw++;
        const { _id, ...rest } = d;
        ops.push({ updateOne: { filter: { _id: _id as never }, update: { $set: rest }, upsert: true } });
      }
      if (ops.length) await coll.bulkWrite(ops as never, { ordered: false });
    }
    // sănătate: o interogare care a întors aproape nimic nu are voie să șteargă ce știam (SCADA indisponibil / filtru greșit)
    let removed = 0;
    const known = await coll.estimatedDocumentCount();
    if (total >= 1000 && total >= known * 0.5) {
      const stale = await coll.find({ syncedAt: { $lt: t0 } }, { projection: { photo: 1, gal: 1 } }).toArray();
      for (const d of stale) {
        const x = d as unknown as ScadaDoc;
        if (x.photo?.id) await deletePrivate(x.photo.id).catch(() => {});
        for (const p of x.gal ?? []) await deletePrivate(p.id).catch(() => {});
      }
      if (stale.length) removed = (await coll.deleteMany({ _id: { $in: stale.map((x) => x._id) } as never })).deletedCount ?? 0;
    }
    s.cache = null;
    const message = `${total} contoare din SCADA: ${withPos} cu poziție, ${withAddr} cu adresă, ${withGw} cu antenă${skipped ? `, ${skipped} sărite (nume fără număr)` : ""}${removed ? `, ${removed} scoase (nu mai există în SCADA)` : ""} (${((Date.now() - t0) / 1000).toFixed(1)} s).`;
    await saveState({ lastRunAt: Date.now(), lastOk: true, lastTrigger: trigger, message, ...(trigger === "timer" ? { lastRunDay: localParts(new Date()).day } : {}) });
    console.log(`[scada] ${message}`);
    return { ok: true, message, total };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[scada] sincronizarea a eșuat:", error);
    await saveState({ lastRunAt: Date.now(), lastOk: false, lastTrigger: trigger, message: error.slice(0, 300) }).catch(() => {});
    return { ok: false, error };
  } finally {
    s.running = false;
  }
}

async function freeGb(): Promise<number | null> {
  try {
    const sf = await fs.statfs(path.dirname(publicRoot()));
    return (sf.bavail * sf.bsize) / 1e9;
  } catch {
    return null;
  }
}

/** Poza din SCADA (data URL, de obicei JPEG de 3072×4096 și 4–5 MB) → WebP micșorat (≈25 KB, de ~180 ori mai mic). null dacă nu e o imagine. */
async function shrink(value: string, px: number = PHOTO_MAX_PX, quality = 55): Promise<Buffer | null> {
  const m = /^data:image\/(?:jpeg|png|webp);base64,(.+)$/s.exec(value);
  if (!m) return null;
  return sharp(Buffer.from(m[1], "base64"), { failOn: "none" }).rotate().resize({ width: px, height: px, fit: "inside", withoutEnlargement: true }).webp({ quality, effort: 5, smartSubsample: true }).toBuffer();
}

/** contoarele a căror poză încă trebuie cerută: n-au poză, SCADA n-a spus „nu există” și n-au dat eroare de prea multe ori */
const PHOTO_NEEDED: Document = { photo: { $exists: false }, pn: { $exists: false }, pe: { $not: { $gte: PHOTO_MAX_ERRORS } } };

export type PhotoResult = { ok: true; message: string; saved: number; none: number; errors: number; remaining: number } | { ok: false; error: string };

/**
 * Aduce pozele contoarelor care n-au încă una (cel mult `budgetMs`, apoi se oprește și continuă la următoarea pornire). Descărcarea: 3 în paralel, cu pauză, ca să nu încarce SCADA și serverul.
 * Se oprește singură dacă discul are sub SCADA_PHOTO_MIN_FREE_GB liber (implicit 3) sau dacă SCADA nu răspunde (20 de erori la rând).
 */
export async function pullScadaPhotos(opts: { budgetMs?: number; limit?: number } = {}): Promise<PhotoResult> {
  if (DEMO) return { ok: false, error: "Mod demo." };
  if (!scadaConfigured()) return { ok: false, error: "Lipsesc SCADA_URL / SCADA_USER / SCADA_PASS în configurația serverului." };
  const s = st();
  if (s.photoRunning) return { ok: false, error: "Se aduc deja pozele." };
  s.photoRunning = true;
  const t0 = Date.now(), budget = opts.budgetMs ?? PHOTO_TICK_BUDGET_MS, limit = opts.limit ?? Infinity;
  let saved = 0, none = 0, errors = 0, consecutive = 0, why = "";
  try {
    const coll = await col<Document>(SCADA_COLLECTION);
    // o poză care a dat eroare (rețea / SCADA) nu se mai încearcă în aceeași rulare
    const failed = new Set<string>();
    const need = (): Document => ({ ...PHOTO_NEEDED, _id: { $nin: [...failed] } as never });
    // totul e adus: nu se mai cere nimic de la SCADA și nu se rescrie starea
    if (!(await coll.countDocuments(need(), { limit: 1 }))) return { ok: true, message: "Nu mai e nicio poză de adus.", saved: 0, none: 0, errors: 0, remaining: 0 };
    const once = async (d: ScadaDoc): Promise<void> => {
      try {
        const v = await latestTimeseries(d.tb, "images");
        // o imagine ilizibilă se tratează ca „fără poză” (nu se mai cere), nu ca eroare de rețea
        const buf = v ? await shrink(String(v.value)).catch(() => null) : null;
        if (!v || !buf) {
          await coll.updateOne({ _id: d._id as never }, { $set: { pn: Date.now() } });
          none++;
        } else {
          const f = await storePrivate(PHOTO_FOLDER, buf, `${d._id}.webp`);
          await coll.updateOne({ _id: d._id as never }, { $set: { photo: { id: f.id, at: v.ts } }, $unset: { pn: "" } });
          saved++;
        }
        consecutive = 0;
      } catch (e) {
        errors++;
        consecutive++;
        failed.add(d._id);
        await coll.updateOne({ _id: d._id as never }, { $inc: { pe: 1 } }).catch(() => {});
        if (errors <= 3) console.error(`[scada] poza contorului ${d._id}:`, e instanceof Error ? e.message : e);
      }
    };
    outer: while (Date.now() - t0 < budget && saved + none + errors < limit && consecutive < 20) {
      const free = await freeGb();
      if (free !== null && free < PHOTO_MIN_FREE_GB) { why = ` Oprit: pe disc au rămas doar ${free.toFixed(1)} GB liberi (minimum ${PHOTO_MIN_FREE_GB}).`; break; }
      const batch = (await coll.find(need()).sort({ _id: 1 }).limit(60).toArray()) as unknown as ScadaDoc[];
      if (!batch.length) break;
      for (let i = 0; i < batch.length; i += PHOTO_CONCURRENCY) {
        if (Date.now() - t0 >= budget || consecutive >= 20) break outer;
        await Promise.all(batch.slice(i, i + PHOTO_CONCURRENCY).map(once));
        await new Promise((r) => setTimeout(r, PHOTO_PAUSE_MS));
      }
    }
    if (consecutive >= 20) why = " Oprit: SCADA nu răspunde (20 de erori la rând).";
    const remaining = await coll.countDocuments(need());
    s.cache = null;
    const message = `${saved} poze aduse, ${none} contoare fără poză în SCADA${errors ? `, ${errors} erori` : ""}; au mai rămas ${remaining} de adus.${why} (${((Date.now() - t0) / 1000).toFixed(0)} s)`;
    await saveState({ lastPhotoAt: Date.now(), lastPhotoMessage: message });
    if (saved || errors) console.log(`[scada] ${message}`);
    return { ok: true, message, saved, none, errors, remaining };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[scada] aducerea pozelor a eșuat:", error);
    await saveState({ lastPhotoAt: Date.now(), lastPhotoMessage: error.slice(0, 300) }).catch(() => {});
    return { ok: false, error };
  } finally {
    s.photoRunning = false;
  }
}

/** contoarele a căror galerie (toate pozele din istoric) încă trebuie adusă: n-au galerie și n-au dat eroare de prea multe ori */
const GAL_NEEDED: Document = { $or: [{ gn: { $exists: false } }, { gv: { $ne: GAL_VERSION } }], ge: { $not: { $gte: PHOTO_MAX_ERRORS } } };

export type GalleryResult = { ok: true; message: string; meters: number; photos: number; errors: number; remaining: number } | { ok: false; error: string };

/**
 * Aduce, O SINGURĂ DATĂ, TOATE pozele din istoricul fiecărui contor din SCADA (de obicei 5–10: setul făcut la montare), convertite în WebP (1280 px, calitate 100; vezi GAL_MAX_PX / GAL_QUALITY). Se cer câte 4 odată, de la cea mai veche,
 * iar contorul se salvează doar când i-au venit toate (o eroare nu lasă o galerie pe jumătate). Cel mult `budgetMs` pe rulare, apoi continuă la următoarea pornire; 2 contoare în paralel, cu pauză.
 * Aceleași opriri ca la poza principală: disc aproape plin (SCADA_PHOTO_MIN_FREE_GB) sau SCADA care nu răspunde (20 de erori la rând). Când nu mai e nimic de adus nu pleacă nicio cerere.
 */
export async function pullScadaGallery(opts: { budgetMs?: number; limit?: number } = {}): Promise<GalleryResult> {
  if (DEMO) return { ok: false, error: "Mod demo." };
  if (!scadaConfigured()) return { ok: false, error: "Lipsesc SCADA_URL / SCADA_USER / SCADA_PASS în configurația serverului." };
  const s = st();
  if (s.galleryRunning) return { ok: false, error: "Se aduc deja pozele din istoric." };
  s.galleryRunning = true;
  const t0 = Date.now(), budget = opts.budgetMs ?? PHOTO_TICK_BUDGET_MS, limit = opts.limit ?? Infinity;
  let meters = 0, photos = 0, errors = 0, consecutive = 0, why = "";
  try {
    const coll = await col<Document>(SCADA_COLLECTION);
    const failed = new Set<string>();
    const need = (): Document => ({ ...GAL_NEEDED, _id: { $nin: [...failed] } as never });
    if (!(await coll.countDocuments(need(), { limit: 1 }))) return { ok: true, message: "Nu mai e nicio galerie de adus.", meters: 0, photos: 0, errors: 0, remaining: 0 };
    const once = async (d: ScadaDoc): Promise<void> => {
      const stored: string[] = [];
      try {
        const imgs: { at: number; buf: Buffer }[] = [];
        let from = 0;
        for (let page = 0; page < GAL_MAX_PAGES; page++) {
          const pts = await timeseriesPage(d.tb, "images", from, Date.now(), GAL_PAGE);
          for (const p of pts) {
            const buf = await shrink(String(p.value), GAL_MAX_PX, GAL_QUALITY).catch(() => null); // o imagine ilizibilă se sare
            if (buf) imgs.push({ at: p.ts, buf });
          }
          if (pts.length < GAL_PAGE) break;
          from = pts[pts.length - 1].ts + 1;
        }
        const gal: { id: string; at: number }[] = [];
        for (const im of imgs) {
          const f = await storePrivate(PHOTO_FOLDER, im.buf, `${d._id}-${im.at}.webp`);
          stored.push(f.id);
          gal.push({ id: f.id, at: im.at });
        }
        await coll.updateOne({ _id: d._id as never }, { $set: { gal, gn: Date.now(), gv: GAL_VERSION }, $unset: { ge: "" } });
        for (const old of d.gal ?? []) await deletePrivate(old.id).catch(() => {}); // galeria veche (alte setări) se șterge abia după ce cea nouă e salvată
        meters++;
        photos += gal.length;
        consecutive = 0;
      } catch (e) {
        errors++;
        consecutive++;
        failed.add(d._id);
        for (const id of stored) await deletePrivate(id).catch(() => {}); // fără galerie pe jumătate
        await coll.updateOne({ _id: d._id as never }, { $inc: { ge: 1 } }).catch(() => {});
        if (errors <= 3) console.error(`[scada] galeria contorului ${d._id}:`, e instanceof Error ? e.message : e);
      }
    };
    outer: while (Date.now() - t0 < budget && meters + errors < limit && consecutive < 20) {
      const free = await freeGb();
      if (free !== null && free < PHOTO_MIN_FREE_GB) { why = ` Oprit: pe disc au rămas doar ${free.toFixed(1)} GB liberi (minimum ${PHOTO_MIN_FREE_GB}).`; break; }
      const batch = (await coll.find(need()).sort({ _id: 1 }).limit(40).toArray()) as unknown as ScadaDoc[];
      if (!batch.length) break;
      for (let i = 0; i < batch.length; i += GAL_CONCURRENCY) {
        if (Date.now() - t0 >= budget || consecutive >= 20) break outer;
        await Promise.all(batch.slice(i, i + GAL_CONCURRENCY).map(once));
        await new Promise((r) => setTimeout(r, PHOTO_PAUSE_MS));
      }
    }
    if (consecutive >= 20) why = " Oprit: SCADA nu răspunde (20 de erori la rând).";
    const remaining = await coll.countDocuments(need());
    s.cache = null;
    const message = `${meters} contoare cu galerie (${photos} poze) aduse${errors ? `, ${errors} erori` : ""}; au mai rămas ${remaining} contoare.${why} (${((Date.now() - t0) / 1000).toFixed(0)} s)`;
    await saveState({ lastGalleryAt: Date.now(), lastGalleryMessage: message });
    if (meters || errors) console.log(`[scada] ${message}`);
    return { ok: true, message, meters, photos, errors, remaining };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("[scada] aducerea galeriei a eșuat:", error);
    await saveState({ lastGalleryAt: Date.now(), lastGalleryMessage: error.slice(0, 300) }).catch(() => {});
    return { ok: false, error };
  } finally {
    s.galleryRunning = false;
  }
}

/** Apelată din temporizatorul serverului (în fiecare minut). Din SCADA se aduce totul O SINGURĂ DATĂ: datele doar cât nu există încă nimic (o rulare eșuată se reîncearcă după 30 de minute),
 *  iar pozele (dacă SCADA_PHOTO_PULL e setat) până se termină. După aceea nu mai pleacă nicio cerere; „Sincronizează acum” rămâne pentru o aducere cerută de om. */
export async function checkScadaSchedule(now: Date = new Date()): Promise<void> {
  if (DEMO || !scadaConfigured()) return;
  const s = st();
  const { hour } = localParts(now);
  if (!s.running && !(await (await col<Document>(SCADA_COLLECTION)).estimatedDocumentCount())) {
    const state = await readState();
    if (state.lastRunAt === null || now.getTime() - state.lastRunAt >= 30 * 60_000) await syncScadaData("timer");
  }
  const window = process.env.SCADA_PHOTO_PULL === "always" || hour >= NIGHT_FROM || hour < NIGHT_TO;
  if (photoPullOn() && !s.photoRunning && !s.running && window) await pullScadaPhotos();
  // după poza principală, TOATE pozele din istoric (o singură dată, același program)
  if (photoPullOn() && !s.galleryRunning && !s.photoRunning && !s.running && window) await pullScadaGallery();
}

/* ───────── citire (fișa contorului, harta) ───────── */

const GEO_TTL_MS = 60_000;
async function geoMap() {
  const s = st();
  if (s.cache && Date.now() - s.cache.at < GEO_TTL_MS) return s.cache.geo;
  const geo = new Map<string, { la: number | null; lo: number | null; addr: string | null }>();
  for await (const d of (await col<Document>(SCADA_COLLECTION)).find({}, { projection: { la: 1, lo: 1, addr: 1 } }).batchSize(5000)) {
    geo.set(String(d._id), { la: typeof d.la === "number" ? d.la : null, lo: typeof d.lo === "number" ? d.lo : null, addr: typeof d.addr === "string" ? d.addr : null });
  }
  s.cache = { at: Date.now(), geo };
  return geo;
}

/**
 * Locația și adresa din SCADA pentru un contor din CRM (după numărul lui): folosite pe hartă și în lista „Citiri teren” doar când contorul n-are altă locație (GPS din teren) / adresă.
 * Fără SCADA configurat sau cu o eroare, întoarce null (nu strică lista).
 */
export async function scadaGeoLookup(): Promise<(contor: string) => { la: number | null; lo: number | null; addr: string | null } | null> {
  if (DEMO || !scadaConfigured()) return () => null;
  try {
    const m = await geoMap();
    return (contor) => {
      for (const k of scadaKeysFor(contor)) {
        const v = m.get(k);
        if (v) return v;
      }
      return null;
    };
  } catch (e) {
    console.error("[scada] harta de locații:", e instanceof Error ? e.message : e);
    return () => null;
  }
}

/** Tot ce se știe din SCADA despre un contor din CRM (locație, adresă, antenă, poză), după numărul lui; null dacă nu e în SCADA. */
export async function getScadaInfo(contor: string): Promise<ScadaInfo | null> {
  if (DEMO) return null;
  const keys = scadaKeysFor(contor);
  if (!keys.length) return null;
  const docs = (await (await col<Document>(SCADA_COLLECTION)).find({ _id: { $in: keys } as never }).toArray()) as unknown as ScadaDoc[];
  if (!docs.length) return null;
  const first = keys.map((k) => docs.find((d) => d._id === k)).find(Boolean) as ScadaDoc;
  return toInfo(first);
}

/** Poza micșorată a unui contor (WebP), după cheia lui din SCADA. */
export async function getScadaPhoto(key: string, n: number | null = null): Promise<Buffer | null> {
  if (DEMO || !/^[0-9A-Za-z_-]{1,40}$/.test(key)) return null;
  const d = (await (await col<Document>(SCADA_COLLECTION)).findOne({ _id: key as never }, { projection: { photo: 1, gal: 1 } })) as unknown as ScadaDoc | null;
  // `n` = a n-a poză din galerie (de la cea mai veche); fără el, poza principală (cea mai nouă, ≈800 px)
  const id = n === null ? d?.photo?.id : Number.isInteger(n) && n >= 0 ? d?.gal?.[n]?.id : undefined;
  return id ? readPrivate(id, PHOTO_FOLDER) : null;
}

export type ScadaStatus = ScadaState & {
  configured: boolean; photoPull: boolean; running: boolean; photoRunning: boolean;
  total: number; withPos: number; withPhoto: number; withoutPhoto: number; withAddr: number; withGw: number;
  /** galeria (toate pozele din istoric): contoare cu galerie adusă, poze în total, contoare rămase de adus, în curs */
  galleryMeters: number; galleryPhotos: number; galleryLeft: number; galleryRunning: boolean;
};

export async function getScadaStatus(): Promise<ScadaStatus> {
  const base: ScadaStatus = { ...emptyState(), configured: scadaConfigured(), photoPull: photoPullOn(), running: st().running, photoRunning: st().photoRunning, total: 0, withPos: 0, withPhoto: 0, withoutPhoto: 0, withAddr: 0, withGw: 0, galleryMeters: 0, galleryPhotos: 0, galleryLeft: 0, galleryRunning: st().galleryRunning };
  if (DEMO) return base;
  try {
    const coll = await col<Document>(SCADA_COLLECTION);
    const [state, total, withPos, withPhoto, withAddr, withGw, withoutPhoto, galleryMeters, galleryLeft, galleryAgg] = await Promise.all([
      readState(), coll.estimatedDocumentCount(), coll.countDocuments({ la: { $type: "number" } }), coll.countDocuments({ photo: { $exists: true } }),
      coll.countDocuments({ addr: { $type: "string" } }), coll.countDocuments({ gw: { $type: "object" } }), coll.countDocuments(PHOTO_NEEDED),
      coll.countDocuments({ gv: GAL_VERSION }), coll.countDocuments(GAL_NEEDED),
      coll.aggregate([{ $match: { gv: GAL_VERSION } }, { $group: { _id: null, n: { $sum: { $size: { $ifNull: ["$gal", []] } } } } }]).toArray(),
    ]);
    return { ...base, ...state, total, withPos, withPhoto, withoutPhoto, withAddr, withGw, galleryMeters, galleryLeft, galleryPhotos: Number(galleryAgg[0]?.n) || 0 };
  } catch (e) {
    console.error("[scada] starea:", e instanceof Error ? e.message : e);
    return base;
  }
}
