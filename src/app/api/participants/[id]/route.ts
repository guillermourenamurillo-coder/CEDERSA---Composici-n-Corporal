import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  notFoundResponse,
  logAction,
  canViewParticipant,
} from "@/lib/permissions";
import { roundHeightCm } from "@/lib/measurements/validate";
import { recordConsent, applyAccountResearchConsentOnLink, effectiveParticipantConsent, usuarioServiceConsentDenied } from "@/lib/consent-server";

// GET /api/participants/[id] — ficha completa del participante.
// Solo ADMIN y EVALUADOR (INVESTIGADOR: rol de datos anónimos, sin fichas).
// USUARIO: solo su propia ficha (vinculada explícitamente por linkedUserId).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Cuenta USUARIO sin consentimiento de servicio vigente: 403 (tanda 10).
  const consentDenied = await usuarioServiceConsentDenied(user);
  if (consentDenied) return consentDenied;
  const { id } = await params;
  const p = await db.participant.findUnique({
    where: { id },
    include: {
      // Las evaluaciones anuladas no se listan en la ficha (tanda 7).
      measurements: {
        where: { voided: false },
        orderBy: { measuredAt: "asc" },
        include: { device: true, equation: true },
      },
    },
  });
  if (!p) return notFoundResponse();
  if (!canViewParticipant(user, p)) return forbiddenResponse("No tiene acceso a esta ficha.");
  return Response.json(p);
}

// PUT /api/participants/[id] — actualizar participante.
// Solo ADMIN y EVALUADOR pueden editar (INVESTIGADOR: datos anónimos).
// USUARIO: prohibido.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const { id } = await params;
  const body = await req.json();
  const existing = await db.participant.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();

  // Referencia opcional del formulario firmado en papel (solo se usa si en
  // este guardado cambia la casilla de consentimiento de investigación).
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
  // Estado efectivo de SERVICIO de la ficha ANTES del guardado (ficha +
  // cuenta vinculada): es el que decide si la casilla de papel cambia el
  // estado y hay que registrar un nuevo ConsentRecord.
  const serviceBefore = await effectiveParticipantConsent(existing, "SERVICIO");
  const serviceGrantedBefore = serviceBefore?.granted ?? false;
  // Estado efectivo de CORREO antes del guardado (misma lógica).
  const emailBefore = await effectiveParticipantConsent(existing, "CORREO");
  const emailGrantedBefore = emailBefore?.granted ?? false;

  // Email: validar unicidad si cambia
  const newEmail =
    body.email !== undefined
      ? body.email
        ? body.email.toLowerCase().trim()
        : null
      : existing.email;
  if (newEmail && newEmail !== existing.email) {
    const clash = await db.participant.findFirst({
      where: { email: newEmail, NOT: { id } },
    });
    if (clash) {
      return Response.json(
        { error: "Ya existe un participante con ese correo electrónico." },
        { status: 409 }
      );
    }
  }

  // linkedUserId: vínculo explícito elegido por el personal en el selector.
  // Si el selector no cambia, se envía el mismo valor y el vínculo se conserva.
  // Validaciones: la cuenta debe existir, ser USUARIO y no estar vinculada a otro participante.
  let linkedUserId = existing.linkedUserId;
  if (body.linkedUserId !== undefined) {
    if (body.linkedUserId === "" || body.linkedUserId === null) {
      linkedUserId = null; // desvincular
    } else {
      // Verificar que la cuenta existe y es USUARIO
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
      // Verificar que no esté ya vinculada a otro participante
      const otherLinked = await db.participant.findFirst({
        where: { linkedUserId: body.linkedUserId, NOT: { id } },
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
  }

  const updated = await db.participant.update({
    where: { id },
    data: {
      fullName: body.fullName ?? existing.fullName,
      identification: body.identification ?? existing.identification,
      email: newEmail,
      sex: body.sex ?? existing.sex,
      birthDate: body.birthDate ? new Date(body.birthDate) : existing.birthDate,
      heightCm: body.heightCm ? roundHeightCm(Number(body.heightCm)) : existing.heightCm,
      physicalActivity: body.physicalActivity ?? existing.physicalActivity,
      populationCategory: body.populationCategory ?? existing.populationCategory,
      isAthlete: body.isAthlete ?? existing.isAthlete,
      sport: body.sport ?? existing.sport,
      observations: body.observations ?? existing.observations,
      consentDataUse: body.consentDataUse ?? existing.consentDataUse,
      linkedUserId,
    },
  });

  // Consentimiento de investigación (Ley 8968): al marcar o desmarcar la
  // casilla se crea un ConsentRecord PAPEL (historial append-only; nunca se
  // edita el registro anterior). Las fichas que no cambian la casilla
  // conservan su estado actual sin registros inventados.
  const consentChanged =
    body.consentDataUse !== undefined &&
    body.consentDataUse !== existing.consentDataUse;
  if (consentChanged) {
    await recordConsent({
      kind: "INVESTIGACION",
      granted: !!body.consentDataUse,
      method: "PAPEL",
      participantId: id,
      recordedById: user.id,
      notes: consentFormRef ? `Referencia del formulario: ${consentFormRef}` : null,
    });
    await logAction(
      user.id,
      "CONSENT",
      `Consentimiento INVESTIGACION ${
        body.consentDataUse ? "otorgado" : "retirado"
      } en la ficha ${updated.internalId} (papel)`
    );
  }

  // Consentimiento de SERVICIO firmado en papel (Ley 8968): igual que el de
  // investigación, al marcar o desmarcar la casilla se crea un
  // ConsentRecord PAPEL (append-only; nunca se edita ni borra el registro
  // anterior). Si la casilla no cambia, no se registra nada. Se compara con
  // el estado EFECTIVO (ficha + cuenta vinculada): desmarcar la casilla de
  // una ficha cuyo consentimiento venía de la cuenta electrónica registra
  // el retiro en papel, que pasa a ser el más reciente.
  const serviceChanged =
    body.serviceConsentPaper !== undefined &&
    !!body.serviceConsentPaper !== serviceGrantedBefore;
  if (serviceChanged) {
    await recordConsent({
      kind: "SERVICIO",
      granted: !!body.serviceConsentPaper,
      method: "PAPEL",
      participantId: id,
      recordedById: user.id,
      notes: serviceConsentRef || null,
    });
    await logAction(
      user.id,
      "CONSENT",
      `Consentimiento SERVICIO ${
        body.serviceConsentPaper ? "otorgado" : "retirado"
      } en la ficha ${updated.internalId} (papel)`
    );
  }

  // Consentimiento CORREO (envío de resultados por correo) firmado en papel:
  // misma lógica que SERVICIO — se compara con el estado EFECTIVO (ficha +
  // cuenta vinculada) y se crea un registro PAPEL solo si cambia. Append-only.
  const emailChanged =
    body.emailConsentPaper !== undefined &&
    !!body.emailConsentPaper !== emailGrantedBefore;
  if (emailChanged) {
    await recordConsent({
      kind: "CORREO",
      granted: !!body.emailConsentPaper,
      method: "PAPEL",
      participantId: id,
      recordedById: user.id,
      notes: emailConsentRef || null,
    });
    await logAction(
      user.id,
      "CONSENT",
      `Consentimiento CORREO ${
        body.emailConsentPaper ? "otorgado" : "retirado"
      } en la ficha ${updated.internalId} (papel)`
    );
  }

  // Al vincular (o re-vincular) una cuenta con la ficha: si la cuenta tiene
  // otorgado el consentimiento de investigación vigente, se aplica a la
  // ficha y se registra. Solo consentimientos positivos (nunca sobrescribe
  // un consentimiento de papel vigente).
  const linkChanged = linkedUserId !== existing.linkedUserId;
  if (linkChanged && linkedUserId) {
    await applyAccountResearchConsentOnLink(linkedUserId, id);
  }

  // Sin auto-vinculación por correo (privacidad): el email del participante es
  // solo un dato de contacto; el vínculo se guarda únicamente desde el selector.

  await logAction(user.id, "UPDATE", `Participante actualizado: ${updated.internalId}`);
  const reloaded = await db.participant.findUnique({ where: { id } });
  return Response.json(reloaded || updated);
}

// DELETE /api/participants/[id] — eliminar participante.
// Solo ADMIN.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();
  const { id } = await params;
  const existing = await db.participant.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();
  await db.participant.delete({ where: { id } });
  await logAction(user.id, "DELETE", `Participante eliminado: ${existing.internalId}`);
  return Response.json({ ok: true });
}
