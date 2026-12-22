import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  notFoundResponse,
  logAction,
} from "@/lib/permissions";
import { effectiveParticipantConsent, consentDeniedResponse } from "@/lib/consent-server";
import { buildMeasurementReport } from "@/lib/report/build";
import {
  isMailConfigured,
  isTestTransport,
  sendReportEmail,
  describeMailError,
  maskEmail,
  MailSendTimeoutError,
} from "@/lib/mailer";

// POST /api/reports/[measurementId]/send-email — envía el reporte PDF de la
// medición al correo de la ficha, desde la cuenta del centro (MAIL_FROM).
// ============================================================================
// Permisos: solo ADMIN y EVALUADOR (INVESTIGADOR y USUARIO: 403). Sin sesión:
// 401. Un envío por clic: no hay lotes ni reintentos.
//
// Validaciones (todas en el servidor, en este orden):
//   1. Medición existe (404).
//   2. SMTP configurado (503 "El envío por correo no está configurado").
//   3. Medición no reemplazada (409).
//   4. Medición no anulada (409; tanda 7).
//   5. Ficha con correo (409): el destinatario sale SIEMPRE de
//      participant.email en la base de datos, nunca del cuerpo de la petición
//      (que se ignora por completo).
//   6. Consentimiento CORREO vigente (403 "La persona no ha autorizado el
//      envío por correo…"): el registro más reciente entre la ficha y su
//      cuenta vinculada (Ley 8968, historial append-only).
//
// El PDF es el mismo de generate-pdf (misma construcción, mismo historial
// hasta la medición, mismo nombre CEDERSA_<internalId>_<fecha>.pdf) y va
// como adjunto. El cuerpo del correo no lleva ningún valor de salud.
//
// Trazabilidad: AuditLog action EMAIL_REPORT (measurementId + participantId +
// correo enmascarado, p. ej. g***@gmail.com) y registro Report como en
// generate-pdf, solo tras un envío exitoso.
// ============================================================================
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ measurementId: string }> }
) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  // Solo ADMIN y EVALUADOR: el reporte identifica a la persona evaluada y el
  // correo sale desde la cuenta institucional del centro.
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") {
    return forbiddenResponse("El envío por correo no está disponible para su rol.");
  }
  const { measurementId } = await params;

  const built = await buildMeasurementReport(measurementId);
  if (!built) return notFoundResponse();
  const measurement = built.measurement;

  // SMTP: si falta alguna variable no hay envío (503), con mensaje claro.
  if (!isMailConfigured()) {
    return Response.json(
      { error: "El envío por correo no está configurado" },
      { status: 503 }
    );
  }

  // Medición reemplazada por una corrección: no se envía la versión vieja.
  if (measurement.superseded) {
    return Response.json(
      {
        error:
          "La medición fue reemplazada por una corrección; envíe el reporte de la versión vigente.",
      },
      { status: 409 }
    );
  }

  // Evaluación anulada: no se envía el reporte de una medición anulada.
  if (measurement.voided) {
    return Response.json(
      {
        error:
          "La evaluación está anulada; no se envían reportes de evaluaciones anuladas.",
      },
      { status: 409 }
    );
  }

  // Destinatario: SIEMPRE el correo registrado en la ficha (base de datos).
  const to = measurement.participant.email;
  if (!to) {
    return Response.json(
      {
        error: `La ficha de ${measurement.participant.fullName} no tiene correo electrónico registrado.`,
      },
      { status: 409 }
    );
  }

  // Consentimiento CORREO vigente (ficha en papel o cuenta electrónica).
  const correoConsent = await effectiveParticipantConsent(
    measurement.participant as any,
    "CORREO"
  );
  if (!correoConsent?.granted) {
    // 403 (tanda 9; antes 409): falta un consentimiento, no es un conflicto.
    return consentDeniedResponse(
      "EMAIL_CONSENT_MISSING",
      `La persona no ha autorizado el envío por correo: la ficha ${measurement.participant.internalId} ` +
        "no tiene consentimiento de correo vigente. Regístrelo en Participantes (formulario firmado) antes de enviar."
    );
  }

  try {
    const info = await sendReportEmail({
      to,
      participantName: measurement.participant.fullName,
      measuredAt: measurement.measuredAt,
      pdfBuffer: built.pdfBuffer,
      pdfFileName: built.fileName,
    });

    // Registro Report como en generate-pdf (PDF generado y entregado).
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
      "EMAIL_REPORT",
      `Reporte PDF enviado a ${maskEmail(to)} (ficha ${measurement.participantId}), mensaje ${info.messageId}`,
      measurementId
    );

    return Response.json({
      ok: true,
      // Con el transporte de pruebas (SMTP_TRANSPORT=json) se devuelve el
      // mensaje completo para que las pruebas lo verifiquen. En producción
      // no existe (isTestTransport() es false).
      ...(isTestTransport() ? { testMessage: info.jsonMessage } : {}),
    });
  } catch (e) {
    if (e instanceof MailSendTimeoutError) {
      return Response.json({ error: e.message }, { status: 504 });
    }
    // Rechazo del servidor de correo (p. ej. Gmail): mensaje claro.
    return Response.json({ error: describeMailError(e) }, { status: 502 });
  }
}
