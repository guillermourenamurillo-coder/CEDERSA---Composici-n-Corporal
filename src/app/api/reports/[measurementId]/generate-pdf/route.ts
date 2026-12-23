import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  notFoundResponse,
  logAction,
  canViewParticipant,
} from "@/lib/permissions";
import { usuarioServiceConsentDenied } from "@/lib/consent-server";
import { buildMeasurementReport } from "@/lib/report/build";

// POST /api/reports/[measurementId]/generate-pdf — genera el reporte PDF.
//
// En Vercel serverless el filesystem es efímero y read-only salvo /tmp.
// Por eso devolvemos el PDF directamente como respuesta (streaming binary),
// sin escribirlo a disco. El navegador lo descarga o abre en nueva pestaña.
// El nombre de archivo es CEDERSA_<internalId>_<AAAA-MM-DD>.pdf (fecha de
// la medición en hora CR; nunca el nombre de la persona). El PDF y su nombre
// se construyen en src/lib/report/build.ts, compartidos con la ruta de envío
// por correo (mismo reporte, mismo nombre).
//
// Permisos:
// - ADMIN y EVALUADOR: cualquier medición.
// - INVESTIGADOR: 403 (rol de datos anónimos; el reporte lleva nombre y
//   identificación de la persona evaluada).
// - USUARIO: solo sus propias mediciones (vinculadas).
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ measurementId: string }> }
) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Cuenta USUARIO sin consentimiento de servicio vigente: 403 (tanda 10).
  const consentDenied = await usuarioServiceConsentDenied(user);
  if (consentDenied) return consentDenied;
  if (user.role === "INVESTIGADOR") return forbiddenResponse();
  const { measurementId } = await params;

  const built = await buildMeasurementReport(measurementId);
  if (!built) return notFoundResponse();
  const measurement = built.measurement;

  // USUARIO: verificar que la medición pertenece a su participante vinculado.
  if (user.role === "USUARIO" && !canViewParticipant(user, measurement.participant as any)) {
    return forbiddenResponse("No tiene acceso a este reporte.");
  }

  // Registrar en BD (sin pdfPath persistente; el PDF se sirve on-demand).
  await db.report.create({
    data: {
      measurementId,
      generatedBy: user.id,
      pdfPath: null,
      includesCharts: true,
      includesComparison: true,
    },
  });
  await logAction(
    user.id,
    "EXPORT",
    `Reporte PDF generado para medición ${measurementId}`
  );

  // Devolver el PDF como respuesta binaria directa.
  return new NextResponse(built.pdfBuffer as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${built.fileName}"`,
      "Content-Length": String(built.pdfBuffer.length),
    },
  });
}
