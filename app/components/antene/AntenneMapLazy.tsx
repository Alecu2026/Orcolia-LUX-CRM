"use client";

import dynamic from "next/dynamic";

/** Leaflet folosește `document` la import, deci harta se încarcă doar în browser (nu la randarea pe server). */
const AntenneMap = dynamic(() => import("./AntenneMap"), { ssr: false, loading: () => <div className="h-[60dvh] animate-pulse rounded-xl bg-[var(--color-surface-2)]" aria-busy="true" /> });

export default function AntenneMapLazy() {
  return <AntenneMap />;
}
