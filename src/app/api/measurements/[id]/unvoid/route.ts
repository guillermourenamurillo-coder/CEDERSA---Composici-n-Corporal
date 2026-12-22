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

// POST /api/measurements/[id]/unvoid — revierte la anulación de una
// evaluación (solo ADMIN). Los campos de anulación se limpian y el cambio
// queda en la bitácora (AuditLog: UNVOID_MEASUREMENT, con el motivo
// original); la evaluación vuelve a aparecer en todos los listados.
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") {
    return forbiddenResponse("Solo un administrador puede revertir anulaciones.");
  }
  const { id } = await params;
  const m = await db.measurement.findUnique({
    where: { id },
    include: {
      participant: { select: { internalId: true, fullName: true } },
    },
  });
  if (!m) return notFoundResponse("Evaluación no encontrada.");
  if (!m.voided) {
    return Response.json({ error: "La evaluación no está anulada." }, { status: 409 });
  }
  await db.measurement.update({
    where: { id },
    data: {
      voided: false,
      voidedAt: null,
      voidedById: null,
      voidReason: null,
    },
  });
  const { year, month, day } = appDateParts(m.measuredAt);
  await logAction(
    user.id,
    "UNVOID_MEASUREMENT",
    `Anulación revertida · ficha ${m.participant.internalId} (${m.participant.fullName}) · medición del ${day}/${month}/${year} · motivo original: ${m.voidReason ?? "sin motivo"}`,
    id
  );
  return Response.json({ ok: true });
}
