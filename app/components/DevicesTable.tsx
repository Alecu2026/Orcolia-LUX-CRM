"use client";

import { useMemo, useState } from "react";
import { bulkDevicesAction, updateDeviceAction, type DeviceBulkOp } from "@/app/actions/devices";
import { useSyncedState } from "@/app/hooks/useSyncedState";
import { DEVICE_FIELDS, type DeviceField, type DevicePatch, type DeviceRow, type DeviceTextKey } from "@/lib/devices";
import type { DeviceUserOpt } from "@/lib/services/devices";
import DataTable, { type Col, type Filter } from "./DataTable";
import { AccessCell, LocationCell, OpenDevice, SecretCell, SuggestCell, type DevicePerms } from "./DeviceBits";
import DeviceBulkAddDialog from "./DeviceBulkAddDialog";
import DeviceDialog, { SUGGEST_KEYS, type SuggestKey } from "./DeviceDialog";
import { EditableSelect, EditableText, MultiPick, PopEditor } from "./InlineCells";
import NewDeviceDialog from "./NewDeviceDialog";
import RowColorPicker from "./RowColorPicker";
import { useToast } from "./toast";
import { useT } from "@/lib/i18n/context";

const topBtn = "tap inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[var(--color-line)] px-2 text-[11px] text-ink-soft hover:bg-[var(--color-surface-2)] disabled:cursor-default disabled:opacity-40";
const primaryBtn = "tap h-7 cursor-pointer rounded-lg bg-brand px-3 text-[11px] font-semibold text-white hover:bg-brand-strong";
const miniFld = "h-7 min-w-0 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-2 text-[11px] outline-none focus:border-brand";
const dash = <span className="text-ink-soft/60">—</span>;

const bySeq = (a: DeviceRow, b: DeviceRow) => (a.seq ?? 1e12) - (b.seq ?? 1e12);

/** Device-uri — tabel dens, cu celulele editabile pe loc (ca în ClickUp), selecție multiplă și adăugare rapidă. */
export default function DevicesTable({
  devices,
  users,
  projects,
  perms,
  openId,
  presetProject,
}: {
  devices: DeviceRow[];
  users: DeviceUserOpt[];
  projects: { id: string; name: string }[];
  perms: DevicePerms;
  openId?: string;
  presetProject?: string;
}) {
  const t = useT();
  const toast = useToast();
  const [rows, setRows] = useSyncedState(devices);
  const [detailId, setDetailId] = useState<string | null>(openId ?? null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);

  const merge = (changed: DeviceRow[]) =>
    setRows((cur) => {
      const m = new Map(changed.map((r) => [r.id, r]));
      const have = new Set(cur.map((r) => r.id));
      const out = cur.map((r) => m.get(r.id) ?? r);
      const added = changed.filter((r) => !have.has(r.id));
      return added.length ? [...out, ...added].sort(bySeq) : out;
    });

  /** Salvare optimistă: celula se schimbă imediat, serverul confirmă; la eșec rândul revine + mesaj. */
  function patch(d: DeviceRow, p: DevicePatch, optimistic: Partial<DeviceRow> = {}) {
    setRows((cur) => cur.map((x) => (x.id === d.id ? { ...x, ...optimistic } : x)));
    const revert = (msg: string) => {
      setRows((cur) => cur.map((x) => (x.id === d.id ? d : x)));
      toast.error(t(msg));
    };
    updateDeviceAction(d.id, p)
      .then((r) => (r.row ? merge([r.row]) : revert(r.error ?? "Eroare")))
      .catch(() => revert("Eroare"));
  }

  function bulk(ids: string[], op: DeviceBulkOp) {
    if (op.type === "delete" && !confirm(t("Ștergi {n} device-uri? Nu se poate anula.", { n: ids.length }))) return;
    bulkDevicesAction(ids, op)
      .then((r) => {
        if (r.error) return void toast.error(t(r.error));
        if (r.deletedIds) {
          const gone = new Set(r.deletedIds);
          setRows((cur) => cur.filter((x) => !gone.has(x.id)));
          setSelected((s) => new Set([...s].filter((id) => !gone.has(id))));
          setDetailId((id) => (id && gone.has(id) ? null : id));
        } else merge(r.rows ?? []);
        toast.success(t("Salvat"));
      })
      .catch(() => toast.error(t("Eroare")));
  }

  async function exportXlsx(ids: string[] | null) {
    setExporting(true);
    try {
      const res = await fetch("/api/devices/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids ? { ids } : {}) });
      if (!res.ok) throw new Error(await res.text());
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `device-uri-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(t("Exportul a eșuat."));
    } finally {
      setExporting(false);
    }
  }

  const suggestions = useMemo(
    () => Object.fromEntries(SUGGEST_KEYS.map((k) => [k, [...new Set(rows.map((r) => r[k]).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, "ro"))])) as Record<SuggestKey, string[]>,
    [rows],
  );
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const userName = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users]);
  const projectOpts = useMemo(() => projects.map((p) => ({ value: p.id, label: p.name })), [projects]);
  const userOpts = useMemo(() => users.map((u) => ({ value: u.id, label: u.name })), [users]);

  const selectable = perms.edit || perms.remove || perms.access;
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  const textColumn = (f: DeviceField): Col<DeviceRow> => {
    const save = (d: DeviceRow, v: string) => patch(d, { [f.key]: v }, { [f.key]: v || null });
    const base = { key: f.key, label: f.label, minW: Math.round(f.width * 0.7), maxW: f.width, defaultHidden: f.hidden, sort: (d: DeviceRow) => d[f.key] };
    if (f.key === "location") {
      return { ...base, render: (d) => <LocationCell device={d} disabled={!perms.edit} onText={(v) => save(d, v)} onColor={(c) => patch(d, { locationColor: c }, { locationColor: c })} /> };
    }
    if ((SUGGEST_KEYS as readonly string[]).includes(f.key)) {
      return {
        ...base,
        render: (d) => {
          const v = d[f.key] ?? "";
          const tone = f.key === "review" && v ? (/^ok$/i.test(v) ? "bg-st-done/15 text-st-done" : "bg-st-noshow/15 text-st-noshow") : "";
          const chip = tone ? <span title={v} className={`inline-block max-w-full truncate rounded-full px-1.5 align-bottom text-[10px] font-medium leading-[14px] ${tone}`}>{v}</span> : undefined;
          return <SuggestCell value={v} options={suggestions[f.key as SuggestKey]} disabled={!perms.edit} onSave={(nv) => save(d, nv)} display={chip} />;
        },
      };
    }
    return {
      ...base,
      sticky: f.key === "name",
      render: (d) => {
        const v = d[f.key] ?? "";
        return <EditableText value={v} type={f.type} allowEmpty={f.key !== "name"} disabled={!perms.edit} onSave={(nv) => save(d, nv)} display={v ? <span className={f.mono ? "font-mono" : undefined} title={v}>{v}</span> : undefined} />;
      },
    };
  };
  const col = (key: DeviceTextKey) => textColumn(DEVICE_FIELDS.find((f) => f.key === key)!);

  const columns: Col<DeviceRow>[] = [
    ...(selectable
      ? [{
          key: "sel", label: "", minW: 46,
          render: (d: DeviceRow) => (
            <span className="flex items-center gap-1" data-no-row="" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={selected.has(d.id)} onChange={() => toggle(d.id)} aria-label={t("Selectează")} className="size-3.5 cursor-pointer accent-[var(--color-brand)]" />
              {perms.edit && <RowColorPicker value={d.color} onChange={(c) => patch(d, { color: c }, { color: c })} />}
            </span>
          ),
        } satisfies Col<DeviceRow>]
      : []),
    col("name"),
    { key: "seq", label: "ID", minW: 45, sort: (d) => d.seq, render: (d) => <button type="button" onClick={() => setDetailId(d.id)} title={t("Deschide detaliile")} className="dt-ctl cursor-pointer rounded px-0.5 font-mono font-semibold text-brand hover:underline">{d.seq != null ? `#${d.seq}` : "↗"}</button> },
    ...(perms.open ? [{ key: "open", label: "Gestionare", minW: 115, render: (d: DeviceRow) => <OpenDevice device={d} canOpen canConnect={perms.connect} /> } satisfies Col<DeviceRow>] : []),
    col("ip"),
    col("webUrl"),
    ...(perms.secrets
      ? [{ key: "webUser", label: "Utilizator pagină", minW: 100, maxW: 150, sort: (d: DeviceRow) => d.webUser, render: (d: DeviceRow) => <EditableText value={d.webUser ?? ""} allowEmpty disabled={!perms.edit} onSave={(v) => patch(d, { webUser: v }, { webUser: v || null, hasWebUser: !!v })} /> } satisfies Col<DeviceRow>]
      : []),
    { key: "webPassword", label: "Parolă pagină", minW: 90, render: (d) => <SecretCell deviceId={d.id} field="webPassword" filled={d.hasWebPassword} perms={perms} onSave={(v) => patch(d, { webPassword: v }, { hasWebPassword: !!v })} /> },
    col("wireguardIp"),
    col("ipApnScada"),
    col("location"),
    col("review"),
    { key: "project", label: "Proiect", minW: 120, maxW: 180, sort: (d) => projectName.get(d.projectId ?? ""), render: (d) => <EditableSelect value={d.projectId ?? ""} disabled={!perms.edit} options={projectOpts} onChange={(v) => patch(d, { projectId: v || null }, { projectId: v || null })} display={projectName.get(d.projectId ?? "") ?? dash} /> },
    { key: "user", label: "Utilizator", minW: 110, maxW: 150, sort: (d) => userName.get(d.userId ?? ""), render: (d) => <EditableSelect value={d.userId ?? ""} disabled={!perms.access} options={userOpts} onChange={(v) => patch(d, { userId: v || null }, { userId: v || null })} display={userName.get(d.userId ?? "") ?? dash} /> },
    { key: "access", label: "Acces", minW: 110, maxW: 170, sort: (d) => d.accessUserIds.length, render: (d) => <AccessCell value={d.accessUserIds} users={users} disabled={!perms.access} onSave={(ids) => patch(d, { accessUserIds: ids }, { accessUserIds: ids })} /> },
    col("company"),
    col("energyDistributor"),
    col("email"),
    col("phone"),
    col("plc"),
    col("vpnServer"),
    ...(perms.secrets
      ? [{ key: "vpnUser", label: "Utilizator VPN", minW: 140, maxW: 200, defaultHidden: true, sort: (d: DeviceRow) => d.vpnUser, render: (d: DeviceRow) => <EditableText value={d.vpnUser ?? ""} allowEmpty disabled={!perms.edit} onSave={(v) => patch(d, { vpnUser: v }, { vpnUser: v || null, hasVpnUser: !!v })} /> } satisfies Col<DeviceRow>]
      : []),
    { key: "vpnPassword", label: "Parolă VPN", minW: 90, defaultHidden: true, render: (d) => <SecretCell deviceId={d.id} field="vpnPassword" filled={d.hasVpnPassword} perms={perms} onSave={(v) => patch(d, { vpnPassword: v }, { hasVpnPassword: !!v })} /> },
    col("tradeEmail"),
    { key: "tradeEmailPassword", label: "Parolă Email Trade", minW: 110, defaultHidden: true, render: (d) => <SecretCell deviceId={d.id} field="tradeEmailPassword" filled={d.hasTradePassword} perms={perms} onSave={(v) => patch(d, { tradeEmailPassword: v }, { hasTradePassword: !!v })} /> },
    { key: "emailCreated", label: "Email creat", minW: 75, defaultHidden: true, sort: (d) => (d.emailCreated ? 1 : 0), render: (d) => <input type="checkbox" checked={d.emailCreated} disabled={!perms.edit} onChange={(e) => patch(d, { emailCreated: e.target.checked }, { emailCreated: e.target.checked })} className="size-3.5 cursor-pointer accent-[var(--color-brand)]" /> },
    col("rebootNoPing"),
    col("lan2Ip"),
    col("simNumber"),
    col("simSn"),
    col("adfModule"),
    col("connectedDevices"),
    col("esp32Mac"),
    col("notes"),
  ];

  const filters = useMemo<Filter<DeviceRow>[]>(() => {
    const pick = (key: string, label: string, k: SuggestKey): Filter<DeviceRow> => ({
      kind: "select", key, label,
      options: [{ value: "—", label: "Necompletat" }, ...suggestions[k].map((v) => ({ value: v, label: v }))],
      test: (d, v) => (v === "—" ? !d[k] : d[k] === v),
    });
    return [
      {
        kind: "text", key: "q", label: "Caută", grow: true, placeholder: "Caută: nume, IP, locație, companie, SIM, MAC…",
        test: (d, v) => String(d.seq ?? "") === v.replace(/^#/, "") || DEVICE_FIELDS.some((f) => d[f.key]?.toLowerCase().includes(v)) || Object.values(d.extra).some((x) => x.toLowerCase().includes(v)),
      },
      { kind: "select", key: "proj", label: "Proiect: toate", options: [{ value: "none", label: "Fără proiect" }, ...projectOpts], test: (d, v) => (v === "none" ? !d.projectId : d.projectId === v) },
      { kind: "select", key: "user", label: "Utilizator: toți", options: [{ value: "none", label: "Fără utilizator" }, ...userOpts], test: (d, v) => (v === "none" ? !d.userId : d.userId === v) },
      { kind: "select", key: "access", label: "Acces: oricine", options: userOpts, test: (d, v) => d.accessUserIds.includes(v) || d.userId === v },
      pick("review", "Revizie: toate", "review"),
      pick("company", "Companie: toate", "company"),
      pick("dist", "Distribuitor: toți", "energyDistributor"),
    ];
  }, [projectOpts, userOpts, suggestions]);

  const detail = detailId ? rows.find((r) => r.id === detailId) : undefined;
  const picked = rows.filter((r) => selected.has(r.id)).map((r) => r.id);

  return (
    <>
      <DataTable
        storageKey="devices"
        rows={rows}
        columns={columns}
        filters={filters}
        presetValues={{ proj: presetProject }}
        onRowClick={(d) => setDetailId(d.id)}
        rowClickSkipsControls
        rowColor={(d) => d.color}
        noun="device-uri"
        emptyText={t("Niciun device încă. Adaugă unul sau importă fișierul Excel.")}
        cardKeys={["name", perms.open ? "open" : "ip", "location"]}
        toolbar={(view) => (
          <>
            {perms.create && <button type="button" onClick={() => setAdding(true)} className={primaryBtn}>+ {t("Device nou")}</button>}
            {perms.create && <button type="button" onClick={() => setBulkOpen(true)} className={topBtn}>{perms.import ? t("+ Mai multe / Import") : t("+ Mai multe")}</button>}
            {perms.export && <button type="button" disabled={exporting || !view.count} onClick={() => void exportXlsx(view.filtered ? view.getIds() : null)} className={topBtn}>{exporting ? t("Se lucrează…") : `Export Excel${view.filtered ? ` (${view.count})` : ""}`}</button>}
            {selectable && view.count > 0 && <button type="button" onClick={() => setSelected(new Set(view.getIds()))} className={topBtn}>{t("Selectează tot")}</button>}
            {picked.length > 0 && (
              <div className="flex w-full flex-wrap items-center gap-1.5 rounded-lg border border-brand bg-brand/10 p-1.5">
                <span className="px-1 text-[11px] font-semibold text-brand">{t("{n} selectate", { n: picked.length })}</span>
                {perms.edit && <BulkSelect label={t("Mută în proiect…")} options={projectOpts} none={t("Fără proiect")} onPick={(v) => bulk(picked, { type: "project", projectId: v })} />}
                {perms.access && <BulkSelect label={t("Setează utilizatorul…")} options={userOpts} none={t("Fără utilizator")} onPick={(v) => bulk(picked, { type: "user", userId: v })} />}
                {perms.access && (["add", "remove"] as const).map((mode) => {
                  const label = mode === "add" ? t("Dă acces") : t("Retrage accesul");
                  return (
                    <span key={mode} className="inline-block w-28">
                      <PopEditor width={300} title={label} display={<span className="block text-center font-semibold">{label} ▾</span>}>
                        {(close) => (
                          <MultiPick
                            groups={[{ label: "Utilizatori", items: users }]}
                            selected={[]}
                            onCancel={close}
                            onSave={(p) => { close(); if (p["Utilizatori"]?.length) bulk(picked, { type: "access", userIds: p["Utilizatori"], mode }); }}
                          />
                        )}
                      </PopEditor>
                    </span>
                  );
                })}
                {perms.edit && (
                  <span className="inline-block w-24">
                    <SuggestCell value="" options={suggestions.review} onSave={(v) => bulk(picked, { type: "review", value: v })} display={<span className="block text-center font-semibold">{t("Revizie")} ▾</span>} />
                  </span>
                )}
                {perms.remove && <button type="button" onClick={() => bulk(picked, { type: "delete" })} className={`${topBtn} bg-[var(--color-surface)] text-st-cancelled`}>{t("Șterge")}</button>}
                <button type="button" onClick={() => setSelected(new Set())} className={`${topBtn} ml-auto bg-[var(--color-surface)]`}>{t("Deselectează")}</button>
              </div>
            )}
          </>
        )}
      />
      {detail && (
        <DeviceDialog
          device={detail}
          users={users}
          projects={projects}
          suggestions={suggestions}
          perms={perms}
          onPatch={(p, o) => patch(detail, p, o)}
          onDelete={() => bulk([detail.id], { type: "delete" })}
          onClose={() => setDetailId(null)}
        />
      )}
      {adding && <NewDeviceDialog users={users} projects={projects} perms={perms} suggestions={suggestions} presetProject={presetProject} onDone={merge} onClose={() => setAdding(false)} />}
      {bulkOpen && <DeviceBulkAddDialog users={users} projects={projects} perms={perms} onDone={merge} onClose={() => setBulkOpen(false)} />}
    </>
  );
}

function BulkSelect({ label, options, none, onPick }: { label: string; options: { value: string; label: string }[]; none: string; onPick: (v: string | null) => void }) {
  return (
    <select value="" onChange={(e) => e.target.value && onPick(e.target.value === "none" ? null : e.target.value)} className={`${miniFld} max-w-44 cursor-pointer`} aria-label={label}>
      <option value="">{label}</option>
      <option value="none">{none}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
