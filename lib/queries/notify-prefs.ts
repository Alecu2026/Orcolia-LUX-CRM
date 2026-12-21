import "server-only";
import { prisma } from "../prisma";
import { DEMO } from "../demo";
import { taskNo } from "../task-number";
import { NOTIFY_MODE_MINE, NOTIFY_SCOPES, isNotifyChannel, type MyNotifyPrefs, type NotifyScope } from "../notify-prefs";
import { NOTIFY_EVENT_KEYS } from "../notify-meta";

/** Preferințele de notificare ale utilizatorului, pentru Setări → Notificările mele. */
export async function myNotifyPrefs(userId: string): Promise<MyNotifyPrefs> {
  const empty: MyNotifyPrefs = { offChannels: [], mineOnly: false, mutedUserIds: [], mutedTasks: [], adminRole: false, events: [], scope: "ALL", scopeTeamIds: [], scopeMemberIds: [] };
  if (DEMO) return empty;
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true, notifyOffChannels: true, notifyMode: true, mutedUserIds: true, mutedTaskIds: true,
      notifyEvents: true, notifyScope: true, notifyTeamIds: true, notifyMemberIds: true,
    },
  });
  if (!u) return empty;
  const tasks = u.mutedTaskIds.length
    ? await prisma.task.findMany({ where: { id: { in: u.mutedTaskIds } }, select: { id: true, seq: true, number: true, title: true, type: true }, orderBy: { createdAt: "desc" } })
    : [];
  return {
    offChannels: u.notifyOffChannels.filter(isNotifyChannel),
    mineOnly: u.notifyMode === NOTIFY_MODE_MINE,
    mutedUserIds: u.mutedUserIds,
    mutedTasks: tasks.map((t) => ({ id: t.id, no: taskNo(t), title: t.title, type: t.type })),
    adminRole: u.role === "ADMIN",
    events: u.notifyEvents.filter((e) => NOTIFY_EVENT_KEYS.includes(e)),
    scope: (NOTIFY_SCOPES as readonly string[]).includes(u.notifyScope) ? (u.notifyScope as NotifyScope) : "ALL",
    scopeTeamIds: u.notifyTeamIds,
    scopeMemberIds: u.notifyMemberIds,
  };
}

/** Are utilizatorul notificările oprite pentru această sarcină? (butonul din pagina sarcinii) */
export async function isTaskMuted(userId: string, taskId: string): Promise<boolean> {
  if (DEMO) return false;
  const n = await prisma.user.count({ where: { id: userId, mutedTaskIds: { has: taskId } } });
  return n > 0;
}
