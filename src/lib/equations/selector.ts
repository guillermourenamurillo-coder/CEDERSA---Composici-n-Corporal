// Selector de ecuaciones — algoritmo que recomienda la ecuación más adecuada
// según el perfil del participante, las variables disponibles, la frecuencia
// de la medición y la precisión reportada (SEE, R²) de cada ecuación.
import type { Equation, Sex } from "@prisma/client";
import { listActiveEquations } from "./registry";

export type MatchLevel = "ALTA" | "MODERADA" | "BAJA";

export type ExcludeReason = "sexo" | "edad" | "variables" | "frecuencia";

export interface SelectionInput {
  sex: Sex;
  age: number;
  isAthlete?: boolean;
  populationCategory?: string | null;
  deviceType?: string | null;
  // Frecuencia de la medición en kHz (null = desconocida).
  frequencyKHz?: number | null;
  variablesAvailable: string[]; // p. ej. ["height","weight","R","Xc","age"]
}

export interface ExcludedEquation {
  id: string;
  name: string;
  authors: string;
  year: number;
  reason: ExcludeReason;
  // Solo cuando el motivo es "frecuencia".
  frequencyKHz?: number | null;
  detail?: string;
}

export interface SelectionResult {
  recommended: Equation | null;
  alternatives: Equation[];
  matchLevel: MatchLevel;
  reason: string;
  excluded: ExcludedEquation[];
}

function sexMatches(eqSex: string, sex: Sex): boolean {
  const s = eqSex?.toUpperCase();
  return s === "AMBOS" || s === sex;
}

function ageMatches(min: number | null | undefined, max: number | null | undefined, age: number): boolean {
  if (min !== null && min !== undefined && age < min) return false;
  if (max !== null && max !== undefined && age > max) return false;
  return true;
}

function variablesSatisfied(required: string, available: string[]): boolean {
  const reqList = required
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const aliases: Record<string, string[]> = {
    height: ["height", "h"],
    weight: ["weight"],
    r: ["r"],
    xc: ["xc"],
    age: ["age"],
    sexcode: ["sexcode"],
  };
  const avail = available.map((a) => a.toLowerCase());
  return reqList.every((r) => {
    const keys = aliases[r] || [r];
    return keys.some((k) => avail.includes(k));
  });
}

// Frecuencia: R y Xc medidos a otra frecuencia no son válidos para la
// ecuación. Solo aplica cuando ambas frecuencias son conocidas; se admite
// una diferencia de hasta 1 kHz (mismo equipamiento, redondeos).
function frequencyExcluded(eq: Equation, input: { frequencyKHz?: number | null }): boolean {
  return (
    eq.frequencyKHz != null &&
    input.frequencyKHz != null &&
    Math.abs(eq.frequencyKHz - input.frequencyKHz) > 1
  );
}

function frequencyMatches(eq: Equation, input: SelectionInput): boolean {
  return (
    eq.frequencyKHz != null &&
    input.frequencyKHz != null &&
    Math.abs(eq.frequencyKHz - input.frequencyKHz) <= 1
  );
}

// Exclusiones duras: sexo, edad, variables y frecuencia. Devuelve el motivo
// por el que la ecuación se descarta, o null si es compatible.
function hardExclude(eq: Equation, input: SelectionInput): ExcludeReason | null {
  if (!sexMatches(eq.sex, input.sex)) return "sexo";
  if (!ageMatches(eq.ageRangeMin, eq.ageRangeMax, input.age)) return "edad";
  if (!variablesSatisfied(eq.variablesRequired, input.variablesAvailable)) return "variables";
  if (frequencyExcluded(eq, input)) return "frecuencia";
  return null;
}

// Compatibilidad de una ecuación concreta con el participante y la medición:
// los mismos criterios duros de la selección, expuestos para la defensa del
// servidor en /api/measurements. No valida variables (quien la usa decide
// qué variables exige por su cuenta). Devuelve el motivo de incompatibilidad
// o null si la ecuación es compatible.
export function equationIncompatibilityReason(
  eq: Equation,
  input: { sex: Sex; age: number; frequencyKHz?: number | null }
): ExcludeReason | null {
  if (!sexMatches(eq.sex, input.sex)) return "sexo";
  if (!ageMatches(eq.ageRangeMin, eq.ageRangeMax, input.age)) return "edad";
  if (frequencyExcluded(eq, input)) return "frecuencia";
  return null;
}

// Puntuación base de una ecuación ya compatible (las exclusiones se
// filtraron antes): perfil, variables, dispositivo, frecuencia coincidente,
// validación y año.
function baseScore(eq: Equation, input: SelectionInput): number {
  let score = 0;
  // Sexo: coincidencia exacta +20, AMBOS +12
  const s = eq.sex?.toUpperCase();
  if (s === input.sex) score += 20;
  else if (s === "AMBOS") score += 12;
  // Edad
  if (ageMatches(eq.ageRangeMin, eq.ageRangeMax, input.age)) score += 15;
  // Variables requeridas disponibles
  if (variablesSatisfied(eq.variablesRequired, input.variablesAvailable)) score += 25;
  // Población / atleta
  const pop = input.populationCategory || "";
  const eqPop = (eq.population || "").toLowerCase();
  if (input.isAthlete && /atleta|athlete|deport/i.test(eqPop)) score += 10;
  if (pop === "adulto_mayor" && /elder|mayor|old/i.test(eqPop)) score += 10;
  if (pop === "poblacion_general" && /general|healthy|adult/i.test(eqPop)) score += 6;
  // Tipo de dispositivo
  if (input.deviceType && eq.deviceType && eq.deviceType.toLowerCase().includes(input.deviceType.toLowerCase())) {
    score += 4;
  }
  // Frecuencia de validación coincidente con la de la medición
  if (frequencyMatches(eq, input)) score += 8;
  // Validación
  if (eq.validationStatus === "VALIDADO") score += 6;
  else if (eq.validationStatus === "PROVISIONAL") score += 2;
  else score -= 2;
  // Año más reciente preferido
  score += Math.min(5, Math.max(0, (eq.year - 1980) / 10));
  return score;
}

// Bonos de precisión. El SEE se compara solo entre ecuaciones del mismo
// outputVariable: la de menor SEE del grupo suma +8 y la de mayor 0, lineal;
// con una sola ecuación en el grupo no hay bono. R² absoluto: r2 × 4 (hasta
// +4). Sin SEE o sin R²: 0 en ese rubro, sin penalización.
function precisionBonus(compatible: Equation[], eq: Equation): number {
  let bonus = 0;
  if (eq.see != null && Number.isFinite(eq.see)) {
    const group = compatible
      .filter((c) => c.outputVariable === eq.outputVariable)
      .map((c) => c.see)
      .filter((v): v is number => v != null && Number.isFinite(v));
    if (group.length >= 2) {
      const min = Math.min(...group);
      const max = Math.max(...group);
      bonus += max > min ? (8 * (max - eq.see)) / (max - min) : 8;
    }
  }
  if (eq.r2 != null && Number.isFinite(eq.r2)) {
    bonus += Math.min(4, Math.max(0, eq.r2 * 4));
  }
  return bonus;
}

function excludedEntry(eq: Equation, reason: ExcludeReason, input: SelectionInput): ExcludedEquation {
  const entry: ExcludedEquation = {
    id: eq.id,
    name: eq.name,
    authors: eq.authors,
    year: eq.year,
    reason,
  };
  if (reason === "frecuencia") {
    entry.frequencyKHz = eq.frequencyKHz;
    entry.detail = `validada a ${eq.frequencyKHz} kHz; la medición es a ${input.frequencyKHz} kHz`;
  }
  return entry;
}

// "50 kHz" / "5, 20 y 50 kHz"
function freqList(freqs: number[]): string {
  const parts = freqs.map((f) => `${f} kHz`);
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
}

const NO_MATCH_REASON =
  "No se encontró una ecuación validada que cumpla con el perfil y las variables disponibles. " +
  "Registre más variables (altura, peso, resistencia, reactancia, edad) o utilice resultados del dispositivo.";

// Clasificación pura: puntúa y ordena las ecuaciones en memoria, sin tocar
// la base de datos (permite probar el algoritmo con datos en memoria).
export function rankEquations(equations: Equation[], input: SelectionInput): SelectionResult {
  const excluded: ExcludedEquation[] = [];
  const compatible: Equation[] = [];

  for (const eq of equations) {
    const reason = hardExclude(eq, input);
    if (reason) {
      excluded.push(excludedEntry(eq, reason, input));
      continue;
    }
    compatible.push(eq);
  }

  if (compatible.length === 0) {
    // Si todas las compatibles por perfil cayeron solo por frecuencia, el
    // motivo debe decirlo explícitamente.
    const byFrequency = excluded.filter((x) => x.reason === "frecuencia");
    if (input.frequencyKHz != null && byFrequency.length > 0) {
      const freqs = [...new Set(byFrequency.map((x) => x.frequencyKHz ?? 0))].sort((a, b) => a - b);
      return {
        recommended: null,
        alternatives: [],
        matchLevel: "BAJA",
        reason: `Hay ecuaciones para este perfil, pero validadas a ${freqList(freqs)}; la medición es a ${input.frequencyKHz} kHz.`,
        excluded,
      };
    }
    return {
      recommended: null,
      alternatives: [],
      matchLevel: "BAJA",
      reason: NO_MATCH_REASON,
      excluded,
    };
  }

  const scored = compatible
    .map((eq) => ({ eq, score: baseScore(eq, input) + precisionBonus(compatible, eq) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return {
      recommended: null,
      alternatives: [],
      matchLevel: "BAJA",
      reason: NO_MATCH_REASON,
      excluded,
    };
  }

  const top = scored[0];
  const recommended = top.eq;
  const alternatives = scored.slice(1, 6).map((x) => x.eq);
  // Umbrales: una ecuación que cumple sexo (12-20) + edad (15) + variables
  // (25) + frecuencia (8) queda como mínimo en 60, siempre ALTA.
  let matchLevel: MatchLevel = "BAJA";
  if (top.score >= 50) matchLevel = "ALTA";
  else if (top.score >= 30) matchLevel = "MODERADA";

  const reasons: string[] = [];
  if (recommended.sex === input.sex) reasons.push("coincide con el sexo del participante");
  else if (recommended.sex?.toUpperCase() === "AMBOS") reasons.push("validada para ambos sexos");
  if (ageMatches(recommended.ageRangeMin, recommended.ageRangeMax, input.age)) {
    reasons.push(
      `edad dentro del rango validado${recommended.ageRangeMin ? ` (${recommended.ageRangeMin}-${recommended.ageRangeMax ?? "+"})` : ""}`
    );
  }
  if (variablesSatisfied(recommended.variablesRequired, input.variablesAvailable)) {
    reasons.push("todas las variables requeridas están disponibles");
  }
  if (frequencyMatches(recommended, input)) {
    reasons.push(`frecuencia coincidente (${recommended.frequencyKHz} kHz)`);
  }
  if (recommended.see != null && Number.isFinite(recommended.see)) {
    reasons.push(`SEE ± ${recommended.see} kg`);
  }
  if (recommended.r2 != null && Number.isFinite(recommended.r2)) {
    reasons.push(`R² ${recommended.r2.toFixed(2)}`);
  }
  let reason = `Coincidencia ${matchLevel.toLowerCase()}: ${reasons.join("; ")}.`;
  // Frecuencia de medición desconocida: advertir con la frecuencia con que
  // se validó la ecuación.
  if (input.frequencyKHz == null && recommended.frequencyKHz != null) {
    reason += ` Verifique que R y Xc se midieron a ${recommended.frequencyKHz} kHz, la frecuencia con que se validó la ecuación.`;
  }

  return { recommended, alternatives, matchLevel, reason, excluded };
}

export async function selectEquation(input: SelectionInput): Promise<SelectionResult> {
  const equations = await listActiveEquations();
  return rankEquations(equations, input);
}
