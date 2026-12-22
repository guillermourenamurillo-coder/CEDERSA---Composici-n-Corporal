import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAppSession, forbiddenResponse, unauthorizedResponse, logAction } from "@/lib/permissions";
import { ageAt, appDateParts } from "@/lib/age";
import { getResearchPseudonymKey, researchCode, MISSING_KEY_MESSAGE } from "@/lib/research/pseudonym";
import { isProvenance, resolveProvenance, type Provenance } from "@/lib/provenance";
import { effectiveConsentStatesForParticipants } from "@/lib/consent-server";

// GET /api/research/export — exporta el dataset seudonimizado de investigación
// en CSV (Ley 8968).
//
// Anonimato: NUNCA incluye nombre, cédula, correo, código interno, fecha de
// nacimiento, fecha exacta, observaciones ni deporte. Cada persona se
// identifica únicamente con codigo_persona (HMAC-SHA256 con
// RESEARCH_PSEUDONYM_KEY; sin la variable se responde 503, SIN respaldo en
// el código). La única fecha que se exporta es el MES (AAAA-MM, hora CR).
//
// Alcance de las filas: evaluaciones NO reemplazadas (superseded = false) y
// NO anuladas (voided = false, tanda 7) de fichas con consentimiento de
// investigación vigente: consentDataUse Y el último registro del historial
// de consentimientos (tanda 9, verificado en el servidor). Las demás se
// excluyen; el total excluido queda en la bitácora y en el encabezado
// X-Excluded-No-Consent.
// n_evaluacion y dias_desde_primera se calculan sobre TODAS las evaluaciones
// no reemplazadas de la persona, INDEPENDIENTE de los filtros aplicados.
//
// Acceso: ADMIN e INVESTIGADOR (rol de datos anónimos).
export async function GET(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "INVESTIGADOR") return forbiddenResponse();

  // Sin clave de seudonimización no hay dataset: 503 con mensaje claro y
  // sin respaldo (nunca se derivan códigos con una constante del código).
  const key = getResearchPseudonymKey();
  if (!key) {
    return Response.json({ error: MISSING_KEY_MESSAGE }, { status: 503 });
  }

  const url = new URL(req.url);
  const sex = url.searchParams.get("sex");
  const ageMin = url.searchParams.get("ageMin");
  const ageMax = url.searchParams.get("ageMax");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const equationId = url.searchParams.get("equationId");
  const population = url.searchParams.get("population");
  // Filtro por procedencia (tanda 8): lista separada por comas, p. ej.
  // "USB_VIVO,MANUAL_VIVO". Vacío o ausente = todas las procedencias.
  const provenanceFilter = new Set<Provenance>(
    (url.searchParams.get("provenance") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(isProvenance)
  );

  // Procesar TODAS las evaluaciones no reemplazadas por lotes (cursor sobre
  // id). Los filtros se aplican DESPUÉS, en memoria: n_evaluacion y
  // dias_desde_primera deben contar todas las evaluaciones de la persona
  // aunque el filtro de entrada las excluya de la exportación.
  const BATCH = 1000;
  const measurements: ExportMeasurement[] = [];
  let cursorId: string | undefined;
  for (;;) {
    const batch = await loadBatch(cursorId);
    if (batch.length === 0) break;
    measurements.push(...batch);
    if (batch.length < BATCH) break;
    cursorId = batch[batch.length - 1].id;
  }

  // Orden completo por persona (evaluaciones no reemplazadas): define
  // n_evaluacion (1-based) y la primera evaluación de cada persona.
  const byParticipant = new Map<string, typeof measurements>();
  for (const m of measurements) {
    const list = byParticipant.get(m.participantId);
    if (list) list.push(m);
    else byParticipant.set(m.participantId, [m]);
  }
  const nByMeasurement = new Map<string, number>();
  const firstAtByParticipant = new Map<string, Date>();
  for (const [participantId, list] of byParticipant) {
    list.sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime() || (a.id < b.id ? -1 : 1));
    firstAtByParticipant.set(participantId, list[0].measuredAt);
    list.forEach((m, i) => nByMeasurement.set(m.id, i + 1));
  }

  // Consentimiento de investigación EFECTIVO de cada ficha (tanda 9): el
  // registro más reciente del historial (ficha + cuenta vinculada). Se exige
  // ADEMÁS de consentDataUse: ante cualquier duda, la ficha no se exporta.
  const consentStates = await effectiveConsentStatesForParticipants(
    Array.from(new Map(measurements.map((m) => [m.participant.id, m.participant])).values())
  );
  let excludedNoConsent = 0;

  // Filtros de entrada (no alteran la numeración).
  const filtered = measurements.filter((m) => {
    if (sex && m.participant.sex !== sex) return false;
    // Edad exacta al momento de la medición (años cumplidos).
    const age = ageAt(m.participant.birthDate, m.measuredAt);
    if (ageMin && age < Number(ageMin)) return false;
    if (ageMax && age > Number(ageMax)) return false;
    if (from && new Date(m.measuredAt) < new Date(from)) return false;
    if (to && new Date(m.measuredAt) > new Date(to)) return false;
    if (equationId && m.equationId !== equationId) return false;
    if (population && m.participant.populationCategory !== population) return false;
    if (provenanceFilter.size > 0 && !provenanceFilter.has(resolveProvenance(m))) return false;
    // Consentimiento de investigación requerido para exportar (vigente en
    // la ficha; se sincroniza con la decisión de la cuenta vinculada).
    if (
      !m.participant.consentDataUse ||
      consentStates.get(m.participant.id)?.investigacion?.granted !== true
    ) {
      excludedNoConsent++;
      return false;
    }
    return true;
  });

  // Orden de salida: persona (código) y luego número de evaluación.
  filtered.sort(
    (a, b) =>
      a.participantId.localeCompare(b.participantId) ||
      (nByMeasurement.get(a.id) ?? 0) - (nByMeasurement.get(b.id) ?? 0)
  );

  const rows = filtered.map((m) => {
    const code = researchCode(key, m.participantId);
    const n = nByMeasurement.get(m.id) ?? 0;
    const first = firstAtByParticipant.get(m.participantId) ?? m.measuredAt;
    const { year, month } = appDateParts(m.measuredAt);
    return [
      code,
      n,
      crCalendarDays(first, m.measuredAt),
      `${year}-${String(month).padStart(2, "0")}`,
      ageAt(m.participant.birthDate, m.measuredAt),
      m.participant.sex,
      m.heightCm ?? m.participant.heightCm,
      m.participant.populationCategory ?? "",
      m.participant.isAthlete ? "1" : "0",
      m.frequencyKHz ?? "",
      m.weightKg ?? "",
      m.resistanceR ?? "",
      m.reactanceXc ?? "",
      m.impedanceZ ?? "",
      m.phaseAngleDeg ?? "",
      m.inbodyMuscleMass ?? "",
      m.inbodyFatMass ?? "",
      m.inbodyFatPercent ?? "",
      m.inbodyTBW ?? "",
      m.inbodyVisceralFat ?? "",
      m.inbodyECW ?? "",
      m.inbodyICW ?? "",
      m.segRArmR ?? "",
      m.segLArmR ?? "",
      m.segTrunkR ?? "",
      m.segRLegR ?? "",
      m.segLLegR ?? "",
      m.segRArmXc ?? "",
      m.segLArmXc ?? "",
      m.segTrunkXc ?? "",
      m.segRLegXc ?? "",
      m.segLLegXc ?? "",
      m.device.manufacturer,
      m.device.model,
      m.device.biaType,
      m.dataOrigin,
      resolveProvenance(m),
      m.equation?.name ?? "",
      m.equation?.year ?? "",
      m.calcResistanceIndex ?? "",
      m.calcTBW ?? "",
      m.calcFFM ?? "",
      m.calcFM ?? "",
      m.calcFatPercent ?? "",
      m.calcFFMI ?? "",
      m.calcFMI ?? "",
      m.calcPhaseAngle ?? "",
      m.qualityScore,
      boolCsv(m.conditions?.hydrated),
      boolCsv(m.conditions?.recentExercise),
      boolCsv(m.conditions?.recentFood),
      boolCsv(m.conditions?.recentAlcohol),
      boolCsv(m.conditions?.voidedBladder),
      boolCsv(m.conditions?.edema),
      boolCsv(m.conditions?.similarToPrior),
      boolCsv(m.conditions?.removedMetal),
      boolCsv(m.conditions?.followedProtocol),
      boolCsv(m.conditions?.correctPosture),
    ]
      .map((v) => escapeCsv(String(v)))
      .join(",");
  });

  const csv = [HEADERS.join(","), ...rows].join("\n");
  await logAction(user.id, "EXPORT", `Exportación de investigación: ${filtered.length} registros` +
      (provenanceFilter.size > 0 ? ` (procedencia: ${[...provenanceFilter].join(", ")})` : "") +
      (excludedNoConsent > 0 ? `; ${excludedNoConsent} excluidos por no tener consentimiento de investigación` : "")
  );

  // Fecha del archivo en la zona institucional (no en la del servidor UTC).
  const today = appDateParts(new Date());
  const ymd = `${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`;

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="cedersa_dataset_anonimo_${ymd}.csv"`,
      // Evaluaciones que cumplían los filtros pero se excluyeron por no tener
      // consentimiento de investigación vigente (tanda 9).
      "X-Excluded-No-Consent": String(excludedNoConsent),
    },
  });
}

// Evaluación para exportar: selección explícita de campos (el registro no
// puede filtrar nada que no esté aquí — defensa en profundidad contra
// fugas de datos personales: no se cargan nombre, identificación, correo,
// código interno ni observaciones).
export type ExportMeasurement = Awaited<ReturnType<typeof loadBatch>>[number];

async function loadBatch(cursorId?: string) {
  return db.measurement.findMany({
    // Las evaluaciones anuladas no se exportan (tanda 7).
    where: { superseded: false, voided: false },
    select: {
      id: true,
      participantId: true,
      equationId: true,
      measuredAt: true,
      weightKg: true,
      heightCm: true,
      resistanceR: true,
      reactanceXc: true,
      impedanceZ: true,
      phaseAngleDeg: true,
      frequencyKHz: true,
      segRArmR: true,
      segLArmR: true,
      segTrunkR: true,
      segRLegR: true,
      segLLegR: true,
      segRArmXc: true,
      segLArmXc: true,
      segTrunkXc: true,
      segRLegXc: true,
      segLLegXc: true,
      inbodyMuscleMass: true,
      inbodyFatMass: true,
      inbodyFatPercent: true,
      inbodyVisceralFat: true,
      inbodyTBW: true,
      inbodyECW: true,
      inbodyICW: true,
      dataOrigin: true,
      provenance: true,
      calcResistanceIndex: true,
      calcTBW: true,
      calcFFM: true,
      calcFM: true,
      calcFatPercent: true,
      calcFFMI: true,
      calcFMI: true,
      calcPhaseAngle: true,
      qualityScore: true,
      participant: {
        select: {
          id: true,
          sex: true,
          birthDate: true,
          heightCm: true,
          populationCategory: true,
          isAthlete: true,
          consentDataUse: true,
          linkedUserId: true,
        },
      },
      device: { select: { manufacturer: true, model: true, biaType: true } },
      equation: { select: { name: true, year: true } },
      conditions: {
        select: {
          hydrated: true,
          recentExercise: true,
          recentFood: true,
          recentAlcohol: true,
          voidedBladder: true,
          edema: true,
          similarToPrior: true,
          removedMetal: true,
          followedProtocol: true,
          correctPosture: true,
        },
      },
    },
    orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
    take: 1000,
    ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
  });
}

// Columnas del dataset (57). Sin identificadores personales ni fecha exacta:
// la única fecha es el mes (AAAA-MM, hora CR) y el código es el HMAC.
const HEADERS = [
  "codigo_persona",
  "n_evaluacion",
  "dias_desde_primera",
  "mes",
  "edad",
  "sexo",
  "estatura_cm",
  "categoria_poblacion",
  "es_atleta",
  "frecuencia_khz",
  "peso_kg",
  "resistencia_r",
  "reactance_xc",
  "impedancia_z",
  "angulo_fase_deg",
  "masa_muscular_inbody",
  "masa_grasa_inbody",
  "porcentaje_grasa_inbody",
  "agua_total_inbody",
  "grasa_visceral_inbody",
  "agua_extracelular_inbody",
  "agua_intracelular_inbody",
  "r_brazo_der",
  "r_brazo_izq",
  "r_tronco",
  "r_pierna_der",
  "r_pierna_izq",
  "xc_brazo_der",
  "xc_brazo_izq",
  "xc_tronco",
  "xc_pierna_der",
  "xc_pierna_izq",
  "fabricante_equipo",
  "modelo_equipo",
  "tipo_bia_equipo",
  "origen_datos",
  "procedencia",
  "ecuacion",
  "anio_ecuacion",
  "indice_resistencia_calc",
  "agua_total_calc",
  "ffm_calc",
  "masa_grasa_calc",
  "porcentaje_grasa_calc",
  "ffmi_calc",
  "fmi_calc",
  "angulo_fase_calc",
  "calidad",
  "cond_hidratado",
  "cond_ejercicio_reciente",
  "cond_alimento_reciente",
  "cond_alcohol_reciente",
  "cond_vejiga_vaciada",
  "cond_edema",
  "cond_similar_anterior",
  "cond_metal_retirado",
  "cond_protocolo_seguido",
  "cond_postura_correcta",
];

// Días de calendario (hora CR) entre dos instantes: diferencia de fechas
// calendario, no de 24 horas exactas.
function crCalendarDays(from: Date, to: Date): number {
  const a = appDateParts(from);
  const b = appDateParts(to);
  return (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86400000;
}

// Booleano de condición: "1" true, "0" false, "" desconocido/sin registro.
function boolCsv(v: boolean | null | undefined): string {
  if (v === true) return "1";
  if (v === false) return "0";
  return "";
}

// CSV con escape simple de comillas
function escapeCsv(s: string): string {
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}
