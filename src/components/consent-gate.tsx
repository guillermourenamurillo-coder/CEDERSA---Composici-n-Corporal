"use client";

// Diálogo bloqueante de consentimiento (Ley 8968) para cuentas USUARIO ya
// existentes sin ConsentRecord de SERVICIO de la versión vigente: no pueden
// continuar sin aceptar el consentimiento de servicio. El de investigación
// es opcional y se precarga con el estado vigente de la cuenta (para no
// sobrescribir por descuido una decisión anterior).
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
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ConsentTextDialog } from "@/components/consent-text-dialog";

export interface MyConsentState {
  textVersion: string;
  needsServiceConsent: boolean;
  service: { granted: boolean; textVersion: string; method: string; createdAt: string } | null;
  research: { granted: boolean; textVersion: string; method: string; createdAt: string } | null;
  participantId: string | null;
}

export function ConsentGate() {
  const queryClient = useQueryClient();
  const [service, setService] = useState(false);
  const [research, setResearch] = useState(false);
  const [researchTouched, setResearchTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading } = useQuery<MyConsentState>({
    queryKey: ["me-consent"],
    queryFn: async () => {
      const r = await fetch("/api/me/consent");
      if (!r.ok) throw new Error("Error al cargar su estado de consentimiento");
      return r.json();
    },
    retry: 1,
  });

  // Precargar la casilla de investigación con el estado vigente de la
  // cuenta (si ya lo había otorgado, se mantiene marcada).
  useEffect(() => {
    if (data?.research?.granted && !researchTouched) setResearch(true);
  }, [data, researchTouched]);

  if (isLoading || !data || !data.needsServiceConsent) return null;

  async function handleAccept() {
    if (!service) {
      setError("Debe aceptar el consentimiento de uso del servicio para continuar.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const r = await fetch("/api/me/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serviceConsent: true, researchConsent: research }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo registrar el consentimiento.");
      queryClient.setQueryData(["me-consent"], d);
      toast.success("Consentimiento registrado");
    } catch (e: any) {
      setError(e.message || "No se pudo registrar el consentimiento.");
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

          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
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
