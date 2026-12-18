import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  unauthorizedResponse,
  forbiddenResponse,
  notFoundResponse,
  logAction,
} from "@/lib/permissions";

// PUT /api/devices/[id] — actualizar dispositivo.
// ADMIN y EVALUADOR, los mismos roles que pueden crear.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const { id } = await params;
  const body = await req.json();
  const existing = await db.device.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();

  if (!body.manufacturer || !body.model || !body.biaType) {
    return Response.json(
      { error: "manufacturer, model y biaType son requeridos" },
      { status: 400 }
    );
  }

  // Número de serie: validar unicidad si cambia (excluyendo este equipo).
  const serialNumber = body.serialNumber ? String(body.serialNumber).trim() : null;
  if (serialNumber && serialNumber !== existing.serialNumber) {
    const clash = await db.device.findFirst({
      where: { serialNumber, NOT: { id } },
    });
    if (clash) {
      return Response.json(
        { error: "Ya existe un dispositivo con ese número de serie." },
        { status: 409 }
      );
    }
  }

  const updated = await db.device.update({
    where: { id },
    data: {
      manufacturer: body.manufacturer,
      model: body.model,
      serialNumber,
      biaType: body.biaType,
      electrodesCount: body.electrodesCount ? Number(body.electrodesCount) : null,
      frequenciesKHz: body.frequenciesKHz || null,
      softwareName: body.softwareName || null,
      softwareVersion: body.softwareVersion || null,
      calibrationDate: body.calibrationDate ? new Date(body.calibrationDate) : null,
    },
  });
  await logAction(
    user.id,
    "UPDATE",
    `Dispositivo actualizado: ${updated.manufacturer} ${updated.model}`
  );
  return Response.json(updated);
}

// DELETE /api/devices/[id] — eliminar dispositivo. Solo ADMIN.
// Si tiene mediciones asociadas se rechaza con 409 para no romper la
// trazabilidad histórica de las evaluaciones.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();
  const { id } = await params;
  const existing = await db.device.findUnique({
    where: { id },
    include: { _count: { select: { measurements: true } } },
  });
  if (!existing) return notFoundResponse();

  if (existing._count.measurements > 0) {
    return Response.json(
      {
        error: `Este dispositivo tiene ${existing._count.measurements} evaluaciones registradas y no se puede eliminar. Edítelo en su lugar.`,
      },
      { status: 409 }
    );
  }

  await db.device.delete({ where: { id } });
  await logAction(
    user.id,
    "DELETE",
    `Dispositivo eliminado: ${existing.manufacturer} ${existing.model}`
  );
  return Response.json({ ok: true });
}
