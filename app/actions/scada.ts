"use server";

import { after } from "next/server";
import { requireUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { getScadaStatus, pullScadaPhotos, syncScadaData, type ScadaStatus } from "@/lib/services/scada-meters";
import { scadaConfigured } from "@/lib/scada-tb";
import { logAudit } from "@/lib/services/audit";

/** Starea datelor din SCADA (locații, antene, poze), pentru pagina „LoRaWAN”. */
export async function scadaStatusAction(): Promise<ScadaStatus | null> {
  const user = await requireUser();
  if (!can(user, "meters.manage")) return null;
  return getScadaStatus();
}

/**
 * Pornește în fundal: `data` = sincronizarea locațiilor / adreselor / antenelor (≈10 secunde); `photos` = aducerea pozelor (3 minute pe rând; continuă și noaptea dacă SCADA_PHOTO_PULL=1).
 * Doar citire din SCADA.
 */
export async function runScadaAction(kind: "data" | "photos"): Promise<{ ok: boolean; error?: string }> {
  const user = await requireUser();
  if (!can(user, "meters.manage")) return { ok: false, error: "Fără permisiune." };
  if (!scadaConfigured()) return { ok: false, error: "Lipsesc SCADA_URL / SCADA_USER / SCADA_PASS în configurația serverului." };
  const st = await getScadaStatus();
  if (kind === "data" ? st.running : st.photoRunning || st.running) return { ok: false, error: kind === "data" ? "O sincronizare rulează deja." : "Se aduc deja pozele." };
  await logAudit(user, { action: "meter.scada.run", module: "Meters", objectId: "scada", objectName: "SCADA", details: { extra: [{ label: kind === "data" ? "Sincronizare locații / antene" : "Aducere poze", value: user.name }] } }).catch(() => {});
  after(async () => {
    if (kind === "data") await syncScadaData("manual");
    else await pullScadaPhotos({ budgetMs: 4 * 60_000 });
  });
  return { ok: true };
}
