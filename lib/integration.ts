import { eventToMsg, looksLikeEvent, looksLikeUplink, nameKey, normTs, uplinkToMsg } from "./integration-uplink";

export { normTs };

/**
 * INTEGRARE: mesaje de contor primite DIRECT de la rețeaua LoRaWAN / antene (`POST /api/integration`). Formele acceptate (toate ajung în același `IntegrationMsg`):
 *  1. forma documentului de contor: { tb: { name }, attrs?: { devEUI }, tel: { <cheie>: { t: <moment ms>, v: <valoare> } } } — volumul în `tel.Volume_m3_Total` (m³);
 *  2. forma listei LoRaWAN (/tocrm): { name: "S09840657", volume_m3: 31.259, ts: 1793538001000 } (sau `ts_string`);
 *  3. uplink-ul brut ChirpStack (vezi integration-uplink.ts) și evenimentele de stare ale serverului LoRaWAN.
 * Contorul se identifică prin număr (numele, fără prefixul „S”) sau prin devEUI (învățat din mesajele care au și nume, și devEUI).
 * Fără rețea, fără baze de date: funcții pure.
 */
export const MAX_BATCH = 1000;
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_TEL = 100, MAX_ATTRS = 200, MAX_BILL = 60, MAX_STR = 512;
const KEY = /^[A-Za-z0-9_:. -]{1,64}$/;
/** chei care nu se păstrează niciodată (chei de rețea LoRaWAN, secrete) */
const SENSITIVE = /key|secret|token|pass|credential|nwk|appskey/i;
const FUTURE_MS = 36 * 3_600_000;

/** O antenă care a auzit un mesaj: id (devine cheia), nume, poziție (grade, sau null), semnal. */
export type GwHit = { id: string; name: string; la: number | null; lo: number | null; rssi: number | null; snr: number | null };
export type Bill = Record<string, string | number | null>;

export type IntegrationMsg = {
  /** numărul contorului din CRM (completat la primire, după potrivire); null până atunci */
  id: string | null;
  name: string | null;
  eui: string | null;
  tb: { type?: string; label?: string | null };
  bill: Bill | null;
  attrs: Record<string, string | number | boolean>;
  tel: Record<string, { t: number; v: string }>;
  /** numărul contorului din numele dispozitivului (fără „S”), pentru uplink-uri și evenimente */
  nameKey?: string | null;
  /** antenele (gateway-uri) care au auzit mesajul, din `rxInfo` (vezi lib/services/gateways.ts); coordonatele lipsesc când antena nu are poziție validă */
  gws?: GwHit[];
  /** contorul de impulsuri al uplink-ului (1 impuls = 10 L); fără calibrare nu devine volum */
  pulse?: { t: number; v: number } | null;
  /** canalul pe care a venit uplink-ul, după format: „mqtt” (JSON-ul din ChirpStack prin MQTT: devEUI hex, `object`) sau „http” (integrarea HTTP a ChirpStack: devEUI și gatewayID în base64, `objectJSON`) */
  via?: "mqtt" | "http";
  /** contorul de cadre LoRaWAN al uplink-ului: un mesaj cu fCnt mai mic decât cel deja primit e vechi și nu are voie să dea valorile înapoi */
  fcnt?: number | null;
};
export type Parsed = { ok: true; msg: IntegrationMsg } | { ok: false; error: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function scalar(v: unknown): string | null {
  if (typeof v === "string") return v.length <= MAX_STR ? v : null;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v === "boolean") return String(v);
  if (isObj(v) || Array.isArray(v)) {
    const s = JSON.stringify(v);
    return s.length <= MAX_STR ? s : null;
  }
  return null;
}

/** Forma listei LoRaWAN (/tocrm): { name, volume_m3, ts | ts_string }. */
const looksLikeFeedRow = (x: unknown): x is Record<string, unknown> =>
  isObj(x) && typeof x.name === "string" && ("volume_m3" in x) && x.tel === undefined && x.tb === undefined && x.devEUI === undefined;

function feedRowToMsg(x: Record<string, unknown>, now: number): Parsed {
  const n = nameKey(String(x.name));
  if (!n) return { ok: false, error: "name: lipsește numărul contorului (ex. S09840657)" };
  const v = typeof x.volume_m3 === "number" ? x.volume_m3 : typeof x.volume_m3 === "string" && x.volume_m3.trim() !== "" ? Number(x.volume_m3) : NaN;
  if (!Number.isFinite(v) || v < 0 || v > 99_999_999) return { ok: false, error: "volume_m3: volum invalid (număr ≥ 0, în m³)" };
  const t = normTs(x.ts) ?? normTs(x.ts_string) ?? now;
  if (t > now + FUTURE_MS) return { ok: false, error: "ts: momentul e în viitor" };
  return { ok: true, msg: { id: null, name: n, eui: null, nameKey: n, tb: {}, bill: null, attrs: {}, tel: { Volume_m3_Total: { t, v: String(v) } }, pulse: null, fcnt: null } };
}

export function parseMessage(x: unknown, now: number = Date.now()): Parsed {
  if (looksLikeUplink(x)) return uplinkToMsg(x, now); // uplink brut de la serverul LoRaWAN (ChirpStack / Jooby)
  if (looksLikeEvent(x)) return eventToMsg(x, now); // eveniment de stare / eroare al serverului LoRaWAN (fără uplink)
  if (looksLikeFeedRow(x)) return feedRowToMsg(x, now); // rândul listei LoRaWAN (/tocrm)
  if (!isObj(x)) return { ok: false, error: "mesajul trebuie să fie un obiect JSON" };
  const tbIn = isObj(x.tb) ? x.tb : {};
  const nameRaw = typeof tbIn.name === "string" ? tbIn.name : typeof x.name === "string" ? x.name : typeof x.deviceName === "string" ? x.deviceName : "";
  const name = nameRaw.trim().slice(0, 128) || null;
  const attrsIn = isObj(x.attrs) ? x.attrs : {};
  const euiRaw = typeof attrsIn.devEUI === "string" ? attrsIn.devEUI : typeof x.eui === "string" ? x.eui : typeof x.devEUI === "string" ? x.devEUI : "";
  const eui = /^[0-9a-f]{16}$/i.test(euiRaw.trim()) ? euiRaw.trim().toLowerCase() : null;
  if (!name && !eui) return { ok: false, error: "lipsește identificarea contorului (tb.name / name sau attrs.devEUI)" };

  // momentul mesajului (pentru valorile date simplu, fără {t, v})
  const msgTs = normTs(x.ts ?? x.t ?? x.updatedAt ?? x.time) ?? now;

  const tel: IntegrationMsg["tel"] = {};
  const telIn = isObj(x.tel) ? x.tel : {};
  const telKeys = Object.keys(telIn);
  if (telKeys.length > MAX_TEL) return { ok: false, error: `prea multe chei în tel (maximum ${MAX_TEL})` };
  for (const k of telKeys) {
    if (!KEY.test(k) || SENSITIVE.test(k)) continue;
    const e = telIn[k];
    let t: number | null = msgTs, raw: unknown = e;
    // „intrare cu moment” = obiect cu `t` (sau `ts`) ȘI `v` (sau `value`); orice alt obiect (ex. battery: { remCapacity: 80 }) e o valoare, cu momentul mesajului
    if (isObj(e) && ("t" in e || "ts" in e) && ("v" in e || "value" in e)) {
      t = normTs(e.t ?? e.ts);
      raw = e.v ?? e.value;
    }
    if (t === null) return { ok: false, error: `tel.${k}: moment invalid (se așteaptă milisecunde sau text ISO)` };
    if (t > now + FUTURE_MS) return { ok: false, error: `tel.${k}: momentul e în viitor` };
    const v = scalar(raw);
    if (v === null) return { ok: false, error: `tel.${k}: valoare invalidă (text, număr, boolean sau obiect scurt)` };
    tel[k] = { t, v };
  }

  const attrs: IntegrationMsg["attrs"] = {};
  const aKeys = Object.keys(attrsIn);
  if (aKeys.length > MAX_ATTRS) return { ok: false, error: `prea multe atribute (maximum ${MAX_ATTRS})` };
  for (const k of aKeys) {
    if (!KEY.test(k) || SENSITIVE.test(k)) continue;
    const v = attrsIn[k];
    if (typeof v === "string") { if (v.length <= MAX_STR) attrs[k] = v; }
    else if (typeof v === "number") { if (Number.isFinite(v)) attrs[k] = v; }
    else if (typeof v === "boolean") attrs[k] = v;
  }

  let bill: Bill | null = null;
  if (isObj(x.bill)) {
    bill = {};
    const bk = Object.keys(x.bill);
    if (bk.length > MAX_BILL) return { ok: false, error: `bill: prea multe câmpuri (maximum ${MAX_BILL})` };
    for (const k of bk) {
      if (!KEY.test(k)) continue;
      const v = x.bill[k];
      bill[k] = typeof v === "string" ? v.trim().slice(0, MAX_STR) : typeof v === "number" && Number.isFinite(v) ? v : null;
    }
  }

  const msg: IntegrationMsg = {
    id: null,
    name,
    eui,
    tb: {
      ...(typeof tbIn.type === "string" ? { type: tbIn.type.trim().slice(0, 128) } : {}),
      ...(typeof tbIn.label === "string" ? { label: tbIn.label.trim().slice(0, 128) || null } : tbIn.label === null ? { label: null } : {}),
    },
    bill,
    attrs,
    tel,
    nameKey: nameKey(name),
    pulse: null,
    fcnt: null,
  };
  if (Object.keys(attrs).length === 0 && Object.keys(tel).length === 0 && !bill) return { ok: false, error: "mesaj fără date (tel, attrs sau bill)" };
  return { ok: true, msg };
}

/** Volumul (m³) și momentul lui, dacă mesajul îl are: `tel.Volume_m3_Total` (sau `volume_m3`). null = mesaj fără volum (doar impulsuri / stare). */
export function volumeOf(m: IntegrationMsg): { v: number; t: number } | null {
  const e = m.tel.Volume_m3_Total ?? m.tel.volume_m3 ?? m.tel.Volume_m3;
  if (!e) return null;
  const v = Number(String(e.v).replace(",", "."));
  return Number.isFinite(v) && v >= 0 && v < 99_999_999 ? { v, t: e.t } : null;
}

/** „Mai vechi” după contorul de cadre LoRaWAN: aceeași sesiune (diferența sub 30000, ca să nu confundăm o repornire a contorului de cadre). */
export const isStaleFcnt = (incoming: number | null | undefined, known: number | null | undefined): boolean =>
  incoming !== null && incoming !== undefined && known !== null && known !== undefined && Number.isFinite(known) && incoming < known && known - incoming < 30_000;

/**
 * Un uplink e „vechi” (reluare / retransmitere) doar dacă: are fCnt mai mic decât cel cunoscut (aceeași sesiune), NU aduce mai multe impulsuri decât cele cunoscute
 * (altfel contorul e în viață, chiar dacă și-a repornit contorul de cadre) și valoarea cunoscută nu e mai veche de 48 h (după două zile fără cadre mai noi, un fCnt mai mic
 * înseamnă o repornire a contorului, nu o reluare — nu blocăm un contor).
 */
export function isStaleUplink(inc: { fcnt: number | null | undefined; pulse?: number | null; t: number }, known: { fcnt: number; t: number; pulse: number | null }): boolean {
  if (!isStaleFcnt(inc.fcnt, known.fcnt)) return false;
  if (inc.t - known.t > 48 * 3_600_000) return false;
  if (inc.pulse !== null && inc.pulse !== undefined && known.pulse !== null && inc.pulse > known.pulse) return false;
  return true;
}

/** Îmbină două mesaje ale aceluiași contor, `b` fiind cel mai nou: pentru fiecare cheie de telemetrie rămâne valoarea cu momentul cel mai mare. */
export function mergeMsgs(a: IntegrationMsg, b: IntegrationMsg): IntegrationMsg {
  if (isStaleFcnt(b.fcnt, a.fcnt) && !(b.pulse && a.pulse && b.pulse.v > a.pulse.v)) return a; // b a sosit după a, dar e un cadru mai vechi
  const tel = { ...a.tel };
  for (const [k, e] of Object.entries(b.tel)) if (!tel[k] || e.t >= tel[k].t) tel[k] = e;
  return { id: b.id ?? a.id, name: b.name ?? a.name, eui: b.eui ?? a.eui, nameKey: b.nameKey ?? a.nameKey ?? null, tb: { ...a.tb, ...b.tb }, bill: b.bill ?? a.bill, attrs: { ...a.attrs, ...b.attrs }, tel, pulse: b.pulse ?? a.pulse ?? null, fcnt: b.fcnt ?? a.fcnt ?? null, ...(b.gws ?? a.gws ? { gws: b.gws ?? a.gws } : {}) };
}
