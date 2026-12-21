// Preferințele personale de notificare (Setări → Contul meu → Notificările mele): canalele, modul „doar ale mele”, persoanele și sarcinile oprite.
// Cod comun server + browser (fără server-only). Filtrul propriu-zis: lib/services/notify-gate.ts.

export const NOTIFY_CHANNELS = [
  { key: "inapp", label: "În aplicație (clopoțelul din CRM)" },
  { key: "push", label: "Notificări pe telefon / calculator (push)" },
  { key: "telegram", label: "Telegram" },
  { key: "email", label: "Email" },
] as const;

export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number]["key"];

export const NOTIFY_CHANNEL_KEYS: readonly string[] = NOTIFY_CHANNELS.map((c) => c.key);

export const isNotifyChannel = (v: unknown): v is NotifyChannel => typeof v === "string" && NOTIFY_CHANNEL_KEYS.includes(v);

/** „Doar ale mele”: doar sarcinile create de el, asignate lui sau echipei lui (fără notificările primite ca administrator / observator). */
export const NOTIFY_MODE_MINE = "MINE";

/** Plafonul listelor (persoane / sarcini oprite), ca documentul utilizatorului să rămână mic. */
export const MUTED_MAX = 500;

/** Sursa notificărilor de administrator: toate, doar anumite echipe, doar anumite persoane. */
export const NOTIFY_SCOPES = ["ALL", "TEAMS", "MEMBERS"] as const;
export type NotifyScope = (typeof NOTIFY_SCOPES)[number];

export type MyNotifyPrefs = {
  offChannels: NotifyChannel[];
  mineOnly: boolean;
  mutedUserIds: string[];
  /** Sarcinile oprite, cu numărul și titlul de afișat (cele șterse între timp nu mai apar). */
  mutedTasks: { id: string; no: string | null; title: string; type: string }[];
  /** Rolul Administrator: primește notificări despre tot (filtrate prin sursă + tipuri); angajatul primește în plus doar tipurile bifate. */
  adminRole: boolean;
  /** Tipurile de evenimente (lib/notify-meta.ts). Administrator: gol = toate. Angajat: notificările în plus (gol = doar ale lui). */
  events: string[];
  scope: NotifyScope;
  scopeTeamIds: string[];
  scopeMemberIds: string[];
};

/** Ce s-a întâmplat pe fiecare canal la notificarea de test. */
export type TestChannelResult = { channel: NotifyChannel; status: "sent" | "off" | "unavailable" | "failed"; detail: string };
