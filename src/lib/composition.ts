// Valores efectivos de composición corporal con origen explícito.
//
// Regla de investigación de CEDERSA: nunca mezclar en silencio valores del
// InBody con valores de la ecuación. Donde se muestra un valor debe quedar
// claro su origen ("InBody" o "Ecuación"). Cuando la ecuación no pudo
// calcular (calc* en null — p. ej. el InBody 230 por USB, que no entrega
// R/Xc de cuerpo entero), se usa el valor del equipo y se marca la fuente.

export type CompositionSource = "InBody" | "Ecuación";

/** Campos de Measurement (o su JSON serializado) que intervienen aquí. */
export interface CompositionInput {
  weightKg?: number | null;
  heightCm?: number | null;
  calcFFM?: number | null;
  calcFM?: number | null;
  calcFatPercent?: number | null;
  calcFFMI?: number | null;
  inbodyFatMass?: number | null;
  inbodyFatPercent?: number | null;
  inbodyMuscleMass?: number | null;
  inbodyRawJson?: string | null;
}

export interface SegmentalValues {
  rightArm?: number | null;
  leftArm?: number | null;
  trunk?: number | null;
  rightLeg?: number | null;
  leftLeg?: number | null;
}

/** Bloque `decoded` que guarda toMeasurementFields del InBody 230 por USB. */
export interface DecodedInBody230 {
  ffmKg?: number | null;
  softLeanMassKg?: number | null;
  proteinKg?: number | null;
  mineralKg?: number | null;
  smmKg?: number | null;
  bmi?: number | null;
  whr?: number | null;
  bmrKcal?: number | null;
  targetWeightKg?: number | null;
  weightControlKg?: number | null;
  fatControlKg?: number | null;
  muscleControlKg?: number | null;
  segmental?: {
    leanKg?: SegmentalValues;
    leanPct?: SegmentalValues;
    fatKg?: SegmentalValues;
    fatPct?: SegmentalValues;
  };
  impedance?: { "20"?: SegmentalValues; "100"?: SegmentalValues };
}

/**
 * Decodifica inbodyRawJson tal como lo guarda toMeasurementFields
 * (InBody 230 por USB). Devuelve null cuando no hay bloque `decoded`
 * (evaluaciones manuales, CSV/XLSX o antiguas).
 */
export function decodeInBodyRaw(rawJson?: string | null): DecodedInBody230 | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === "object" && typeof (parsed as any).decoded === "object" && (parsed as any).decoded) {
      return (parsed as any).decoded as DecodedInBody230;
    }
  } catch {
    // JSON corrupto: se trata como dato inexistente, sin romper la vista.
  }
  return null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export interface EffectiveComposition {
  /** Masa libre de grasa efectiva y su origen. */
  ffm: number | null;
  ffmSource: CompositionSource | null;
  /** Masa grasa efectiva y su origen. */
  fm: number | null;
  fmSource: CompositionSource | null;
  /** Porcentaje de grasa efectivo y su origen. */
  fatPercent: number | null;
  fatPercentSource: CompositionSource | null;
  /** FFMI efectivo (ecuación, o FFM efectiva / estatura²) y su origen. */
  ffmi: number | null;
  ffmiSource: CompositionSource | null;
  /** Masa muscular esquelética: solo la entrega el InBody. */
  muscleMass: number | null;
  /** Estatura usada para el FFMI (de la medición o de la ficha). */
  heightCm: number | null;
  /** Fuente de los valores de composición de la medición (para la columna Fuente). */
  source: CompositionSource | null;
}

/**
 * Valores efectivos de una medición: si el valor calc* de la ecuación es
 * null, se usa el del InBody (masa grasa, % grasa; FFM del propio equipo o
 * peso − masa grasa). El FFMI cae de la FFM efectiva y la estatura de la
 * medición (o la de la ficha). Siempre se devuelve también el origen.
 */
export function effectiveComposition(
  m: CompositionInput,
  fallbackHeightCm?: number | null
): EffectiveComposition {
  const decoded = decodeInBodyRaw(m.inbodyRawJson);
  // FFM del InBody: la que entrega el equipo (decoded.ffmKg) y, si no está,
  // peso − masa grasa del equipo.
  const decodedFfm = num(decoded?.ffmKg);
  const derivedFfm =
    m.weightKg != null && m.inbodyFatMass != null
      ? m.weightKg - m.inbodyFatMass
      : null;
  const inbodyFfm = decodedFfm ?? derivedFfm;

  const ffm = m.calcFFM != null ? m.calcFFM : inbodyFfm;
  const ffmSource: CompositionSource | null =
    m.calcFFM != null ? "Ecuación" : inbodyFfm != null ? "InBody" : null;

  const fm = m.calcFM != null ? m.calcFM : m.inbodyFatMass;
  const fmSource: CompositionSource | null =
    m.calcFM != null ? "Ecuación" : m.inbodyFatMass != null ? "InBody" : null;

  const fatPercent = m.calcFatPercent != null ? m.calcFatPercent : m.inbodyFatPercent;
  const fatPercentSource: CompositionSource | null =
    m.calcFatPercent != null ? "Ecuación" : m.inbodyFatPercent != null ? "InBody" : null;

  const heightCm = m.heightCm != null ? m.heightCm : fallbackHeightCm != null ? fallbackHeightCm : null;
  const heightM = heightCm != null && heightCm > 0 ? heightCm / 100 : null;
  const ffmiFromEffective = ffm != null && heightM != null ? ffm / (heightM * heightM) : null;
  const ffmi = m.calcFFMI != null ? m.calcFFMI : ffmiFromEffective;
  const ffmiSource: CompositionSource | null =
    m.calcFFMI != null ? "Ecuación" : ffmiFromEffective != null ? ffmSource : null;

  const muscleMass = num(m.inbodyMuscleMass);

  // Fuente de la medición: si algún valor mostrado vino del InBody, la fila
  // se marca "InBody"; si todo vino de la ecuación, "Ecuación".
  const sources = [ffmSource, fmSource, fatPercentSource, ffmiSource];
  const source: CompositionSource | null = sources.includes("InBody")
    ? "InBody"
    : sources.includes("Ecuación")
      ? "Ecuación"
      : null;

  return {
    ffm,
    ffmSource,
    fm,
    fmSource,
    fatPercent,
    fatPercentSource,
    ffmi,
    ffmiSource,
    muscleMass,
    heightCm,
    source,
  };
}
