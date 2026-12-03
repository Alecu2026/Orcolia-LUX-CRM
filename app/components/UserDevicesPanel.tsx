"use client";

import { useEffect, useState } from "react";
import { bulkDevicesAction, userDevicesAction, type DeviceBulkOp, type UserDevices } from "@/app/actions/devices";
import type { DeviceRow } from "@/lib/devices";
import { DeviceLine, DevicePicker } from "./DeviceLinking";
import { useToast } from "./toast";
import { useT } from "@/lib/i18n/context";

/** Din fișa utilizatorului: device-urile lui („Utilizator”) și cele la care are acces. Schimbările se salvează imediat, separat de restul fișei. */
export default function UserDevicesPanel({ userId }: { userId: string }) {
  const t = useT();
  const toast = useToast();
  const [data, setData] = useState<UserDevices | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    userDevicesAction(userId)
      .then((r) => alive && setData(r))
      .catch(() => alive && setData(null));
    return () => { alive = false; };
  }, [userId, version]);

  async function run(changes: [string[], DeviceBulkOp][]) {
    try {
      for (const [ids, op] of changes) {
        const r = await bulkDevicesAction(ids, op);
        if (r.error) {
          toast.error(t(r.error));
          return;
        }
      }
      toast.success(t("Salvat"));
    } catch {
      toast.error(t("Eroare"));
    } finally {
      setVersion((v) => v + 1);
    }
  }

  const unlink = (d: DeviceRow) =>
    void run([
      ...(d.userId === userId ? [[[d.id], { type: "user", userId: null }] as [string[], DeviceBulkOp]] : []),
      ...(d.accessUserIds.includes(userId) ? [[[d.id], { type: "access", userIds: [userId], mode: "remove" }] as [string[], DeviceBulkOp]] : []),
    ]);

  // fără dreptul de a vedea device-urile (sau cât se încarcă) secțiunea nu apare
  if (!data) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-bold uppercase tracking-wide text-ink-soft">
        {t("Device-uri")} <span className="font-normal normal-case">— {t("se salvează imediat")}</span>
      </h3>
      {!data.targetCanView && <p className="rounded-lg bg-st-progress/10 px-3 py-2 text-xs text-st-progress">⚠ {t("Utilizatorul nu are încă permisiunea Device-uri → Vizualizare: bifeaz-o mai sus și salvează, altfel nu vede pagina.")}</p>}
      <div className="divide-y divide-[var(--color-line)] overflow-hidden rounded-xl border border-[var(--color-line)]">
        {data.rows.map((d) => (
          <DeviceLine
            key={d.id}
            device={d}
            canOpen={data.canOpen}
            canConnect={data.canConnect}
            newTab
            badge={d.userId === userId ? t("Utilizator") : t("Acces")}
            onUnlink={data.canAccess ? () => unlink(d) : undefined}
          />
        ))}
        <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-[12px]">
          <span className="mr-auto text-ink-soft">{data.rows.length ? t("{n} device-uri", { n: data.rows.length }) : t("Niciun device legat de acest utilizator.")}</span>
          {data.canAccess && (
            <>
              <DevicePicker
                label={t("Dă acces")}
                include={(d) => d.userId !== userId && !d.accessUserIds.includes(userId)}
                hint={() => ""}
                onPick={(ids) => void run([[ids, { type: "access", userIds: [userId], mode: "add" }]])}
              />
              <DevicePicker
                label={t("Setează ca utilizator")}
                include={(d) => d.userId !== userId}
                hint={(d) => (d.userName ? t("acum la: {name}", { name: d.userName }) : "")}
                onPick={(ids) => void run([[ids, { type: "user", userId }]])}
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}
