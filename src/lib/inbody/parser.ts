// Parser flexible de exportaciones de InBody y de la plantilla CSV de CEDERSA.
// Los archivos varían entre modelos y versiones de LookinBody (español o
// inglés, con o sin unidades en el encabezado). Este parser reconoce las
// columnas por su nombre NORMALIZADO: sin tildes, sin mayúsculas, sin el
// texto entre paréntesis (las unidades) y sin signos de puntuación.
//   "Altura (cm)"                  → "altura"
//   "Masa Muscular Esquelética (kg)" → "masa muscular esqueletica"
//   "Fecha / Hora del test"        → "fecha hora del test"
//   "Skeletal Muscle Mass(SMM)"    → "skeletal muscle mass"
// (Tanda 8: antes la plantilla traía unidades entre paréntesis y el parser
// solo reconocía 4 de sus 15 columnas.)
export interface ParsedInBody {
  internalId?: string;
  identification?: string;
  fullName?: string;
  // Fecha y hora de la medición tal como vienen en el archivo (texto); se
  // interpretan con parseImportDates() (src/lib/inbody/import-date.ts).
  measuredAtRaw?: string;
  height?: number;
  weight?: number;
  // InBody propietarios
  inbodyTBW?: number;
  inbodyMuscleMass?: number;
  inbodyFatMass?: number;
  inbodyFatPercent?: number;
  inbodyVisceralFat?: number;
  inbodyECW?: number;
  inbodyICW?: number;
  // Eléctricos
  resistanceR?: number;
  reactanceXc?: number;
  impedanceZ?: number;
  phaseAngleDeg?: number;
  frequencyKHz?: number;
  // Segmentaria (ohmios) si está disponible
  segRArmR?: number;
  segLArmR?: number;
  segTrunkR?: number;
  segRLegR?: number;
  segLLegR?: number;
  segRArmXc?: number;
  segLArmXc?: number;
  segTrunkXc?: number;
  segRLegXc?: number;
  segLLegXc?: number;
  raw?: Record<string, string>;
}

// Campos de texto (no se convierten a número).
const TEXT_FIELDS = new Set<keyof ParsedInBody>([
  "internalId",
  "identification",
  "fullName",
  "measuredAtRaw",
]);

// Tabla de alias (ya normalizados con normalizeHeader) -> campo destino.
const FIELD_ALIASES: Record<string, keyof ParsedInBody> = {
  // Identificación de la ficha
  id: "internalId",
  "internal id": "internalId",
  "participant id": "internalId",
  "no": "internalId",
  codigo: "internalId",
  "codigo interno": "internalId",
  "id interno": "internalId",
  "codigo de ficha": "internalId",
  cedula: "identification",
  identificacion: "identification",
  "numero de identificacion": "identification",
  nombre: "fullName",
  name: "fullName",
  "full name": "fullName",
  "nombre completo": "fullName",
  // Fecha de la medición (caso A3 de la auditoría: antes no se leía)
  fecha: "measuredAtRaw",
  date: "measuredAtRaw",
  "fecha hora": "measuredAtRaw",
  "fecha y hora": "measuredAtRaw",
  "fecha hora del test": "measuredAtRaw",
  "fecha del test": "measuredAtRaw",
  "fecha de medicion": "measuredAtRaw",
  "fecha de la medicion": "measuredAtRaw",
  "fecha de evaluacion": "measuredAtRaw",
  "test date time": "measuredAtRaw",
  "test date": "measuredAtRaw",
  "measured at": "measuredAtRaw",
  datetime: "measuredAtRaw",
  // Antropometría
  altura: "height",
  height: "height",
  estatura: "height",
  talla: "height",
  peso: "weight",
  weight: "weight",
  "body weight": "weight",
  "peso corporal": "weight",
  // Composición reportada por el equipo
  "total body water": "inbodyTBW",
  tbw: "inbodyTBW",
  "agua corporal total": "inbodyTBW",
  "masa muscular": "inbodyMuscleMass",
  "masa muscular esqueletica": "inbodyMuscleMass",
  "skeletal muscle mass": "inbodyMuscleMass",
  "muscle mass": "inbodyMuscleMass",
  smm: "inbodyMuscleMass",
  "body fat mass": "inbodyFatMass",
  "fat mass": "inbodyFatMass",
  "masa grasa": "inbodyFatMass",
  "masa grasa corporal": "inbodyFatMass",
  bfm: "inbodyFatMass",
  "percent body fat": "inbodyFatPercent",
  "% body fat": "inbodyFatPercent",
  "% grasa": "inbodyFatPercent",
  "% grasa corporal": "inbodyFatPercent",
  "body fat %": "inbodyFatPercent",
  "grasa porcentual": "inbodyFatPercent",
  "porcentaje de grasa": "inbodyFatPercent",
  "porcentaje de grasa corporal": "inbodyFatPercent",
  pbf: "inbodyFatPercent",
  "visceral fat": "inbodyVisceralFat",
  "visceral fat level": "inbodyVisceralFat",
  "grasa visceral": "inbodyVisceralFat",
  "nivel de grasa visceral": "inbodyVisceralFat",
  "extracellular water": "inbodyECW",
  ecw: "inbodyECW",
  "agua extracelular": "inbodyECW",
  "intracellular water": "inbodyICW",
  icw: "inbodyICW",
  "agua intracelular": "inbodyICW",
  // Eléctricos de cuerpo entero
  resistance: "resistanceR",
  resistencia: "resistanceR",
  reactance: "reactanceXc",
  reactancia: "reactanceXc",
  impedance: "impedanceZ",
  impedancia: "impedanceZ",
  "phase angle": "phaseAngleDeg",
  "angulo de fase": "phaseAngleDeg",
  frequency: "frequencyKHz",
  frecuencia: "frequencyKHz",
  // Segmentaria
  "ra resistance": "segRArmR",
  "right arm resistance": "segRArmR",
  "la resistance": "segLArmR",
  "left arm resistance": "segLArmR",
  "trunk resistance": "segTrunkR",
  "rl resistance": "segRLegR",
  "right leg resistance": "segRLegR",
  "ll resistance": "segLLegR",
  "left leg resistance": "segLLegR",
};

export function normalizeHeader(h: string): string {
  return String(h ?? "")
    .replace(/^\uFEFF/, "") // BOM de Excel al inicio del archivo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // tildes
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ") // unidades entre paréntesis o corchetes
    .replace(/[._\-/:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Número desde texto: acepta coma o punto decimal ("12,5" y "12.5"),
// separador de miles ("1.234,5" o "1,234.5") y unidades pegadas ("78.5kg").
export function toNumber(v: string | undefined): number | undefined {
  if (v === undefined || v === null) return undefined;
  let s = String(v).trim();
  if (!s) return undefined;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // El separador que aparece al final es el decimal; el otro, de miles.
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = s.replace(",", ".");
  }
  const cleaned = s.replace(/[^\d.\-]/g, "");
  if (!cleaned || cleaned === "-" || cleaned === ".") return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

export function parseRow(row: Record<string, string>): ParsedInBody {
  const out: ParsedInBody = { raw: row };
  for (const key of Object.keys(row)) {
    const field = FIELD_ALIASES[normalizeHeader(key)];
    if (!field) continue;
    // Si dos columnas apuntan al mismo campo, gana la primera con valor.
    if ((out as any)[field] !== undefined) continue;
    const val = row[key];
    if (TEXT_FIELDS.has(field)) {
      const t = val?.trim();
      if (t) (out as any)[field] = t;
    } else {
      const n = toNumber(val);
      if (n !== undefined) (out as any)[field] = n;
    }
  }
  return out;
}

export function parseHeaders(headers: string[]): { raw: string; normalized: string; field?: keyof ParsedInBody }[] {
  return headers.map((h) => {
    const normalized = normalizeHeader(h);
    return { raw: String(h ?? "").replace(/^\uFEFF/, ""), normalized, field: FIELD_ALIASES[normalized] };
  });
}
