"use client";

import L from "leaflet";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AntenneDevice } from "@/lib/services/antene";
import { mapLinks } from "@/lib/scada-meters";
import { buildClusters, spotKey, worldSize, type Clusters } from "@/lib/geo";
import { passes, type GwQuery } from "@/lib/gw-filter";
import { ACT_COLORS, ACT_SHORT, bandOfLast } from "@/lib/meter-activity";
import { gwGet } from "./gw-fetch";
import MapCard, { IcoMeter, type CardMode } from "./MapCard";

/**
 * Contoarele pe harta antenelor, ca în moldovagaz: grupuri cu NUMĂRUL de contoare (click = mărește), iar la zoom 17 și peste fiecare contor e un punct, colorat după ultima
 * activitate (verde sub 24 h, galben 1–7 zile, roșu peste 7 zile, gri necunoscut). Când e aleasă o antenă rămân doar contoarele auzite de ea (cele din filtru), deci numerele
 * din grupuri sunt ale antenei, iar liniile ajung la ele. Totul se desenează pe UN canvas, deasupra liniilor (numerele nu sunt tăiate de ele), aliniat la pixelii ecranului.
 */
type Pts = { gw: { id: string; name: string }[]; la: number[]; lo: number[]; n: string[]; g: number[]; rs: number[]; km: number[]; t: number[]; a: number[] };
type Data = { p: Pts; now: number };

const CELL = 46;
const NO_CLUSTER_ZOOM = 17;
const ACCENT = "#2166c0";
const REFRESH_MS = 60_000;
const compact = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(".0", "")}K` : String(n));
const radiusFor = (n: number): number => {
  let w = 0;
  for (const ch of compact(n)) w += ch === "." ? 3.5 : ch === "K" ? 8.5 : 7.4;
  return Math.max(11, w / 2 + 5.5);
};
const dotFor = (z: number) => (z >= 15 ? 7 : 5.5);
const nf = new Intl.NumberFormat("ro-RO");
const when = (ms: number) => new Date(ms).toLocaleString("ro-RO", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** contoarele de pe hartă: toate, sau (cu o antenă aleasă) cele auzite de ea care trec de filtrul pornit */
function shownOf(p: Pts, sel: number, q: GwQuery | null): Int32Array {
  const out: number[] = [];
  for (let i = 0; i < p.la.length; i++) if (sel < 0 || (p.g[i] === sel && (!q || passes(q, p.km[i] < 0 ? null : p.km[i], p.t[i])))) out.push(i);
  return Int32Array.from(out);
}

export type PickedMeter = { id: string; name: string; la: number; lo: number };

export default function MeterDots({ map, selected, query, picked, onPick, sideEl, onOpen }: {
  map: L.Map | null; selected: string | null; query: GwQuery | null;
  /** contorul ales (numărul lui) și funcția care îl alege / îl deselectează: starea o ține pagina, ca și stratul de antene să știe contorul */
  picked: string | null; onPick: (m: PickedMeter | null) => void;
  /** coloana de carduri a hărții (aceeași ca la antene): cardurile contorului și ale grupului se pun în ea */
  sideEl: HTMLElement | null;
  onOpen: (name: string) => void;
}) {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<Data | null>(null);
  const live = useRef<{ data: Data | null; shown: Int32Array; picked: string | null }>({ data: null, shown: new Int32Array(0), picked: null });
  const cache = useRef<{ zoom: number; cl: Clusters }[]>([]);
  const raf = useRef(0);
  const [popMode, setPopMode] = useState<CardMode>("open");
  const [grpMode, setGrpMode] = useState<CardMode>("open");
  /** alege un contor (sau îl deselectează cu null): pagina primește și poziția lui, pentru săgețile spre antene */
  const pick = useCallback((name: string | null) => {
    const d = live.current.data, i = name !== null && d ? d.p.n.indexOf(name) : -1;
    onPick(name !== null && d && i >= 0 ? { id: name, name, la: d.p.la[i], lo: d.p.lo[i] } : null);
  }, [onPick]);
  /** detaliile contorului ales (adresă, antene care îl aud), din datele SCADA + cele primite prin API */
  const [info, setInfo] = useState<{ name: string; v: AntenneDevice | null } | null>(null);
  useEffect(() => {
    if (!picked) return;
    const ac = new AbortController();
    void gwGet<AntenneDevice>(`/api/antene?device=${encodeURIComponent(picked)}`, ac.signal, 20_000).then((v) => { if (!ac.signal.aborted) setInfo({ name: picked, v }); });
    return () => ac.abort();
  }, [picked]);
  const dev = info && info.name === picked ? info.v : null;
  /** grupul de contoare din ACELAȘI loc (aceleași coordonate, ex. un bloc), pe care s-a apăsat: harta nu le mai poate despărți, deci se arată lista lor; + textul de căutare din listă */
  const [grp, setGrp] = useState<number | null>(null);
  const [gq, setGq] = useState("");
  // pe telefon legenda pornește strânsă (altfel acoperă harta)
  const [legend, setLegend] = useState(() => typeof window !== "undefined" && !window.matchMedia("(max-width: 640px)").matches);

  const draw = useCallback(() => {
    raf.current = 0;
    const cv = cvRef.current, { data: d, shown, picked: pk } = live.current;
    if (!map || !cv || !d) return;
    const p = d.p, size = map.getSize(), dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(size.x * dpr) || cv.height !== Math.round(size.y * dpr)) {
      cv.width = Math.round(size.x * dpr); cv.height = Math.round(size.y * dpr); cv.style.width = `${cv.width / dpr}px`; cv.style.height = `${cv.height / dpr}px`; // exact pe pixelii ecranului, fără reeșantionare
    }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    // se desenează în pixeli ai ecranului (nu în pixeli CSS): pe ecrane cu scalare (125 %, telefoane) coordonatele fracționare ar încețoșa cifrele și marginile
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const z = map.getZoom();
    let cl = cache.current.find((c) => c.zoom === z)?.cl;
    if (!cl) { cl = buildClusters(p.la, p.lo, shown, z, z >= NO_CLUSTER_ZOOM ? 0 : CELL); cache.current = [{ zoom: z, cl }, ...cache.current].slice(0, 4); }
    const c0 = map.project(map.getCenter(), z), ox = c0.x - size.x / 2, oy = c0.y - size.y / 2;
    const dot = dotFor(z);
    const snap = (v: number) => Math.round(v * dpr); // pixel întreg al ecranului
    const lw = Math.max(1, Math.round(2 * dpr));
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = `700 ${Math.round(13 * dpr)}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
    ctx.lineWidth = lw; ctx.strokeStyle = "#ffffff";
    let ring: [number, number] | null = null;
    for (let c = 0; c < cl.n; c++) {
      const sx = snap(cl.x[c] - ox), sy = snap(cl.y[c] - oy);
      if (sx < -30 * dpr || sx > cv.width + 30 * dpr || sy < -30 * dpr || sy > cv.height + 30 * dpr) continue;
      const n = cl.cnt[c];
      ctx.beginPath();
      if (n === 1) {
        const i = cl.rep[c];
        ctx.arc(sx, sy, dot * dpr, 0, 6.2832); ctx.fillStyle = ACT_COLORS[bandOfLast(p.a[i], d.now)]; ctx.fill(); ctx.stroke();
        if (pk !== null && p.n[i] === pk) ring = [sx, sy];
      } else {
        ctx.arc(sx, sy, radiusFor(n) * dpr, 0, 6.2832); ctx.fillStyle = ACCENT; ctx.fill(); ctx.stroke(); ctx.fillStyle = "#ffffff"; ctx.fillText(compact(n), sx, sy + Math.round(dpr * 0.5));
      }
    }
    if (ring) {
      ctx.beginPath(); ctx.arc(ring[0], ring[1], (dot + 5) * dpr, 0, 6.2832);
      ctx.lineWidth = Math.round(4.5 * dpr); ctx.strokeStyle = "#ffffff"; ctx.stroke();
      ctx.lineWidth = Math.round(2.5 * dpr); ctx.strokeStyle = ACCENT; ctx.stroke();
    }
  }, [map]);
  const schedule = useCallback(() => { if (!raf.current) raf.current = requestAnimationFrame(draw); }, [draw]);

  useEffect(() => {
    const ac = new AbortController();
    const load = () => {
      if (document.visibilityState !== "visible") return;
      void gwGet<Pts>("/api/antene?points=1", ac.signal, REFRESH_MS - 5000).then((p) => { if (p && Array.isArray(p.la) && Array.isArray(p.a)) setData({ p, now: Date.now() }); });
    };
    load();
    const iv = setInterval(load, REFRESH_MS);
    return () => { clearInterval(iv); ac.abort(); };
  }, []);

  const view = useMemo(() => {
    if (!data) return null;
    const sel = selected ? data.p.gw.findIndex((g) => g.id === selected) : -1;
    // antena aleasă fără contoare cu poziție: nimic de arătat (nu toate contoarele)
    const shown = selected && sel < 0 ? new Int32Array(0) : shownOf(data.p, sel, query);
    const band = [0, 0, 0, 0];
    for (let k = 0; k < shown.length; k++) band[bandOfLast(data.p.a[shown[k]], data.now)]++;
    return { shown, band, name: sel >= 0 ? data.p.gw[sel].name : "", selected: !!selected };
  }, [data, selected, query]);

  useEffect(() => {
    live.current = { data, shown: view?.shown ?? new Int32Array(0), picked: live.current.picked };
    cache.current = [];
    schedule();
  }, [data, view, schedule]);

  useEffect(() => { live.current.picked = picked; schedule(); }, [picked, schedule]);

  useEffect(() => {
    const cv = cvRef.current;
    if (!map || !cv) return;
    const clear = () => { const x = cv.getContext("2d"); if (x) { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, cv.width, cv.height); } };
    map.on("move zoom viewreset resize zoomend", schedule);
    map.on("zoomstart", clear);
    /* click pe un grup: se mărește pe el; click pe un contor: cardul lui mic */
    const onClick = (e: L.LeafletMouseEvent) => {
      const d = live.current.data;
      const z = map.getZoom(), cl = cache.current.find((c) => c.zoom === z)?.cl;
      if (!d || !cl) return;
      const c0 = map.project(map.getCenter(), z), size = map.getSize(), ox = c0.x - size.x / 2, oy = c0.y - size.y / 2;
      const px = e.containerPoint.x, py = e.containerPoint.y;
      let best = -1, bd = Infinity;
      for (let c = 0; c < cl.n; c++) {
        const dist = Math.hypot(cl.x[c] - ox - px, cl.y[c] - oy - py);
        if (dist <= (cl.cnt[c] === 1 ? dotFor(z) : radiusFor(cl.cnt[c])) + 5 && dist < bd) { bd = dist; best = c; }
      }
      if (best < 0) { pick(null); setGrp(null); return; }
      if (cl.cnt[best] > 1 && z >= NO_CLUSTER_ZOOM) { pick(null); setGq(""); setGrpMode("open"); setGrp(spotKey(d.p.la[cl.rep[best]], d.p.lo[cl.rep[best]])); return; }
      setGrp(null);
      if (cl.cnt[best] > 1) { pick(null); map.flyTo(map.unproject([cl.x[best], cl.y[best]], z), Math.min(map.getMaxZoom(), z + (z >= NO_CLUSTER_ZOOM ? 1 : 2)), { duration: 0.4 }); return; }
      setPopMode("open");
      pick(d.p.n[cl.rep[best]]);
    };
    map.on("click", onClick);
    schedule();
    return () => { map.off("move zoom viewreset resize zoomend", schedule); map.off("zoomstart", clear); map.off("click", onClick); if (raf.current) cancelAnimationFrame(raf.current); raf.current = 0; clear(); };
  }, [map, schedule, pick]);

  /** contoarele din locul ales (după numărul contorului), pentru lista de grup */
  const grpList = useMemo(() => {
    if (grp === null || !data || !view) return null;
    const out: number[] = [];
    for (let k = 0; k < view.shown.length; k++) { const i = view.shown[k]; if (spotKey(data.p.la[i], data.p.lo[i]) === grp) out.push(i); }
    out.sort((a, b) => data.p.n[a].localeCompare(data.p.n[b], "ro", { numeric: true }));
    return out;
  }, [grp, data, view]);
  const grpShown = useMemo(() => {
    if (!grpList || !data) return [];
    const q = gq.trim().toLowerCase();
    return q ? grpList.filter((i) => data.p.n[i].toLowerCase().includes(q)) : grpList;
  }, [grpList, data, gq]);
  const GRP_MAX = 300;
  const at = data && picked !== null ? data.p.n.indexOf(picked) : -1;
  const card = data && at >= 0 ? { name: data.p.n[at], gw: data.p.g[at] >= 0 ? data.p.gw[data.p.g[at]].name : null, rssi: data.p.rs[at], last: data.p.a[at], band: bandOfLast(data.p.a[at], data.now), la: data.p.la[at], lo: data.p.lo[at] } : null;
  const title = !view ? "" : view.selected ? `${nf.format(view.shown.length)} contoare auzite${view.name ? ` de ${view.name}` : ""}` : `${nf.format(view.shown.length)} contoare pe hartă`;

  return (
    <>
      <canvas ref={cvRef} className="gw-meters" aria-hidden="true" />
      {sideEl && data && grpList && grpList.length > 0 && createPortal(
        <MapCard mode={grpMode} setMode={setGrpMode} icon={<IcoMeter />} label={`${grpList.length} contoare în același loc`} className="map-popup" role="dialog"
          title={`${nf.format(grpList.length)} contoare în același loc`} sub="aceleași coordonate (de ex. o clădire): alege unul">
          <input className="gw-mgrp-q" type="search" inputMode="search" placeholder="caută contor" aria-label="Caută contor în listă" value={gq} onChange={(e) => setGq(e.target.value)} />
          <ul className="map-grp">
            {grpShown.slice(0, GRP_MAX).map((i) => {
              const band = bandOfLast(data.p.a[i], data.now);
              return (
                <li key={data.p.n[i]}>
                  <button type="button" className={`map-grp-b${picked === data.p.n[i] ? " on" : ""}`} onClick={() => { setPopMode("open"); pick(data.p.n[i]); if (window.matchMedia("(max-width: 640px)").matches) setGrpMode("bar"); }}>
                    <span className="gw-adot" style={{ background: ACT_COLORS[band] }} aria-hidden="true" />
                    <span className="cell-main">{data.p.n[i]}</span>
                    <span className="cell-sub">{data.p.a[i] > 0 ? `${ACT_SHORT[band]} · ${when(data.p.a[i])}` : "fără activitate"}</span>
                  </button>
                </li>
              );
            })}
            {grpShown.length === 0 && <li className="cell-sub" style={{ padding: "6px 4px" }}>niciun contor cu „{gq}”</li>}
            {grpShown.length > GRP_MAX && <li className="cell-sub" style={{ padding: "6px 4px" }}>…încă {nf.format(grpShown.length - GRP_MAX)}; caută după număr ca să îl găsești</li>}
          </ul>
          <div className="map-btns"><button type="button" className="btn btn-sm" onClick={() => { setGrp(null); pick(null); }}>Închide lista</button></div>
        </MapCard>,
        sideEl,
      )}
      {sideEl && card && createPortal(
        <MapCard mode={popMode} setMode={setPopMode} icon={<IcoMeter />} label={`Contor ${card.name}`} className="map-popup" role="dialog" title={`Contor ${card.name}`} sub={dev?.meter.address ?? ACT_SHORT[card.band]}>
          <dl className="gw-kv" style={{ margin: "8px 0", fontSize: 12.5 }}>
            <span>Ultima activitate</span>
            <b className="gw-mrow"><span className="gw-adot" style={{ background: ACT_COLORS[card.band] }} aria-hidden="true" />{card.last > 0 ? `${ACT_SHORT[card.band]} · ${when(card.last)}` : "necunoscută"}</b>
            <span>Adresă</span><b>{dev?.meter.address ?? "—"}</b>
            <span>Locație</span><b className="mono">{card.la.toFixed(6)}, {card.lo.toFixed(6)}</b>
            <span>Antenă principală</span>
            <b>{card.gw ? `${card.gw}${card.rssi ? ` · ${card.rssi} dBm` : ""}${dev?.gateways.find((g) => g.primary)?.km != null ? ` · ${dev.gateways.find((g) => g.primary)?.km} km` : ""}` : "nicio antenă (încă)"}</b>
            <span>Antene care îl aud</span><b>{dev ? nf.format(dev.gateways.length) : "…"}</b>
          </dl>
          <div className="map-btns">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpen(card.name)}>Deschide în Contoare</button>
            {(() => { const l = mapLinks(card.la, card.lo); return (<><a className="btn btn-sm" href={l.google} target="_blank" rel="noopener noreferrer">Google Maps</a><a className="btn btn-sm" href={l.waze} target="_blank" rel="noopener noreferrer">Waze</a></>); })()}
          </div>
          <div className="map-btns"><button type="button" className="btn btn-sm" onClick={() => pick(null)}>Deselectează contorul</button></div>
        </MapCard>,
        sideEl,
      )}
      {view && (
        <div className={`gw-mleg${legend ? "" : " gw-mleg-min"}`} aria-label="Legenda contoarelor">
          <button type="button" className="gw-mleg-t" aria-expanded={legend} onClick={() => setLegend((v) => !v)}>
            <span role="status" aria-live="polite">{title}</span>
            <span aria-hidden="true">{legend ? "▾" : "▴"}</span>
          </button>
          {legend && (
            <>
              {ACT_SHORT.map((label, k) => (
                <div key={label} className="gw-mleg-row">
                  <span className="gw-adot" style={{ background: ACT_COLORS[k] }} aria-hidden="true" />
                  <span>{k === 0 ? "date în ultimele 24 h" : k === 1 ? "acum 1–7 zile" : k === 2 ? "mai vechi de 7 zile" : "fără activitate"}</span>
                  <b>{nf.format(view.band[k])}</b>
                </div>
              ))}
              <div className="gw-mleg-row"><span className="gw-adot" style={{ background: ACCENT }} aria-hidden="true" /><span>grup (click = mărește)</span><b /></div>
              {view.selected && <div className="gw-mleg-note">culoarea liniei = semnalul antenei</div>}
            </>
          )}
        </div>
      )}
    </>
  );
}
