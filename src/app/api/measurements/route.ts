import { NextRequest } from "next/server";
import type { Equation } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSession, forbiddenResponse, unauthorizedResponse } from "@/lib/permissions";
import { equationIncompatibilityReason, type ExcludeReason } from "@/lib/equations/selector";
import { ageAt } from "@/lib/age";
import { parseMeasurementBody } from "@/lib/measurements/validate";
import { effectiveConsentStatesForParticipants } from "@/lib/consent-server";

export async function GET(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Solo ADMIN y EVALUADOR: el listado muestra nombres y fichas. INVESTIGADOR
  // es un rol de datos anónimos y no puede listar mediciones.
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const url = new URL(req.url);
  const participantId = url.searchParams.get("participantId");
  const where: any = {};
  if (participantId) where.participantId = participantId;

  // Paginación: ?page y ?pageSize (por defecto 50, máximo 100), con el
  // total para los controles Anterior/Siguiente de Reportes. Así ya no se
  // pierden las evaluaciones antiguas que quedaban fuera del límite de 200.
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.min(
    100,
    Math.max(1, parseInt(url.searchParams.get("pageSize") || "50", 10) || 50)
  );
  const [total, measurements] = await Promise.all([
    db.measurement.count({ where }),
    db.measurement.findMany({
      where,
      orderBy: { measuredAt: "desc" },
      include: {
        participant: true,
        device: true,
        equation: true,
        evaluator: { select: { id: true, name: true, email: true } },
      },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  // Estado efectivo de consentimientos (incluye CORREO) de las fichas de la
  // página: habilita o deshabilita el botón de envío por correo de Reportes.
  const consentStates = await effectiveConsentStatesForParticipants(
    measurements.map((m) => m.participant)
  );
  return Response.json({
    measurements: measurements.map((m) => ({
      ...m,
      participant: {
        ...m.participant,
        consentState: consentStates.get(m.participant.id) ?? {
          servicio: null,
          investigacion: null,
          correo: null,
        },
      },
    })),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  });
}

export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Solo ADMIN y EVALUADOR registran mediciones. USUARIO no (autogestión
  // solo lectura) e INVESTIGADOR tampoco (rol de datos anónimos).
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const body = await req.json();
  if (!body.participantId || !body.deviceId) {
    return Response.json({ error: "participantId y deviceId son requeridos" }, { status: 400 });
  }
  const participant = await db.participant.findUnique({ where: { id: body.participantId } });
  if (!participant) return Response.json({ error: "Participante no encontrado" }, { status: 404 });
  const device = await db.device.findUnique({ where: { id: body.deviceId } });
  if (!device) return Response.json({ error: "Dispositivo no encontrado" }, { status: 404 });

  const measuredAt = body.measuredAt ? new Date(body.measuredAt) : new Date();
  if (isNaN(measuredAt.getTime())) {
    return Response.json(
      { error: "La fecha de medición no es válida." },
      { status: 400 }
    );
  }

  // Validación numérica única (parser + rangos plausibles): vacío = null,
  // 0 se conserva como 0, texto no numérico y valores fuera de rango → 400
  // con el nombre del campo (antes un 0 se guardaba como vacío y un texto
  // producía un 500 sin mensaje).
  const parsed = parseMeasurementBody(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const v = parsed.values;

  const heightCm = v.heightCm ?? participant.heightCm;
  const weightKg = v.weightKg;
  const R = v.resistanceR;
  const Xc = v.reactanceXc;

  // Cálculos transparentes si hay R y altura
  let calcResistanceIndex: number | null = null;
  let calcPhaseAngle: number | null = null;
  let calcFFM: number | null = null;
  let calcFM: number | null = null;
  let calcFatPercent: number | null = null;
  let calcFFMI: number | null = null;
  let calcFMI: number | null = null;
  let calcTBW: number | null = null;

  if (R && heightCm) {
    calcResistanceIndex = (heightCm * heightCm) / R;
  }
  if (Xc && R) {
    calcPhaseAngle = (Math.atan(Xc / R) * 180) / Math.PI;
  }
  const eqId = body.equationId || null;
  let equation: Equation | null = null;
  if (eqId) {
    equation = await db.equation.findUnique({ where: { id: eqId } });
  }
  // Edad exacta: años cumplidos en la fecha de la medición (comparando mes
  // y día, en zona America/Costa_Rica; la fecha de nacimiento es fecha de
  // calendario). La resta simple de años daba un año de más antes del
  // cumpleaños.
  const age = ageAt(participant.birthDate, measuredAt);
  // Defensa en el servidor: la ecuación debe seguir siendo compatible con el
  // sexo y la edad del participante y con la frecuencia de la medición
  // (mismo criterio que el selector). Si no lo es, se rechaza con 400 en vez
  // de calcular con ella.
  if (equation) {
    // La frecuencia ya viene normalizada por el parser único (null = vacía).
    const measurementFrequencyKHz = v.frequencyKHz;
    const reason = equationIncompatibilityReason(equation, {
      sex: participant.sex,
      age,
      frequencyKHz: measurementFrequencyKHz,
    });
    if (reason) {
      return Response.json(
        { error: incompatibilityMessage(equation, reason, age, measurementFrequencyKHz) },
        { status: 400 }
      );
    }
  }
  if (equation && R) {
    const sexCode = participant.sex === "MASCULINO" ? 1 : 0;
    // Importa el calculador (server-side)
    const { computeEquationOutput, computeFM, computeFatPercent, computeFFMI, computeFMI } =
      await import("@/lib/equations/bia");
    const { value } = computeEquationOutput(equation, {
      height: heightCm,
      weight: weightKg || undefined,
      R,
      Xc: Xc || undefined,
      age,
      sexCode,
    });
    if (value !== null) {
      if (equation.outputVariable === "FFM" && weightKg) {
        calcFFM = value;
        calcFM = computeFM(weightKg, value);
        calcFatPercent = computeFatPercent(calcFM, weightKg);
        calcFFMI = computeFFMI(value, heightCm / 100);
        calcFMI = computeFMI(calcFM, heightCm / 100);
      } else if (equation.outputVariable === "TBW") {
        calcTBW = value;
      }
    }
  }

  const created = await db.measurement.create({
    data: {
      participantId: body.participantId,
      deviceId: body.deviceId,
      evaluatorId: user.id,
      measuredAt,
      weightKg,
      heightCm,
      resistanceR: R,
      reactanceXc: Xc,
      impedanceZ: v.impedanceZ,
      phaseAngleDeg: v.phaseAngleDeg,
      frequencyKHz: v.frequencyKHz,
      segRArmR: v.segRArmR,
      segLArmR: v.segLArmR,
      segTrunkR: v.segTrunkR,
      segRLegR: v.segRLegR,
      segLLegR: v.segLLegR,
      segRArmXc: v.segRArmXc,
      segLArmXc: v.segLArmXc,
      segTrunkXc: v.segTrunkXc,
      segRLegXc: v.segRLegXc,
      segLLegXc: v.segLLegXc,
      multiFreqData: body.multiFreqData || null,
      inbodyMuscleMass: v.inbodyMuscleMass,
      inbodyFatMass: v.inbodyFatMass,
      inbodyFatPercent: v.inbodyFatPercent,
      inbodyVisceralFat: v.inbodyVisceralFat,
      inbodyTBW: v.inbodyTBW,
      inbodyECW: v.inbodyECW,
      inbodyICW: v.inbodyICW,
      inbodySegmentalLean: body.inbodySegmentalLean || null,
      inbodyRawJson: body.inbodyRawJson || null,
      dataOrigin: body.dataOrigin || "MANUAL",
      equationId: eqId,
      calcResistanceIndex,
      calcTBW,
      calcFFM,
      calcFM,
      calcFatPercent,
      calcFFMI,
      calcFMI,
      calcPhaseAngle,
      qualityScore: body.qualityScore || "AMARILLO",
      qualityNotes: body.qualityNotes || null,
      conditions: body.conditions
        ? { create: normalizeConditions(body.conditions) }
        : undefined,
      bodyComposition: undefined,
    },
    include: { participant: true, device: true, equation: true, conditions: true },
  });
  return Response.json(created, { status: 201 });
}

function normalizeConditions(c: any) {
  const out: any = {};
  for (const k of [
    "hydrated",
    "recentExercise",
    "recentFood",
    "recentAlcohol",
    "voidedBladder",
    "edema",
    "similarToPrior",
    "removedMetal",
    "followedProtocol",
    "correctPosture",
  ]) {
    if (c[k] !== undefined) out[k] = !!c[k];
  }
  out.notes = c.notes || null;
  return out;
}

// Mensaje claro de rechazo cuando la ecuación elegida no es compatible con
// el participante o con la frecuencia de la medición.
function incompatibilityMessage(
  equation: Equation,
  reason: ExcludeReason,
  age: number,
  measurementFrequencyKHz: number | null
): string {
  const eqName = `${equation.name} (${equation.year})`;
  let detail: string;
  if (reason === "sexo") {
    const eqSex =
      equation.sex === "MASCULINO"
        ? "hombres"
        : equation.sex === "FEMENINO"
          ? "mujeres"
          : "ambos sexos";
    detail = `no es compatible con el sexo del participante (fue validada para ${eqSex})`;
  } else if (reason === "edad") {
    const range =
      equation.ageRangeMin != null && equation.ageRangeMax != null
        ? `${equation.ageRangeMin}-${equation.ageRangeMax} años`
        : equation.ageRangeMin != null
          ? `mayores de ${equation.ageRangeMin} años`
          : equation.ageRangeMax != null
            ? `menores de ${equation.ageRangeMax} años`
            : "un rango de edad distinto";
    detail = `fue validada para ${range} y el participante tiene ${age} años`;
  } else {
    detail = `fue validada a ${equation.frequencyKHz} kHz y la medición se registró a ${measurementFrequencyKHz} kHz (difieren en más de 1 kHz)`;
  }
  return `La ecuación ${eqName} ${detail}. Seleccione otra ecuación o guarde la medición sin ecuación.`;
}
