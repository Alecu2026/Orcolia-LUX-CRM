"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, type CurrentUser } from "@/lib/dal";
import { DEMO } from "@/lib/demo";
import { can, canViewTask } from "@/lib/permissions";
import { env } from "@/lib/env";
import { MUTED_MAX, NOTIFY_CHANNELS, NOTIFY_MODE_MINE, NOTIFY_SCOPES, isNotifyChannel, type TestChannelResult } from "@/lib/notify-prefs";
import { NOTIFY_EVENT_KEYS } from "@/lib/notify-meta";
import { logAudit } from "@/lib/services/audit";

type Result = { ok: true } | { ok: false; error: string };

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const DEMO_MSG = "Mod demo: conectează o bază de date pentru a salva.";
const NO_PERM = "Nu ai permisiunea să-ți alegi singur notificările. Cere-o administratorului.";

const idList = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && OBJECT_ID.test(x)))];
const mayChoose = (u: CurrentUser) => can(u, "notify.self");

export type MyNotifyPrefsInput = {
  offChannels: string[];
  mineOnly: boolean;
  mutedUserIds: string[];
  /** Sarcinile care rămân oprite (din Setări se pot doar scoate; o sarcină se oprește din pagina ei). */
  keepMutedTaskIds: string[];
  /** Tipurile de evenimente; „ALL” = toate (la administrator: lista goală, care include și tipurile viitoare). */
  events: string[] | "ALL";
  /** Doar pentru rolul Administrator: sursa notificărilor. */
  scope?: string;
  scopeTeamIds?: string[];
  scopeMemberIds?: string[];
};

/**
 * Salvează preferințele de notificare ale utilizatorului (doar pentru contul lui, doar cu permisiunea „notify.self”): canalele oprite, modul „doar ale mele”,
 * persoanele și sarcinile oprite, tipurile de evenimente și (la administrator) sursa. Tipurile și sursa sunt aceleași câmpuri pe care le vede administratorul în fișa lui.
 */
export async function saveMyNotifyPrefsAction(input: MyNotifyPrefsInput): Promise<Result> {
  const user = await requireUser();
  if (DEMO) return { ok: false, error: DEMO_MSG };
  if (!mayChoose(user)) return { ok: false, error: NO_PERM };
  const offChannels = [...new Set((Array.isArray(input?.offChannels) ? input.offChannels : []).filter(isNotifyChannel))];
  const wanted = idList(input?.mutedUserIds).filter((id) => id !== user.id).slice(0, MUTED_MAX);
  // doar conturi care există (un id inventat nu ajunge în listă)
  const existing = wanted.length ? await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true } }) : [];
  const okIds = new Set(existing.map((u) => u.id));
  const mutedUserIds = wanted.filter((id) => okIds.has(id));
  const current = await prisma.user.findUnique({ where: { id: user.id }, select: { role: true, mutedTaskIds: true, notifyEvents: true, notifyScope: true } });
  const keep = new Set(idList(input?.keepMutedTaskIds));
  const mutedTaskIds = (current?.mutedTaskIds ?? []).filter((id) => keep.has(id));
  const adminRole = current?.role === "ADMIN";

  // tipurile de evenimente: la administrator „toate” = listă goală (și tipurile adăugate în viitor); la angajat = toate bifate explicit
  const events = input?.events === "ALL" ? (adminRole ? [] : [...NOTIFY_EVENT_KEYS]) : [...new Set((Array.isArray(input?.events) ? input.events : []).filter((e) => typeof e === "string" && NOTIFY_EVENT_KEYS.includes(e)))];
  const data: Record<string, unknown> = { notifyOffChannels: offChannels, notifyMode: input?.mineOnly ? NOTIFY_MODE_MINE : null, mutedUserIds, mutedTaskIds, notifyEvents: events };
  if (adminRole) {
    const scope = (NOTIFY_SCOPES as readonly string[]).includes(String(input?.scope)) ? String(input.scope) : "ALL";
    data.notifyScope = scope;
    data.notifyTeamIds = scope === "TEAMS" ? idList(input?.scopeTeamIds) : [];
    data.notifyMemberIds = scope === "MEMBERS" ? idList(input?.scopeMemberIds) : [];
  }
  await prisma.user.update({ where: { id: user.id }, data });
  await logAudit(
    { id: user.id, name: user.name, role: user.role, isSuperAdmin: user.isSuperAdmin },
    {
      action: "user.notify_prefs",
      module: "Users",
      objectId: user.id,
      objectName: user.name,
      newValue: [
        input?.mineOnly ? "doar sarcinile mele" : "setat de administrator",
        offChannels.length ? `canale oprite: ${offChannels.join(", ")}` : "toate canalele",
        `${mutedUserIds.length} persoane oprite`,
        `${mutedTaskIds.length} sarcini oprite`,
      ].join(" · "),
    },
  ).catch(() => {});
  revalidatePath("/settings");
  return { ok: true };
}

/** Oprește / pornește notificările utilizatorului pentru o sarcină sau cerere pe care o poate vedea (butonul din pagina ei). */
export async function setTaskMuteAction(taskId: string, muted: boolean): Promise<Result | { ok: true; muted: boolean }> {
  const user = await requireUser();
  if (DEMO) return { ok: false, error: DEMO_MSG };
  if (!mayChoose(user)) return { ok: false, error: NO_PERM };
  if (typeof taskId !== "string" || !OBJECT_ID.test(taskId)) return { ok: false, error: "Sarcină inexistentă." };
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, creatorId: true, assigneeId: true, extraAssigneeIds: true, teamId: true, extraTeamIds: true },
  });
  if (!task || !canViewTask(user, task)) return { ok: false, error: "Sarcină inexistentă." };
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { mutedTaskIds: true } });
  const list = me?.mutedTaskIds ?? [];
  const has = list.includes(taskId);
  if (muted && !has) {
    if (list.length >= MUTED_MAX) return { ok: false, error: "Ai prea multe sarcini oprite. Scoate din ele în Setări → Notificările mele." };
    await prisma.user.update({ where: { id: user.id }, data: { mutedTaskIds: { push: taskId } } });
  } else if (!muted && has) {
    await prisma.user.update({ where: { id: user.id }, data: { mutedTaskIds: list.filter((id) => id !== taskId) } });
  }
  revalidatePath("/settings");
  return { ok: true, muted };
}

/**
 * Notificarea de test: o trimite utilizatorului pe fiecare canal pornit (după preferințele salvate) și spune ce s-a întâmplat pe fiecare —
 * trimisă, oprită de el, indisponibilă (Telegram nelegat, niciun dispozitiv push, email neconfigurat) sau eșuată.
 */
export async function sendMyTestNotificationAction(): Promise<{ ok: true; results: TestChannelResult[] } | { ok: false; error: string }> {
  const user = await requireUser();
  if (DEMO) return { ok: false, error: DEMO_MSG };
  if (!mayChoose(user)) return { ok: false, error: NO_PERM };
  const me = await prisma.user.findUnique({
    where: { id: user.id },
    select: { email: true, name: true, notifyOffChannels: true, telegramChatId: true, telegramAccounts: { select: { chatId: true }, take: 1 } },
  });
  if (!me) return { ok: false, error: "Cont inexistent." };
  const title = "🔔 Notificare de test";
  const body = "Dacă vezi acest mesaj, notificările îți ajung pe acest canal.";
  const settingsUrl = `${env.appUrl.replace(/\/$/, "")}/settings`;
  const off = new Set(me.notifyOffChannels);
  const results: TestChannelResult[] = [];

  for (const { key } of NOTIFY_CHANNELS) {
    if (off.has(key)) {
      results.push({ channel: key, status: "off", detail: "Oprit de tine." });
      continue;
    }
    try {
      if (key === "inapp") {
        await prisma.notification.create({ data: { userId: user.id, title, body, url: "/settings" } });
        results.push({ channel: key, status: "sent", detail: "Trimisă: o vezi la clopoțel." });
      } else if (key === "push") {
        const { sendPushToUser } = await import("@/lib/push");
        const r = await sendPushToUser(user.id, { title, body, url: "/settings" });
        results.push(r.sent > 0
          ? { channel: key, status: "sent", detail: `Trimisă pe ${r.sent} dispozitive.` }
          : { channel: key, status: "unavailable", detail: env.vapid.enabled ? "Niciun dispozitiv abonat: pornește notificările push pe telefon sau calculator." : "Notificările push nu sunt configurate pe server." });
      } else if (key === "telegram") {
        const chat = me.telegramChatId || me.telegramAccounts[0]?.chatId;
        if (!chat) results.push({ channel: key, status: "unavailable", detail: "Telegram nu e legat de contul tău." });
        else if (!env.telegram.botToken) results.push({ channel: key, status: "unavailable", detail: "Botul Telegram nu e configurat pe server." });
        else {
          const { sendMessage } = await import("@/lib/telegram");
          const r = await sendMessage(chat, `${title}\n${body}`);
          results.push(r ? { channel: key, status: "sent", detail: "Trimisă în Telegram." } : { channel: key, status: "failed", detail: "Telegram a refuzat mesajul (vezi Jurnal notificări)." });
        }
      } else if (key === "email") {
        if (!env.smtp.enabled) results.push({ channel: key, status: "unavailable", detail: "Trimiterea de emailuri nu e configurată pe server." });
        else {
          const { sendTestNotificationEmail } = await import("@/lib/email");
          await sendTestNotificationEmail({ to: me.email, name: me.name, url: settingsUrl });
          results.push({ channel: key, status: "sent", detail: `Trimis la ${me.email}.` });
        }
      }
    } catch (e) {
      results.push({ channel: key, status: "failed", detail: e instanceof Error ? e.message : String(e) });
    }
  }
  return { ok: true, results };
}
