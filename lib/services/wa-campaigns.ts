import "server-only";
import { prisma } from "../prisma";
import { DEMO } from "../demo";
import {
  CAMPAIGN_MAX_RECIPIENTS, CAMPAIGN_MAX_TEXT, CAMPAIGN_NAME_MAX, CAMPAIGN_SOURCES, DEFAULT_WINDOW, isWaPace, personalizeFor, sourceKey, statsOf,
  type CampaignSummary, type WaPace,
} from "../wa-campaigns";
import { kickWhatsapp } from "./whatsapp";

// Campaniile WhatsApp: un grup de mesaje cu același campaignId (o trimitere din Notificări, din pagina WhatsApp sau din „Campanie nouă”). Statisticile sunt numărători pe mesajele din coadă
// (WhatsappMessage), completate de webhook (ajuns / citit / răspuns): vezi wa-chat.ts. Starea, ritmul și ferestrele orare stau în WaCampaign (o trimitere din Notificări are rând doar după ce e oprită).

/** Câte zile în urmă se caută campanii în listă. */
const LIST_DAYS = 120;
const KEY_RE = /^[\w-]{6,64}$/;

const preview = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 140);

type Row = { campaignId: string | null; source: string | null; userName: string | null; createdAt: Date; body: string; status: string; deliveredAt: Date | null; readAt: Date | null; repliedAt: Date | null; optOut: boolean | null };
type Rec = { key: string; name: string; status: string; pace: string | null; windowStart: number; windowEnd: number };

function summarize(id: string, rows: Row[], rec?: Rec): CampaignSummary {
  const first = rows.reduce((a, b) => (b.createdAt < a.createdAt ? b : a), rows[0]);
  const stats = statsOf(rows);
  // o campanie „în desfășurare” fără nimic în coadă e terminată
  const status = rec ? (rec.status === "RUNNING" && stats.queued === 0 ? "DONE" : rec.status) : stats.queued > 0 ? "RUNNING" : "DONE";
  return {
    id,
    name: rec?.name ?? null,
    status,
    pace: rec && isWaPace(rec.pace) ? rec.pace : null,
    windowStart: rec ? rec.windowStart : null,
    windowEnd: rec ? rec.windowEnd : null,
    source: sourceKey(first.source),
    userName: first.userName,
    createdAt: first.createdAt.toISOString(),
    preview: preview(first.body),
    stats,
  };
}

const recOf = (r: { key: string; name: string; status: string; pace: string | null; windowStart: number; windowEnd: number }): Rec => r;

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
  const recs = new Map((await prisma.waCampaign.findMany({ where: { key: { in: [...by.keys()] } } })).map((r) => [r.key, recOf(r)]));
  return [...by.entries()]
    .map(([id, list]) => summarize(id, list, recs.get(id)))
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
  if (DEMO || !KEY_RE.test(id)) return null;
  const rows = await prisma.whatsappMessage.findMany({ where: { campaignId: id }, orderBy: { createdAt: "asc" }, take: 5000 });
  if (!rows.length) return null;
  const rec = await prisma.waCampaign.findUnique({ where: { key: id } });
  const summary = summarize(id, rows as unknown as Row[], rec ? recOf(rec) : undefined);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    summary,
    body: rec?.text ?? rows[0].body,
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

/** Rândul campaniei; la o trimitere din Notificări / din pagina WhatsApp se creează acum (ca să poată fi oprită temporar). */
async function ensureRecord(key: string): Promise<Rec | null> {
  const found = await prisma.waCampaign.findUnique({ where: { key } });
  if (found) return recOf(found);
  const rows = await prisma.whatsappMessage.findMany({ where: { campaignId: key }, orderBy: { createdAt: "asc" }, select: { body: true, source: true, userId: true, userName: true, createdAt: true }, take: 1 });
  if (!rows.length) return null;
  const total = await prisma.whatsappMessage.count({ where: { campaignId: key } });
  const first = rows[0];
  const created = await prisma.waCampaign.create({
    data: { key, name: CAMPAIGN_SOURCES[sourceKey(first.source)] ?? "Campanie", text: first.body, total, createdById: first.userId, createdByName: first.userName, createdAt: first.createdAt },
  });
  return recOf(created);
}

/** Oprește temporar, reia sau anulează o campanie. Anularea scoate din coadă tot ce n-a plecat (ce a plecat rămâne în statistică). */
export async function setWaCampaignStatus(id: string, action: "pause" | "resume" | "cancel"): Promise<{ ok: true; count?: number } | { ok: false; error: string }> {
  if (!KEY_RE.test(id)) return { ok: false, error: "Campanie invalidă." };
  const rec = await ensureRecord(id);
  if (!rec) return { ok: false, error: "Campania nu există." };
  if (action === "pause") {
    if (rec.status !== "RUNNING") return { ok: false, error: "Doar o campanie în desfășurare poate fi oprită temporar." };
    await prisma.waCampaign.update({ where: { key: id }, data: { status: "PAUSED" } });
    return { ok: true };
  }
  if (action === "resume") {
    if (rec.status !== "PAUSED") return { ok: false, error: "Campania nu e oprită temporar." };
    await prisma.waCampaign.update({ where: { key: id }, data: { status: "RUNNING" } });
    kickWhatsapp();
    return { ok: true };
  }
  if (rec.status !== "RUNNING" && rec.status !== "PAUSED") return { ok: false, error: "Campania e deja încheiată." };
  const r = await prisma.whatsappMessage.updateMany({ where: { campaignId: id, status: "QUEUED" }, data: { status: "CANCELLED", error: "Anulat." } });
  await prisma.waCampaign.update({ where: { key: id }, data: { status: "CANCELLED", finishedAt: new Date() } });
  return { ok: true, count: r.count };
}

/** Anulează ce n-a plecat încă dintr-o campanie (ce a plecat rămâne în statistică). */
export async function cancelWaCampaign(id: string): Promise<number> {
  const r = await setWaCampaignStatus(id, "cancel");
  return r.ok ? (r.count ?? 0) : 0;
}

// ── Campanie nouă către conversații ─────────────────────────────────────────────────────────────────────────

export type AudienceRow = { chatId: string; name: string; phone: string | null; lastAt: number; /** a mai vorbit cu noi (a scris el sau am scris noi și a răspuns) */ warm: boolean; /** a cerut să nu i se mai scrie */ optOut: boolean };

const digitsPhone = (chatId: string): string | null => {
  const m = /^(\d{6,15})@c\.us$/.exec(chatId);
  return m ? `+${m[1]}` : null;
};

/** Conversațiile către care se poate trimite o campanie (cele cu număr de telefon), cu ce trebuie ca să alegi: cunoscut sau nou, a cerut „stop”. */
export async function campaignAudience(): Promise<AudienceRow[]> {
  if (DEMO) return [];
  const chats = await prisma.waChat.findMany({ where: { lastAt: { not: null } }, orderBy: { lastAt: "desc" }, take: 2000 });
  const usable = chats.map((c) => ({ c, phone: c.phone ?? digitsPhone(c.chatId) })).filter((x) => !!x.phone && /@c\.us$/.test(x.c.chatId));
  if (!usable.length) return [];
  const phones = usable.map((x) => x.phone as string);
  const [incoming, stopped] = await Promise.all([
    prisma.waMsg.findMany({ where: { chatId: { in: usable.map((x) => x.c.chatId) }, fromMe: false }, select: { chatId: true }, distinct: ["chatId"] }),
    prisma.whatsappMessage.findMany({ where: { to: { in: phones }, optOut: true }, select: { to: true }, distinct: ["to"] }),
  ]);
  const warm = new Set(incoming.map((m) => m.chatId));
  const stop = new Set(stopped.map((m) => m.to));
  return usable.map(({ c, phone }) => ({ chatId: c.chatId, name: c.name || (phone as string), phone, lastAt: c.lastAt?.getTime() ?? 0, warm: warm.has(c.chatId), optOut: stop.has(phone as string) }));
}

export type NewCampaignInput = { name: string; text: string; chatIds: string[]; pace: string; windowStart: number; windowEnd: number };
export type NewCampaignResult = { ok: true; id: string; queued: number; skipped: { who: string; reason: string }[] } | { ok: false; error: string };

/** Pune în coadă o campanie către conversațiile alese. Cei care au cerut „stop” sau n-au număr valid sunt sărițiți; fiecare mesaj e personalizat ({nume}, {Salut|Bună}). */
export async function createWaCampaign(user: { id: string; name: string }, input: NewCampaignInput): Promise<NewCampaignResult> {
  if (DEMO) return { ok: false, error: "Mod demo: conectează o bază de date." };
  const name = String(input?.name ?? "").trim();
  const text = String(input?.text ?? "").replace(/\r\n/g, "\n").trim();
  if (!name) return { ok: false, error: "Dă un nume campaniei." };
  if (name.length > CAMPAIGN_NAME_MAX) return { ok: false, error: "Numele campaniei e prea lung." };
  if (!text) return { ok: false, error: "Scrie mesajul." };
  if (text.length > CAMPAIGN_MAX_TEXT) return { ok: false, error: "Mesajul e prea lung (maxim 1000 de caractere)." };
  const pace: WaPace = isWaPace(input?.pace) ? input.pace : "prudent";
  const ws = Math.floor(Number(input?.windowStart ?? DEFAULT_WINDOW.start));
  const we = Math.floor(Number(input?.windowEnd ?? DEFAULT_WINDOW.end));
  if (!(ws >= 0 && ws <= 23 && we >= 1 && we <= 24 && ws < we)) return { ok: false, error: "Orele de trimitere nu sunt valide (începutul trebuie să fie înaintea sfârșitului)." };
  const ids = [...new Set((Array.isArray(input?.chatIds) ? input.chatIds : []).filter((x) => typeof x === "string" && /^\d{6,20}@c\.us$/.test(x)))];
  if (!ids.length) return { ok: false, error: "Alege cel puțin un destinatar." };
  if (ids.length > CAMPAIGN_MAX_RECIPIENTS) return { ok: false, error: `Cel mult ${CAMPAIGN_MAX_RECIPIENTS} de destinatari într-o campanie.` };

  const audience = new Map((await campaignAudience()).map((a) => [a.chatId, a]));
  const skipped: { who: string; reason: string }[] = [];
  const rows: { to: string; toName: string; body: string; warm: boolean }[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const a = audience.get(id);
    if (!a || !a.phone) { skipped.push({ who: id.split("@")[0], reason: "Conversație negăsită" }); continue; }
    if (a.optOut) { skipped.push({ who: a.name, reason: "A cerut să nu i se mai scrie" }); continue; }
    if (seen.has(a.phone)) { skipped.push({ who: a.name, reason: "Număr repetat" }); continue; }
    seen.add(a.phone);
    const body = personalizeFor(text, a.name, true);
    if (!body) { skipped.push({ who: a.name, reason: "Mesaj gol" }); continue; }
    rows.push({ to: a.phone, toName: a.name, body: body.slice(0, CAMPAIGN_MAX_TEXT), warm: a.warm });
  }
  if (!rows.length) return { ok: false, error: "Niciun destinatar valid între cei aleși." };

  const key = `wc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  await prisma.waCampaign.create({ data: { key, name, text, total: rows.length, windowStart: ws, windowEnd: we, pace, createdById: user.id, createdByName: user.name } });
  await prisma.whatsappMessage.createMany({ data: rows.map((r) => ({ ...r, status: "QUEUED", campaignId: key, source: "campaign", userId: user.id, userName: user.name })) });
  kickWhatsapp();
  return { ok: true, id: key, queued: rows.length, skipped };
}
