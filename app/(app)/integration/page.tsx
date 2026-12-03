import Link from "next/link";
import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/dal";
import { getT } from "@/lib/i18n/server-t";
import { integrationCan } from "@/lib/integration-guard";
import IntegrationPanel from "@/app/components/integration/IntegrationPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Integrare API" };

/**
 * Integrare API: mesajele primite direct de la rețeaua LoRaWAN / antene pe `POST /api/integration` (stare pe secundă, cutia de intrare, mesaje păstrate, verificare),
 * același modul ca în moldovagaz. Acces: DOAR super-administratorul (pagina, rutele API, curățarea și resetarea).
 */
export default async function IntegrationPage() {
  const t = await getT();
  const user = await requireSuperAdmin();
  return (
    <div className="mx-auto w-full max-w-[1600px]">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">{t("Integrare API")}</h1>
          <p className="mt-0.5 text-sm text-ink-soft">{t("Mesajele primite direct de la LoRaWAN / antene: stare pe secundă, mesaje păstrate, verificare. Citirile cu volum se salvează pe loc; extragerea zilnică de la 23:30 rămâne ca rezervă.")}</p>
        </div>
        <Link href="/contoare/lorawan" className="tap inline-flex h-9 items-center rounded-xl border border-[var(--color-line)] px-3 text-sm font-medium text-ink-soft hover:bg-[var(--color-surface-2)]">
          {t("LoRaWAN")}
        </Link>
      </div>
      <IntegrationPanel can={integrationCan(user)} />
    </div>
  );
}
