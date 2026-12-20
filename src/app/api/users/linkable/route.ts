import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
} from "@/lib/permissions";

// GET /api/users/linkable — cuentas de rol USUARIO activas disponibles para
// vincular a una ficha de participante (selector "Cuenta vinculada").
// Acceso: solo ADMIN y EVALUADOR (INVESTIGADOR: rol de datos anónimos, sin
// fichas ni cuentas personales).
//
// Devuelve id, name y email (nunca se expone el ID en la UI; se usa solo como
// valor interno del selector). Por defecto excluye las cuentas ya vinculadas a
// cualquier participante. Con ?participantId=<id> se excluyen las cuentas
// vinculadas a OTRO participante, pero se incluye la cuenta ya vinculada a
// ese participante (para conservar el vínculo actual al editar).
export async function GET(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();

  const url = new URL(req.url);
  const participantId = url.searchParams.get("participantId");

  // IDs de cuentas ya vinculadas a un participante (excluyendo, si aplica,
  // el vínculo propio del participante que se está editando).
  const linkedParticipants = await db.participant.findMany({
    where: participantId
      ? { linkedUserId: { not: null }, NOT: { id: participantId } }
      : { linkedUserId: { not: null } },
    select: { linkedUserId: true },
  });
  const linkedUserIds = Array.from(
    new Set(
      linkedParticipants
        .map((p) => p.linkedUserId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const users = await db.user.findMany({
    where: {
      role: "USUARIO",
      active: true,
      id: linkedUserIds.length > 0 ? { notIn: linkedUserIds } : undefined,
    },
    select: { id: true, name: true, email: true },
    orderBy: { name: "asc" },
  });

  return Response.json(users);
}
