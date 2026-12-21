"use client";

import { useState, useTransition } from "react";
import { setTaskMuteAction } from "@/app/actions/notify-prefs";
import { useT } from "@/lib/i18n/context";
import { useToast } from "./toast";

/** Butonul din pagina unei sarcini / cereri: oprește sau pornește notificările utilizatorului pentru ea (pe toate canalele). */
export default function TaskMuteButton({ taskId, initialMuted }: { taskId: string; initialMuted: boolean }) {
  const t = useT();
  const toast = useToast();
  const [muted, setMuted] = useState(initialMuted);
  const [busy, start] = useTransition();

  const toggle = () =>
    start(async () => {
      const next = !muted;
      const res = await setTaskMuteAction(taskId, next);
      if (!res.ok) return void toast.error(t(res.error));
      setMuted(next);
      toast.success(next ? t("Nu mai primești notificări pentru această sarcină.") : t("Primești din nou notificări pentru această sarcină."));
    });

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={busy}
      aria-pressed={muted}
      title={muted ? t("Notificările pentru această sarcină sunt oprite. Apasă ca să le pornești.") : t("Oprește notificările pentru această sarcină")}
      className={`tap inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium disabled:opacity-50 ${muted ? "border-st-cancelled/40 bg-st-cancelled/10 text-st-cancelled" : "border-[var(--color-line)] text-ink-soft hover:text-ink"}`}
      data-task-mute={muted ? "on" : "off"}
    >
      <span aria-hidden>{muted ? "🔕" : "🔔"}</span>
      <span>{muted ? t("Notificări oprite") : t("Oprește notificările")}</span>
    </button>
  );
}
