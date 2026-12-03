import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { DEMO } from "@/lib/demo";
import { MAX_BODY_BYTES } from "@/lib/integration";
import { BusyError, accept, startIntegrationWorker } from "@/lib/services/integration";
import { channelOf, type Channel } from "@/lib/services/uplinks";

/**
 * Primirea mesajelor de integrare (folosită de TOATE rutele de primire):
 *   POST /api/integration         — canalul se deduce din format; se poate impune cu antetul `X-Integration-Channel: mqtt|http` sau cu `?channel=mqtt|http`;
 *   POST /api/integration/mqtt    — canalul MQTT (JSON-ul ChirpStack trimis de Node-RED): canalul e impus de rută;
 *   POST /api/integration/http    — canalul HTTP (integrarea HTTP a ChirpStack, direct aici): canalul e impus de rută.
 * Același token (`INTEGRATION_TOKEN`), același format de răspuns; rutele separate fac canalele distincte în grafice și în comparația MQTT / HTTP (pagina Integrare API).
 * Detaliile contractului (200 = salvat durabil, 401 / 413 / 503): vezi app/api/integration/route.ts.
 */
const digest = (s: string) => createHash("sha256").update(s).digest();
const json = (body: unknown, status = 200, headers?: Record<string, string>) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** Verifică tokenul. Dacă nu e corect, spune CE e greșit (fără să dezvăluie tokenul), ca expeditorul să-și poată repara cererea. */
function check(req: Request, token: string): { ok: true } | { ok: false; why: string } {
  const h = req.headers.get("authorization");
  const x = req.headers.get("x-integration-token");
  if (!h && !x) return { ok: false, why: "lipsește antetul Authorization (se așteaptă: Authorization: Bearer <token>)" };
  const given = (h ? (/^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, "") : "") : x ?? "").trim().replace(/^"(.*)"$/, "$1");
  if (!given) return { ok: false, why: 'antetul Authorization nu are forma "Bearer <token>"' };
  if (given.length !== token.length) return { ok: false, why: `tokenul are ${given.length} caractere, iar cel așteptat ${token.length}: verifică dacă a fost copiat întreg, fără spații sau ghilimele` };
  return timingSafeEqual(digest(given), digest(token)) ? { ok: true } : { ok: false, why: "tokenul nu e cel corect" };
}

/** Citește corpul cu limită de dimensiune (și după decomprimare, ca să nu fie „bombă” gzip). */
async function readBody(req: Request): Promise<string | "too-large"> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return "too-large";
  if (!req.body) return "";
  const gz = (req.headers.get("content-encoding") ?? "").toLowerCase().includes("gzip");
  const stream = gz ? req.body.pipeThrough(new DecompressionStream("gzip")) : req.body;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return "too-large";
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function receive(req: Request, forced: Channel | null = null): Promise<Response> {
  if (DEMO) return json({ error: "Integrarea nu e disponibilă în modul demo." }, 503);
  const token = (process.env.INTEGRATION_TOKEN ?? "").trim();
  if (token.length < 24) return json({ error: "Integrarea nu e activată (INTEGRATION_TOKEN lipsește sau e prea scurt: minimum 24 de caractere)." }, 503);
  const auth = check(req, token);
  if (!auth.ok) return json({ error: "Token invalid.", reason: auth.why }, 401);
  startIntegrationWorker(); // sigur de apelat din nou: pornește procesul doar o dată

  let text: string | "too-large";
  try {
    text = await readBody(req);
  } catch {
    text = ""; // gzip stricat: nu e o eroare a expeditorului pe care s-o refuzăm; păstrăm ce avem (nimic) și răspundem normal
  }
  if (text === "too-large") return json({ error: "Cererea e prea mare (maximum 8 MB).", maxBytes: MAX_BODY_BYTES }, 413);

  // orice conținut: JSON (obiect sau listă) sau text oarecare, care se păstrează ca atare
  let items: unknown[];
  try {
    const data: unknown = JSON.parse(text);
    items = Array.isArray(data) ? data : [data];
  } catch {
    items = text.trim() === "" ? [] : [{ __raw: text }];
  }
  if (items.length === 0) return json({ received: 0, accepted: 0, applied: 0, kept: 0 });

  try {
    const ch = forced ?? channelOf(req.headers.get("x-integration-channel")?.trim().toLowerCase()) ?? channelOf(new URL(req.url).searchParams.get("channel")?.trim().toLowerCase());
    return json(await accept(items, ch));
  } catch (e) {
    if (e instanceof BusyError) return json({ error: "Server ocupat: reîncearcă.", retryAfter: e.retryAfter }, 503, { "Retry-After": String(e.retryAfter) });
    console.error("[integration] salvarea a eșuat:", (e as Error).message);
    return json({ error: "Nu am putut salva datele: reîncearcă." }, 503, { "Retry-After": "2" });
  }
}
