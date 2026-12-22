import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  unauthorizedResponse,
  forbiddenResponse,
  notFoundResponse,
  logAction,
} from "@/lib/permissions";
import { appDateParts } from "@/lib/age";

// POST /api/measurements/[id]/void — anula una evaluación (no la borra).
// ============================================================================
// Solo ADMIN (401 sin sesión; 403 cualquier otro rol, incluido EVALUADOR).
// Requiere un motivo obligatorio en el cuerpo { reason } (mínimo 5
// caracteres, tras recortar espacios).
//
// La evaluación anulada NO se elimina: se marca (voided) con la fecha, el
// responsable y el motivo, y desaparece de Reportes (salvo el filtro
// «Mostrar anuladas» del ADMIN), dashboard, evolución, Mi evolución,
// exportación de investigación y envío por correo (409). La anulación es
// reversible (POST .../unvoid) y ambos cambios quedan en la bitácora
// (AuditLog: VOID_MEASUREMENT / UNVOID_MEASUREMENT).
// ============================================================================
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") {
    return forbiddenResponse("Solo un administrador puede anular evaluaciones.");
  }
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 5) {
    return Response.json(
      { error: "El motivo de la anulación es obligatorio (al menos 5 caracteres)." },
      { status: 400 }
    );
  }
  const m = await db.measurement.findUnique({
    where: { id },
    include: {
      participant: { select: { internalId: true, fullName: true } },
    },
  });
  if (!m) return notFoundResponse("Evaluación no encontrada.");
  if (m.voided) {
    return Response.json({ error: "La evaluación ya está anulada." }, { status: 409 });
  }
  await db.measurement.update({
    where: { id },
    data: {
      voided: true,
      voidedAt: new Date(),
      voidedById: user.id,
      voidReason: reason,
    },
  });
  const { year, month, day } = appDateParts(m.measuredAt);
  await logAction(
    user.id,
    "VOID_MEASUREMENT",
    `Evaluación anulada · ficha ${m.participant.internalId} (${m.participant.fullName}) · medición del ${day}/${month}/${year} · motivo: ${reason}`,
    id
  );
  return Response.json({ ok: true });
}
