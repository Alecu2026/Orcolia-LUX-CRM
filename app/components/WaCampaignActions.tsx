"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setWaCampaignStatusAction } from "@/app/actions/wa-inbox";
import { useT } from "@/lib/i18n/context";
import { useToast } from "./toast";

const btn = "tap inline-flex h-10 items-center rounded-xl border border-[var(--color-line)] px-4 text-sm font-semibold hover:bg-[var(--color-surface-2)] disabled:opacity-50";

/** Pauză / reluare / anulare pentru o campanie. Anularea scoate din coadă tot ce n-a plecat (ce a plecat rămâne în statistică). */
export default function WaCampaignActions({ id, status, queued }: { id: string; status: string; queued: number }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();
  if ((status !== "RUNNING" && status !== "PAUSED") || queued <= 0) return null;
  const run = (action: "pause" | "resume" | "cancel", done: string) =>
    start(async () => {
      const r = await setWaCampaignStatusAction(id, action);
      if (!r.ok) return void toast.error(t(r.error));
      toast.success(t(done, { n: r.count ?? 0 }));
      router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2" data-wa-camp-actions>
      {status === "RUNNING" ? (
        <button type="button" disabled={busy} className={btn} data-wa-camp-pause onClick={() => run("pause", "Campania a fost oprită temporar.")}>⏸ {t("Oprește temporar")}</button>
      ) : (
        <button type="button" disabled={busy} className={btn} data-wa-camp-resume onClick={() => run("resume", "Campania a fost reluată.")}>▶ {t("Reia")}</button>
      )}
      <button
        type="button"
        disabled={busy}
        className={`${btn} text-st-cancelled`}
        data-wa-camp-cancel
        onClick={() => { if (window.confirm(t("Anulezi mesajele din coadă ale campaniei? Ce a plecat deja rămâne în statistică."))) run("cancel", "{n} mesaje anulate."); }}
      >
        🛑 {t("Anulează coada")} ({queued})
      </button>
    </div>
  );
}
