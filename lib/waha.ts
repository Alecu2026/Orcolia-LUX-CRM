import "server-only";
import { createHmac } from "node:crypto";
import { env } from "./env";

// Clientul pentru WAHA (WhatsApp HTTP API): https://waha.devlike.pro. Toate cererile pleacă de pe server cu antetul X-Api-Key: cheia nu ajunge niciodată în browser.
// Sesiunea are stările STOPPED, STARTING, SCAN_QR_CODE, WORKING, FAILED; peste ele: NOT_CREATED (sesiunea nu există încă) și UNREACHABLE (WAHA nu răspunde).

export type WahaState = "NOT_CREATED" | "STOPPED" | "STARTING" | "SCAN_QR_CODE" | "WORKING" | "FAILED" | "UNREACHABLE";
export type WahaSession = { state: WahaState; me: { id: string; name: string | null; phone: string | null } | null; engine: string | null; error: string | null };

/** Eroare de la WAHA. `kind`: network = nu răspunde; api = a răspuns cu eroare; limit = WhatsApp a limitat contul (nu se reîncearcă o vreme). */
export class WahaError extends Error {
  constructor(message: string, readonly kind: "network" | "api" | "limit", readonly status = 0) {
    super(message);
    this.name = "WahaError";
  }
}

const TIMEOUT_MS = 15_000;

async function call(path: string, init: { method?: string; body?: unknown; accept?: string; timeout?: number } = {}): Promise<Response> {
  const { url, apiKey } = env.whatsapp;
  try {
    return await fetch(`${url}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { Accept: init.accept ?? "application/json", ...(apiKey ? { "X-Api-Key": apiKey } : {}), ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeout ?? TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code;
    throw new WahaError(code === "ECONNREFUSED" ? "Serviciul WhatsApp nu pornește pe server (conexiune refuzată)." : e instanceof Error && e.name === "TimeoutError" ? "Serviciul WhatsApp nu a răspuns la timp." : "Nu mă pot conecta la serviciul WhatsApp.", "network");
  }
}

/** Mesajul de eroare din răspunsul WAHA (câmpul message / error), fără cheia API sau alte date. */
async function failure(res: Response): Promise<WahaError> {
  const text = await res.text().catch(() => "");
  let detail = "";
  try {
    const j = JSON.parse(text) as { message?: unknown; error?: unknown };
    detail = typeof j.message === "string" ? j.message : typeof j.error === "string" ? j.error : "";
  } catch {
    detail = text.replace(/\s+/g, " ").slice(0, 160);
  }
  if (res.status === 401 || res.status === 403) return new WahaError("Serviciul WhatsApp a refuzat cheia de acces (verifică setările de pe server).", "api", res.status);
  // 463 = „Reachout Timelock”, 475 = „Message Capping”: limitări puse de WhatsApp contului
  if (/\b(463|475)\b/.test(detail) || /timelock|capping/i.test(detail)) return new WahaError(`WhatsApp a limitat temporar contul: ${detail || res.status}`, "limit", res.status);
  return new WahaError(`Serviciul WhatsApp: ${detail || `eroare ${res.status}`}`, "api", res.status);
}

const enc = encodeURIComponent;
const session = () => enc(env.whatsapp.session);

type RawSession = { status?: string; me?: { id?: string; pushName?: string } | null; engine?: { engine?: string } | string | null };
const phoneOfId = (id: string | undefined | null) => (id ? `+${id.split("@")[0].split(":")[0].replace(/\D/g, "")}` : null);

function shape(j: RawSession): WahaSession {
  const known: WahaState[] = ["STOPPED", "STARTING", "SCAN_QR_CODE", "WORKING", "FAILED"];
  const state = known.find((k) => k === j.status) ?? "FAILED";
  const engine = typeof j.engine === "string" ? j.engine : (j.engine?.engine ?? null);
  return { state, me: j.me?.id ? { id: j.me.id, name: j.me.pushName ?? null, phone: phoneOfId(j.me.id) } : null, engine, error: state === "FAILED" ? "Sesiunea WhatsApp a eșuat. Deconectează contul și conectează-l din nou." : null };
}

/** Starea sesiunii. Nu aruncă: orice problemă devine o stare (UNREACHABLE cu motivul în `error`). */
export async function getSession(): Promise<WahaSession> {
  try {
    const res = await call(`/api/sessions/${session()}`);
    if (res.status === 404) return { state: "NOT_CREATED", me: null, engine: null, error: null };
    if (!res.ok) throw await failure(res);
    return shape((await res.json()) as RawSession);
  } catch (e) {
    return { state: "UNREACHABLE", me: null, engine: null, error: e instanceof Error ? e.message : "Serviciul WhatsApp nu răspunde." };
  }
}

async function ok(res: Response): Promise<void> {
  if (!res.ok) throw await failure(res);
}

/** Pornește sesiunea (o creează dacă nu există): după câteva secunde ajunge la SCAN_QR_CODE și apare codul QR. */
export async function startSession(): Promise<void> {
  const now = await getSession();
  if (now.state === "UNREACHABLE") throw new WahaError(now.error ?? "Serviciul WhatsApp nu răspunde.", "network");
  if (now.state === "WORKING" || now.state === "STARTING" || now.state === "SCAN_QR_CODE") return;
  if (now.state === "NOT_CREATED") return ok(await call("/api/sessions", { body: { name: env.whatsapp.session, start: true } }));
  return ok(await call(`/api/sessions/${session()}/start`, { method: "POST", body: {} }));
}

export async function stopSession(): Promise<void> {
  const now = await getSession();
  if (now.state === "NOT_CREATED" || now.state === "STOPPED") return;
  return ok(await call(`/api/sessions/${session()}/stop`, { method: "POST", body: {} }));
}

/** Deconectează telefonul de la sesiune (șterge autentificarea: la următoarea conectare e nevoie de un cod QR nou). */
export async function logoutSession(): Promise<void> {
  const now = await getSession();
  if (now.state === "NOT_CREATED") return;
  return ok(await call(`/api/sessions/${session()}/logout`, { method: "POST", body: {} }));
}

/** Codul QR curent ca imagine (null când sesiunea nu așteaptă un cod). Expiră la ~20 s; WAHA îl schimbă singur. */
export async function getQr(): Promise<{ mime: string; data: Buffer } | null> {
  const res = await call(`/api/${session()}/auth/qr`, { accept: "application/json" });
  if (res.status === 404 || res.status === 422 || res.status === 400) return null;
  if (!res.ok) throw await failure(res);
  const type = res.headers.get("content-type") ?? "";
  if (type.startsWith("image/")) return { mime: type.split(";")[0], data: Buffer.from(await res.arrayBuffer()) };
  const j = (await res.json()) as { mimetype?: string; data?: string };
  return j.data ? { mime: j.mimetype || "image/png", data: Buffer.from(j.data, "base64") } : null;
}

/** Cod de împerechere (ABCD-EFGH): alternativa la QR când se conectează chiar de pe telefonul pe care e WhatsApp (Dispozitive conectate → Conectează cu număr de telefon). */
export async function requestPairingCode(phone: string): Promise<string> {
  const res = await call(`/api/${session()}/auth/request-code`, { body: { phoneNumber: phone.replace(/\D/g, "") } });
  if (!res.ok) throw await failure(res);
  const j = (await res.json()) as { code?: string };
  if (!j.code) throw new WahaError("Serviciul WhatsApp nu a dat niciun cod.", "api");
  return j.code;
}

/** Numărul există pe WhatsApp? Întoarce identificatorul de chat de folosit la trimitere (WAHA îl poate da în alt format decât 373…@c.us). */
export async function checkNumber(phone: string): Promise<{ exists: boolean; chatId: string }> {
  const digits = phone.replace(/\D/g, "");
  const res = await call(`/api/contacts/check-exists?phone=${enc(digits)}&session=${session()}`);
  if (!res.ok) throw await failure(res);
  const j = (await res.json()) as { numberExists?: boolean; chatId?: string | null };
  return { exists: !!j.numberExists, chatId: j.chatId || `${digits}@c.us` };
}

/** „Scrie…” în fața destinatarului, ca la un om; eșecul nu contează. */
export async function typing(chatId: string, on: boolean): Promise<void> {
  await call(on ? "/api/startTyping" : "/api/stopTyping", { body: { session: env.whatsapp.session, chatId } }).catch(() => undefined);
}

/** Trimite un mesaj text. Întoarce id-ul mesajului dacă WAHA îl dă. */
export async function sendText(chatId: string, text: string): Promise<string | null> {
  const res = await call("/api/sendText", { body: { session: env.whatsapp.session, chatId, text }, timeout: 30_000 });
  if (!res.ok) throw await failure(res);
  return findMessageId(await res.json().catch(() => null));
}

/** Id-ul mesajului din răspunsul la trimitere. Forma diferă între versiuni (text, obiect cu _serialized, cheia din _data), așa că se caută în toate locurile cunoscute, apoi orice text de forma „true_373…@c.us_ABC”. */
export function findMessageId(j: unknown): string | null {
  if (!j || typeof j !== "object") return null;
  const o = j as { id?: unknown; key?: { id?: unknown }; _data?: { key?: { id?: unknown }; id?: unknown } };
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const id = o.id;
  const direct = str(id) ?? (id && typeof id === "object" ? (str((id as { _serialized?: unknown })._serialized) ?? str((id as { id?: unknown }).id)) : null);
  if (direct) return direct;
  const key = str(o.key?.id) ?? str(o._data?.key?.id);
  if (key) return key;
  const FULL = /^(true|false)_[^_\s]+@[a-z.]+_[A-Za-z0-9]+$/;
  const seen: unknown[] = [];
  const walk = (v: unknown, depth: number): string | null => {
    if (depth > 4 || v == null || seen.includes(v)) return null;
    if (typeof v === "string") return FULL.test(v) ? v : null;
    if (typeof v !== "object") return null;
    seen.push(v);
    for (const x of Object.values(v)) { const f = walk(x, depth + 1); if (f) return f; }
    return null;
  };
  return walk(j, 0);
}

// ── primirea mesajelor: WAHA trimite fiecare mesaj (primit sau trimis) și confirmările de citire la /api/whatsapp/webhook ──

/** Codul din antetul webhook-ului: se deduce din cheia API, deci nu mai e nimic de pus în .env. */
export const webhookSecret = (): string => createHmac("sha256", env.whatsapp.apiKey || "fara-cheie").update("crm-whatsapp-webhook").digest("hex");
export const webhookUrl = (): string => env.whatsapp.webhookUrl || `${env.appUrl.replace(/\/+$/, "")}/api/whatsapp/webhook`;
export const WEBHOOK_HEADER = "X-Crm-Webhook";

type RawHook = { url?: string; events?: string[]; customHeaders?: { name: string; value: string }[] | null };
type RawConfig = { webhooks?: RawHook[] | null; [k: string]: unknown };

async function sessionConfig(): Promise<RawConfig | null> {
  const res = await call(`/api/sessions/${session()}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res);
  return (((await res.json()) as { config?: RawConfig | null }).config ?? {}) as RawConfig;
}

/** Ce primește CRM-ul acum de la WAHA: mesajele (răspunsurile) și confirmările (ajuns / citit). */
export async function webhookState(): Promise<{ messages: boolean; acks: boolean; url: string }> {
  const url = webhookUrl();
  try {
    const hook = (await sessionConfig())?.webhooks?.find((h) => h.url === url);
    return { messages: !!hook?.events?.includes("message.any"), acks: !!hook?.events?.includes("message.ack"), url };
  } catch {
    return { messages: false, acks: false, url };
  }
}

/** Înregistrează webhook-ul în sesiune (păstrează restul setărilor). WAHA repornește sesiunea: contul rămâne conectat, fără cod QR nou. */
export async function enableWebhook(): Promise<void> {
  const cfg = await sessionConfig();
  if (!cfg) throw new WahaError("Sesiunea WhatsApp nu există încă: conectează întâi contul.", "api", 404);
  const url = webhookUrl();
  const others = (cfg.webhooks ?? []).filter((h) => h.url !== url);
  const hook = { url, events: ["message.any", "message.ack"], customHeaders: [{ name: WEBHOOK_HEADER, value: webhookSecret() }], retries: { policy: "constant", delaySeconds: 3, attempts: 5 } };
  const res = await call(`/api/sessions/${session()}`, { method: "PUT", body: { name: env.whatsapp.session, config: { ...cfg, webhooks: [...others, hook] } } });
  if (!res.ok) throw await failure(res);
}

/** Șterge un mesaj trimis de noi, pentru toți (id-ul întreg: true_373…@c.us_ABC). */
export async function deleteMessage(chatId: string, messageId: string): Promise<void> {
  const res = await call(`/api/${session()}/chats/${enc(chatId)}/messages/${enc(messageId)}`, { method: "DELETE" });
  if (!res.ok) throw await failure(res);
}

/** Editează un mesaj text trimis de noi (WhatsApp permite doar în primele 15 minute). */
export async function editMessage(chatId: string, messageId: string, text: string): Promise<void> {
  const res = await call(`/api/${session()}/chats/${enc(chatId)}/messages/${enc(messageId)}`, { method: "PUT", body: { text, linkPreview: true } });
  if (!res.ok) throw await failure(res);
}

/** Numele din agenda / profilul contactului; gol când WAHA nu-l știe. */
export async function contactName(chatId: string): Promise<string | null> {
  try {
    const res = await call(`/api/contacts?contactId=${enc(chatId)}&session=${session()}`);
    if (!res.ok) return null;
    const j = (await res.json()) as { name?: string | null; pushname?: string | null; pushName?: string | null };
    return (j.name || j.pushname || j.pushName || "").trim() || null;
  } catch {
    return null;
  }
}
