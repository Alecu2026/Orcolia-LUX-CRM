import Link from "next/link";
import { requirePermission } from "@/lib/dal";
import { getT } from "@/lib/i18n/server-t";
import { env } from "@/lib/env";
import { getSession } from "@/lib/waha";
import { campaignAudience } from "@/lib/services/wa-campaigns";
import WaCampaignForm from "@/app/components/WaCampaignForm";
import WhatsappTabs from "@/app/components/WhatsappTabs";

export const dynamic = "force-dynamic";

/** Campanie nouă: un mesaj către conversațiile alese, personalizat și trimis încet, în ritmul și în orele alese. */
export default async function NewWaCampaignPage() {
  const user = await requirePermission("whatsapp.send");
  const [t, audience, session] = await Promise.all([getT(), campaignAudience(), env.whatsapp.enabled ? getSession() : Promise.resolve(null)]);
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      <WhatsappTabs user={user} active="campaigns" />
      <div>
        <Link href="/whatsapp/campanii" className="text-sm text-brand">← {t("Campanii")}</Link>
        <h1 className="text-xl font-bold">{t("Campanie nouă")}</h1>
        <p className="text-sm text-ink-soft">{t("Un mesaj către conversațiile alese. Pleacă încet, unul câte unul, ca numărul să nu fie blocat.")}</p>
      </div>
      <WaCampaignForm audience={audience} connected={session?.state === "WORKING"} />
    </div>
  );
}
