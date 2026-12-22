"use client";

import { useState, useEffect } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
import { toast } from "sonner";
import {
  FileText,
  Download,
  Loader2,
  ExternalLink,
  FileDown,
  ChevronLeft,
  ChevronRight,
  TriangleAlert,
  Search,
  X,
  Ban,
  Undo2,
} from "lucide-react";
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
  // Anulación (tanda 7): solo llegan con «Mostrar anuladas» del ADMIN.
  voided?: boolean;
  voidReason?: string | null;
  voidedAt?: string | null;
  voidedBy?: { name: string } | null;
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

  return <ReportesInner isAdmin={role === "ADMIN"} />;
}

function ReportesInner({ isAdmin }: { isAdmin: boolean }) {
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  // Paginación: la API ya no corta en 200; Anterior/Siguiente + total.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // Buscador y filtros (tanda 7): la búsqueda y la paginación se resuelven
  // en el servidor (GET /api/measurements). El texto se debounce-a 400 ms.
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [from, setFrom] = useState(""); // AAAA-MM-DD
  const [to, setTo] = useState(""); // AAAA-MM-DD
  const [showVoided, setShowVoided] = useState(false); // filtro del ADMIN
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);
  // Al cambiar cualquier filtro se vuelve a la primera página.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, from, to, showVoided]);

  const { data, isLoading, refetch } = useQuery<MeasurementsPage>({
    queryKey: [
      "measurements-recent",
      page,
      pageSize,
      debouncedSearch,
      from,
      to,
      isAdmin && showVoided,
    ],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      // «Mostrar anuladas»: exclusivo del ADMIN; el EVALUADOR nunca la envía.
      if (isAdmin && showVoided) params.set("includeVoided", "true");
      const r = await fetch(`/api/measurements?${params.toString()}`);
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
  const shownFrom = total === 0 ? 0 : (curPage - 1) * curSize + 1;
  const shownTo = Math.min(curPage * curSize, total);
  // ¿Hay algún filtro activo? (para el texto de la lista vacía)
  const filterActive = !!debouncedSearch || !!from || !!to || showVoided;

  // Anulación (tanda 7): solo ADMIN, con motivo obligatorio y confirmación.
  const [voiding, setVoiding] = useState<Measurement | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [unvoiding, setUnvoiding] = useState<Measurement | null>(null);
  const [voidBusy, setVoidBusy] = useState(false);
  async function confirmVoid() {
    if (!voiding || voidBusy) return;
    setVoidBusy(true);
    try {
      const r = await fetch(`/api/measurements/${voiding.id}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: voidReason }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo anular la evaluación.");
      toast.success("Evaluación anulada");
      setVoiding(null);
      setVoidReason("");
      refetch();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setVoidBusy(false);
    }
  }
  async function confirmUnvoid() {
    if (!unvoiding || voidBusy) return;
    setVoidBusy(true);
    try {
      const r = await fetch(`/api/measurements/${unvoiding.id}/unvoid`, {
        method: "POST",
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo revertir la anulación.");
      toast.success("Anulación revertida");
      setUnvoiding(null);
      refetch();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setVoidBusy(false);
    }
  }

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
          y pie de página con nota no diagnóstica. Busque por nombre, código o correo y filtre por fecha.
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
                {shownFrom}–{shownTo} de {total} · página {curPage} de {totalPages}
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
          {/* Barra de búsqueda y filtros (tanda 7): texto, rango de fechas y
              (solo ADMIN) «Mostrar anuladas». Todo se resuelve en el
              servidor junto con la paginación. */}
          <div className="flex flex-wrap items-end gap-2 pt-2">
            <div className="space-y-1">
              <Label htmlFor="reportes-search" className="text-xs text-muted-foreground">
                Buscar
              </Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  id="reportes-search"
                  className="pl-8 w-60"
                  placeholder="Buscar por nombre, código o correo"
                  aria-label="Buscar evaluaciones por nombre, código o correo"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setDebouncedSearch(search.trim());
                  }}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="reportes-from" className="text-xs text-muted-foreground">
                Desde
              </Label>
              <Input
                id="reportes-from"
                type="date"
                className="w-40"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="reportes-to" className="text-xs text-muted-foreground">
                Hasta
              </Label>
              <Input
                id="reportes-to"
                type="date"
                className="w-40"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearch("");
                setDebouncedSearch("");
                setFrom("");
                setTo("");
                setShowVoided(false);
              }}
              disabled={!search && !debouncedSearch && !from && !to && !showVoided}
            >
              <X className="w-4 h-4 mr-1" /> Limpiar
            </Button>
            {/* Filtro exclusivo del ADMIN: las evaluaciones anuladas no se
                listan para nadie más (tanda 7). */}
            {isAdmin && (
              <div className="flex items-center gap-2 pb-1">
                <Checkbox
                  id="reportes-show-voided"
                  checked={showVoided}
                  onCheckedChange={(v) => setShowVoided(!!v)}
                />
                <Label
                  htmlFor="reportes-show-voided"
                  className="text-sm font-normal cursor-pointer"
                >
                  Mostrar anuladas
                </Label>
              </div>
            )}
            <span className="pb-1.5 text-xs text-muted-foreground">
              La búsqueda y la paginación se hacen en el servidor
            </span>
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
                    <TableRow key={m.id} className={m.voided ? "opacity-60" : undefined}>
                      <TableCell className="font-medium">
                        <span className="inline-flex items-center gap-1.5">
                          {m.participant.fullName}
                          {m.voided && (
                            <Badge variant="destructive" className="text-[10px]">Anulada</Badge>
                          )}
                        </span>
                        <div className="text-[11px] text-muted-foreground">{m.participant.internalId}</div>
                        {gaps && (
                          <div className="mt-1 flex items-start gap-1 text-[11px] leading-snug text-amber-600 dark:text-amber-400">
                            <TriangleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                            <span>{gaps}</span>
                          </div>
                        )}
                        {m.voided && (
                          <div className="mt-1 text-[11px] leading-snug text-destructive">
                            Anulada{m.voidReason ? ` — ${m.voidReason}` : ""}
                            {m.voidedBy?.name ? ` · por ${m.voidedBy.name}` : ""}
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
                              CORREO + SMTP). Modo "tooltip": sin texto bajo el
                              botón, para no desalinear ni cortar la fila
                              (tanda 7). */}
                          <SendEmailButton
                            measurementId={m.id}
                            participantName={m.participant.fullName}
                            participantEmail={m.participant.email ?? null}
                            correoConsented={
                              m.participant.consentState?.correo?.granted ?? false
                            }
                            explain="tooltip"
                            withAtajo={false}
                            voided={m.voided}
                          />
                          {/* Anulación (solo ADMIN): marcar con motivo o
                              revertir; el servidor deja todo en AuditLog. */}
                          {isAdmin && !m.voided && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive"
                              title="Anular evaluación"
                              aria-label="Anular evaluación"
                              disabled={voidBusy}
                              onClick={() => {
                                setVoiding(m);
                                setVoidReason("");
                              }}
                            >
                              <Ban className="w-4 h-4" />
                            </Button>
                          )}
                          {isAdmin && m.voided && (
                            <Button
                              variant="ghost"
                              size="sm"
                              title="Revertir anulación"
                              aria-label="Revertir anulación"
                              disabled={voidBusy}
                              onClick={() => setUnvoiding(m)}
                            >
                              <Undo2 className="w-4 h-4" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={7} className="text-muted-foreground text-sm">
                      {filterActive
                        ? "Sin evaluaciones que coincidan con la búsqueda."
                        : "Sin evaluaciones registradas. Cree una nueva evaluación primero."}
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
            <Download className="w-4 h-4 text-primary" /> Plantilla de importación
          </CardTitle>
          <CardDescription>
            Descargue la plantilla (Excel o CSV) para importar evaluaciones anteriores. El archivo
            se sube en la sección Importar históricos.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <a href="/plantilla-importacion-cedersa.xlsx" download className="mr-2">
            <Button variant="outline">
              <Download className="w-4 h-4 mr-2" /> Descargar plantilla Excel
            </Button>
          </a>
          <a href="/inbody-template.csv" download>
            <Button variant="outline">
              <Download className="w-4 h-4 mr-2" /> Descargar plantilla CSV
              <ExternalLink className="w-3 h-3 ml-2 opacity-50" />
            </Button>
          </a>
        </CardContent>
      </Card>

      {/* Confirmación de anulación (tanda 7, solo ADMIN): la evaluación NO
          se borra, se marca con motivo y desaparece de los listados. */}
      <AlertDialog
        open={!!voiding}
        onOpenChange={(o) => {
          if (!o && !voidBusy) {
            setVoiding(null);
            setVoidReason("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Anular esta evaluación?</AlertDialogTitle>
            <AlertDialogDescription>
              {voiding && (
                <>
                  Evaluación de <strong>{voiding.participant.fullName}</strong> (
                  {voiding.participant.internalId}) del{" "}
                  <strong>{fmtDate(voiding.measuredAt)}</strong>. No se borra:
                  desaparece de Reportes (salvo este filtro), dashboard,
                  evolución, exportación de investigación y envío por correo, y
                  solo un administrador puede revertir la anulación.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="void-reason">Motivo de la anulación *</Label>
            <Textarea
              id="void-reason"
              rows={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="p. ej. medición registrada dos veces por error"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={voidBusy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={voidBusy || voidReason.trim().length < 5}
              onClick={(e) => {
                e.preventDefault();
                confirmVoid();
              }}
            >
              Anular evaluación
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmación de reversión de anulación (solo ADMIN). */}
      <AlertDialog
        open={!!unvoiding}
        onOpenChange={(o) => {
          if (!o && !voidBusy) setUnvoiding(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Revertir la anulación?</AlertDialogTitle>
            <AlertDialogDescription>
              {unvoiding && (
                <>
                  La evaluación de <strong>{unvoiding.participant.fullName}</strong> (
                  {unvoiding.participant.internalId}) del{" "}
                  <strong>{fmtDate(unvoiding.measuredAt)}</strong> volverá a
                  aparecer en Reportes, dashboard, evolución, investigación y
                  envío por correo. El cambio queda en la bitácora.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={voidBusy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={voidBusy}
              onClick={(e) => {
                e.preventDefault();
                confirmUnvoid();
              }}
            >
              Revertir anulación
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
