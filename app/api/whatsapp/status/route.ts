import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { whatsappStatus } from "@/lib/services/whatsapp-status";

export const dynamic = "force-dynamic";

/** Starea WhatsApp pentru pagina „WhatsApp” (verificată din browser la câteva secunde). */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!can(user, "whatsapp.view")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json(await whatsappStatus(), { headers: { "Cache-Control": "no-store" } });
}
