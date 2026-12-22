"use client";

// Botón "Enviar por correo" del reporte PDF, con diálogo de confirmación.
// ============================================================================
// Lo usan la pantalla final de Nueva evaluación y cada fila de Reportes.
// Reglas:
// - Dos modos de explicación (tanda 7): "inline" (por defecto) muestra la
//   causa bajo el botón con el atajo "Ir a la ficha" (pantalla final de
//   Nueva evaluación); "tooltip" la deja solo como título del botón, para
//   filas de tablas, donde el texto desalineaba y se cortaba a la derecha.
// - Deshabilitado con explicación si la evaluación está anulada, si la ficha
//   no tiene correo, si falta el consentimiento CORREO o si el SMTP no está
//   configurado (GET /api/reports/email-status).
// - Clic → diálogo "¿Enviar el reporte de <nombre> a <correo completo>?"
//   con Cancelar / Enviar; spinner mientras envía; toast de éxito o error.
// - Un envío por clic: el botón y el diálogo quedan deshabilitados mientras
//   corre la petición (POST /api/reports/<id>/send-email).
// ============================================================================
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Mail, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useAppStore } from "@/stores/app-store";

interface EmailStatus {
  configured: boolean;
}

export function SendEmailButton({
  measurementId,
  participantName,
  participantEmail,
  correoConsented,
  // true = ya tiene correo Y consentimiento (se verifica igual al enviar).
  size = "sm",
  withAtajo = true,
  // "inline" (por defecto): la explicación va en su propia línea bajo el
  // botón (pantalla final de Nueva evaluación). "tooltip": solo como
  // título del botón — para filas de tablas, donde el texto desalineaba
  // y se cortaba a la derecha (tanda 7).
  explain = "inline",
  // Evaluación anulada: el botón se deshabilita con la causa (el servidor
  // además responde 409).
  voided = false,
}: {
  measurementId: string;
  participantName: string;
  participantEmail: string | null | undefined;
  // Estado efectivo CORREO de la ficha (ficha + cuenta vinculada).
  correoConsented: boolean | null | undefined;
  size?: "sm" | "default";
  // Mostrar el atajo "Ir a la ficha" en las explicaciones (pantalla final).
  withAtajo?: boolean;
  explain?: "inline" | "tooltip";
  voided?: boolean;
}) {
  const setSection = useAppStore((s) => s.setSection);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);

  // ¿El SMTP está configurado? Consulta liviana (solo ADMIN/EVALUADOR la
  // usan; esta sección no existe para otros roles).
  const { data: emailStatus } = useQuery<EmailStatus>({
    queryKey: ["email-status"],
    queryFn: async () => {
      const r = await fetch("/api/reports/email-status");
      if (!r.ok) throw new Error("Error al consultar el estado del correo");
      return r.json();
    },
    retry: 1,
    staleTime: 60_000,
  });

  const email = participantEmail?.trim() || null;
  const consent = correoConsented === true;

  // Explicación del bloqueo, en orden de prioridad: primero la anulación
  // (tanda 7), luego correo, consentimiento y configuración SMTP.
  let disabledReason: string | null = null;
  if (voided) {
    disabledReason =
      "La evaluación está anulada; no se envían reportes de evaluaciones anuladas.";
  } else if (!email) {
    disabledReason =
      "La ficha no tiene correo electrónico registrado. Agréguelo en Participantes para poder enviar el reporte.";
  } else if (!consent) {
    disabledReason =
      "La persona no ha autorizado el envío por correo. Registre el consentimiento en la ficha (o la persona puede otorgarlo en su cuenta, Mi evolución).";
  } else if (emailStatus && !emailStatus.configured) {
    disabledReason =
      "El envío por correo no está configurado (falta SMTP en el servidor).";
  }
  const disabled = sending || disabledReason !== null;

  async function send() {
    if (sending) return;
    setSending(true);
    try {
      const r = await fetch(`/api/reports/${measurementId}/send-email`, {
        method: "POST",
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo enviar el correo.");
      toast.success(`Reporte enviado a ${email}`);
      setConfirmOpen(false);
    } catch (e: any) {
      toast.error(e.message || "No se pudo enviar el correo.");
    } finally {
      setSending(false);
    }
  }

  const button = (
    <Button
      size={size}
      variant="outline"
      disabled={disabled}
      onClick={() => setConfirmOpen(true)}
      title={disabledReason ?? undefined}
    >
      {sending ? (
        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
      ) : (
        <Mail className="w-4 h-4 mr-2" />
      )}
      Enviar por correo
    </Button>
  );

  const dialog = (
    <AlertDialog open={confirmOpen} onOpenChange={(o) => !sending && setConfirmOpen(o)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Enviar el reporte por correo?</AlertDialogTitle>
          <AlertDialogDescription>
            ¿Enviar el reporte de <strong>{participantName}</strong> a{" "}
            <strong>{email}</strong>? Se adjunta el mismo PDF de la
            descarga, desde la cuenta del centro.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={sending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={(e) => { e.preventDefault(); send(); }} disabled={sending}>
            {sending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Enviar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // Modo "tooltip" (filas de tablas): sin la línea de explicación ni atajo;
  // la causa queda como título del botón y no desalinea la fila (tanda 7).
  if (explain === "tooltip") {
    return (
      <>
        {button}
        {dialog}
      </>
    );
  }

  return (
    <div className="space-y-1.5">
      {button}

      {disabledReason && (
        <div className="text-[11px] leading-snug text-muted-foreground max-w-[260px]">
          {disabledReason}
          {withAtajo && email !== null && !consent && (
            <>
              {" "}
              <button
                type="button"
                className="text-cedersa-blue hover:underline"
                onClick={() => setSection("participantes")}
              >
                Ir a la ficha
              </button>
            </>
          )}
          {withAtajo && !email && (
            <>
              {" "}
              <button
                type="button"
                className="text-cedersa-blue hover:underline"
                onClick={() => setSection("participantes")}
              >
                Ir a la ficha
              </button>
            </>
          )}
        </div>
      )}

      {dialog}
    </div>
  );
}
