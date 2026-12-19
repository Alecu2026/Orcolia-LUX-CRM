"use server";

import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/services/audit";
import { actorOf, allowedAction } from "@/lib/services/action-gate";
import { enqueueWhatsapp, type QueueResult, type WhatsappRecipient } from "@/lib/services/whatsapp";
import { logoutSession, requestPairingCode, startSession, stopSession, WahaError } from "@/lib/waha";

type Result = { ok: true } | { ok: false; error: string };
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof WahaError || e instanceof Error ? e.message : "Eroare necunoscută." });
const notReady = (): string | null => (env.whatsapp.enabled ? null : "WhatsApp nu e configurat pe server (lipsesc WAHA_URL și WAHA_API_KEY în .env).");

/** Pornește sesiunea: după câteva secunde apare codul QR. */
export async function whatsappConnect(): Promise<Result> {
  const gate = await allowedAction("whatsapp.connect");
  if ("error" in gate) return { ok: false, error: gate.error };
  const off = notReady();
  if (off) return { ok: false, error: off };
  try {
    await startSession();
  } catch (e) {
    return fail(e);
  }
  await logAudit(actorOf(gate.user), { action: "whatsapp.connect", module: "Whatsapp" });
  return { ok: true };
}

export async function whatsappStop(): Promise<Result> {
  const gate = await allowedAction("whatsapp.connect");
  if ("error" in gate) return { ok: false, error: gate.error };
  try {
    await stopSession();
  } catch (e) {
    return fail(e);
  }
  await logAudit(actorOf(gate.user), { action: "whatsapp.stop", module: "Whatsapp" });
  return { ok: true };
}

/** Deconectează telefonul (la următoarea conectare e nevoie de un cod QR nou). Cere confirmarea 2FA la conturile care o au. */
export async function whatsappLogout(): Promise<Result> {
  const gate = await allowedAction("whatsapp.connect", { stepUp: true });
  if ("error" in gate) return { ok: false, error: gate.error };
  try {
    await logoutSession();
  } catch (e) {
    return fail(e);
  }
  await logAudit(actorOf(gate.user), { action: "whatsapp.logout", module: "Whatsapp" });
  return { ok: true };
}

/** Cod de împerechere pentru conectarea de pe același telefon (fără să scanezi un QR). */
export async function whatsappPairingCode(phone: string): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  const gate = await allowedAction("whatsapp.connect");
  if ("error" in gate) return { ok: false, error: gate.error };
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) return { ok: false, error: "Scrie numărul cu prefix, de exemplu 37369123456." };
  try {
    return { ok: true, code: await requestPairingCode(digits) };
  } catch (e) {
    return fail(e);
  }
}

/** Pune mesajele în coadă (pleacă unul câte unul, cu pauze). */
export async function whatsappQueue(input: { recipients: WhatsappRecipient[]; text: string }): Promise<QueueResult> {
  const gate = await allowedAction("whatsapp.send");
  if ("error" in gate) return { ok: false, error: gate.error };
  const off = notReady();
  if (off) return { ok: false, error: off };
  const res = await enqueueWhatsapp({ id: gate.user.id, name: gate.user.name }, input);
  if (res.ok) await logAudit(actorOf(gate.user), { action: "whatsapp.queue", module: "Whatsapp", objectId: res.campaignId, objectName: `${res.queued} mesaje` });
  return res;
}

/** Anulează un mesaj din coadă sau, fără `id`, toată coada. */
export async function whatsappCancel(id?: string): Promise<{ ok: boolean; error?: string; count?: number }> {
  const gate = await allowedAction("whatsapp.send");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (id !== undefined && !OBJECT_ID.test(id)) return { ok: false, error: "Mesaj invalid." };
  const res = await prisma.whatsappMessage.updateMany({ where: { status: "QUEUED", ...(id ? { id } : {}) }, data: { status: "CANCELLED", error: "Anulat." } });
  if (!id && res.count) await logAudit(actorOf(gate.user), { action: "whatsapp.cancel", module: "Whatsapp", objectName: `${res.count} mesaje` });
  return { ok: true, count: res.count };
}

/** Pune la loc în coadă un mesaj eșuat. */
export async function whatsappRetry(id: string): Promise<{ ok: boolean; error?: string }> {
  const gate = await allowedAction("whatsapp.send");
  if ("error" in gate) return { ok: false, error: gate.error };
  if (!OBJECT_ID.test(id)) return { ok: false, error: "Mesaj invalid." };
  const res = await prisma.whatsappMessage.updateMany({ where: { id, status: "FAILED" }, data: { status: "QUEUED", attempts: 0, error: null } });
  return res.count ? { ok: true } : { ok: false, error: "Mesajul nu mai poate fi retrimis." };
}
