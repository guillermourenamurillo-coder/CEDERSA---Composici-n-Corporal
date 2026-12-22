import { getAppSession, forbiddenResponse, unauthorizedResponse } from "@/lib/permissions";
import { isMailConfigured } from "@/lib/mailer";

// GET /api/reports/email-status — ¿hay SMTP configurado?
// ============================================================================
// Consulta liviana para ADMIN y EVALUADOR (401 sin sesión, 403 a los demás
// roles): permite deshabilitar con explicación el botón "Enviar por correo"
// sin exponer ninguna variable, valor ni credencial: solo un booleano.
// ============================================================================
export async function GET() {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") {
    return forbiddenResponse();
  }
  return Response.json({ configured: isMailConfigured() });
}
