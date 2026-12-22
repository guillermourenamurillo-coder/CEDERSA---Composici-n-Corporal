// Procedencia de cada evaluación (tanda 8).
// ============================================================================
// `dataOrigin` dice CÓMO entraron los valores (MANUAL, USB, CSV, XLSX...).
// `provenance` dice DE DÓNDE viene la evaluación: si se midió en vivo en
// CEDERSA o si es un registro histórico traído después. En investigación los
// orígenes no deben mezclarse, por eso la exportación lleva la columna
// `procedencia` y un filtro por ella.
//
// Campo nuevo y opcional (esquema aditivo): las evaluaciones guardadas antes
// de la tanda 8 tienen provenance = null y su procedencia se DEDUCE de
// dataOrigin con resolveProvenance().
//
// Este módulo se importa en el cliente y en el servidor: sin Prisma.
// ============================================================================

export const PROVENANCES = [
  "USB_VIVO",
  "MANUAL_VIVO",
  "HISTORICO_MANUAL",
  "HISTORICO_PDF",
  "HISTORICO_CSV",
] as const;

export type Provenance = (typeof PROVENANCES)[number];

export const PROVENANCE_LABELS: Record<Provenance, string> = {
  USB_VIVO: "USB en vivo",
  MANUAL_VIVO: "Manual en vivo",
  HISTORICO_MANUAL: "Histórico manual (hoja anterior)",
  HISTORICO_PDF: "Histórico PDF de LookinBody",
  HISTORICO_CSV: "Histórico CSV/Excel",
};

export function isProvenance(v: unknown): v is Provenance {
  return typeof v === "string" && (PROVENANCES as readonly string[]).includes(v);
}

// Procedencia por defecto según el modo de ingreso, para las evaluaciones
// sin el campo (anteriores a la tanda 8) o cuando el cliente no la envía.
export function provenanceFromDataOrigin(dataOrigin: string | null | undefined): Provenance {
  switch ((dataOrigin || "").toUpperCase()) {
    case "USB":
      return "USB_VIVO";
    case "CSV":
    case "XLSX":
      return "HISTORICO_CSV";
    case "PDF":
      return "HISTORICO_PDF";
    default:
      return "MANUAL_VIVO";
  }
}

// Procedencia vigente de una evaluación: el campo guardado o, si falta, la
// deducida de dataOrigin.
export function resolveProvenance(m: {
  provenance?: string | null;
  dataOrigin?: string | null;
}): Provenance {
  return isProvenance(m.provenance) ? m.provenance : provenanceFromDataOrigin(m.dataOrigin);
}
