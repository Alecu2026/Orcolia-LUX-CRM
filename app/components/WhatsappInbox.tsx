"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { waDeleteAction, waEditAction, waReplyAction } from "@/app/actions/wa-inbox";
import { DEFAULT_TZ } from "@/lib/date";
import { useT } from "@/lib/i18n/context";
import type { ChatMessage, ChatRow, Receipt } from "@/lib/wa-campaigns";
import { useToast } from "./toast";

const POLL_MS = 6000;
const time = (ms: number) => new Date(ms).toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit", timeZone: DEFAULT_TZ });
const day = (ms: number) => new Date(ms).toLocaleDateString("ro-RO", { day: "2-digit", month: "2-digit", timeZone: DEFAULT_TZ });
const when = (ms: number) => (new Date(ms).toDateString() === new Date().toDateString() ? time(ms) : day(ms));

const TICK: Record<Receipt, { mark: string; cls: string; label: string }> = {
  sent: { mark: "✓", cls: "text-ink-soft", label: "Trimis" },
  delivered: { mark: "✓✓", cls: "text-ink-soft", label: "Ajuns" },
  read: { mark: "✓✓", cls: "text-sky-500", label: "Citit" },
};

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
  const bottom = useRef<HTMLDivElement | null>(null);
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

  const count = thread?.messages.length ?? 0;
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [count, open]);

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

  return (
    <div className="card grid min-h-[70vh] grid-cols-1 overflow-hidden md:grid-cols-[320px_1fr]" data-wa-inbox>
      {/* conversațiile */}
      <div className={`flex min-h-0 flex-col border-[var(--color-line)] md:border-r ${open ? "hidden md:flex" : "flex"}`} data-wa-chat-list>
        {chats.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-soft" data-wa-chat-empty>{t("Nicio conversație încă. Apar când cineva scrie sau când trimiți un mesaj.")}</p>
        ) : (
          <ul className="flex-1 overflow-y-auto">
            {chats.map((c) => (
              <li key={c.chatId}>
                <button type="button" onClick={() => choose(c.chatId)} data-wa-chat={c.chatId} className={`flex w-full flex-col gap-0.5 border-b border-[var(--color-line)] px-3 py-2.5 text-left hover:bg-[var(--color-surface-2)] ${open === c.chatId ? "bg-[var(--color-surface-2)]" : ""}`}>
                  <span className="flex items-center justify-between gap-2">
                    <span className={`truncate text-sm ${c.unread ? "font-bold" : "font-medium"}`}>{c.name}</span>
                    <span className="shrink-0 text-[11px] text-ink-soft">{when(c.lastAt)}</span>
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-ink-soft">{c.lastMine ? `${t("Tu")}: ` : ""}{c.last}</span>
                    {c.unread > 0 && <span className="shrink-0 rounded-full bg-brand px-1.5 text-[10px] font-bold leading-4 text-white" data-wa-chat-unread>{c.unread}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* conversația deschisă */}
      <div className={`min-h-0 flex-col ${open ? "flex" : "hidden md:flex"}`} data-wa-thread>
        {!open ? (
          <p className="m-auto p-6 text-center text-sm text-ink-soft">{t("Alege o conversație.")}</p>
        ) : missing ? (
          <div className="m-auto flex flex-col items-center gap-2 p-6 text-center text-sm text-ink-soft">
            <p>{t("Nu există încă mesaje cu această persoană.")}</p>
            <button type="button" onClick={() => choose(null)} className="tap rounded-lg border border-[var(--color-line)] px-3 py-1.5">{t("Înapoi la conversații")}</button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-[var(--color-line)] px-3 py-2">
              <button type="button" onClick={() => choose(null)} aria-label={t("Înapoi la conversații")} className="tap rounded-lg px-2 py-1 text-lg md:hidden">←</button>
              <div className="min-w-0">
                <h2 className="truncate text-sm font-bold" data-wa-thread-name>{thread?.name ?? "…"}</h2>
                {thread?.phone && <p className="text-xs text-ink-soft">{thread.phone}</p>}
              </div>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto bg-[var(--color-surface-2)]/40 px-3 py-3" data-wa-messages>
              {(thread?.messages ?? []).map((m) => (
                <div key={m.id} className={`flex ${m.mine ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-sm shadow-sm ${m.mine ? "bg-brand text-white" : "bg-[var(--color-surface)]"}`} data-wa-msg={m.mine ? "mine" : "theirs"}>
                    {m.media?.kind === "image" && (
                      <a href={m.media.url} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element -- imaginea vine dintr-o rută proprie, după autentificare */}
                        <img src={m.media.url} alt={t("Poză")} loading="lazy" className="mb-1 max-h-64 max-w-full rounded-lg" data-wa-media="image" />
                      </a>
                    )}
                    {m.media?.kind === "video" && <video src={m.media.url} controls preload="metadata" className="mb-1 max-h-64 max-w-full rounded-lg" data-wa-media="video" />}
                    {m.media?.kind === "audio" && <audio src={m.media.url} controls preload="none" className="mb-1 max-w-full" data-wa-media="audio" />}
                    {editing?.id === m.id ? (
                      <span className="flex flex-col gap-1.5" data-wa-editing>
                        <textarea value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} rows={2} maxLength={1000} className="w-full resize-none rounded-lg bg-white/90 px-2 py-1 text-sm text-ink outline-none" data-wa-edit-input />
                        <span className="flex justify-end gap-2 text-xs">
                          <button type="button" onClick={() => setEditing(null)} className="underline">{t("Renunță")}</button>
                          <button type="button" disabled={busy || !editing.text.trim()} onClick={saveEdit} className="font-bold underline disabled:opacity-50" data-wa-edit-save>{t("Salvează")}</button>
                        </span>
                      </span>
                    ) : (
                      m.body && <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</p>
                    )}
                    <p className={`mt-0.5 flex items-center justify-end gap-1 text-[10px] ${m.mine ? "text-white/80" : "text-ink-soft"}`}>
                      {m.by && <span>{m.by} ·</span>}
                      {m.edited && <span>{t("editat")} ·</span>}
                      <span>{time(m.at)}</span>
                      {m.receipt && <span className={m.receipt === "read" ? "text-sky-200" : ""} title={t(TICK[m.receipt].label)} data-wa-receipt={m.receipt}>{TICK[m.receipt].mark}</span>}
                    </p>
                    {canReply && (m.canEdit || m.canDelete) && editing?.id !== m.id && (
                      <p className="mt-0.5 flex justify-end gap-2 text-[10px] text-white/80">
                        {m.canEdit && <button type="button" onClick={() => setEditing({ id: m.id, text: m.body })} className="underline" data-wa-edit>{t("Editează")}</button>}
                        {m.canDelete && <button type="button" onClick={() => remove(m.id)} className="underline" data-wa-delete>{t("Șterge")}</button>}
                      </p>
                    )}
                  </div>
                </div>
              ))}
              <div ref={bottom} />
            </div>
            {canReply ? (
              <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex items-end gap-2 border-t border-[var(--color-line)] p-2">
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                  rows={1}
                  maxLength={1000}
                  placeholder={connected ? t("Scrie un răspuns…") : t("Contul WhatsApp nu e conectat.")}
                  disabled={!connected}
                  className="max-h-32 min-h-10 flex-1 resize-none rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 py-2 text-sm outline-none focus:border-brand"
                  data-wa-compose
                />
                <button type="submit" disabled={busy || !connected || !text.trim()} className="tap h-10 rounded-xl bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-50" data-wa-send>
                  {busy ? "…" : t("Trimite")}
                </button>
              </form>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
