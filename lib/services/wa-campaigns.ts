import "server-only";
import { prisma } from "../prisma";
import { DEMO } from "../demo";
import { sourceKey, statsOf, type CampaignSummary } from "../wa-campaigns";

// Campaniile WhatsApp: un grup de mesaje cu același campaignId (o trimitere din Notificări sau din pagina WhatsApp). Statisticile sunt numărători pe mesajele din coadă (WhatsappMessage),
// completate de webhook (ajuns / citit / răspuns): vezi wa-chat.ts.

/** Câte zile în urmă se caută campanii în listă. */
const LIST_DAYS = 120;

const preview = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 140);

type Row = { campaignId: string | null; source: string | null; userName: string | null; createdAt: Date; body: string; status: string; deliveredAt: Date | null; readAt: Date | null; repliedAt: Date | null; optOut: boolean | null };

function summarize(id: string, rows: Row[]): CampaignSummary {
  const first = rows.reduce((a, b) => (b.createdAt < a.createdAt ? b : a), rows[0]);
  return { id, source: sourceKey(first.source), userName: first.userName, createdAt: first.createdAt.toISOString(), preview: preview(first.body), stats: statsOf(rows) };
}

/** Campaniile din ultimele luni, cele mai noi primele. Mesajele de test nu intră. */
export async function listWaCampaigns(limit = 100): Promise<CampaignSummary[]> {
  if (DEMO) return [];
  const rows = (await prisma.whatsappMessage.findMany({
    where: { createdAt: { gte: new Date(Date.now() - LIST_DAYS * 86_400_000) } },
    select: { campaignId: true, source: true, userName: true, createdAt: true, body: true, status: true, deliveredAt: true, readAt: true, repliedAt: true, optOut: true },
    orderBy: { createdAt: "desc" },
    take: 30_000,
  })) as Row[];
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.campaignId || r.source === "test") continue;
    const list = by.get(r.campaignId);
    if (list) list.push(r);
    else by.set(r.campaignId, [r]);
  }
  return [...by.entries()]
    .map(([id, list]) => summarize(id, list))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export type CampaignItem = {
  id: string;
  clientId: string | null;
  name: string;
  to: string;
  status: string;
  error: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  repliedAt: string | null;
  replyBody: string | null;
  optOut: boolean;
  /** conversația din „Mesaje”, când există */
  chatId: string;
};

/** `replies`: se dă și textul răspunsurilor primite (doar cu permisiunea „Mesaje WhatsApp”; fără ea se vede doar că a răspuns). */
export async function getWaCampaign(id: string, opts: { replies?: boolean } = {}): Promise<{ summary: CampaignSummary; body: string; items: CampaignItem[]; source: string | null } | null> {
  if (DEMO || !/^[\w-]{6,64}$/.test(id)) return null;
  const rows = await prisma.whatsappMessage.findMany({ where: { campaignId: id }, orderBy: { createdAt: "asc" }, take: 5000 });
  if (!rows.length) return null;
  const summary = summarize(id, rows as unknown as Row[]);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    summary,
    body: rows[0].body,
    source: rows[0].source,
    items: rows.map((r) => ({
      id: r.id,
      clientId: r.clientId,
      name: r.toName ?? r.to,
      to: r.to,
      status: r.status,
      error: r.error,
      sentAt: iso(r.sentAt),
      deliveredAt: iso(r.deliveredAt),
      readAt: iso(r.readAt),
      repliedAt: iso(r.repliedAt),
      replyBody: opts.replies ? r.replyBody : null,
      optOut: !!r.optOut,
      chatId: `${r.to.replace(/\D/g, "")}@c.us`,
    })),
  };
}

/** Anulează ce n-a plecat încă dintr-o campanie (ce a plecat rămâne în statistică). */
export async function cancelWaCampaign(id: string): Promise<number> {
  if (!/^[\w-]{6,64}$/.test(id)) return 0;
  const r = await prisma.whatsappMessage.updateMany({ where: { campaignId: id, status: "QUEUED" }, data: { status: "CANCELLED", error: "Anulat." } });
  return r.count;
}
