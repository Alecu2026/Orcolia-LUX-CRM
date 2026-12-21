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
  page: "Pagina WhatsApp",
};
export const sourceKey = (source: string | null | undefined): string => (source === "payers" || source === "clients" ? source : "page");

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
export type ChatMessage = { id: string; mine: boolean; body: string; at: number; receipt?: Receipt; by?: string | null };
