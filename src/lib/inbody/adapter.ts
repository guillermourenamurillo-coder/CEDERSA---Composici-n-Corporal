// Adaptador InBody — importa CSV/XLSX y normaliza las mediciones.
// Marcado explícito: los valores importados llevan la bandera `providedByInBody`.
//
// Tanda 8: el encabezado puede no estar en la primera fila (LookinBody a veces
// antepone títulos): se toma como encabezado la primera de las 10 primeras
// filas con al menos dos columnas reconocidas. El CSV puede venir separado
// por comas, por punto y coma (Excel en español) o por tabuladores.
import * as XLSX from "xlsx";
import { parseRow, parseHeaders, type ParsedInBody } from "./parser";

export interface InBodyParseResult {
  records: (ParsedInBody & { providedByInBody: true; line: number })[];
  recognizedHeaders: { raw: string; field: string }[];
  unrecognizedHeaders: string[];
  recognizedCount: number;
}

const EMPTY: InBodyParseResult = {
  records: [],
  recognizedHeaders: [],
  unrecognizedHeaders: [],
  recognizedCount: 0,
};

function detectDelimiter(line: string): string {
  const count = (ch: string) => {
    let n = 0;
    let inQuote = false;
    for (const c of line) {
      if (c === '"') inQuote = !inQuote;
      else if (c === ch && !inQuote) n++;
    }
    return n;
  };
  const candidates = [",", ";", "\t"];
  return candidates.reduce((best, ch) => (count(ch) > count(best) ? ch : best), ",");
}

function splitLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuote && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuote = !inQuote;
      }
    } else if (c === delimiter && !inQuote) {
      result.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  result.push(cur);
  return result;
}

// Construye los registros a partir de una matriz de celdas (texto).
// `lineNumbers[i]` es el número de fila del archivo (1-based) de rows[i].
function recordsFromMatrix(rows: string[][], lineNumbers: number[]): InBodyParseResult {
  if (rows.length === 0) return EMPTY;
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    if (parseHeaders(rows[i]).filter((h) => h.field).length >= 2) {
      headerIdx = i;
      break;
    }
  }
  const headers = rows[headerIdx].map((h) => String(h ?? ""));
  const recognized = parseHeaders(headers);
  const recognizedHeaders = recognized
    .filter((h) => h.field)
    .map((h) => ({ raw: h.raw, field: String(h.field) }));
  const unrecognizedHeaders = recognized.filter((h) => !h.field && h.raw.trim()).map((h) => h.raw);
  const records: InBodyParseResult["records"] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const values = rows[i];
    if (values.every((v) => String(v ?? "").trim() === "")) continue;
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h.trim()) row[h] = String(values[idx] ?? "");
    });
    records.push({ ...parseRow(row), providedByInBody: true, line: lineNumbers[i] });
  }
  return {
    records,
    recognizedHeaders,
    unrecognizedHeaders,
    recognizedCount: recognizedHeaders.length,
  };
}

function parseCsvText(text: string): InBodyParseResult {
  const allLines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const nonEmpty = allLines
    .map((l, i) => ({ l, line: i + 1 }))
    .filter(({ l }) => l.trim().length > 0);
  if (nonEmpty.length === 0) return EMPTY;
  // Separador: el de la línea más "dividida" entre las 10 primeras (si la
  // primera es un título sin separadores, decide la del encabezado).
  let delimiter = ",";
  let bestCount = -1;
  for (const { l } of nonEmpty.slice(0, 10)) {
    const d = detectDelimiter(l);
    const n = splitLine(l, d).length;
    if (n > bestCount) {
      bestCount = n;
      delimiter = d;
    }
  }
  return recordsFromMatrix(
    nonEmpty.map(({ l }) => splitLine(l, delimiter)),
    nonEmpty.map(({ line }) => line)
  );
}

function parseWorkbook(wb: XLSX.WorkBook): InBodyParseResult {
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return EMPTY;
  const sheet = wb.Sheets[sheetName];
  // header: 1 → matriz de celdas; raw: true deja las fechas como número de
  // serie de Excel, que parseImportDates() sabe convertir.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    raw: true,
    blankrows: true,
  });
  const rows = matrix.map((r) =>
    (Array.isArray(r) ? r : []).map((c) => (c === null || c === undefined ? "" : String(c)))
  );
  return recordsFromMatrix(
    rows,
    rows.map((_, i) => i + 1)
  );
}

export class InBodyAdapter {
  async importCSV(fileBuffer: Buffer | string): Promise<InBodyParseResult> {
    const text = typeof fileBuffer === "string" ? fileBuffer : fileBuffer.toString("utf-8");
    return parseCsvText(text);
  }

  async importExcel(fileBuffer: Buffer): Promise<InBodyParseResult> {
    const wb = XLSX.read(fileBuffer, { type: "buffer" });
    return parseWorkbook(wb);
  }

  // Normaliza unidades: asume que la exportación viene en cm/kg/ohm.
  normalizeUnits(m: ParsedInBody): ParsedInBody {
    return { ...m };
  }

  // Valida que el registro tenga al menos una variable aprovechable.
  validateMeasurement(m: ParsedInBody): { ok: boolean; warnings: string[] } {
    const warnings: string[] = [];
    if (m.height === undefined) warnings.push("Falta la altura (estatura).");
    if (m.weight === undefined) warnings.push("Falta el peso.");
    if (m.resistanceR === undefined && m.impedanceZ === undefined) {
      warnings.push("Falta resistencia o impedancia (no se podrá aplicar ecuación BIA).");
    }
    const ok = m.height !== undefined || m.weight !== undefined || m.resistanceR !== undefined;
    return { ok, warnings };
  }

  parseMeasurement(json: Record<string, unknown>): ParsedInBody {
    const flat: Record<string, string> = {};
    for (const k of Object.keys(json)) {
      flat[k] = json[k] === null || json[k] === undefined ? "" : String(json[k]);
    }
    return parseRow(flat);
  }
}

export const inbodyAdapter = new InBodyAdapter();
