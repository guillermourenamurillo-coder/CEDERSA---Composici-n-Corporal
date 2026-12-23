// Validación numérica de campos de medición — parser y tabla ÚNICOS.
// ============================================================================
// Se usa en el servidor (POST /api/measurements, import-inbody) y puede
// importarse en el cliente: NO importar nada de Prisma aquí.
//
// Reglas del parser:
// - undefined, null o "" → null (el campo queda vacío);
// - 0 se conserva como 0 (nunca se convierte en vacío);
// - texto no numérico o no finito → error con el nombre del campo;
// - valor fuera del rango plausible de la tabla → error con el rango.
// Los rangos son deliberadamente AMPLIOS: atrapan errores de tipeo y datos
// imposibles (un peso de 9999 kg) sin rechazar casos extremos reales.
// ============================================================================

export interface MeasurementFieldSpec {
  field: string; // nombre del campo en el cuerpo de la petición / DB
  label: string; // etiqueta en español para los mensajes
  min: number;
  max: number;
  unit: string; // unidad para el mensaje ("kg", "ohmios"...)
}

// Tabla única de rangos plausibles por campo.
export const MEASUREMENT_FIELD_SPECS: MeasurementFieldSpec[] = [
  { field: "weightKg", label: "Peso", min: 20, max: 350, unit: "kg" },
  { field: "heightCm", label: "Estatura", min: 80, max: 260, unit: "cm" },
  { field: "resistanceR", label: "Resistencia (R)", min: 100, max: 1500, unit: "ohmios" },
  { field: "reactanceXc", label: "Reactancia (Xc)", min: 5, max: 150, unit: "ohmios" },
  { field: "impedanceZ", label: "Impedancia (Z)", min: 100, max: 1500, unit: "ohmios" },
  { field: "phaseAngleDeg", label: "Ángulo de fase", min: 1, max: 20, unit: "grados" },
  { field: "frequencyKHz", label: "Frecuencia", min: 0.5, max: 1000, unit: "kHz" },
  // Segmentaria (ohmios): el tronco presenta impedancias mucho menores que
  // las extremidades, por eso el rango es amplio.
  { field: "segRArmR", label: "R brazo derecho", min: 10, max: 1000, unit: "ohmios" },
  { field: "segLArmR", label: "R brazo izquierdo", min: 10, max: 1000, unit: "ohmios" },
  { field: "segTrunkR", label: "R tronco", min: 10, max: 1000, unit: "ohmios" },
  { field: "segRLegR", label: "R pierna derecha", min: 10, max: 1000, unit: "ohmios" },
  { field: "segLLegR", label: "R pierna izquierda", min: 10, max: 1000, unit: "ohmios" },
  { field: "segRArmXc", label: "Xc brazo derecho", min: 1, max: 200, unit: "ohmios" },
  { field: "segLArmXc", label: "Xc brazo izquierdo", min: 1, max: 200, unit: "ohmios" },
  { field: "segTrunkXc", label: "Xc tronco", min: 1, max: 200, unit: "ohmios" },
  { field: "segRLegXc", label: "Xc pierna derecha", min: 1, max: 200, unit: "ohmios" },
  { field: "segLLegXc", label: "Xc pierna izquierda", min: 1, max: 200, unit: "ohmios" },
  // Valores reportados por el equipo InBody (paso directo, sin reinterpretar).
  { field: "inbodyMuscleMass", label: "Masa muscular (InBody)", min: 5, max: 120, unit: "kg" },
  { field: "inbodyFatMass", label: "Masa grasa (InBody)", min: 0, max: 200, unit: "kg" },
  { field: "inbodyFatPercent", label: "% de grasa (InBody)", min: 0, max: 70, unit: "%" },
  { field: "inbodyVisceralFat", label: "Grasa visceral (InBody)", min: 0, max: 60, unit: "" },
  { field: "inbodyTBW", label: "Agua corporal total (InBody)", min: 5, max: 200, unit: "L" },
  { field: "inbodyECW", label: "Agua extracelular (InBody)", min: 2, max: 100, unit: "L" },
  { field: "inbodyICW", label: "Agua intracelular (InBody)", min: 2, max: 100, unit: "L" },
];

export type FieldParseResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

// Parser único de un campo numérico (ver reglas en la cabecera del módulo).
// Acepta números y texto numérico (con punto o coma decimal).
export function parseMeasurementField(
  field: string,
  raw: unknown
): FieldParseResult {
  const spec = MEASUREMENT_FIELD_SPECS.find((s) => s.field === field);
  if (!spec) return { ok: true, value: null };
  if (
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && raw.trim() === "")
  ) {
    return { ok: true, value: null };
  }
  let n: number;
  if (typeof raw === "number") {
    n = raw;
  } else if (typeof raw === "string") {
    n = Number(raw.trim().replace(",", "."));
  } else {
    return {
      ok: false,
      error: `El campo "${spec.label}" debe ser un número.`,
    };
  }
  if (!Number.isFinite(n)) {
    return {
      ok: false,
      error: `El valor de "${spec.label}" no es un número válido.`,
    };
  }
  if (n < spec.min || n > spec.max) {
    return {
      ok: false,
      error:
        `El campo "${spec.label}" (${n}) está fuera del rango plausible ` +
        `(${spec.min}–${spec.max}${spec.unit ? ` ${spec.unit}` : ""}). Revise el valor.`,
    };
  }
  // La estatura se guarda con un decimal (tanda 10): 182.005 → 182.0.
  if (spec.field === "heightCm") n = roundHeightCm(n);
  return { ok: true, value: n };
}

// Estatura en cm redondeada a un decimal (la precisión del tallímetro). Se
// usa al guardar evaluaciones (manual e importación) y fichas.
export function roundHeightCm(n: number): number {
  return Math.round(n * 10) / 10;
}

// Parsea todos los campos numéricos del cuerpo de una medición. Devuelve el
// primer error encontrado (para responder 400) o los valores normalizados
// (null = campo vacío; 0 se conserva como 0).
export function parseMeasurementBody(
  body: Record<string, unknown>
): { ok: true; values: Record<string, number | null> } | { ok: false; error: string } {
  const values: Record<string, number | null> = {};
  for (const spec of MEASUREMENT_FIELD_SPECS) {
    const r = parseMeasurementField(spec.field, body[spec.field]);
    if (!r.ok) return r;
    values[spec.field] = r.value;
  }
  return { ok: true, values };
}

// Campos equivalentes entre el parser de archivos InBody (weight, height) y
// los campos de medición (weightKg, heightCm).
const IMPORT_FIELD_ALIASES: Record<string, string> = {
  weight: "weightKg",
  height: "heightCm",
};

// Valida un registro ya parseado de un archivo InBody (CSV/XLSX) contra la
// misma tabla. Devuelve null si todo está bien, o el primer error con el
// número de fila (1-based) para responder 400.
export function validateImportRecord(
  rec: Record<string, unknown>,
  index: number
): string | null {
  for (const spec of MEASUREMENT_FIELD_SPECS) {
    // Alias: el parser de archivos usa weight/height.
    const key =
      Object.entries(IMPORT_FIELD_ALIASES).find(([, f]) => f === spec.field)?.[0] ??
      spec.field;
    if (!(key in rec)) continue;
    const r = parseMeasurementField(spec.field, rec[key]);
    if (!r.ok) return `Fila ${index + 1}: ${r.error}`;
  }
  return null;
}
