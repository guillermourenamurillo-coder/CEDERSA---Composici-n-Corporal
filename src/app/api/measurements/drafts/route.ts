import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAppSession, forbiddenResponse, unauthorizedResponse, logAction } from "@/lib/permissions";
import { effectiveConsentStatesForParticipants } from "@/lib/consent-server";

// Borradores de evaluación (tanda 9).
// ============================================================================
// Una evaluación de una ficha sin consentimiento de servicio vigente no se
// guarda (POST /api/measurements responde 403). Para no perder lo digitado,
// la pantalla guarda aquí el estado del formulario como borrador; cuando el
// consentimiento queda registrado en Participantes, se retoma desde Nueva
// evaluación y, al guardarse la evaluación, el borrador se elimina.
// Los borradores no aparecen en reportes, historial ni investigación.
// Solo ADMIN y EVALUADOR (los mismos roles que registran evaluaciones).
//
// GET  → lista de borradores pendientes (sin el formulario), con el estado
//        actual del consentimiento de servicio de cada ficha.
// POST → { participantId, formState, draftId? } crea el borrador, o lo
//        actualiza si draftId es de la misma ficha.
// ============================================================================
const MAX_FORM_STATE = 1024 * 1024; // 1 MB (incluye la lectura cruda del USB)

async function staffOnly() {
  const user = await getAppSession();
  if (!user) return { user: null, error: unauthorizedResponse() };
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") {
    return { user: null, error: forbiddenResponse() };
  }
  return { user, error: null };
}

export async function GET() {
  const { user, error } = await staffOnly();
  if (!user) return error!;
  const drafts = await db.measurementDraft.findMany({
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      createdAt: true,
      updatedAt: true,
      createdBy: { select: { name: true } },
      participant: {
        select: { id: true, internalId: true, fullName: true, linkedUserId: true, consentDataUse: true },
      },
    },
  });
  const states = await effectiveConsentStatesForParticipants(
    Array.from(new Map(drafts.map((d) => [d.participant.id, d.participant])).values())
  );
  return Response.json(
    drafts.map((d) => ({
      id: d.id,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      createdByName: d.createdBy?.name ?? null,
      participant: {
        id: d.participant.id,
        internalId: d.participant.internalId,
        fullName: d.participant.fullName,
      },
      serviceConsentGranted: states.get(d.participant.id)?.servicio?.granted === true,
    }))
  );
}

export async function POST(req: NextRequest) {
  const { user, error } = await staffOnly();
  if (!user) return error!;
  const body = await req.json().catch(() => null);
  const participantId = typeof body?.participantId === "string" ? body.participantId : "";
  const formState = body?.formState;
  if (!participantId || formState === undefined || formState === null) {
    return Response.json({ error: "participantId y formState son requeridos" }, { status: 400 });
  }
  const serialized = typeof formState === "string" ? formState : JSON.stringify(formState);
  if (serialized.length > MAX_FORM_STATE) {
    return Response.json({ error: "El borrador es demasiado grande." }, { status: 400 });
  }
  try {
    JSON.parse(serialized);
  } catch {
    return Response.json({ error: "El borrador no es válido." }, { status: 400 });
  }
  const participant = await db.participant.findUnique({
    where: { id: participantId },
    select: { id: true, internalId: true },
  });
  if (!participant) return Response.json({ error: "Participante no encontrado" }, { status: 404 });

  const draftId = typeof body?.draftId === "string" ? body.draftId : "";
  const existing = draftId
    ? await db.measurementDraft.findFirst({ where: { id: draftId, participantId } })
    : null;
  const draft = existing
    ? await db.measurementDraft.update({
        where: { id: existing.id },
        data: { formState: serialized },
        select: { id: true },
      })
    : await db.measurementDraft.create({
        data: { participantId, createdById: user.id, formState: serialized },
        select: { id: true },
      });
  await logAction(
    user.id,
    "DRAFT",
    `Borrador de evaluación ${existing ? "actualizado" : "guardado"} (ficha ${participant.internalId}): ` +
      "pendiente del consentimiento de servicio"
  );
  return Response.json({ id: draft.id }, { status: existing ? 200 : 201 });
}
