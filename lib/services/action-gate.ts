import "server-only";
import { requireUser, type CurrentUser } from "../dal";
import { can, type PermissionKey } from "../permissions";
import { DEMO } from "../demo";

/**
 * Începutul comun al acțiunilor de scriere: cont, permisiune și mod demo.
 * `stepUp` e acceptat ca să rămână la fel cu celelalte proiecte; aici nu există confirmare cu cod 2FA.
 */
export async function allowedAction(key: PermissionKey, _opts: { stepUp?: boolean } = {}): Promise<{ user: CurrentUser } | { error: string }> {
  const user = await requireUser();
  if (!can(user, key)) return { error: "Fără permisiune." };
  if (DEMO) return { error: "Mod demo: conectează o bază de date." };
  return { user };
}

export const actorOf = (user: CurrentUser) => ({ id: user.id, name: user.name, role: user.role, isSuperAdmin: user.isSuperAdmin });
