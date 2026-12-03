"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createDevicesAction, deviceDefaultsAction, type DeviceCreateResult, type DeviceForm } from "@/app/actions/devices";
import { DEVICE_FIELDS, safeDeviceUrl, type DeviceGroup, type DeviceInput, type DeviceRow, type DeviceSecretKey, type DeviceTextKey } from "@/lib/devices";
import ClientCombobox from "./ClientCombobox";
import { AccessCell } from "./DeviceBits";
import { IconX } from "./icons";
import { SUGGEST_KEYS, type SuggestKey } from "./DeviceDialog";
import { useToast } from "./toast";
import { useT } from "@/lib/i18n/context";

const input = "h-8 w-full min-w-0 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2 text-[13px] outline-none focus:border-brand";
const GROUPS: DeviceGroup[] = ["Identificare", "Rețea", "Conectare", "Locație și companie", "Contact", "VPN", "Email Trade", "SIM și echipament"];
const SECRETS: Partial<Record<DeviceGroup, [DeviceSecretKey, string][]>> = {
  Conectare: [["webUser", "Utilizator pagină"], ["webPassword", "Parolă pagină"]],
  VPN: [["vpnUser", "Utilizator VPN"], ["vpnPassword", "Parolă VPN"]],
  "Email Trade": [["tradeEmailPassword", "Parolă Email Trade"]],
};

type Values = Partial<Record<DeviceTextKey | DeviceSecretKey, string>>;
type Form = {
  values: Values;
  projectId: string;
  userId: string;
  client: { id: string; name: string };
  /** Câmpurile completate singure: se rescriu când se schimbă proiectul / clientul; ce ai scris tu rămâne. */
  auto: string[];
};

/** „Device nou”: toate câmpurile într-o fereastră; alegerea proiectului / clientului completează locația, utilizatorul și contactul. */
export default function NewDeviceDialog({
  users,
  projects,
  perms,
  suggestions,
  presetProject,
  onDone,
  onClose,
}: DeviceForm & {
  suggestions?: Record<SuggestKey, string[]>;
  presetProject?: string;
  onDone: (rows: DeviceRow[]) => void;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const listId = useId();
  const preset = projects.some((p) => p.id === presetProject) ? presetProject! : "";
  const [form, setForm] = useState<Form>({ values: {}, projectId: preset, userId: "", client: { id: "", name: "" }, auto: [] });
  const [access, setAccess] = useState<string[]>([]);
  const [emailCreated, setEmailCreated] = useState(false);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);

  const fill = useCallback(async (projectId: string, clientId?: string) => {
    const mine = ++request.current;
    const found = await deviceDefaultsAction({ projectId, clientId }).catch(() => null);
    if (!found || mine !== request.current) return; // între timp s-a ales altceva
    setForm((f) => {
      const values = { ...f.values };
      const auto = new Set(f.auto);
      const mark = (key: string, value: string) => void (value ? auto.add(key) : auto.delete(key));
      const put = (key: DeviceTextKey, value: string) => {
        if (values[key] && !auto.has(key)) return;
        values[key] = value;
        mark(key, value);
      };
      put("location", found.location);
      put("company", found.client?.name ?? "");
      put("email", found.client?.email ?? "");
      put("phone", found.client?.phone ?? "");
      let { userId, client } = f;
      if (!userId || auto.has("userId")) {
        userId = found.userId;
        mark("userId", userId);
      }
      if (clientId) {
        client = found.client ?? client;
        auto.delete("client"); // ales de tine
      } else if (!client.name || auto.has("client")) {
        client = { id: found.client?.id ?? "", name: found.client?.name ?? "" };
        mark("client", client.name);
      }
      return { ...f, values, userId, client, auto: [...auto] };
    });
  }, []);

  // completare pentru proiectul cu care s-a deschis fereastra
  useEffect(() => {
    if (preset) void fill(preset);
  }, [preset, fill]);

  const set = (key: DeviceTextKey | DeviceSecretKey, value: string) => setForm((f) => ({ ...f, values: { ...f.values, [key]: value }, auto: f.auto.filter((k) => k !== key) }));

  /** Clientul ales de tine (nu cel al proiectului) rămâne și când schimbi proiectul. */
  const ownClient = form.auto.includes("client") ? undefined : form.client.id || undefined;

  const dirty = access.length > 0 || form.projectId !== preset || Object.entries(form.values).some(([k, v]) => v && !form.auto.includes(k));
  const close = useCallback(() => {
    if (!dirty || window.confirm(t("Renunți la datele completate?"))) onClose();
  }, [dirty, onClose, t]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  async function submit() {
    if (busy) return;
    const values = Object.fromEntries(Object.entries(form.values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)) as DeviceInput;
    // o adresă cu http:// sau https:// scrisă la IP devine pagina de gestionare; dacă e pe un IP, se completează și IP-ul
    if (values.ip && /^https?:\/\//i.test(values.ip)) {
      const url = safeDeviceUrl(values.ip);
      if (url) {
        const host = new URL(url).hostname;
        values.webUrl ||= values.ip;
        values.ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? host : "";
      }
    }
    if (!values.name) return setError("Numele e obligatoriu.");
    setBusy(true);
    setError("");
    const r = await createDevicesAction([{ ...values, emailCreated }], { projectId: form.projectId, userId: form.userId, accessUserIds: access }).catch((): DeviceCreateResult => ({ error: "Eroare" }));
    setBusy(false);
    if (r.error || !r.rows?.length) return setError(r.error ?? r.warnings?.[0] ?? "Eroare");
    onDone(r.rows);
    toast.success(t("Device adăugat"));
    for (const w of r.warnings ?? []) toast.error(t(w));
    onClose();
  }

  const label = (key: string) => (form.auto.includes(key) ? <span className="ml-1 rounded-full bg-brand-soft px-1.5 text-[9px] font-semibold text-brand">{t("automat")}</span> : null);

  const textField = (key: DeviceTextKey) => {
    const f = DEVICE_FIELDS.find((x) => x.key === key)!;
    const value = form.values[key] ?? "";
    const options = suggestions && (SUGGEST_KEYS as readonly string[]).includes(key) ? suggestions[key as SuggestKey] : null;
    return (
      <Item key={key} label={<>{t(f.label)}{key === "name" && " *"}{label(key)}</>} wide={key === "notes" || key === "location"}>
        {key === "notes" ? (
          <textarea value={value} onChange={(e) => set(key, e.target.value)} rows={2} className={`${input} h-auto py-1`} />
        ) : (
          <input
            value={value}
            onChange={(e) => set(key, e.target.value)}
            autoFocus={key === "name"}
            type={f.type ?? "text"}
            list={options ? `${listId}-${key}` : undefined}
            autoComplete="off"
            placeholder={key === "ip" ? t("IP sau http(s)://…") : key === "webUrl" ? t("gol = se folosește IP-ul") : undefined}
            className={`${input} ${f.mono ? "font-mono" : ""}`}
          />
        )}
        {options && <datalist id={`${listId}-${key}`}>{options.map((o) => <option key={o} value={o} />)}</datalist>}
      </Item>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 text-left sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && close()} role="dialog" aria-modal="true" aria-label={t("Device nou")}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }} className="card flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-b-none rounded-t-2xl !p-0 sm:rounded-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--color-line)] px-4 py-2.5">
          <h2 className="text-lg font-bold">{t("Device nou")}</h2>
          <button type="button" onClick={close} className="tap grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-soft hover:bg-[var(--color-surface-2)]" aria-label={t("Închide")}>
            <IconX className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3">
          <Box title={t("Legături și acces")} hint={t("Alege proiectul sau clientul: locația, utilizatorul și contactul se completează singure.")}>
            <Item label={t("Proiect")}>
              <select value={form.projectId} onChange={(e) => { const id = e.target.value; setForm((f) => ({ ...f, projectId: id })); void fill(id, ownClient); }} className={`${input} cursor-pointer`}>
                <option value="">{t("Fără proiect")}</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Item>
            {perms.clients && (
              <Item label={<>{t("Client")}{label("client")}</>}>
                <ClientCombobox
                  value={form.client}
                  inputClassName={input}
                  onPick={(c) => {
                    setForm((f) => ({ ...f, client: c, auto: f.auto.filter((k) => k !== "client") }));
                    if (c.id) void fill(form.projectId, c.id);
                  }}
                />
              </Item>
            )}
            {perms.access && (
              <>
                <Item label={<>{t("Utilizator")}{label("userId")}</>}>
                  <select value={form.userId} onChange={(e) => { const id = e.target.value; setForm((f) => ({ ...f, userId: id, auto: f.auto.filter((k) => k !== "userId") })); }} className={`${input} cursor-pointer`}>
                    <option value="">{t("Fără utilizator")}</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.canView ? u.name : `${u.name} — ${t("fără permisiunea Device-uri")}`}</option>)}
                  </select>
                </Item>
                <Item label={t("Acces")}>
                  <div className={`${input} flex items-center text-[13px]`}><span className="block w-full min-w-0"><AccessCell value={access} users={users} onSave={setAccess} /></span></div>
                </Item>
              </>
            )}
          </Box>

          {GROUPS.map((g) => (
            <Box key={g} title={t(g)}>
              {DEVICE_FIELDS.filter((f) => f.group === g).map((f) => textField(f.key))}
              {perms.secrets && SECRETS[g]?.map(([key, name]) => (
                <Item key={key} label={t(name)}>
                  <input value={form.values[key] ?? ""} onChange={(e) => set(key, e.target.value)} type={key.endsWith("Password") && !shown ? "password" : "text"} autoComplete={key.endsWith("Password") ? "new-password" : "off"} spellCheck={false} className={`${input} font-mono`} />
                </Item>
              ))}
              {g === "Email Trade" && (
                <Item label={t("Email creat")}>
                  <input type="checkbox" checked={emailCreated} onChange={(e) => setEmailCreated(e.target.checked)} className="size-4 cursor-pointer accent-[var(--color-brand)]" />
                </Item>
              )}
            </Box>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--color-line)] px-4 py-2.5">
          {perms.secrets && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-soft">
              <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} className="size-3.5 accent-[var(--color-brand)]" /> {t("Arată parolele")}
            </label>
          )}
          {error && <p role="alert" className="min-w-0 text-xs font-medium text-st-cancelled">{t(error)}</p>}
          <button type="button" onClick={close} className="tap ml-auto h-9 cursor-pointer rounded-lg border border-[var(--color-line)] px-4 text-sm hover:bg-[var(--color-surface-2)]">{t("Anulează")}</button>
          <button type="submit" disabled={busy} className="tap h-9 cursor-pointer rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-strong disabled:opacity-60">{busy ? t("Se lucrează…") : t("Adaugă device")}</button>
        </div>
      </form>
    </div>
  );
}

function Box({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{title}</h3>
      {hint && <p className="text-[11px] text-ink-soft">{hint}</p>}
      <div className="mt-1.5 grid gap-2 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Item({ label, wide, children }: { label: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${wide ? "sm:col-span-2" : ""}`}>
      <span className="mb-0.5 block text-[11px] text-ink-soft">{label}</span>
      {children}
    </div>
  );
}
