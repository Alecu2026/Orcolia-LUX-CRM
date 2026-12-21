import Link from "next/link";
import { requirePermission } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { DEFAULT_TZ, formatDate, formatTime } from "@/lib/date";
import { getT } from "@/lib/i18n/server-t";
import { CAMPAIGN_SOURCES, campaignStatus } from "@/lib/wa-campaigns";
import { listWaCampaigns } from "@/lib/services/wa-campaigns";
import { webhookState } from "@/lib/waha";
import { env } from "@/lib/env";
import AutoRefresh from "@/app/components/AutoRefresh";
import WhatsappTabs from "@/app/components/WhatsappTabs";

export const dynamic = "force-dynamic";

const stamp = (iso: string) => `${formatDate(new Date(iso), DEFAULT_TZ)} ${formatTime(new Date(iso), DEFAULT_TZ)}`;

/** Campaniile WhatsApp: pe fiecare, câte mesaje au plecat, au ajuns, au fost citite și au primit răspuns. O campanie = o trimitere din Notificări (plătitori / clienți) sau din pagina WhatsApp. */
export default async function WhatsappCampaignsPage() {
  const user = await requirePermission("whatsapp.view");
  const [t, list, hook] = await Promise.all([getT(), listWaCampaigns(), env.whatsapp.enabled ? webhookState() : Promise.resolve(null)]);
  const active = list.some((c) => c.status === "RUNNING" && c.stats.queued > 0);
  const canSend = can(user, "whatsapp.send");
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <AutoRefresh active={active} />
      <WhatsappTabs user={user} active="campaigns" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">{t("Campanii WhatsApp")}</h1>
          <p className="text-sm text-ink-soft">{t("Pentru fiecare trimitere: câți au primit mesajul, câți l-au citit și câți au răspuns.")}</p>
        </div>
        {canSend && <Link href="/whatsapp/campanii/nou" className="tap inline-flex h-10 items-center rounded-xl bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-strong" data-wa-camp-new>+ {t("Campanie nouă")}</Link>}
      </div>
      {hook && !(hook.messages && hook.acks) && (
        <p className="rounded-xl bg-st-progress/10 px-3 py-2 text-sm text-st-progress" data-wa-hook-warning>
          {t("„Au ajuns”, „Citite” și „Au răspuns” nu se completează până nu activezi primirea mesajelor (butonul din pagina Trimitere, cardul „Primirea mesajelor”).")}
        </p>
      )}
      {list.length === 0 ? (
        <p className="card p-8 text-center text-sm text-ink-soft" data-wa-camp-empty>{t("Nu există nicio campanie încă.")}</p>
      ) : (
        <div className="flex flex-col gap-2" data-wa-camp-list>
          {list.map((c) => {
            const s = c.stats;
            const done = s.sent + s.failed + s.skipped;
            return (
              <Link key={c.id} href={`/whatsapp/campanii/${c.id}`} className="card flex flex-col gap-2 p-3 hover:border-brand" data-wa-camp={c.id}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold">{c.name ?? t(CAMPAIGN_SOURCES[c.source] ?? c.source)}</h2>
                    <p className="truncate text-xs text-ink-soft">{c.name ? `${t(CAMPAIGN_SOURCES[c.source] ?? c.source)} · ` : ""}{stamp(c.createdAt)}{c.userName ? ` · ${c.userName}` : ""}</p>
                  </div>
                  {c.status !== "DONE" && <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${campaignStatus(c.status).tone}`} data-wa-camp-badge={c.status}>{campaignStatus(c.status).emoji} {t(campaignStatus(c.status).label)}</span>}
                </div>
                <p className="line-clamp-2 text-xs text-ink-soft [overflow-wrap:anywhere]">{c.preview}</p>
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--color-surface-2)]" role="progressbar" aria-valuenow={done} aria-valuemax={s.total}>
                  <div className="h-full bg-brand" style={{ width: `${s.total ? Math.round((done / s.total) * 100) : 0}%` }} />
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                  <span>{t("Trimise")}: <b>{s.sent}</b>/{s.total}</span>
                  <span>{t("Au ajuns")}: <b>{s.delivered}</b></span>
                  <span>{t("Citite")}: <b className="text-brand">{s.read}</b></span>
                  <span>{t("Au răspuns")}: <b className="text-st-done">{s.replied}</b></span>
                  <span>{t("Fără răspuns")}: <b>{s.noReply}</b></span>
                  {s.failed > 0 && <span className="text-st-cancelled">{t("Eșuate")}: <b>{s.failed}</b></span>}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
