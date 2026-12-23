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
import { usuarioServiceConsentDenied } from "@/lib/consent-server";

// GET /api/measurements/[id] — detalle de una medición.
// Solo ADMIN y EVALUADOR: el detalle muestra la ficha y los datos personales.
// INVESTIGADOR: 403 (rol de datos anónimos).
// USUARIO: solo sus propias mediciones (vinculadas por linkedUserId o email).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Cuenta USUARIO sin consentimiento de servicio vigente: 403 (tanda 10).
  const consentDenied = await usuarioServiceConsentDenied(user);
  if (consentDenied) return consentDenied;
  if (user.role === "INVESTIGADOR") return forbiddenResponse();
  const { id } = await params;
  const m = await db.measurement.findUnique({
    where: { id },
    include: {
      participant: true,
      device: true,
      equation: true,
      evaluator: { select: { id: true, name: true, email: true } },
      conditions: true,
      bodyComposition: true,
    },
  });
  if (!m) return notFoundResponse();
  // USUARIO: verificar que la medición pertenece a su participante vinculado.
  if (user.role === "USUARIO" && !canViewParticipant(user, m.participant)) {
    return forbiddenResponse("No tiene acceso a esta medición.");
  }
  return Response.json(m);
}

// DELETE /api/measurements/[id] — eliminar medición.
// Solo ADMIN.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();
  const { id } = await params;
  const existing = await db.measurement.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();
  await db.measurement.delete({ where: { id } });
  await logAction(user.id, "DELETE", `Medición eliminada: ${id}`);
  return Response.json({ ok: true });
}

