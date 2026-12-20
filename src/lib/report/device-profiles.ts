// Perfiles de campos esperados por modelo de equipo — CEDERSA
// ============================================================================
// Define qué campos debe entregar el reporte PDF según el equipo con que se
// midió. Los campos que falten NO van en el PDF: se muestran al PERSONAL como
// aviso ("Este reporte saldrá sin: …") en la pantalla final de Nueva
// evaluación y en Reportes, para que puedan anotarlos o importarlos antes de
// generar el reporte.
//
// Este módulo es puro (sin Prisma ni DOM): se importa en el cliente (avisos)
// y en el servidor. Nunca inventa ni estima valores: solo reporta faltantes.

import {
  decodeInBodyRaw,
  type SegmentalValues,
} from "@/lib/composition";

// Campos que puede esperar el reporte de un equipo.
export type ReportField =
  | "weight"
  | "smm"
  | "fatMass"
  | "fatPercent"
  | "tbw"
  | "segmentalLean"
  | "segmentalFat"
  | "ffm"
  | "softLeanMass"
  | "bmr"
  | "whr"
  | "visceralFat"
  | "resistance"
  | "reactance"
  | "phaseAngle"
  | "equation";

// Etiqueta que se muestra al personal cuando falta el campo y una pista
// corta de cómo conseguirlo (solo para los que se anotan a mano).
export interface FieldLabel {
  field: ReportField;
  label: string;
  hint?: string;
}

export interface DeviceProfile {
  id: string;
  label: string;
  expected: FieldLabel[];
}

// InBody 230 (lectura por USB): el equipo entrega todo excepto la grasa
// visceral, que debe anotarse a mano desde la pantalla o la hoja impresa.
export const INBODY_230_PROFILE: DeviceProfile = {
  id: "inbody-230",
  label: "InBody 230",
  expected: [
    { field: "weight", label: "peso" },
    { field: "smm", label: "masa musculoesquelética" },
    { field: "fatMass", label: "masa grasa" },
    { field: "fatPercent", label: "porcentaje de grasa" },
    { field: "tbw", label: "agua corporal total" },
    { field: "segmentalLean", label: "segmentales de masa magra" },
    { field: "segmentalFat", label: "segmentales de masa grasa" },
    { field: "ffm", label: "masa libre de grasa" },
    { field: "softLeanMass", label: "masa magra blanda" },
    { field: "bmr", label: "metabolismo basal" },
    { field: "whr", label: "índice cintura-cadera" },
    {
      field: "visceralFat",
      label: "grasa visceral",
      hint: "anótela de la hoja del InBody",
    },
  ],
};

// Equipo genérico que mide R/Xc (o mediciones manuales con esos valores): el
// reporte se apoya en la ecuación.
export const GENERIC_RXC_PROFILE: DeviceProfile = {
  id: "generic-rxc",
  label: "equipo genérico de R/Xc",
  expected: [
    { field: "weight", label: "peso" },
    { field: "resistance", label: "resistencia (R)" },
    { field: "reactance", label: "reactancia (Xc)" },
    { field: "phaseAngle", label: "ángulo de fase" },
    { field: "equation", label: "ecuación" },
  ],
};

// Selección de perfil por equipo: el InBody 230 (USB) entrega el bloque
// decodificado con todos sus campos; cualquier otro equipo (o un InBody
// importado por CSV/XLSX sin bloque decodificado) se revisa contra el perfil
// genérico de R/Xc.
export function profileForDevice(device: {
  manufacturer: string;
  model: string;
}): DeviceProfile {
  const is230 =
    /inbody/i.test(device.manufacturer || "") && /230/.test(device.model || "");
  return is230 ? INBODY_230_PROFILE : GENERIC_RXC_PROFILE;
}

// Resumen de una medición que basta para revisar el perfil: campos planos de
// Measurement + el bloque decodificado del InBody 230 (cuando existe).
export interface ProfileCheckInput {
  weightKg?: number | null;
  resistanceR?: number | null;
  reactanceXc?: number | null;
  phaseAngleDeg?: number | null;
  // Ángulo de fase derivado por la app (atan(Xc/R)) cuando el equipo no lo
  // reporta: el reporte sí lo muestra.
  calcPhaseAngle?: number | null;
  inbodyMuscleMass?: number | null;
  inbodyFatMass?: number | null;
  inbodyFatPercent?: number | null;
  inbodyVisceralFat?: number | null;
  inbodyTBW?: number | null;
  inbodyRawJson?: string | null;
  equationId?: string | null;
}

function hasSeg(v: SegmentalValues | null | undefined): boolean {
  if (!v) return false;
  return [v.rightArm, v.leftArm, v.trunk, v.rightLeg, v.leftLeg].some(
    (n) => n != null && Number.isFinite(n)
  );
}

function finite(...values: (number | null | undefined)[]): boolean {
  return values.some((v) => v != null && Number.isFinite(v));
}

// Campos del perfil que la medición NO tiene. Lista vacía = reporte completo.
export function missingReportFields(
  input: ProfileCheckInput,
  device: { manufacturer: string; model: string }
): FieldLabel[] {
  const profile = profileForDevice(device);
  const decoded = decodeInBodyRaw(input.inbodyRawJson);
  const present: Record<ReportField, boolean> = {
    weight: finite(input.weightKg),
    smm: finite(input.inbodyMuscleMass, decoded?.smmKg),
    fatMass: finite(input.inbodyFatMass),
    fatPercent: finite(input.inbodyFatPercent),
    tbw: finite(input.inbodyTBW),
    segmentalLean: hasSeg(decoded?.segmental?.leanKg),
    segmentalFat: hasSeg(decoded?.segmental?.fatKg),
    ffm: finite(decoded?.ffmKg),
    softLeanMass: finite(decoded?.softLeanMassKg),
    bmr: finite(decoded?.bmrKcal),
    whr: finite(decoded?.whr),
    visceralFat: finite(input.inbodyVisceralFat),
    resistance: finite(input.resistanceR),
    reactance: finite(input.reactanceXc),
    phaseAngle: finite(input.phaseAngleDeg, input.calcPhaseAngle),
    equation: input.equationId != null,
  };
  return profile.expected.filter((f) => !present[f.field]);
}

// Mensaje para el personal, p. ej.:
// "Este reporte saldrá sin: grasa visceral (anótela de la hoja del InBody);
//  metabolismo basal".
export function reportGapsWarning(missing: FieldLabel[]): string | null {
  if (missing.length === 0) return null;
  const parts = missing.map((f) =>
    f.hint ? `${f.label} (${f.hint})` : f.label
  );
  return `Este reporte saldrá sin: ${parts.join("; ")}.`;
}
