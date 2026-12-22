import "server-only";
import { prisma } from "../prisma";
import { env } from "../env";
import { contactName, deleteMessage, editMessage, sendText as wahaSend, typing } from "../waha";
import { AUDIO_TYPE, IMAGE_TYPE, VIDEO_TYPE, baseType } from "../media-serve";
import { DELETE_WINDOW_MS, EDIT_WINDOW_MS, OPT_OUT, receiptOf, shortMsgId, type ChatMessage, type ChatRow } from "../wa-campaigns";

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
  media?: { mimetype?: string; url?: string } | null;
  _data?: { pushName?: string; notifyName?: string; key?: { remoteJid?: string; remoteJidAlt?: string; senderPn?: string } } | null;
};

/** Id-ul întreg al mesajului, așa cum îl cere WhatsApp la editare / ștergere (true_373…@c.us_ABC); gol dacă nu l-am primit în forma asta. */
const fullMsgId = (id: unknown): string | null => {
  const raw = typeof id === "string" ? id : ((id as { _serialized?: string } | null)?._serialized ?? "");
  return /^(true|false)_.+@.+_[A-Za-z0-9]+$/.test(raw) ? raw : null;
};

/** Fișierul (poză, video, vocal) se copiază din serviciul WhatsApp în CRM: acolo se ține doar o vreme. Adresa vine din mesaj; doar calea ei se folosește, pe adresa din .env, cu cheia de acces (ea nu iese din server). */
const MEDIA_MAX = { image: 8 * 1024 * 1024, video: 40 * 1024 * 1024, audio: 16 * 1024 * 1024 } as const;
const CHUNK = 8 * 1024 * 1024;
const MEDIA_TYPES = { image: IMAGE_TYPE, video: VIDEO_TYPE, audio: AUDIO_TYPE } as const;
async function fetchMedia(url: string | undefined, rawMime: string, kind: "image" | "video" | "audio"): Promise<{ bytes: Buffer; mime: string } | null> {
  const mime = baseType(rawMime);
  if (!url || !MEDIA_TYPES[kind].test(mime)) return null;
  try {
    const u = new URL(url, "http://media.local");
    if (!u.pathname.startsWith("/api/files/")) return null;
    const { url: base, apiKey } = env.whatsapp;
    const res = await fetch(`${base}${u.pathname}`, { headers: apiKey ? { "X-Api-Key": apiKey } : {}, signal: AbortSignal.timeout(60_000), cache: "no-store" });
    if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MEDIA_MAX[kind]) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MEDIA_MAX[kind]) return null;
    const got = baseType(res.headers.get("content-type"));
    return { bytes, mime: MEDIA_TYPES[kind].test(got) ? got : mime };
  } catch {
    return null;
  }
}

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

const PLACEHOLDER = /^crm\d+$/;
const SAME_MS = 3 * 60_000;

/**
 * Același mesaj trimis, venit de două ori sub id-uri diferite: din coadă îl salvăm noi (uneori fără id, atunci „crm123…”), iar serviciul îl anunță apoi cu id-ul lui.
 * Dacă există deja unul cu același text, în aceeași conversație și în aceleași minute, nu se mai creează un al doilea; marcajul „crm…” primește id-ul real.
 */
async function sameOutgoing(msgId: string, chatId: string, body: string, at: Date): Promise<boolean> {
  const near = await prisma.waMsg.findMany({ where: { chatId, fromMe: true, deleted: false, at: { gte: new Date(at.getTime() - SAME_MS), lte: new Date(at.getTime() + SAME_MS) } }, take: 20 });
  const twin = near.find((m) => m.body === body.slice(0, 4000) && m.msgId !== msgId && (PLACEHOLDER.test(m.msgId) || PLACEHOLDER.test(msgId)));
  if (!twin) return false;
  if (PLACEHOLDER.test(twin.msgId) && !PLACEHOLDER.test(msgId)) await prisma.waMsg.update({ where: { id: twin.id }, data: { msgId } }).catch(() => undefined);
  return true;
}

/**
 * Leagă mesajul trimis de CRM (WhatsappMessage) de mesajul din WhatsApp: același număr, același text, în aceleași minute. Fără legătura asta confirmările „ajuns / citit”
 * nu ajung la statistica campaniei. Merge și când răspunsul la trimitere n-a conținut id-ul mesajului.
 */
async function linkOutgoing(msgId: string, fullId: string | null, phone: string, body: string, at: Date, ack: number): Promise<boolean> {
  if (PLACEHOLDER.test(msgId)) return false;
  if (await prisma.whatsappMessage.count({ where: { msgRef: msgId } })) return true;
  const rows = await prisma.whatsappMessage.findMany({ where: { to: phone, status: { in: ["SENDING", "SENT"] }, AND: [unset("msgRef")] }, orderBy: { createdAt: "desc" }, take: 30 });
  const gap = (r: { sentAt: Date | null }) => (r.sentAt ? Math.abs(r.sentAt.getTime() - at.getTime()) : 0);
  const hit = rows.filter((r) => r.body.trim() === body.trim() && gap(r) <= SAME_MS).sort((a, b) => gap(a) - gap(b))[0];
  if (!hit) return false;
  const now = new Date();
  await prisma.whatsappMessage.update({
    where: { id: hit.id },
    data: { msgRef: msgId, ...(fullId && !hit.providerId ? { providerId: fullId } : {}), ...(ack > 0 ? { ack } : {}), ...(ack >= 2 && !hit.deliveredAt ? { deliveredAt: now } : {}), ...(ack >= 3 && !hit.readAt ? { readAt: now } : {}) },
  });
  return true;
}

/** Un eveniment `message.any` de la WAHA → salvat. Întoarce ce s-a făcut (pentru jurnal / teste). */
export async function ingestWahaMessage(p: Payload, opts: { name?: string | null; userName?: string | null } = {}): Promise<"saved" | "skipped" | "duplicate"> {
  const fromMe = Boolean(p.fromMe);
  // Conversația e cealaltă parte: la mesajele trimise „to”; dacă lipsește, se ia din cheia mesajului.
  // aceeași persoană poate veni ca „…@c.us” sau „…@s.whatsapp.net”: conversația e una singură (@c.us)
  const jid = (v: unknown) => (typeof v === "string" && JID.test(v) ? v.replace(/@s\.whatsapp\.net$/, "@c.us") : "");
  let chatId = jid(fromMe ? p.to : p.from) || jid(p._data?.key?.remoteJid) || (fromMe ? jid(p.from) : "") || String((fromMe ? p.to : p.from) ?? "");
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
  const phone = digitsPhone(chatId) ?? alt;
  if (fromMe && (await sameOutgoing(msgId, chatId, body, at))) {
    if (phone) await linkOutgoing(msgId, fullMsgId(p.id), phone, body, at, typeof p.ack === "number" ? p.ack : 0).catch(() => undefined);
    return "duplicate";
  }
  // un mesaj deja salvat nu mai descarcă poza a doua oară
  const img = kind === "image" || kind === "video" || kind === "audio" ? await fetchMedia(p.media?.url, mime, kind) : null;
  try {
    await prisma.waMsg.create({ data: { msgId, chatId, fromMe, body: body.slice(0, 4000), kind, at, userName: opts.userName ?? null, fullId: fullMsgId(p.id), mediaMime: img?.mime ?? null, ...(fromMe && typeof p.ack === "number" && p.ack > 0 ? { ack: p.ack } : {}) } });
  } catch {
    return "duplicate"; // msgId e unic: același mesaj venit de două ori
  }
  if (img) {
    const parts = Array.from({ length: Math.ceil(img.bytes.length / CHUNK) }, (_, i) => ({ msgId, idx: i, mime: img.mime, data: new Uint8Array(img.bytes.subarray(i * CHUNK, (i + 1) * CHUNK)) }));
    await prisma.waMedia.createMany({ data: parts }).catch(() => prisma.waMsg.update({ where: { msgId }, data: { mediaMime: null } }).catch(() => undefined));
  }

  if (fromMe && phone) await linkOutgoing(msgId, fullMsgId(p.id), phone, body, at, typeof p.ack === "number" ? p.ack : 0).catch((e) => console.error("[whatsapp] legătură:", (e as Error).message));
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
    else {
      // trimiterea nu ne-a dat id-ul: mesajul se recunoaște după conversația și textul lui, din ce a salvat webhook-ul
      const saved = await prisma.waMsg.findUnique({ where: { msgId: msgRef } });
      const phone = saved && saved.fromMe ? digitsPhone(saved.chatId) : null;
      if (saved && phone) await linkOutgoing(msgRef, saved.fullId, phone, saved.body, saved.at, 0).catch(() => undefined);
    }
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
  const rows = await prisma.waMsg.findMany({ where: { chatId, deleted: false }, orderBy: { at: "desc" }, take });
  const now = Date.now();
  return rows.reverse().map((m) => {
    const age = now - m.at.getTime();
    const own = m.fromMe && !!m.fullId;
    const playable = (m.kind === "image" || m.kind === "video" || m.kind === "audio") && !!m.mediaMime;
    const mark = { image: "📷 Poză", video: "🎥 Video", audio: "🎤 Mesaj vocal", file: "📎 Fișier" } as const;
    return {
      id: m.msgId,
      mine: m.fromMe,
      // sub o poză sau un vocal nu se mai repetă marcajul („📷 Poză”)
      body: playable && m.body === mark[m.kind as keyof typeof mark] ? "" : m.body,
      at: m.at.getTime(),
      receipt: m.fromMe ? receiptOf(m.ack) : undefined,
      by: m.userName,
      media: playable ? { kind: m.kind as "image" | "video" | "audio", url: `/api/whatsapp/media?id=${encodeURIComponent(m.msgId)}` } : null,
      edited: m.edited,
      canEdit: own && m.kind === "text" && age < EDIT_WINDOW_MS,
      canDelete: own && age < DELETE_WINDOW_MS,
    };
  });
}

/** Ultimul mesaj nesters al conversației (după o ștergere sau o editare a ultimului mesaj), pentru lista de conversații. */
async function refreshLast(chatId: string): Promise<void> {
  const last = await prisma.waMsg.findFirst({ where: { chatId, deleted: false }, orderBy: { at: "desc" } });
  await prisma.waChat.updateMany({ where: { chatId }, data: last ? { lastBody: last.body.slice(0, 200), lastAt: last.at, lastMsgId: last.msgId, lastFromMe: last.fromMe } : { lastBody: "" } });
}

async function ownMessage(chatId: string, msgId: string) {
  const m = await prisma.waMsg.findUnique({ where: { msgId } });
  if (!m || m.chatId !== chatId || !m.fromMe || m.deleted || !m.fullId) throw new Error("Mesajul nu poate fi modificat.");
  return { m, fullId: m.fullId };
}

/** Șterge un mesaj al nostru de pe WhatsApp (pentru toți) și din CRM. */
export async function waDelete(chatId: string, msgId: string): Promise<void> {
  const { m, fullId } = await ownMessage(chatId, msgId);
  if (Date.now() - m.at.getTime() > DELETE_WINDOW_MS) throw new Error("Mesajul e prea vechi: WhatsApp nu mai permite ștergerea lui pentru toți.");
  await deleteMessage(chatId, fullId);
  await prisma.waMsg.update({ where: { msgId }, data: { deleted: true } });
  await refreshLast(chatId);
}

/** Editează un mesaj text al nostru (cel mult 15 minute de la trimitere). */
export async function waEdit(chatId: string, msgId: string, text: string): Promise<void> {
  const { m, fullId } = await ownMessage(chatId, msgId);
  if (m.kind !== "text") throw new Error("Se pot edita doar mesajele text.");
  if (Date.now() - m.at.getTime() > EDIT_WINDOW_MS) throw new Error("Un mesaj se poate edita doar în primele 15 minute.");
  await editMessage(chatId, fullId, text);
  await prisma.waMsg.update({ where: { msgId }, data: { body: text.slice(0, 4000), edited: true } });
  await refreshLast(chatId);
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
