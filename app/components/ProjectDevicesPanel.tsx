"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { bulkDevicesAction, deviceFormAction, projectDevicesAction, type DeviceForm, type ProjectDevices } from "@/app/actions/devices";
import { DeviceLine, DevicePicker } from "./DeviceLinking";
import NewDeviceDialog from "./NewDeviceDialog";
import { useToast } from "./toast";
import { useT } from "@/lib/i18n/context";

const NONE: ProjectDevices = { rows: [], canOpen: false, canConnect: false, canEdit: false, canCreate: false };

/** Device-urile unui proiect (doar cele pe care le vede utilizatorul): deschidere / conectare și, cu „Editare”, legare / dezlegare. */
export default function ProjectDevicesPanel({ projectId }: { projectId: string }) {
  const t = useT();
  const toast = useToast();
  const [data, setData] = useState<ProjectDevices | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    projectDevicesAction(projectId)
      .then((r) => alive && setData(r))
      .catch(() => alive && setData(NONE));
    return () => { alive = false; };
  }, [projectId, version]);

  const [adding, setAdding] = useState<DeviceForm | null>(null);
  const add = () =>
    void deviceFormAction()
      .then((f) => (f ? setAdding(f) : toast.error(t("Fără permisiune."))))
      .catch(() => toast.error(t("Eroare")));

  function link(ids: string[], target: string | null) {
    bulkDevicesAction(ids, { type: "project", projectId: target })
      .then((r) => {
        if (r.error) return void toast.error(t(r.error));
        toast.success(t("Salvat"));
        setVersion((v) => v + 1);
      })
      .catch(() => toast.error(t("Eroare")));
  }

  if (!data) return <p className="px-2.5 py-2 text-sm text-ink-soft">{t("Se încarcă…")}</p>;
  return (
    <div className="divide-y divide-[var(--color-line)]">
      {data.rows.map((d) => (
        <DeviceLine key={d.id} device={d} canOpen={data.canOpen} canConnect={data.canConnect} onUnlink={data.canEdit ? () => link([d.id], null) : undefined} />
      ))}
      <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-[12px]">
        <span className="text-ink-soft">{data.rows.length ? t("{n} device-uri", { n: data.rows.length }) : t("Niciun device legat de acest proiect.")}</span>
        {data.canCreate && (
          <button type="button" onClick={add} className="tap cursor-pointer whitespace-nowrap rounded-lg bg-brand px-2 py-0.5 text-[12px] font-semibold text-white hover:bg-brand-strong">+ {t("Device nou")}</button>
        )}
        {data.canEdit && (
          <DevicePicker
            label={t("Leagă device-uri")}
            include={(d) => d.projectId !== projectId}
            hint={(d) => (d.projectName ? t("acum în: {name}", { name: d.projectName }) : "")}
            onPick={(ids) => link(ids, projectId)}
          />
        )}
        <Link href={`/devices?proj=${projectId}`} prefetch={false} className="ml-auto font-semibold text-brand hover:underline">{t("Vezi în Device-uri →")}</Link>
      </div>
      {adding && createPortal(<NewDeviceDialog {...adding} presetProject={projectId} onDone={() => setVersion((v) => v + 1)} onClose={() => setAdding(null)} />, document.body)}
    </div>
  );
}
