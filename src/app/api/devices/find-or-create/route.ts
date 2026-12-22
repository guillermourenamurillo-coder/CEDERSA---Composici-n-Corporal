import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  unauthorizedResponse,
  forbiddenResponse,
  logAction,
} from "@/lib/permissions";
import { normalizeSearchText } from "@/lib/search";

// POST /api/devices/find-or-create — opción «Otro» del paso Dispositivo.
// ============================================================================
// Busca o crea el dispositivo con que se midió cuando no está registrado
// (ingreso manual desde la hoja de otro equipo). Solo ADMIN y EVALUADOR.
//
// Cuerpo: { manufacturer, model } (ambos requeridos, sin recortar a vacío).
// Antes de crear busca un equipo igual: mismo fabricante y modelo con el
// normalizador institucional de búsqueda (sin mayúsculas ni tildes —
// src/lib/search.ts). Si existe, lo devuelve tal cual (created: false)
// para no duplicar; la tabla de dispositivos del centro es pequeña, así
// que la comparación se hace en memoria. Si no existe, lo crea con
// biaType "OTRO" (tipo desconocido) y queda en la lista para las
// próximas evaluaciones (created: true).
export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();
  const body = await req.json().catch(() => ({}));
  const manufacturer =
    typeof body?.manufacturer === "string" ? body.manufacturer.trim() : "";
  const model = typeof body?.model === "string" ? body.model.trim() : "";
  if (!manufacturer || !model) {
    return Response.json(
      { error: "Fabricante y modelo son requeridos." },
      { status: 400 }
    );
  }
  const existing = await db.device.findMany();
  const match = existing.find(
    (d) =>
      normalizeSearchText(d.manufacturer) === normalizeSearchText(manufacturer) &&
      normalizeSearchText(d.model) === normalizeSearchText(model)
  );
  if (match) {
    return Response.json({ ...match, created: false });
  }
  const created = await db.device.create({
    data: {
      manufacturer,
      model,
      serialNumber: null,
      biaType: "OTRO",
      electrodesCount: null,
      frequenciesKHz: null,
      softwareName: null,
      softwareVersion: null,
      calibrationDate: null,
    },
  });
  await logAction(
    user.id,
    "CREATE",
    `Dispositivo creado desde evaluación (Otro): ${created.manufacturer} ${created.model}`
  );
  return Response.json({ ...created, created: true }, { status: 201 });
}
