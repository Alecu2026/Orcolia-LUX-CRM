// WhatsApp (partajat server + browser): stările conexiunii și ale mesajelor.

export type WaState = "NOT_CREATED" | "STOPPED" | "STARTING" | "SCAN_QR_CODE" | "WORKING" | "FAILED" | "UNREACHABLE";

/** Cheia e textul românesc (și cheia de traducere). */
export const STATE_LABEL: Record<WaState, string> = {
  NOT_CREATED: "Neconectat",
  STOPPED: "Oprit",
  STARTING: "Se pornește…",
  SCAN_QR_CODE: "Așteaptă scanarea codului",
  WORKING: "Conectat",
  FAILED: "Eroare",
  UNREACHABLE: "Serviciul WhatsApp nu răspunde",
};

export type WaStatus = {
  configured: boolean;
  state: WaState;
  me: { name: string | null; phone: string | null } | null;
  error: string | null;
  stats: { queued: number; sentToday: number; failedToday: number; dailyLimit: number; minutesLeft: number };
};

export const MESSAGE_LABEL: Record<string, string> = { QUEUED: "În coadă", SENDING: "Se trimite", SENT: "Trimis", FAILED: "Eșuat", CANCELLED: "Anulat" };
export const MESSAGE_TONE: Record<string, string> = {
  QUEUED: "bg-st-progress/15 text-st-progress",
  SENDING: "bg-st-progress/15 text-st-progress",
  SENT: "bg-st-done/15 text-st-done",
  FAILED: "bg-st-cancelled/10 text-st-cancelled",
  CANCELLED: "bg-[var(--color-surface-2)] text-ink-soft",
};
