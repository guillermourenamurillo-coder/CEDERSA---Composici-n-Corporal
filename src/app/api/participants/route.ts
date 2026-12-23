import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  logAction,
} from "@/lib/permissions";
import { roundHeightCm } from "@/lib/measurements/validate";
import { recordConsent, applyAccountResearchConsentOnLink, effectiveConsentStatesForParticipants } from "@/lib/consent-server";

// GET /api/participants — lista de participantes.
// Solo ADMIN y EVALUADOR. INVESTIGADOR es un rol de datos anónimos (Ley 8968):
// sin fichas, sin nombres, sin identificadores personales.
// USUARIO no tiene acceso (usa /api/me/participant).
// Incluye el último registro de INVESTIGACIÓN de cada ficha (estado vigente
// con fecha, método y quién lo registró) y el estado efectivo de SERVICIO e
// INVESTIGACIÓN (ficha + cuenta vinculada) para mostrarlo en la ficha.
export async function GET() {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const participants = await db.participant.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      consentRecords: {
        where: { kind: "INVESTIGACION" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        include: {
          recordedBy: { select: { name: true } },
          user: { select: { name: true } },
        },
      },
    },
  });
  // Conteo de evaluaciones vigentes (las anuladas no cuentan, tanda 7): mismo
  // _count de antes, pero filtrado, para no cambiar la forma de la respuesta.
  const activeCounts = await db.measurement.groupBy({
    by: ["participantId"],
    where: { voided: false },
    _count: { _all: true },
  });
  const countByParticipant = new Map(
    activeCounts.map((r) => [r.participantId, r._count._all])
  );
  // Estados efectivos (SERVICIO, INVESTIGACIÓN y CORREO) de cada ficha,
  // incluyendo el consentimiento electrónico de la cuenta vinculada.
  const states = await effectiveConsentStatesForParticipants(participants);
  return Response.json(
    participants.map((p) => ({
      ...p,
      _count: { measurements: countByParticipant.get(p.id) ?? 0 },
      consentState:
        states.get(p.id) ?? { servicio: null, investigacion: null, correo: null },
    }))
  );
}

// POST /api/participants — crear participante.
// Solo ADMIN y EVALUADOR pueden crear (INVESTIGADOR: datos anónimos, sin fichas).
export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const body = await req.json();
  const required = ["fullName", "sex", "birthDate", "heightCm"];
  for (const f of required) {
    if (body[f] === undefined || body[f] === null || body[f] === "") {
      return Response.json({ error: `Campo requerido: ${f}` }, { status: 400 });
    }
  }
  // Validar email único si se proporciona
  const email = body.email ? body.email.toLowerCase().trim() : null;
  if (email) {
    const existing = await db.participant.findUnique({ where: { email } });
    if (existing) {
      return Response.json(
        { error: "Ya existe un participante con ese correo electrónico." },
        { status: 409 }
      );
    }
  }
  const internalId = body.internalId || `P-${Date.now().toString(36).toUpperCase()}`;
  // Referencia opcional del formulario firmado en papel (solo se usa al
  // registrar el consentimiento de investigación).
  const consentFormRef =
    typeof body.consentFormRef === "string" ? body.consentFormRef.trim() : "";
  // Referencia opcional del formulario de consentimiento de SERVICIO firmado
  // en papel (folio o número).
  const serviceConsentRef =
    typeof body.serviceConsentRef === "string" ? body.serviceConsentRef.trim() : "";
  // Referencia opcional del formulario de consentimiento CORREO (envío de
  // resultados por correo) firmado en papel.
  const emailConsentRef =
    typeof body.emailConsentRef === "string" ? body.emailConsentRef.trim() : "";
  // linkedUserId: vínculo explícito elegido por el personal en el formulario.
  // Sin auto-vinculación por correo (privacidad): el email es solo dato de contacto.
  let linkedUserId: string | null = null;
  if (body.linkedUserId !== undefined && body.linkedUserId !== "" && body.linkedUserId !== null) {
    // Validar que la cuenta existe y es USUARIO
    const linkedUser = await db.user.findUnique({
      where: { id: body.linkedUserId },
      select: { id: true, role: true },
    });
    if (!linkedUser || linkedUser.role !== "USUARIO") {
      return Response.json(
        { error: "La cuenta vinculada debe existir y tener rol USUARIO." },
        { status: 400 }
      );
    }
    // Validar que no esté ya vinculada a otro participante
    const otherLinked = await db.participant.findFirst({
      where: { linkedUserId: body.linkedUserId },
      select: { id: true },
    });
    if (otherLinked) {
      return Response.json(
        { error: "Esa cuenta ya está vinculada a otro participante." },
        { status: 409 }
      );
    }
    linkedUserId = body.linkedUserId;
  }
  const created = await db.participant.create({
    data: {
      internalId,
      fullName: body.fullName,
      identification: body.identification || null,
      email,
      sex: body.sex,
      birthDate: new Date(body.birthDate),
      heightCm: roundHeightCm(Number(body.heightCm)),
      physicalActivity: body.physicalActivity || null,
      populationCategory: body.populationCategory || null,
      isAthlete: !!body.isAthlete,
      sport: body.sport || null,
      observations: body.observations || null,
      consentDataUse: !!body.consentDataUse,
      linkedUserId,
    },
  });

  // Consentimiento de investigación (Ley 8968): si la ficha nace con la
  // casilla marcada, el personal registra el formulario en papel → se crea
  // el ConsentRecord PAPEL correspondiente. Si nace desmarcada y se vincula
  // una cuenta con consentimiento de investigación vigente otorgado, se
  // aplica a la ficha y se registra (electrónico). No se inventan
  // registros históricos para fichas sin cambios.
  if (body.consentDataUse) {
    await recordConsent({
      kind: "INVESTIGACION",
      granted: true,
      method: "PAPEL",
      participantId: created.id,
      recordedById: user.id,
      notes: consentFormRef ? `Referencia del formulario: ${consentFormRef}` : null,
    });
  } else if (linkedUserId) {
    await applyAccountResearchConsentOnLink(linkedUserId, created.id);
  }

  // Consentimiento de SERVICIO firmado en papel: si la ficha nace con la
  // casilla marcada, se registra el formulario (método PAPEL, con la
  // referencia del formulario como nota). El historial es append-only.
  if (body.serviceConsentPaper === true) {
    await recordConsent({
      kind: "SERVICIO",
      granted: true,
      method: "PAPEL",
      participantId: created.id,
      recordedById: user.id,
      notes: serviceConsentRef || null,
    });
    await logAction(
      user.id,
      "CONSENT",
      `Consentimiento SERVICIO otorgado en la ficha ${created.internalId} (papel)`
    );
  }

  // Consentimiento CORREO (envío de resultados por correo) firmado en papel:
  // mismo tratamiento que el de servicio — append-only y con referencia.
  if (body.emailConsentPaper === true) {
    await recordConsent({
      kind: "CORREO",
      granted: true,
      method: "PAPEL",
      participantId: created.id,
      recordedById: user.id,
      notes: emailConsentRef || null,
    });
    await logAction(
      user.id,
      "CONSENT",
      `Consentimiento CORREO otorgado en la ficha ${created.internalId} (papel)`
    );
  }

  await logAction(
    user.id,
    "CREATE",
    `Participante creado: ${created.internalId} - ${created.fullName}`
  );
  const reloaded = await db.participant.findUnique({ where: { id: created.id } });
  return Response.json(reloaded || created, { status: 201 });
}
