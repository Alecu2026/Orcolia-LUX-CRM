"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { runScadaAction, scadaStatusAction } from "@/app/actions/scada";
import type { ScadaStatus } from "@/lib/services/scada-meters";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateTag } from "@/lib/i18n/t";

/**
 * Datele din SCADA (ThingsBoard) pentru toate contoarele LoRaWAN: locație, adresă, antenă, poză. Arată câte contoare au fiecare dată și pornește (în fundal) sincronizarea datelor sau aducerea pozelor.
 * Cât rulează ceva, starea se reîmprospătează la câteva secunde.
 */
export default function ScadaSyncCard({ initial }: { initial: ScadaStatus }) {
  const t = useT();
  const tag = dateTag(useLocale());
  const [st, setSt] = useState(initial);
  const [busy, setBusy] = useState<"data" | "photos" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const startedAt = useRef(0);

  const refresh = useCallback(async () => {
    const s = await scadaStatusAction().catch(() => null);
    if (s) {
      setSt(s);
      if (!s.running && !s.photoRunning && Date.now() - startedAt.current > 8000) setWatching(false);
    }
  }, []);

  useEffect(() => {
    if (!st.running && !st.photoRunning && !watching) return;
    const id = setInterval(() => void refresh(), 3000);
    return () => clearInterval(id);
  }, [st.running, st.photoRunning, watching, refresh]);

  const run = async (kind: "data" | "photos") => {
    setBusy(kind);
    setErr(null);
    const r = await runScadaAction(kind).catch(() => ({ ok: false, error: "Nu am putut porni." }));
    if (!r.ok) setErr(t(r.error ?? "Nu am putut porni."));
    else {
      startedAt.current = Date.now();
      setWatching(true);
      setSt((s) => (kind === "data" ? { ...s, running: true } : { ...s, photoRunning: true }));
    }
    setBusy(null);
  };

  const nf = (n: number) => n.toLocaleString(tag);
  const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString(tag, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
  const cell = (label: string, value: number) => (
    <div className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-3">
      <p className="text-[11px] text-ink-soft">{label}</p>
      <p className="text-lg font-bold tabular-nums">{nf(value)}</p>
    </div>
  );
  const btn = "tap h-10 rounded-xl border border-[var(--color-line)] px-4 text-sm font-semibold hover:bg-[var(--color-surface-2)] disabled:opacity-50";

  return (
    <section className="mt-6 rounded-2xl border border-[var(--color-line)] p-4" data-scada-card="">
      <h2 className="text-base font-bold">{t("Locații, antene și poze (SCADA)")}</h2>
      <p className="mt-0.5 text-sm text-ink-soft">{t("Din ThingsBoard (doar citire), pentru toate contoarele: poziția, adresa de montare, antena care le aude și poza. Apar în fișa fiecărui contor și pe hartă. Datele se aduc o singură dată; „Sincronizează acum” le aduce din nou, dacă e nevoie.")}</p>
      {!st.configured && <p className="mt-3 rounded-xl bg-st-progress/10 p-3 text-sm font-medium text-st-progress">{t("Nu e configurat: lipsesc SCADA_URL / SCADA_USER / SCADA_PASS în configurația serverului.")}</p>}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {cell(t("Contoare în SCADA"), st.total)}
        {cell(t("Cu poziție"), st.withPos)}
        {cell(t("Cu adresă"), st.withAddr)}
        {cell(t("Cu antenă"), st.withGw)}
        {cell(t("Cu poză"), st.withPhoto)}
      </div>
      <p className="mt-3 text-xs text-ink-soft">
        {t("Ultima sincronizare")}: {when(st.lastRunAt)}
        {st.lastRunAt ? ` · ${st.lastOk ? t("reușită") : t("eșuată")}` : ""}
      </p>
      {st.message && <p className={`mt-1 text-xs ${st.lastOk ? "text-ink-soft" : "text-st-cancelled"}`}>{st.message}</p>}
      <p className="mt-2 text-xs text-ink-soft">
        {t("Poze")}: {st.photoPull ? t("se aduc singure noaptea (22:00–06:00)") : t("aducerea automată e oprită (SCADA_PHOTO_PULL)")} · {t("de adus: {n}", { n: nf(st.withoutPhoto) })}
        {st.lastPhotoAt ? ` · ${when(st.lastPhotoAt)}` : ""}
      </p>
      {st.lastPhotoMessage && <p className="mt-1 text-xs text-ink-soft">{st.lastPhotoMessage}</p>}
      {(st.galleryMeters > 0 || st.galleryLeft > 0 || st.lastGalleryMessage) && (
        <p className="mt-1 text-xs text-ink-soft">
          {t("Galerie (toate pozele din istoric)")}: {t("{n} contoare cu galerie, {p} poze", { n: nf(st.galleryMeters), p: nf(st.galleryPhotos) })} · {t("de adus: {n}", { n: nf(st.galleryLeft) })}{st.galleryRunning ? ` · ${t("se aduc acum")}` : ""}
          {st.lastGalleryMessage ? ` — ${st.lastGalleryMessage}` : ""}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => void run("data")} disabled={!!busy || st.running || !st.configured}>
          {st.running ? t("Se sincronizează…") : t("Sincronizează acum")}
        </button>
      </div>
      {err && <p className="mt-2 text-sm font-medium text-st-cancelled">{err}</p>}
    </section>
  );
}
