import sharp from "sharp";
import { getCurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { getScadaPhoto } from "@/lib/services/scada-meters";

export const dynamic = "force-dynamic";

/** Poza unui contor din SCADA (WebP): fără `n` poza principală (≈25 KB); cu `?n=` a n-a poză din galerie, de la cea mai veche (≈65 KB). Doar pentru utilizatorii care văd contoarele. Pozele nu sunt publice: se servesc numai după autentificare. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Autentificare necesară." }, { status: 401 });
  if (!can(user, "payers.view")) return Response.json({ error: "Fără permisiune." }, { status: 403 });
  const q = new URL(req.url).searchParams, key = q.get("key") ?? "";
  const nRaw = q.get("n"), n = nRaw === null ? null : /^[0-9]{1,3}$/.test(nRaw) ? Number(nRaw) : -1;
  if (n === -1) return Response.json({ error: "Poza nu există." }, { status: 404 });
  // `?w=` = miniatură (lățime 120–800 px), pentru grila de pe fișa contorului: pagina nu trebuie să încarce zeci de MB de poze mărite
  const wRaw = q.get("w"), w = wRaw === null ? null : /^[0-9]{3}$/.test(wRaw) && Number(wRaw) >= 120 && Number(wRaw) <= 800 ? Number(wRaw) : -1;
  if (w === -1) return Response.json({ error: "Mărime invalidă." }, { status: 400 });
  try {
    const buf = await getScadaPhoto(key, n);
    if (!buf) return Response.json({ error: "Poza nu există." }, { status: 404 });
    if (w !== null) {
      const thumb = await sharp(buf, { failOn: "none" }).resize({ width: w, height: w, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
      return new Response(new Uint8Array(thumb), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400", "Content-Length": String(thumb.length) } });
    }
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": buf.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : "image/jpeg", "Cache-Control": "private, max-age=3600", "Content-Length": String(buf.length) } });
  } catch (e) {
    console.error("[scada-photo] eșuat:", e);
    return Response.json({ error: "Nu am putut citi poza." }, { status: 500 });
  }
}
