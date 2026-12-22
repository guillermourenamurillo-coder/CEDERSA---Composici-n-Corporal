"use client";

// Importar evaluaciones históricas desde CSV o Excel (tanda 8).
// Flujo: elegir equipo y archivo → "Revisar archivo" (vista previa, sin
// guardar nada) → tabla con cada fila en verde (se puede guardar) o en rojo
// (con el motivo) → "Guardar". El servidor vuelve a revisar el archivo al
// guardar y solo guarda las filas válidas marcadas. Procedencia:
// "Histórico CSV/Excel", con la fecha real de cada evaluación (caso A3).

import { useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { useApiQuery } from "@/hooks/use-api-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Download, FileUp, Search, Save, AlertTriangle, CheckCircle2, Info, Loader2 } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { fmt } from "./_shared";
import { APP_TIME_ZONE } from "@/lib/age";

interface Device {
  id: string;
  manufacturer: string;
  model: string;
  biaType: string;
  serialNumber?: string | null;
}

interface PreviewRow {
  index: number;
  line: number;
  code: string | null;
  participant: { id: string; internalId: string; fullName: string } | null;
  measuredAt: string | null;
  hasTime: boolean;
  values: Record<string, number | null>;
  errors: string[];
  warnings: string[];
}

interface Analysis {
  fileType: "CSV" | "XLSX";
  rows: PreviewRow[];
  recognizedHeaders: { raw: string; field: string }[];
  unrecognizedHeaders: string[];
  dateNote: string | null;
  validCount: number;
  errorCount: number;
}

function fmtDateTime(iso: string, hasTime: boolean): string {
  const d = new Date(iso);
  return d.toLocaleString("es-CR", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(hasTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  });
}

export function ImportarSection() {
  const { data: session } = useSession();
  const role = (session?.user as any)?.role as string | undefined;
  if (role !== "ADMIN" && role !== "EVALUADOR") {
    return <AccessRestricted required={["ADMIN", "EVALUADOR"]} />;
  }
  return <ImportarInner />;
}

function ImportarInner() {
  const queryClient = useQueryClient();
  const { data: devices } = useApiQuery<Device[]>("/api/devices");
  const devicesArr = Array.isArray(devices) ? devices : [];
  const [deviceId, setDeviceId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [done, setDone] = useState<{ created: number; skipped: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Con un solo equipo registrado, se preselecciona.
  const effectiveDeviceId = deviceId || (devicesArr.length === 1 ? devicesArr[0].id : "");

  const validRows = useMemo(
    () => (analysis ? analysis.rows.filter((r) => r.errors.length === 0) : []),
    [analysis]
  );
  const selectedCount = validRows.filter((r) => selected.has(r.index)).length;

  function reset() {
    setFile(null);
    setAnalysis(null);
    setSelected(new Set());
    setDone(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function send(mode: "preview" | "commit") {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("mode", mode);
    if (mode === "commit") {
      fd.append("deviceId", effectiveDeviceId);
      fd.append("rows", JSON.stringify([...selected]));
    }
    const r = await fetch("/api/measurements/import-inbody", { method: "POST", body: fd });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || "Error al procesar el archivo");
    return body;
  }

  async function preview() {
    if (!file) {
      toast.error("Elija un archivo CSV o Excel");
      return;
    }
    setBusy("preview");
    setDone(null);
    try {
      const a = (await send("preview")) as Analysis;
      setAnalysis(a);
      setSelected(new Set(a.rows.filter((r) => r.errors.length === 0).map((r) => r.index)));
    } catch (e: any) {
      setAnalysis(null);
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function commit() {
    if (!effectiveDeviceId) {
      toast.error("Elija el equipo con que se midieron las evaluaciones");
      return;
    }
    if (selectedCount === 0) {
      toast.error("No hay filas marcadas para guardar");
      return;
    }
    setBusy("commit");
    try {
      const res = await send("commit");
      setDone({ created: res.created, skipped: res.skipped });
      setAnalysis(null);
      setSelected(new Set());
      queryClient.invalidateQueries();
      toast.success(`${res.created} evaluaciones históricas guardadas`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Importar evaluaciones anteriores</h2>
        <p className="text-sm text-muted-foreground">
          Traiga evaluaciones hechas antes en un archivo CSV o Excel. Nada se guarda hasta
          revisar la vista previa.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <FileUp className="w-4 h-4 text-primary" /> Archivo y equipo
          </CardTitle>
          <CardDescription>
            La columna <strong>ID</strong> debe tener el código interno de la ficha (o la
            cédula) y la columna <strong>Fecha</strong>, el día en que se midió. Las fichas
            deben existir: la importación no crea fichas nuevas.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>¿Con qué equipo se midieron?</Label>
              <Select value={effectiveDeviceId} onValueChange={setDeviceId}>
                <SelectTrigger>
                  <SelectValue placeholder="Seleccione un dispositivo" />
                </SelectTrigger>
                <SelectContent>
                  {devicesArr.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.manufacturer} {d.model} ({d.biaType})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Si el equipo no está en la lista, regístrelo primero en Dispositivos.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="import-file">Archivo (.csv, .xlsx o .xls)</Label>
              <input
                id="import-file"
                ref={fileInput}
                type="file"
                accept=".csv,.txt,.xlsx,.xls"
                className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-muted"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setAnalysis(null);
                  setDone(null);
                }}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={preview} disabled={!file || busy !== null}>
              {busy === "preview" ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Search className="w-4 h-4 mr-2" />
              )}
              Revisar archivo
            </Button>
            {/* Plantilla Excel primero: el CSV con comas se abre en una sola
                columna en Excel en español (espera punto y coma). */}
            <a href="/plantilla-importacion-cedersa.xlsx" download>
              <Button variant="outline" type="button">
                <Download className="w-4 h-4 mr-2" /> Descargar plantilla Excel
              </Button>
            </a>
            <a href="/inbody-template.csv" download>
              <Button variant="ghost" type="button">
                Plantilla CSV
              </Button>
            </a>
          </div>
        </CardContent>
      </Card>

      {done && (
        <Alert>
          <CheckCircle2 className="h-4 w-4" />
          <AlertTitle>Importación terminada</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>
              Se guardaron {done.created} evaluaciones con procedencia «Histórico CSV/Excel».
              {done.skipped > 0 ? ` ${done.skipped} filas no se guardaron.` : ""}
            </span>
            <Button size="sm" variant="outline" onClick={reset}>
              Importar otro archivo
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {analysis && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Vista previa</CardTitle>
            <CardDescription>
              {analysis.rows.length} filas: <span className="text-emerald-700 dark:text-emerald-400 font-medium">{analysis.validCount} válidas</span>
              {analysis.errorCount > 0 && (
                <>
                  {" "}y <span className="text-destructive font-medium">{analysis.errorCount} con errores</span> (no se guardan)
                </>
              )}
              . Revise fechas y valores antes de guardar.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {analysis.dateNote && (
              <Alert>
                <Info className="h-4 w-4" />
                <AlertDescription>{analysis.dateNote}</AlertDescription>
              </Alert>
            )}
            {analysis.unrecognizedHeaders.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Columnas que no se importan: {analysis.unrecognizedHeaders.join(", ")}.
              </p>
            )}
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Fila</TableHead>
                    <TableHead>Ficha</TableHead>
                    <TableHead>Fecha</TableHead>
                    <TableHead className="min-w-[16rem]">Estado</TableHead>
                    <TableHead className="text-right">Peso</TableHead>
                    <TableHead className="text-right">Estatura</TableHead>
                    <TableHead className="text-right">% grasa</TableHead>
                    <TableHead className="text-right">Músculo</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analysis.rows.map((r) => {
                    const ok = r.errors.length === 0;
                    return (
                      <TableRow
                        key={r.index}
                        className={ok ? "bg-emerald-50/60 dark:bg-emerald-950/20" : "bg-red-50/60 dark:bg-red-950/20"}
                      >
                        <TableCell>
                          <Checkbox
                            aria-label={`Guardar fila ${r.line}`}
                            disabled={!ok}
                            checked={ok && selected.has(r.index)}
                            onCheckedChange={(v) =>
                              setSelected((cur) => {
                                const next = new Set(cur);
                                if (v) next.add(r.index);
                                else next.delete(r.index);
                                return next;
                              })
                            }
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{r.line}</TableCell>
                        <TableCell className="text-sm">
                          {r.participant ? (
                            <>
                              <span className="font-medium">{r.participant.fullName}</span>
                              <span className="block text-[11px] text-muted-foreground">{r.participant.internalId}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground">{r.code || "—"}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          {r.measuredAt ? fmtDateTime(r.measuredAt, r.hasTime) : "—"}
                        </TableCell>
                        <TableCell className="text-xs min-w-[16rem] max-w-[24rem]">
                          {ok ? (
                            <Badge variant="outline" className="border-emerald-600 text-emerald-700 dark:text-emerald-400">
                              Lista
                            </Badge>
                          ) : (
                            <ul className="text-destructive space-y-0.5">
                              {r.errors.map((e, i) => (
                                <li key={i} className="flex gap-1">
                                  <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" /> {e}
                                </li>
                              ))}
                            </ul>
                          )}
                          {r.warnings.length > 0 && (
                            <ul className="text-muted-foreground mt-1 space-y-0.5">
                              {r.warnings.map((w, i) => (
                                <li key={i}>{w}</li>
                              ))}
                            </ul>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-sm">{fmt(r.values.weightKg, 1, " kg")}</TableCell>
                        <TableCell className="text-right text-sm">{fmt(r.values.heightCm, 1, " cm")}</TableCell>
                        <TableCell className="text-right text-sm">{fmt(r.values.inbodyFatPercent, 1, " %")}</TableCell>
                        <TableCell className="text-right text-sm">{fmt(r.values.inbodyMuscleMass, 1, " kg")}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={commit} disabled={busy !== null || selectedCount === 0 || !effectiveDeviceId}>
                {busy === "commit" ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Save className="w-4 h-4 mr-2" />
                )}
                Guardar {selectedCount} {selectedCount === 1 ? "evaluación" : "evaluaciones"}
              </Button>
              <Button variant="ghost" onClick={reset} disabled={busy !== null}>
                Cancelar
              </Button>
              {!effectiveDeviceId && (
                <span className="text-xs text-destructive">Elija el equipo antes de guardar.</span>
              )}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
