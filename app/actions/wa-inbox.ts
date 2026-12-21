"use server";

import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/services/audit";
import { actorOf, allowedAction } from "@/lib/services/action-gate";
import { getSession, enableWebhook, WahaError } from "@/lib/waha";
import { waSend } from "@/lib/services/wa-chat";
import { cancelWaCampaign } from "@/lib/services/wa-campaigns";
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

/** Anulează ce n-a plecat încă dintr-o campanie. */
export async function cancelWaCampaignAction(campaignId: string): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.send");
  if ("error" in gate) return { ok: false, error: gate.error };
  const count = await cancelWaCampaign(String(campaignId ?? ""));
  if (count) await logAudit(actorOf(gate.user), { action: "whatsapp.cancel", module: "Whatsapp", objectName: `${count} mesaje din campanie` });
  revalidatePath("/whatsapp/campanii");
  return { ok: true, count };
}
