"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { whatsappCancel, whatsappRetry } from "@/app/actions/whatsapp";
import { useT } from "@/lib/i18n/context";
import { MESSAGE_LABEL, MESSAGE_TONE } from "@/lib/whatsapp-meta";
import { useToast } from "./toast";

export type WaMessageRow = { id: string; status: string; to: string; toName: string | null; body: string; error: string | null; when: string; userName: string | null };

/** Coada și istoricul mesajelor: se pot anula cele în așteptare și retrimite cele eșuate. */
export default function WhatsappMessages({ rows, queued, canSend }: { rows: WaMessageRow[]; queued: number; canSend: boolean }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();

  const run = (work: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const res = await work();
      if (!res.ok) toast.error(t(res.error ?? "Eroare"));
      router.refresh();
    });

  return (
    <div className="card flex flex-col" data-wa-messages>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] p-4">
        <h2 className="text-base font-bold">{t("Coada și istoricul")}</h2>
        {canSend && queued > 0 && (
          <button type="button" disabled={busy} onClick={() => { if (window.confirm(t("Anulezi toate cele {n} mesaje din coadă?", { n: queued }))) run(() => whatsappCancel()); }} className="tap h-9 rounded-lg border border-[var(--color-line)] px-3 text-xs font-medium text-st-cancelled hover:bg-[var(--color-surface-2)]" data-wa-cancel-all>
            {t("Anulează toată coada")}
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="p-6 text-center text-sm text-ink-soft" data-wa-empty>{t("Niciun mesaj încă.")}</p>
      ) : (
        <ul className="divide-y divide-[var(--color-line)]">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start gap-3 p-3" data-wa-row={r.status} data-wa-to={r.to}>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold [overflow-wrap:anywhere]">{r.toName ?? r.to}</span>
                  {r.toName && <span className="text-xs text-ink-soft">{r.to}</span>}
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${MESSAGE_TONE[r.status] ?? ""}`}>{t(MESSAGE_LABEL[r.status] ?? r.status)}</span>
                </p>
                <p className="line-clamp-2 whitespace-pre-wrap text-sm text-ink-soft [overflow-wrap:anywhere]">{r.body}</p>
                {r.error && <p className="text-xs text-st-cancelled [overflow-wrap:anywhere]">{t(r.error)}</p>}
                <p className="text-xs text-ink-soft">{r.when}{r.userName ? ` · ${r.userName}` : ""}</p>
              </div>
              {canSend && r.status === "QUEUED" && <button type="button" disabled={busy} onClick={() => run(() => whatsappCancel(r.id))} className="tap h-9 rounded-lg border border-[var(--color-line)] px-3 text-xs font-medium hover:bg-[var(--color-surface-2)]" data-wa-cancel>{t("Anulează")}</button>}
              {canSend && r.status === "FAILED" && <button type="button" disabled={busy} onClick={() => run(() => whatsappRetry(r.id))} className="tap h-9 rounded-lg border border-[var(--color-line)] px-3 text-xs font-medium hover:bg-[var(--color-surface-2)]" data-wa-retry>{t("Retrimite")}</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
