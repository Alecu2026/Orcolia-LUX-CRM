import "server-only";
import { prisma } from "../prisma";
import { env } from "../env";
import { DEMO } from "../demo";
import { isPrimaryInstance } from "../cluster";
import { DEFAULT_TZ, todayKey, zonedToUtc } from "../date";
import { withDeliveryMeta, logDelivery } from "../delivery-log";
import { phonesOf } from "../payer-notify";
import { WahaError, checkNumber, getSession, sendText, typing } from "../waha";
import { MAX_BODY, MAX_PER_BATCH } from "../whatsapp-limits";
import { shortMsgId } from "../wa-campaigns";
import { recordOutgoing } from "./wa-chat";

/**
 * MESAJE WHATSAPP PRIN WAHA — o coadă, nu trimitere pe loc.
 * WhatsApp blochează numerele care trimit multe mesaje deodată, așa că un mesaj nu pleacă la apăsarea butonului: se pune în coadă (`WhatsappMessage`, stare QUEUED),
 * iar un proces de fundal (pornit din instrumentation.ts, doar în procesul principal) trimite UNUL câte unul, cu o pauză la întâmplare între ele
 * (WAHA_MIN_DELAY_SECONDS … WAHA_MAX_DELAY_SECONDS) și cel mult WAHA_DAILY_LIMIT pe zi. Înaintea fiecărui mesaj verifică dacă numărul are WhatsApp și arată „scrie…”.
 * WAHA oprit sau telefon deconectat ⇒ mesajele rămân în coadă și pleacă singure după reconectare. O repornire a serverului în mijlocul unui trimis
 * NU retrimite mesajul (ar ajunge de două ori la client): îl marchează „eșuat”, ca să-l poți retrimite tu.
 */

const MAX_ATTEMPTS = 3;

export type WhatsappRecipient = { phone: string; name?: string | null; clientId?: string | null };
export type QueueResult = { ok: true; queued: number; skipped: { who: string; reason: string }[]; campaignId: string } | { ok: false; error: string };

const ID_RE = /^[0-9a-f]{24}$/i;
const clean = (s: string) => s.replace(/\r\n/g, "\n").trim();

/** `{nume}` din text se înlocuiește cu numele destinatarului. Fără nume, cuvântul dispare și punctuația rămâne curată („Bună ziua, {nume}!” → „Bună ziua!”). */
export const personalize = (body: string, name: string | null | undefined) => {
  const n = (name ?? "").trim();
  const out = n ? body.replace(/\{nume\}/gi, n) : body.replace(/[ \t]*\{nume\}/gi, "").replace(/,(?=\s*[!.?:;]|\s*$)/gm, "");
  return out.replace(/[ \t]+\n/g, "\n").replace(/ {2,}/g, " ").trim();
};

/** Pune mesajele în coadă. Numerele se normalizează (069123456 → +37369123456), dublurile și numerele greșite se sar și se raportează. */
export async function enqueueWhatsapp(user: { id: string; name: string }, input: { recipients: WhatsappRecipient[]; text: string }): Promise<QueueResult> {
  if (DEMO) return { ok: false, error: "Mod demo: conectează o bază de date." };
  const text = clean(String(input.text ?? ""));
  if (!text) return { ok: false, error: "Scrie mesajul." };
  if (text.length > MAX_BODY) return { ok: false, error: "Mesajul e prea lung (maxim 1000 de caractere)." };
  const list = Array.isArray(input.recipients) ? input.recipients : [];
  if (!list.length) return { ok: false, error: "Alege cel puțin un destinatar." };
  if (list.length > MAX_PER_BATCH) return { ok: false, error: "Cel mult 500 de destinatari odată." };

  const campaignId = `wa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const skipped: { who: string; reason: string }[] = [];
  const seen = new Set<string>();
  const rows: { to: string; toName: string | null; clientId: string | null; body: string }[] = [];
  for (const r of list) {
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : null;
    const who = name ?? String(r.phone ?? "").slice(0, 40);
    const phone = phonesOf(String(r.phone ?? ""))[0];
    if (!phone) { skipped.push({ who, reason: "Număr invalid" }); continue; }
    if (seen.has(phone)) { skipped.push({ who, reason: "Număr repetat" }); continue; }
    seen.add(phone);
    const body = personalize(text, name);
    if (!body) { skipped.push({ who, reason: "Mesaj gol" }); continue; }
    rows.push({ to: phone, toName: name, clientId: r.clientId && ID_RE.test(r.clientId) ? r.clientId : null, body });
  }
  if (!rows.length) return { ok: false, error: "Niciun număr valid între destinatari." };
  await prisma.whatsappMessage.createMany({ data: rows.map((r) => ({ ...r, status: "QUEUED", campaignId, userId: user.id, userName: user.name })) });
  kick();
  return { ok: true, queued: rows.length, skipped, campaignId };
}

/**
 * Pune în coadă mesaje DEJA randate (textul e gata, cu datele plătitorului), pentru Notificări plătitori / clienți. Aceeași campanie nu se pune de două ori
 * pentru același client (retrimiterea unui lot e sigură). Când mesajul pleacă (sau eșuează definitiv), se scrie și în jurnalul de notificări.
 */
export async function queueRendered(
  user: { id: string; name: string },
  campaignId: string,
  source: "payers" | "clients" | "test",
  rows: { to: string; toName: string | null; clientId: string | null; body: string }[],
): Promise<{ queued: number; duplicates: Set<string> }> {
  const ids = rows.map((r) => r.clientId).filter((x): x is string => !!x);
  const dup = ids.length ? await prisma.whatsappMessage.findMany({ where: { campaignId, clientId: { in: ids } }, select: { clientId: true } }) : [];
  const duplicates = new Set(dup.map((d) => d.clientId as string));
  const fresh = rows.filter((r) => !r.clientId || !duplicates.has(r.clientId));
  if (fresh.length) {
    await prisma.whatsappMessage.createMany({ data: fresh.map((r) => ({ ...r, body: r.body.slice(0, MAX_BODY), status: "QUEUED", campaignId, source, userId: user.id, userName: user.name })) });
    kick();
  }
  return { queued: fresh.length, duplicates };
}

/** Începutul zilei de azi (ora firmei), ca limita pe zi să se reseteze la miezul nopții de acolo. */
const startOfToday = () => zonedToUtc(todayKey(DEFAULT_TZ), "00:00", DEFAULT_TZ);

export type WhatsappStats = { queued: number; sentToday: number; failedToday: number; dailyLimit: number; minutesLeft: number };

export async function whatsappStats(): Promise<WhatsappStats> {
  if (DEMO) return { queued: 0, sentToday: 0, failedToday: 0, dailyLimit: env.whatsapp.dailyLimit, minutesLeft: 0 };
  const since = startOfToday();
  const [queued, sentToday, failedToday] = await Promise.all([
    prisma.whatsappMessage.count({ where: { status: { in: ["QUEUED", "SENDING"] } } }),
    prisma.whatsappMessage.count({ where: { status: "SENT", sentAt: { gte: since } } }),
    prisma.whatsappMessage.count({ where: { status: "FAILED", createdAt: { gte: since } } }),
  ]);
  const avg = (env.whatsapp.minDelay + Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) / 2;
  return { queued, sentToday, failedToday, dailyLimit: env.whatsapp.dailyLimit, minutesLeft: Math.ceil((queued * (avg + 3)) / 60) };
}

// ───────── procesul de fundal ─────────

type State = { started: boolean; timer: ReturnType<typeof setTimeout> | null; running: boolean; pausedUntil: number };
const g = globalThis as unknown as { __whatsapp?: State };
const st = (): State => (g.__whatsapp ??= { started: false, timer: null, running: false, pausedUntil: 0 });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const between = (a: number, b: number) => a + Math.random() * Math.max(0, b - a);

/** Trezește bucla când apare un mesaj nou (în procesul care l-a pus; în cluster, celelalte procese îl găsesc la următoarea verificare, în câteva secunde). */
function kick() {
  const s = st();
  if (!s.started || s.running) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => void loop(), 200);
}

const lastSession = { at: 0, working: false };
async function working(): Promise<boolean> {
  if (Date.now() - lastSession.at > 10_000) {
    lastSession.working = (await getSession()).state === "WORKING";
    lastSession.at = Date.now();
  }
  return lastSession.working;
}

/** Un mesaj din coadă; întoarce cât să aștepte până la următorul pas (ms). */
async function step(): Promise<number> {
  const s = st();
  if (Date.now() < s.pausedUntil) return Math.min(60_000, s.pausedUntil - Date.now());
  const next = await prisma.whatsappMessage.findFirst({ where: { status: "QUEUED" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!next) return 4_000;
  if (!(await working())) return 20_000;
  const sentToday = await prisma.whatsappMessage.count({ where: { status: "SENT", sentAt: { gte: startOfToday() } } });
  if (sentToday >= env.whatsapp.dailyLimit) return 5 * 60_000;
  // se „ia” mesajul: un singur proces îl trimite
  const claimed = await prisma.whatsappMessage.updateMany({ where: { id: next.id, status: "QUEUED" }, data: { status: "SENDING", attempts: { increment: 1 } } });
  if (claimed.count !== 1) return 200;
  const m = await prisma.whatsappMessage.findUnique({ where: { id: next.id } });
  if (!m) return 200;

  const t0 = Date.now();
  const log = (status: "SENT" | "FAILED", extra: { error?: string; providerId?: string | null }) =>
    withDeliveryMeta(
      { kind: "whatsapp.message", source: "timer", toClientId: m.clientId, toName: m.toName, fromUserId: m.userId, fromName: m.userName, campaignId: m.campaignId },
      () => logDelivery({ channel: "WHATSAPP", status, to: m.to, body: m.body, error: extra.error ?? null, providerId: extra.providerId ?? null, durationMs: Date.now() - t0 }),
    );
  // mesajele din Notificări apar și în jurnalul de notificări al plătitorilor, cu rezultatul real (nu doar „pus în coadă”)
  const journal = async (status: "SENT" | "FAILED", error: string | null) => {
    if ((m.source !== "payers" && m.source !== "clients") || !m.clientId || !m.campaignId) return;
    await prisma.payerNotificationLog
      .create({ data: { campaignId: m.campaignId, clientId: m.clientId, clientName: m.toName ?? m.to, channel: "WHATSAPP", to: m.to, status, error, subject: null, body: m.body, userId: m.userId, userName: m.userName ?? "—" } })
      .catch((e) => console.error("[whatsapp] jurnal:", (e as Error).message));
    if (status === "SENT") await prisma.client.updateMany({ where: { id: m.clientId }, data: { lastNotifiedAt: new Date() } }).catch(() => undefined);
  };
  try {
    const found = await checkNumber(m.to);
    if (!found.exists) throw new WahaError("Numărul nu are WhatsApp.", "api", 404);
    await typing(found.chatId, true);
    await sleep(between(1200, 3500));
    const providerId = await sendText(found.chatId, m.body);
    await typing(found.chatId, false);
    // msgRef: id-ul scurt, cu care se potrivesc confirmările de citire și răspunsurile primite la webhook (vezi wa-chat.ts)
    await prisma.whatsappMessage.update({ where: { id: m.id }, data: { status: "SENT", sentAt: new Date(), providerId, msgRef: providerId ? shortMsgId(providerId) || null : null, error: null } });
    await log("SENT", { providerId });
    await journal("SENT", null);
    // apare și în conversația din „Mesaje”; o greșeală aici nu strică trimiterea
    await recordOutgoing(found.chatId, providerId, m.body, m.toName, m.userName);
    return between(env.whatsapp.minDelay, Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) * 1000;
  } catch (e) {
    const err = e instanceof WahaError ? e : new WahaError(e instanceof Error ? e.message : "Eroare necunoscută.", "network");
    // WAHA căzut / WhatsApp a limitat contul: mesajul nu e vina lui, se întoarce în coadă (de 3 ori cel mult) și se așteaptă
    const retry = (err.kind === "network" || err.kind === "limit") && m.attempts < MAX_ATTEMPTS;
    await prisma.whatsappMessage.update({ where: { id: m.id }, data: retry ? { status: "QUEUED", error: err.message.slice(0, 300) } : { status: "FAILED", error: err.message.slice(0, 300) } });
    if (!retry) {
      await log("FAILED", { error: err.message });
      await journal("FAILED", err.message.slice(0, 200));
    }
    lastSession.at = 0;
    if (err.kind === "limit") {
      s.pausedUntil = Date.now() + 60 * 60_000;
      return 60_000;
    }
    return err.kind === "network" ? 30_000 : between(env.whatsapp.minDelay, Math.max(env.whatsapp.minDelay, env.whatsapp.maxDelay)) * 1000;
  }
}

async function loop() {
  const s = st();
  if (s.running) return;
  s.running = true;
  let wait = 4_000;
  try {
    wait = await step();
  } catch (e) {
    console.error("[whatsapp] coada:", (e as Error).message);
    wait = 15_000;
  } finally {
    s.running = false;
    s.timer = setTimeout(() => void loop(), wait);
    s.timer.unref?.();
  }
}

/** Pornește procesul de fundal (o singură dată pe proces, doar cu WAHA configurat). Ce era „în trimitere” la o repornire se marchează eșuat, nu se retrimite. */
export function startWhatsappWorker(): void {
  const s = st();
  if (s.started || !env.whatsapp.enabled || !isPrimaryInstance()) return;
  s.started = true;
  void prisma.whatsappMessage
    .updateMany({ where: { status: "SENDING" }, data: { status: "FAILED", error: "Întrerupt de o repornire a serverului: verifică în WhatsApp dacă a plecat, apoi retrimite." } })
    .catch((e) => console.error("[whatsapp] la pornire:", (e as Error).message))
    .finally(() => kick());
}
