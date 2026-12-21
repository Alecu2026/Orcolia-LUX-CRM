import "server-only";
import { prisma } from "../prisma";
import { NOTIFY_MODE_MINE, type NotifyChannel } from "../notify-prefs";
import { can } from "../permissions";

/** Își poate alege singur notificările? (permisiunea „notify.self”; rolul Administrator o are, ca pe toate). Fără ea, alegerile lui personale nu se aplică. */
export function mayChooseOwn(u: { role: string; permissions?: string[] | null }): boolean {
  return can({ role: u.role === "ADMIN" ? "ADMIN" : "STAFF", permissions: u.permissions ?? [] }, "notify.self");
}

/** Despre ce e notificarea: sarcina / cererea și cine a făcut acțiunea (dacă e cazul). */
export type NotifyContext = { taskId?: string | null; actorId?: string | null };

/** Răspunde dacă un destinatar primește notificarea pe un canal. */
export type NotifyGate = (userId: string, channel: NotifyChannel) => boolean;

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * Preferințele personale ale destinatarilor (Setări → Notificările mele), citite o singură dată pentru o notificare. Contează doar la cei cu permisiunea
 * „notify.self” (dacă administratorul o retrage, alegerile rămân salvate, dar nu se mai aplică). Ele au prioritate față de setările administratorului:
 *  - canalul oprit: nimic pe acel canal;
 *  - sarcina oprită: nimic despre ea, pe niciun canal;
 *  - persoana oprită: nimic din ce face ea și nimic despre sarcinile asignate ei, în afară de sarcinile asignate și destinatarului (pe acelea le oprește doar „sarcina oprită”).
 * Modul „doar ale mele” nu se aplică aici, ci la alegerea destinatarilor de administrator / observator (lib/services/notifications.ts).
 */
export async function notifyGate(userIds: Iterable<string>, ctx: NotifyContext = {}): Promise<NotifyGate> {
  const ids = [...new Set([...userIds].filter((id) => typeof id === "string" && OBJECT_ID.test(id)))];
  if (ids.length === 0) return () => true;
  const users = await prisma.user
    .findMany({ where: { id: { in: ids } }, select: { id: true, role: true, permissions: true, teamIds: true, notifyOffChannels: true, mutedUserIds: true, mutedTaskIds: true } })
    .catch((e) => {
      // dacă preferințele nu se pot citi, notificarea pleacă (mai bine o notificare în plus decât una pierdută)
      console.error("[notify] preferințele destinatarilor nu s-au putut citi", e);
      return [];
    });
  const prefs = new Map(users.filter(mayChooseOwn).map((u) => [u.id, u]));

  const taskId = ctx.taskId && OBJECT_ID.test(ctx.taskId) ? ctx.taskId : null;
  const needTask = !!taskId && [...prefs.values()].some((u) => (u.mutedUserIds ?? []).length > 0);
  const task = needTask
    ? await prisma.task.findUnique({ where: { id: taskId! }, select: { assigneeId: true, extraAssigneeIds: true, teamId: true, extraTeamIds: true } }).catch(() => null)
    : null;

  return (userId, channel) => {
    const p = prefs.get(userId);
    if (!p) return true;
    if ((p.notifyOffChannels ?? []).includes(channel)) return false;
    if (taskId && (p.mutedTaskIds ?? []).includes(taskId)) return false;
    const muted = p.mutedUserIds ?? [];
    if (muted.length === 0) return true;
    // sarcinile asignate și lui (direct sau echipei lui) nu se opresc prin persoane
    if (task) {
      const teams = p.teamIds ?? [];
      const mine =
        task.assigneeId === userId ||
        (task.extraAssigneeIds ?? []).includes(userId) ||
        [task.teamId, ...(task.extraTeamIds ?? [])].some((t) => !!t && teams.includes(t));
      if (mine) return true;
      if (task.assigneeId && muted.includes(task.assigneeId)) return false;
    }
    if (ctx.actorId && muted.includes(ctx.actorId)) return false;
    return true;
  };
}

/** Păstrează doar destinatarii care primesc notificarea pe canalul dat. */
export async function allowedOn(userIds: Iterable<string>, channel: NotifyChannel, ctx: NotifyContext = {}): Promise<string[]> {
  const ids = [...new Set(userIds)];
  const gate = await notifyGate(ids, ctx);
  return ids.filter((id) => gate(id, channel));
}

/** Scoate utilizatorii care au ales „doar ale mele” și au voie să aleagă singuri (folosit la destinatarii de administrator / observator). */
export function withoutMineOnly<T extends { id: string; role: string; permissions: string[]; notifyMode?: string | null }>(users: T[]): T[] {
  return users.filter((u) => u.notifyMode !== NOTIFY_MODE_MINE || !mayChooseOwn(u));
}
