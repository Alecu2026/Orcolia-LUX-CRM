"use client";

import { useState } from "react";
import { mapLinks, type ScadaInfo } from "@/lib/scada-meters";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateTag } from "@/lib/i18n/t";
import { Item, Section } from "./MeterBits";
import PhotoLightbox, { type LightboxItem } from "./PhotoLightbox";

const link = "font-medium text-brand underline-offset-2 hover:underline";

/**
 * „Locație, antenă și poză (SCADA)”: ce se știe din ThingsBoard despre contor (după numărul lui) — poziția pe hartă, adresa de montare, antena care îl aude (nume, semnal, distanță),
 * ultima transmisie și poza contorului. Nu apare deloc dacă contorul nu e în SCADA. Folosit în pop-up-ul contorului și pe pagina lui.
 */
export default function MeterScadaSection({ scada }: { scada: ScadaInfo | null | undefined }) {
  const t = useT();
  const tag = dateTag(useLocale());
  /** poza deschisă în fereastra separată, cu mărire: poziția ei în lista afișată (null = închisă) */
  const [open, setOpen] = useState<number | null>(null);
  if (!scada) return null;
  const when = (ms: number | null) => (ms && ms > 0 ? new Date(ms).toLocaleString(tag, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : null);
  const links = scada.la !== null && scada.lo !== null ? mapLinks(scada.la, scada.lo) : null;
  const photo = `/api/contoare/scada/photo?key=${encodeURIComponent(scada.key)}${scada.photoAt ? `&v=${scada.photoAt}` : ""}`;
  const base = `/api/contoare/scada/photo?key=${encodeURIComponent(scada.key)}`;
  // galeria (toate pozele din istoricul SCADA, cea mai veche prima): când există, fereastra mărită le arată pe toate; poza principală e ultima
  const dayOf = (ms: number) => new Date(ms).toLocaleDateString(tag, { day: "2-digit", month: "2-digit", year: "numeric" });
  const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit" });
  // pozele pe ZILE (cea mai recentă zi prima; în fiecare zi, în ordinea în care au fost făcute): de obicei setul de la montare — contorul nou, cel vechi, montajul, indexul, actul
  const groups: { day: string; at: number; items: { n: number; at: number; flat: number }[] }[] = [];
  for (const [n, at] of scada.gallery.map((x, i) => [i, x] as const).reverse()) {
    const day = dayOf(at);
    let g = groups.find((x) => x.day === day);
    if (!g) groups.push((g = { day, at, items: [] }));
    g.items.unshift({ n, at, flat: 0 });
  }
  const shown = groups.flatMap((g) => g.items);
  shown.forEach((it, i) => { it.flat = i; });
  const gallery: LightboxItem[] = shown.map((it) => ({ src: `${base}&n=${it.n}`, caption: `${t("Poza din {date}", { date: when(it.at) ?? "" })}` }));
  const caption = scada.photoAt ? t("Poza din {date}", { date: when(scada.photoAt) ?? "" }) : t("Poza contorului");
  return (
    <Section title={t("Locație, antenă și poză (SCADA)")}>
      <Item label={t("Locație")} value={scada.la !== null && scada.lo !== null ? <span className="font-mono">{scada.la.toFixed(6)}, {scada.lo.toFixed(6)}</span> : null} />
      {links && (
        <Item
          label={t("Deschide în hartă")}
          value={
            <span className="inline-flex flex-wrap justify-end gap-x-3 gap-y-1">
              <a className={link} href={links.osm} target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
              <a className={link} href={links.google} target="_blank" rel="noopener noreferrer">Google Maps</a>
              <a className={link} href={links.waze} target="_blank" rel="noopener noreferrer">Waze</a>
            </span>
          }
        />
      )}
      <Item label={t("Adresa montării (SCADA)")} value={scada.address} />
      {/* numele antenei și distanța vin doar pentru super-administrator (serverul le scoate pentru ceilalți): fără ele, rândurile nu apar deloc; semnalul se vede pentru toți */}
      {scada.gw?.name ? <Item label={t("Antenă")} value={scada.gw.name} /> : null}
      <Item label={t("Semnal (RSSI / SNR)")} value={scada.gw && scada.gw.rssi !== null ? `${scada.gw.rssi} dBm${scada.gw.snr !== null ? ` / ${scada.gw.snr} dB` : ""}` : null} />
      {scada.gw?.km != null ? <Item label={t("Distanță până la antenă")} value={`${scada.gw.km.toLocaleString(tag)} km`} /> : null}
      <Item label={t("Ultima transmisie (la preluarea din SCADA)")} value={when(scada.gw?.at ?? null) ?? when(scada.lastActivity)} />{/* fără antenă = ultima activitate a contorului */}
      <div className="px-3 py-2">
        {gallery.length > 1 ? (
          <div className="space-y-3">
            {groups.map((g) => (
              <div key={g.day}>
                <div className="mb-1 flex items-baseline justify-between gap-2 text-[11px] text-ink-soft">
                  <span className="text-[12px] font-semibold text-ink">{g.day}</span>
                  <span>{t("{n} poze", { n: g.items.length })}</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-5">
                  {g.items.map((it) => (
                    <button key={it.n} type="button" onClick={() => setOpen(it.flat)} className="relative aspect-square cursor-zoom-in overflow-hidden rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-2)] focus-visible:outline-2 focus-visible:outline-brand" aria-haspopup="dialog" aria-label={`${t("Poza din {date}", { date: when(it.at) ?? "" })}`} title={t("Deschide poza mărită")}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- poza e servită autentificat de aplicație, deja micșorată */}
                      <img src={`${base}&n=${it.n}&w=360`} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
                      <span className="absolute inset-x-0 bottom-0 bg-black/50 px-1 py-0.5 text-center text-[10px] text-white">{timeOf(it.at)}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : scada.hasPhoto || gallery.length === 1 ? (
          <button type="button" onClick={() => setOpen(0)} className="block w-full cursor-zoom-in text-left" aria-haspopup="dialog" title={t("Deschide poza mărită")}>
            {/* eslint-disable-next-line @next/next/no-img-element -- poza e servită autentificat de aplicație, deja micșorată */}
            <img src={gallery.length === 1 ? gallery[0].src : photo} alt={t("Poza contorului")} loading="lazy" className="h-40 w-full rounded-lg border border-[var(--color-line)] object-cover sm:w-64" />
            <span className="mt-1 block text-[11px] text-ink-soft">{caption}</span>
          </button>
        ) : (
          <p className="text-[12px] text-ink-soft">{t("Poza contorului nu a fost adusă încă din SCADA.")}</p>
        )}
      </div>
      {open !== null && <PhotoLightbox items={gallery.length ? gallery : [{ src: photo, caption }]} start={Math.min(open, Math.max(0, gallery.length - 1))} alt={t("Poza contorului")} onClose={() => setOpen(null)} />}
    </Section>
  );
}
