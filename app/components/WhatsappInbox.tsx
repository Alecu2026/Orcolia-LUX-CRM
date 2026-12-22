"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { waDeleteAction, waEditAction, waReplyAction } from "@/app/actions/wa-inbox";
import { DEFAULT_TZ } from "@/lib/date";
import { useT } from "@/lib/i18n/context";
import type { ChatMessage, ChatRow, Receipt } from "@/lib/wa-campaigns";
import { useToast } from "./toast";

const POLL_MS = 6000;
const GROUP_MS = 5 * 60_000;
const time = (ms: number) => new Date(ms).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit", timeZone: DEFAULT_TZ });
const dayKey = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: DEFAULT_TZ });

/** Ziua unui mesaj, pentru separatorul din conversație. */
const dayLabel = (ms: number, t: (s: string) => string) => {
  const k = dayKey(ms);
  if (k === dayKey(Date.now())) return t("Astăzi");
  if (k === dayKey(Date.now() - 86_400_000)) return t("Ieri");
  return new Date(ms).toLocaleDateString("ro-RO", { day: "numeric", month: "long", year: "numeric", timeZone: DEFAULT_TZ });
};

/** Data din lista de conversații: ora, dacă e de azi; „Ieri”; altfel ziua și luna. */
const when = (ms: number, t: (s: string) => string) => {
  const k = dayKey(ms);
  if (k === dayKey(Date.now())) return time(ms);
  if (k === dayKey(Date.now() - 86_400_000)) return t("Ieri");
  return new Date(ms).toLocaleDateString("ro-RO", { day: "2-digit", month: "2-digit", timeZone: DEFAULT_TZ });
};

/** Avatarul: inițialele numelui, pe o culoare care rămâne aceeași pentru aceeași conversație. */
const AVATAR = ["bg-emerald-600", "bg-sky-600", "bg-violet-600", "bg-amber-600", "bg-rose-600", "bg-teal-600", "bg-indigo-600", "bg-fuchsia-600"];
const initials = (name: string) => {
  const w = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? (w[0][0] ?? "") + (w[1][0] ?? "") : (w[0] ?? "").slice(0, 2)).toUpperCase() || "#";
};
function Avatar({ id, name, size = 44 }: { id: string; name: string; size?: number }) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${AVATAR[h % AVATAR.length]}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }} aria-hidden>
      {initials(name)}
    </span>
  );
}

/** Bifele ca în WhatsApp: ✓ plecat, ✓✓ ajuns, ✓✓ albastru citit. */
function Ticks({ receipt, label }: { receipt: Receipt; label: string }) {
  const color = receipt === "read" ? "text-[#53bdeb]" : "text-slate-400 dark:text-slate-300";
  return (
    <svg viewBox="0 0 18 12" width="16" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`inline-block shrink-0 ${color}`} role="img" aria-label={label} data-wa-receipt={receipt}>
      <title>{label}</title>
      {receipt === "sent" ? <path d="M3 6.5 6.2 9.6 13 2.4" /> : <><path d="M1.5 6.5 4.7 9.6 11.5 2.4" /><path d="M7 9.4l.4.2L14.5 2.4" /></>}
    </svg>
  );
}

const RECEIPT_LABEL: Record<Receipt, string> = { sent: "Trimis", delivered: "Ajuns", read: "Citit" };

const IconPencil = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
const IconTrash = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></svg>;
const IconSend = () => <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12 2-12 2z" /></svg>;
const IconBack = () => <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15 18-6-6 6-6" /></svg>;
const IconSearch = () => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>;
const IconChat = () => <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 11.5a8.4 8.4 0 0 1-12.4 7.3L3 20l1.3-4.9A8.5 8.5 0 1 1 21 11.5Z" /></svg>;

type Thread = { chatId: string; name: string; phone: string | null; messages: ChatMessage[] };

/**
 * „Mesaje”: conversațiile WhatsApp cu clienții. Lista și firul de mesaje se împrospătează singure; deschiderea unei conversații o marchează citită. Răspunsul pleacă imediat
 * (e un răspuns la un om care a scris, nu o campanie). Bifele arată ce s-a întâmplat cu mesajul tău: plecat, ajuns, citit.
 */
export default function WhatsappInbox({ initialChats, initialChat, canReply, connected }: { initialChats: ChatRow[]; initialChat: string | null; canReply: boolean; connected: boolean }) {
  const t = useT();
  const toast = useToast();
  const [chats, setChats] = useState(initialChats);
  const [open, setOpen] = useState<string | null>(initialChat);
  const [thread, setThread] = useState<Thread | null>(null);
  const [text, setText] = useState("");
  const [busy, startSend] = useTransition();
  const [missing, setMissing] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; }, [open]);

  const load = useCallback(async () => {
    try {
      const cur = openRef.current;
      const [list, one] = await Promise.all([
        fetch("/api/whatsapp/chats", { cache: "no-store" }),
        cur ? fetch(`/api/whatsapp/chats?chat=${encodeURIComponent(cur)}`, { cache: "no-store" }) : Promise.resolve(null),
      ]);
      if (list.ok) setChats(((await list.json()) as { chats: ChatRow[] }).chats);
      if (one) {
        if (one.status === 404) { setMissing(true); setThread(null); }
        else if (one.ok && openRef.current === cur) {
          const j = (await one.json()) as { chat: { chatId: string; name: string; phone: string | null }; messages: ChatMessage[] };
          setMissing(false);
          setThread({ ...j.chat, messages: j.messages });
        }
      }
    } catch {
      // se încearcă din nou la următoarea verificare
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(id);
  }, [load, open]);

  // derulează la ultimul mesaj când se deschide conversația sau vine unul nou (doar în caseta de mesaje, nu în toată pagina)
  const count = thread?.messages.length ?? 0;
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, open]);

  const send = () => {
    const chat = open;
    const body = text.trim();
    if (!chat || !body) return;
    startSend(async () => {
      const r = await waReplyAction(chat, body);
      if (!r.ok) return void toast.error(t(r.error));
      setText("");
      await load();
    });
  };

  const saveEdit = () => {
    const chat = open;
    if (!chat || !editing || !editing.text.trim()) return;
    const { id, text: body } = editing;
    startSend(async () => {
      const r = await waEditAction(chat, id, body);
      if (!r.ok) return void toast.error(t(r.error));
      setEditing(null);
      await load();
    });
  };

  const remove = (id: string) => {
    const chat = open;
    if (!chat || !window.confirm(t("Ștergi mesajul pentru toți? Dispare și de la destinatar."))) return;
    startSend(async () => {
      const r = await waDeleteAction(chat, id);
      if (!r.ok) return void toast.error(t(r.error));
      await load();
    });
  };

  const choose = (id: string | null) => {
    setEditing(null);
    setOpen(id);
    setThread(null);
    setMissing(false);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("chat", id);
    else url.searchParams.delete("chat");
    window.history.replaceState(null, "", url);
  };

  const unreadChats = chats.filter((c) => c.unread > 0).length;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return chats.filter((c) => (!onlyUnread || c.unread > 0) && (!q || c.name.toLowerCase().includes(q) || (c.phone ?? "").includes(q) || c.last.toLowerCase().includes(q)));
  }, [chats, query, onlyUnread]);

  const msgs = thread?.messages ?? [];

  return (
    <div className={`card grid grid-cols-1 overflow-hidden p-0 md:grid-cols-[minmax(280px,360px)_1fr] ${open ? "max-md:fixed max-md:inset-0 max-md:z-50 max-md:h-dvh max-md:rounded-none" : "h-[max(28rem,calc(100dvh-22rem))]"} md:h-[max(30rem,calc(100dvh-22rem))] lg:h-[max(32rem,calc(100dvh-15rem))]`} data-wa-inbox>
      {/* conversațiile */}
      <div className={`min-h-0 flex-col border-[var(--color-line)] md:flex md:border-r ${open ? "hidden" : "flex"}`} data-wa-chat-list>
        <div className="space-y-2 border-b border-[var(--color-line)] p-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold">{t("Conversații")}</h2>
            <span className="text-xs text-ink-soft">{chats.length}</span>
          </div>
          <label className="flex items-center gap-2 rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 py-1.5 text-ink-soft focus-within:border-brand">
            <IconSearch />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Caută o conversație…")} className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft" data-wa-search />
          </label>
          <div className="flex gap-1.5 text-xs">
            <button type="button" onClick={() => setOnlyUnread(false)} className={`rounded-full px-3 py-1 font-medium ${!onlyUnread ? "bg-brand text-white" : "bg-[var(--color-surface-2)] text-ink-soft hover:text-ink"}`}>{t("Toate")}</button>
            <button type="button" onClick={() => setOnlyUnread(true)} className={`rounded-full px-3 py-1 font-medium ${onlyUnread ? "bg-brand text-white" : "bg-[var(--color-surface-2)] text-ink-soft hover:text-ink"}`} data-wa-filter-unread>
              {t("Necitite")}{unreadChats > 0 ? ` · ${unreadChats}` : ""}
            </button>
          </div>
        </div>
        {chats.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-soft" data-wa-chat-empty>{t("Nicio conversație încă. Apar când cineva scrie sau când trimiți un mesaj.")}</p>
        ) : shown.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-soft">{onlyUnread && !query ? t("Nicio conversație necitită.") : t("Nicio conversație găsită.")}</p>
        ) : (
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {shown.map((c) => {
              const active = open === c.chatId;
              return (
                <li key={c.chatId}>
                  <button type="button" onClick={() => choose(c.chatId)} data-wa-chat={c.chatId} className={`flex w-full items-center gap-3 border-b border-[var(--color-line)]/60 px-3 py-2.5 text-left transition-colors hover:bg-[var(--color-surface-2)] ${active ? "bg-[var(--color-surface-2)]" : ""}`}>
                    <Avatar id={c.chatId} name={c.name} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={`truncate text-sm ${c.unread ? "font-bold" : "font-semibold"}`} data-wa-chat-name>{c.name}</span>
                        <span className={`shrink-0 text-[11px] ${c.unread ? "font-semibold text-emerald-600 dark:text-emerald-400" : "text-ink-soft"}`}>{when(c.lastAt, t)}</span>
                      </span>
                      <span className="flex items-center justify-between gap-2">
                        <span className={`truncate text-[13px] ${c.unread ? "text-ink" : "text-ink-soft"}`}>{c.lastMine ? `${t("Tu")}: ` : ""}{c.last}</span>
                        {c.unread > 0 && <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[11px] font-bold text-white" data-wa-chat-unread>{c.unread}</span>}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* conversația deschisă */}
      <div className={`min-h-0 min-w-0 flex-col md:flex ${open ? "flex" : "hidden"}`} data-wa-thread>
        {!open ? (
          <div className="m-auto flex max-w-xs flex-col items-center gap-3 p-6 text-center text-ink-soft">
            <IconChat />
            <p className="text-sm">{t("Alege o conversație.")}</p>
          </div>
        ) : missing ? (
          <div className="m-auto flex flex-col items-center gap-2 p-6 text-center text-sm text-ink-soft">
            <p>{t("Nu există încă mesaje cu această persoană.")}</p>
            <button type="button" onClick={() => choose(null)} className="tap rounded-lg border border-[var(--color-line)] px-3 py-1.5">{t("Înapoi la conversații")}</button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3 border-b border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2.5">
              <button type="button" onClick={() => choose(null)} aria-label={t("Înapoi la conversații")} className="tap -ml-1 rounded-full p-1.5 text-ink-soft hover:bg-[var(--color-surface-2)] md:hidden"><IconBack /></button>
              <Avatar id={open} name={thread?.name ?? "?"} size={40} />
              <div className="min-w-0">
                <h2 className="truncate text-sm font-bold leading-tight" data-wa-thread-name>{thread?.name ?? "…"}</h2>
                {thread?.phone && <p className="text-xs text-ink-soft">{thread.phone}</p>}
              </div>
            </div>

            <div ref={box} className="min-h-0 flex-1 overflow-y-auto bg-[#efeae2] px-3 py-3 sm:px-6 dark:bg-[#0b141a]" data-wa-messages>
              {thread && msgs.length === 0 && <p className="mt-6 text-center text-sm text-ink-soft">{t("Niciun mesaj încă.")}</p>}
              {msgs.map((m, i) => {
                const prev = msgs[i - 1];
                const next = msgs[i + 1];
                const newDay = !prev || dayKey(prev.at) !== dayKey(m.at);
                const first = newDay || prev.mine !== m.mine || m.at - prev.at > GROUP_MS;
                const last = !next || dayKey(next.at) !== dayKey(m.at) || next.mine !== m.mine || next.at - m.at > GROUP_MS;
                const own = canReply && (m.canEdit || m.canDelete) && editing?.id !== m.id;
                return (
                  <div key={m.id}>
                    {newDay && (
                      <div className="my-3 flex justify-center">
                        <span className="rounded-lg bg-white/90 px-3 py-1 text-xs font-medium text-slate-600 shadow-sm dark:bg-[#182229] dark:text-slate-300">{dayLabel(m.at, t)}</span>
                      </div>
                    )}
                    <div className={`group flex items-end gap-1.5 ${m.mine ? "justify-end" : "justify-start"} ${first ? "mt-2" : "mt-0.5"}`}>
                      {own && m.mine && (
                        <span className="mb-1 flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                          {m.canEdit && <button type="button" onClick={() => setEditing({ id: m.id, text: m.body })} title={t("Editează")} aria-label={t("Editează")} className="flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-slate-600 shadow-sm hover:text-brand dark:bg-[#182229] dark:text-slate-300" data-wa-edit><IconPencil /></button>}
                          {m.canDelete && <button type="button" onClick={() => remove(m.id)} title={t("Șterge")} aria-label={t("Șterge")} className="flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-slate-600 shadow-sm hover:text-rose-600 dark:bg-[#182229] dark:text-slate-300" data-wa-delete><IconTrash /></button>}
                        </span>
                      )}
                      <div
                        className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-[14.5px] leading-snug shadow-sm sm:max-w-[70%] ${m.mine ? "bg-[#d9fdd3] text-slate-900 dark:bg-[#005c4b] dark:text-slate-50" : "bg-white text-slate-900 dark:bg-[#202c33] dark:text-slate-50"} ${last ? (m.mine ? "rounded-br-md" : "rounded-bl-md") : ""}`}
                        data-wa-msg={m.mine ? "mine" : "theirs"}
                      >
                        {m.media?.kind === "image" && (
                          <a href={m.media.url} target="_blank" rel="noreferrer">
                            {/* eslint-disable-next-line @next/next/no-img-element -- imaginea vine dintr-o rută proprie, după autentificare */}
                            <img src={m.media.url} alt={t("Poză")} loading="lazy" className="mb-1 max-h-72 max-w-full rounded-lg" data-wa-media="image" />
                          </a>
                        )}
                        {m.media?.kind === "video" && <video src={m.media.url} controls preload="metadata" className="mb-1 max-h-72 max-w-full rounded-lg" data-wa-media="video" />}
                        {m.media?.kind === "audio" && <audio src={m.media.url} controls preload="none" className="mb-1 h-10 w-64 max-w-full" data-wa-media="audio" />}
                        {editing?.id === m.id ? (
                          <span className="flex flex-col gap-1.5" data-wa-editing>
                            <textarea value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} rows={2} maxLength={1000} className="w-full min-w-48 resize-none rounded-lg border border-black/10 bg-white px-2 py-1 text-sm text-slate-900 outline-none focus:border-brand" data-wa-edit-input />
                            <span className="flex justify-end gap-3 text-xs">
                              <button type="button" onClick={() => setEditing(null)} className="text-slate-600 underline dark:text-slate-300">{t("Renunță")}</button>
                              <button type="button" disabled={busy || !editing.text.trim()} onClick={saveEdit} className="font-bold text-brand-strong underline disabled:opacity-50 dark:text-sky-300" data-wa-edit-save>{t("Salvează")}</button>
                            </span>
                          </span>
                        ) : (
                          m.body && <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</p>
                        )}
                        <p className="mt-0.5 flex items-center justify-end gap-1 text-[11px] leading-none text-slate-500 dark:text-slate-300/80">
                          {m.by && <span>{m.by} ·</span>}
                          {m.edited && <span>{t("editat")} ·</span>}
                          <span>{time(m.at)}</span>
                          {m.receipt && <Ticks receipt={m.receipt} label={t(RECEIPT_LABEL[m.receipt])} />}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {canReply ? (
              <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex items-end gap-2 border-t border-[var(--color-line)] bg-[var(--color-surface)] p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:pr-20">
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                  rows={1}
                  maxLength={1000}
                  placeholder={connected ? t("Scrie un răspuns…") : t("Contul WhatsApp nu e conectat.")}
                  disabled={!connected}
                  className="max-h-32 min-h-10 flex-1 resize-none rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 py-2 text-sm outline-none focus:border-brand"
                  data-wa-compose
                />
                <button type="submit" disabled={busy || !connected || !text.trim()} aria-label={t("Trimite")} title={t("Trimite")} className="tap flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50" data-wa-send>
                  {busy ? "…" : <IconSend />}
                </button>
              </form>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
