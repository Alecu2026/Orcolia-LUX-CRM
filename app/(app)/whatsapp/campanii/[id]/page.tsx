import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { DEFAULT_TZ, formatDate, formatTime } from "@/lib/date";
import { getT } from "@/lib/i18n/server-t";
import { CAMPAIGN_FILTERS, CAMPAIGN_SOURCES, WA_PACES, campaignStatus, isCampaignFilter, limitsAt, matchesFilter, sourceKey, type CampaignFilter } from "@/lib/wa-campaigns";
import { getWaCampaign } from "@/lib/services/wa-campaigns";
import AutoRefresh from "@/app/components/AutoRefresh";
import WaStatsGrid from "@/app/components/WaCampaignStats";
import WaCampaignActions from "@/app/components/WaCampaignActions";
import WhatsappTabs from "@/app/components/WhatsappTabs";

export const dynamic = "force-dynamic";

const stamp = (iso: string) => `${formatDate(new Date(iso), DEFAULT_TZ)} ${formatTime(new Date(iso), DEFAULT_TZ)}`;
const STATUS: Record<string, string> = { QUEUED: "În coadă", SENDING: "Se trimite", SENT: "Trimis", FAILED: "Eșuat", CANCELLED: "Anulat" };

/** Statistica unei campanii: cifre și lista destinatarilor, cu ce s-a întâmplat cu fiecare (trimis, citit, răspuns). */
export default async function WhatsappCampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ f?: string }> }) {
  const user = await requirePermission("whatsapp.view");
  const { id } = await params;
  const raw = (await searchParams).f ?? "";
  const f: CampaignFilter = isCampaignFilter(raw) ? raw : "";
  const canInbox = can(user, "whatsapp.inbox");
  const [t, c] = await Promise.all([getT(), getWaCampaign(id, { replies: canInbox })]);
  if (!c) notFound();
  const items = c.items.filter((i) => matchesFilter({ ...i, deliveredAt: i.deliveredAt, readAt: i.readAt, repliedAt: i.repliedAt }, f));
  const canSend = can(user, "whatsapp.send");
  const s = c.summary.stats;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      <AutoRefresh active={s.queued > 0} />
      <WhatsappTabs user={user} active="campaigns" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href="/whatsapp/campanii" className="text-sm text-brand">← {t("Campanii")}</Link>
          <h1 className="break-words text-xl font-bold [overflow-wrap:anywhere]" data-wa-camp-title>{c.summary.name ?? t(CAMPAIGN_SOURCES[sourceKey(c.source)])}</h1>
          <p className="text-xs text-ink-soft">
            {c.summary.name ? `${t(CAMPAIGN_SOURCES[sourceKey(c.source)])} · ` : ""}{stamp(c.summary.createdAt)}{c.summary.userName ? ` · ${c.summary.userName}` : ""}
            {c.summary.pace && c.summary.windowStart != null ? ` · ${t("trimitere între orele {a}–{b}", { a: c.summary.windowStart, b: c.summary.windowEnd ?? 0 })} · ${t("Ritmul")}: ${t(WA_PACES.find((p) => p.value === c.summary.pace)?.label ?? "Prudent")}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${campaignStatus(c.summary.status).tone}`} data-wa-camp-status={c.summary.status}>{campaignStatus(c.summary.status).emoji} {t(campaignStatus(c.summary.status).label)}</span>
          {canSend && <WaCampaignActions id={id} status={c.summary.status} queued={s.queued} />}
        </div>
      </div>
      {c.summary.status === "PAUSED" && s.queued > 0 && <p className="rounded-xl bg-yellow-100 px-3 py-2 text-sm text-yellow-800" data-wa-camp-paused>{t("Campania e oprită temporar: {n} mesaje așteaptă în coadă și nu pleacă până o reiei.", { n: s.queued })}</p>}
      {c.summary.status === "RUNNING" && s.queued > 0 && c.summary.pace && (() => { const l = limitsAt(c.summary.pace); return <p className="text-sm text-ink-soft" data-wa-camp-pace>{t("{n} în coadă · câte un mesaj la {a}–{b} secunde, cel mult {d} pe zi", { n: s.queued, a: l.min, b: l.max, d: l.daily })}</p>; })()}
      <div className="card whitespace-pre-wrap break-words p-3 text-sm [overflow-wrap:anywhere]" data-wa-camp-text>{c.body}</div>
      <WaStatsGrid stats={s} t={t} />
      {s.optOut > 0 && <p className="rounded-xl bg-st-cancelled/10 px-3 py-2 text-sm text-st-cancelled" data-wa-optout>{t("{n} persoane au cerut să nu li se mai scrie. Verifică răspunsurile lor mai jos.", { n: s.optOut })}</p>}

      <div className="flex flex-wrap gap-1.5" data-wa-camp-filters>
        {CAMPAIGN_FILTERS.map((x) => (
          <Link key={x.value || "all"} href={x.value ? `/whatsapp/campanii/${id}?f=${x.value}` : `/whatsapp/campanii/${id}`} data-wa-filter={x.value || "all"} className={`tap inline-flex h-9 items-center rounded-full px-3 text-xs font-semibold ${f === x.value ? "bg-brand text-white" : "border border-[var(--color-line)] hover:bg-[var(--color-surface-2)]"}`}>
            {t(x.label)}
          </Link>
        ))}
      </div>
      <div className="card overflow-x-auto" data-wa-camp-items>
        <table className="w-full min-w-[760px] border-collapse">
          <thead>
            <tr className="border-b border-[var(--color-line)] text-left text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
              <th className="px-3 py-2">{t("Persoana")}</th>
              <th className="px-3 py-2">{t("Stare")}</th>
              <th className="px-3 py-2">{t("Trimis")}</th>
              <th className="px-3 py-2">{t("Citit")}</th>
              <th className="px-3 py-2">{t("Răspuns")}</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-sm text-ink-soft">{t("Nimeni în această listă.")}</td></tr>}
            {items.map((i) => (
              <tr key={i.id} className="border-b border-[var(--color-line)] align-top text-sm last:border-0" data-wa-camp-item={i.name} data-wa-item-status={i.status}>
                <td className="px-3 py-2">
                  <span className="font-medium">{i.name}</span>
                  <span className="block text-xs text-ink-soft">{i.to}</span>
                </td>
                <td className="px-3 py-2">{t(STATUS[i.status] ?? i.status)}{i.error && i.status !== "SENT" ? <span className="block text-xs text-st-cancelled">{i.error}</span> : null}</td>
                <td className="px-3 py-2">{i.sentAt ? stamp(i.sentAt) : "—"}</td>
                <td className="px-3 py-2" data-wa-read>{i.readAt ? <span className="text-brand">✓✓ {stamp(i.readAt)}</span> : i.deliveredAt ? <span className="text-ink-soft">✓✓ {t("ajuns")}</span> : "—"}</td>
                <td className="px-3 py-2" data-wa-reply>
                  {i.repliedAt ? (
                    <span className={i.optOut ? "text-st-cancelled" : "text-st-done"}>
                      💬 {stamp(i.repliedAt)}{i.optOut ? ` · ${t("a cerut stop")}` : ""}
                      {i.replyBody && <span className="block max-w-xs break-words text-xs text-ink-soft [overflow-wrap:anywhere]">{i.replyBody}</span>}
                      {canInbox && <Link href={`/whatsapp/mesaje?chat=${encodeURIComponent(i.chatId)}`} className="text-xs text-brand hover:underline">{t("Deschide conversația")}</Link>}
                    </span>
                  ) : i.status === "SENT" ? <span className="text-ink-soft">{t("fără răspuns")}</span> : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
