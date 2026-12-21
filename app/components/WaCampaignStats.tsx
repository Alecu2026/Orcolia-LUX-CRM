import type { WaCampaignStats } from "@/lib/wa-campaigns";

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "—");

type T = (s: string, v?: Record<string, string | number>) => string;

/** Cifrele unei campanii: câte mesaje, câte au plecat, au ajuns, au fost citite, au primit răspuns și la câte nu s-a răspuns. */
export default function WaStatsGrid({ stats, t, compact = false }: { stats: WaCampaignStats; t: T; compact?: boolean }) {
  const cell = (label: string, value: number, sub: string, key: string, tone = "") => (
    <div className={`card flex flex-col ${compact ? "px-2.5 py-1.5" : "px-3 py-2"}`} data-wa-camp-stat={key}>
      <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{label}</span>
      <span className={`${compact ? "text-lg" : "text-xl"} font-bold ${tone}`}>{value}</span>
      <span className="text-xs text-ink-soft">{sub || "\u00a0"}</span>
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
      {cell(t("Destinatari"), stats.total, "", "total")}
      {cell(t("Trimise"), stats.sent, pct(stats.sent, stats.total), "sent")}
      {cell(t("Au ajuns"), stats.delivered, pct(stats.delivered, stats.sent), "delivered")}
      {cell(t("Citite"), stats.read, pct(stats.read, stats.sent), "read", "text-brand")}
      {cell(t("Au răspuns"), stats.replied, pct(stats.replied, stats.sent), "replied", "text-st-done")}
      {cell(t("Fără răspuns"), stats.noReply, pct(stats.noReply, stats.sent), "noreply")}
      {cell(t("În așteptare"), stats.queued, "", "queued")}
      {cell(t("Eșuate"), stats.failed, stats.skipped ? t("{n} anulate", { n: stats.skipped }) : "", "failed", stats.failed ? "text-st-cancelled" : "")}
    </div>
  );
}
