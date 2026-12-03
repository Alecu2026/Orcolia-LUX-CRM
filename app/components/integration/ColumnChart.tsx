"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/context";

/**
 * Graficul cu bare verticale din moldovagaz (fără bibliotecă): o singură culoare, grilă hairline, bare ≤ 24 px cu capăt rotunjit, tooltip la hover.
 */
export const nf = new Intl.NumberFormat("ro-RO");
export const nf1 = new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 1 });
export function fmtAxis(n: number): string {
  if (n >= 1_000_000) return `${nf1.format(n / 1_000_000)} M`;
  if (n >= 10_000) return `${nf1.format(n / 1000)} K`;
  return nf.format(n);
}
export function niceMax(v: number): number {
  if (v <= 1) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Lățimea în pixeli a unui element (ResizeObserver): graficele se desenează la mărimea reală, nu scalate. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(Math.floor(el.clientWidth));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export type Tip = { x: number; y: number; title: string; value: string; sub?: string };
function TipBox({ tip, width }: { tip: Tip | null; width: number }) {
  if (!tip) return null;
  const left = Math.max(4, Math.min(width - 4, tip.x));
  return (
    <div className="tip" role="tooltip" style={{ left, top: tip.y, transform: `translate(${left > width - 150 ? "-100%" : left < 150 ? "0" : "-50%"}, -100%)` }}>
      <div className="tip-v">{tip.value}</div>
      <div className="tip-t">{tip.title}</div>
      {tip.sub && <div className="tip-s">{tip.sub}</div>}
    </div>
  );
}

export type Bar = { label: string; /** text scurt pe axă (implicit label) */ axis?: string; value: number; ghost: number; sub?: string };

function topRounded(x: number, y: number, w: number, h: number): string {
  const r = Math.max(0, Math.min(4, h, w / 2));
  return `M${x},${y + h}L${x},${y + r}Q${x},${y} ${x + r},${y}L${x + w - r},${y}Q${x + w},${y} ${x + w},${y + r}L${x + w},${y + h}Z`;
}

export function ColumnChart({
  bars,
  ariaLabel,
  height = 190,
  selected,
  onBar,
  onBrush,
  labelEvery,
  labelWidth = 64,
  unit,
}: {
  bars: Bar[];
  ariaLabel: string;
  height?: number;
  /** care bare sunt „active” (filtrate prin acest grafic); restul se estompează */
  selected?: (i: number) => boolean;
  onBar?: (i: number) => void;
  /** glisare peste un interval de bare */
  onBrush?: (from: number, to: number) => void;
  labelEvery?: number;
  /** lățimea rezervată unei etichete pe axă (px) */
  labelWidth?: number;
  /** unitatea valorii din hover (ex. „m³”, „contoare”) */
  unit?: string;
}) {
  const t = useT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const n = bars.length;
  const ML = 44, MR = 8, MT = 10, MB = 26;
  const pw = Math.max(20, w - ML - MR);
  const ph = height - MT - MB;
  const max = niceMax(Math.max(1, ...bars.map((b) => Math.max(b.value, b.ghost))));
  const band = pw / Math.max(1, n);
  const bw = Math.max(2, Math.min(24, band - 2));
  const y = (v: number) => MT + ph - (v / max) * ph;
  const anySel = !!selected && bars.some((_, i) => selected(i));
  const every = labelEvery ?? Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / labelWidth))));
  const interactive = !!(onBar || onBrush);

  const indexAt = useCallback((e: React.PointerEvent) => {
    const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n)));
  }, [n]);

  const tip: Tip | null =
    hover != null && bars[hover]
      ? { x: ML + (hover + 0.5) * band, y: Math.max(14, y(Math.max(bars[hover].value, 0)) - 6), title: bars[hover].label, value: `${nf.format(bars[hover].value)}${unit ? ` ${unit}` : ""}`, sub: bars[hover].ghost > bars[hover].value ? t("din {n} în total", { n: `${nf.format(bars[hover].ghost)} ${unit ?? ""}`.trim() }) : bars[hover].sub }
      : null;

  return (
    <div className="chart-wrap" ref={ref}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={ariaLabel} style={{ display: "block", touchAction: "pan-y" }}>
          {[0, 0.5, 1].map((t) => (
            <g key={t}>
              <line x1={ML} x2={ML + pw} y1={y(max * t)} y2={y(max * t)} stroke="var(--viz-grid)" strokeWidth={1} />
              <text x={ML - 6} y={y(max * t) + 4} textAnchor="end" className="ax">
                {fmtAxis(Math.round(max * t))}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const cx = ML + (i + 0.5) * band;
            const dim = anySel && !selected!(i);
            const showLabel = i % every === 0;
            return (
              <g key={i} opacity={dim ? 0.35 : 1}>
                {hover === i && <rect x={ML + i * band} y={MT} width={band} height={ph} fill="var(--viz-hover)" />}
                {b.ghost > b.value && b.ghost > 0 && <path d={topRounded(cx - bw / 2, y(b.ghost), bw, y(0) - y(b.ghost))} fill="var(--viz-ghost)" />}
                {b.value > 0 && <path d={topRounded(cx - bw / 2, y(b.value), bw, y(0) - y(b.value))} fill="var(--series-1)" />}
                {showLabel && (
                  <text x={cx} y={height - 8} textAnchor="middle" className="ax">
                    {b.axis ?? b.label}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={ML} x2={ML + pw} y1={y(0)} y2={y(0)} stroke="var(--viz-axis)" strokeWidth={1} />
          {drag && <rect x={ML + Math.min(drag.a, drag.b) * band} y={MT} width={(Math.abs(drag.b - drag.a) + 1) * band} height={ph} fill="var(--series-1)" opacity={0.14} stroke="var(--series-1)" strokeWidth={1} />}
          <rect
            x={ML}
            y={MT}
            width={pw}
            height={ph + 4}
            fill="transparent"
            style={{ cursor: interactive ? (onBrush ? "crosshair" : "pointer") : "default" }}
            onPointerDown={(e) => {
              if (!interactive) return;
              (e.currentTarget as SVGRectElement).setPointerCapture(e.pointerId);
              const i = indexAt(e);
              setDrag({ a: i, b: i });
            }}
            onPointerMove={(e) => {
              const i = indexAt(e);
              setHover(i);
              setDrag((d) => (d ? { a: d.a, b: i } : d));
            }}
            onPointerUp={(e) => {
              if (!drag) return;
              const i = indexAt(e);
              const a = Math.min(drag.a, i), b = Math.max(drag.a, i);
              setDrag(null);
              if (a === b) onBar?.(a);
              else if (onBrush) onBrush(a, b);
              else onBar?.(a);
            }}
            onPointerLeave={() => setHover(null)}
            onPointerCancel={() => setDrag(null)}
          />
        </svg>
      )}
      <TipBox tip={tip} width={w} />
    </div>
  );
}
