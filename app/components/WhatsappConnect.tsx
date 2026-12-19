"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { whatsappConnect, whatsappLogout, whatsappPairingCode, whatsappStop } from "@/app/actions/whatsapp";
import { useT } from "@/lib/i18n/context";
import { STATE_LABEL, type WaStatus } from "@/lib/whatsapp-meta";
import { useToast } from "./toast";

const btn = "tap inline-flex h-11 items-center justify-center rounded-xl px-5 text-sm font-semibold disabled:opacity-50";
const input = "h-11 w-full rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 text-sm outline-none focus:border-brand";

/** Conexiunea contului WhatsApp: starea, codul QR de scanat și butoanele de conectare / deconectare. Starea se reîmprospătează singură. */
export default function WhatsappConnect({ initial, canConnect }: { initial: WaStatus; canConnect: boolean }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [busy, start] = useTransition();
  const [tick, setTick] = useState(0);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const last = useRef(initial.state);

  const poll = useCallback(async () => {
    try {
      const res = await fetch("/api/whatsapp/status", { cache: "no-store" });
      if (!res.ok) return;
      const next = (await res.json()) as WaStatus;
      setStatus(next);
      if (next.state !== last.current) {
        last.current = next.state;
        router.refresh();
      }
    } catch {
      // se încearcă din nou la următoarea verificare
    }
  }, [router]);

  const waiting = status.state === "STARTING" || status.state === "SCAN_QR_CODE";
  useEffect(() => {
    const id = setInterval(() => void poll(), waiting ? 2500 : 8000);
    return () => clearInterval(id);
  }, [poll, waiting]);
  // WAHA schimbă codul QR la ~20 s: imaginea se cere din nou la 8 s, ca cel afișat să fie mereu valabil
  useEffect(() => {
    if (status.state !== "SCAN_QR_CODE") return;
    const id = setInterval(() => setTick((n) => n + 1), 8000);
    return () => clearInterval(id);
  }, [status.state]);

  const run = (work: () => Promise<{ ok: boolean; error?: string }>, done?: string) =>
    start(async () => {
      const res = await work();
      if (!res.ok) return void toast.error(t(res.error ?? "Eroare"));
      if (done) toast.success(done);
      setCode(null);
      await poll();
    });

  const { state } = status;
  const dot = state === "WORKING" ? "bg-st-done" : state === "SCAN_QR_CODE" || state === "STARTING" ? "bg-st-progress" : "bg-st-cancelled";

  return (
    <div className="card flex flex-col gap-4 p-4" data-wa-card data-wa-state={state}>
      <div className="flex flex-wrap items-center gap-3">
        <span aria-hidden className={`size-3 rounded-full ${dot}`} />
        <h2 className="text-base font-bold">{t("Cont WhatsApp")}</h2>
        <span className="rounded-full bg-[var(--color-surface-2)] px-2.5 py-0.5 text-xs font-medium" data-wa-label>{status.configured ? t(STATE_LABEL[state]) : t("Neconfigurat")}</span>
      </div>

      {!status.configured && (
        <div className="rounded-xl border border-st-progress/40 bg-st-progress/10 p-3 text-sm" data-wa-unconfigured>
          <p className="font-medium">{t("WAHA nu e instalat pe server.")}</p>
          <p className="mt-1 text-ink-soft">{t("Pe server, în folderul aplicației, rulează o singură dată: bash deploy/waha/install.sh. Apoi reîncarcă pagina.")}</p>
        </div>
      )}

      {status.configured && state === "UNREACHABLE" && (
        <div className="rounded-xl border border-st-cancelled/40 bg-st-cancelled/10 p-3 text-sm" data-wa-unreachable>
          <p className="font-medium">{t(status.error ?? "WAHA nu răspunde.")}</p>
          <p className="mt-1 text-ink-soft">{t("Verifică pe server: docker ps (containerul „waha” trebuie să ruleze) și că WAHA_URL / WAHA_API_KEY din .env sunt cele corecte.")}</p>
        </div>
      )}

      {state === "WORKING" && (
        <div className="flex flex-col gap-1" data-wa-me>
          <p className="text-sm text-ink-soft">{t("Mesajele pleacă de pe numărul:")}</p>
          <p className="text-xl font-bold">{status.me?.phone ?? "—"}</p>
          {status.me?.name && <p className="text-sm text-ink-soft">{status.me.name}</p>}
        </div>
      )}

      {state === "SCAN_QR_CODE" && (
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start" data-wa-qr>
          {/* eslint-disable-next-line @next/next/no-img-element -- imaginea vine dintr-o rută proprie, se schimbă la câteva secunde */}
          <img src={`/api/whatsapp/qr?v=${tick}`} alt={t("Cod QR WhatsApp")} width={256} height={256} className="size-64 shrink-0 rounded-xl border border-[var(--color-line)] bg-white p-2" />
          <div className="flex min-w-0 flex-col gap-3 text-sm">
            <ol className="list-decimal space-y-1 pl-5">
              <li>{t("Pe telefon deschide WhatsApp.")}</li>
              <li>{t("Setări → Dispozitive conectate → Conectează un dispozitiv.")}</li>
              <li>{t("Scanează codul din stânga.")}</li>
            </ol>
            <p className="text-xs text-ink-soft">{t("Codul se schimbă singur la câteva secunde. Folosește un număr dedicat firmei, nu cel personal.")}</p>
            {canConnect && (
              <details className="rounded-xl border border-[var(--color-line)] p-3" data-wa-pairing>
                <summary className="cursor-pointer font-medium">{t("Conectez de pe același telefon (fără scanare)")}</summary>
                <div className="mt-3 flex flex-col gap-2">
                  <p className="text-xs text-ink-soft">{t("Scrie numărul contului WhatsApp, cu prefix (37369123456). Primești un cod; în WhatsApp: Dispozitive conectate → Conectează cu număr de telefon.")}</p>
                  <div className="flex flex-wrap gap-2">
                    <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="37369123456" className={`${input} min-w-0 flex-1`} data-wa-pairing-phone />
                    <button type="button" disabled={busy || !phone.trim()} onClick={() => start(async () => { const r = await whatsappPairingCode(phone); if (r.ok) setCode(r.code); else toast.error(t(r.error)); })} className={`${btn} border border-[var(--color-line)]`} data-wa-pairing-get>{t("Cere cod")}</button>
                  </div>
                  {code && <p className="rounded-xl bg-[var(--color-surface-2)] p-3 text-center text-2xl font-bold tracking-widest" data-wa-pairing-code>{code}</p>}
                </div>
              </details>
            )}
          </div>
        </div>
      )}

      {state === "STARTING" && <p className="text-sm text-ink-soft" data-wa-starting>{t("Se pornește sesiunea… codul QR apare în câteva secunde.")}</p>}
      {state === "FAILED" && <p className="text-sm text-st-cancelled">{t(status.error ?? "Sesiunea WhatsApp a eșuat.")}</p>}

      {canConnect && status.configured && state !== "UNREACHABLE" && (
        <div className="flex flex-wrap gap-2">
          {(state === "NOT_CREATED" || state === "STOPPED" || state === "FAILED") && (
            <button type="button" disabled={busy} onClick={() => run(whatsappConnect)} className={`${btn} bg-brand text-white hover:bg-brand-strong`} data-wa-connect>{t("Conectează WhatsApp")}</button>
          )}
          {(state === "STARTING" || state === "SCAN_QR_CODE" || state === "WORKING") && (
            <button type="button" disabled={busy} onClick={() => run(whatsappStop, t("Sesiunea a fost oprită."))} className={`${btn} border border-[var(--color-line)]`} data-wa-stop>{t("Oprește")}</button>
          )}
          {(state === "WORKING" || state === "FAILED" || state === "STOPPED") && (
            <button type="button" disabled={busy} onClick={() => { if (window.confirm(t("Deconectezi contul WhatsApp? La următoarea conectare vei scana un cod QR nou."))) run(whatsappLogout, t("Contul a fost deconectat.")); }} className={`${btn} text-st-cancelled`} data-wa-logout>{t("Deconectează contul")}</button>
          )}
        </div>
      )}
    </div>
  );
}
