import "server-only";
import { env } from "../env";
import { getSession } from "../waha";
import { whatsappStats } from "./whatsapp";
import type { WaStatus } from "../whatsapp-meta";

/** Starea pentru pagină și pentru verificarea periodică din browser: conexiunea (de la WAHA) și cifrele cozii. Fără WAHA configurat nu se face nicio cerere. */
export async function whatsappStatus(): Promise<WaStatus> {
  const stats = await whatsappStats();
  if (!env.whatsapp.enabled) return { configured: false, state: "UNREACHABLE", me: null, error: null, stats };
  const s = await getSession();
  return { configured: true, state: s.state, me: s.me ? { name: s.me.name, phone: s.me.phone } : null, error: s.error, stats };
}
