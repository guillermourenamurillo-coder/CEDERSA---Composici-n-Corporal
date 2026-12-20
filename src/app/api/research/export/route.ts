import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSession, forbiddenResponse, unauthorizedResponse, logAction } from "@/lib/permissions";
import { ageAt, appDateParts } from "@/lib/age";

// GET /api/research/export — exporta dataset anónimo en CSV.
// No incluye nombres ni identificadores personales.
export async function GET(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "INVESTIGADOR") return forbiddenResponse();

  const url = new URL(req.url);
  const sex = url.searchParams.get("sex");
  const ageMin = url.searchParams.get("ageMin");
  const ageMax = url.searchParams.get("ageMax");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const equationId = url.searchParams.get("equationId");
  const population = url.searchParams.get("population");

  // Procesar TODAS las filas por lotes (cursor sobre id): antes el take
  // fijo de 5000 dejaba fuera el resto del dataset.
  const BATCH = 1000;
  const measurements: Prisma.MeasurementGetPayload<{
    include: { participant: true; device: true; equation: true };
  }>[] = [];
  let cursorId: string | undefined;
  for (;;) {
    const batch = await db.measurement.findMany({
      where: equationId ? { equationId } : {},
      include: { participant: true, device: true, equation: true },
      orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
      take: BATCH,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    measurements.push(...batch);
    if (batch.length < BATCH) break;
    cursorId = batch[batch.length - 1].id;
  }

  const filtered = measurements.filter((m) => {
    if (sex && m.participant.sex !== sex) return false;
    // Edad exacta al momento de la medición (años cumplidos).
    const age = ageAt(m.participant.birthDate, m.measuredAt);
    if (ageMin && age < Number(ageMin)) return false;
    if (ageMax && age > Number(ageMax)) return false;
    if (from && new Date(m.measuredAt) < new Date(from)) return false;
    if (to && new Date(m.measuredAt) > new Date(to)) return false;
    if (population && m.participant.populationCategory !== population) return false;
    // Consentimiento requerido para investigación
    if (!m.participant.consentDataUse) return false;
    return true;
  });

  const headers = [
    "measurement_id_hash",
    "sex",
    "age",
    "height_cm",
    "population_category",
    "is_athlete",
    "device_type",
    "frequency_khz",
    "measured_at",
    "weight_kg",
    "resistance_r",
    "reactance_xc",
    "impedance_z",
    "phase_angle_deg",
    "inbody_muscle_mass",
    "inbody_fat_mass",
    "inbody_fat_percent",
    "inbody_tbw",
    "equation_name",
    "equation_year",
    "calc_resistance_index",
    "calc_ffm",
    "calc_fm",
    "calc_fat_percent",
    "calc_ffmi",
    "calc_fmi",
    "calc_tbw",
    "calc_phase_angle",
    "quality_score",
  ];

  // CSV con escape simple de comillas
  const rows = filtered.map((m) => {
    const age = ageAt(m.participant.birthDate, m.measuredAt);
    const idHash = simpleHash(m.id);
    return [
      idHash,
      m.participant.sex,
      age,
      m.heightCm ?? "",
      m.participant.populationCategory ?? "",
      m.participant.isAthlete ? "1" : "0",
      m.device.biaType,
      m.frequencyKHz ?? "",
      m.measuredAt.toISOString(),
      m.weightKg ?? "",
      m.resistanceR ?? "",
      m.reactanceXc ?? "",
      m.impedanceZ ?? "",
      m.phaseAngleDeg ?? "",
      m.inbodyMuscleMass ?? "",
      m.inbodyFatMass ?? "",
      m.inbodyFatPercent ?? "",
      m.inbodyTBW ?? "",
      m.equation?.name ?? "",
      m.equation?.year ?? "",
      m.calcResistanceIndex ?? "",
      m.calcFFM ?? "",
      m.calcFM ?? "",
      m.calcFatPercent ?? "",
      m.calcFFMI ?? "",
      m.calcFMI ?? "",
      m.calcTBW ?? "",
      m.calcPhaseAngle ?? "",
      m.qualityScore,
    ]
      .map((v) => escapeCsv(String(v)))
      .join(",");
  });

  const csv = [headers.join(","), ...rows].join("\n");
  await logAction(user.id, "EXPORT", `Exportación de investigación: ${filtered.length} registros`);

  // Fecha del archivo en la zona institucional (no en la del servidor UTC).
  const today = appDateParts(new Date());
  const ymd = `${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`;

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="cedersa_dataset_anonimo_${ymd}.csv"`,
    },
  });
}

function escapeCsv(s: string): string {
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function simpleHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return `m${(h >>> 0).toString(16)}`;
}
