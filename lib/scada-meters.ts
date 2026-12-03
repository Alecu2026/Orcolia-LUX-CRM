import { meterDigitCores, normalizeMeterName, stripLeadingZeros } from "./lorawan";
import type { TbEntity } from "./scada-tb";

/**
 * Datele contoarelor LoRaWAN din SCADA (ThingsBoard): locația, adresa de montare, antena care le aude și poza. Logică pură (fără baze de date și fără rețea), cod partajat server / browser.
 * Legătura cu contoarele din CRM e NUMĂRUL contorului: în SCADA „S10553409”, în CRM „10553409” (sau cu zerouri / text lângă el): cheia = numărul fără „S” și fără zerourile din față.
 */

/** Cheia unui contor din SCADA: numele fără „S” și fără zerourile din față („S09840657” → „9840657”). */
export const scadaKey = (name: string): string => stripLeadingZeros(normalizeMeterName(name));

/** Cheile sub care poate fi un contor din CRM în SCADA: numărul întreg și blocurile lui de cifre (contor „09840657-WC” → „9840657”). */
export function scadaKeysFor(contor: string): string[] {
  const out = new Set<string>();
  const whole = scadaKey(contor);
  if (whole) out.add(whole);
  for (const c of meterDigitCores(contor)) out.add(c);
  return [...out];
}

/** Poziție validă în Moldova (cu puțină rezervă); (0, 0) și orice în afară = fără poziție. */
export function validPos(la: unknown, lo: unknown): [number, number] | null {
  const a = typeof la === "number" ? la : typeof la === "string" && la.trim() !== "" ? Number(la) : NaN;
  const b = typeof lo === "number" ? lo : typeof lo === "string" && lo.trim() !== "" ? Number(lo) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && a > 45.3 && a < 48.7 && b > 26.5 && b < 30.4 ? [a, b] : null;
}

const RAD = Math.PI / 180;
/** Distanța pe sferă între două puncte, în km. */
export function distanceKm(a1: number, o1: number, a2: number, o2: number): number {
  const dLa = (a2 - a1) * RAD, dLo = (o2 - o1) * RAD;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a1 * RAD) * Math.cos(a2 * RAD) * Math.sin(dLo / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Antena (concentratorul) care a auzit ultima transmisie a contorului. */
export type ScadaGw = { id: string; name: string; la: number | null; lo: number | null; rssi: number | null; snr: number | null; at: number };

/** Ce se păstrează în CRM pentru un contor (colecția `scada_meters`, _id = cheia). */
export type ScadaDoc = {
  _id: string;
  tb: string;
  name: string;
  la: number | null;
  lo: number | null;
  /** adresa de montare din SCADA: „V. Stroescu, bl. 37, ap. 19” */
  addr: string | null;
  /** ultima activitate a contorului (ms) */
  act: number | null;
  gw: ScadaGw | null;
  /** distanța contor ↔ antenă (km), dacă se cunosc ambele poziții */
  km: number | null;
  /** poza: id-ul fișierului din stocarea privată și momentul pozei (ms) */
  photo?: { id: string; at: number } | null;
  /** galeria: TOATE pozele din istoricul SCADA (de la cea mai veche), aduse o singură dată; `gn` = momentul aducerii (lipsă = încă neadusă) */
  gal?: { id: string; at: number }[];
  /** setările cu care s-a făcut galeria (mărime-calitate, ex. „1280-100”): când se schimbă, galeria se refac singură */
  gv?: string;
  syncedAt: number;
};

/** Ce vede browserul (fără id-ul fișierului și fără nimic intern). */
export type ScadaInfo = {
  key: string;
  name: string;
  la: number | null;
  lo: number | null;
  address: string | null;
  lastActivity: number | null;
  gw: { name: string; rssi: number | null; snr: number | null; km: number | null; at: number } | null;
  hasPhoto: boolean;
  photoAt: number | null;
  /** momentele pozelor din galerie (de la cea mai veche), în ordinea în care se cer cu `?n=`; gol = nu e adusă / nu există */
  gallery: number[];
};

export const toInfo = (d: ScadaDoc): ScadaInfo => ({
  key: d._id,
  name: d.name,
  la: d.la,
  lo: d.lo,
  address: d.addr,
  lastActivity: d.act,
  gw: d.gw ? { name: d.gw.name, rssi: d.gw.rssi, snr: d.gw.snr, km: d.km, at: d.gw.at } : null,
  hasPhoto: !!d.photo,
  photoAt: d.photo?.at ?? null,
  gallery: (d.gal ?? []).map((x) => x.at),
});

/**
 * Numele antenei și distanța până la ea le vede DOAR super-administratorul, ca pagina „Antene”: pentru ceilalți se scot de pe server, nu doar se ascund în pagină.
 * Semnalul (RSSI / SNR) și momentul ultimei transmisii rămân pentru toți.
 */
export const scadaForViewer = (info: ScadaInfo | null, isSuperAdmin: boolean): ScadaInfo | null =>
  info && !isSuperAdmin && info.gw ? { ...info, gw: { ...info.gw, name: "", km: null } } : info;

/** Cheile cerute la SCADA pentru fiecare contor: DOAR câmpuri nesecrete (cheile de rețea — AppKey, NwkSKey, AppSKey, EncryptionKey — nu se cer și nu se păstrează niciodată). */
export const SCADA_KEYS = [
  { type: "SERVER_ATTRIBUTE", key: "latitude" }, { type: "SERVER_ATTRIBUTE", key: "longitude" },
  { type: "SERVER_ATTRIBUTE", key: "Adresa" }, { type: "SERVER_ATTRIBUTE", key: "BlocNr" }, { type: "SERVER_ATTRIBUTE", key: "ApartmentNr" },
  { type: "SERVER_ATTRIBUTE", key: "lastActivityTime" },
  { type: "TIME_SERIES", key: "GW_ConcentratorID" }, { type: "TIME_SERIES", key: "GW_ConcentratorName" }, { type: "TIME_SERIES", key: "GW_rssi" }, { type: "TIME_SERIES", key: "GW_loRaSNR" },
  { type: "TIME_SERIES", key: "GW_latitude" }, { type: "TIME_SERIES", key: "GW_longitude" },
] as const;

const txt = (v: unknown): string => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Adresa de montare: „V. Stroescu, bl. 37, ap. 19” (părțile goale se sar; „0” la bloc / apartament înseamnă „fără”). */
export function composeAddr(street: unknown, bloc: unknown, ap: unknown): string | null {
  const s = txt(street), b = txt(bloc), a = txt(ap);
  const out = [s, b && b !== "0" ? `bl. ${b}` : "", a && a !== "0" ? `ap. ${a}` : ""].filter(Boolean).join(", ");
  return out || null;
}

/** Un dispozitiv din SCADA → documentul păstrat. null dacă numele nu e un număr de contor. */
export function toDoc(e: TbEntity, now: number): Omit<ScadaDoc, "photo"> | null {
  const key = scadaKey(e.name);
  if (!key || !/\d{4,}/.test(key)) return null;
  const L = e.latest;
  const pos = validPos(L.latitude?.value, L.longitude?.value);
  const gpos = validPos(L.GW_latitude?.value, L.GW_longitude?.value);
  const gwName = txt(L.GW_ConcentratorName?.value), gwId = txt(L.GW_ConcentratorID?.value);
  const gw: ScadaGw | null = gwName || gwId ? { id: gwId, name: gwName || gwId, la: gpos?.[0] ?? null, lo: gpos?.[1] ?? null, rssi: num(L.GW_rssi?.value), snr: num(L.GW_loRaSNR?.value), at: L.GW_ConcentratorName?.ts ?? L.GW_rssi?.ts ?? 0 } : null;
  const km = pos && gpos ? Math.round(distanceKm(pos[0], pos[1], gpos[0], gpos[1]) * 100) / 100 : null;
  return {
    _id: key,
    tb: e.id,
    name: e.name,
    la: pos?.[0] ?? null,
    lo: pos?.[1] ?? null,
    addr: composeAddr(L.Adresa?.value, L.BlocNr?.value, L.ApartmentNr?.value),
    act: num(L.lastActivityTime?.value),
    gw,
    km,
    syncedAt: now,
  };
}

/** Linkuri care deschid locația în aplicațiile de hartă (pe telefon se deschide aplicația, dacă e instalată). */
export function mapLinks(la: number, lo: number): { osm: string; google: string; waze: string } {
  const ll = `${la.toFixed(6)},${lo.toFixed(6)}`;
  return {
    osm: `https://www.openstreetmap.org/?mlat=${la.toFixed(6)}&mlon=${lo.toFixed(6)}#map=18/${la.toFixed(6)}/${lo.toFixed(6)}`,
    google: `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=driving`,
    waze: `https://waze.com/ul?ll=${ll}&navigate=yes&zoom=17`,
  };
}
