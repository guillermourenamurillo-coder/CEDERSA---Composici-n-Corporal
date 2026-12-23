"use client";

// Diálogo bloqueante de consentimiento (Ley 8968) para cuentas USUARIO ya
// existentes sin ConsentRecord de SERVICIO de la versión vigente: no pueden
// continuar sin aceptar el consentimiento de servicio. El de investigación
// es opcional y se precarga con el estado EFECTIVO (cuenta o ficha
// vinculada): un consentimiento ya firmado no puede perderse por una
// casilla que arranca vacía.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ConsentTextDialog } from "@/components/consent-text-dialog";

export interface MyConsentState {
  textVersion: string;
  needsServiceConsent: boolean;
  service: { granted: boolean; textVersion: string; method: string; createdAt: string } | null;
  research:
    | {
        granted: boolean;
        textVersion: string;
        method: string;
        createdAt: string | null;
        source?: "FICHA";
      }
    | null;
  participantId: string | null;
}

export function ConsentGate() {
  const queryClient = useQueryClient();
  const [service, setService] = useState(false);
  const [research, setResearch] = useState(false);
  const [researchTouched, setResearchTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery<MyConsentState>({
    queryKey: ["me-consent"],
    queryFn: async () => {
      const r = await fetch("/api/me/consent");
      if (!r.ok) throw new Error("Error al cargar su estado de consentimiento");
      return r.json();
    },
    retry: 1,
  });

  // Precargar la casilla de investigación con el estado EFECTIVO (cuenta o
  // ficha vinculada): si ya hay un consentimiento vigente —incluido uno de
  // papel registrado en la ficha— la casilla arranca marcada.
  useEffect(() => {
    if (!researchTouched && data) setResearch(!!data.research?.granted);
  }, [data, researchTouched]);

  if (isLoading) return null;

  // Si GET falla no se puede verificar el consentimiento vigente: mostrar
  // el diálogo con el error y un botón Reintentar (nunca desaparecer en
  // silencio y dejar pasar a una cuenta sin verificar).
  if (error) {
    return (
      <Dialog open>
        <DialogContent
          className="sm:max-w-md"
          showCloseButton={false}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-destructive" />
              No se pudo verificar su consentimiento
            </DialogTitle>
            <DialogDescription>
              Ocurrió un error al cargar su estado de consentimiento. Para
              continuar debemos verificarlo primero.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-destructive" role="alert">
            Error al cargar su estado de consentimiento. Compruebe su conexión
            y vuelva a intentarlo.
          </p>
          <DialogFooter>
            <Button onClick={() => refetch()} className="w-full sm:w-auto">
              Reintentar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (!data || !data.needsServiceConsent) return null;

  async function handleAccept() {
    if (!service) {
      setSubmitError("Debe aceptar el consentimiento de uso del servicio para continuar.");
      return;
    }
    setSubmitError(null);
    setSaving(true);
    try {
      // Enviar la decisión de investigación SOLO si la persona tocó la
      // casilla y el valor difiere del estado efectivo precargado. Si no la
      // tocó, no se envía y no se crea ningún registro: un consentimiento
      // vigente (p. ej. un formulario en papel registrado en la ficha) no
      // puede perderse por pulsar Continuar sin mirar la casilla.
      const effective = data?.research ?? null;
      const sendResearch =
        researchTouched && (!effective || effective.granted !== research);
      const r = await fetch("/api/me/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          sendResearch
            ? { serviceConsent: true, researchConsent: research }
            : { serviceConsent: true }
        ),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo registrar el consentimiento.");
      queryClient.setQueryData(["me-consent"], d);
      // Desde la tanda 10 el servidor no entrega los datos de la cuenta sin
      // este consentimiento: lo que se pidió mientras el aviso estaba abierto
      // respondió 403 y se vuelve a pedir ahora.
      queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] !== "me-consent",
      });
      toast.success("Consentimiento registrado");
    } catch (e: any) {
      setSubmitError(e.message || "No se pudo registrar el consentimiento.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open>
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-primary" />
            Consentimiento informado
          </DialogTitle>
          <DialogDescription>
            Para continuar usando CEDERSA debe aceptar el consentimiento de uso
            del servicio (Ley 8968). El consentimiento de investigación es
            opcional.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-start gap-2">
              <Checkbox
                id="gate-service"
                checked={service}
                onCheckedChange={(v) => setService(v === true)}
                aria-required
              />
              <Label htmlFor="gate-service" className="text-sm font-normal cursor-pointer leading-snug">
                Acepto el consentimiento de uso del servicio (obligatorio)
              </Label>
            </div>
            <div className="pl-6">
              <ConsentTextDialog kind="SERVICIO" />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-start gap-2">
              <Checkbox
                id="gate-research"
                checked={research}
                onCheckedChange={(v) => {
                  setResearch(v === true);
                  setResearchTouched(true);
                }}
              />
              <Label htmlFor="gate-research" className="text-sm font-normal cursor-pointer leading-snug">
                Acepto que mis datos se usen de forma anónima en investigación (opcional)
              </Label>
            </div>
            <div className="pl-6">
              <ConsentTextDialog kind="INVESTIGACION" />
            </div>
          </div>

          {submitError && (
            <p className="text-sm text-destructive" role="alert">
              {submitError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button onClick={handleAccept} disabled={saving} className="w-full sm:w-auto">
            {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Continuar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
