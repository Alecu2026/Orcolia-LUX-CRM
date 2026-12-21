"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { cancelWaCampaignAction } from "@/app/actions/wa-inbox";
import { useT } from "@/lib/i18n/context";
import { useToast } from "./toast";

/** Anulează ce n-a plecat încă dintr-o campanie (ce a plecat rămâne în statistică). */
export default function WaCampaignActions({ id, queued }: { id: string; queued: number }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();
  if (queued <= 0) return null;
  return (
    <button
      type="button"
      disabled={busy}
      data-wa-camp-cancel
      onClick={() => {
        if (!window.confirm(t("Anulezi mesajele din coadă ale campaniei? Ce a plecat deja rămâne în statistică."))) return;
        start(async () => {
          const r = await cancelWaCampaignAction(id);
          if (!r.ok) return void toast.error(t(r.error));
          toast.success(t("{n} mesaje anulate.", { n: r.count }));
          router.refresh();
        });
      }}
      className="tap inline-flex h-10 items-center rounded-xl border border-[var(--color-line)] px-4 text-sm font-semibold text-st-cancelled hover:bg-[var(--color-surface-2)] disabled:opacity-50"
    >
      🛑 {t("Anulează coada")} ({queued})
    </button>
  );
}
