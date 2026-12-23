import { db } from "@/lib/db";
import {
  getAppSession,
  unauthorizedResponse,
  notFoundResponse,
} from "@/lib/permissions";
import { usuarioServiceConsentDenied } from "@/lib/consent-server";

// GET /api/me/participant — devuelve el Participant vinculado al USUARIO autenticado.
// Solo aplica a rol USUARIO. Si no hay vínculo, responde 404 con mensaje guía.
// ADMIN, EVALUADOR, INVESTIGADOR no usan este endpoint (tienen acceso completo vía /api/participants).
// PRIVACIDAD: la búsqueda es EXCLUSIVAMENTE por linkedUserId. El correo del
// participante no otorga acceso: la coincidencia por email no es prueba de identidad.
export async function GET() {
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
  // Buscar participante vinculado únicamente por linkedUserId.
  // Sin límite de filas: el take de 200 en orden ascendente cortaba las
  // evaluaciones MÁS RECIENTES de la ficha (se quedaba con las más viejas).
  // La ficha es de una sola persona, así que el histórico completo es acotado.
  const participant = await db.participant.findFirst({
    where: { linkedUserId: user.id },
    include: {
      // Las evaluaciones anuladas no se muestran al usuario (tanda 7).
      measurements: {
        where: { voided: false },
        orderBy: { measuredAt: "asc" },
        include: { device: true, equation: true, conditions: true },
      },
    },
  });
  if (!participant) {
    return notFoundResponse(
      "Aún no tiene evaluaciones vinculadas. Solicite al personal del centro que vincule su cuenta a su ficha."
    );
  }
  return Response.json(participant);
}
