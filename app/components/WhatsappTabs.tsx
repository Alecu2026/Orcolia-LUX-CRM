import Link from "next/link";
import { can } from "@/lib/permissions";
import { getT } from "@/lib/i18n/server-t";
import { waUnreadTotal } from "@/lib/services/wa-chat";
import type { CurrentUser } from "@/lib/dal";

export type WaTab = "send" | "campaigns" | "inbox";

/** Filele paginii WhatsApp: trimiterea (coada, istoricul), campaniile cu statistici și conversațiile. „Mesaje” apare doar cu permisiunea lui și arată câte mesaje primite sunt necitite. */
export default async function WhatsappTabs({ user, active }: { user: CurrentUser; active: WaTab }) {
  const t = await getT();
  const inbox = can(user, "whatsapp.inbox");
  const unread = inbox ? await waUnreadTotal().catch(() => 0) : 0;
  const tabs: { key: WaTab; href: string; label: string }[] = [
    { key: "send", href: "/whatsapp", label: t("Trimitere") },
    { key: "campaigns", href: "/whatsapp/campanii", label: t("Campanii") },
    ...(inbox ? [{ key: "inbox" as const, href: "/whatsapp/mesaje", label: t("Mesaje") }] : []),
  ];
  return (
    <nav role="tablist" aria-label="WhatsApp" className="flex gap-1 overflow-x-auto rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-1 text-sm" data-wa-tabs>
      {tabs.map((x) => (
        <Link key={x.key} href={x.href} role="tab" aria-selected={active === x.key} data-wa-tab={x.key} className={`tap inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${active === x.key ? "bg-brand text-white" : "text-ink-soft hover:bg-[var(--color-surface-2)]"}`}>
          {x.label}
          {x.key === "inbox" && unread > 0 && <span className="rounded-full bg-st-cancelled px-1.5 text-[10px] font-bold leading-4 text-white" data-wa-unread>{unread > 99 ? "99+" : unread}</span>}
        </Link>
      ))}
    </nav>
  );
}
