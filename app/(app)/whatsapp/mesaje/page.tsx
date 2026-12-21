import { requirePermission } from "@/lib/dal";
import { getT } from "@/lib/i18n/server-t";
import { env } from "@/lib/env";
import { getSession } from "@/lib/waha";
import { waChats } from "@/lib/services/wa-chat";
import WhatsappInbox from "@/app/components/WhatsappInbox";
import WhatsappTabs from "@/app/components/WhatsappTabs";

export const dynamic = "force-dynamic";

const CHAT_ID = /^\d{6,20}@(c\.us|lid|s\.whatsapp\.net)$/;

/** Mesaje: conversațiile WhatsApp cu clienții (răspunsurile la campanii și orice mesaj primit), cu răspuns direct din CRM. */
export default async function WhatsappInboxPage({ searchParams }: { searchParams: Promise<{ chat?: string }> }) {
  const user = await requirePermission("whatsapp.inbox");
  const raw = (await searchParams).chat ?? "";
  const [t, chats, session] = await Promise.all([getT(), waChats(), env.whatsapp.enabled ? getSession() : Promise.resolve(null)]);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      <WhatsappTabs user={user} active="inbox" />
      <div>
        <h1 className="text-xl font-bold">{t("Mesaje WhatsApp")}</h1>
        <p className="text-sm text-ink-soft">{t("Conversațiile cu clienții: răspunsurile la campanii și orice mesaj primit pe numărul conectat.")}</p>
      </div>
      <WhatsappInbox initialChats={chats} initialChat={CHAT_ID.test(raw) ? raw : null} canReply connected={session?.state === "WORKING"} />
    </div>
  );
}
