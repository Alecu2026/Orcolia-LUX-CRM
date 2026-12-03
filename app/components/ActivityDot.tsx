import { ACT_COLORS, type ActBand } from "@/lib/meter-activity";

/** Punctul de activitate: verde (sub 24 h), galben (1–7 zile), roșu (peste 7 zile), gri (necunoscut). */
export default function ActivityDot({ band, title }: { band: ActBand; title?: string }) {
  return <span role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} title={title} className="inline-block size-3 shrink-0 rounded-full align-[-1px]" style={{ background: ACT_COLORS[band] }} />;
}
