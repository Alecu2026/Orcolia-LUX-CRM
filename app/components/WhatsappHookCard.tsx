"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { enableWhatsappWebhookAction } from "@/app/actions/wa-inbox";
import { useT } from "@/lib/i18n/context";
import { useToast } from "./toast";

/**
 * „Primirea mesajelor”: WAHA trimite CRM-ului răspunsurile și confirmările de citire (webhook). Fără ele, campaniile arată doar „trimis”: nu se știe cine a citit și cine a răspuns,
 * iar pagina „Mesaje” rămâne goală. Activarea repornește sesiunea la WAHA (contul rămâne conectat, fără cod QR nou).
 */
export default function WhatsappHookCard({ messages, acks, url, canConnect }: { messages: boolean; acks: boolean; url: string; canConnect: boolean }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();
  const ok = messages && acks;
  const row = (on: boolean, label: string) => (
    <li className="flex items-center gap-2" data-wa-hook-item>
      <span aria-hidden>{on ? "✅" : "⚪"}</span>
      <span>{label}</span>
    </li>
  );
  return (
    <div className="card flex flex-col gap-3 p-4" data-wa-hook data-wa-hook-state={ok ? "on" : "off"}>
      <div>
        <h2 className="text-base font-bold">{t("Primirea mesajelor")}</h2>
        <p className="text-sm text-ink-soft">{t("Ca să vezi cine a citit mesajul și cine a răspuns, CRM-ul trebuie să primească evenimentele de la WhatsApp.")}</p>
      </div>
      <ul className="flex flex-col gap-1 text-sm">
        {row(messages, t("Răspunsurile și mesajele primite"))}
        {row(acks, t("Confirmările „ajuns” și „citit”"))}
      </ul>
      {!ok && canConnect && (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            disabled={busy}
            data-wa-hook-enable
            onClick={() => start(async () => {
              const r = await enableWhatsappWebhookAction();
              if (!r.ok) return void toast.error(t(r.error));
              toast.success(t("Primirea mesajelor a fost activată. Sesiunea repornește câteva secunde."));
              router.refresh();
            })}
            className="tap h-10 self-start rounded-xl bg-brand px-5 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-50"
          >
            {busy ? t("Se activează…") : t("Activează primirea mesajelor")}
          </button>
          <p className="break-all text-xs text-ink-soft">{t("Adresa la care CRM-ul primește evenimentele:")} {url}</p>
        </div>
      )}
      {!ok && !canConnect && <p className="text-xs text-ink-soft">{t("Cere unui administrator să o activeze.")}</p>}
    </div>
  );
}
