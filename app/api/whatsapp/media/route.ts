import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { PLAYABLE_TYPE, serveBytes } from "@/lib/media-serve";

export const dynamic = "force-dynamic";

/** Poza / videoclipul / mesajul vocal dintr-un mesaj WhatsApp, copiat în CRM la sosire (WaMedia). Doar cu permisiunea „Mesaje WhatsApp”. Tipul vine din baza noastră, nu de la expeditor; are suport pentru „Range” (derulare). */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!can(user, "whatsapp.inbox")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[A-Za-z0-9]{6,80}$/.test(id)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const parts = await prisma.waMedia.findMany({ where: { msgId: id }, orderBy: { idx: "asc" } });
  if (parts.length === 0 || !PLAYABLE_TYPE(parts[0].mime)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const bytes = parts.length === 1 ? new Uint8Array(parts[0].data) : Buffer.concat(parts.map((p) => p.data));
  return serveBytes(req, bytes, parts[0].mime);
}
