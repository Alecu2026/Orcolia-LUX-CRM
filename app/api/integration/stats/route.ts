import { integrationGuard } from "@/lib/integration-guard";
import { integrationStats } from "@/lib/services/integration";

export const dynamic = "force-dynamic";

/** Starea integrării pentru pagina Integrare API: ritm, cutia de intrare, ultimele mesaje. Fără token și fără conținutul mesajelor. */
export async function GET() {
  const guard = await integrationGuard("view");
  if ("res" in guard) return guard.res;
  try {
    return Response.json(await integrationStats(), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[integration/stats] eșuat:", e);
    return Response.json({ error: "Nu am putut citi starea." }, { status: 500 });
  }
}
