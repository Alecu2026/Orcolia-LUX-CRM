import "server-only";
import { randomBytes } from "node:crypto";
import type { Device, Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { DEMO } from "../demo";
import { can, type PermissionSubject } from "../permissions";
import { decryptSecret } from "../secret-box";
import { DEVICE_FIELDS, unpackExtra, type DeviceRow, type DeviceTextKey } from "../devices";

type Viewer = PermissionSubject & { id: string };

/** Ce device-uri vede: toate (cu „Vede toate device-urile”) sau doar cele ale lui / la care i s-a dat acces. */
export function deviceScope(user: Viewer): Prisma.DeviceWhereInput {
  return can(user, "devices.all") ? {} : { OR: [{ userId: user.id }, { accessUserIds: { has: user.id } }] };
}

export function toDeviceRow(d: Device, canSecrets: boolean): DeviceRow {
  const text = Object.fromEntries(DEVICE_FIELDS.map((f) => [f.key, d[f.key] ?? null])) as Record<Exclude<DeviceTextKey, "name">, string | null>;
  return {
    ...text,
    id: d.id,
    name: d.name,
    seq: d.seq ?? null,
    webUser: canSecrets ? decryptSecret(d.webUser) : null,
    hasWebUser: !!d.webUser,
    hasWebPassword: !!d.webPassword,
    vpnUser: canSecrets ? decryptSecret(d.vpnUser) : null,
    hasVpnUser: !!d.vpnUser,
    hasVpnPassword: !!d.vpnPassword,
    hasTradePassword: !!d.tradeEmailPassword,
    emailCreated: d.emailCreated,
    locationColor: d.locationColor ?? null,
    color: d.color ?? null,
    extra: unpackExtra(d.extra),
    projectId: d.projectId ?? null,
    userId: d.userId ?? null,
    accessUserIds: d.accessUserIds,
  };
}

export const DEVICE_LIST_MAX = 5000;

export async function listDevices(user: Viewer, where: Prisma.DeviceWhereInput = {}): Promise<DeviceRow[]> {
  if (DEMO || !can(user, "devices.view")) return [];
  const rows = await prisma.device.findMany({ where: { AND: [deviceScope(user), where] }, orderBy: [{ seq: "asc" }, { createdAt: "asc" }], take: DEVICE_LIST_MAX });
  const secrets = can(user, "devices.secrets");
  return rows.map((d) => toDeviceRow(d, secrets));
}

export type DeviceUserOpt = { id: string; name: string; canView: boolean };

/** Utilizatorii activi pentru „Utilizator” / „Acces”, cu semnul dacă au deja dreptul de a vedea pagina Device-uri. */
export async function deviceUserOptions(): Promise<DeviceUserOpt[]> {
  if (DEMO) return [];
  const rows = await prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true, permissions: true }, orderBy: { name: "asc" } });
  return rows.map((u) => ({ id: u.id, name: u.name, canView: can(u, "devices.view") }));
}

/** Toate proiectele (și cele închise: device-ul rămâne legat de ele). */
export async function deviceProjectOptions(): Promise<{ id: string; name: string }[]> {
  if (DEMO) return [];
  return prisma.project.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
}

/** Id nou de document (ca la MongoDB: 4 octeți timp + 8 aleatori), ca să putem insera în lot și apoi citi exact rândurile create. */
export const newObjectId = () => Math.floor(Date.now() / 1000).toString(16).padStart(8, "0") + randomBytes(8).toString("hex");

/** Numere (ID scurt) pentru device-uri noi: se păstrează cele cerute, dacă sunt libere; restul continuă de la contor. */
export async function allocateDeviceSeqs(wanted: (number | undefined)[]): Promise<number[]> {
  const asked = [...new Set(wanted.filter((n): n is number => !!n && n > 0))];
  const taken = new Set(asked.length ? (await prisma.device.findMany({ where: { seq: { in: asked } }, select: { seq: true } })).map((r) => r.seq!) : []);
  const keep = wanted.map((n) => {
    if (!n || n <= 0 || taken.has(n)) return null;
    taken.add(n);
    return n;
  });
  const [counter, top] = await Promise.all([
    prisma.counter.findUnique({ where: { name: "device-seq" }, select: { value: true } }),
    prisma.device.findFirst({ where: { seq: { not: null } }, orderBy: { seq: "desc" }, select: { seq: true } }),
  ]);
  let next = Math.max(counter?.value ?? 0, top?.seq ?? 0, ...keep.map((n) => n ?? 0));
  const out = keep.map((n) => n ?? ++next);
  await prisma.counter.upsert({ where: { name: "device-seq" }, create: { name: "device-seq", value: next }, update: { value: next } });
  return out;
}
