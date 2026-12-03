"use client";

import { useEffect, useMemo, useState } from "react";
import type { GwRow, GwState, GwSummary } from "@/lib/services/gateways";
import { gwGet } from "./gw-fetch";

/**
 * Lista TUTUROR antenelor, cele care aud cele mai multe contoare primele (după datele SCADA: pentru fiecare contor, antena ultimului lui mesaj). Se sortează după orice coloană, se caută după nume
 * și un click pe un rând alege antena: harta se mută pe ea și trage liniile spre contoarele auzite.
 */
const nf = new Intl.NumberFormat("ro-RO");
const STATE_LABEL: Record<GwState, string> = { on: "activă", slow: "lentă", off: "oprită" };
const pad = (n: number) => String(n).padStart(2, "0");
const when = (ms: number) => {
  if (!(ms > 0)) return "—";
  const d = new Date(ms);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const ago = (ms: number, now: number) => {
  if (!(ms > 0)) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 90 ? `acum ${s} s` : s < 5400 ? `acum ${Math.round(s / 60)} min` : s < 129_600 ? `acum ${Math.round(s / 3600)} h` : `acum ${Math.round(s / 86_400)} zile`;
};

type Key = "name" | "state" | "devices" | "rssi" | "snr" | "last" | "pos";
const COLS: { key: Key; label: string; num?: boolean }[] = [
  { key: "name", label: "Antenă" }, { key: "state", label: "Stare" }, { key: "devices", label: "Contoare auzite", num: true }, { key: "rssi", label: "RSSI mediu", num: true },
  { key: "snr", label: "SNR mediu", num: true }, { key: "last", label: "Ultimul mesaj" }, { key: "pos", label: "Poziție" },
];
const ORDER = { on: 0, slow: 1, off: 2 } as const;
const val = (r: GwRow, k: Key): string | number => {
  switch (k) {
    case "name": return r.name.toLowerCase();
    case "state": return ORDER[r.state];
    case "devices": return r.devices;
    case "rssi": return r.rssi ?? -999;
    case "snr": return r.snr ?? -999;
    case "last": return r.last;
    case "pos": return r.la !== null ? 1 : 0;
  }
};

export default function AntenneTable({ selected, onPick }: { selected: string | null; onPick: (id: string) => void }) {
  const [data, setData] = useState<GwSummary | null>(null);
  const [err, setErr] = useState(false);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: "devices", dir: -1 });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const ac = new AbortController();
    const load = async () => {
      const s = await gwGet<GwSummary>("/api/antene", ac.signal, 20_000);
      if (s) { setData(s); setErr(false); setNow(Date.now()); } else if (!ac.signal.aborted) setErr(true);
    };
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 60_000);
    return () => { ac.abort(); clearInterval(t); };
  }, []);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (data?.rows ?? []).filter((r) => !needle || r.name.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle));
    return [...list].sort((a, b) => {
      const x = val(a, sort.key), y = val(b, sort.key);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || b.devices - a.devices;
    });
  }, [data, q, sort]);
  const max = Math.max(1, ...(data?.rows ?? []).map((r) => r.devices));
  const total = (data?.rows ?? []).reduce((a, r) => a + r.devices, 0);
  const head = (k: Key) => setSort((s) => (s.key === k ? { key: k, dir: (s.dir * -1) as 1 | -1 } : { key: k, dir: k === "name" || k === "state" ? 1 : -1 }));

  return (
    <section className="card antene-list" aria-label="Lista antenelor">
      <header className="card-h">
        <div>
          <h3>Toate antenele{data ? ` (${nf.format(data.total)})` : ""}</h3>
          <p>{data ? `${nf.format(total)} contoare auzite în total · ${nf.format(data.on)} active, ${nf.format(data.slow)} lente, ${nf.format(data.off)} oprite · ${nf.format(data.total - data.located)} fără poziție` : err ? "Nu am putut citi antenele." : "se încarcă…"} · apasă pe un rând ca să o vezi pe hartă</p>
        </div>
        <input className="input" type="search" placeholder="caută antenă" aria-label="Caută antenă" value={q} onChange={(e) => setQ(e.target.value)} style={{ height: 34, width: 200 }} />
      </header>
      <div className="antene-scroll">
        <table className="mini antene-tbl">
          <thead>
            <tr>
              <th className="num">#</th>
              {COLS.map((c) => (
                <th key={c.key} className={c.num ? "num" : undefined} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                  <button type="button" className="antene-th" onClick={() => head(c.key)}>{c.label}{sort.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id} className={r.id === selected ? "antene-sel" : undefined} onClick={() => onPick(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(r.id); } }} aria-selected={r.id === selected}>
                <td className="num mono">{i + 1}</td>
                <td><b>{r.name}</b><div className="cell-sub mono">{r.id}</div></td>
                <td><span className={`gw-dot gw-${r.state}`} aria-hidden="true" /> {STATE_LABEL[r.state]}</td>
                <td className="num">
                  <div className="mono"><b>{nf.format(r.devices)}</b></div>
                  <div className="antene-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round((r.devices / max) * 100))}%` }} /></div>
                </td>
                <td className="num mono">{r.rssi ?? "—"}</td>
                <td className="num mono">{r.snr ?? "—"}</td>
                <td>{when(r.last)}<div className="cell-sub">{ago(r.last, now)}</div></td>
                <td>{r.la !== null ? "da" : <span className="badge warn">fără poziție</span>}</td>
              </tr>
            ))}
            {data && rows.length === 0 && <tr><td colSpan={8} className="cell-sub" style={{ padding: 16 }}>{q ? "Nicio antenă pentru această căutare." : "Nicio antenă încă: datele din SCADA nu au fost aduse (pagina LoRaWAN → Sincronizează acum)."}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
