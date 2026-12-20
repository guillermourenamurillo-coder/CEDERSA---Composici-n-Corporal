import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { getAppSession, unauthorizedResponse, logAction } from "@/lib/permissions";

// POST /api/me/password — cambia la contraseña de la cuenta autenticada.
// Disponible para TODOS los roles.
//  - Requiere la contraseña actual (se verifica con bcrypt).
//  - La nueva debe tener al menos 8 caracteres y ser distinta de la actual.
//  - Se registra en la bitácora "Contraseña cambiada" (nunca la contraseña).
//  - Se fija User.passwordChangedAt para invalidar TODAS las sesiones
//    abiertas de la cuenta (los tokens JWT emitidos antes quedan
//    rechazados); incluida esta: el cliente debe volver a iniciar sesión.
export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json(
      { error: "Cuerpo de la solicitud no válido." },
      { status: 400 }
    );
  }
  const currentPassword = (body as { currentPassword?: unknown }).currentPassword;
  const newPassword = (body as { newPassword?: unknown }).newPassword;

  if (typeof currentPassword !== "string" || currentPassword.length === 0) {
    return Response.json(
      { error: "Debe indicar su contraseña actual." },
      { status: 400 }
    );
  }
  if (typeof newPassword !== "string" || newPassword.length < 8) {
    return Response.json(
      { error: "La nueva contraseña debe tener al menos 8 caracteres." },
      { status: 400 }
    );
  }
  if (newPassword === currentPassword) {
    return Response.json(
      { error: "La nueva contraseña debe ser distinta de la actual." },
      { status: 400 }
    );
  }

  const existing = await db.user.findUnique({
    where: { id: user.id },
    select: { id: true, email: true, passwordHash: true },
  });
  if (!existing) return unauthorizedResponse();

  const ok = await bcrypt.compare(currentPassword, existing.passwordHash);
  if (!ok) {
    return Response.json(
      { error: "La contraseña actual es incorrecta." },
      { status: 400 }
    );
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await db.user.update({
    where: { id: user.id },
    data: { passwordHash, passwordChangedAt: new Date() },
  });
  // Bitácora: solo el hecho del cambio, nunca la contraseña.
  await logAction(user.id, "PASSWORD", `Contraseña cambiada: ${existing.email}`);

  return Response.json({ ok: true });
}
