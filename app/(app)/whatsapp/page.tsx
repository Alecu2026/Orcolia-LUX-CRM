import { requirePermission } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { DEFAULT_TZ, formatDate, formatTime } from "@/lib/date";
import { getT } from "@/lib/i18n/server-t";
import { whatsappStatus } from "@/lib/services/whatsapp-status";
import WhatsappIcon from "@/app/components/WhatsappIcon";
import WhatsappConnect from "@/app/components/WhatsappConnect";
import WhatsappSend from "@/app/components/WhatsappSend";
import WhatsappMessages, { type WaMessageRow } from "@/app/components/WhatsappMessages";
import WhatsappTabs from "@/app/components/WhatsappTabs";
import WhatsappHookCard from "@/app/components/WhatsappHookCard";
import { webhookState } from "@/lib/waha";

export const dynamic = "force-dynamic";

const HISTORY = 100;

/** WhatsApp: conectarea contului (cod QR), trimiterea de mesaje utilitare către companii și clienți, coada și istoricul. Cu piesa „WhatsApp” oprită, permisiunea e refuzată și pagina nu se deschide. */
export default async function WhatsappPage() {
  const user = await requirePermission("whatsapp.view");
  const canConnect = can(user, "whatsapp.connect");
  const canSend = can(user, "whatsapp.send");
  const [t, status, list] = await Promise.all([
    getT(),
    whatsappStatus(),
    prisma.whatsappMessage.findMany({ orderBy: { createdAt: "desc" }, take: HISTORY }),
  ]);
  // „Primirea mesajelor” (webhook): se verifică doar cu contul conectat
  const hook = status.configured && status.state === "WORKING" ? await webhookState() : null;
  const rows: WaMessageRow[] = list.map((m) => {
    const at = m.sentAt ?? m.createdAt;
    return { id: m.id, status: m.status, to: m.to, toName: m.toName, body: m.body, error: m.error, when: `${formatDate(at, DEFAULT_TZ)} ${formatTime(at, DEFAULT_TZ)}`, userName: m.userName };
  });
  const { stats } = status;
  const card = (id: string, name: string, value: string, hint?: string) => (
    <div className="card flex min-w-0 flex-col gap-1 p-3" data-wa-stat={id}>
      <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{name}</span>
      <span className="text-lg font-bold">{value}</span>
      {hint && <span className="text-xs text-ink-soft">{hint}</span>}
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      <WhatsappTabs user={user} active="send" />
      <div className="flex items-center gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#25D366] text-white" aria-hidden="true"><WhatsappIcon size={26} /></span>
        <div className="min-w-0">
          <h1 className="text-xl font-bold">WhatsApp</h1>
          <p className="text-sm text-ink-soft">{t("Conectezi un cont WhatsApp și trimiți mesaje utilitare companiilor și clienților, direct din CRM.")}</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {card("queued", t("În coadă"), String(stats.queued), stats.queued ? t("~{m} min până pleacă", { m: stats.minutesLeft }) : undefined)}
        {card("sent", t("Trimise azi"), String(stats.sentToday), t("din maxim {n} pe zi", { n: stats.dailyLimit }))}
        {card("failed", t("Eșuate azi"), String(stats.failedToday))}
        {card("delay", t("Pauză între mesaje"), `${env.whatsapp.minDelay}–${Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)} s`)}
      </div>

      <WhatsappConnect initial={status} canConnect={canConnect} />
      {hook && <WhatsappHookCard messages={hook.messages} acks={hook.acks} url={hook.url} canConnect={canConnect} />}
      {canSend && <WhatsappSend connected={status.state === "WORKING"} avgSeconds={(env.whatsapp.minDelay + Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) / 2 + 3} limits={{ min: env.whatsapp.minDelay, max: Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay) }} />}
      <WhatsappMessages rows={rows} queued={stats.queued} canSend={canSend} />
      {list.length === HISTORY && <p className="px-1 text-xs text-ink-soft">{t("Se arată ultimele {n} mesaje. Jurnalul complet: Jurnal notificări.", { n: HISTORY })}</p>}
    </div>
  );
}
