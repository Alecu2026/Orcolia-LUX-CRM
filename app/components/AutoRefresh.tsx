"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Cât timp `active`, pagina se împrospătează singură (la câteva secunde, doar cu pagina la vedere): cifrele unei campanii în desfășurare. */
export default function AutoRefresh({ active, everyMs = 8000 }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [active, everyMs, router]);
  return null;
}
