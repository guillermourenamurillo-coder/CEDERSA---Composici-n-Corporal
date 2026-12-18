"use client";

// "Ver consentimiento": muestra el texto vigente (src/lib/consent.ts) en un
// diálogo. Reutilizable en el registro, el diálogo de re-consentimiento y
// la ficha/perfil.
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { CONSENT_VERSION, consentTextFor, type ConsentKind } from "@/lib/consent";
import { FileText } from "lucide-react";

export function ConsentTextDialog({
  kind,
  label = "Ver consentimiento",
  withIcon = true,
}: {
  kind: ConsentKind;
  label?: string;
  withIcon?: boolean;
}) {
  const t = consentTextFor(kind);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-cedersa-blue hover:underline"
        >
          {withIcon && <FileText className="w-3 h-3" />}
          {label}
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>Versión del texto: {CONSENT_VERSION}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm text-foreground/90 leading-relaxed">
          {t.body.split("\n\n").map((p, i) => (
            <p key={i} className={i === 0 ? "font-medium text-amber-600 dark:text-amber-400" : ""}>
              {p}
            </p>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
