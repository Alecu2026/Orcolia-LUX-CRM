/**
 * Client minimal ThingsBoard (SCADA), DOAR CITIRE (fără importuri de Next: îl pot rula și scripturile de verificare).
 * Credențialele vin DOAR din mediu: SCADA_URL / SCADA_USER / SCADA_PASS (fără valori implicite: fără ele nu pleacă nicio cerere).
 * Jetonul JWT se ține în memorie și se reînnoiește singur (înainte de expirare sau după un 401). Folosește un cont cu drepturi de CITIRE.
 *
 * Singurele apeluri permise sunt: autentificarea, interogarea de entități (POST, dar e o interogare, nu modifică nimic), citirea seriilor de timp și a atributelor (GET).
 * Orice altceva — PUT / DELETE, scriere de atribute sau de telemetrie, creare / ștergere de dispozitive — e refuzat ÎNAINTE să plece vreo cerere.
 */
const g = globalThis as unknown as { __scadaTok?: { token: string; exp: number; pending?: Promise<string> } };

export const scadaConfigured = (): boolean => !!(process.env.SCADA_URL?.trim() && process.env.SCADA_USER && process.env.SCADA_PASS);

const baseUrl = (): string => {
  const u = process.env.SCADA_URL?.trim();
  if (!u) throw new Error("SCADA_URL lipsește din mediu (ex. SCADA_URL=https://accahul.md): nu pornesc nicio cerere către SCADA.");
  return u.replace(/\/$/, "");
};

function jwtExp(token: string): number {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp?: number };
    return (p.exp ?? 0) * 1000;
  } catch {
    return 0;
  }
}

async function login(): Promise<string> {
  const user = process.env.SCADA_USER, pass = process.env.SCADA_PASS;
  if (!user || !pass) throw new Error("SCADA_USER / SCADA_PASS lipsesc din mediu.");
  const res = await fetch(`${baseUrl()}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: pass }), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`SCADA login: HTTP ${res.status}`);
  const j = (await res.json()) as { token?: string };
  if (!j.token) throw new Error("SCADA login: fără token");
  return j.token;
}

async function token(force = false): Promise<string> {
  const c = g.__scadaTok;
  if (!force && c && c.exp - Date.now() > 120_000) return c.token;
  if (c?.pending) return c.pending;
  const pending = login().then((t) => {
    g.__scadaTok = { token: t, exp: jwtExp(t) || Date.now() + 3_000_000 };
    return t;
  });
  g.__scadaTok = { token: c?.token ?? "", exp: 0, pending };
  try {
    return await pending;
  } catch (e) {
    g.__scadaTok = undefined;
    throw e;
  }
}

const ALLOWED: { method: string; path: RegExp }[] = [
  { method: "POST", path: /^\/api\/auth\/login$/ },
  { method: "POST", path: /^\/api\/entitiesQuery\/find$/ },
  { method: "GET", path: /^\/api\/plugins\/telemetry\/DEVICE\/[0-9a-f-]{36}\/values\/timeseries\?[^#]*$/ },
  { method: "GET", path: /^\/api\/plugins\/telemetry\/DEVICE\/[0-9a-f-]{36}\/values\/attributes\/(SERVER|SHARED|CLIENT)_SCOPE$/ },
];
/** Verifică (fără rețea) dacă o cerere e permisă: doar citire. Exportat ca să se poată testa. */
export const isAllowedRequest = (method: string, path: string): boolean => ALLOWED.some((a) => a.method === method.toUpperCase() && a.path.test(path));

async function request<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 60_000): Promise<T> {
  if (!isAllowedRequest(method, path)) throw new Error(`SCADA: cerere refuzată (${method} ${path.split("?")[0]}): doar citire.`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await token(attempt > 0);
    const res = await fetch(`${baseUrl()}${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Authorization": `Bearer ${t}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 && attempt === 0) continue; // jetonul a expirat: se reînnoiește o dată
    if (!res.ok) throw new Error(`SCADA ${method} ${path.split("?")[0]}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }
  throw new Error("SCADA: autentificarea a eșuat.");
}

export type TbLatest = { ts: number; value: string | number | boolean | null };
export type TbEntity = { id: string; name: string; latest: Record<string, TbLatest | undefined> };
export type TbKey = { type: "SERVER_ATTRIBUTE" | "TIME_SERIES"; key: string };

type QueryRes = { data: { entityId: { id: string }; latest?: Record<string, Record<string, TbLatest>> }[]; hasNext: boolean; totalElements: number };

/**
 * Dispozitivele de un tip (pe pagini de 1000), cu ultimele valori ale cheilor cerute (atribute de server și telemetrie). Cheile de pe cele două categorii nu se amestecă:
 * `latest` le are pe toate la un loc, după nume (telemetria câștigă dacă același nume există și ca atribut).
 */
export async function* queryDevices(deviceTypes: string[], keys: readonly TbKey[]): AsyncGenerator<TbEntity[]> {
  for (let page = 0; page < 100; page++) {
    const r = await request<QueryRes>("POST", "/api/entitiesQuery/find", {
      entityFilter: { type: "deviceType", resolveMultiple: true, deviceTypes, deviceNameFilter: "" },
      pageLink: { pageSize: 1000, page, sortOrder: { key: { type: "ENTITY_FIELD", key: "name" }, direction: "ASC" } },
      entityFields: [{ type: "ENTITY_FIELD", key: "name" }],
      latestValues: keys,
    }, 120_000);
    yield r.data.map((e) => {
      const latest: Record<string, TbLatest | undefined> = {};
      for (const cat of ["SERVER_ATTRIBUTE", "TIME_SERIES"]) for (const [k, v] of Object.entries(e.latest?.[cat] ?? {})) if (v && v.value !== "" && v.value != null) latest[k] = v;
      return { id: e.entityId.id, name: String(e.latest?.ENTITY_FIELD?.name?.value ?? ""), latest };
    });
    if (!r.hasNext) return;
  }
}

/** O pagină din ISTORICUL unei serii de timp, de la cele mai vechi la cele mai noi (ex. `images`: toate pozele unui contor). Doar citire. */
export async function timeseriesPage(deviceId: string, key: string, startTs: number, endTs: number, limit: number): Promise<TbLatest[]> {
  if (!/^[0-9a-f-]{36}$/.test(deviceId) || !/^[A-Za-z0-9_]{1,64}$/.test(key)) throw new Error("SCADA: id / cheie invalidă.");
  if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || !(limit >= 1 && limit <= 100)) throw new Error("SCADA: interval invalid.");
  const r = await request<Record<string, TbLatest[] | undefined>>("GET", `/api/plugins/telemetry/DEVICE/${deviceId}/values/timeseries?keys=${key}&startTs=${Math.floor(startTs)}&endTs=${Math.floor(endTs)}&limit=${Math.floor(limit)}&agg=NONE&orderBy=ASC`, undefined, 300_000);
  return (r[key] ?? []).filter((v) => v && v.value != null && v.value !== "");
}

/** Ultima valoare a unei serii de timp (ex. `images`: poza, ca data URL); null dacă nu există. */
export async function latestTimeseries(deviceId: string, key: string): Promise<TbLatest | null> {
  if (!/^[0-9a-f-]{36}$/.test(deviceId) || !/^[A-Za-z0-9_]{1,64}$/.test(key)) throw new Error("SCADA: id / cheie invalidă.");
  const r = await request<Record<string, TbLatest[] | undefined>>("GET", `/api/plugins/telemetry/DEVICE/${deviceId}/values/timeseries?keys=${key}`, undefined, 180_000);
  const v = r[key]?.[0];
  return v && v.value != null && v.value !== "" ? v : null;
}
