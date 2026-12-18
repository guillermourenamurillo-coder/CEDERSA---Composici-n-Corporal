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

// GET /api/participants/[id] — ficha completa del participante.
// ADMIN, EVALUADOR e INVESTIGADOR: acceso a cualquier ficha.
// USUARIO: solo su propia ficha (vinculada explícitamente por linkedUserId).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  const { id } = await params;
  const p = await db.participant.findUnique({
    where: { id },
    include: {
      measurements: {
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
// ADMIN, EVALUADOR e INVESTIGADOR pueden editar.
// USUARIO: prohibido.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role === "USUARIO") return forbiddenResponse();
  const { id } = await params;
  const body = await req.json();
  const existing = await db.participant.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();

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
      heightCm: body.heightCm ? Number(body.heightCm) : existing.heightCm,
      physicalActivity: body.physicalActivity ?? existing.physicalActivity,
      populationCategory: body.populationCategory ?? existing.populationCategory,
      isAthlete: body.isAthlete ?? existing.isAthlete,
      sport: body.sport ?? existing.sport,
      observations: body.observations ?? existing.observations,
      consentDataUse: body.consentDataUse ?? existing.consentDataUse,
      linkedUserId,
    },
  });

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
