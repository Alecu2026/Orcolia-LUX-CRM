"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser, type CurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { DEMO } from "@/lib/demo";
import { logAudit } from "@/lib/services/audit";
import { decryptSecret, encryptSecret } from "@/lib/secret-box";
import { DEVICE_FIELDS, DEVICE_MAX_EXTRA, DEVICE_MAX_ROWS, DEVICE_MAX_TEXT, deviceLinks, packExtra, safeDeviceUrl, unpackExtra, type DeviceInput, type DevicePatch, type DeviceRow, type DeviceSecretKey, type MappedDevices } from "@/lib/devices";
import { allocateDeviceSeqs, DEVICE_LIST_MAX, deviceProjectOptions, deviceScope, deviceUserOptions, listDevices, newObjectId, toDeviceRow, type DeviceUserOpt } from "@/lib/services/devices";
import { parseDeviceFile } from "@/lib/services/device-file";
import { openDeviceProxy, probeDevice } from "@/lib/services/device-proxy";
import { getSessionToken, hashToken } from "@/lib/session";

const OID = /^[0-9a-f]{24}$/i;
const COLOR = /^#[0-9a-f]{6}$/i;
const SECRET_KEYS: DeviceSecretKey[] = ["webUser", "webPassword", "vpnUser", "vpnPassword", "tradeEmailPassword"];
const OTHER_LABELS: Record<string, string> = {
  webUser: "Utilizator pagină",
  webPassword: "Parolă pagină",
  vpnUser: "Utilizator VPN",
  vpnPassword: "Parolă VPN",
  tradeEmailPassword: "Parolă Email Trade",
  userId: "Utilizator",
  accessUserIds: "Acces",
  projectId: "Proiect",
  emailCreated: "Email creat",
  color: "Culoare rând",
  locationColor: "Culoare locație",
  extra: "Alte câmpuri",
};

const actor = (u: CurrentUser) => ({ id: u.id, name: u.name, role: u.role, isSuperAdmin: u.isSuperAdmin });
const idOrNull = (v: unknown) => (typeof v === "string" && OID.test(v) ? v : null);
const cleanIds = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && OID.test(x)))].slice(0, 500);
const cleanText = (v: unknown, max = DEVICE_MAX_TEXT): string | null => String(v ?? "").trim().slice(0, max) || null;
const isSecret = (k: string) => (SECRET_KEYS as string[]).includes(k);

function cleanExtra(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => [k.trim().slice(0, 60), String(x ?? "").trim().slice(0, 500)] as const)
      .filter(([k, x]) => k && x)
      .slice(0, DEVICE_MAX_EXTRA),
  );
}

/** Câmpurile obișnuite + secretele (criptate) dintr-un rând / o modificare; doar cheile prezente. */
function buildData(src: DeviceInput | DevicePatch, withSecrets: boolean): { data: Record<string, unknown>; error?: string } {
  const data: Record<string, unknown> = {};
  for (const f of DEVICE_FIELDS) {
    if (src[f.key] === undefined) continue;
    const v = cleanText(src[f.key], f.max);
    if (f.key === "name" && !v) return { data, error: "Numele e obligatoriu." };
    if (f.key === "webUrl" && v && !safeDeviceUrl(v)) return { data, error: "Adresa paginii de gestionare nu e validă (doar http / https)." };
    data[f.key] = v;
  }
  if (withSecrets) {
    for (const k of SECRET_KEYS) {
      if (src[k] === undefined) continue;
      const v = cleanText(src[k], 300);
      data[k] = v ? encryptSecret(v) : null;
    }
  }
  if (src.emailCreated !== undefined) data.emailCreated = !!src.emailCreated;
  if (src.locationColor !== undefined) data.locationColor = COLOR.test(src.locationColor ?? "") ? src.locationColor : null;
  if (src.extra !== undefined) data.extra = packExtra(cleanExtra(src.extra));
  return { data };
}

/** Doar utilizatori / proiecte care există. */
async function existing(userIds: string[], projectIds: string[]) {
  const [users, projects] = await Promise.all([
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true } }) : [],
    projectIds.length ? prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true } }) : [],
  ]);
  return { users: new Set(users.map((u) => u.id)), projects: new Set(projects.map((p) => p.id)) };
}

export type DeviceSaveResult = { error?: string; row?: DeviceRow };

export async function updateDeviceAction(id: string, patch: DevicePatch): Promise<DeviceSaveResult> {
  const user = await requireUser();
  if (!can(user, "devices.view")) return { error: "Fără permisiune." };
  if (DEMO) return { error: "Mod demo." };
  if (!OID.test(id ?? "")) return { error: "Device invalid." };
  const keys = Object.keys(patch ?? {});
  const accessChange = keys.some((k) => k === "userId" || k === "accessUserIds");
  const secretChange = keys.some(isSecret);
  const editChange = keys.some((k) => k !== "userId" && k !== "accessUserIds");
  if (accessChange && !can(user, "devices.access")) return { error: "Nu ai dreptul să dai acces la device-uri." };
  if (secretChange && !can(user, "devices.secrets")) return { error: "Nu ai dreptul la parole și date VPN." };
  if (editChange && !can(user, "devices.edit")) return { error: "Fără permisiune de editare." };

  const before = await prisma.device.findFirst({ where: { AND: [{ id }, deviceScope(user)] } });
  if (!before) return { error: "Device inexistent sau fără acces." };

  const { data, error } = buildData(patch, secretChange);
  if (error) return { error };
  if (patch.color !== undefined) data.color = COLOR.test(patch.color ?? "") ? patch.color : null;
  const wantUser = patch.userId === undefined ? undefined : idOrNull(patch.userId);
  const wantProject = patch.projectId === undefined ? undefined : idOrNull(patch.projectId);
  const wantAccess = patch.accessUserIds === undefined ? undefined : cleanIds(patch.accessUserIds);
  const ok = await existing([...(wantUser ? [wantUser] : []), ...(wantAccess ?? [])], wantProject ? [wantProject] : []);
  if (wantUser !== undefined) data.userId = wantUser && ok.users.has(wantUser) ? wantUser : null;
  if (wantAccess !== undefined) data.accessUserIds = wantAccess.filter((x) => ok.users.has(x));
  if (wantProject !== undefined) data.projectId = wantProject && ok.projects.has(wantProject) ? wantProject : null;
  if (!Object.keys(data).length) return { row: toDeviceRow(before, can(user, "devices.secrets")) };

  const after = await prisma.device.update({ where: { id }, data: data as Prisma.DeviceUncheckedUpdateInput });
  // în jurnal: ce câmpuri s-au schimbat; valorile parolelor nu se scriu niciodată
  const show = (k: string, v: unknown) => {
    if (isSecret(k)) return v ? "••••" : null;
    if (k === "extra") return Object.entries(unpackExtra(v)).map(([n, x]) => `${n}: ${x}`).join(", ") || null;
    if (v == null || v === "") return null;
    if (Array.isArray(v)) return v.join(", ") || null;
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  };
  await logAudit(actor(user), {
    action: accessChange && !editChange ? "device.access" : "device.update",
    module: "Devices",
    objectId: id,
    objectName: after.name,
    details: {
      changes: Object.keys(data).map((k) => ({
        field: k,
        label: DEVICE_FIELDS.find((f) => f.key === k)?.label ?? OTHER_LABELS[k] ?? k,
        old: show(k, (before as Record<string, unknown>)[k]),
        new: show(k, data[k]),
      })),
    },
  });
  revalidatePath("/devices");
  return { row: toDeviceRow(after, can(user, "devices.secrets")) };
}

export type DeviceCreateResult = { error?: string; rows?: DeviceRow[]; created?: number; updated?: number; skipped?: number; warnings?: string[] };

/**
 * Adaugă unul sau mai multe device-uri (rapid, lipite din Excel sau din fișier). Cu `updateExisting`, un device cu același nume (care se vede) se completează
 * cu valorile nevide în loc să se dubleze; fără, se sare.
 */
export async function createDevicesAction(inputs: DeviceInput[], opts: { projectId?: string; userId?: string; accessUserIds?: string[]; updateExisting?: boolean } = {}): Promise<DeviceCreateResult> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !can(user, "devices.create")) return { error: "Fără permisiune." };
  if (DEMO) return { error: "Mod demo." };
  if (!Array.isArray(inputs) || !inputs.length) return { error: "Niciun device de adăugat." };
  if (inputs.length > DEVICE_MAX_ROWS) return { error: `Cel mult ${DEVICE_MAX_ROWS} device-uri odată.` };

  const secrets = can(user, "devices.secrets");
  const access = can(user, "devices.access");
  const all = can(user, "devices.all");
  const canUpdate = !!opts.updateExisting && can(user, "devices.edit");

  const [users, projects, present] = await Promise.all([
    prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true, email: true } }),
    prisma.project.findMany({ select: { id: true, name: true } }),
    prisma.device.findMany({ select: { id: true, name: true, userId: true, accessUserIds: true } }),
  ]);
  const key = (s: string) => s.trim().toLowerCase();
  const userBy = new Map(users.flatMap((u) => [[key(u.name), u.id], [key(u.email), u.id], [u.id, u.id]] as [string, string][]));
  const projectBy = new Map(projects.flatMap((p) => [[key(p.name), p.id], [p.id, p.id]] as [string, string][]));
  const byName = new Map(present.map((d) => [key(d.name), d]));

  const warnings = new Set<string>();
  const creates: (Record<string, unknown> & { id: string })[] = [];
  const wanted: (number | undefined)[] = [];
  const updates: { id: string; data: Record<string, unknown> }[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let droppedSecrets = false;

  for (const src of inputs) {
    const name = cleanText(src?.name);
    if (!name) {
      skipped++;
      continue;
    }
    // doar valorile completate (un câmp gol din fișier nu șterge ce există)
    const filled = Object.fromEntries(Object.entries(src).filter(([, v]) => v !== "" && v != null)) as DeviceInput;
    filled.name = name;
    if (!secrets && SECRET_KEYS.some((k) => filled[k])) droppedSecrets = true;
    const { data, error } = buildData(filled, secrets);
    if (error) {
      warnings.add(`${name}: ${error}`);
      skipped++;
      continue;
    }

    let projectId = idOrNull(opts.projectId);
    if (filled.projectName) {
      const found = projectBy.get(key(String(filled.projectName)));
      if (found) projectId = found;
      else warnings.add(`Proiect negăsit: ${filled.projectName}`);
    }
    if (projectId && projectBy.has(projectId)) data.projectId = projectId;
    let userId = access ? idOrNull(opts.userId) : null;
    if (filled.userName) {
      const found = userBy.get(key(String(filled.userName)));
      if (!found) warnings.add(`Utilizator negăsit: ${filled.userName}`);
      else if (access) userId = found;
    }
    if (userId && userBy.has(userId)) data.userId = userId;

    const same = byName.get(key(name));
    if (same || seen.has(key(name))) {
      const visible = !!same && (all || same.userId === user.id || same.accessUserIds.includes(user.id));
      if (same && canUpdate && visible) {
        delete data.name;
        updates.push({ id: same.id, data });
      } else {
        skipped++;
        warnings.add(`Există deja: ${name}`);
      }
      continue;
    }
    seen.add(key(name));
    // cine nu vede toate device-urile trebuie să-l vadă măcar pe cel adăugat de el
    const given = access ? cleanIds(opts.accessUserIds).filter((x) => userBy.has(x)) : [];
    creates.push({ ...data, id: newObjectId(), createdById: user.id, accessUserIds: [...new Set([...(all ? [] : [user.id]), ...given])] });
    const seq = Number(filled.seq);
    wanted.push(Number.isInteger(seq) && seq > 0 && seq < 1e9 ? seq : undefined);
  }
  if (droppedSecrets) warnings.add("Parolele și datele VPN nu s-au salvat: lipsește permisiunea „Parole și date VPN”.");

  if (creates.length) {
    const seqs = await allocateDeviceSeqs(wanted);
    await prisma.device.createMany({ data: creates.map((c, i) => ({ ...c, seq: seqs[i] })) as unknown as Prisma.DeviceCreateManyInput[] });
  }
  for (let i = 0; i < updates.length; i += 20) {
    await Promise.all(updates.slice(i, i + 20).map((u) => prisma.device.update({ where: { id: u.id }, data: u.data as Prisma.DeviceUncheckedUpdateInput })));
  }

  const ids = [...creates.map((c) => c.id), ...updates.map((u) => u.id)];
  const rows = ids.length ? await listDevices(user, { id: { in: ids } }) : [];
  if (ids.length) {
    const single = ids.length === 1 && creates.length === 1;
    await logAudit(actor(user), {
      action: single ? "device.create" : "device.import",
      module: "Devices",
      objectId: single ? ids[0] : null,
      objectName: single ? (rows[0]?.name ?? null) : `${creates.length} adăugate, ${updates.length} actualizate`,
    });
    revalidatePath("/devices");
  }
  return { rows, created: creates.length, updated: updates.length, skipped, warnings: [...warnings].slice(0, 30) };
}

export type DeviceBulkOp =
  | { type: "project"; projectId: string | null }
  | { type: "user"; userId: string | null }
  | { type: "access"; userIds: string[]; mode: "add" | "remove" }
  | { type: "review"; value: string }
  | { type: "delete" };

export type DeviceBulkResult = { error?: string; rows?: DeviceRow[]; deletedIds?: string[] };

/** Aceeași schimbare pe mai multe device-uri selectate (doar pe cele pe care le vede). */
export async function bulkDevicesAction(ids: string[], op: DeviceBulkOp): Promise<DeviceBulkResult> {
  const user = await requireUser();
  if (!can(user, "devices.view")) return { error: "Fără permisiune." };
  if (DEMO) return { error: "Mod demo." };
  const need = op.type === "delete" ? "devices.delete" : op.type === "user" || op.type === "access" ? "devices.access" : "devices.edit";
  if (!can(user, need)) return { error: "Fără permisiune." };
  const list = (Array.isArray(ids) ? ids : []).filter((x) => OID.test(x)).slice(0, 5000);
  if (!list.length) return { error: "Niciun device selectat." };
  const found = await prisma.device.findMany({ where: { AND: [{ id: { in: list } }, deviceScope(user)] }, select: { id: true, name: true, accessUserIds: true } });
  const mine = found.map((d) => d.id);
  if (!mine.length) return { error: "Device inexistent sau fără acces." };
  const where = { id: { in: mine } };

  let summary = "";
  if (op.type === "delete") {
    await prisma.device.deleteMany({ where });
    summary = found.map((d) => d.name).join(", ");
  } else if (op.type === "project") {
    const p = idOrNull(op.projectId);
    const ok = await existing([], p ? [p] : []);
    await prisma.device.updateMany({ where, data: { projectId: p && ok.projects.has(p) ? p : null } });
    summary = "proiect";
  } else if (op.type === "user") {
    const u = idOrNull(op.userId);
    const ok = await existing(u ? [u] : [], []);
    await prisma.device.updateMany({ where, data: { userId: u && ok.users.has(u) ? u : null } });
    summary = "utilizator";
  } else if (op.type === "access") {
    const asked = cleanIds(op.userIds);
    const ok = await existing(asked, []);
    const set = asked.filter((x) => ok.users.has(x));
    for (let i = 0; i < found.length; i += 20) {
      await Promise.all(
        found.slice(i, i + 20).map((d) =>
          prisma.device.update({
            where: { id: d.id },
            data: { accessUserIds: op.mode === "add" ? [...new Set([...d.accessUserIds, ...set])] : d.accessUserIds.filter((x) => !set.includes(x)) },
          }),
        ),
      );
    }
    summary = `${op.mode === "add" ? "acces adăugat" : "acces retras"}: ${set.join(", ")}`;
  } else {
    await prisma.device.updateMany({ where, data: { review: cleanText(op.value, 500) } });
    summary = `revizie: ${cleanText(op.value, 500) ?? "—"}`;
  }
  await logAudit(actor(user), {
    action: op.type === "delete" ? "device.delete" : op.type === "user" || op.type === "access" ? "device.access" : "device.update",
    module: "Devices",
    objectId: mine.length === 1 ? mine[0] : null,
    objectName: mine.length === 1 ? found[0].name : `${mine.length} device-uri`,
    newValue: summary.slice(0, 1000),
  });
  revalidatePath("/devices");
  if (op.type === "delete") return { deletedIds: mine };
  const secrets = can(user, "devices.secrets");
  const rows = await prisma.device.findMany({ where });
  return { rows: rows.map((d) => toDeviceRow(d, secrets)) };
}

export type DeviceSecrets = { error?: string } & Partial<Record<DeviceSecretKey, string>>;

/** Parolele unui device, doar la cerere (nu se trimit cu lista); fiecare afișare rămâne în jurnal. */
export async function revealDeviceSecretsAction(id: string): Promise<DeviceSecrets> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !can(user, "devices.secrets")) return { error: "Nu ai dreptul la parole și date VPN." };
  if (DEMO || !OID.test(id ?? "")) return { error: "Device invalid." };
  const d = await prisma.device.findFirst({ where: { AND: [{ id }, deviceScope(user)] }, select: { name: true, webUser: true, webPassword: true, vpnUser: true, vpnPassword: true, tradeEmailPassword: true } });
  if (!d) return { error: "Device inexistent sau fără acces." };
  await logAudit(actor(user), { action: "device.reveal", module: "Devices", objectId: id, objectName: d.name });
  return { webUser: decryptSecret(d.webUser) ?? "", webPassword: decryptSecret(d.webPassword) ?? "", vpnUser: decryptSecret(d.vpnUser) ?? "", vpnPassword: decryptSecret(d.vpnPassword) ?? "", tradeEmailPassword: decryptSecret(d.tradeEmailPassword) ?? "" };
}

/** Deschiderea paginii de gestionare — doar pentru jurnal (linkul se deschide direct din browser). */
export async function logDeviceOpenAction(id: string, address: string): Promise<void> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !can(user, "devices.open") || DEMO || !OID.test(id ?? "")) return;
  const d = await prisma.device.findFirst({ where: { AND: [{ id }, deviceScope(user)] }, select: { name: true } });
  if (d) await logAudit(actor(user), { action: "device.open", module: "Devices", objectId: id, objectName: d.name, newValue: String(address).slice(0, 300) });
}

export type DeviceLogin = { error?: string; url?: string; user?: string; password?: string };

/**
 * „Conectează-te”: utilizatorul și parola paginii de gestionare, doar la click și doar cu „Conectare automată”; fiecare conectare rămâne în jurnal.
 * Adresa se ia din device (browserul poate alege doar una dintre adresele lui, nu trimite alta).
 */
export async function deviceConnectAction(id: string, address?: string): Promise<DeviceLogin> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !can(user, "devices.open") || !can(user, "devices.connect")) return { error: "Nu ai dreptul la conectarea automată." };
  if (DEMO || !OID.test(id ?? "")) return { error: "Device invalid." };
  const d = await prisma.device.findFirst({ where: { AND: [{ id }, deviceScope(user)] } });
  if (!d) return { error: "Device inexistent sau fără acces." };
  const links = deviceLinks(d);
  const link = links.find((l) => l.raw === address) ?? links[0];
  if (!link) return { error: "Device-ul nu are adresă (URL sau IP)." };
  const login = decryptSecret(d.webUser) ?? "";
  const password = decryptSecret(d.webPassword) ?? "";
  if (!login && !password) return { error: "Device-ul nu are utilizator și parolă pentru pagină." };
  await logAudit(actor(user), { action: "device.connect", module: "Devices", objectId: id, objectName: d.name, newValue: link.url.slice(0, 300) });
  return { url: link.url, user: login, password };
}

export type DeviceProxyResult = {
  url?: string;
  /** Adresa device-ului deschisă prin proxy (alta decât cea cerută, dacă aceea nu răspunde). */
  address?: string;
  unreachable?: string;
  /** Adresele încercate fără succes, cu motivul. */
  tried?: { label: string; raw: string; reason: string }[];
};

/**
 * Adresa din CRM prin care serverul aduce pagina device-ului (lib/services/device-proxy.ts).
 * `unreachable` = serverul CRM nu ajunge la device (de ex. nu e în rețeaua / VPN-ul lui): rămâne calea directă din browser.
 * Cu `fallback` (adresa n-a fost aleasă de utilizator): dacă prima adresă nu răspunde, se încearcă celelalte (IP, Wireguard, APN, LAN2), toate deodată, și se ia prima care merge, în ordinea fișei.
 */
export async function deviceProxyAction(id: string, address?: string, fallback = false): Promise<DeviceProxyResult> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !can(user, "devices.open") || DEMO || !OID.test(id ?? "")) return {};
  const d = await prisma.device.findFirst({ where: { AND: [{ id }, deviceScope(user)] } });
  if (!d) return {};
  const links = deviceLinks(d);
  const link = links.find((l) => l.raw === address) ?? links[0];
  const token = await getSessionToken();
  if (!link || !token) return {};
  const order = fallback ? [link, ...links.filter((l) => l !== link)] : [link];
  const probes = order.map((l) => probeDevice(l.url).catch((e: unknown) => (e instanceof Error ? e.message : String(e))));
  const tried: NonNullable<DeviceProxyResult["tried"]> = [];
  for (let i = 0; i < order.length; i++) {
    const failed = await probes[i];
    if (failed) {
      tried.push({ label: order[i].label, raw: order[i].raw, reason: failed });
      continue;
    }
    const opened = await openDeviceProxy({ userId: user.id, deviceId: id, sessionHash: hashToken(token), url: order[i].url, probed: true });
    if ("url" in opened) return { url: opened.url, address: order[i].raw, tried };
    tried.push({ label: order[i].label, raw: order[i].raw, reason: opened.unreachable });
  }
  return { unreachable: tried[0]?.reason ?? "—", tried };
}

const openRights = (user: CurrentUser) => ({ canOpen: can(user, "devices.open"), canConnect: can(user, "devices.open") && can(user, "devices.connect") });

export type ProjectDevices = { rows: DeviceRow[]; canOpen: boolean; canConnect: boolean; canEdit: boolean; canCreate: boolean };

export async function projectDevicesAction(projectId: string): Promise<ProjectDevices> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !OID.test(projectId ?? "")) return { rows: [], canOpen: false, canConnect: false, canEdit: false, canCreate: false };
  return { rows: await listDevices(user, { projectId }), ...openRights(user), canEdit: can(user, "devices.edit"), canCreate: can(user, "devices.create") };
}

export type DeviceForm = { users: DeviceUserOpt[]; projects: { id: string; name: string }[]; perms: { secrets: boolean; access: boolean; clients: boolean } };

/** Listele și drepturile formularului „Device nou”, pentru paginile care nu le au deja (ex. proiectul). */
export async function deviceFormAction(): Promise<DeviceForm | null> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !can(user, "devices.create")) return null;
  const [users, projects] = await Promise.all([deviceUserOptions(), deviceProjectOptions()]);
  return { users, projects, perms: { secrets: can(user, "devices.secrets"), access: can(user, "devices.access"), clients: can(user, "clients.view") } };
}

export type DeviceDefaults = { location: string; userId: string; client: { id: string; name: string; phone: string; email: string } | null };

/**
 * Ce se completează singur într-un device nou: din proiect — locația și responsabilul; din client (cel ales sau al proiectului) — numele, telefonul, emailul
 * și, dacă proiectul nu are adresă, adresa de consum. Fiecare parte doar cu dreptul de a o vedea (proiecte / clienți / acces la device-uri).
 */
export async function deviceDefaultsAction(source: { projectId?: string; clientId?: string }): Promise<DeviceDefaults> {
  const user = await requireUser();
  const out: DeviceDefaults = { location: "", userId: "", client: null };
  if (DEMO || !can(user, "devices.view") || !can(user, "devices.create")) return out;
  const projectId = idOrNull(source?.projectId);
  const project = projectId && can(user, "projects.view") ? await prisma.project.findUnique({ where: { id: projectId }, select: { address: true, assigneeId: true, clientId: true } }) : null;
  out.location = project?.address?.trim() ?? "";
  if (project?.assigneeId && can(user, "devices.access")) {
    const assignee = await prisma.user.findFirst({ where: { id: project.assigneeId, isActive: true }, select: { id: true } });
    out.userId = assignee?.id ?? "";
  }
  const clientId = idOrNull(source?.clientId) ?? project?.clientId;
  if (clientId && can(user, "clients.view")) {
    const c = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true, name: true, phone: true, email: true, consumAddress: true } });
    if (c) {
      out.client = { id: c.id, name: c.name, phone: c.phone ?? "", email: c.email ?? "" };
      out.location ||= c.consumAddress?.trim() ?? "";
    }
  }
  return out;
}

export type UserDevices = { rows: DeviceRow[]; canOpen: boolean; canConnect: boolean; canAccess: boolean; targetCanView: boolean };

/** Device-urile legate de un utilizator (din cele pe care le vede cel care întreabă); null = fără dreptul la Device-uri. */
export async function userDevicesAction(userId: string): Promise<UserDevices | null> {
  const user = await requireUser();
  if (!can(user, "devices.view") || DEMO || !OID.test(userId ?? "")) return null;
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, permissions: true } });
  if (!target) return null;
  return {
    rows: await listDevices(user, { OR: [{ userId }, { accessUserIds: { has: userId } }] }),
    ...openRights(user),
    canAccess: can(user, "devices.access"),
    targetCanView: can(target, "devices.view"),
  };
}

export type DeviceChoice = { id: string; label: string; projectId: string | null; projectName: string | null; userId: string | null; userName: string | null; accessUserIds: string[] };

/** Lista scurtă pentru „Leagă device-uri” (din proiect sau din fișa utilizatorului). */
export async function deviceChoicesAction(): Promise<DeviceChoice[]> {
  const user = await requireUser();
  if (!can(user, "devices.view") || !(can(user, "devices.edit") || can(user, "devices.access")) || DEMO) return [];
  const [devices, projects, users] = await Promise.all([
    prisma.device.findMany({ where: deviceScope(user), select: { id: true, seq: true, name: true, ip: true, projectId: true, userId: true, accessUserIds: true }, orderBy: { seq: "asc" }, take: DEVICE_LIST_MAX }),
    prisma.project.findMany({ select: { id: true, name: true } }),
    prisma.user.findMany({ select: { id: true, name: true } }),
  ]);
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const userName = new Map(users.map((u) => [u.id, u.name]));
  return devices.map((d) => ({
    id: d.id,
    label: [d.seq != null ? `#${d.seq}` : "", d.name, d.ip].filter(Boolean).join(" "),
    projectId: d.projectId,
    projectName: (d.projectId && projectName.get(d.projectId)) || null,
    userId: d.userId,
    userName: (d.userId && userName.get(d.userId)) || null,
    accessUserIds: d.accessUserIds,
  }));
}

export async function parseDeviceFileAction(form: FormData): Promise<{ error?: string; result?: MappedDevices }> {
  const user = await requireUser();
  if (!can(user, "devices.create") || !can(user, "devices.import")) return { error: "Fără permisiune de import." };
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Alege un fișier." };
  if (file.size > 5 * 1024 * 1024) return { error: "Fișierul e prea mare (maximum 5 MB)." };
  try {
    const result = parseDeviceFile(await file.arrayBuffer());
    return result.rows.length ? { result } : { error: "Nu am găsit niciun device în fișier." };
  } catch {
    return { error: "Fișier invalid sau corupt." };
  }
}
