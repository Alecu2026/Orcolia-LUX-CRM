"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { whatsappQueue } from "@/app/actions/whatsapp";
import { useT } from "@/lib/i18n/context";
import { MAX_BODY } from "@/lib/whatsapp-limits";
import { useToast } from "./toast";
import { IconX } from "./icons";

const field = "w-full rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 text-sm outline-none focus:border-brand";
const label = "mb-1 block text-[11px] font-semibold uppercase tracking-wide text-ink-soft";

type Person = { id: string; name: string; phone: string | null; hint: string | null };
type Chosen = { clientId: string; name: string; phone: string };

/** Trimiterea de mesaje utilitare: destinatarii (căutați în CRM sau numere lipite) și textul. Mesajele intră în coadă și pleacă pe rând, cu pauze. */
export default function WhatsappSend({ connected, avgSeconds, limits }: { connected: boolean; avgSeconds: number; limits: { min: number; max: number } }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Person[]>([]);
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [numbers, setNumbers] = useState("");
  const [text, setText] = useState("");
  const [skipped, setSkipped] = useState<{ who: string; reason: string }[]>([]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const id = setTimeout(async () => {
      try {
        const res = await fetch(`/api/clients/search?q=${encodeURIComponent(term)}`);
        if (!res.ok) return;
        const j = (await res.json()) as { items?: { id: string; name: string; phone: string | null; account: string | null }[] };
        setHits((j.items ?? []).map((x) => ({ id: x.id, name: x.name, phone: x.phone, hint: x.account })));
      } catch {
        setHits([]);
      }
    }, 250);
    return () => clearTimeout(id);
  }, [q]);

  const shown = q.trim().length >= 2 ? hits : [];
  const pasted = useMemo(() => numbers.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean), [numbers]);
  // numărătoarea din rezumat: fără texte care nu sunt numere și fără repetări (serverul face aceeași curățenie, la fel de strict)
  const total = useMemo(() => {
    const keys = new Set<string>();
    for (const x of [...chosen.map((c) => c.phone), ...pasted]) {
      const d = x.replace(/\D/g, "");
      if (d.length >= 8 && d.length <= 15) keys.add(d.slice(-8));
    }
    return keys.size;
  }, [chosen, pasted]);
  const minutes = Math.max(1, Math.ceil((total * avgSeconds) / 60));

  function add(p: Person) {
    if (!p.phone) return;
    setChosen((v) => (v.some((x) => x.clientId === p.id) ? v : [...v, { clientId: p.id, name: p.name, phone: p.phone as string }]));
    setQ("");
    setHits([]);
  }

  function send() {
    start(async () => {
      const res = await whatsappQueue({ text, recipients: [...chosen.map((c) => ({ phone: c.phone, name: c.name, clientId: c.clientId })), ...pasted.map((p) => ({ phone: p }))] });
      if (!res.ok) return void toast.error(t(res.error));
      toast.success(t("{n} mesaje au intrat în coadă.", { n: res.queued }));
      setSkipped(res.skipped);
      setChosen([]);
      setNumbers("");
      setText("");
      router.refresh();
    });
  }

  return (
    <div className="card flex flex-col gap-4 p-4" data-wa-send>
      <div>
        <h2 className="text-base font-bold">{t("Trimite mesaje")}</h2>
        <p className="text-sm text-ink-soft">{t("Pentru mesaje la care clientul se așteaptă: facturi, avize, termene, programări. Mesajele pleacă pe rând, cu pauză între ele.")}</p>
      </div>

      <div className="relative">
        <label>
          <span className={label}>{t("Caută un client sau o companie")}</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Nume, telefon sau cont")} className={`${field} h-11`} autoComplete="off" data-wa-search />
        </label>
        {shown.length > 0 && (
          <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] shadow-lg" data-wa-hits>
            {shown.map((h) => (
              <li key={h.id}>
                <button type="button" disabled={!h.phone} onClick={() => add(h)} className="tap flex min-h-11 w-full flex-col items-start px-3 py-2 text-left text-sm hover:bg-[var(--color-surface-2)] disabled:opacity-50" data-wa-hit={h.name}>
                  <span className="font-medium [overflow-wrap:anywhere]">{h.name}</span>
                  <span className="text-xs text-ink-soft">{h.phone ?? t("fără telefon")}{h.hint ? ` · ${h.hint}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {chosen.length > 0 && (
        <ul className="flex flex-wrap gap-2" data-wa-chosen>
          {chosen.map((c) => (
            <li key={c.clientId} className="flex max-w-full items-center gap-1 rounded-full bg-brand-soft py-1 pl-3 pr-1 text-xs font-medium text-brand-strong">
              <span className="min-w-0 truncate">{c.name} · {c.phone}</span>
              <button type="button" onClick={() => setChosen((v) => v.filter((x) => x.clientId !== c.clientId))} className="tap grid size-6 shrink-0 place-items-center rounded-full hover:bg-black/10" aria-label={t("Scoate")}><IconX className="size-3" /></button>
            </li>
          ))}
        </ul>
      )}

      <label>
        <span className={label}>{t("Sau lipește numere (unul pe rând sau separate prin virgulă)")}</span>
        <textarea value={numbers} onChange={(e) => setNumbers(e.target.value)} rows={3} placeholder={"069123456\n+37379123456"} className={`${field} py-2`} data-wa-numbers />
      </label>

      <label>
        <span className={label}>{t("Mesajul")}</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={MAX_BODY} placeholder={t("Bună ziua, {nume}! …")} className={`${field} py-2`} data-wa-text />
        <span className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
          <span>{t("„{nume}” se înlocuiește cu numele clientului.")}</span>
          <span>{text.length}/{MAX_BODY}</span>
        </span>
      </label>

      <div className="rounded-xl border border-st-progress/40 bg-st-progress/10 p-3 text-xs" data-wa-warning>
        {t("Nu trimite reclame sau mesaje la care oamenii nu se așteaptă: dacă mulți te marchează ca spam, WhatsApp blochează numărul. Pauza dintre mesaje e de {min}–{max} secunde.", { min: limits.min, max: limits.max })}
      </div>

      {!connected && <p className="text-sm text-st-progress" data-wa-offline>{t("Contul nu e conectat acum: mesajele rămân în coadă și pleacă după conectare.")}</p>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-soft" data-wa-summary>{total > 0 ? t("{n} destinatari · aproximativ {m} min până pleacă toate", { n: total, m: minutes }) : t("Niciun destinatar ales.")}</p>
        <button type="button" disabled={busy || !total || !text.trim()} onClick={send} className="tap h-11 rounded-xl bg-brand px-5 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-50" data-wa-queue>
          {busy ? t("Se pune în coadă…") : t("Pune în coadă")}
        </button>
      </div>

      {skipped.length > 0 && (
        <div className="rounded-xl border border-[var(--color-line)] p-3 text-sm" data-wa-skipped>
          <p className="font-medium">{t("Sărite ({n}):", { n: skipped.length })}</p>
          <ul className="mt-1 list-disc pl-5 text-xs text-ink-soft">
            {skipped.slice(0, 20).map((s, i) => <li key={i} className="[overflow-wrap:anywhere]">{s.who} — {t(s.reason)}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
