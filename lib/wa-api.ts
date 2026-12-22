// Cererea primită de la o altă aplicație (POST /api/whatsapp/send): mai multe forme se acceptă, toate ajung la aceeași listă de mesaje { număr, text, nume }.
//
//   { "phone": "069123456", "message": "Bună!" }                                  un număr
//   { "phones": ["069123456", "079654321"], "message": "Bună!" }                  mai multe numere, același mesaj
//   { "messages": [ { "phone": "069123456", "message": "A" }, { "phone": "079654321", "message": "B" } ] }   fiecare cu mesajul lui
//   [ { "phone": "069123456", "message": "A" }, { "phone": "079654321", "message": "B" } ]                  aceeași listă, direct
//
// Câmpurile au și nume alternative: număr = phone / phones / to / number / numbers / telefon, text = message / text / body / mesaj, nume = name / nume (pentru {nume} din text).

export type ParsedItem = { phone: string; text: string; name: string | null };
export type Parsed = { ok: true; items: ParsedItem[] } | { ok: false; error: string };

const PHONE_KEYS = ["phone", "phones", "to", "number", "numbers", "telefon"] as const;
const TEXT_KEYS = ["message", "text", "body", "mesaj"] as const;
const NAME_KEYS = ["name", "nume"] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function pick(o: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  return undefined;
}

/** Numerele dintr-un câmp: un text (poate cu mai multe numere separate prin virgulă), o listă de texte / numere sau o listă de obiecte { phone, name }. */
function phonesOf(v: unknown): { phone: string; name: string | null }[] | null {
  if (v === undefined) return [];
  if (typeof v === "string" || typeof v === "number") return [{ phone: String(v), name: null }];
  if (!Array.isArray(v)) return null;
  const out: { phone: string; name: string | null }[] = [];
  for (const x of v) {
    if (typeof x === "string" || typeof x === "number") out.push({ phone: String(x), name: null });
    else if (isObj(x)) {
      const p = pick(x, PHONE_KEYS);
      const n = pick(x, NAME_KEYS);
      if (typeof p !== "string" && typeof p !== "number") return null;
      out.push({ phone: String(p), name: typeof n === "string" && n.trim() ? n.trim().slice(0, 200) : null });
    } else return null;
  }
  return out;
}

const textOf = (v: unknown): string | null | undefined => (v === undefined ? undefined : typeof v === "string" ? v : null);

export function parseSendBody(body: unknown): Parsed {
  let defaults: { text?: string } = {};
  let entries: unknown[];
  if (Array.isArray(body)) entries = body;
  else if (isObj(body)) {
    if (Array.isArray(body.messages)) {
      const t = textOf(pick(body, TEXT_KEYS));
      if (t === null) return { ok: false, error: "Câmpul „message” trebuie să fie text." };
      defaults = { text: t };
      entries = body.messages;
    } else entries = [body];
  } else return { ok: false, error: "Trimite un obiect JSON cu „phone” și „message”, sau o listă de astfel de obiecte." };

  if (!entries.length) return { ok: false, error: "Lista de mesaje e goală." };
  const items: ParsedItem[] = [];
  for (const [i, e] of entries.entries()) {
    const where = entries.length > 1 ? ` (mesajul ${i + 1})` : "";
    if (!isObj(e)) return { ok: false, error: `Fiecare mesaj trebuie să fie un obiect cu „phone” și „message”${where}.` };
    const phones = phonesOf(pick(e, PHONE_KEYS));
    if (phones === null) return { ok: false, error: `Numerele trebuie să fie text sau o listă de numere${where}.` };
    if (!phones.length) return { ok: false, error: `Lipsește numărul de telefon („phone”)${where}.` };
    const t = textOf(pick(e, TEXT_KEYS));
    if (t === null) return { ok: false, error: `Câmpul „message” trebuie să fie text${where}.` };
    const text = t ?? defaults.text;
    if (text === undefined) return { ok: false, error: `Lipsește mesajul („message”)${where}.` };
    const nm = pick(e, NAME_KEYS);
    const own = typeof nm === "string" && nm.trim() ? nm.trim().slice(0, 200) : null;
    for (const p of phones) items.push({ phone: p.phone, text, name: p.name ?? own });
  }
  return { ok: true, items };
}
