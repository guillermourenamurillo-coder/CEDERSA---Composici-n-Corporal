import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  notFoundResponse,
  logAction,
} from "@/lib/permissions";
import bcrypt from "bcryptjs";

const VALID_ROLES = ["ADMIN", "EVALUADOR", "INVESTIGADOR", "USUARIO"];

// PUT /api/users/[id] — actualiza una cuenta (solo ADMIN).
// Protecciones:
//  - el rol debe ser uno de los 4 válidos (400 si no);
//  - un ADMIN no puede quitarse a sí mismo el rol ADMIN ni desactivarse;
//  - el sistema nunca puede quedar sin al menos un ADMIN activo;
//  - si se cambia la contraseña, se fija passwordChangedAt para invalidar
//    las sesiones abiertas de esa cuenta.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Cuerpo de la solicitud no válido." }, { status: 400 });
  }
  const existing = await db.user.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();

  const data: any = {};

  if (body.role !== undefined) {
    if (typeof body.role !== "string" || !VALID_ROLES.includes(body.role)) {
      return Response.json({ error: "Rol no válido." }, { status: 400 });
    }
    if (body.role !== existing.role) data.role = body.role;
  }
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return Response.json({ error: "Nombre no válido." }, { status: 400 });
    }
    data.name = body.name.trim();
  }
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") {
      return Response.json({ error: "active debe ser booleano." }, { status: 400 });
    }
    if (body.active !== existing.active) {
      data.active = body.active;
      // Al desactivar se sella la revocación de sesiones (passwordChangedAt):
      // los tokens vigentes quedan invalidados y NO reviven si la cuenta se
      // reactiva más tarde; la persona inicia sesión de nuevo.
      if (body.active === false) data.passwordChangedAt = new Date();
    }
  }
  if (body.password !== undefined && body.password !== "") {
    if (typeof body.password !== "string" || body.password.length < 8) {
      return Response.json(
        { error: "La contraseña debe tener al menos 8 caracteres." },
        { status: 400 }
      );
    }
    data.passwordHash = await bcrypt.hash(body.password, 10);
    data.passwordChangedAt = new Date();
  }
  if (body.email !== undefined && body.email !== existing.email) {
    if (typeof body.email !== "string" || !body.email.trim()) {
      return Response.json({ error: "Correo no válido." }, { status: 400 });
    }
    const clash = await db.user.findUnique({
      where: { email: body.email.toLowerCase().trim() },
    });
    if (clash) return Response.json({ error: "Correo en uso" }, { status: 409 });
    data.email = body.email.toLowerCase().trim();
  }

  // Auto-protección: un ADMIN no puede degradarse ni desactivarse a sí
  // mismo (sería quedarse fuera del sistema por error).
  if (id === user.id) {
    if (existing.role === "ADMIN" && data.role !== undefined && data.role !== "ADMIN") {
      return Response.json(
        { error: "No puede quitarse a sí mismo el rol ADMINISTRADOR." },
        { status: 400 }
      );
    }
    if (existing.active && data.active === false) {
      return Response.json(
        { error: "No puede desactivar su propia cuenta." },
        { status: 400 }
      );
    }
  }

  // Nunca dejar el sistema sin al menos un ADMIN activo: si este cambio
  // degrada o desactiva a un ADMIN activo, debe existir otro.
  const losesAdmin =
    existing.role === "ADMIN" &&
    existing.active &&
    ((data.role !== undefined && data.role !== "ADMIN") || data.active === false);
  if (losesAdmin) {
    const otherActiveAdmins = await db.user.count({
      where: { role: "ADMIN", active: true, id: { not: id } },
    });
    if (otherActiveAdmins === 0) {
      return Response.json(
        {
          error:
            "No puede dejar el sistema sin administradores: esta es la única cuenta ADMINISTRADORA activa. Cree o active otro ADMINISTRADOR antes de continuar.",
        },
        { status: 400 }
      );
    }
  }

  if (Object.keys(data).length === 0) {
    // Nada que cambiar: devolver el estado actual sin tocar la base.
    return Response.json({
      id: existing.id,
      email: existing.email,
      name: existing.name,
      role: existing.role,
      active: existing.active,
    });
  }

  const updated = await db.user.update({
    where: { id },
    data,
    select: { id: true, email: true, name: true, role: true, active: true },
  });
  await logAction(user.id, "UPDATE", `Usuario actualizado: ${updated.email}`);
  return Response.json(updated);
}

function countLabel(n: number, singular: string, plural: string) {
  return `${n} ${n === 1 ? singular : plural}`;
}

function joinLabels(parts: string[]): string {
  if (parts.length === 1) return parts[0];
  return parts.slice(0, -1).join(", ") + " y " + parts[parts.length - 1];
}

// DELETE /api/users/[id] — elimina una cuenta (solo ADMIN).
// Nunca se borra en cascada: si la cuenta tiene cualquier registro asociado
// (evaluaciones como evaluador, bitácora, consentimientos, reportes,
// fichas vinculadas) se responde 409 con el detalle y se sugiere
// desactivarla en su lugar.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();
  const { id } = await params;
  if (id === user.id) {
    return Response.json(
      { error: "No puede eliminar su propia cuenta." },
      { status: 400 }
    );
  }
  const existing = await db.user.findUnique({ where: { id } });
  if (!existing) return notFoundResponse();

  // Nunca dejar el sistema sin al menos un ADMIN activo.
  if (existing.role === "ADMIN" && existing.active) {
    const otherActiveAdmins = await db.user.count({
      where: { role: "ADMIN", active: true, id: { not: id } },
    });
    if (otherActiveAdmins === 0) {
      return Response.json(
        {
          error:
            "No puede eliminar la única cuenta ADMINISTRADORA activa del sistema. Desactívela solo después de crear otro ADMINISTRADOR.",
        },
        { status: 400 }
      );
    }
  }

  // TODAS las relaciones de User que impiden la eliminación (nada en cascada).
  const [evaluations, auditLogs, consentsGiven, consentsRecorded, linkedParticipants, reports] =
    await Promise.all([
      db.measurement.count({ where: { evaluatorId: id } }),
      db.auditLog.count({ where: { userId: id } }),
      db.consentRecord.count({ where: { userId: id } }),
      db.consentRecord.count({ where: { recordedById: id } }),
      db.participant.count({ where: { linkedUserId: id } }),
      db.report.count({ where: { generatedBy: id } }),
    ]);
  const parts: string[] = [];
  if (evaluations > 0) parts.push(countLabel(evaluations, "evaluación", "evaluaciones"));
  if (auditLogs > 0)
    parts.push(countLabel(auditLogs, "registro de bitácora", "registros de bitácora"));
  if (consentsGiven > 0)
    parts.push(countLabel(consentsGiven, "consentimiento otorgado", "consentimientos otorgados"));
  if (consentsRecorded > 0)
    parts.push(
      countLabel(consentsRecorded, "consentimiento registrado", "consentimientos registrados")
    );
  if (linkedParticipants > 0)
    parts.push(countLabel(linkedParticipants, "ficha vinculada", "fichas vinculadas"));
  if (reports > 0) parts.push(countLabel(reports, "reporte generado", "reportes generados"));
  if (parts.length > 0) {
    const total =
      evaluations + auditLogs + consentsGiven + consentsRecorded + linkedParticipants + reports;
    return Response.json(
      {
        error:
          `Esta cuenta tiene ${total} ${total === 1 ? "registro asociado" : "registros asociados"}` +
          ` (${joinLabels(parts)}) y no puede eliminarse; desactívela en su lugar.`,
      },
      { status: 409 }
    );
  }

  try {
    await db.user.delete({ where: { id } });
  } catch {
    // Por si existe alguna relación no contemplada: nunca borrar en cascada.
    return Response.json(
      {
        error:
          "Esta cuenta tiene registros asociados y no puede eliminarse; desactívela en su lugar.",
      },
      { status: 409 }
    );
  }
  await logAction(user.id, "DELETE", `Usuario eliminado: ${existing.email}`);
  return Response.json({ ok: true });
}
