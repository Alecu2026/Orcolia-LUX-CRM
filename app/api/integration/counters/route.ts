import { actorOf, integrationGuard } from "@/lib/integration-guard";
import { logAudit } from "@/lib/services/audit";
import { counterReport, resetCounters } from "@/lib/services/counters";

export const dynamic = "force-dynamic";

/** Verificarea continuității: ce numere (counter) au venit și ce lipsește, pe flux. Doar utilizatori cu acces la Integrare. */
export async function GET() {
  const guard = await integrationGuard("view");
  if ("res" in guard) return guard.res;
  try {
    return Response.json(await counterReport(), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[integration/counters] eșuat:", e);
    return Response.json({ error: "Nu am putut citi numerele." }, { status: 500 });
  }
}

/** „Test nou”: { "reset": "<flux>" | "all" } șterge contoarele urmărite (doar administratorii). */
export async function POST(req: Request) {
  const guard = await integrationGuard("delete");
  if ("res" in guard) return guard.res;
  try {
    const b = (await req.json().catch(() => null)) as { reset?: unknown } | null;
    if (typeof b?.reset !== "string" || !b.reset) return Response.json({ error: "Trimite { \"reset\": \"all\" } sau numele fluxului." }, { status: 400 });
    await resetCounters(b.reset.slice(0, 80));
    await logAudit(actorOf(guard.user), { action: "meter.integration.counters_reset", module: "Meters", objectId: "integration", objectName: b.reset.slice(0, 80) }).catch(() => {});
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[integration/counters] resetare eșuată:", e);
    return Response.json({ error: "Nu am putut șterge." }, { status: 500 });
  }
}
