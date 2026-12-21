import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { ingestWahaAck, ingestWahaMessage } from "@/lib/services/wa-chat";
import { WEBHOOK_HEADER, webhookSecret } from "@/lib/waha";

export const dynamic = "force-dynamic";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

type Hook = { event?: string; payload?: Parameters<typeof ingestWahaMessage>[0] & Parameters<typeof ingestWahaAck>[0] };

/**
 * Evenimentele WAHA: message.any (mesaj primit sau trimis) și message.ack (ajuns / citit). Se acceptă doar cu codul din antetul pus de CRM la înregistrarea webhook-ului
 * (derivat din cheia API: nu e nimic de pus în .env). Fără el, oricine ar putea inventa „răspunsuri” și „citiri”.
 */
export async function POST(req: Request) {
  const got = req.headers.get(WEBHOOK_HEADER) ?? "";
  if (!got || !same(got, webhookSecret())) return NextResponse.json({ error: "forbidden" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as Hook | null;
  if (!body?.payload) return NextResponse.json({ ok: true, ignored: true });
  try {
    if (body.event === "message.ack") return NextResponse.json({ ok: true, updated: await ingestWahaAck(body.payload) });
    if (body.event === "message.any") return NextResponse.json({ ok: true, result: await ingestWahaMessage(body.payload) });
    return NextResponse.json({ ok: true, ignored: true });
  } catch (e) {
    console.error("[whatsapp-webhook]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "error" }, { status: 500 });
  }
}
