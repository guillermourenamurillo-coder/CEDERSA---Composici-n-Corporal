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

export async function getCurrentUser(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<SessionUser | null> {
  const session = await getServerSession(req, res, authOptions);
  if (!session?.user) return null;
  const u = session.user as any;
  return {
    id: u.id,
    email: u.email ?? "",
    name: u.name ?? "",
    role: u.role as UserRole,
  };
}

// Versión para App Router (route handlers) — sin req/res.
export async function getAppSession(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  if (!session?.user) return null;
  const u = session.user as any;
  return {
    id: u.id,
    email: u.email ?? "",
    name: u.name ?? "",
    role: u.role as UserRole,
  };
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
  participant: { linkedUserId?: string | null; email?: string | null }
) {
  // ADMIN, EVALUADOR e INVESTIGADOR ven todas las fichas (con nombres).
  if (user.role === "ADMIN" || user.role === "EVALUADOR" || user.role === "INVESTIGADOR")
    return true;
  // USUARIO solo ve su propio registro vinculado (por linkedUserId o por email coincidente).
  if (user.role === "USUARIO") {
    if (participant.linkedUserId && participant.linkedUserId === user.id) return true;
    if (
      participant.email &&
      participant.email.toLowerCase() === user.email.toLowerCase()
    )
      return true;
  }
  return false;
}

/**
 * Vincula automáticamente un Participant a una cuenta USUARIO por email coincidente.
 * Solo vincula si el Participant no tiene linkedUserId y si la cuenta existe y es rol USUARIO.
 * Idempotente: no hace nada si ya está vinculado o no hay coincidencia.
 */
export async function autoLinkParticipantByEmail(
  participantId: string,
  participantEmail: string | null | undefined
): Promise<void> {
  if (!participantEmail) return;
  const emailNorm = participantEmail.toLowerCase().trim();
  if (!emailNorm) return;
  try {
    const existing = await db.participant.findUnique({
      where: { id: participantId },
      select: { linkedUserId: true, email: true },
    });
    if (!existing || existing.linkedUserId) return; // ya vinculado
    const user = await db.user.findFirst({
      where: { email: emailNorm, role: "USUARIO", active: true },
      select: { id: true },
    });
    if (!user) return;
    // Verificar que no haya otro participante ya vinculado a este usuario
    const otherLinked = await db.participant.findFirst({
      where: { linkedUserId: user.id, NOT: { id: participantId } },
      select: { id: true },
    });
    if (otherLinked) return;
    await db.participant.update({
      where: { id: participantId },
      data: { linkedUserId: user.id },
    });
  } catch {
    // best-effort: la vinculación no debe bloquear el flujo principal
  }
}

/**
 * Vincula automáticamente una cuenta USUARIO recién creada/iniciada a un
 * Participant existente con el mismo email (sin distinguir mayúsculas).
 */
export async function autoLinkUserToParticipant(userId: string, userEmail: string): Promise<void> {
  const emailNorm = userEmail.toLowerCase().trim();
  if (!emailNorm) return;
  try {
    const existing = await db.participant.findFirst({
      where: { linkedUserId: userId },
      select: { id: true },
    });
    if (existing) return; // ya vinculado a un participante
    const participant = await db.participant.findFirst({
      where: {
        email: { equals: emailNorm, mode: "insensitive" },
        linkedUserId: null,
      },
    });
    if (!participant) return;
    await db.participant.update({
      where: { id: participant.id },
      data: { linkedUserId: userId },
    });
  } catch {
    // best-effort
  }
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
