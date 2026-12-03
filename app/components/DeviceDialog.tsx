"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { DEVICE_FIELDS, DEVICE_GROUPS, type DevicePatch, type DeviceRow, type DeviceTextKey } from "@/lib/devices";
import type { DeviceUserOpt } from "@/lib/services/devices";
import { AccessCell, LocationCell, OpenDevice, SecretCell, SuggestCell, type DevicePerms } from "./DeviceBits";
import { EditableSelect, EditableText } from "./InlineCells";
import { IconX } from "./icons";
import { useT } from "@/lib/i18n/context";

export const SUGGEST_KEYS = ["review", "company", "energyDistributor", "vpnServer"] as const;
export type SuggestKey = (typeof SUGGEST_KEYS)[number];

/** Fișa unui device: toate câmpurile, editabile pe loc, grupate. */
export default function DeviceDialog({
  device: d,
  users,
  projects,
  suggestions,
  perms,
  onPatch,
  onDelete,
  onClose,
}: {
  device: DeviceRow;
  users: DeviceUserOpt[];
  projects: { id: string; name: string }[];
  suggestions: Record<SuggestKey, string[]>;
  perms: DevicePerms;
  onPatch: (patch: DevicePatch, optimistic?: Partial<DeviceRow>) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !(e.target as HTMLElement).closest("input, select, textarea") && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const field = (key: DeviceTextKey) => {
    const f = DEVICE_FIELDS.find((x) => x.key === key)!;
    const value = d[key] ?? "";
    const save = (v: string) => onPatch({ [key]: v }, { [key]: v || null });
    if (key === "location") return <LocationCell device={d} disabled={!perms.edit} onText={save} onColor={(c) => onPatch({ locationColor: c }, { locationColor: c })} />;
    if ((SUGGEST_KEYS as readonly string[]).includes(key)) return <SuggestCell value={value} options={suggestions[key as SuggestKey]} disabled={!perms.edit} onSave={save} />;
    const empty = key === "webUrl" && d.ip ? <span className="text-ink-soft/60">{t("gol = se folosește IP-ul")}</span> : undefined;
    return <EditableText value={value} type={f.type} allowEmpty={key !== "name"} disabled={!perms.edit} onSave={save} placeholder={key === "webUrl" ? "http://… / https://…" : undefined} display={value ? <span className={`block truncate ${f.mono ? "font-mono" : ""}`} title={value}>{value}</span> : empty} />;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card max-h-[92dvh] w-full max-w-3xl overflow-auto rounded-b-none rounded-t-2xl p-4 sm:rounded-2xl">
        <div className="mb-2 flex items-start justify-between gap-3">
          <h2 className="min-w-0 truncate text-lg font-bold">{d.seq != null && <span className="mr-1.5 font-mono text-sm text-ink-soft">#{d.seq}</span>}{d.name}</h2>
          <button onClick={onClose} className="tap grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-soft hover:bg-[var(--color-surface-2)]" aria-label={t("Închide")}>
            <IconX className="size-4" />
          </button>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-1.5 border-y border-[var(--color-line)] py-2">
          <OpenDevice device={d} canOpen={perms.open} canConnect={perms.connect} big />
          {d.projectId && <Link href={`/projects/${d.projectId}`} className="tap inline-flex h-8 items-center rounded-lg border border-[var(--color-line)] px-3 text-xs font-medium hover:bg-brand-soft">{t("Pagina proiectului →")}</Link>}
          {perms.remove && <button type="button" onClick={onDelete} className="tap ml-auto h-8 cursor-pointer rounded-lg border border-[var(--color-line)] px-3 text-xs font-medium text-st-cancelled hover:bg-[var(--color-surface-2)]">{t("Șterge")}</button>}
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <Box title={t("Legături și acces")}>
            <Item label={t("Proiect")}>
              <EditableSelect value={d.projectId ?? ""} disabled={!perms.edit} options={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => onPatch({ projectId: v || null }, { projectId: v || null })} />
            </Item>
            <Item label={t("Utilizator")}>
              <EditableSelect value={d.userId ?? ""} disabled={!perms.access} options={users.map((u) => ({ value: u.id, label: u.name }))} onChange={(v) => onPatch({ userId: v || null }, { userId: v || null })} />
            </Item>
            <Item label={t("Acces")}>
              <AccessCell value={d.accessUserIds} users={users} disabled={!perms.access} onSave={(ids) => onPatch({ accessUserIds: ids }, { accessUserIds: ids })} />
            </Item>
          </Box>

          {DEVICE_GROUPS.map((g) => (
            <Box key={g} title={t(g)}>
              {DEVICE_FIELDS.filter((f) => f.group === g).map((f) => <Item key={f.key} label={t(f.label)}>{field(f.key)}</Item>)}
              {g === "Conectare" && (
                <>
                  <Item label={t("Utilizator pagină")}>
                    {perms.secrets
                      ? <EditableText value={d.webUser ?? ""} allowEmpty disabled={!perms.edit} onSave={(v) => onPatch({ webUser: v }, { webUser: v || null, hasWebUser: !!v })} />
                      : <span className="font-mono">{d.hasWebUser ? "••••••" : "—"}</span>}
                  </Item>
                  <Item label={t("Parolă pagină")}><SecretCell deviceId={d.id} field="webPassword" filled={d.hasWebPassword} perms={perms} onSave={(v) => onPatch({ webPassword: v }, { hasWebPassword: !!v })} /></Item>
                </>
              )}
              {g === "VPN" && (
                <>
                  <Item label={t("Utilizator VPN")}>
                    {perms.secrets
                      ? <EditableText value={d.vpnUser ?? ""} allowEmpty disabled={!perms.edit} onSave={(v) => onPatch({ vpnUser: v }, { vpnUser: v || null, hasVpnUser: !!v })} />
                      : <span className="font-mono">{d.hasVpnUser ? "••••••" : "—"}</span>}
                  </Item>
                  <Item label={t("Parolă VPN")}><SecretCell deviceId={d.id} field="vpnPassword" filled={d.hasVpnPassword} perms={perms} onSave={(v) => onPatch({ vpnPassword: v }, { hasVpnPassword: !!v })} /></Item>
                </>
              )}
              {g === "Email Trade" && (
                <>
                  <Item label={t("Parolă Email Trade")}><SecretCell deviceId={d.id} field="tradeEmailPassword" filled={d.hasTradePassword} perms={perms} onSave={(v) => onPatch({ tradeEmailPassword: v }, { hasTradePassword: !!v })} /></Item>
                  <Item label={t("Email creat")}>
                    <input type="checkbox" checked={d.emailCreated} disabled={!perms.edit} onChange={(e) => onPatch({ emailCreated: e.target.checked }, { emailCreated: e.target.checked })} className="size-4 cursor-pointer accent-[var(--color-brand)]" />
                  </Item>
                </>
              )}
            </Box>
          ))}

          {Object.keys(d.extra).length > 0 && (
            <Box title={t("Alte câmpuri")}>
              {Object.entries(d.extra).map(([k, v]) => (
                <Item key={k} label={k}>
                  <EditableText
                    value={v}
                    allowEmpty
                    disabled={!perms.edit}
                    onSave={(nv) => {
                      const extra = { ...d.extra, [k]: nv };
                      if (!nv) delete extra[k];
                      onPatch({ extra }, { extra });
                    }}
                  />
                </Item>
              ))}
            </Box>
          )}
        </div>
      </div>
    </div>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="self-start overflow-hidden rounded-lg border border-[var(--color-line)]">
      <h3 className="border-b border-[var(--color-line)] bg-[var(--color-surface-2)] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{title}</h3>
      <div className="divide-y divide-[var(--color-line)]">{children}</div>
    </section>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[42%_1fr] items-center gap-2 px-2.5 py-1.5">
      <span className="break-words text-[11px] text-ink-soft">{label}</span>
      <div className="min-w-0 text-[13px]">{children}</div>
    </div>
  );
}
