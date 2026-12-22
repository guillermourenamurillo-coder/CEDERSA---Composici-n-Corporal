// Envío del reporte PDF por correo (cuenta del centro) — nodemailer.
// ============================================================================
// Variables de entorno (ver .env.example, sin valores):
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM
// Ejemplo (Gmail con contraseña de aplicación): HOST=smtp.gmail.com, PORT=465,
// MAIL_FROM="CEDERSA <cuenta@gmail.com>".
//
// Nunca hay valores por defecto ni secretos en el código: si falta alguna de
// las cinco variables, isMailConfigured() es false y la ruta responde 503.
//
// SMTP_TRANSPORT=json SOLO para pruebas automatizadas (NODE_ENV=production lo
// ignora): usa el transporte jsonTransport de nodemailer, que no abre la red
// y devuelve el mensaje completo como JSON para verificarlo. No se documenta
// como variable de producción.
// ============================================================================
import nodemailer, { type SentMessageInfo, type Transporter } from "nodemailer";
import { appDateParts } from "@/lib/age";

// Tiempo máximo del envío completo (conexión + diálogo + datos): la ruta debe
// responder en menos de ~20 s.
const SEND_TIMEOUT_MS = 20000;
// Plazos de la conexión SMTP (ms): falla rápido en vez de colgar la función.
const CONNECTION_TIMEOUT_MS = 10000;
const GREETING_TIMEOUT_MS = 10000;
const SOCKET_TIMEOUT_MS = 15000;

const MESES_ES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

// ¿Están las cinco variables SMTP? (MAIL_FROM incluida: sin remitente no hay
// correo). No se valida su contenido aquí: quien falta es quien manda.
export function isMailConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST &&
      process.env.SMTP_PORT &&
      process.env.SMTP_USER &&
      process.env.SMTP_PASS &&
      process.env.MAIL_FROM
  );
}

// Transporte de pruebas (jsonTransport): solo fuera de producción y con el
// interruptor explícito. Nunca abre la red.
export function isTestTransport(): boolean {
  return (
    process.env.SMTP_TRANSPORT === "json" &&
    process.env.NODE_ENV !== "production"
  );
}

function createReportTransport(): Transporter<SentMessageInfo> {
  if (isTestTransport()) {
    return nodemailer.createTransport({
      jsonTransport: true,
    }) as unknown as Transporter<SentMessageInfo>;
  }
  const port = Number(process.env.SMTP_PORT);
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    // 465 = SMTPS implícito (Gmail); 587 y otros usan STARTTLS.
    secure: port === 465,
    auth: {
      user: process.env.SMTP_USER as string,
      pass: process.env.SMTP_PASS as string,
    },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

// Correo enmascarado para la bitácora (AuditLog): g***@gmail.com. Se conserva
// el dominio para poder distinguir cuentas, nunca el resto del local.
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at);
  const head = local.slice(0, 1);
  return `${head}***${domain}`;
}

// Fecha larga institucional para el cuerpo del correo: "20 de diciembre de 2026".
export function crLongDate(at: Date | string): string {
  const { year, month, day } = appDateParts(at);
  return `${day} de ${MESES_ES[month - 1]} de ${year}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface ReportEmailInput {
  // Destinatario: SIEMPRE el correo de la ficha leído de la base de datos
  // (nunca viene del cuerpo de la petición).
  to: string;
  participantName: string;
  measuredAt: Date;
  pdfBuffer: Buffer;
  pdfFileName: string;
}

// Resulto normalizado del envío (SMTP o transporte de pruebas).
export interface SentEmailResult {
  messageId: string;
  accepted?: string[];
  rejected?: string[];
  // Presente SOLO con el transporte de pruebas (SMTP_TRANSPORT=json):
  // el mensaje completo como JSON (encabezados, cuerpo y adjuntos) para que
  // las pruebas automatizadas lo verifiquen. En producción no existe.
  jsonMessage?: string;
}

// Asunto y cuerpo del correo del reporte. SIN ningún valor de salud en el
// cuerpo: solo el saludo, la fecha, el adjunto y las notas institucionales.
export const REPORT_EMAIL_SUBJECT =
  "Resultados de su evaluación de composición corporal – CEDERSA";

function reportEmailText(i: ReportEmailInput): string {
  const fecha = crLongDate(i.measuredAt);
  return [
    `Hola ${i.participantName}:`,
    "",
    `Le enviamos los resultados de su evaluación de composición corporal realizada el ${fecha} (hora de Costa Rica).`,
    "",
    "Adjuntamos el reporte en PDF.",
    "",
    "La bioimpedancia eléctrica es una estimación de la composición corporal y no constituye un diagnóstico médico; los resultados deben interpretarse junto con la valoración del personal del centro.",
    "",
    "Este es un correo automático enviado por CEDERSA; no es necesario responderlo.",
    "",
    "CEDERSA · Centro de Acondicionamiento Físico (CIEMHCAVI, Universidad Nacional)",
  ].join("\n");
}

function reportEmailHtml(i: ReportEmailInput): string {
  const fecha = crLongDate(i.measuredAt);
  const nombre = escapeHtml(i.participantName);
  return [
    `<!DOCTYPE html>`,
    `<html lang="es">`,
    `<body style="margin:0;padding:0;background:#f6f6f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">`,
    `  <div style="max-width:560px;margin:0 auto;padding:24px;">`,
    `    <p style="font-size:15px;line-height:1.6;">Hola <strong>${nombre}</strong>:</p>`,
    `    <p style="font-size:15px;line-height:1.6;">Le enviamos los resultados de su evaluación de composición corporal realizada el <strong>${fecha}</strong> (hora de Costa Rica).</p>`,
    `    <p style="font-size:15px;line-height:1.6;">Adjuntamos el reporte en PDF.</p>`,
    `    <p style="font-size:13px;line-height:1.6;color:#6b7280;">La bioimpedancia eléctrica es una estimación de la composición corporal y no constituye un diagnóstico médico; los resultados deben interpretarse junto con la valoración del personal del centro.</p>`,
    `    <p style="font-size:13px;line-height:1.6;color:#6b7280;">Este es un correo automático enviado por CEDERSA; no es necesario responderlo.</p>`,
    `    <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />`,
    `    <p style="font-size:12px;color:#9ca3af;">CEDERSA · Centro de Acondicionamiento Físico (CIEMHCAVI, Universidad Nacional)</p>`,
    `  </div>`,
    `</body>`,
    `</html>`,
  ].join("\n");
}

// Error propio del plazo máximo: la ruta lo distingue para responder 504.
export class MailSendTimeoutError extends Error {
  constructor() {
    super(
      "El envío por correo tardó demasiado (más de 20 s) y se canceló. Intente de nuevo."
    );
    this.name = "MailSendTimeoutError";
  }
}

// Envía el reporte y devuelve el resultado normalizado. Un solo envío por
// llamada: no hay lotes ni reintentos automáticos.
export async function sendReportEmail(
  i: ReportEmailInput
): Promise<SentEmailResult> {
  const transporter = createReportTransport();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MailSendTimeoutError()), SEND_TIMEOUT_MS);
  });
  try {
    const info: SentMessageInfo = await Promise.race([
      transporter.sendMail({
        from: process.env.MAIL_FROM,
        to: i.to,
        subject: REPORT_EMAIL_SUBJECT,
        text: reportEmailText(i),
        html: reportEmailHtml(i),
        attachments: [
          {
            filename: i.pdfFileName,
            content: i.pdfBuffer,
            contentType: "application/pdf",
          },
        ],
      }),
      timeout,
    ]);
    return {
      messageId: info.messageId,
      accepted: info.accepted,
      rejected: info.rejected,
      jsonMessage: isTestTransport() ? String(info.message ?? "") : undefined,
    };
  } finally {
    if (timer) clearTimeout(timer);
    transporter.close();
  }
}

// Mensaje de error claro cuando el servidor de correo rechaza el envío
// (p. ej. Gmail con credenciales de aplicación inválidas o destinatario
// rechazado). Se construye en la capa del correo para no filtrar detalles
// técnicos crudos al usuario final.
export function describeMailError(e: unknown): string {
  const err = e as { code?: string; message?: string; response?: string };
  const detail = [err.response, err.message].filter(Boolean).join(" · ");
  const auth =
    err.code === "EAUTH" ||
    /535|invalid login|bad credentials|contraseña/i.test(
      `${err.response ?? ""} ${err.message ?? ""}`
    );
  if (auth) {
    return (
      "El servidor de correo rechazó las credenciales. Revise SMTP_USER y " +
      `SMTP_PASS (en Gmail debe ser una contraseña de aplicación). Detalle: ${detail}`
    );
  }
  return `El servidor de correo rechazó el envío: ${detail || "sin detalle"}`;
}
