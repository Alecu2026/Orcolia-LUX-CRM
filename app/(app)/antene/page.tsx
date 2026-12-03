import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/dal";
import { getT } from "@/lib/i18n/server-t";
import { getScadaStatus } from "@/lib/services/scada-meters";
import AntenneMapLazy from "@/app/components/antene/AntenneMapLazy";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Antene" };

/**
 * Antene (pagină de TEST, doar super-administrator): harta antenelor LoRaWAN cu linii spre contoarele auzite, ca în moldovagaz. Nu e legată de harta principală.
 */
export default async function AntenePage() {
  const t = await getT();
  await requireSuperAdmin();
  const scada = await getScadaStatus().catch(() => null);
  const noPos = !scada || scada.withPos === 0;
  return (
    <div className="mx-auto w-full max-w-[1600px]">
      <div className="mb-3">
        <h1 className="hidden text-xl font-bold sm:block">{t("Antene")}</h1>
        <p className="mt-0.5 hidden text-sm text-ink-soft sm:block">{t("Pagină de test: antenele LoRaWAN pe hartă și în listă. Apasă pe o antenă ca să vezi liniile spre contoarele pe care le aude (verde = semnal bun, galben = mediu, roșu = slab).")}</p>
        {noPos && (
          <p className="mb-2 mt-2 rounded-xl bg-st-progress/10 p-2.5 text-xs font-medium text-st-progress sm:p-3 sm:text-sm">
            {t("Datele antenelor vin din SCADA (ThingsBoard) și n-au fost aduse încă: harta și lista rămân goale până pornește sincronizarea SCADA (pagina LoRaWAN → „Sincronizează acum”, sau automat după configurare).")}
          </p>
        )}
      </div>
      <AntenneMapLazy />
    </div>
  );
}
