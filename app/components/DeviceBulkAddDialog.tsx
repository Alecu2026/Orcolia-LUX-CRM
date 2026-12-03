"use client";

import { useMemo, useState, useTransition } from "react";
import { createDevicesAction, parseDeviceFileAction, type DeviceCreateResult } from "@/app/actions/devices";
import { DEVICE_FIELDS, mapDeviceTable, parsePastedTable, type DeviceInput, type DeviceRow, type MappedDevices } from "@/lib/devices";
import type { DeviceUserOpt } from "@/lib/services/devices";
import type { DevicePerms } from "./DeviceBits";
import { IconX } from "./icons";
import { useT } from "@/lib/i18n/context";

const fld = "h-8 w-full min-w-0 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2 text-xs outline-none focus:border-brand";
const cell = "max-w-48 truncate border-b border-[var(--color-line)] px-1.5 py-0.5";
const PREVIEW = 100;

/** Mai multe device-uri deodată: lipite din Excel, scrise câte unul pe rând sau dintr-un fișier .xlsx / .csv; înainte de salvare se vede ce s-a recunoscut. */
export default function DeviceBulkAddDialog({
  users,
  projects,
  perms,
  onDone,
  onClose,
}: {
  users: DeviceUserOpt[];
  projects: { id: string; name: string }[];
  perms: DevicePerms;
  onDone: (rows: DeviceRow[]) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [file, setFile] = useState<{ name: string; data: MappedDevices } | null>(null);
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const [projectId, setProjectId] = useState("");
  const [userId, setUserId] = useState("");
  const [updateExisting, setUpdateExisting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DeviceCreateResult | null>(null);
  const [busy, start] = useTransition();

  const mapped = useMemo(() => file?.data ?? mapDeviceTable(parsePastedTable(text)), [file, text]);
  const rows = mapped.rows.filter((_, i) => !removed.has(i));

  function pickFile(f: File | undefined) {
    if (!f) return;
    setError("");
    const form = new FormData();
    form.set("file", f);
    start(async () => {
      const r = await parseDeviceFileAction(form).catch(() => ({ error: "Nu s-a putut citi fișierul.", result: undefined }));
      if (r.result) {
        setFile({ name: f.name, data: r.result });
        setRemoved(new Set());
        setResult(null);
      } else setError(r.error ?? "Eroare");
    });
  }

  function save() {
    setError("");
    start(async () => {
      const r = await createDevicesAction(rows, { projectId: projectId || undefined, userId: userId || undefined, updateExisting }).catch((): DeviceCreateResult => ({ error: "Eroare" }));
      if (r.error) {
        setError(r.error);
        return;
      }
      onDone(r.rows ?? []);
      setResult(r);
      setText("");
      setFile(null);
      setRemoved(new Set());
    });
  }

  const columns = DEVICE_FIELDS.filter((f) => rows.some((r) => r[f.key]));
  const has = (k: keyof DeviceInput) => rows.some((r) => r[k]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && !text && !file && onClose()}>
      <div className="card max-h-[92dvh] w-full max-w-4xl overflow-auto rounded-b-none rounded-t-2xl p-4 sm:rounded-2xl">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">{t("Adaugă mai multe device-uri")}</h2>
          <button onClick={onClose} className="tap grid size-8 cursor-pointer place-items-center rounded-lg text-ink-soft hover:bg-[var(--color-surface-2)]" aria-label={t("Închide")}><IconX className="size-4" /></button>
        </div>

        {perms.import && (
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <label className="tap inline-flex h-8 cursor-pointer items-center rounded-lg border border-[var(--color-line)] px-3 font-semibold hover:bg-brand-soft">
              {t("Alege fișier Excel / CSV")}
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            {file && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-brand/10 px-2 py-1 text-brand">
                {file.name}
                <button type="button" onClick={() => setFile(null)} className="cursor-pointer font-bold" aria-label={t("Renunță la fișier")}>×</button>
              </span>
            )}
          </div>
        )}
        {!file && (
          <textarea
            autoFocus
            value={text}
            onChange={(e) => { setText(e.target.value); setRemoved(new Set()); setResult(null); }}
            onKeyDown={(e) => {
              // Tab scrie o coloană nouă (ca în Excel), nu mută cursorul
              if (e.key !== "Tab" || e.shiftKey) return;
              e.preventDefault();
              const el = e.currentTarget;
              el.setRangeText("\t", el.selectionStart, el.selectionEnd, "end");
              setText(el.value);
            }}
            rows={6}
            spellCheck={false}
            placeholder={t("Lipește din Excel (cu antetul: Station, IP, Wireguard IP, Locatie…) sau scrie câte un device pe rând: nume; ip; email; telefon")}
            className="w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-2)] p-2 font-mono text-xs outline-none focus:border-brand"
          />
        )}

        <div className="my-2 grid gap-2 sm:grid-cols-2">
          <label className="text-[11px] text-ink-soft">{t("Proiect pentru toate (dacă rândul nu are)")}
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={fld}>
              <option value="">—</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {perms.access && (
            <label className="text-[11px] text-ink-soft">{t("Utilizator pentru toate (dacă rândul nu are)")}
              <select value={userId} onChange={(e) => setUserId(e.target.value)} className={fld}>
                <option value="">—</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          )}
        </div>
        {perms.edit && (
          <label className="mb-2 flex cursor-pointer items-center gap-2 text-xs">
            <input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} className="size-4 accent-[var(--color-brand)]" />
            {t("Actualizează device-urile care există deja (același nume)")}
          </label>
        )}

        {rows.length > 0 && (
          <div className="mb-2 max-h-64 overflow-auto rounded-lg border border-[var(--color-line)]">
            <table className="w-max min-w-full border-separate border-spacing-0 text-[11px]">
              <thead className="sticky top-0 bg-[var(--color-surface-2)]">
                <tr>
                  <th className={cell} />
                  {columns.map((f) => <th key={f.key} className={`${cell} text-left`}>{t(f.label)}</th>)}
                  {(has("webUser") || has("webPassword")) && <th className={`${cell} text-left`}>{t("Parolă pagină")}</th>}
                  {has("vpnUser") && <th className={`${cell} text-left`}>VPN</th>}
                  {has("projectName") && <th className={`${cell} text-left`}>{t("Proiect")}</th>}
                  {has("userName") && <th className={`${cell} text-left`}>{t("Utilizator")}</th>}
                </tr>
              </thead>
              <tbody>
                {mapped.rows.map((r, i) => [r, i] as const).filter(([, i]) => !removed.has(i)).slice(0, PREVIEW).map(([r, i]) => (
                  <tr key={i}>
                    <td className={cell}><button type="button" onClick={() => setRemoved((s) => new Set(s).add(i))} className="cursor-pointer text-st-cancelled" aria-label={t("Scoate rândul")}>×</button></td>
                    {columns.map((f) => <td key={f.key} className={cell} title={r[f.key]} style={f.key === "location" && r.locationColor ? { backgroundColor: r.locationColor, color: "#111" } : undefined}>{r[f.key]}</td>)}
                    {(has("webUser") || has("webPassword")) && <td className={cell}>{r.webUser || r.webPassword ? "••••" : ""}</td>}
                    {has("vpnUser") && <td className={cell}>{r.vpnUser ? "••••" : ""}</td>}
                    {has("projectName") && <td className={cell}>{r.projectName}</td>}
                    {has("userName") && <td className={cell}>{r.userName}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > PREVIEW && <p className="mb-1 text-[11px] text-ink-soft">{t("Se arată primele {n} rânduri; se salvează toate.", { n: PREVIEW })}</p>}
        {rows.length > 0 && mapped.extraHeaders.length > 0 && <p className="mb-1 text-[11px] text-ink-soft">{t("Coloane păstrate la „Alte câmpuri”: {list}", { list: mapped.extraHeaders.join(", ") })}</p>}

        {error && <p className="mb-2 text-xs text-st-cancelled">{t(error)}</p>}
        {result && (
          <div className="mb-2 rounded-lg border border-[var(--color-line)] p-2 text-xs">
            <p className="font-semibold">{t("Adăugate: {a} · actualizate: {u} · sărite: {s}", { a: result.created ?? 0, u: result.updated ?? 0, s: result.skipped ?? 0 })}</p>
            {result.warnings?.map((w) => <p key={w} className="text-ink-soft">{t(w)}</p>)}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="tap h-8 cursor-pointer rounded-lg border border-[var(--color-line)] px-3 text-xs">{t("Închide")}</button>
          <button type="button" disabled={busy || !rows.length} onClick={save} className="tap h-8 cursor-pointer rounded-lg bg-brand px-4 text-xs font-semibold text-white hover:bg-brand-strong disabled:cursor-default disabled:opacity-40">
            {busy ? t("Se lucrează…") : t("Salvează {n} device-uri", { n: rows.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
