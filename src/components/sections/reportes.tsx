"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { FileText, Download, Loader2, ExternalLink, FileDown, ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { fmt, fmtDate, QualityBadge } from "./_shared";
import { SendEmailButton } from "@/components/send-email-button";
import {
  missingReportFields,
  reportGapsWarning,
} from "@/lib/report/device-profiles";

interface Measurement {
  id: string;
  measuredAt: string;
  weightKg: number | null;
  inbodyFatPercent: number | null;
  calcFatPercent: number | null;
  qualityScore: string;
  // Campos para el aviso de faltantes del reporte (perfil del equipo):
  // el listado ya trae todos los campos de la medición.
  dataOrigin?: string;
  resistanceR?: number | null;
  reactanceXc?: number | null;
  phaseAngleDeg?: number | null;
  calcPhaseAngle?: number | null;
  inbodyMuscleMass?: number | null;
  inbodyFatMass?: number | null;
  inbodyTBW?: number | null;
  inbodyVisceralFat?: number | null;
  inbodyRawJson?: string | null;
  equationId?: string | null;
  participant: {
    internalId: string;
    fullName: string;
    // Correo y estado de consentimiento CORREO de la ficha (para el botón
    // de envío por correo; el destinatario real lo resuelve el servidor
    // desde la base de datos).
    email?: string | null;
    consentState?: {
      correo: { granted: boolean } | null;
    } | null;
  };
  device: { manufacturer: string; model: string };
}

interface MeasurementsPage {
  measurements: Measurement[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function ReportesSection() {
  const { data: session } = useSession();
  const role = (session?.user as any)?.role as string | undefined;

  // Reportes solo para ADMIN y EVALUADOR (los reportes identifican a la
  // persona evaluada; INVESTIGADOR es un rol de datos anónimos).
  if (role && !["ADMIN", "EVALUADOR"].includes(role)) {
    return <AccessRestricted required={["ADMIN", "EVALUADOR"]} />;
  }

  return <ReportesInner />;
}

function ReportesInner() {
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  // Paginación: la API ya no corta en 200; Anterior/Siguiente + total.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const { data, isLoading, refetch } = useQuery<MeasurementsPage>({
    queryKey: ["measurements-recent", page, pageSize],
    queryFn: async () => {
      const r = await fetch(`/api/measurements?page=${page}&pageSize=${pageSize}`);
      if (!r.ok) throw new Error("Error al cargar mediciones");
      return r.json();
    },
    placeholderData: (prev) => prev, // no parpadea al cambiar de página
  });
  const dataArr = data?.measurements ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const curPage = data?.page ?? page;
  const curSize = data?.pageSize ?? pageSize;
  const from = total === 0 ? 0 : (curPage - 1) * curSize + 1;
  const to = Math.min(curPage * curSize, total);

  async function generatePdf(m: Measurement) {
    setGeneratingId(m.id);
    try {
      const r = await fetch(`/api/reports/${m.id}/generate-pdf`, { method: "POST" });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Error al generar PDF");
      }
      // El endpoint devuelve el PDF directamente como binario.
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      // Limpiar la URL del objeto después de 60s (tiempo suficiente para que abra).
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("Reporte PDF generado");
      refetch();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setGeneratingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <FileText className="w-6 h-6 text-primary" /> Reportes
        </h2>
        <p className="text-sm text-muted-foreground">
          Generación de reportes PDF por evaluación. Cada reporte incluye encabezado institucional,
          datos generales, condiciones de medición, resultados (InBody y científicos), interpretación
          y pie de página con nota no diagnóstica.
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Evaluaciones ({total})</CardTitle>
              <CardDescription>
                Haga clic en "Generar PDF" para producir el reporte. Las
                evaluaciones se recorren por páginas para no perder las antiguas.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={curPage <= 1 || isLoading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-4 h-4" /> Anterior
              </Button>
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                {from}–{to} de {total} · página {curPage} de {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={curPage >= totalPages || isLoading}
                onClick={() => setPage((p) => p + 1)}
              >
                Siguiente <ChevronRight className="w-4 h-4" />
              </Button>
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Evaluaciones por página"
              >
                {[10, 20, 50, 100].map((n) => (
                  <option key={n} value={n}>{n} por página</option>
                ))}
              </select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
            <Table>
              <TableHeader className="sticky top-0 bg-card">
                <TableRow>
                  <TableHead>Participante</TableHead>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Dispositivo</TableHead>
                  <TableHead>Peso</TableHead>
                  <TableHead>% Grasa</TableHead>
                  <TableHead>Calidad</TableHead>
                  <TableHead className="text-right">Acción</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-muted-foreground text-sm">Cargando...</TableCell>
                  </TableRow>
                ) : dataArr.length > 0 ? (
                  dataArr.map((m) => {
                    // Aviso para el personal: campos del perfil del equipo que
                    // esta medición no trae; el PDF saldrá sin ellos.
                    const gaps = reportGapsWarning(
                      missingReportFields(m, m.device)
                    );
                    return (
                    <TableRow key={m.id}>
                      <TableCell className="font-medium">
                        {m.participant.fullName}
                        <div className="text-[11px] text-muted-foreground">{m.participant.internalId}</div>
                        {gaps && (
                          <div className="mt-1 flex items-start gap-1 text-[11px] leading-snug text-amber-600 dark:text-amber-400">
                            <TriangleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                            <span>{gaps}</span>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">{fmtDate(m.measuredAt)}</TableCell>
                      <TableCell className="text-sm">{m.device.manufacturer} {m.device.model}</TableCell>
                      <TableCell className="text-sm">{fmt(m.weightKg, 1, " kg")}</TableCell>
                      <TableCell className="text-sm">
                        {fmt(m.calcFatPercent ?? m.inbodyFatPercent, 1, " %")}
                      </TableCell>
                      <TableCell><QualityBadge score={m.qualityScore} /></TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-start justify-end gap-3">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => generatePdf(m)}
                            disabled={generatingId === m.id}
                          >
                            {generatingId === m.id ? (
                              <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                            ) : (
                              <FileDown className="w-4 h-4 mr-1" />
                            )}
                            PDF
                          </Button>
                          {/* Envío del reporte al correo de la ficha (misma
                              validación del servidor: correo + consentimiento
                              CORREO + SMTP). */}
                          <SendEmailButton
                            measurementId={m.id}
                            participantName={m.participant.fullName}
                            participantEmail={m.participant.email ?? null}
                            correoConsented={
                              m.participant.consentState?.correo?.granted ?? false
                            }
                            withAtajo={false}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={7} className="text-muted-foreground text-sm">
                      Sin evaluaciones registradas. Cree una nueva evaluación primero.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Download className="w-4 h-4 text-primary" /> Plantilla InBody
          </CardTitle>
          <CardDescription>
            Descargue la plantilla CSV para importar exportaciones de InBody con el formato esperado.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <a href="/inbody-template.csv" download>
            <Button variant="outline">
              <Download className="w-4 h-4 mr-2" /> Descargar plantilla CSV
              <ExternalLink className="w-3 h-3 ml-2 opacity-50" />
            </Button>
          </a>
        </CardContent>
      </Card>
    </div>
  );
}
