import * as XLSX from "xlsx";
import { getCurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { DEMO } from "@/lib/demo";
import { decryptSecret } from "@/lib/secret-box";
import { logAudit } from "@/lib/services/audit";
import { DEVICE_FIELDS, unpackExtra } from "@/lib/devices";
import { deviceScope } from "@/lib/services/devices";

export const dynamic = "force-dynamic";

/** Export Excel cu antetele fișierului de stații (se poate reimporta). Body: { ids?: string[] } = doar rândurile filtrate. Parolele apar doar cu „Parole și date VPN”. */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Autentificare necesară.", { status: 401 });
  if (!can(user, "devices.view") || !can(user, "devices.export")) return new Response("Fără permisiune de export.", { status: 403 });
  if (DEMO) return new Response("Mod demo.", { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string" && /^[0-9a-f]{24}$/i.test(x)) : null;

  const [devices, users, projects] = await Promise.all([
    prisma.device.findMany({ where: { AND: [deviceScope(user), ids ? { id: { in: ids } } : {}] }, orderBy: { seq: "asc" } }),
    prisma.user.findMany({ select: { id: true, name: true } }),
    prisma.project.findMany({ select: { id: true, name: true } }),
  ]);
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const secrets = can(user, "devices.secrets");
  const extraOf = (d: (typeof devices)[number]) => unpackExtra(d.extra);
  const extraKeys = [...new Set(devices.flatMap((d) => Object.keys(extraOf(d))))];

  const header = ["ID", ...DEVICE_FIELDS.map((f) => f.header), ...(secrets ? ["Web User", "Web Password", "VPN User", "VPN Password", "PasswordEmail"] : []), "emailCreat", "Proiect", "Utilizator", ...extraKeys];
  const rows = devices.map((d) => [
    d.seq ?? "",
    ...DEVICE_FIELDS.map((f) => d[f.key] ?? ""),
    ...(secrets ? [decryptSecret(d.webUser) ?? "", decryptSecret(d.webPassword) ?? "", decryptSecret(d.vpnUser) ?? "", decryptSecret(d.vpnPassword) ?? "", decryptSecret(d.tradeEmailPassword) ?? ""] : []),
    d.emailCreated ? "da" : "",
    (d.projectId && projectName.get(d.projectId)) || "",
    (d.userId && userName.get(d.userId)) || "",
    ...extraKeys.map((k) => extraOf(d)[k] ?? ""),
  ]);
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  ws["!cols"] = header.map((h) => ({ wch: Math.max(10, Math.min(32, h.length + 4)) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Device-uri");
  const out = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  await logAudit({ id: user.id, name: user.name, role: user.role, isSuperAdmin: user.isSuperAdmin }, { action: "device.export", module: "Devices", objectName: `${devices.length} device-uri${secrets ? " (cu parole)" : ""}` });
  return new Response(new Uint8Array(out), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="device-uri-${new Date().toISOString().slice(0, 10)}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
