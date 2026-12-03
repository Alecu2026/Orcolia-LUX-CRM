/**
 * Device-uri — cod partajat server + browser: câmpurile (cu antetele din fișierul Excel al stațiilor), maparea rândurilor lipite / importate și linkurile spre pagina de gestionare.
 * Fără importuri, ca să poată fi folosit oriunde (și testat direct cu node).
 */

export type DeviceGroup = "Identificare" | "Conectare" | "Rețea" | "VPN" | "Locație și companie" | "Contact" | "Email Trade" | "SIM și echipament";

export type DeviceTextKey =
  | "name" | "ip" | "plc" | "ipApnScada" | "wireguardIp" | "lan2Ip" | "webUrl"
  | "vpnServer" | "location" | "review" | "company" | "energyDistributor"
  | "email" | "phone" | "tradeEmail"
  | "rebootNoPing" | "simNumber" | "simSn" | "adfModule" | "connectedDevices" | "esp32Mac" | "notes";

export type DeviceSecretKey = "webUser" | "webPassword" | "vpnUser" | "vpnPassword" | "tradeEmailPassword";

export type DeviceField = {
  key: DeviceTextKey;
  label: string;
  /** Antetul din fișierul Excel (folosit și la export, ca fișierul să se poată reimporta). */
  header: string;
  group: DeviceGroup;
  width: number;
  /** Ascunsă implicit în tabel (se afișează din „Coloane”). */
  hidden?: boolean;
  mono?: boolean;
  type?: "text" | "email" | "tel";
  max?: number;
  /** Alte antete recunoscute la import (normalizate: litere mici, fără diacritice și semne). */
  aliases?: string[];
};

export const DEVICE_FIELDS: DeviceField[] = [
  { key: "name", label: "Nume", header: "Station", group: "Identificare", width: 130, aliases: ["nume", "name", "device", "statie"] },
  { key: "ip", label: "IP", header: "IP", group: "Rețea", width: 105, mono: true, aliases: ["ipaddress", "adresaip", "ipadresa"] },
  { key: "plc", label: "PLC", header: "PLC", group: "Rețea", width: 80, hidden: true },
  { key: "ipApnScada", label: "IP APN SCADA", header: "IP APN SCADA", group: "Rețea", width: 110, mono: true },
  { key: "wireguardIp", label: "Wireguard IP", header: "Wireguard IP", group: "Rețea", width: 105, mono: true, aliases: ["wireguard"] },
  { key: "lan2Ip", label: "LAN2 IP Static DEV", header: "LAN2 IP Static DEV", group: "Rețea", width: 120, mono: true, hidden: true },
  { key: "webUrl", label: "Pagină gestionare (URL)", header: "Pagina gestionare", group: "Conectare", width: 170, mono: true, max: 500, aliases: ["url", "link", "adresaweb"] },
  { key: "vpnServer", label: "VPN Server", header: "VPN Server", group: "VPN", width: 120, hidden: true },
  { key: "location", label: "Locație", header: "Locatie", group: "Locație și companie", width: 200, max: 500, aliases: ["location"] },
  { key: "review", label: "Revizie stații", header: "Revizie Statii", group: "Locație și companie", width: 160, max: 500, aliases: ["revizie", "status"] },
  { key: "company", label: "Compania", header: "Compania", group: "Locație și companie", width: 160, aliases: ["companie", "company"] },
  { key: "energyDistributor", label: "Distribuitor energie", header: "Energy Distribution", group: "Locație și companie", width: 120, aliases: ["distribuitor"] },
  { key: "email", label: "Email", header: "Email", group: "Contact", width: 160, type: "email" },
  { key: "phone", label: "Telefon", header: "Telefon", group: "Contact", width: 105, type: "tel", aliases: ["phone", "tel"] },
  { key: "tradeEmail", label: "Email Trade", header: "Email Trade", group: "Email Trade", width: 160, type: "email", hidden: true },
  { key: "rebootNoPing", label: "Reboot dacă nu răspunde ping 8.8.8.8", header: "Reboot if != ping 8.8.8.8", group: "SIM și echipament", width: 140, hidden: true },
  { key: "simNumber", label: "SIM CARD Number", header: "SIM CARD Number", group: "SIM și echipament", width: 140, mono: true, hidden: true },
  { key: "simSn", label: "Updated SIM SN", header: "Updated SIM SN", group: "SIM și echipament", width: 140, mono: true, hidden: true },
  { key: "adfModule", label: "ADF Module", header: "ADF Module", group: "SIM și echipament", width: 100, hidden: true },
  { key: "connectedDevices", label: "Apărute la conexiune", header: "Aparute La conexiune", group: "SIM și echipament", width: 150, hidden: true, max: 1000 },
  { key: "esp32Mac", label: "ESP32 MAC", header: "ESP32 MAC", group: "SIM și echipament", width: 125, mono: true, hidden: true },
  { key: "notes", label: "Notițe", header: "Notite", group: "Identificare", width: 220, hidden: true, max: 4000, aliases: ["note"] },
];

export const DEVICE_GROUPS: DeviceGroup[] = ["Conectare", "Identificare", "Rețea", "VPN", "Locație și companie", "Contact", "Email Trade", "SIM și echipament"];

export const DEVICE_MAX_TEXT = 200;
export const DEVICE_MAX_ROWS = 2000;
export const DEVICE_MAX_EXTRA = 30;

/** Rândul trimis în browser. Parolele nu sunt aici: doar dacă există. `webUser` și `vpnUser` vin doar celor cu „Parole și date VPN”. */
export type DeviceRow = Record<Exclude<DeviceTextKey, "name">, string | null> & {
  id: string;
  name: string;
  seq: number | null;
  webUser: string | null;
  hasWebUser: boolean;
  hasWebPassword: boolean;
  vpnUser: string | null;
  hasVpnUser: boolean;
  hasVpnPassword: boolean;
  hasTradePassword: boolean;
  emailCreated: boolean;
  locationColor: string | null;
  color: string | null;
  extra: Record<string, string>;
  projectId: string | null;
  userId: string | null;
  accessUserIds: string[];
};

/** Un device de creat / importat. `projectName` / `userName` se potrivesc pe server cu proiectele și utilizatorii existenți. */
export type DeviceInput = Partial<Record<DeviceTextKey | DeviceSecretKey, string>> & {
  seq?: number;
  emailCreated?: boolean;
  locationColor?: string;
  extra?: Record<string, string>;
  projectName?: string;
  userName?: string;
};

export type DevicePatch = Partial<Record<DeviceTextKey | DeviceSecretKey, string>> & {
  emailCreated?: boolean;
  color?: string | null;
  locationColor?: string | null;
  extra?: Record<string, string>;
  projectId?: string | null;
  userId?: string | null;
  accessUserIds?: string[];
};

// ── Alte câmpuri ────────────────────────────────────────────────────

/** În baza de date „extra” stă ca listă de perechi [antet, valoare]: un antet cu puncte (ex. o adresă IP) nu e un nume de câmp bun în MongoDB. */
export const packExtra = (e: Record<string, string>): [string, string][] => Object.entries(e);
export function unpackExtra(v: unknown): Record<string, string> {
  const pairs = Array.isArray(v) ? v.filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string") : [];
  return Object.fromEntries(pairs);
}

// ── Linkuri spre pagina de gestionare ───────────────────────────────

/** Adresă sau URL → link http(s) sigur; orice altceva (alt protocol, text cu spații) → null. */
export function safeDeviceUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().replace(/^(\d{1,3}(?:\.\d{1,3}){3})\/\d{1,2}$/, "$1");
  if (!v || /\s/.test(v)) return null;
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `http://${v}`;
  try {
    const u = new URL(full);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** Toate adresele pe care se poate deschide device-ul; prima e cea implicită (URL-ul propriu, apoi IP, Wireguard, APN, LAN2). */
export function deviceLinks(d: Pick<DeviceRow, "webUrl" | "ip" | "wireguardIp" | "ipApnScada" | "lan2Ip">): { label: string; url: string; raw: string }[] {
  const out: { label: string; url: string; raw: string }[] = [];
  for (const [label, raw] of [["Pagina de gestionare", d.webUrl], ["IP", d.ip], ["Wireguard", d.wireguardIp], ["APN SCADA", d.ipApnScada], ["LAN2", d.lan2Ip]] as const) {
    const url = safeDeviceUrl(raw);
    if (url && !out.some((o) => o.url === url)) out.push({ label, url, raw: raw!.trim() });
  }
  return out;
}

// ── Import / lipire din Excel ───────────────────────────────────────

export const normHeader = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");

type Target = DeviceTextKey | DeviceSecretKey | "seq" | "vpnUserPass" | "emailCreated" | "projectName" | "userName";

const HEADER_MAP: Map<string, Target> = (() => {
  const m = new Map<string, Target>();
  for (const f of DEVICE_FIELDS) for (const a of [f.header, f.label, ...(f.aliases ?? [])]) m.set(normHeader(a), f.key);
  const more: [Target, string[]][] = [
    ["seq", ["id"]],
    ["webUser", ["webuser", "utilizatorweb", "utilizatorpagina", "username"]],
    ["webPassword", ["webpassword", "parolaweb", "parolapagina", "password", "parola"]],
    ["vpnUserPass", ["vpnuserpass"]],
    ["vpnUser", ["vpnuser", "utilizatorvpn"]],
    ["vpnPassword", ["vpnpassword", "vpnpass", "parolavpn"]],
    ["tradeEmailPassword", ["passwordemail", "parolaemail", "emailpassword"]],
    ["emailCreated", ["emailcreat"]],
    ["projectName", ["proiect", "project"]],
    ["userName", ["utilizator", "user"]],
  ];
  for (const [t, list] of more) for (const a of list) m.set(a, t);
  return m;
})();

const YES = new Set(["da", "yes", "true", "1", "x", "ok"]);
/** Coloanele pentru text lipit fără antet. */
const NO_HEADER: Target[] = ["name", "ip", "email", "phone", "location", "company"];

export type MappedDevices = { rows: DeviceInput[]; extraHeaders: string[]; hasHeader: boolean };

/**
 * Tabel (primul rând = antet, dacă se recunoaște) → device-uri. Coloanele necunoscute cu valori se păstrează în `extra`. Rândurile goale se sar.
 * `colorAt(rând, coloană)` — culoarea de fundal a celulei din Excel (se păstrează la „Locație”).
 */
export function mapDeviceTable(table: string[][], colorAt?: (row: number, col: number) => string | undefined): MappedDevices {
  if (!table.length) return { rows: [], extraHeaders: [], hasHeader: false };
  const head = table[0].map((h) => String(h ?? "").trim());
  const known = head.map((h) => HEADER_MAP.get(normHeader(h)));
  const hits = known.filter(Boolean).length;
  const hasHeader = hits >= 2 || (hits === 1 && head.length === 1);
  const targets: (Target | undefined)[] = hasHeader ? known : NO_HEADER;
  const extra = new Set<string>();
  const rows: DeviceInput[] = [];

  for (let r = hasHeader ? 1 : 0; r < table.length; r++) {
    const d: DeviceInput = {};
    table[r].forEach((cell, c) => {
      const v = String(cell ?? "").trim();
      if (!v) return;
      const t = targets[c];
      if (!t) {
        const h = hasHeader ? head[c] : "";
        if (h) {
          (d.extra ??= {})[h] = v;
          extra.add(h);
        }
        return;
      }
      if (t === "seq") {
        if (/^\d{1,9}$/.test(v)) d.seq = Number(v);
        return;
      }
      if (t === "emailCreated") {
        d.emailCreated = YES.has(v.toLowerCase());
        return;
      }
      if (t === "vpnUserPass") {
        // „utilizator / parolă”; o singură valoare = utilizatorul și parola sunt identice (antetul „VPN User/pass”)
        const i = v.indexOf("/");
        d.vpnUser = (i < 0 ? v : v.slice(0, i)).trim();
        d.vpnPassword = (i < 0 ? v : v.slice(i + 1)).trim();
        return;
      }
      d[t] = v;
      if (t === "location") {
        const color = colorAt?.(r, c);
        if (color) d.locationColor = color;
      }
    });
    if (!d.name) d.name = d.ip ?? d.location;
    if (d.name) rows.push(d);
  }
  return { rows, extraHeaders: [...extra], hasHeader };
}

/** Text lipit (din Excel: coloane cu Tab; scris de mână: „;” sau „,”) → tabel. */
export function parsePastedTable(text: string): string[][] {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = lines.some((l) => l.includes("\t")) ? "\t" : lines[0].includes(";") ? ";" : ",";
  return lines.map((l) => l.split(delim).map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
}
