import { integrationGuard } from "@/lib/integration-guard";
import { parseQuery } from "@/lib/gw-filter";
import { cachedJson } from "@/lib/http-cache";
import { antenneDetail, antenneDevice, antenneMatches, antenneMeters, antenneSummary } from "@/lib/services/antene";

export const dynamic = "force-dynamic";

/**
 * Antenele și contoarele auzite, din datele SCADA (pagina „Antene”, doar super-admin):
 *   GET /api/antene                  → lista antenelor (contoare auzite, semnal, ultima activitate)
 *   GET /api/antene?id=<antenă>      → detalii: liniile spre contoare (cu `lite=1` fără lista completă), cel mai apropiat / îndepărtat, cel mai bun / slab semnal
 *   GET /api/antene?device=<contor>  → { meter, gateways }: antenele care aud contorul (săgețile contor → antene și cardul contorului)
 *   GET /api/antene?points=1         → toate contoarele cu poziție (pentru punctele și grupurile de pe hartă): { gw, la, lo, n, g, rs }
 *   GET /api/antene?match=1&…        → { counts }: câte contoare din filtru (rază în km `kmin` / `kmax`, perioadă în ms `pf` / `pt`) are fiecare antenă
 */
export async function GET(req: Request) {
  const guard = await integrationGuard("view");
  if ("res" in guard) return guard.res;
  const q = new URL(req.url).searchParams;
  const key = `antene|${[...q].filter(([k]) => k !== "_").sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&")}`;
  try {
    const f = parseQuery(q);
    if (q.get("points")) return cachedJson(req, key, { ttlMs: 60_000 }, () => antenneMeters());
    if (q.get("match")) return cachedJson(req, key, { ttlMs: 10_000 }, async () => ({ counts: await antenneMatches(f) }));
    const device = q.get("device");
    if (device) return cachedJson(req, key, { ttlMs: 10_000, missing: "Contorul nu există." }, () => antenneDevice(device.slice(0, 60)));
    const id = q.get("id");
    if (id) return cachedJson(req, key, { ttlMs: 10_000, missing: "Antena nu există." }, () => antenneDetail(id.slice(0, 120), q.get("lite") === "1", f));
    return cachedJson(req, key, { ttlMs: 10_000 }, () => antenneSummary());
  } catch (e) {
    console.error("[antene] eșuat:", e);
    return Response.json({ error: "Nu am putut citi antenele." }, { status: 500 });
  }
}
