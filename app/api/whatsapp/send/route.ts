import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { enqueueApi, whatsappStats } from "@/lib/services/whatsapp";
import { parseSendBody } from "@/lib/wa-api";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;
const noStore = { "Cache-Control": "no-store" };

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Codul se ia din `Authorization: Bearer …` sau din `X-Api-Token` (nu din adresă: adresele rămân în jurnale). */
function authorize(req: Request): NextResponse | null {
  const token = env.whatsapp.apiToken;
  if (!token) return NextResponse.json({ ok: false, error: "Trimiterea din alte aplicații nu e pornită pe acest server (lipsește WHATSAPP_API_TOKEN)." }, { status: 503, headers: noStore });
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim() || (req.headers.get("x-api-token") ?? "").trim();
  if (!got || !same(got, token)) return NextResponse.json({ ok: false, error: "Cod de acces lipsă sau greșit." }, { status: 401, headers: noStore });
  return null;
}

/**
 * Trimiterea de mesaje WhatsApp din altă aplicație. Mesajele intră în aceeași coadă ca cele din CRM și pleacă în ritmul setat pe server (pauze, plafon pe zi),
 * deci răspunsul vine imediat, iar livrarea durează. Forme acceptate: vezi lib/wa-api.ts și docs/API-WHATSAPP.md.
 */
export async function POST(req: Request) {
  const denied = authorize(req);
  if (denied) return denied;
  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ ok: false, error: "Cererea e prea mare." }, { status: 413, headers: noStore });
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, error: "Corpul cererii nu e JSON valid." }, { status: 400, headers: noStore });
  }
  const parsed = parseSendBody(json);
  if (!parsed.ok) return NextResponse.json(parsed, { status: 400, headers: noStore });
  const key = (req.headers.get("idempotency-key") ?? "").trim().slice(0, 200) || null;
  try {
    const r = await enqueueApi(parsed.items, key);
    if (!r.ok) return NextResponse.json(r, { status: 400, headers: noStore });
    const stats = await whatsappStats();
    return NextResponse.json(
      { ok: true, queued: r.queued, skipped: r.skipped, campaignId: r.campaignId, ...(r.duplicate ? { duplicate: true } : {}), queueSize: stats.queued, estimatedMinutes: stats.minutesLeft },
      { status: 202, headers: noStore },
    );
  } catch (e) {
    console.error("[whatsapp-api]", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: "Eroare pe server." }, { status: 500, headers: noStore });
  }
}

/** Starea unei cereri: `GET /api/whatsapp/send?campaign=<campaignId>` — fiecare mesaj: în coadă, trimis, eșuat, ajuns, citit, răspuns. Doar cererile venite pe această cale. */
export async function GET(req: Request) {
  const denied = authorize(req);
  if (denied) return denied;
  const id = new URL(req.url).searchParams.get("campaign") ?? "";
  if (!/^api-[a-z0-9-]{4,40}$/.test(id)) return NextResponse.json({ ok: false, error: "Lipsește „campaign” (valoarea „campaignId” primită la trimitere)." }, { status: 400, headers: noStore });
  const rows = await prisma.whatsappMessage.findMany({ where: { campaignId: id, source: "api" }, orderBy: { createdAt: "asc" }, take: 500 });
  if (!rows.length) return NextResponse.json({ ok: false, error: "Nu există această cerere." }, { status: 404, headers: noStore });
  const status = (r: (typeof rows)[number]) => (r.status === "SENT" ? (r.readAt ? "read" : r.deliveredAt ? "delivered" : "sent") : r.status === "FAILED" ? "failed" : r.status === "CANCELLED" ? "cancelled" : "queued");
  const count = (s: string) => rows.filter((r) => status(r) === s).length;
  return NextResponse.json(
    {
      ok: true,
      campaignId: id,
      total: rows.length,
      counts: { queued: count("queued"), sent: count("sent"), delivered: count("delivered"), read: count("read"), failed: count("failed"), cancelled: count("cancelled") },
      messages: rows.map((r) => ({ phone: r.to, status: status(r), error: r.error ?? undefined, sentAt: r.sentAt?.toISOString() ?? null, replied: !!r.repliedAt || undefined })),
    },
    { headers: noStore },
  );
}
