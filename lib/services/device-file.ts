import "server-only";
import * as XLSX from "xlsx";
import { mapDeviceTable, type MappedDevices } from "../devices";

/** Fișier Excel / CSV → device-uri (prima foaie). Păstrează culoarea de fundal a celulei „Locație”. */
export function parseDeviceFile(buffer: ArrayBuffer): MappedDevices {
  const wb = XLSX.read(buffer, { type: "array", cellStyles: true, raw: true, codepage: 65001 });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws?.["!ref"]) return { rows: [], extraHeaders: [], hasHeader: false };
  const range = XLSX.utils.decode_range(ws["!ref"]);
  const cellAt = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c })] as XLSX.CellObject | undefined;
  const height = Math.min(range.e.r - range.s.r, 5000);
  const width = Math.min(range.e.c - range.s.c, 80);
  const table: string[][] = [];
  for (let r = 0; r <= height; r++) {
    const line: string[] = [];
    for (let c = 0; c <= width; c++) {
      const cell = cellAt(r, c);
      if (!cell || cell.v == null) line.push("");
      // numerele lungi (SIM, telefon) nu se iau formatate „8.9E+18”
      else if (cell.t === "n" && Number.isInteger(cell.v) && /e\+/i.test(cell.w ?? "")) line.push((cell.v as number).toFixed(0));
      else line.push(String(cell.t === "s" ? cell.v : (cell.w ?? cell.v)).replace(/^﻿/, ""));
    }
    table.push(line);
  }
  return mapDeviceTable(table, (r, c) => {
    const s = cellAt(r, c)?.s as { patternType?: string; fgColor?: { rgb?: string } } | undefined;
    const rgb = s?.patternType === "solid" ? s.fgColor?.rgb?.slice(-6) : undefined;
    return rgb && /^[0-9a-f]{6}$/i.test(rgb) && !/^(ffffff|000000)$/i.test(rgb) ? `#${rgb.toLowerCase()}` : undefined;
  });
}
