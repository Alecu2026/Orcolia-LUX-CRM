"use client";

import { useEffect, useState, type ReactNode } from "react";
import { revealDeviceSecretsAction, type DeviceSecrets } from "@/app/actions/devices";
import { deviceLinks, type DeviceRow, type DeviceSecretKey } from "@/lib/devices";
import type { DeviceUserOpt } from "@/lib/services/devices";
import { EditableText, MultiPick, PopEditor } from "./InlineCells";
import RowColorPicker from "./RowColorPicker";
import { useToast } from "./toast";
import { useT } from "@/lib/i18n/context";

export type DevicePerms = { create: boolean; edit: boolean; remove: boolean; open: boolean; connect: boolean; secrets: boolean; access: boolean; clients: boolean; export: boolean; import: boolean };

const dash = <span className="text-ink-soft/60">—</span>;
const popBtn = "tap flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2 py-1 text-left hover:bg-brand-soft";
const popInput = "h-7 w-full min-w-0 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2 text-[12px] outline-none focus:border-brand";
const saveBtn = "tap h-7 shrink-0 cursor-pointer rounded-lg bg-brand px-3 text-[11px] font-semibold text-white hover:bg-brand-strong";

/**
 * „Deschide” pagina de gestionare în interiorul CRM-ului — sau „Conectează-te”, dacă device-ul are utilizator / parolă și există dreptul de conectare.
 * Săgeata alege altă adresă (IP / Wireguard / APN / LAN2).
 * Link simplu, nu <Link>: pagina trebuie încărcată complet, ca să primească dreptul de a pune device-ul în cadru (proxy.ts).
 */
export function OpenDevice({ device, canOpen, canConnect = false, big = false, newTab }: { device: DeviceRow; canOpen: boolean; canConnect?: boolean; big?: boolean; newTab?: boolean }) {
  const t = useT();
  if (!canOpen) return dash;
  const links = deviceLinks(device);
  if (!links.length) return dash;
  const login = canConnect && (device.hasWebUser || device.hasWebPassword);
  const page = `/devices/web/${device.id}`;
  const target = newTab ? "_blank" : undefined;
  return (
    <span className="inline-flex items-center gap-0.5" data-no-row="">
      <a
        href={page}
        target={target}
        onClick={(e) => e.stopPropagation()}
        title={links[0].url}
        className={`tap inline-flex cursor-pointer items-center whitespace-nowrap bg-brand font-semibold text-white hover:bg-brand-strong ${big ? "h-8 rounded-lg px-3 text-xs" : "rounded px-1.5 text-[10px] leading-[16px]"}`}
      >
        {login ? t("Conectează-te") : t("Deschide")}
      </a>
      {links.length > 1 && (
        <span className="inline-block w-5">
          <PopEditor width={280} title={t("Alte adrese")} display={<span className="block text-center">▾</span>}>
            {(close) => (
              <div className="flex flex-col">
                {links.map((l) => (
                  <a key={l.url} href={`${page}?adr=${encodeURIComponent(l.raw)}`} target={target} onClick={close} className={popBtn}>
                    <span className="font-medium">{t(l.label)}</span>
                    <span className="truncate font-mono text-[11px] text-ink-soft">{l.raw}</span>
                  </a>
                ))}
              </div>
            )}
          </PopEditor>
        </span>
      )}
    </span>
  );
}

/** Text cu variante deja folosite (revizie, companie, distribuitor): alegi din listă sau scrii una nouă. */
export function SuggestCell({ value, options, disabled, onSave, display }: { value: string; options: string[]; disabled?: boolean; onSave: (v: string) => void; display?: ReactNode }) {
  return (
    <PopEditor disabled={disabled} width={260} display={display ?? (value ? <span title={value}>{value}</span> : dash)}>
      {(close) => <SuggestEditor value={value} options={options} onPick={(v) => { close(); if (v !== value) onSave(v); }} />}
    </PopEditor>
  );
}

function SuggestEditor({ value, options, onPick }: { value: string; options: string[]; onPick: (v: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const typed = draft.trim().toLowerCase();
  const list = options.filter((o) => draft === value || o.toLowerCase().includes(typed)).slice(0, 40);
  return (
    <div className="flex flex-col gap-1.5">
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); onPick(draft.trim()); }}>
        <input autoFocus value={draft} onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)} placeholder={t("Scrie sau alege…")} className={popInput} />
        <button type="submit" className={saveBtn}>OK</button>
      </form>
      <div className="max-h-44 overflow-auto">
        {list.map((o) => (
          <button key={o} type="button" onClick={() => onPick(o)} className={popBtn}>
            <span className="truncate">{o}</span>
            {o === value && <span>✓</span>}
          </button>
        ))}
        {value && <button type="button" onClick={() => onPick("")} className={`${popBtn} text-st-cancelled`}>{t("Golește")}</button>}
      </div>
    </div>
  );
}

/** Culoarea de fundal din Excel + textul locației. */
export function LocationCell({ device, disabled, onText, onColor }: { device: DeviceRow; disabled: boolean; onText: (v: string) => void; onColor: (c: string | null) => void }) {
  const c = device.locationColor;
  const dark = c ? parseInt(c.slice(1, 3), 16) * 0.299 + parseInt(c.slice(3, 5), 16) * 0.587 + parseInt(c.slice(5, 7), 16) * 0.114 < 130 : false;
  const chip = (
    <span title={device.location ?? ""} className="inline-block max-w-full truncate rounded px-1 align-bottom" style={c ? { backgroundColor: c, color: dark ? "#fff" : "#111" } : undefined}>
      {device.location}
    </span>
  );
  return (
    <span className="flex min-w-0 items-center gap-1" data-no-row="">
      {!disabled && <RowColorPicker value={c} onChange={onColor} />}
      <span className="min-w-0 flex-1">
        <EditableText value={device.location ?? ""} allowEmpty disabled={disabled} onSave={onText} display={device.location ? chip : undefined} />
      </span>
    </span>
  );
}

/** Cine are acces la device (în afară de „Utilizator” și de cei care văd toate device-urile). */
export function AccessCell({ value, users, disabled, onSave }: { value: string[]; users: DeviceUserOpt[]; disabled?: boolean; onSave: (ids: string[]) => void }) {
  const t = useT();
  const names = value.map((id) => users.find((u) => u.id === id)?.name ?? "?");
  return (
    <PopEditor disabled={disabled} width={300} display={names.length ? <span title={names.join(", ")} className="block truncate">{names.join(", ")}</span> : dash}>
      {(close) => (
        <MultiPick
          groups={[{ label: "Utilizatori", items: users.map((u) => ({ id: u.id, name: u.canView ? u.name : `${u.name} — ${t("fără permisiunea Device-uri")}` })) }]}
          selected={value}
          onCancel={close}
          onSave={(picked) => { close(); onSave(picked["Utilizatori"] ?? []); }}
        />
      )}
    </PopEditor>
  );
}

/** Parolă: ascunsă în tabel; se cere de la server abia la click (și rămâne în jurnal). */
export function SecretCell({ deviceId, field, filled, perms, onSave }: { deviceId: string; field: DeviceSecretKey; filled: boolean; perms: DevicePerms; onSave: (v: string) => void }) {
  const display = filled ? <span className="font-mono">••••••</span> : dash;
  if (!perms.secrets) return display;
  return (
    <PopEditor width={300} display={display}>
      {(close) => <SecretEditor deviceId={deviceId} field={field} canEdit={perms.edit} onSave={(v) => { close(); onSave(v); }} />}
    </PopEditor>
  );
}

function SecretEditor({ deviceId, field, canEdit, onSave }: { deviceId: string; field: DeviceSecretKey; canEdit: boolean; onSave: (v: string) => void }) {
  const t = useT();
  const toast = useToast();
  const [data, setData] = useState<DeviceSecrets | null>(null);
  const [draft, setDraft] = useState("");
  useEffect(() => {
    let alive = true;
    revealDeviceSecretsAction(deviceId)
      .then((r) => {
        if (!alive) return;
        setData(r);
        setDraft(r[field] ?? "");
      })
      .catch(() => alive && setData({ error: "Eroare" }));
    return () => { alive = false; };
  }, [deviceId, field]);
  if (!data) return <p className="px-1 py-1 text-ink-soft">{t("Se încarcă…")}</p>;
  if (data.error) return <p className="px-1 py-1 text-st-cancelled">{t(data.error)}</p>;
  return (
    <form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); if (canEdit && draft.trim() !== (data[field] ?? "")) onSave(draft.trim()); }}>
      <input autoFocus value={draft} readOnly={!canEdit} onChange={(e) => setDraft(e.target.value)} autoComplete="off" spellCheck={false} className={`${popInput} font-mono`} />
      <div className="flex justify-end gap-1.5">
        <button type="button" onClick={() => void navigator.clipboard.writeText(draft).then(() => toast.success(t("Copiat")))} className="tap h-7 cursor-pointer rounded-lg border border-[var(--color-line)] px-2.5 text-[11px] hover:bg-[var(--color-surface-2)]">{t("Copiază")}</button>
        {canEdit && <button type="submit" className={saveBtn}>{t("Salvează")}</button>}
      </div>
    </form>
  );
}
