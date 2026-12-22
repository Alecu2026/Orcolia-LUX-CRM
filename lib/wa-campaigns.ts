// Campaniile WhatsApp (partajat server + browser): statisticile unei campanii și etichetele lor. O „campanie” e toate mesajele cu același campaignId:
// o trimitere din Notificări (plătitori / clienți) sau una din pagina WhatsApp.

export type WaCampaignStats = {
  total: number;
  queued: number;
  sent: number;
  failed: number;
  /** anulate sau sărite */
  skipped: number;
  delivered: number;
  read: number;
  replied: number;
  /** trimise și fără răspuns încă */
  noReply: number;
  /** au cerut să nu li se mai scrie */
  optOut: number;
};
export const emptyStats = (): WaCampaignStats => ({ total: 0, queued: 0, sent: 0, failed: 0, skipped: 0, delivered: 0, read: 0, replied: 0, noReply: 0, optOut: 0 });

/** Câmpurile de care au nevoie statisticile (un rând = un mesaj). */
export type StatRow = {
  status: string;
  deliveredAt: Date | string | null;
  readAt: Date | string | null;
  repliedAt: Date | string | null;
  optOut?: boolean | null;
};

/** Ajuns = confirmarea de la telefon; citit și răspuns înseamnă că a ajuns; un răspuns înseamnă și că a citit. */
export function statsOf(rows: StatRow[]): WaCampaignStats {
  const s = emptyStats();
  for (const r of rows) {
    s.total++;
    if (r.status === "QUEUED" || r.status === "SENDING") s.queued++;
    else if (r.status === "FAILED") s.failed++;
    else if (r.status === "CANCELLED") s.skipped++;
    else if (r.status === "SENT") {
      s.sent++;
      if (r.deliveredAt || r.readAt || r.repliedAt) s.delivered++;
      if (r.readAt || r.repliedAt) s.read++;
      if (r.repliedAt) s.replied++;
      if (r.optOut) s.optOut++;
    }
  }
  s.noReply = s.sent - s.replied;
  return s;
}

/** Dacă răspunsul cuiva conține asta, a cerut să nu i se mai scrie. */
export const OPT_OUT = /(^|[^\p{L}])((stop|стоп)(?![\p{L}])|dezabon\p{L}*|unsubscribe|nu\s+mai\s+(scrie|trimite|vreau)|не\s+пиш\p{L}*|отпис\p{L}*)/iu;

/** De unde vine o campanie (câmpul `source` al mesajului): lipsă = pagina WhatsApp. */
export const CAMPAIGN_SOURCES: Record<string, string> = {
  payers: "Notificare plătitori",
  clients: "Notificare clienți",
  campaign: "Campanie către conversații",
  page: "Pagina WhatsApp",
  api: "Altă aplicație (API)",
};
export const sourceKey = (source: string | null | undefined): string => (source === "payers" || source === "clients" || source === "campaign" || source === "api" ? source : "page");

export const CAMPAIGN_FILTERS = [
  { value: "", label: "Toți" },
  { value: "READ", label: "Au citit" },
  { value: "UNREAD", label: "Nu au citit" },
  { value: "REPLIED", label: "Au răspuns" },
  { value: "NOREPLY", label: "Fără răspuns" },
  { value: "QUEUED", label: "În coadă" },
  { value: "FAILED", label: "Eșuate" },
] as const;
export type CampaignFilter = (typeof CAMPAIGN_FILTERS)[number]["value"];
export const isCampaignFilter = (v: unknown): v is CampaignFilter => CAMPAIGN_FILTERS.some((f) => f.value === v);

/** Intră mesajul în filtrul ales? */
export function matchesFilter(r: StatRow, f: CampaignFilter): boolean {
  switch (f) {
    case "READ": return r.status === "SENT" && !!(r.readAt || r.repliedAt);
    case "UNREAD": return r.status === "SENT" && !r.readAt && !r.repliedAt;
    case "REPLIED": return r.status === "SENT" && !!r.repliedAt;
    case "NOREPLY": return r.status === "SENT" && !r.repliedAt;
    case "QUEUED": return r.status === "QUEUED" || r.status === "SENDING";
    case "FAILED": return r.status === "FAILED" || r.status === "CANCELLED";
    default: return true;
  }
}

export type CampaignSummary = {
  id: string;
  /** numele dat campaniei (doar la cele din „Campanie nouă”) */
  name: string | null;
  /** RUNNING | PAUSED | DONE | CANCELLED */
  status: string;
  pace: WaPace | null;
  windowStart: number | null;
  windowEnd: number | null;
  source: string;
  userName: string | null;
  createdAt: string;
  /** începutul textului trimis */
  preview: string;
  stats: WaCampaignStats;
};

/** Confirmările de citire: starea de pe telefon, pentru bifele din conversație. */
export type Receipt = "sent" | "delivered" | "read";
export const receiptOf = (ack: number | null | undefined): Receipt | undefined => (!ack ? undefined : ack >= 3 ? "read" : ack === 2 ? "delivered" : "sent");

/** Id-ul scurt al mesajului la WAHA: ultima parte din „true_373…@c.us_ABCDEF”. */
export const shortMsgId = (id: unknown): string => {
  const raw = typeof id === "string" ? id : ((id as { _serialized?: string; id?: string } | null)?._serialized ?? (id as { id?: string } | null)?.id ?? "");
  return String(raw).split("_").pop() ?? "";
};

/** Pagina „Mesaje”: o conversație din listă și un mesaj din ea. */
export type ChatRow = { chatId: string; name: string; phone: string | null; last: string; lastAt: number; lastMine: boolean; unread: number };
export type ChatMessage = {
  id: string;
  mine: boolean;
  body: string;
  at: number;
  receipt?: Receipt;
  by?: string | null;
  /** poză / video / vocal salvat în CRM: adresa de unde se vede / se ascultă */
  media?: { kind: "image" | "video" | "audio"; url: string } | null;
  edited?: boolean;
  /** pot fi editat / șters (doar mesajele noastre, în limita de timp a WhatsApp) */
  canEdit?: boolean;
  canDelete?: boolean;
};

/** Un mesaj trimis de noi se poate edita cel mult 15 minute, iar șterge pentru toți cel mult 2 zile. */
export const EDIT_WINDOW_MS = 15 * 60_000;
export const DELETE_WINDOW_MS = 2 * 24 * 3600_000;

// ── Ritmul campaniilor (portat din Supreme-CRM, doar WhatsApp) ─────────────────────────────────────────────────

/** Ritmul unei campanii. „Prudent” e implicitul. WhatsApp pierde numărul definitiv la blocare: „Rapid” nu trece de „Echilibrat”. */
export type WaPace = "prudent" | "normal" | "rapid";
export const WA_PACES: { value: WaPace; label: string; hint: string }[] = [
  { value: "prudent", label: "Prudent", hint: "Pauze lungi, plafoane mici, odihnă după câteva mesaje. Cel mai sigur." },
  { value: "normal", label: "Echilibrat", hint: "Pauze la jumătate, plafoane mai mari. Un compromis." },
  { value: "rapid", label: "Rapid", hint: "Pe WhatsApp se aplică ritmul „Echilibrat”: numărul s-ar putea pierde definitiv dacă e blocat." },
];
export const isWaPace = (v: unknown): v is WaPace => v === "prudent" || v === "normal" || v === "rapid";

/** Pauza dintre două mesaje (secunde, la întâmplare între min și max), plafonul pe zi și pe oră — prudente, intenționat. */
const BASE = { min: 15, max: 40, daily: 100, hourly: 20 };
const MUL: Record<WaPace, { gap: number; daily: number; hourly: number; rest: boolean }> = {
  prudent: { gap: 1, daily: 1, hourly: 1, rest: true },
  normal: { gap: 0.5, daily: 1.5, hourly: 2.5, rest: true },
  rapid: { gap: 0.4, daily: 2, hourly: 10, rest: false },
};
export function limitsAt(pace: WaPace = "prudent"): { min: number; max: number; daily: number; hourly: number; rest: boolean } {
  const m = MUL[pace === "rapid" ? "normal" : pace];
  return { min: Math.max(3, Math.round(BASE.min * m.gap)), max: Math.max(6, Math.round(BASE.max * m.gap)), daily: Math.round(BASE.daily * m.daily), hourly: Math.round(BASE.hourly * m.hourly), rest: m.rest };
}
/** După câteva mesaje la rând, o pauză lungă (minute), ca un om: ritmul constant e un semnal de automatizare. */
export const BURST = { min: 6, max: 12, restMin: 8, restMax: 20 };
/** Către cei care au mai vorbit cu noi plafoanele (pe zi și pe oră) sunt de atâtea ori mai mari; pauzele dintre mesaje rămân aceleași. */
export const WARM_FACTOR = 3;

export const DEFAULT_WINDOW = { start: 9, end: 20 };
export const CAMPAIGN_MAX_RECIPIENTS = 1000;
export const CAMPAIGN_MAX_TEXT = 1000;
export const CAMPAIGN_NAME_MAX = 120;

export const CAMPAIGN_STATUSES = [
  { value: "RUNNING", label: "În desfășurare", tone: "bg-blue-100 text-blue-800", emoji: "🚀" },
  { value: "PAUSED", label: "Oprită temporar", tone: "bg-yellow-100 text-yellow-800", emoji: "⏸️" },
  { value: "DONE", label: "Terminată", tone: "bg-green-100 text-green-800", emoji: "✅" },
  { value: "CANCELLED", label: "Anulată", tone: "bg-gray-100 text-gray-700", emoji: "🛑" },
] as const;
export const campaignStatus = (v: string) => CAMPAIGN_STATUSES.find((s) => s.value === v) ?? CAMPAIGN_STATUSES[0];

/** Câte mesaje pe zi poate trimite o campanie și cât durează: pauzele dintre mesaje, în fereastra orară aleasă, cu plafoanele pe zi și pe oră (cei cunoscuți: ×3). */
export function estimateCampaign(count: number, window = DEFAULT_WINDOW, pace: WaPace = "prudent", warm = 0): { days: number; minutes: number; perDay: number } {
  const hours = Math.max(1, window.end - window.start);
  const l = limitsAt(pace);
  const avg = (l.min + l.max) / 2 + 3 + (l.rest ? (((BURST.restMin + BURST.restMax) / 2) * 60) / ((BURST.min + BURST.max) / 2) : 0);
  const byTime = Math.floor((hours * 3600) / avg);
  const perDay = Math.max(1, Math.min(l.daily, byTime, l.hourly * hours));
  const perDayWarm = Math.max(1, Math.min(l.daily * WARM_FACTOR, byTime, l.hourly * WARM_FACTOR * hours));
  const w = Math.min(count, warm);
  return { days: Math.ceil((count - w) / perDay + w / perDayWarm), minutes: Math.ceil((count * avg) / 60), perDay };
}

// ── Personalizarea textului ───────────────────────────────────────────────────────────────────────────────────

/** Prenumele din numele conversației; gol dacă numele e un număr de telefon sau nu are litere. */
export function firstName(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  if (!n || /^[+\d(]/.test(n) || !/\p{L}/u.test(n)) return "";
  return n.split(/\s+/)[0].replace(/[,;:]+$/, "").slice(0, 60);
}

/** Variante: „{Salut|Bună|Hei}” → una la întâmplare (în previzualizare, prima); același text la zeci de oameni e cel mai clar semnal de spam. */
const spin = (text: string, random: boolean): string =>
  text.replace(/\{([^{}|]+(?:\|[^{}|]+)+)\}/g, (_m, g: string) => {
    const o = g.split("|").map((x) => x.trim());
    return o[random ? Math.floor(Math.random() * o.length) : 0];
  });

const fill = (text: string, n: string): string => {
  const out = n ? text.replace(/\{nume\}/gi, n) : text.replace(/[ \t]*\{nume\}/gi, "").replace(/,(?=\s*[!.?:;]|\s*$)/gm, "");
  return out.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/ {2,}/g, " ").trim();
};

/** `{nume}` din text → prenumele; fără nume, cuvântul dispare și punctuația rămâne curată („Bună ziua, {nume}!” → „Bună ziua!”). */
export function personalizeFor(text: string, name: string | null | undefined, random = false): string {
  return fill(spin(text, random), firstName(name));
}
