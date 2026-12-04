import { proxyDeviceRequest } from "@/lib/services/device-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Pagina unui device adusă prin CRM (vezi lib/services/device-proxy.ts). Accesul e cheia din adresă: cadrul izolat nu trimite cookie-ul CRM-ului. */
async function handle(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return proxyDeviceRequest(req, (await params).token);
}

export { handle as DELETE, handle as GET, handle as HEAD, handle as OPTIONS, handle as PATCH, handle as POST, handle as PUT };
