// Fechas de medición en archivos importados (tanda 8, caso A3).
// ============================================================================
// Antes, la importación CSV/Excel fechaba todo con el día de hoy. Ahora se
// lee la columna de fecha y se interpreta como hora de Costa Rica (la del
// centro), sin depender de la zona del servidor.
//
// Formatos aceptados:
//   AAAA-MM-DD [HH:MM[:SS]]   (plantilla de CEDERSA; también / o .)
//   DD/MM/AAAA [HH:MM]        (también - o . y año de 2 dígitos; LookinBody
//                              en español usa "13.05.2024. 10:30")
//   AAAAMMDDHHMMSS            (14 dígitos)
//   número de serie de Excel  (celdas con formato de fecha en .xlsx)
//
// Día y mes: en Costa Rica la fecha se escribe día/mes/año. Si en el MISMO
// archivo aparece una fecha cuyo segundo número pasa de 12 (p. ej.
// 05/13/2024), el archivo está en mes/día/año y se interpreta así entero.
// Si aparecen las dos cosas, esas filas se marcan como ambiguas.
//
// Sin Prisma: se importa en el servidor y puede usarse en el cliente.
// ============================================================================
import { appDayStartUtc } from "@/lib/age";

export interface ImportDateResult {
  date: Date | null;
  hasTime: boolean;
  error?: string;
}

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  hasTime: boolean;
}

type Candidate =
  | { kind: "fixed"; parts: Parts }
  | { kind: "dayOrMonth"; a: number; b: number; y: number; h: number; mi: number; hasTime: boolean }
  | { kind: "error"; error: string };

const TIME_RE = /(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?)?\s*$/i;

function to24(h: number, ampm?: string): number {
  if (!ampm) return h;
  const pm = ampm.toLowerCase() === "p";
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

function classify(raw: string): Candidate {
  const s = raw.trim();
  if (!s) return { kind: "error", error: "Falta la fecha de la medición." };

  // 14 / 12 / 8 dígitos seguidos: AAAAMMDD[HHMM[SS]]
  let m = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/.exec(s);
  if (m) {
    return {
      kind: "fixed",
      parts: {
        y: +m[1], mo: +m[2], d: +m[3],
        h: m[4] ? +m[4] : 12, mi: m[5] ? +m[5] : 0, hasTime: !!m[4],
      },
    };
  }

  // Número de serie de Excel (días desde 1899-12-30, con fracción = hora).
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial > 20000 && serial < 80000) {
      const days = Math.floor(serial);
      const minutes = Math.round((serial - days) * 24 * 60);
      const base = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
      return {
        kind: "fixed",
        parts: {
          y: base.getUTCFullYear(), mo: base.getUTCMonth() + 1, d: base.getUTCDate(),
          h: minutes > 0 ? Math.floor(minutes / 60) : 12,
          mi: minutes > 0 ? minutes % 60 : 0,
          hasTime: minutes > 0,
        },
      };
    }
  }

  const t = TIME_RE.exec(s);
  const datePart = t ? s.slice(0, t.index) : s;
  const hasTime = !!(t && t[1]);
  const h = hasTime ? to24(+t![1], t![4]) : 12;
  const mi = hasTime ? +t![2] : 0;

  // Año primero: AAAA-MM-DD
  m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\.?$/.exec(datePart.trim());
  if (m) return { kind: "fixed", parts: { y: +m[1], mo: +m[2], d: +m[3], h, mi, hasTime } };

  // Día y mes primero (o mes y día): DD/MM/AAAA
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\.?$/.exec(datePart.trim());
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return { kind: "dayOrMonth", a: +m[1], b: +m[2], y, h, mi, hasTime };
  }

  return { kind: "error", error: `La fecha «${s}» no tiene un formato reconocido (use AAAA-MM-DD HH:MM).` };
}

function toDate(p: Parts): ImportDateResult {
  const { y, mo, d, h, mi, hasTime } = p;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (
    mo < 1 || mo > 12 || d < 1 ||
    check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d
  ) {
    return { date: null, hasTime, error: "La fecha no existe en el calendario." };
  }
  if (h > 23 || mi > 59) return { date: null, hasTime, error: "La hora no es válida." };
  // 00:00 de ese día en Costa Rica + horas y minutos.
  const start = appDayStartUtc(y, mo, d);
  return { date: new Date(start.getTime() + (h * 60 + mi) * 60000), hasTime };
}

// Interpreta todas las fechas de un archivo a la vez (el orden día/mes se
// decide con el archivo completo). Devuelve un resultado por fila y una nota
// para la vista previa.
export function parseImportDates(raws: (string | undefined)[]): {
  results: ImportDateResult[];
  note: string | null;
} {
  const cands = raws.map((r) => classify(r ?? ""));
  let dayFirst = false;
  let monthFirst = false;
  for (const c of cands) {
    if (c.kind !== "dayOrMonth") continue;
    if (c.a > 12 && c.b <= 12) dayFirst = true;
    if (c.b > 12 && c.a <= 12) monthFirst = true;
  }
  const conflict = dayFirst && monthFirst;
  const useMonthFirst = monthFirst && !dayFirst;
  const anyDayOrMonth = cands.some((c) => c.kind === "dayOrMonth");

  const results = cands.map((c): ImportDateResult => {
    if (c.kind === "error") return { date: null, hasTime: false, error: c.error };
    if (c.kind === "fixed") return toDate(c.parts);
    if (conflict && c.a <= 12 && c.b <= 12) {
      return {
        date: null,
        hasTime: c.hasTime,
        error: "Fecha ambigua: el archivo mezcla día/mes y mes/día. Use AAAA-MM-DD.",
      };
    }
    const dayFirstHere = conflict ? c.a > 12 : !useMonthFirst;
    const [d, mo] = dayFirstHere ? [c.a, c.b] : [c.b, c.a];
    return toDate({ y: c.y, mo, d, h: c.h, mi: c.mi, hasTime: c.hasTime });
  });

  let note: string | null = null;
  if (anyDayOrMonth) {
    if (conflict) note = "El archivo mezcla fechas día/mes y mes/día: las filas ambiguas no se pueden importar.";
    else if (useMonthFirst) note = "Las fechas del archivo se interpretaron como mes/día/año (hay días mayores que 12 en la segunda posición).";
    else if (!dayFirst) note = "Las fechas se interpretaron como día/mes/año. Verifíquelas en la vista previa.";
    else note = "Las fechas se interpretaron como día/mes/año.";
  }
  return { results, note };
}
