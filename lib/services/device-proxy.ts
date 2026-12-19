import "server-only";
import { constants, createHash, randomBytes } from "node:crypto";
import { lookup, type LookupAddress } from "node:dns";
import http, { type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type { Document } from "mongodb";
import { prisma } from "../prisma";
import { col } from "../mongo-raw";
import { can } from "../permissions";
import { decryptSecret } from "../secret-box";
import { deviceLinks } from "../devices";
import { PROXY_ROOT, rewriteCss, rewriteHtml, rewriteJs, scopeJs, shimScript } from "../device-proxy";
import { env } from "../env";
import { deviceScope } from "./devices";

/**
 * Pagina unui device adusă prin serverul CRM: ajunge să vadă device-ul doar serverul (VPN, rețeaua stațiilor), iar browserul îl primește pe adresa CRM-ului (merge și http într-un CRM pe https, și certificat propriu).
 *
 *  - Accesul e o cheie aleatoare din adresă, creată doar celui care are dreptul să deschidă device-ul; trăiește cât sesiunea lui, cel mult `TTL_MS`.
 *  - Cheia, cookie-urile și localStorage-ul paginii stau în colecția `device_proxy` (în cluster cererile ajung la procese diferite).
 *  - Pe adresa CRM-ului, toate răspunsurile au `Content-Security-Policy: sandbox` fără „allow-same-origin”: codul de pe device nu are acces la CRM, nici dacă adresa e deschisă direct.
 *    Fiecare pagină are însă originea ei („null”), deci cadrele unei interfețe cu frameset nu se văd între ele.
 *  - Cu `DEVICE_PROXY_ORIGIN` (ex. https://dp.exemplu.md, alt nume îndreptat spre același server), paginile se dau de pe acea adresă, fără sandbox:
 *    CRM-ul e izolat fiindcă e pe altă origine, iar cadrele device-ului sunt pe aceeași origine și merg ca pe device. Pe adresa aceea nu se servește nimic din CRM (next.config.mjs).
 *  - Serverul nu poate fi trimis spre el însuși (127.0.0.1) sau spre adrese link-local; adresa vine doar din fișa device-ului.
 */

/** Adresa separată a proxy-ului (doar originea), sau null: paginile rămân pe adresa CRM-ului, în cadru izolat. */
function proxyOrigin(): URL | null {
  const raw = process.env.DEVICE_PROXY_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) ? new URL(u.origin) : null;
  } catch {
    return null;
  }
}
const ORIGIN = proxyOrigin();

/** Cererea a venit pe adresa separată a proxy-ului? Doar `Host` (pus de nginx din cererea browserului), nu `X-Forwarded-Host`, pe care îl poate scrie oricine. */
const onProxyOrigin = (req: Request) => !!ORIGIN && (req.headers.get("host") ?? "").trim().toLowerCase() === ORIGIN.host;

const COLLECTION = "device_proxy";
const TTL_MS = 2 * 60 * 60_000;
const OWNER_TTL_MS = 30_000;
const CONNECT_TIMEOUT_MS = 20_000;
const MAX_BODY = 25 * 1024 * 1024;
const MAX_REWRITE = 6 * 1024 * 1024;
const SANDBOX = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads";

type Cookie = { n: string; v: string; h: boolean };
type Session = { _id: string; userId: string; deviceId: string; sessionHash: string; link: string; base: string; cookies?: Record<string, Cookie>; log?: string[]; local?: string; session?: string; done?: boolean; exp: Date };

const sessions = async () => col<Document>(COLLECTION);
const cookieKey = (name: string) => Buffer.from(name).toString("base64url");

/* ───────── cererea către device ───────── */

const blockedV4 = (ip: string) => /^(0|127)\.|^169\.254\./.test(ip) || Number(ip.split(".")[0]) >= 224;
function blocked(ip: string): boolean {
  if (isIP(ip) === 4) return blockedV4(ip);
  const v = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  return mapped ? blockedV4(mapped[1]) : v === "::" || v === "::1" || v.startsWith("::ffff:") || /^(fe[89ab]|ff)/.test(v);
}
const refused = () => new Error("adresă nepermisă (serverul însuși sau link-local)");

/** DNS cu verificare: adresa verificată e chiar cea la care se face conexiunea. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, found) => {
    const list = (found ?? []) as LookupAddress[];
    if (err || !list.length) return callback(err ?? new Error("nume negăsit"), "", 4);
    if (list.some((a) => blocked(a.address))) return callback(refused(), "", 4);
    if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    else callback(null, list[0].address, list[0].family);
  });
};

function ask(url: URL, method: string, headers: OutgoingHttpHeaders, body: Buffer | null, timeout = CONNECT_TIMEOUT_MS): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && blocked(host)) return reject(refused());
    // echipamentele vechi: certificat propriu, TLS 1.0 / 1.1, antete HTTP scrise aproximativ
    const options = { method, headers, agent: false, lookup: guardedLookup, insecureHTTPParser: true } as const;
    const req =
      url.protocol === "https:"
        ? https.request(url, { ...options, rejectUnauthorized: false, minVersion: "TLSv1", ciphers: "DEFAULT@SECLEVEL=0", secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT })
        : http.request(url, options);
    const timer = setTimeout(() => req.destroy(new Error("device-ul nu răspunde")), timeout);
    req.on("response", (res) => {
      clearTimeout(timer); // după antete nu mai e limită: imaginile video curg continuu
      resolve(res);
    });
    req.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end(body ?? undefined);
  });
}

const md = (algorithm: string, text: string) => createHash(algorithm).update(text).digest("hex");

/** Răspunsul la cererea de parolă a device-ului (HTTP Basic sau Digest). */
function authorize(challenge: string, method: string, path: string, user: string, password: string): string | null {
  if (/digest/i.test(challenge)) {
    const p: Record<string, string> = {};
    for (const m of challenge.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)) p[m[1].toLowerCase()] = m[2] ?? m[3];
    const algorithm = p.algorithm ?? "MD5";
    const hash = /sha-256/i.test(algorithm) ? "sha256" : "md5";
    const cnonce = randomBytes(8).toString("hex");
    const nc = "00000001";
    const qop = p.qop?.split(",").map((q) => q.trim()).includes("auth") ? "auth" : "";
    let ha1 = md(hash, `${user}:${p.realm}:${password}`);
    if (/-sess$/i.test(algorithm)) ha1 = md(hash, `${ha1}:${p.nonce}:${cnonce}`);
    const ha2 = md(hash, `${method}:${path}`);
    const response = md(hash, qop ? `${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}` : `${ha1}:${p.nonce}:${ha2}`);
    return `Digest username="${user}", realm="${p.realm}", nonce="${p.nonce}", uri="${path}", response="${response}", algorithm=${algorithm}${p.opaque ? `, opaque="${p.opaque}"` : ""}${qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : ""}`;
  }
  return /basic/i.test(challenge) ? `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` : null;
}

/* ───────── cheia de acces ───────── */

const PROBE_MS = 8000;

/** Eroarea conexiunii → motiv pe înțeles (codurile Node vin în engleză: „connect ECONNREFUSED 1.2.3.4:80”). */
function reason(e: unknown, url: URL): string {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const code = (e as { code?: string } | null)?.code ?? "";
  const text = e instanceof Error ? e.message : String(e);
  if (text === "device-ul nu răspunde" || code === "ETIMEDOUT") return `nu răspunde pe portul ${port} în ${PROBE_MS / 1000} s: device oprit, port greșit sau blocat de firewall`;
  if (code === "ECONNREFUSED") return `conexiune refuzată pe portul ${port}: nu e nicio pagină web pe acest port`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `numele „${url.hostname}” nu există (DNS)`;
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return "rețeaua device-ului nu e accesibilă de pe server";
  if (code === "ECONNRESET") return `device-ul a închis conexiunea pe portul ${port}${url.protocol === "http:" ? " (poate pagina e pe https?)" : ""}`;
  if (/ssl|tls|EPROTO/i.test(code + text)) return `eroare TLS pe portul ${port}${url.protocol === "https:" ? " (poate pagina e pe http?)" : ""}`;
  return text;
}

/** Serverul ajunge la pagina device-ului? null = da (orice răspuns HTTP, și 401 / 404), altfel motivul. */
export async function probeDevice(url: string): Promise<string | null> {
  const target = new URL(url);
  try {
    (await ask(target, "GET", { "accept-encoding": "identity" }, null, PROBE_MS)).destroy();
    return null;
  } catch (e) {
    return reason(e, target);
  }
}

/** Verifică dacă serverul ajunge la device și creează cheia. Întoarce adresa de pus în cadru sau motivul pentru care nu se poate. */
export async function openDeviceProxy(input: { userId: string; deviceId: string; sessionHash: string; url: string; probed?: boolean }): Promise<{ url: string } | { unreachable: string }> {
  const target = new URL(input.url);
  if (!input.probed) {
    const failed = await probeDevice(input.url);
    if (failed) return { unreachable: failed };
  }
  const token = randomBytes(24).toString("base64url");
  const coll = await sessions();
  await coll.createIndex({ exp: 1 }, { expireAfterSeconds: 0 });
  await coll.insertOne({ _id: token as never, userId: input.userId, deviceId: input.deviceId, sessionHash: input.sessionHash, link: input.url, base: target.origin, exp: new Date(Date.now() + TTL_MS) });
  return { url: (ORIGIN?.origin ?? "") + PROXY_ROOT + token + target.pathname + target.search };
}

type Owner = { until: number; login: { user: string; password: string } | null } | null;
const owners = new Map<string, Promise<Owner>>();

/** Cel care a deschis pagina mai e logat, activ și are dreptul asupra device-ului? (verificat cel mult o dată la 30 s pe proces) */
async function checkOwner(s: Session): Promise<Owner> {
  const login = await prisma.session.findUnique({ where: { tokenHash: s.sessionHash }, select: { expiresAt: true, userId: true, user: { select: { id: true, role: true, permissions: true, isActive: true } } } });
  if (!login || login.userId !== s.userId || login.expiresAt.getTime() < Date.now() || !login.user.isActive) return null;
  const user = login.user;
  if (!can(user, "devices.view") || !can(user, "devices.open")) return null;
  const device = await prisma.device.findFirst({ where: { AND: [{ id: s.deviceId }, deviceScope(user)] } });
  if (!device || !deviceLinks(device).some((l) => l.url === s.link)) return null;
  const name = can(user, "devices.connect") ? (decryptSecret(device.webUser) ?? "") : "";
  const password = can(user, "devices.connect") ? (decryptSecret(device.webPassword) ?? "") : "";
  return { until: Date.now() + OWNER_TTL_MS, login: name || password ? { user: name, password } : null };
}

async function owner(s: Session): Promise<Owner> {
  let hit = owners.get(s._id);
  const value = hit ? await hit : null;
  if (!value || value.until < Date.now()) {
    if (owners.size > 500) owners.clear();
    hit = checkOwner(s);
    owners.set(s._id, hit);
    hit.catch(() => owners.delete(s._id));
  }
  return hit!;
}

/* ───────── cererile paginii ───────── */

const cors: Record<string, string> = { "Access-Control-Allow-Origin": "null", "Access-Control-Allow-Credentials": "true", Vary: "Origin" };
/** Pe adresa CRM-ului: cadru izolat (origine „null”), cereri din cod cu CORS, fără Referer. */
const sandboxed: Record<string, string> = { ...cors, "Content-Security-Policy": SANDBOX, "Referrer-Policy": "no-referrer" };
/** Pe adresa separată: fără sandbox; Referer-ul (cu cheia) pleacă doar spre aceeași adresă, ca să se poată recupera căile care ies din cheie („/x.asp” calculat în cod). */
const separate: Record<string, string> = { "Referrer-Policy": "same-origin" };

function message(status: number, text: string, headers: Record<string, string> = sandboxed): Response {
  const safe = text.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font:15px system-ui;padding:24px">${safe}</body>`, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * Pe adresa separată, o cale care nu e sub cheie: „/x.asp” (next.config.mjs o trimite ca „/api/dp/__out/x.asp”) sau „/api/dp/x.png” („../x.png” din rădăcina device-ului).
 * Cheia se ia din Referer (pagina device-ului care a cerut-o) și cererea se trimite sub ea. Fără Referer valid: 404, nimic din CRM nu se servește aici.
 */
function recover(req: Request, token: string): Response {
  const here = new URL(req.url);
  const rest = token === "__out" ? here.pathname.replace(/^\/api\/dp\/__out/, "") : here.pathname.slice(PROXY_ROOT.length - 1);
  let from: URL | null = null;
  try {
    from = new URL(req.headers.get("referer") ?? "");
  } catch {}
  const key = from && from.host === ORIGIN?.host ? /^\/api\/dp\/([\w-]{32})(\/|$)/.exec(from.pathname)?.[1] : undefined;
  if (!key) return message(404, "Pagină inexistentă.", separate);
  return new Response(null, { status: 307, headers: { ...separate, Location: `${PROXY_ROOT}${key}${rest || "/"}${here.search}`, "Cache-Control": "no-store" } });
}

const parseStore = (raw: string | undefined): Record<string, string> => {
  try {
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
};

/** Ce salvează scriptul din pagină: cookie scris din JavaScript, localStorage / sessionStorage, „formularul de logare a fost completat”. */
async function save(token: string, text: string): Promise<void> {
  if (text.length > 200_000) return;
  const body = JSON.parse(text) as { k?: string; n?: unknown; v?: unknown };
  const coll = await sessions();
  const filter = { _id: token as never };
  if (body.k === "done") await coll.updateOne(filter, { $set: { done: true } });
  else if (body.k === "local" || body.k === "session") await coll.updateOne(filter, { $set: { [body.k]: JSON.stringify(body.v ?? {}) } });
  else if (body.k === "cookie" && typeof body.n === "string" && body.n.length <= 200) {
    const field = `cookies.${cookieKey(body.n)}`;
    if (typeof body.v === "string") await coll.updateOne(filter, { $set: { [field]: { n: body.n, v: body.v, h: false } } });
    else await coll.updateOne(filter, { $unset: { [field]: "" } });
  }
}

async function keepCookies(token: string, current: Record<string, Cookie>, lines: string[]): Promise<void> {
  const set: Record<string, Cookie> = {};
  const unset: Record<string, ""> = {};
  for (const line of lines) {
    const [pair, ...attrs] = line.split(";");
    const i = pair.indexOf("=");
    if (i < 1) continue;
    const n = pair.slice(0, i).trim();
    const v = pair.slice(i + 1).trim();
    const dead = attrs.some((a) => {
      const m = /^\s*(max-age|expires)\s*=\s*(.*)$/i.exec(a);
      return !!m && (m[1].toLowerCase() === "max-age" ? Number(m[2]) <= 0 : Date.parse(m[2]) < Date.now());
    });
    const key = cookieKey(n);
    if (dead) {
      delete current[key];
      delete set[`cookies.${key}`];
      unset[`cookies.${key}`] = "";
    } else {
      current[key] = { n, v, h: attrs.some((a) => /^\s*httponly\s*$/i.test(a)) };
      delete unset[`cookies.${key}`];
      set[`cookies.${key}`] = current[key];
    }
  }
  const update: Document = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  if (Object.keys(update).length) await (await sessions()).updateOne({ _id: token as never }, update);
}

/** Antetele cererii care nu ajung la device: cele ale CRM-ului (cookie!), ale conexiunii și ale serverelor din față. */
const DROP = /^(host|connection|keep-alive|cookie|origin|referer|accept-encoding|content-length|transfer-encoding|upgrade|te|trailer|expect|forwarded|via|x-real-ip|x-nonce|if-modified-since|if-none-match|(x-forwarded|x-vercel|x-middleware|x-invoke|next|proxy|sec|cf)-.*)$/i;

async function readAll(stream: IncomingMessage, first: Buffer[]): Promise<Buffer> {
  for await (const chunk of stream) first.push(chunk as Buffer);
  return Buffer.concat(first);
}

/** Ce a mers prost într-o cerere a paginii (ultimele 30 pe sesiune): scriptul din pagină îl cere prin „/__dp” și CRM-ul îl arată sub cadru. */
function logIssue(token: string, line: string): void {
  void sessions()
    .then((c) => c.updateOne({ _id: token as never }, { $push: { log: { $each: [line.slice(0, 250)], $slice: -30 } } } as Document))
    .catch(() => {});
}

const preflights = new Set<string>();

/** Orice eroare neprevăzută iese ca răspuns cu antetele CORS (altfel pagina vede doar „cerere eșuată”, fără cod). */
export async function proxyDeviceRequest(req: Request, token: string): Promise<Response> {
  try {
    return await handleDeviceRequest(req, token);
  } catch (e) {
    console.error("[device-proxy]", e);
    const text = e instanceof Error ? e.message : String(e);
    if (/^[\w-]{32}$/.test(token)) logIssue(token, `${req.method} ${new URL(req.url).pathname.slice(PROXY_ROOT.length + 32)} → eroare în CRM: ${text}`);
    return message(500, `Eroare în serverul CRM: ${text}`);
  }
}

async function handleDeviceRequest(req: Request, token: string): Promise<Response> {
  if (req.method === "OPTIONS") {
    // verificarea prealabilă a browserului (cereri cu antete proprii): apare în diagnostic, o dată pe adresă
    const asked = req.headers.get("access-control-request-headers");
    const key = `${token} ${new URL(req.url).pathname}`;
    if (/^[\w-]{32}$/.test(token) && !preflights.has(key)) {
      if (preflights.size > 2000) preflights.clear();
      preflights.add(key);
      logIssue(token, `OPTIONS ${new URL(req.url).pathname.slice(PROXY_ROOT.length + 32)}: verificare CORS, antete ${asked ?? "-"}, metoda ${req.headers.get("access-control-request-method") ?? "-"}`);
    }
    return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE", "Access-Control-Allow-Headers": req.headers.get("access-control-request-headers") ?? "*", "Access-Control-Max-Age": "600" } });
  }
  // o cerere spre CRM venită din pagina unui device (next.config.mjs): respinsă, ca pagina device-ului să nu poată folosi sesiunea CRM-ului
  if (token === "__deny") return message(403, "Cerere respinsă: pagina unui device nu poate trimite cereri către CRM.");
  const iso = onProxyOrigin(req);
  const base = iso ? separate : sandboxed;
  const expired = () => message(410, "Sesiunea paginii a expirat. Apasă „Reîncarcă” în CRM.", base);
  if (!/^[\w-]{32}$/.test(token)) return iso ? recover(req, token) : expired();
  const s = (await (await sessions()).findOne({ _id: token as never })) as unknown as Session | null;
  if (!s || s.exp.getTime() < Date.now()) return expired();
  const who = await owner(s);
  if (!who) return expired();

  // deschisă din butoanele CRM-ului pe toată pagina („Pagină întreagă”, „Filă nouă”): formularul de logare se completează din nou.
  // Navigările făcute de pagina device-ului nu vin de pe adresa CRM-ului (cadru izolat: „cross-site”; adresă separată: „same-origin”), deci o parolă greșită nu se trimite în buclă.
  const site = req.headers.get("sec-fetch-site");
  if (s.done && req.method === "GET" && req.headers.get("sec-fetch-dest") === "document" && (iso ? site !== "same-origin" : site === "same-origin")) {
    s.done = false;
    await (await sessions()).updateOne({ _id: token as never }, { $unset: { done: "" } });
  }

  const prefix = PROXY_ROOT + token;
  const here = new URL(req.url);
  const path = here.pathname.slice(prefix.length) || "/";
  let body: Buffer | null = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (Number(req.headers.get("content-length")) > MAX_BODY) return message(413, "Cererea e prea mare.", base);
    body = Buffer.from(await req.arrayBuffer());
  }
  if (path === "/__dp") {
    if (req.method === "GET") return new Response(JSON.stringify({ log: s.log ?? [] }), { headers: { ...base, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    if (req.method === "POST" && body) await save(token, body.toString("utf8")).catch(() => {});
    return new Response(null, { status: 204, headers: base });
  }

  // calea se lipește de adresa device-ului ca text: „//alt-host” rămâne o cale, nu schimbă serverul
  const target = new URL(s.base + path + here.search);
  if (target.origin !== s.base) return message(400, "Adresă nepermisă.", base);
  const cookies = s.cookies ?? {};
  const headers: OutgoingHttpHeaders = {};
  req.headers.forEach((v, k) => {
    if (!DROP.test(k)) headers[k] = v;
  });
  headers["accept-encoding"] = "identity";
  headers.referer = `${s.base}/`;
  if (req.headers.has("origin")) headers.origin = s.base;
  const jar = Object.values(cookies).map((c) => `${c.n}=${c.v}`).join("; ");
  if (jar) headers.cookie = jar;
  if (body) headers["content-length"] = body.length;

  let res: IncomingMessage;
  const started = Date.now();
  try {
    res = await ask(target, req.method, headers, body);
    const challenge = res.headers["www-authenticate"];
    if (res.statusCode === 401 && challenge && who.login && !headers.authorization) {
      const answer = authorize(challenge, req.method, target.pathname + target.search, who.login.user, who.login.password);
      if (answer) {
        res.destroy();
        res = await ask(target, req.method, { ...headers, authorization: answer }, body);
      }
    }
  } catch (e) {
    logIssue(token, `${req.method} ${path}: ${e instanceof Error ? e.message : e} (${Date.now() - started} ms)`);
    return message(502, `Serverul CRM nu poate ajunge la device: ${e instanceof Error ? e.message : e}`, base);
  }
  req.signal.addEventListener("abort", () => res.destroy());
  res.on("close", () => {
    if (!res.complete && !req.signal.aborted) logIssue(token, `${req.method} ${path}: răspuns întrerupt de device`);
  });
  if ((res.statusCode ?? 0) >= 400) logIssue(token, `${req.method} ${path}: ${res.statusCode} de la device`);
  // cererile din cod (XHR / fetch): ce a răspuns device-ul, ca să se vadă în diagnostic de ce le respinge browserul
  else if (req.headers.has("origin"))
    logIssue(token, `${req.method} ${path}: ${res.statusCode} ${res.headers["content-type"] ?? "fără tip"}, ${res.headers["content-length"] ?? "?"} B${res.headers["content-encoding"] ? `, ${res.headers["content-encoding"]}` : ""}${res.headers["transfer-encoding"] ? `, ${res.headers["transfer-encoding"]}` : ""}`);
  else if (Date.now() - started > 4000) logIssue(token, `${req.method} ${path}: lent, ${Date.now() - started} ms până la răspuns`);

  const setCookie = res.headers["set-cookie"];
  if (setCookie) await keepCookies(token, cookies, setCookie);

  const status = res.statusCode && res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
  const out = new Headers(base);
  const copy = (name: string) => {
    const v = res.headers[name];
    if (typeof v === "string") out.set(name, v);
  };
  ["content-type", "content-disposition", "www-authenticate", "cache-control"].forEach(copy);

  /** O trimitere spre device (și http → https pe același device) rămâne în proxy. */
  const redirect = async (value: string) => {
    const next = new URL(value, target);
    if (next.hostname !== target.hostname || !/^https?:$/.test(next.protocol)) return value;
    if (next.origin !== s.base) await (await sessions()).updateOne({ _id: token as never }, { $set: { base: next.origin } });
    return prefix + next.pathname + next.search + next.hash;
  };
  if (res.headers.location) out.set("location", await redirect(res.headers.location));
  const refresh = /^(\s*\d+\s*[;,]\s*url\s*=\s*)(.+)$/i.exec(String(res.headers.refresh ?? ""));
  if (refresh) out.set("refresh", refresh[1] + (await redirect(refresh[2])));
  else copy("refresh");

  if (req.method === "HEAD" || status === 204 || status === 304) {
    res.destroy();
    return new Response(null, { status, headers: out });
  }

  const type = String(res.headers["content-type"] ?? "").toLowerCase();
  const kind = /html/.test(type) || (!type && /(\/|\.html?)$/i.test(target.pathname)) ? "html" : /text\/css/.test(type) || (!type && /\.css$/i.test(target.pathname)) ? "css" : /javascript|ecmascript/.test(type) || (!type && /\.js$/i.test(target.pathname)) ? "js" : null;
  const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();

  if (!kind || status === 206 || Number(res.headers["content-length"]) > MAX_REWRITE) {
    ["content-length", "content-encoding", "content-range", "accept-ranges", "etag", "last-modified"].forEach(copy);
    return new Response(Readable.toWeb(res) as unknown as ReadableStream, { status, headers: out });
  }

  let data: Buffer;
  try {
    data = await readAll(res, []);
    if (encoding.includes("gzip")) data = gunzipSync(data, { maxOutputLength: MAX_REWRITE });
    else if (encoding.includes("br")) data = brotliDecompressSync(data, { maxOutputLength: MAX_REWRITE });
    else if (encoding.includes("deflate")) data = inflateSync(data, { maxOutputLength: MAX_REWRITE });
  } catch (e) {
    return message(502, `Răspunsul device-ului nu s-a putut citi: ${e instanceof Error ? e.message : e}`, base);
  }
  // latin1 păstrează fiecare octet: rescriem doar părți ASCII, iar codarea paginii (UTF-8, Windows-1251…) rămâne neatinsă
  const text = data.toString("latin1");
  const host = target.host;
  let result: string;
  if (kind === "css") result = rewriteCss(text, host, prefix, target.pathname);
  else if (kind === "js") result = iso ? scopeJs(rewriteJs(text)) : rewriteJs(text);
  else {
    const visible = Object.fromEntries(Object.values(cookies).filter((c) => !c.h).map((c) => [c.n, c.v]));
    const back = `${iso ? env.appUrl.replace(/\/$/, "") : ""}/devices/web/${s.deviceId}`;
    const script = shimScript({ prefix, host, cookies: visible, local: parseStore(s.local), session: parseStore(s.session), login: s.done ? null : who.login, back, iso });
    // redirectul scris cu o adresă completă a device-ului în pagină
    result = rewriteHtml(text, host, prefix, script, { path: target.pathname, scope: iso }).replaceAll(`"${s.base}/`, `"${prefix}/`).replaceAll(`'${s.base}/`, `'${prefix}/`);
    out.set("cache-control", "private, no-store");
    if (!type) out.set("content-type", "text/html");
  }
  return new Response(new Uint8Array(Buffer.from(result, "latin1")), { status, headers: out });
}
