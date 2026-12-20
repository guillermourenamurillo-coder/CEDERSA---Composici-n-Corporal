// Helpers de control de acceso basado en roles (RBAC)
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import type { UserRole } from "@prisma/client";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

// Lee el usuario VIGENTE de la base: rol, nombre y estado al día.
// El rol del JWT puede tener hasta 8 horas; el de la base siempre es el
// actual. Si la cuenta no existe o está desactivada (active=false) se
// responde como no autenticado.
async function sessionUserFromDb(userId: string): Promise<SessionUser | null> {
  const u = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, role: true, active: true },
  });
  if (!u || !u.active) return null;
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

export async function getCurrentUser(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<SessionUser | null> {
  const session = await getServerSession(req, res, authOptions);
  const u = (session?.user as { id?: string } | undefined) ?? undefined;
  if (!u?.id) return null;
  return sessionUserFromDb(u.id);
}

// Versión para App Router (route handlers) — sin req/res.
export async function getAppSession(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  const u = (session?.user as { id?: string } | undefined) ?? undefined;
  if (!u?.id) return null;
  return sessionUserFromDb(u.id);
}

// Verifica rol y devuelve usuario o respuesta de error para route handlers.
export async function requireAppRole(
  roles: UserRole[]
): Promise<{ user: SessionUser | null; error: Response | null }> {
  const user = await getAppSession();
  if (!user) return { user: null, error: unauthorizedResponse() };
  if (!hasRole(user, roles)) return { user, error: forbiddenResponse() };
  return { user, error: null };
}

export function hasRole(user: SessionUser | null, roles: UserRole[]): boolean {
  if (!user) return false;
  return roles.includes(user.role);
}

export function unauthorizedResponse(message = "No autorizado") {
  return Response.json({ error: message }, { status: 401 });
}

export function forbiddenResponse(message = "Acción no permitida para su rol") {
  return Response.json({ error: message }, { status: 403 });
}

export function notFoundResponse(message = "Recurso no encontrado") {
  return Response.json({ error: message }, { status: 404 });
}

export async function requireRole(req: NextApiRequest, res: NextApiResponse, roles: UserRole[]) {
  const user = await getCurrentUser(req, res);
  if (!user) return { user: null, error: unauthorizedResponse() };
  if (!hasRole(user, roles)) return { user, error: forbiddenResponse() };
  return { user, error: null };
}

export function canViewParticipant(
  user: SessionUser,
  participant: { linkedUserId?: string | null }
) {
  // ADMIN y EVALUADOR ven todas las fichas (con nombres).
  // INVESTIGADOR ya NO: su rol es de datos anónimos (Investigación,
  // Ecuaciones BIA y Dispositivos, los dos últimos en solo lectura) y no
  // puede acceder a fichas ni a ningún dato personal.
  if (user.role === "ADMIN" || user.role === "EVALUADOR") return true;
  // USUARIO solo ve su propio registro si el personal lo vinculó explícitamente
  // (linkedUserId). El correo NO otorga acceso: la coincidencia por email no es
  // una prueba de identidad.
  if (user.role === "USUARIO") {
    if (participant.linkedUserId && participant.linkedUserId === user.id) return true;
  }
  return false;
}

export async function logAction(
  userId: string,
  action: string,
  details?: string,
  measurementId?: string
) {
  try {
    await db.auditLog.create({
      data: { userId, action, details, measurementId },
    });
  } catch {
    // best-effort
  }
}
