import "server-only";
import { prisma } from "../prisma";
import { contactName, sendText as wahaSend, typing } from "../waha";
import { OPT_OUT, receiptOf, shortMsgId, type ChatMessage, type ChatRow } from "../wa-campaigns";

// Mesajele WhatsApp primite și confirmările de citire. WAHA trimite fiecare mesaj (primit sau trimis) la /api/whatsapp/webhook; aici se salvează în conversații (WaChat / WaMsg)
// și, cel mai important pentru campanii, se leagă de mesajele trimise din CRM (WhatsappMessage): ajuns (ack 2), citit (ack 3) și răspuns (primul mesaj primit după al nostru).
// Pozele, videoclipurile și fișierele apar doar ca marcaj („📷 Poză”): nu se copiază în CRM.

const SKIP = /(@g\.us|@broadcast|@newsletter|status@broadcast)$/;
const JID = /@(c\.us|lid|s\.whatsapp\.net)$/;
/** Un mesaj mai vechi de atât (istoric adus de WAHA) nu se numără ca necitit. */
const FRESH_MS = 2 * 60 * 60_000;
/** Un răspuns se leagă de mesajele trimise în ultimele zile. */
const REPLY_WINDOW_MS = 30 * 86_400_000;
const MARK = { image: "📷 Poză", video: "🎥 Video", audio: "🎤 Mesaj vocal", file: "📎 Fișier" } as const;

type Payload = {
  id?: string | { _serialized?: string; id?: string };
  timestamp?: number;
  from?: string;
  to?: string;
  fromMe?: boolean;
  body?: string | null;
  hasMedia?: boolean;
  ack?: number | null;
  media?: { mimetype?: string } | null;
  _data?: { pushName?: string; notifyName?: string; key?: { remoteJid?: string; remoteJidAlt?: string; senderPn?: string } } | null;
};

/** „37369123456@c.us” → „+37369123456”. */
const digitsPhone = (jid: string | null | undefined): string | null => {
  const m = /^(\d{6,15})(?::\d+)?@(c\.us|s\.whatsapp\.net)$/.exec(jid ?? "");
  return m ? `+${m[1]}` : null;
};

/** Nu a început încă un câmp opțional: lipsește din document SAU e null (pe MongoDB `null` singur nu prinde documentele fără câmp). */
const unset = (field: string) => ({ OR: [{ [field]: null }, { [field]: { isSet: false } }] });

/**
 * Un mesaj răspuns la ce am trimis noi: toate mesajele trimise acelui număr (ultimele zile), la care nu s-a răspuns încă, primesc răspunsul. Un răspuns înseamnă și că mesajul
 * a ajuns și a fost citit (WhatsApp nu trimite confirmarea de citire dacă omul are confirmările oprite).
 */
async function trackReply(phone: string, at: Date, body: string): Promise<void> {
  const rows = await prisma.whatsappMessage.findMany({
    where: { to: phone, status: "SENT", sentAt: { gte: new Date(at.getTime() - REPLY_WINDOW_MS), lt: at }, AND: [unset("repliedAt")] },
    select: { id: true, deliveredAt: true, readAt: true },
  });
  if (!rows.length) return;
  const optOut = OPT_OUT.test(body);
  const ids = rows.map((r) => r.id);
  await prisma.whatsappMessage.updateMany({ where: { id: { in: ids } }, data: { repliedAt: at, replyBody: body.slice(0, 300), ...(optOut ? { optOut: true } : {}) } });
  const noRead = rows.filter((r) => !r.readAt).map((r) => r.id);
  if (noRead.length) await prisma.whatsappMessage.updateMany({ where: { id: { in: noRead } }, data: { readAt: at } });
  const noDelivered = rows.filter((r) => !r.deliveredAt).map((r) => r.id);
  if (noDelivered.length) await prisma.whatsappMessage.updateMany({ where: { id: { in: noDelivered } }, data: { deliveredAt: at } });
}

/** Un eveniment `message.any` de la WAHA → salvat. Întoarce ce s-a făcut (pentru jurnal / teste). */
export async function ingestWahaMessage(p: Payload, opts: { name?: string | null; userName?: string | null } = {}): Promise<"saved" | "skipped" | "duplicate"> {
  const fromMe = Boolean(p.fromMe);
  // Conversația e cealaltă parte: la mesajele trimise „to”; dacă lipsește, se ia din cheia mesajului.
  const jid = (v: unknown) => (typeof v === "string" && JID.test(v) ? v : "");
  let chatId = jid(fromMe ? p.to : p.from) || jid(p._data?.key?.remoteJid) || String((fromMe ? p.to : p.from) ?? "");
  // WhatsApp dă uneori „identificatorul ascuns” (@lid) în loc de număr: dacă numărul vine în alt câmp, conversația rămâne una singură (@c.us)
  const alt = digitsPhone(p._data?.key?.remoteJidAlt) ?? digitsPhone(p._data?.key?.senderPn);
  if (/@lid$/.test(chatId) && alt) chatId = `${alt.slice(1)}@c.us`;
  const msgId = shortMsgId(p.id);
  if (!chatId || !msgId || SKIP.test(chatId) || !JID.test(chatId)) return "skipped";
  const mime = p.media?.mimetype ?? "";
  const kind: keyof typeof MARK | "text" = !p.hasMedia ? "text" : mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";
  const body = (p.body ?? "").trim() || (kind !== "text" ? MARK[kind] : "");
  if (!body) return "skipped"; // reacții, mesaje de sistem
  const at = new Date((Number(p.timestamp) || Date.now() / 1000) * 1000);
  if (await prisma.waMsg.findUnique({ where: { msgId }, select: { id: true } })) return "duplicate";
  try {
    await prisma.waMsg.create({ data: { msgId, chatId, fromMe, body: body.slice(0, 4000), kind, at, userName: opts.userName ?? null, ...(fromMe && typeof p.ack === "number" && p.ack > 0 ? { ack: p.ack } : {}) } });
  } catch {
    return "duplicate"; // msgId e unic: același mesaj venit de două ori
  }

  const phone = digitsPhone(chatId) ?? alt;
  if (!fromMe && phone) await trackReply(phone, at, body).catch((e) => console.error("[whatsapp] răspuns:", (e as Error).message));

  const push = fromMe ? null : ((p._data?.pushName || p._data?.notifyName || "").trim() || null);
  const fresh = Date.now() - at.getTime() < FRESH_MS;
  const existing = await prisma.waChat.findUnique({ where: { chatId } });
  const newer = !existing?.lastAt || at.getTime() >= existing.lastAt.getTime();
  const last = newer ? { lastBody: body.slice(0, 200), lastAt: at, lastMsgId: msgId, lastFromMe: fromMe } : {};
  if (!existing) {
    await prisma.waChat.create({ data: { chatId, name: opts.name ?? push ?? (await contactName(chatId)), phone, unread: !fromMe && fresh ? 1 : 0, ...last } }).catch(() => undefined);
  } else {
    await prisma.waChat.update({
      where: { chatId },
      data: {
        ...last,
        ...(!existing.name && (opts.name ?? push) ? { name: opts.name ?? push } : {}),
        ...(phone && !existing.phone ? { phone } : {}),
        // scrii din CRM sau de pe telefon = conversația e citită; un mesaj primit adaugă la necitite
        ...(fromMe && newer ? { unread: 0 } : !fromMe && fresh ? { unread: { increment: 1 } } : {}),
      },
    });
    if (!existing.name && !push && !opts.name) {
      const n = await contactName(chatId);
      if (n) await prisma.waChat.update({ where: { chatId }, data: { name: n } }).catch(() => undefined);
    }
  }
  return "saved";
}

/** Evenimentul message.ack de la WAHA: mesajul nostru a ajuns / a fost citit. Confirmarea doar crește (una întârziată nu o coboară). */
export async function ingestWahaAck(p: { id?: unknown; fromMe?: boolean; ack?: number | null }): Promise<boolean> {
  const msgRef = shortMsgId(p.id);
  const ack = Number(p.ack);
  if (!msgRef || !Number.isFinite(ack) || ack < 1 || p.fromMe === false) return false;
  const now = new Date();
  const more = { OR: [{ ack: null }, { ack: { isSet: false } }, { ack: { lt: ack } }] };
  // Confirmarea poate sosi înainte ca worker-ul să apuce să salveze msgRef (WAHA răspunde, apoi salvăm): atunci mesajul se găsește după id-ul întreg și i se completează msgRef.
  if (!(await prisma.whatsappMessage.count({ where: { msgRef } }))) {
    const late = await prisma.whatsappMessage.findMany({ where: { providerId: { endsWith: `_${msgRef}` }, createdAt: { gte: new Date(Date.now() - 3 * 86_400_000) } }, select: { id: true }, take: 5 });
    if (late.length) await prisma.whatsappMessage.updateMany({ where: { id: { in: late.map((x) => x.id) } }, data: { msgRef } });
  }
  const r = await prisma.whatsappMessage.updateMany({ where: { msgRef, AND: [more] }, data: { ack } });
  if (ack >= 2) await prisma.whatsappMessage.updateMany({ where: { msgRef, AND: [unset("deliveredAt")] }, data: { deliveredAt: now } });
  if (ack >= 3) await prisma.whatsappMessage.updateMany({ where: { msgRef, AND: [unset("readAt")] }, data: { readAt: now } });
  const m = await prisma.waMsg.updateMany({ where: { msgId: msgRef, fromMe: true, AND: [more] }, data: { ack } });
  return r.count > 0 || m.count > 0;
}

/** Mesajul trimis din coadă: se salvează în conversație (cu numele clientului) ca să se vadă în „Mesaje”. */
export async function recordOutgoing(chatId: string, id: string | null, body: string, name: string | null, userName: string | null): Promise<void> {
  await ingestWahaMessage({ id: id ?? `crm${Date.now()}`, fromMe: true, to: chatId, body, timestamp: Date.now() / 1000 }, { name, userName }).catch((e) => console.error("[whatsapp] conversație:", (e as Error).message));
}

const label = (c: { name: string | null; phone: string | null; chatId: string }) => c.name || c.phone || `+${c.chatId.split("@")[0]}`;

export async function waChats(): Promise<ChatRow[]> {
  const rows = await prisma.waChat.findMany({ where: { lastAt: { not: null } }, orderBy: { lastAt: "desc" }, take: 300 });
  return rows.map((c) => ({ chatId: c.chatId, name: label(c), phone: c.phone, last: c.lastBody ?? "", lastAt: c.lastAt?.getTime() ?? 0, lastMine: c.lastFromMe, unread: c.unread }));
}

export async function waUnreadTotal(): Promise<number> {
  const rows = await prisma.waChat.findMany({ where: { unread: { gt: 0 } }, select: { unread: true }, take: 500 });
  return rows.reduce((n, r) => n + r.unread, 0);
}

export async function waChatInfo(chatId: string): Promise<{ name: string; phone: string | null } | null> {
  const c = await prisma.waChat.findUnique({ where: { chatId } });
  return c ? { name: label(c), phone: c.phone } : null;
}

export async function waMessages(chatId: string, take = 200): Promise<ChatMessage[]> {
  const rows = await prisma.waMsg.findMany({ where: { chatId }, orderBy: { at: "desc" }, take });
  return rows.reverse().map((m) => ({ id: m.msgId, mine: m.fromMe, body: m.body, at: m.at.getTime(), receipt: m.fromMe ? receiptOf(m.ack) : undefined, by: m.userName }));
}

export async function waMarkRead(chatId: string): Promise<void> {
  await prisma.waChat.updateMany({ where: { chatId, unread: { gt: 0 } }, data: { unread: 0 } });
}

/** Răspuns scris din CRM: pleacă prin WAHA și se salvează imediat (ecoul de la webhook nu-l dublează: msgId e unic). */
export async function waSend(chatId: string, text: string, userName: string): Promise<string> {
  if (!JID.test(chatId)) throw new Error("Conversație invalidă.");
  await typing(chatId, true);
  const id = await wahaSend(chatId, text);
  await typing(chatId, false);
  const sent = id ?? `crm${Date.now()}`;
  await ingestWahaMessage({ id: sent, fromMe: true, to: chatId, body: text, timestamp: Date.now() / 1000 }, { userName });
  return shortMsgId(sent);
}
