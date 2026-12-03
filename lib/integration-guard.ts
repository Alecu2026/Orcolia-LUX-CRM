import "server-only";
import { getCurrentUser, type CurrentUser } from "./dal";

/**
 * Accesul la pagina Integrare API și la rutele ei de citire / administrare (răspunde cu JSON, nu cu redirect): DOAR super-administratorul,
 * pentru toate acțiunile (vezi starea, reia datele păstrate, șterge datele păstrate, resetează verificarea continuității).
 * Ruta de primire `POST /api/integration` NU trece pe aici: are tokenul ei (INTEGRATION_TOKEN).
 */
export type IntegrationAction = "view" | "edit" | "delete";
export type Guard = { user: CurrentUser } | { res: Response };

export function integrationCan(u: Pick<CurrentUser, "isSuperAdmin">): { view: boolean; edit: boolean; delete: boolean } {
  const ok = u.isSuperAdmin === true;
  return { view: ok, edit: ok, delete: ok };
}

export async function integrationGuard(action: IntegrationAction = "view"): Promise<Guard> {
  const user = await getCurrentUser();
  if (!user) return { res: Response.json({ error: "Autentificare necesară." }, { status: 401 }) };
  if (!integrationCan(user)[action]) return { res: Response.json({ error: "Fără permisiune." }, { status: 403 }) };
  return { user };
}

export const actorOf = (u: CurrentUser) => ({ id: u.id, name: u.name, role: u.role, isSuperAdmin: u.isSuperAdmin });
