import { actorOf, integrationGuard } from "@/lib/integration-guard";
import { logAudit } from "@/lib/services/audit";
import { channelReport, resetChannelReport } from "@/lib/services/uplinks";

export const dynamic = "force-dynamic";

/** Comparația canalelor MQTT / HTTP (câte uplink-uri au venit pe ambele, doar pe MQTT, doar pe HTTP), pe ultimele `?hours=` ore (1, 6, 24 sau 168), de la ultima resetare. Doar super-admin. */
export async function GET(req: Request) {
  const guard = await integrationGuard("view");
  if ("res" in guard) return guard.res;
  try {
    return Response.json(await channelReport(Number(new URL(req.url).searchParams.get("hours"))), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[integration/channels] eșuat:", e);
    return Response.json({ error: "Nu am putut calcula comparația canalelor." }, { status: 500 });
  }
}

/** Resetează comparația: se numără doar uplink-urile primite de acum încolo (nu șterge nimic). Doar super-admin. */
export async function POST() {
  const guard = await integrationGuard("edit");
  if ("res" in guard) return guard.res;
  try {
    const at = await resetChannelReport();
    await logAudit(actorOf(guard.user), { action: "meter.integration.channels_reset", module: "Meters", objectId: "integration", objectName: "Integrare API" });
    return Response.json({ ok: true, resetAt: at }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[integration/channels] resetare eșuată:", e);
    return Response.json({ error: "Nu am putut reseta comparația canalelor." }, { status: 500 });
  }
}
