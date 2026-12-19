import { getCurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { env } from "@/lib/env";
import { getQr } from "@/lib/waha";

export const dynamic = "force-dynamic";

/** Codul QR curent, ca imagine (WAHA îl schimbă la ~20 s). Doar cine poate conecta contul; cheia WAHA nu iese de pe server. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return new Response("unauthorized", { status: 401 });
  if (!can(user, "whatsapp.connect") || !env.whatsapp.enabled) return new Response("forbidden", { status: 403 });
  try {
    const qr = await getQr();
    if (!qr) return new Response("no qr", { status: 404, headers: { "Cache-Control": "no-store" } });
    return new Response(new Uint8Array(qr.data), { headers: { "Content-Type": qr.mime, "Cache-Control": "no-store" } });
  } catch {
    return new Response("unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
