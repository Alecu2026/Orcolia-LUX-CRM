"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createWaCampaignAction } from "@/app/actions/wa-inbox";
import { CAMPAIGN_MAX_TEXT, DEFAULT_WINDOW, WA_PACES, estimateCampaign, limitsAt, personalizeFor, type WaPace } from "@/lib/wa-campaigns";
import type { AudienceRow } from "@/lib/services/wa-campaigns";
import { useT } from "@/lib/i18n/context";
import { useToast } from "./toast";

const input = "h-10 w-full rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 text-sm outline-none focus:border-brand";
const hours = Array.from({ length: 25 }, (_, i) => i);

/** Campanie nouă: nume, mesaj (cu {nume} și variante {Salut|Bună}), ritm, orele de trimitere și destinatarii alești din conversații. Arată cât durează și cum va arăta mesajul. */
export default function WaCampaignForm({ audience, connected }: { audience: AudienceRow[]; connected: boolean }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [pace, setPace] = useState<WaPace>("prudent");
  const [ws, setWs] = useState(DEFAULT_WINDOW.start);
  const [we, setWe] = useState(DEFAULT_WINDOW.end);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "warm" | "cold">("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return audience.filter((a) => (kind === "all" || (kind === "warm" ? a.warm : !a.warm)) && (!s || a.name.toLowerCase().includes(s) || (a.phone ?? "").includes(s)));
  }, [audience, q, kind]);
  const selectable = visible.filter((a) => !a.optOut);
  const chosen = audience.filter((a) => picked.has(a.chatId) && !a.optOut);
  const first = chosen[0];
  const est = estimateCampaign(chosen.length, { start: ws, end: we }, pace, chosen.filter((a) => a.warm).length);
  const l = limitsAt(pace);
  const valid = ws < we;

  const toggle = (id: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; });
  const submit = () => {
    setError(null);
    if (!name.trim()) return setError(t("Dă un nume campaniei."));
    if (!text.trim()) return setError(t("Scrie mesajul."));
    if (!chosen.length) return setError(t("Alege cel puțin un destinatar."));
    if (!valid) return setError(t("Orele de trimitere nu sunt valide (începutul trebuie să fie înaintea sfârșitului)."));
    if (!window.confirm(t("Pornești campania pentru {n} destinatari? Mesajele pleacă încet, în {d} zile, în orele alese.", { n: chosen.length, d: est.days }))) return;
    start(async () => {
      const r = await createWaCampaignAction({ name, text, chatIds: chosen.map((a) => a.chatId), pace, windowStart: ws, windowEnd: we });
      if (!r.ok) return setError(t(r.error));
      toast.success(t("Campania a pornit: {n} mesaje în coadă.", { n: r.queued }) + (r.skipped.length ? ` ${t("{n} sărite.", { n: r.skipped.length })}` : ""));
      router.push(`/whatsapp/campanii/${r.id}`);
    });
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex flex-col gap-4" data-wa-camp-form>
      {!connected && <p className="rounded-xl bg-st-progress/10 px-3 py-2 text-sm text-st-progress">{t("Contul WhatsApp nu e conectat: mesajele rămân în coadă și pleacă după conectare.")}</p>}

      <div className="card flex flex-col gap-3 p-4">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-ink-soft">{t("Numele campaniei")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={input} data-wa-camp-name />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-ink-soft">{t("Mesajul")}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={CAMPAIGN_MAX_TEXT} rows={5} className="resize-y rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 py-2 text-sm outline-none focus:border-brand" data-wa-camp-text-input />
          <span className="text-xs text-ink-soft">{t("{nume} se înlocuiește cu prenumele. {Salut|Bună|Hei} alege una dintre variante, diferit pentru fiecare: același text la zeci de oameni e cel mai clar semnal de spam.")} · {text.length}/{CAMPAIGN_MAX_TEXT}</span>
        </label>
        {text.trim() && (
          <div className="rounded-xl bg-[var(--color-surface-2)] p-3 text-sm" data-wa-camp-preview>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{t("Așa arată pentru {nume}", { nume: first?.name ?? t("un destinatar") })}</p>
            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{personalizeFor(text, first?.name ?? "Ion Popescu")}</p>
          </div>
        )}
      </div>

      <div className="card flex flex-col gap-3 p-4">
        <h2 className="text-sm font-bold">{t("Ritm și ore de trimitere")}</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          {WA_PACES.map((p) => (
            <label key={p.value} className={`flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3 py-2 text-sm ${pace === p.value ? "border-brand bg-brand/5" : "border-[var(--color-line)]"}`} data-wa-pace={p.value}>
              <span className="flex items-center gap-2 font-semibold"><input type="radio" name="pace" checked={pace === p.value} onChange={() => setPace(p.value)} className="size-4 accent-[var(--color-brand)]" />{t(p.label)}</span>
              <span className="text-xs text-ink-soft">{t(p.hint)}</span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t("Trimitere între orele")}</span>
          <select value={ws} onChange={(e) => setWs(Number(e.target.value))} className="h-10 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2" data-wa-window-start>{hours.slice(0, 24).map((h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select>
          <span>–</span>
          <select value={we} onChange={(e) => setWe(Number(e.target.value))} className="h-10 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2" data-wa-window-end>{hours.slice(1).map((h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select>
        </div>
        {!valid && <p className="text-xs text-st-cancelled">{t("Orele de trimitere nu sunt valide (începutul trebuie să fie înaintea sfârșitului).")}</p>}
        <p className="text-xs text-ink-soft" data-wa-camp-limits>{t("Câte un mesaj la {a}–{b} secunde, cel mult {d} pe zi (de {w} ori mai multe către cei cu care ai mai vorbit).", { a: l.min, b: l.max, d: l.daily, w: 3 })}</p>
      </div>

      <div className="card flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold">{t("Destinatari")} <span className="font-normal text-ink-soft" data-wa-picked-count>({chosen.length} / {audience.length})</span></h2>
          <div className="flex flex-wrap gap-1.5">
            {([["all", "Toți"], ["warm", "Cunoscuți"], ["cold", "Noi"]] as const).map(([v, label]) => (
              <button key={v} type="button" onClick={() => setKind(v)} data-wa-kind={v} className={`tap h-8 rounded-full px-3 text-xs font-semibold ${kind === v ? "bg-brand text-white" : "border border-[var(--color-line)]"}`}>{t(label)}</button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Caută după nume sau telefon")} className={`${input} min-w-0 flex-1`} data-wa-audience-search />
          <button type="button" className="tap h-10 rounded-xl border border-[var(--color-line)] px-3 text-sm font-medium" onClick={() => setPicked((p) => new Set([...p, ...selectable.map((a) => a.chatId)]))} data-wa-select-all>{t("Alege toți din listă")}</button>
          <button type="button" className="tap h-10 rounded-xl border border-[var(--color-line)] px-3 text-sm font-medium" onClick={() => setPicked(new Set())}>{t("Șterge alegerea")}</button>
        </div>
        {audience.length === 0 ? (
          <p className="p-4 text-center text-sm text-ink-soft" data-wa-audience-empty>{t("Nu există încă nicio conversație. Apar când cineva scrie sau când trimiți un mesaj.")}</p>
        ) : (
          <ul className="grid max-h-80 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2" data-wa-audience>
            {visible.map((a) => (
              <li key={a.chatId}>
                <label className={`flex items-center gap-2 rounded-lg border border-[var(--color-line)] px-2.5 py-1.5 text-sm ${a.optOut ? "opacity-50" : "cursor-pointer"}`} data-wa-audience-item={a.chatId}>
                  <input type="checkbox" disabled={a.optOut} checked={picked.has(a.chatId) && !a.optOut} onChange={(e) => toggle(a.chatId, e.target.checked)} className="size-4 shrink-0 accent-[var(--color-brand)]" />
                  <span className="min-w-0 flex-1 truncate">{a.name}<span className="block truncate text-xs text-ink-soft">{a.phone}</span></span>
                  <span className={`shrink-0 text-[10px] font-semibold ${a.optOut ? "text-st-cancelled" : a.warm ? "text-st-done" : "text-ink-soft"}`}>{a.optOut ? t("a cerut stop") : a.warm ? t("cunoscut") : t("nou")}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>

      {chosen.length > 0 && valid && (
        <p className="rounded-xl bg-[var(--color-surface-2)] px-3 py-2 text-sm" data-wa-camp-estimate>
          {t("{n} destinatari: durează aproximativ {d} zile (cel mult {p} mesaje pe zi, în orele alese).", { n: chosen.length, d: est.days, p: est.perDay })}
        </p>
      )}
      {error && <p className="rounded-xl bg-st-cancelled/10 px-3 py-2 text-sm text-st-cancelled" data-wa-camp-error>{error}</p>}
      <button type="submit" disabled={busy} className="tap h-11 self-start rounded-xl bg-brand px-6 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-50" data-wa-camp-submit>
        {busy ? t("Se pornește…") : t("Pornește campania")}
      </button>
    </form>
  );
}
