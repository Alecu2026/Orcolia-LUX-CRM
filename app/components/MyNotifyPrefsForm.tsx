"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveMyNotifyPrefsAction, sendMyTestNotificationAction } from "@/app/actions/notify-prefs";
import { NOTIFY_CHANNELS, type MyNotifyPrefs, type NotifyChannel, type NotifyScope, type TestChannelResult } from "@/lib/notify-prefs";
import { NOTIFY_EVENTS } from "@/lib/notify-meta";
import { useT } from "@/lib/i18n/context";
import { useToast } from "./toast";
import { IconX } from "./icons";

const input = "h-10 w-full rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 text-sm outline-none focus:border-brand";
const row = "flex items-start gap-3 rounded-xl border border-[var(--color-line)] px-3 py-2.5 text-sm";
const chip = "tap rounded-lg border border-[var(--color-line)] px-2 py-1 text-xs font-medium hover:bg-[var(--color-surface-2)]";
const ALL_EVENT_KEYS = NOTIFY_EVENTS.map((e) => e.key) as string[];

type Opt = { id: string; name: string };

/**
 * „Notificările mele” (doar cu permisiunea „notify.self”): fiecare utilizator își alege singur notificările interne — canalele, dacă primește doar sarcinile lui,
 * sursa și tipurile de evenimente, persoanele și sarcinile oprite — și își trimite o notificare de test. Alegerile lui au prioritate față de ce a setat administratorul.
 */
export default function MyNotifyPrefsForm({
  initial,
  people,
  teams,
  telegramLinked,
  emailEnabled,
}: {
  initial: MyNotifyPrefs;
  /** Ceilalți utilizatori activi (fără el). */
  people: Opt[];
  teams: Opt[];
  telegramLinked: boolean;
  emailEnabled: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [testing, startTest] = useTransition();
  const admin = initial.adminRole;

  const [off, setOff] = useState<Set<NotifyChannel>>(() => new Set(initial.offChannels));
  const [mineOnly, setMineOnly] = useState(initial.mineOnly);
  const [muted, setMuted] = useState<string[]>(initial.mutedUserIds);
  const [tasks, setTasks] = useState(initial.mutedTasks);
  // „Toate tipurile”: la administrator = listă goală (și tipurile viitoare); la angajat = toate bifate
  const [allEvents, setAllEvents] = useState(() => (admin ? initial.events.length === 0 : initial.events.length >= ALL_EVENT_KEYS.length));
  const [events, setEvents] = useState<Set<string>>(() => new Set(initial.events));
  const [scope, setScope] = useState<NotifyScope>(initial.scope);
  const [scopeTeams, setScopeTeams] = useState<Set<string>>(() => new Set(initial.scopeTeamIds));
  const [scopeMembers, setScopeMembers] = useState<Set<string>>(() => new Set(initial.scopeMemberIds));
  const [results, setResults] = useState<TestChannelResult[] | null>(null);

  const nameOf = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  const mutedPeople = muted.filter((id) => nameOf.has(id));
  const addable = people.filter((p) => !muted.includes(p.id));
  const allOff = NOTIFY_CHANNELS.every((c) => off.has(c.key));

  const state = JSON.stringify([
    [...off].sort(), mineOnly, [...mutedPeople].sort(), tasks.map((x) => x.id).sort(),
    allEvents ? "ALL" : [...events].sort(), admin ? scope : "", admin && scope === "TEAMS" ? [...scopeTeams].sort() : [], admin && scope === "MEMBERS" ? [...scopeMembers].sort() : [],
  ]);
  const [saved, setSaved] = useState(state);
  const dirty = state !== saved;

  const hint: Partial<Record<NotifyChannel, string>> = {
    push: t("Pe dispozitivul curent le pornești din cardul „Notificări push” de mai sus."),
    telegram: telegramLinked ? "" : t("Telegram nu e legat de contul tău încă."),
    email: emailEnabled ? t("Pe email vin reamintirile sarcinilor.") : t("Trimiterea de emailuri nu e configurată pe server."),
  };
  const toggleIn = <T,>(set: (f: (p: Set<T>) => Set<T>) => void, v: T, on: boolean) =>
    set((prev) => {
      const n = new Set(prev);
      if (on) n.add(v);
      else n.delete(v);
      return n;
    });

  const save = () =>
    start(async () => {
      const res = await saveMyNotifyPrefsAction({
        offChannels: [...off],
        mineOnly,
        mutedUserIds: mutedPeople,
        keepMutedTaskIds: tasks.map((x) => x.id),
        events: allEvents ? "ALL" : [...events],
        scope,
        scopeTeamIds: [...scopeTeams],
        scopeMemberIds: [...scopeMembers],
      });
      if (!res.ok) return void toast.error(t(res.error));
      setSaved(state);
      toast.success(t("Preferințele de notificare au fost salvate."));
      router.refresh();
    });

  const test = () =>
    startTest(async () => {
      const res = await sendMyTestNotificationAction();
      if (!res.ok) return void toast.error(t(res.error));
      setResults(res.results);
      router.refresh();
    });

  const label = (k: NotifyChannel) => t(NOTIFY_CHANNELS.find((c) => c.key === k)?.label ?? k);

  return (
    <div className="card flex flex-col gap-5 p-5" data-notify-prefs>
      <div>
        <h2 className="text-base font-bold">{t("Notificările mele")}</h2>
        <p className="text-sm text-ink-soft">{t("Alegi tu ce notificări primești și pe unde. Alegerile tale au prioritate față de ce a setat administratorul.")}</p>
      </div>

      {/* Canalele */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("Pe ce canale primesc notificări")}</h3>
        {NOTIFY_CHANNELS.map((c) => (
          <label key={c.key} className={row} data-notify-channel={c.key}>
            <input type="checkbox" checked={!off.has(c.key)} onChange={(e) => toggleIn(setOff, c.key, !e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]" />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{t(c.label)}</span>
              {hint[c.key] && <span className="text-xs text-ink-soft">{hint[c.key]}</span>}
            </span>
          </label>
        ))}
        {allOff && <p className="rounded-xl bg-st-cancelled/10 px-3 py-2 text-sm text-st-cancelled" data-notify-all-off>{t("Toate canalele sunt oprite: nu vei primi nicio notificare.")}</p>}
      </section>

      {/* Ce primesc */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("Ce notificări primesc")}</h3>
        {([
          [false, admin ? "Sarcinile mele, plus ce urmăresc ca administrator" : "Sarcinile mele, plus notificările în plus alese mai jos", admin ? "Sarcinile mele, plus ce se întâmplă în firmă, filtrat după sursa și tipurile alese mai jos." : "Sarcinile mele, plus ce bifez mai jos despre lucrurile altora."],
          [true, "Doar sarcinile mele", "Doar sarcinile și cererile create de mine, asignate mie sau echipei mele. Fără notificările despre sarcinile altora."],
        ] as const).map(([v, l, desc]) => (
          <label key={String(v)} className={row} data-notify-mode={v ? "mine" : "admin"}>
            <input type="radio" name="notifyMode" checked={mineOnly === v} onChange={() => setMineOnly(v)} className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]" />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{t(l)}</span>
              <span className="text-xs text-ink-soft">{t(desc)}</span>
            </span>
          </label>
        ))}
      </section>

      {/* Sursa și tipurile de evenimente (nu contează la „doar sarcinile mele”) */}
      {!mineOnly && (
        <section className="flex flex-col gap-3" data-notify-events>
          {admin && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{t("Despre cine primesc notificări")}</h3>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {([["ALL", "Toate echipele și persoanele"], ["TEAMS", "Doar anumite echipe"], ["MEMBERS", "Doar anumite persoane"]] as const).map(([v, l]) => (
                  <label key={v} className="flex cursor-pointer items-center gap-1.5 text-sm" data-notify-scope={v}>
                    <input type="radio" name="notifyScope" checked={scope === v} onChange={() => setScope(v)} className="size-4 accent-[var(--color-brand)]" />
                    {t(l)}
                  </label>
                ))}
              </div>
              {scope !== "ALL" && (
                <div className="grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2" data-notify-scope-list>
                  {(scope === "TEAMS" ? teams : people).map((o) => {
                    const sel = scope === "TEAMS" ? scopeTeams : scopeMembers;
                    return (
                      <label key={o.id} className="flex items-center gap-2 rounded-lg border border-[var(--color-line)] px-2.5 py-1.5 text-sm">
                        <input type="checkbox" checked={sel.has(o.id)} onChange={(e) => toggleIn(scope === "TEAMS" ? setScopeTeams : setScopeMembers, o.id, e.target.checked)} className="size-4 accent-[var(--color-brand)]" />
                        <span className="truncate">{o.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              {((scope === "TEAMS" && scopeTeams.size === 0) || (scope === "MEMBERS" && scopeMembers.size === 0)) && (
                <p className="text-xs text-st-progress">{t("Nimic ales: nu vei primi notificări de administrator. Alege măcar o echipă / persoană sau revino la „Toate”.")}</p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">{admin ? t("Tipuri de evenimente") : t("Notificări în plus, despre lucruri în care nu sunt implicat")}</h3>
            {!admin && <p className="text-xs text-ink-soft">{t("Fiecare bifă înseamnă: la ORICE sarcină, factură sau proiect din firmă, nu doar la ale tale. Fără nicio bifă primești doar notificările despre sarcinile tale.")}</p>}
            <label className={row} data-notify-all-events>
              <input type="checkbox" checked={allEvents} onChange={(e) => setAllEvents(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]" />
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{admin ? t("Toate tipurile de evenimente") : t("Toate evenimentele")}</span>
                {admin && <span className="text-xs text-ink-soft">{t("Include și evenimentele care vor fi adăugate în viitor.")}</span>}
              </span>
            </label>
            {!allEvents && (
              <>
                <div className="flex items-center gap-1.5">
                  <button type="button" className={chip} onClick={() => setEvents(new Set(ALL_EVENT_KEYS))}>{t("Bifează toate")}</button>
                  <button type="button" className={chip} onClick={() => setEvents(new Set())}>{t("Debifează toate")}</button>
                  <span className="ml-auto text-xs text-ink-soft">{events.size} / {ALL_EVENT_KEYS.length}</span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" data-notify-event-list>
                  {NOTIFY_EVENTS.map((e) => (
                    <label key={e.key} className="flex items-center gap-2 rounded-lg border border-[var(--color-line)] px-2.5 py-1.5 text-sm" data-notify-event={e.key}>
                      <input type="checkbox" checked={events.has(e.key)} onChange={(ev) => toggleIn(setEvents, e.key as string, ev.target.checked)} className="size-4 shrink-0 accent-[var(--color-brand)]" />
                      <span>{t(e.label)}</span>
                    </label>
                  ))}
                </div>
                {admin && events.size === 0 && <p className="text-xs text-st-progress">{t("Niciun tip bifat: vei primi TOATE tipurile (listă goală = toate).")}</p>}
              </>
            )}
          </div>
        </section>
      )}

      {/* Persoanele oprite */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("Persoane fără notificări")}</h3>
        <p className="text-xs text-ink-soft">{t("Nu primești notificări despre ce fac aceste persoane și despre sarcinile asignate lor. Sarcinile asignate și ție vin în continuare.")}</p>
        {mutedPeople.length > 0 && (
          <div className="flex flex-wrap gap-2" data-notify-muted-people>
            {mutedPeople.map((id) => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-[var(--color-surface-2)] py-1 pl-3 pr-1 text-sm">
                {nameOf.get(id)}
                <button type="button" onClick={() => setMuted((m) => m.filter((x) => x !== id))} aria-label={t("Scoate {name}", { name: nameOf.get(id) ?? "" })} className="tap grid size-6 place-items-center rounded-full hover:bg-[var(--color-line)]">
                  <IconX className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}
        {addable.length > 0 && (
          <select value="" onChange={(e) => { const id = e.target.value; if (id) setMuted((m) => [...m, id]); }} className={input} data-notify-add-person>
            <option value="">{t("+ Adaugă o persoană…")}</option>
            {addable.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </section>

      {/* Sarcinile oprite */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("Sarcini și cereri fără notificări")}</h3>
        {tasks.length === 0 ? (
          <p className="text-xs text-ink-soft">{t("Nicio sarcină oprită. O sarcină se oprește din pagina ei, cu butonul „Oprește notificările”.")}</p>
        ) : (
          <ul className="flex flex-col gap-1.5" data-notify-muted-tasks>
            {tasks.map((x) => (
              <li key={x.id} className="flex items-center gap-2 rounded-xl border border-[var(--color-line)] px-3 py-2 text-sm">
                <Link href={`/${x.type === "TICKET" ? "tickets" : "tasks"}/${x.id}`} className="min-w-0 flex-1 truncate hover:text-brand">
                  {x.no && <span className="mr-1.5 font-mono text-xs font-bold text-brand">{x.no}</span>}
                  {x.title}
                </Link>
                <button type="button" onClick={() => setTasks((l) => l.filter((y) => y.id !== x.id))} className="tap shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-brand hover:bg-brand/10">
                  {t("Pornește din nou")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || !dirty} onClick={save} className="tap h-10 rounded-xl bg-brand px-5 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-50" data-notify-save>
          {busy ? t("Se salvează…") : t("Salvează")}
        </button>
        <button type="button" disabled={testing || busy} onClick={test} className="tap h-10 rounded-xl border border-[var(--color-line)] px-4 text-sm font-semibold hover:bg-[var(--color-surface-2)] disabled:opacity-50" data-notify-test>
          {testing ? t("Se trimite…") : t("🔔 Trimite-mi o notificare de test")}
        </button>
      </div>
      {dirty && <p className="-mt-3 text-xs text-ink-soft">{t("Notificarea de test folosește setările salvate: salvează întâi modificările.")}</p>}

      {results && (
        <ul className="flex flex-col gap-1.5 rounded-xl bg-[var(--color-surface-2)] p-3 text-sm" data-notify-test-results>
          {results.map((r) => (
            <li key={r.channel} className="flex items-start gap-2" data-notify-test-result={r.channel} data-status={r.status}>
              <span aria-hidden>{r.status === "sent" ? "✅" : r.status === "off" ? "🔕" : r.status === "unavailable" ? "⚪" : "❌"}</span>
              <span className="min-w-0">
                <span className="font-medium">{label(r.channel)}:</span> <span className="text-ink-soft">{t(r.detail)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
