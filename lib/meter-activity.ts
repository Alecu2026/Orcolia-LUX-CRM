import { scadaKeysFor } from "./scada-meters";

/**
 * Activitatea contoarelor LoRaWAN, ca în moldovagaz: când a trimis contorul ultima dată ceva.
 * Verde = sub 24 h, galben = 1–7 zile, roșu = peste 7 zile, roșu închis = fără nicio activitate cunoscută (și ele inactive). Cod pur, folosit pe server și în browser.
 */
export const DAY_MS = 86_400_000;
/** 0 = sub 24 h · 1 = 1–7 zile · 2 = peste 7 zile · 3 = fără activitate cunoscută */
export type ActBand = 0 | 1 | 2 | 3;
export const bandOfLast = (last: number, now: number): ActBand => (last <= 0 ? 3 : now - last < DAY_MS ? 0 : now - last < 7 * DAY_MS ? 1 : 2);
export const ACT_COLORS = ["#0ca30c", "#fab219", "#d03b3b", "#a61e1e"] as const;
/** etichetele treptelor (chei de traducere) */
export const ACT_SHORT = ["<1 zi", "1<7 zile", ">7 zile", "fără activitate"] as const;
/** valorile filtrului de activitate, în ordinea treptelor */
export const ACT_VALUES = ["day", "week", "old", "none"] as const;
export type ActFilter = "" | (typeof ACT_VALUES)[number];

/** cheia contorului (numărul fără „S” și fără zerouri în față) → ultima activitate în ms (0 = necunoscută) */
export type ActivityMap = Record<string, number>;
export type MeterAct = { last: number };
/** activitatea pregătită pentru listă: `of` întoarce null pentru contoarele care nu sunt LoRaWAN; `now` = momentul la care se calculează treptele */
export type ActivityView = { now: number; of: (r: { contor: string }) => MeterAct | null };

/** Activitatea unui contor din CRM după numărul lui (întreg sau blocurile lui de cifre); null dacă nu e în datele LoRaWAN. */
export function activityFor(map: ActivityMap, contor: string): MeterAct | null {
  let best: MeterAct | null = null;
  for (const k of scadaKeysFor(contor)) {
    const v = map[k];
    if (v !== undefined && (!best || v > best.last)) best = { last: v };
  }
  return best;
}

/** O singură potrivire pe rând (lista are zeci de mii de contoare): rezultatul se ține minte pe obiectul rândului. */
export function activityView(map: ActivityMap, now: number): ActivityView {
  const memo = new WeakMap<object, MeterAct | null>();
  return {
    now,
    of: (r) => {
      let v = memo.get(r);
      if (v === undefined) {
        v = activityFor(map, r.contor);
        memo.set(r, v);
      }
      return v;
    },
  };
}
