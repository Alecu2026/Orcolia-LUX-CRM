"use client";

import { useEffect, useMemo, useState } from "react";
import { activityView, type ActivityMap, type ActivityView } from "@/lib/meter-activity";

const EVERY_MS = 60_000;
type Data = { at: number; m: ActivityMap };
/** ultimul răspuns, păstrat cât aplicația rămâne deschisă: la revenirea pe pagină punctele apar imediat */
let memo: Data | null = null;

/** Activitatea contoarelor LoRaWAN, reîmprospătată în fiecare minut cât pagina e vizibilă. `null` până sosește prima dată. */
export function useMeterActivity(enabled: boolean): ActivityView | null {
  const [data, setData] = useState<Data | null>(() => memo);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/contoare/activitate"); // cu ETag: 304 când nu s-a schimbat nimic
        if (!r.ok) return;
        const j = (await r.json()) as Data;
        if (!j?.m) return;
        memo = j;
        if (alive) setData(j);
      } catch {
        /* fără rețea: rămân datele de dinainte */
      }
    };
    void load();
    const iv = setInterval(() => void load(), EVERY_MS);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [enabled]);
  return useMemo(() => (data ? activityView(data.m, data.at) : null), [data]);
}
