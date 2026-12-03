"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { deviceChoicesAction, type DeviceChoice } from "@/app/actions/devices";
import type { DeviceRow } from "@/lib/devices";
import { OpenDevice } from "./DeviceBits";
import { MultiPick, PopEditor } from "./InlineCells";
import { useT } from "@/lib/i18n/context";

/** Un device în lista unui proiect / utilizator: nume, IP, deschidere / conectare și (cu drept) dezlegare. */
export function DeviceLine({
  device: d,
  canOpen,
  canConnect,
  badge,
  newTab,
  onUnlink,
}: {
  device: DeviceRow;
  canOpen: boolean;
  canConnect: boolean;
  badge?: string;
  /** Fișa și pagina device-ului în filă nouă (ex. dintr-un formular nesalvat). */
  newTab?: boolean;
  onUnlink?: () => void;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 text-[13px]">
      <Link href={`/devices?id=${d.id}`} prefetch={false} target={newTab ? "_blank" : undefined} className="min-w-0 flex-1 truncate hover:underline">
        <span className="font-medium">{d.name}</span>
        {d.location && <span className="ml-2 text-[11px] text-ink-soft">{d.location}</span>}
      </Link>
      {badge && <span className="shrink-0 rounded-full bg-brand-soft px-1.5 text-[10px] font-medium">{badge}</span>}
      {d.ip && <span className="hidden shrink-0 font-mono text-[11px] text-ink-soft sm:inline">{d.ip}</span>}
      {canOpen && <OpenDevice device={d} canOpen canConnect={canConnect} newTab={newTab} />}
      {onUnlink && (
        <button type="button" onClick={onUnlink} title={t("Dezleagă")} aria-label={`${t("Dezleagă")} ${d.name}`} className="tap grid size-6 shrink-0 cursor-pointer place-items-center rounded text-ink-soft hover:bg-st-cancelled/10 hover:text-st-cancelled">
          ×
        </button>
      )}
    </div>
  );
}

/** „+ Leagă device-uri”: listă cu bife și căutare din device-urile pe care le vezi. */
export function DevicePicker({
  label,
  include,
  hint,
  onPick,
}: {
  label: string;
  include: (d: DeviceChoice) => boolean;
  /** Mențiune lângă nume (ex. proiectul în care e acum). */
  hint: (d: DeviceChoice) => string;
  onPick: (ids: string[]) => void;
}) {
  return (
    <span className="inline-block">
      <PopEditor width={340} title={label} display={<span className="block whitespace-nowrap rounded-lg border border-[var(--color-line)] px-2 py-0.5 text-[12px] font-semibold text-brand hover:bg-brand-soft">+ {label}</span>}>
        {(close) => <PickerList include={include} hint={hint} onCancel={close} onPick={(ids) => { close(); if (ids.length) onPick(ids); }} />}
      </PopEditor>
    </span>
  );
}

function PickerList({ include, hint, onPick, onCancel }: { include: (d: DeviceChoice) => boolean; hint: (d: DeviceChoice) => string; onPick: (ids: string[]) => void; onCancel: () => void }) {
  const t = useT();
  const [all, setAll] = useState<DeviceChoice[] | null>(null);
  useEffect(() => {
    let alive = true;
    deviceChoicesAction()
      .then((r) => alive && setAll(r))
      .catch(() => alive && setAll([]));
    return () => { alive = false; };
  }, []);
  if (!all) return <p className="px-1 py-1 text-ink-soft">{t("Se încarcă…")}</p>;
  const items = all.filter(include).map((d) => ({ id: d.id, name: [d.label, hint(d)].filter(Boolean).join(" — ") }));
  if (!items.length) return <p className="px-1 py-1 text-ink-soft">{t("Nu mai e niciun device de legat.")}</p>;
  return <MultiPick groups={[{ label: "Device-uri", items }]} selected={[]} onCancel={onCancel} onSave={(p) => onPick(p["Device-uri"] ?? [])} />;
}
