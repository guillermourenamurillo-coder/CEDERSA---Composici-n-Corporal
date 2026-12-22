import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  notFoundResponse,
  logAction,
} from "@/lib/permissions";

// Un borrador de evaluación (tanda 9). Solo ADMIN y EVALUADOR.
// GET    → el borrador con el estado del formulario, para retomarlo.
// DELETE → descarta el borrador (queda en la bitácora).
async function staffOnly() {
  const user = await getAppSession();
  if (!user) return { user: null, error: unauthorizedResponse() };
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") {
    return { user: null, error: forbiddenResponse() };
  }
  return { user, error: null };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await staffOnly();
  if (!user) return error!;
  const { id } = await params;
  const draft = await db.measurementDraft.findUnique({
    where: { id },
    select: { id: true, participantId: true, formState: true, createdAt: true, updatedAt: true },
  });
  if (!draft) return notFoundResponse("El borrador ya no existe.");
  let formState: unknown;
  try {
    formState = JSON.parse(draft.formState);
  } catch {
    return Response.json({ error: "El borrador está dañado." }, { status: 500 });
  }
  return Response.json({ ...draft, formState });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await staffOnly();
  if (!user) return error!;
  const { id } = await params;
  const draft = await db.measurementDraft.findUnique({
    where: { id },
    select: { id: true, participant: { select: { internalId: true } } },
  });
  if (!draft) return notFoundResponse("El borrador ya no existe.");
  await db.measurementDraft.delete({ where: { id } });
  await logAction(user.id, "DRAFT", `Borrador de evaluación descartado (ficha ${draft.participant.internalId})`);
  return Response.json({ ok: true });
}
