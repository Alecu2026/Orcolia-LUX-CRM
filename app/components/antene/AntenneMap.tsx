"use client";

import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "../integration/integration.css";
import type { GwQuery } from "@/lib/gw-filter";
import "./antene.css";
import AntenneTable from "./AntenneTable";
import GatewayLayer from "./GatewayLayer";
import MeterDots from "./MeterDots";

/**
 * HARTA DE TEST a antenelor (aceeași ca în moldovagaz): antenele ca romburi colorate după activitate (verde < 1 h, galben < 24 h, roșu mai vechi), iar la click pe o antenă se trag linii
 * spre contoarele auzite (verde = semnal bun, galben = mediu, roșu = slab; liniile se desenează pe un singur canvas, rapid și la mii de contoare), cu cardul antenei (eficiență, cel mai apropiat /
 * îndepărtat contor, ultimele cereri) și filtrul pe rază și perioadă. Nu e legată de harta principală. Datele vin din SCADA (ThingsBoard): pentru fiecare contor, antena ultimului lui mesaj,
 * cu poziția contorului și distanța (fără ele antenele apar, dar liniile spre contoare lipsesc); dedesubt, lista tuturor antenelor.
 */
const TILE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

/** harta se aduce sub antet: pe telefon încape întreagă între antet și bara de jos, inclusiv cardul din josul ei */
const showMap = (box: HTMLElement | null) => box?.closest(".mapwrap")?.scrollIntoView({ behavior: "smooth", block: "start" });
/** la deschidere și la click pe hartă pagina se mișcă doar pe telefon */
const alignMap = (box: HTMLElement | null) => {
  if (window.matchMedia("(max-width: 640px)").matches) showMap(box);
};

const FsIcon = ({ full }: { full: boolean }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {full ? <path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" /> : <path d="M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6" />}
  </svg>
);

export default function AntenneMap() {
  const router = useRouter();
  const boxRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const [sideEl, setSideEl] = useState<HTMLDivElement | null>(null);
  /** ecran complet: harta singură pe tot ecranul; butonul de sub „+ / −” îl pornește și îl oprește (și tasta Esc) */
  const [full, setFull] = useState(false);
  const [fsEl, setFsEl] = useState<HTMLElement | null>(null);
  const toggleFull = useCallback(() => {
    if (full) { setFull(false); return; }
    setFull(true);
    try { Promise.resolve(wrapRef.current?.requestFullscreen?.()).catch(() => undefined); } catch { /* fără ecran complet al browserului: rămâne acoperirea paginii */ }
  }, [full]);
  // pe telefon legenda pornește închisă (altfel acoperă jumătate din hartă); pe calculator e deschisă
  const [legend, setLegend] = useState(() => !window.matchMedia("(max-width: 640px)").matches);
  /** antena aleasă (click pe hartă sau pe un rând din tabel) și cererea de alegere din tabel */
  const [selected, setSelected] = useState<string | null>(null);
  const [pick, setPick] = useState<{ id: string; n: number } | null>(null);

  /** filtrul pornit al hărții (rază / perioadă), pentru punctele contoarelor */
  const [query, setQuery] = useState<GwQuery | null>(null);
  /** contorul ales pe hartă (click pe un punct sau din lista unui grup): i se desenează săgeți spre antenele care îl aud și are un card minimizabil */
  const [meter, setMeter] = useState<{ id: string; name: string; la: number; lo: number } | null>(null);
  const pickMeter = useCallback((m: { id: string; name: string; la: number; lo: number } | null) => setMeter(m), []);
  const dropMeter = useCallback(() => setMeter(null), []);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    // Cahul: toate antenele sunt în jurul orașului; harta se poate muta și mări liber
    const m = L.map(box, { center: [45.905, 28.2], zoom: 12, minZoom: 5, maxZoom: 19, zoomControl: true, preferCanvas: true, worldCopyJump: false });
    L.tileLayer(TILE, { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>' }).addTo(m);
    setMap(m);
    const ctl = new L.Control({ position: "topleft" });
    ctl.onAdd = () => {
      const d = L.DomUtil.create("div", "leaflet-bar leaflet-control");
      L.DomEvent.disableClickPropagation(d);
      L.DomEvent.disableScrollPropagation(d);
      setFsEl(d);
      return d;
    };
    ctl.addTo(m);
    const t0 = setTimeout(() => alignMap(box), 300);
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box);
    return () => { clearTimeout(t0); ro.disconnect(); m.remove(); setMap(null); setFsEl(null); };
  }, []);

  // ieșirea din ecranul complet a browserului (Esc, gest) închide și modul nostru
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    window.addEventListener("keydown", onKey);
    const html = document.documentElement, prev = html.style.overflow;
    html.style.overflow = "hidden"; // pagina de dedesubt nu se mai mișcă
    return () => {
      window.removeEventListener("keydown", onKey);
      html.style.overflow = prev;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [full]);

  return (
    <div className="integ antene">
      {/* înălțimea se pune pe cadru: cadrul hărții (flex: 1) o umple; pe telefon harta are cel puțin 60 % din ecran */}
      <div ref={wrapRef} className={`mapwrap${full ? " map-pseudo" : ""}`} style={full ? undefined : { height: "calc(100dvh - 200px)", minHeight: 520 }}>
        <div className="map-stage">
          <div ref={boxRef} className="map-leaflet" role="application" aria-label="Harta antenelor" />
          <MeterDots map={map} selected={selected} query={query} picked={meter?.name ?? null} onPick={pickMeter} sideEl={sideEl} onOpen={(name) => router.push(`/contoare?q=${encodeURIComponent(name)}`)} />
          <GatewayLayer
            map={map}
            enabled
            meterId={meter?.id ?? null}
            meterName={meter?.name ?? ""}
            meterLa={meter?.la ?? null}
            meterLo={meter?.lo ?? null}
            onOpen={(id) => router.push(`/contoare?q=${encodeURIComponent(id)}`)}
            onPickGateway={dropMeter}
            legend={legend}
            onCloseLegend={() => setLegend(false)}
            sideEl={sideEl}
            api="/api/antene"
            scada
            pick={pick}
            onQuery={setQuery}
            onSelect={(id) => { setSelected(id); if (id) alignMap(boxRef.current); }}
          />
          <div ref={setSideEl} className="map-side" />
          {fsEl && createPortal(
            <button type="button" className="map-fs" onClick={toggleFull} aria-label={full ? "Ieși din ecranul complet" : "Harta pe tot ecranul"} title={full ? "Ieși din ecranul complet (Esc)" : "Harta pe tot ecranul"}><FsIcon full={full} /></button>,
            fsEl,
          )}
        </div>
      </div>
      <AntenneTable
        selected={selected}
        onPick={(id) => {
          setPick((p) => ({ id, n: (p?.n ?? 0) + 1 }));
          showMap(boxRef.current); // harta e deasupra tabelului: se aduce în vedere ca alegerea să se vadă
        }}
      />
    </div>
  );
}
