import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  unauthorizedResponse,
  notFoundResponse,
} from "@/lib/permissions";
import { usuarioServiceConsentDenied } from "@/lib/consent-server";

// GET /api/me/measurements — devuelve las mediciones del USUARIO autenticado.
// Solo aplica a rol USUARIO. Incluye la evolución completa con device y equation.
// PRIVACIDAD: la búsqueda del participante es EXCLUSIVAMENTE por linkedUserId.
export async function GET(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Cuenta USUARIO sin consentimiento de servicio vigente: 403 (tanda 10).
  const consentDenied = await usuarioServiceConsentDenied(user);
  if (consentDenied) return consentDenied;
  if (user.role !== "USUARIO") {
    return Response.json(
      { error: "Este endpoint es exclusivo para rol USUARIO." },
      { status: 403 }
    );
  }
  // Buscar participante vinculado únicamente por linkedUserId
  const participant = await db.participant.findFirst({
    where: { linkedUserId: user.id },
    select: { id: true },
  });
  if (!participant) {
    return notFoundResponse(
      "Aún no tiene evaluaciones vinculadas. Solicite al personal del centro que vincule su cuenta a su ficha."
    );
  }
  const url = new URL(req.url);
  const range = url.searchParams.get("range") || "all";
  // Sin límite de filas: el take de 200 en orden ascendente cortaba las
  // evaluaciones MÁS RECIENTES (se quedaba con las más viejas). Las
  // mediciones son de una sola ficha, así que el histórico es acotado.
  // Las evaluaciones anuladas no se muestran al usuario (tanda 7).
  const measurements = await db.measurement.findMany({
    where: { participantId: participant.id, voided: false },
    orderBy: { measuredAt: "asc" },
    include: {
      device: { select: { manufacturer: true, model: true, biaType: true } },
      equation: { select: { name: true, authors: true, year: true } },
      conditions: true,
    },
  });

  // Aplicar filtro de rango si no es "all"
  let filtered = measurements;
  if (range !== "all") {
    const daysMap: Record<string, number> = {
      "7d": 7,
      "30d": 30,
      "3m": 90,
      "6m": 180,
      "1a": 365,
    };
    const days = daysMap[range];
    if (days) {
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
      filtered = measurements.filter(
        (m) => new Date(m.measuredAt).getTime() >= cutoff
      );
    }
  }

  return Response.json({
    participantId: participant.id,
    measurements: filtered,
    total: filtered.length,
  });
}
