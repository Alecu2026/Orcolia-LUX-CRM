import { getCurrentUser } from "@/lib/dal";
import { cachedJson } from "@/lib/http-cache";
import { can } from "@/lib/permissions";
import { getMeterActivity } from "@/lib/services/meter-activity";

export const dynamic = "force-dynamic";

/** Activitatea contoarelor LoRaWAN pentru lista de contoare: `{ at, m: { <numărul contorului>: ultima activitate în ms } }`. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Autentificare necesară." }, { status: 401 });
  if (!can(user, "payers.view")) return Response.json({ error: "Fără permisiune." }, { status: 403 });
  try {
    return await cachedJson(req, "contoare-activitate", { ttlMs: 30_000 }, () => getMeterActivity());
  } catch (e) {
    console.error("[activitate] răspuns eșuat:", e);
    return Response.json({ error: "Nu am putut citi activitatea contoarelor." }, { status: 500 });
  }
}
