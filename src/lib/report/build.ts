// Construcción del reporte PDF de una medición — fuente única compartida.
// ============================================================================
// La usan POST /api/reports/[measurementId]/generate-pdf (descarga) y POST
// /api/reports/[measurementId]/send-email (adjunto del correo): ambos deben
// generar EXACTAMENTE el mismo PDF y el mismo nombre de archivo.
// ============================================================================
import { db } from "@/lib/db";
import { generateMeasurementPdf } from "@/lib/pdf/generator";
import { appDateParts } from "@/lib/age";

export interface BuiltReport {
  // Medición con participante, dispositivo, evaluador, ecuación, condiciones
  // y composición corporal incluidos (lo que espera el generador del PDF).
  measurement: Record<string, unknown> & {
    id: string;
    measuredAt: Date;
    participantId: string;
    superseded: boolean;
    participant: { id: string; internalId: string; fullName: string; email: string | null };
  };
  pdfBuffer: Buffer;
  fileName: string;
}

// Carga la medición, el historial HASTA esa medición (nunca posterior) y
// genera el PDF. Devuelve null si la medición no existe.
export async function buildMeasurementReport(
  measurementId: string
): Promise<BuiltReport | null> {
  const measurement = await db.measurement.findUnique({
    where: { id: measurementId },
    include: {
      participant: true,
      device: true,
      evaluator: true,
      equation: true,
      conditions: true,
      bodyComposition: true,
    },
  });
  if (!measurement) return null;

  // Historial para la página 2 del reporte: evaluaciones no reemplazadas de
  // esta persona HASTA la medición del reporte (nunca posteriores a ella),
  // en orden cronológico (el PDF muestra las últimas 6).
  const historyRaw = await db.measurement.findMany({
    where: {
      participantId: measurement.participantId,
      superseded: false,
      measuredAt: { lte: measurement.measuredAt },
    },
    orderBy: { measuredAt: "asc" },
    select: {
      id: true,
      measuredAt: true,
      weightKg: true,
      inbodyMuscleMass: true,
      inbodyFatMass: true,
      inbodyFatPercent: true,
      calcFM: true,
      calcFatPercent: true,
    },
  });

  const pdfBuffer = generateMeasurementPdf(measurement as any, {
    history: historyRaw,
  });

  // Nombre de archivo: CEDERSA_<código interno>_<fecha de medición>.pdf
  // (fecha de la medición en hora CR; nunca el nombre de la persona).
  const { year, month, day } = appDateParts(measurement.measuredAt);
  const fileName = `CEDERSA_${measurement.participant.internalId}_${year}-${String(
    month
  ).padStart(2, "0")}-${String(day).padStart(2, "0")}.pdf`;

  return { measurement: measurement as unknown as BuiltReport["measurement"], pdfBuffer, fileName };
}
