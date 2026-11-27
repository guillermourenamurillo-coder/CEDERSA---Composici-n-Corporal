import { db } from "@/lib/db";
import {
  getAppSession,
  unauthorizedResponse,
  notFoundResponse,
} from "@/lib/permissions";

// GET /api/me/participant — devuelve el Participant vinculado al USUARIO autenticado.
// Solo aplica a rol USUARIO. Si no hay vínculo, responde 404 con mensaje guía.
// ADMIN, EVALUADOR, INVESTIGADOR no usan este endpoint (tienen acceso completo vía /api/participants).
export async function GET() {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "USUARIO") {
    return Response.json(
      { error: "Este endpoint es exclusivo para rol USUARIO." },
      { status: 403 }
    );
  }
  // Buscar participante vinculado por linkedUserId o por email coincidente.
  const participant = await db.participant.findFirst({
    where: {
      OR: [
        { linkedUserId: user.id },
        {
          email: { equals: user.email, mode: "insensitive" },
        },
      ],
    },
    include: {
      measurements: {
        orderBy: { measuredAt: "asc" },
        include: { device: true, equation: true, conditions: true },
        take: 200,
      },
    },
  });
  if (!participant) {
    return notFoundResponse(
      "Aún no tiene evaluaciones vinculadas. Solicite al personal del centro que registre su correo en su ficha."
    );
  }
  return Response.json(participant);
}
