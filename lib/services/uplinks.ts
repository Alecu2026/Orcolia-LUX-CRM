import "server-only";
import { createHash } from "node:crypto";
import type { Document } from "mongodb";
import type { IntegrationMsg } from "../integration";
import { col } from "../mongo-raw";

/**
 * Evidența uplink-urilor pe CANALE: același uplink poate veni și prin MQTT (JSON-ul ChirpStack trimis de Node-RED), și prin HTTP (integrarea HTTP a ChirpStack, direct către API).
 * Un uplink se recunoaște după devEUI + fCnt + fPort + o amprentă a payload-ului (\`data\`): identic pe ambele canale. Pentru fiecare se ține când a venit pe fiecare canal (\`integration_uplinks\`,
 * șterse după 7 zile), ca să se vadă dacă un canal pierde mesaje: cele primite doar pe MQTT lipsesc de pe HTTP, cele primite doar pe HTTP lipsesc de pe MQTT.
 * Un uplink primit a doua oară (pe celălalt canal sau reîncercat) se SALVEAZĂ în evidență, dar NU se mai prelucrează: contoarele, citirile și statisticile antenelor nu se numără dublu.
 */
export const UPLINKS = process.env.INTEGRATION_UPLINKS_COLLECTION || "integration_uplinks";
const KEEP_DAYS = 7;
/** mesajele mai noi de atât nu se numără în comparație: pot fi încă în drum pe celălalt canal */
export const SETTLE_MS = 10 * 60_000;

export type Channel = "mqtt" | "http";
export const channelOf = (v: unknown): Channel | null => (v === "mqtt" || v === "http" ? v : null);

export type UplinkTrack = { key: string; ch: Channel; eui: string; name: string; fcnt: number; fport: string; t: number };

/** Evidența unui uplink: null dacă mesajul nu e un uplink (nu are devEUI și fCnt). */
export function trackOf(msg: IntegrationMsg, raw: unknown, channel: Channel | null): UplinkTrack | null {
  if (!msg.eui || msg.fcnt === null || msg.fcnt === undefined) return null;
  const data = typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>).data === "string" ? ((raw as Record<string, unknown>).data as string) : "";
  const fport = msg.tel.fPort?.v ?? "";
  const key = `${msg.eui}:${msg.fcnt}:${fport}:${createHash("sha1").update(data).digest("hex").slice(0, 8)}`;
  const t = Math.max(0, ...Object.values(msg.tel).map((x) => x.t));
  return { key, ch: channel ?? msg.via ?? "mqtt", eui: msg.eui, name: msg.nameKey ?? msg.eui, fcnt: msg.fcnt, fport, t };
}

/** Care dintre chei au mai fost primite (pe orice canal). */
export async function existingUplinks(keys: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!keys.length) return out;
  const coll = await col<Document>(UPLINKS);
  for (let i = 0; i < keys.length; i += 1000) for (const d of await coll.find({ _id: { $in: keys.slice(i, i + 1000) } as never }, { projection: { _id: 1 } }).toArray()) out.add(String(d._id));
  return out;
}

let indexed = false;
/** Pune în evidență uplink-urile primite: pe fiecare canal se ține PRIMA dată când a venit (\`ch.mqtt\` / \`ch.http\`). Aruncă dacă scrierea eșuează (⇒ expeditorul reîncearcă; e idempotent). */
export async function trackUplinks(items: UplinkTrack[], now: number): Promise<void> {
  if (!items.length) return;
  const coll = await col<Document>(UPLINKS);
  if (!indexed) {
    await Promise.all([coll.createIndex({ t: 1 }), coll.createIndex({ exp: 1 }, { expireAfterSeconds: 0 })]);
    indexed = true;
  }
  const exp = new Date(now + KEEP_DAYS * 86_400_000);
  await coll.bulkWrite(
    items.map((u) => ({
      updateOne: {
        filter: { _id: u.key as never },
        update: { $setOnInsert: { eui: u.eui, name: u.name, fcnt: u.fcnt, fport: u.fport, t: u.t || now, exp }, $min: { [`ch.${u.ch}`]: now } },
        upsert: true,
      },
    })) as never,
    { ordered: false, writeConcern: { w: 1, j: true } },
  );
}

export type ChannelReport = {
  hours: number;
  /** momentul ultimei resetări a comparației (ms): se numără doar uplink-urile de atunci încolo; null = niciodată resetată */
  resetAt: number | null;
  /** uplink-uri distincte în perioadă (fără ultimele 10 minute) */
  total: number;
  both: number;
  onlyMqtt: number;
  onlyHttp: number;
  /** ce parte din toate uplink-urile a primit canalul (%), null fără date */
  mqttPct: number | null;
  httpPct: number | null;
  lastMqtt: number | null;
  lastHttp: number | null;
  /** contoarele cu cele mai multe diferențe */
  byDevice: { name: string; onlyMqtt: number; onlyHttp: number }[];
  /** ultimele uplink-uri care au venit pe un singur canal */
  recent: { name: string; fcnt: number; t: number; missing: Channel }[];
};

const cache = new Map<number, { at: number; v: ChannelReport }>();
/** colecția cu mici repere ale integrării; aici ține „resetarea comparației canalelor” (_id `channels_reset`) */
const META = process.env.INTEGRATION_META_COLLECTION || "integration_meta";
const RESET_ID = "channels_reset";

async function resetAtOf(): Promise<number | null> {
  const d = await (await col<Document>(META)).findOne({ _id: RESET_ID as never }, { projection: { at: 1 } });
  return typeof d?.at === "number" ? d.at : null;
}

/**
 * Resetează comparația canalelor: de acum încolo se numără doar uplink-urile primite după acest moment (ex. după ce un canal a fost pornit abia acum, ca perioada în care lipsea să nu apară ca „pierdut”).
 * Nu șterge nimic: uplink-urile rămân în evidență (deduplicarea merge mai departe), doar comparația pleacă de la zero.
 */
export async function resetChannelReport(now: number = Date.now()): Promise<number> {
  await (await col<Document>(META)).updateOne({ _id: RESET_ID as never }, { $set: { at: now } }, { upsert: true });
  cache.clear();
  return now;
}
const has = (f: string) => ({ $cond: [{ $ifNull: [`$ch.${f}`, false] }, 1, 0] });

/** Comparația canalelor pe ultimele `hours` ore. Reținută 5 s. */
export async function channelReport(hours: number): Promise<ChannelReport> {
  const h = [1, 6, 24, 168].includes(hours) ? hours : 24;
  const hit = cache.get(h);
  if (hit && Date.now() - hit.at < 5000) return hit.v;
  const now = Date.now(), resetAt = await resetAtOf(), since = Math.max(now - h * 3_600_000, resetAt ?? 0), until = now - SETTLE_MS;
  const coll = await col<Document>(UPLINKS);
  const settled = { t: { $gte: since, $lte: until } };
  const mismatch = { $expr: { $ne: [has("mqtt"), has("http")] } };
  const [r] = (await coll
    .aggregate([
      { $match: { t: { $gte: since } } },
      {
        $facet: {
          counts: [{ $match: settled }, { $group: { _id: { m: has("mqtt"), h: has("http") }, n: { $sum: 1 } } }],
          last: [{ $group: { _id: null, m: { $max: "$ch.mqtt" }, h: { $max: "$ch.http" } } }],
          byDevice: [{ $match: { ...settled, ...mismatch } }, { $group: { _id: { name: "$name", m: has("mqtt") }, n: { $sum: 1 } } }],
          recent: [{ $match: { ...settled, ...mismatch } }, { $sort: { t: -1 } }, { $limit: 15 }, { $project: { name: 1, fcnt: 1, t: 1, mq: has("mqtt") } }],
        },
      },
    ], { allowDiskUse: true })
    .toArray()) as Document[];
  let both = 0, onlyMqtt = 0, onlyHttp = 0;
  for (const c of (r?.counts ?? []) as { _id: { m: number; h: number }; n: number }[]) {
    if (c._id.m && c._id.h) both += c.n;
    else if (c._id.m) onlyMqtt += c.n;
    else onlyHttp += c.n;
  }
  const total = both + onlyMqtt + onlyHttp;
  const dev = new Map<string, { name: string; onlyMqtt: number; onlyHttp: number }>();
  for (const d of (r?.byDevice ?? []) as { _id: { name: string; m: number }; n: number }[]) {
    const e = dev.get(d._id.name) ?? { name: d._id.name, onlyMqtt: 0, onlyHttp: 0 };
    if (d._id.m) e.onlyMqtt += d.n;
    else e.onlyHttp += d.n;
    dev.set(d._id.name, e);
  }
  const last = (r?.last?.[0] ?? {}) as { m?: number; h?: number };
  const v: ChannelReport = {
    hours: h, resetAt, total, both, onlyMqtt, onlyHttp,
    mqttPct: total ? Math.round(((both + onlyMqtt) / total) * 1000) / 10 : null,
    httpPct: total ? Math.round(((both + onlyHttp) / total) * 1000) / 10 : null,
    lastMqtt: last.m ?? null, lastHttp: last.h ?? null,
    byDevice: [...dev.values()].sort((a, b) => b.onlyMqtt + b.onlyHttp - (a.onlyMqtt + a.onlyHttp)).slice(0, 10),
    recent: ((r?.recent ?? []) as { name: string; fcnt: number; t: number; mq: number }[]).map((x) => ({ name: String(x.name), fcnt: Number(x.fcnt), t: Number(x.t), missing: x.mq ? ("http" as const) : ("mqtt" as const) })),
  };
  cache.set(h, { at: Date.now(), v });
  return v;
}
