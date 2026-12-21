"use server";

import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/services/audit";
import { actorOf, allowedAction } from "@/lib/services/action-gate";
import { getSession, enableWebhook, WahaError } from "@/lib/waha";
import { waDelete, waEdit, waSend } from "@/lib/services/wa-chat";
import { createWaCampaign, setWaCampaignStatus, type NewCampaignInput, type NewCampaignResult } from "@/lib/services/wa-campaigns";
import { MAX_BODY } from "@/lib/whatsapp-limits";

const CHAT_ID = /^\d{6,20}@(c\.us|lid|s\.whatsapp\.net)$/;
const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof WahaError || e instanceof Error ? e.message : "Eroare necunoscută." });

/** Răspuns scris din pagina „Mesaje” către o conversație existentă. Pleacă imediat (e un răspuns, nu o campanie), dar doar cu contul conectat. */
export async function waReplyAction(chatId: string, text: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.inbox");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (!env.whatsapp.enabled) return { ok: false, error: "WhatsApp nu e configurat pe server." };
  if (typeof chatId !== "string" || !CHAT_ID.test(chatId)) return { ok: false, error: "Conversație invalidă." };
  const body = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!body) return { ok: false, error: "Scrie mesajul." };
  if (body.length > MAX_BODY) return { ok: false, error: "Mesajul e prea lung (maxim 1000 de caractere)." };
  try {
    if ((await getSession()).state !== "WORKING") return { ok: false, error: "Contul WhatsApp nu e conectat." };
    const id = await waSend(chatId, body, gate.user.name);
    await logAudit(actorOf(gate.user), { action: "whatsapp.reply", module: "Whatsapp", objectName: `+${chatId.split("@")[0]}` });
    return { ok: true, id };
  } catch (e) {
    return fail(e);
  }
}

/** Înregistrează webhook-ul în WAHA: de acum CRM-ul primește răspunsurile și confirmările de citire. WAHA repornește sesiunea (contul rămâne conectat, fără cod QR nou). */
export async function enableWhatsappWebhookAction(): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.connect");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (!env.whatsapp.enabled) return { ok: false, error: "WhatsApp nu e configurat pe server." };
  try {
    await enableWebhook();
  } catch (e) {
    return fail(e);
  }
  await logAudit(actorOf(gate.user), { action: "whatsapp.webhook", module: "Whatsapp" });
  revalidatePath("/whatsapp");
  return { ok: true };
}

/** Editează un mesaj trimis de noi (cel mult 15 minute de la trimitere). */
export async function waEditAction(chatId: string, msgId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.inbox");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (typeof chatId !== "string" || !CHAT_ID.test(chatId) || typeof msgId !== "string" || !/^[A-Za-z0-9]{6,80}$/.test(msgId)) return { ok: false, error: "Mesaj invalid." };
  const body = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!body) return { ok: false, error: "Scrie mesajul." };
  if (body.length > MAX_BODY) return { ok: false, error: "Mesajul e prea lung (maxim 1000 de caractere)." };
  try {
    await waEdit(chatId, msgId, body);
  } catch (e) {
    return fail(e);
  }
  await logAudit(actorOf(gate.user), { action: "whatsapp.edit", module: "Whatsapp", objectName: `+${chatId.split("@")[0]}` });
  return { ok: true };
}

/** Șterge un mesaj trimis de noi, pentru toți. */
export async function waDeleteAction(chatId: string, msgId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.inbox");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (typeof chatId !== "string" || !CHAT_ID.test(chatId) || typeof msgId !== "string" || !/^[A-Za-z0-9]{6,80}$/.test(msgId)) return { ok: false, error: "Mesaj invalid." };
  try {
    await waDelete(chatId, msgId);
  } catch (e) {
    return fail(e);
  }
  await logAudit(actorOf(gate.user), { action: "whatsapp.delete", module: "Whatsapp", objectName: `+${chatId.split("@")[0]}` });
  return { ok: true };
}

/** Oprește temporar, reia sau anulează o campanie (anularea scoate din coadă ce n-a plecat; ce a plecat rămâne în statistică). */
export async function setWaCampaignStatusAction(campaignId: string, action: "pause" | "resume" | "cancel"): Promise<{ ok: true; count?: number } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.send");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (action !== "pause" && action !== "resume" && action !== "cancel") return { ok: false, error: "Acțiune invalidă." };
  const r = await setWaCampaignStatus(String(campaignId ?? ""), action);
  if (r.ok) await logAudit(actorOf(gate.user), { action: action === "pause" ? "whatsapp.campaign_pause" : action === "resume" ? "whatsapp.campaign_resume" : "whatsapp.cancel", module: "Whatsapp", objectId: campaignId, objectName: action === "cancel" ? `${r.count ?? 0} mesaje din campanie` : "campanie" });
  revalidatePath("/whatsapp/campanii");
  return r;
}

/** Campanie nouă către conversații existente: se pune în coadă și pleacă în ritmul și în orele alese. */
export async function createWaCampaignAction(input: NewCampaignInput): Promise<NewCampaignResult> {
  const gate = await allowedAction("whatsapp.send");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (!env.whatsapp.enabled) return { ok: false, error: "WhatsApp nu e configurat pe server." };
  const r = await createWaCampaign({ id: gate.user.id, name: gate.user.name }, input);
  if (r.ok) await logAudit(actorOf(gate.user), { action: "whatsapp.campaign_create", module: "Whatsapp", objectId: r.id, objectName: `${String(input.name).slice(0, 80)} (${r.queued} destinatari)` });
  revalidatePath("/whatsapp/campanii");
  return r;
}
