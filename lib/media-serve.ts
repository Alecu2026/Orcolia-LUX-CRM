import "server-only";

// Fișierele din conversații (poze, videoclipuri, mesaje vocale) se dau browserului printr-o rută proprie, după autentificare.
// Doar tipurile care se pot reda în pagină au „inline”; orice altceva se descarcă (nu se execută din domeniul aplicației).

export const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp)$/i;
export const VIDEO_TYPE = /^video\/(mp4|webm|quicktime|ogg|3gpp)$/i;
export const AUDIO_TYPE = /^audio\/(mpeg|mp3|ogg|opus|mp4|x-m4a|m4a|aac|webm|wav|x-wav|3gpp|amr)$/i;
export const PLAYABLE_TYPE = (t: string): boolean => IMAGE_TYPE.test(t) || VIDEO_TYPE.test(t) || AUDIO_TYPE.test(t);

/** „audio/ogg; codecs=opus” → „audio/ogg”. */
export const baseType = (t: string | null | undefined): string => (t ?? "").split(";")[0].trim().toLowerCase();

/** Tipul după primii octeți (unele surse nu dau tipul); null = nu e un format pe care îl redăm. */
export function sniffType(b: Uint8Array): string | null {
  const s = (i: number, str: string) => str.split("").every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && s(1, "PNG")) return "image/png";
  if (s(0, "GIF8")) return "image/gif";
  if (s(0, "RIFF") && s(8, "WEBP")) return "image/webp";
  if (s(0, "RIFF") && s(8, "WAVE")) return "audio/wav";
  if (s(0, "OggS")) return "audio/ogg";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (s(4, "ftyp")) return s(8, "M4A ") || s(8, "M4B ") ? "audio/mp4" : s(8, "qt  ") ? "video/quicktime" : "video/mp4";
  if (s(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (s(0, "#!AMR")) return "audio/amr";
  return null;
}

/** Răspunde cu fișierul, cu suport pentru „Range” (fără el videoclipurile nu se pot derula, iar Safari nu le redă deloc). */
export function serveBytes(req: Request, bytes: Uint8Array, type: string, cache = "private, max-age=86400"): Response {
  const playable = PLAYABLE_TYPE(type);
  const headers: Record<string, string> = {
    "Content-Type": playable ? type : "application/octet-stream",
    "Content-Disposition": playable ? "inline" : "attachment",
    "Cache-Control": cache,
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
  };
  const size = bytes.length;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (!range || (!range[1] && !range[2])) return new Response(bytes as BodyInit, { headers: { ...headers, "Content-Length": String(size) } });
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  let end = range[1] && range[2] ? Number(range[2]) : size - 1;
  end = Math.min(end, size - 1);
  if (!Number.isFinite(start) || start > end || start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  start = Math.max(0, start);
  return new Response(bytes.subarray(start, end + 1) as BodyInit, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
}
