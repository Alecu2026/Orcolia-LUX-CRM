"use client";

import { useEffect } from "react";

/**
 * Paginile device-urilor se afișează în CRM într-un cadru izolat (origine „null”, vezi lib/services/device-proxy.ts). Dacă pagina unui device ajunge totuși, din cod, la o adresă a CRM-ului
 * („/index.asp” calculat), în cadru apare login-ul sau pagina 404 a CRM-ului. Aici o recunoaștem și anunțăm cadrul-părinte (DeviceViewer sau scriptul din pagina device-ului),
 * care încarcă adresa respectivă prin proxy. În afara cadrelor izolate nu face nimic.
 */
export function FrameEscape() {
  useEffect(() => {
    if (window.parent === window || window.origin !== "null") return;
    const url = new URL(window.location.href);
    const next = url.pathname === "/login" ? url.searchParams.get("next") : null;
    const path = next ?? url.pathname + url.search;
    if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/api/dp/")) return;
    window.parent.postMessage({ crmEscape: path }, "*");
  }, []);
  return null;
}
