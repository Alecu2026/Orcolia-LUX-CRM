import { actorOf, integrationGuard } from "@/lib/integration-guard";
import { logAudit } from "@/lib/services/audit";
import { reprocessKept } from "@/lib/services/integration";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Reia datele păstrate (integration_raw): ce se poate aplica acum merge în cutia de intrare. Apelat de butonul „Reia acum” din pagina Integrare API. */
export async function POST() {
  const guard = await integrationGuard("edit");
  if ("res" in guard) return guard.res;
  try {
    const r = await reprocessKept();
    await logAudit(actorOf(guard.user), { action: "meter.integration.reprocess", module: "Meters", objectId: "integration", objectName: "Integrare API", details: { extra: [{ label: "Rezultat", value: JSON.stringify(r) }] } }).catch(() => {});
    return Response.json(r, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[integration/reprocess] eșuat:", e);
    return Response.json({ error: "Nu am putut relua datele păstrate." }, { status: 500 });
  }
}
