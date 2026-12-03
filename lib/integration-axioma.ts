/**
 * Decodorul cadrelor contoarelor Axioma W1 (LoRaWAN, fPort 100), pentru uplink-urile BRUTE primite pe API (payload-ul vine necodificat: `data` base64, iar `object` are doar octeții).
 * Fără rețea, fără baze de date: funcții pure. Formatul a fost dedus din datele reale ale SCADA și verificat pe TOATE cele 8002 de contoare (7833 de cadre, toate de 47 de octeți):
 *
 *   octeți 0–3    momentul cadrului (secunde Unix, little-endian)
 *   octet  4      stare (0x00 = normal; alți biți = avertismente ale contorului)
 *   octeți 5–8    volumul CURENT, în litri (u32 LE)  ← volumul contorului acum; m³ = litri / 1000
 *   octeți 9–12   momentul de început al seriei orare
 *   octeți 13–16  volumul la începutul seriei orare, în litri
 *   octeți 17–46  15 diferențe orare de volum, în litri (u16 LE fiecare)
 *
 * Verificare de integritate: volumul curent nu poate fi mai mic decât (volumul de la început + suma diferențelor orare): diferența (de obicei câțiva litri) e consumul de la ultima oră
 * rotundă. Un cadru care nu respectă asta, sau cu o diferență absurdă, NU dă volum (se păstrează pentru procesare ulterioară, nu se scrie o citire greșită).
 * SCADA arată `w1_Current_Volume_m3` = valoarea orară (volumul de la ultima oră rotundă, cu câțiva litri în urma celui curent).
 */
export const W1_PORT = 100;
export const W1_LENGTH = 47;
/** consumul maxim plauzibil între ultima oră rotundă și momentul cadrului (litri): peste, cadrul e considerat corupt */
export const W1_MAX_SINCE_HOUR_L = 50_000;
/** volumul maxim acceptat (litri): 99.999 m³ */
const W1_MAX_L = 99_999_999;

export type W1Frame = {
  /** momentul cadrului (ms), din ceasul contorului */
  time: number;
  status: number;
  /** volumul curent, în litri */
  volumeL: number;
  /** volumul curent, în m³ (3 zecimale) */
  volumeM3: number;
  /** volumul la începutul seriei orare, în litri */
  startVolumeL: number;
  /** diferențele orare, în litri */
  deltasL: number[];
};

const u32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);

/** Octeții payload-ului unui uplink: `data` (base64) sau `object.data` / `object.data1` (hex). null dacă lipsesc. */
export function w1BytesOf(x: Record<string, unknown>): Uint8Array | null {
  const obj = typeof x.object === "object" && x.object !== null ? (x.object as Record<string, unknown>) : {};
  const d = x.data;
  if (typeof d === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(d) && d.length >= 8 && d.length <= 400) {
    try {
      return new Uint8Array(Buffer.from(d, "base64"));
    } catch {
      /* se încearcă hex-ul */
    }
  }
  for (const k of ["data", "data1"]) {
    const h = obj[k];
    if (typeof h === "string" && /^([0-9a-fA-F]{2})+$/.test(h) && h.length <= 400) return new Uint8Array(Buffer.from(h, "hex"));
  }
  return null;
}

/** Cadrul de date W1 (47 de octeți) → volum și serie orară; null dacă nu e un cadru de date valid. */
export function decodeW1(bytes: Uint8Array | null): W1Frame | null {
  if (!bytes || bytes.length !== W1_LENGTH) return null;
  const volumeL = u32(bytes, 5);
  const startVolumeL = u32(bytes, 13);
  const deltasL: number[] = [];
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const d = u16(bytes, 17 + i * 2);
    deltasL.push(d);
    sum += d;
  }
  const hourly = startVolumeL + sum;
  if (volumeL > W1_MAX_L || volumeL < hourly || volumeL - hourly > W1_MAX_SINCE_HOUR_L) return null;
  return { time: u32(bytes, 0) * 1000, status: bytes[4], volumeL, volumeM3: Math.round(volumeL) / 1000, startVolumeL, deltasL };
}
