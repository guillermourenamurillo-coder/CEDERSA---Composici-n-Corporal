"use client";

import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
} from "recharts";
import { TrendingUp, FileDown, Loader2, Info, ShieldCheck, Mail } from "lucide-react";
import { toast } from "sonner";
import { fmt, fmtDate, QualityBadge } from "./_shared";
import { APP_TIME_ZONE } from "@/lib/age";
import {
  effectiveComposition,
  type CompositionSource,
} from "@/lib/composition";
import { ConsentTextDialog } from "@/components/consent-text-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

interface Measurement {
  id: string;
  measuredAt: string;
  weightKg: number | null;
  heightCm: number | null;
  inbodyFatPercent: number | null;
  inbodyFatMass: number | null;
  inbodyMuscleMass: number | null;
  inbodyTBW: number | null;
  inbodyRawJson: string | null;
  calcFFM: number | null;
  calcFM: number | null;
  calcFatPercent: number | null;
  calcFFMI: number | null;
  calcFMI: number | null;
  calcTBW: number | null;
  calcPhaseAngle: number | null;
  phaseAngleDeg: number | null;
  qualityScore: string;
  device: { manufacturer: string; model: string; biaType: string };
  equation: { name: string; authors: string; year: number } | null;
}

interface MyParticipant {
  id: string;
  internalId: string;
  fullName: string;
  sex: string;
  birthDate: string;
  heightCm: number;
  populationCategory: string | null;
  measurements: Measurement[];
}

const RANGES = [
  { id: "all", label: "Todo", days: 0 },
  { id: "1a", label: "1 año", days: 365 },
  { id: "6m", label: "6 meses", days: 180 },
  { id: "3m", label: "3 meses", days: 90 },
  { id: "30d", label: "30 días", days: 30 },
  { id: "7d", label: "7 días", days: 7 },
];

interface MyConsentState {
  textVersion: string;
  needsServiceConsent: boolean;
  service: { granted: boolean; textVersion: string; method: string; createdAt: string } | null;
  // Estado EFECTIVO de investigación: cuenta + ficha vinculada.
  research:
    | {
        granted: boolean;
        textVersion: string;
        method: string;
        createdAt: string | null;
        source?: "FICHA";
        neverGranted?: boolean;
      }
    | null;
  // Estado EFECTIVO del consentimiento CORREO: cuenta + ficha vinculada.
  email:
    | {
        granted: boolean;
        textVersion: string;
        method: string;
        createdAt: string | null;
        neverGranted?: boolean;
      }
    | null;
  participantId: string | null;
}

// Tarjeta de consentimiento de la cuenta (Ley 8968): muestra el estado del
// consentimiento de investigación y permite otorgarlo o retirarlo (crea un
// ConsentRecord nuevo; nunca se borra historial). El de servicio se muestra
// solo informativo.
function MyConsentCard() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const { data, isLoading } = useQuery<MyConsentState>({
    queryKey: ["me-consent"],
    queryFn: async () => {
      const r = await fetch("/api/me/consent");
      if (!r.ok) throw new Error("Error al cargar su consentimiento");
      return r.json();
    },
  });

  async function setResearch(granted: boolean) {
    setBusy(true);
    try {
      const r = await fetch("/api/me/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ researchConsent: granted }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo actualizar el consentimiento.");
      queryClient.setQueryData(["me-consent"], d);
      toast.success(
        granted
          ? "Consentimiento de investigación otorgado"
          : "Consentimiento de investigación retirado"
      );
    } catch (e: any) {
      toast.error(e.message || "No se pudo actualizar el consentimiento.");
    } finally {
      setBusy(false);
    }
  }

  const research = data?.research ?? null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-primary" />
          Consentimiento de investigación
        </CardTitle>
        <CardDescription>
          Sus datos se exportan de forma anónima para investigación solo si lo
          autoriza aquí. Otorgarlo o retirarlo es voluntario y no afecta el
          servicio.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando...
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={research?.granted ? "default" : "secondary"}
                className="text-xs"
              >
                {research
                  ? research.granted
                    ? "Otorgado"
                    : research.neverGranted
                      ? "No otorgado"
                      : "Retirado"
                  : "Sin registro"}
              </Badge>
              {research &&
                (research.source === "FICHA" || !research.createdAt ? (
                  // Consentimiento heredado de la ficha (formulario en papel
                  // anterior al historial): otorgado, sin fecha registrada.
                  <span className="text-xs text-muted-foreground">
                    Registrado en su ficha (formulario en papel)
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    Registrado el {fmtDate(research.createdAt)} · texto v{research.textVersion}
                  </span>
                ))}
              <ConsentTextDialog kind="INVESTIGACION" />
            </div>

            {research?.granted ? (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" disabled={busy}>
                    Retirar consentimiento de investigación
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>¿Retirar el consentimiento?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Sus datos dejarán de incluirse en las exportaciones
                      anónimas para investigación. Puede volver a otorgarlo
                      cuando lo desee. El historial de cambios se conserva.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancelar</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => setResearch(false)}
                      disabled={busy}
                    >
                      Sí, retirar
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : (
              <Button onClick={() => setResearch(true)} disabled={busy}>
                Otorgar consentimiento de investigación
              </Button>
            )}

            {data?.service && (
              <p className="text-xs text-muted-foreground border-t pt-3">
                Consentimiento de uso del servicio: {" "}
                {data.service.granted ? "otorgado" : "retirado"} el{" "}
                {fmtDate(data.service.createdAt)} · texto v{data.service.textVersion}{" "}
                <ConsentTextDialog kind="SERVICIO" withIcon={false} />
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

// Tarjeta de consentimiento CORREO (envío de resultados por correo) de la
// cuenta: igual que la de investigación — otorgar o retirar crea un
// ConsentRecord nuevo (append-only). El destinatario siempre es el correo
// de la ficha vinculada.
function MyEmailConsentCard() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const { data, isLoading } = useQuery<MyConsentState>({
    queryKey: ["me-consent"],
    queryFn: async () => {
      const r = await fetch("/api/me/consent");
      if (!r.ok) throw new Error("Error al cargar su consentimiento");
      return r.json();
    },
  });

  async function setEmail(granted: boolean) {
    setBusy(true);
    try {
      const r = await fetch("/api/me/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailConsent: granted }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo actualizar el consentimiento.");
      queryClient.setQueryData(["me-consent"], d);
      toast.success(
        granted
          ? "Consentimiento de correo otorgado"
          : "Consentimiento de correo retirado"
      );
    } catch (e: any) {
      toast.error(e.message || "No se pudo actualizar el consentimiento.");
    } finally {
      setBusy(false);
    }
  }

  const email = data?.email ?? null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Mail className="w-4 h-4 text-primary" />
          Consentimiento para recibir resultados por correo
        </CardTitle>
        <CardDescription>
          Autorice aquí para que CEDERSA envíe el reporte de sus evaluaciones
          al correo registrado en su ficha. El correo electrónico no es un
          medio totalmente seguro. Otorgarlo o retirarlo es voluntario y no
          afecta el servicio.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando...
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={email?.granted ? "default" : "secondary"}
                className="text-xs"
              >
                {email
                  ? email.granted
                    ? "Otorgado"
                    : email.neverGranted
                      ? "No otorgado"
                      : "Retirado"
                  : "Sin registro"}
              </Badge>
              {email && email.createdAt && (
                <span className="text-xs text-muted-foreground">
                  Registrado el {fmtDate(email.createdAt)} · texto v{email.textVersion}
                </span>
              )}
              <ConsentTextDialog kind="CORREO" />
            </div>

            {!data?.participantId && (
              <p className="text-xs text-muted-foreground">
                Aún no hay ficha vinculada a su cuenta: el correo se enviará
                al que registre el personal en su ficha cuando la vincule.
              </p>
            )}

            {email?.granted ? (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" disabled={busy}>
                    Retirar consentimiento de correo
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>¿Retirar el consentimiento?</AlertDialogTitle>
                    <AlertDialogDescription>
                      CEDERSA dejará de enviarle sus reportes por correo.
                      Puede volver a otorgarlo cuando lo desee. El historial
                      de cambios se conserva.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancelar</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => setEmail(false)}
                      disabled={busy}
                    >
                      Sí, retirar
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : (
              <Button onClick={() => setEmail(true)} disabled={busy}>
                Otorgar consentimiento de correo
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function MiEvolucionSection() {
  const [range, setRange] = useState("all");
  const [generatingId, setGeneratingId] = useState<string | null>(null);

  const { data: participant, isLoading, error } = useQuery<MyParticipant>({
    queryKey: ["me-participant"],
    queryFn: async () => {
      const r = await fetch("/api/me/participant");
      if (r.status === 404) return null;
      if (!r.ok) {
        // 403 sin consentimiento de servicio (tanda 10): se muestra el motivo.
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || "Error al cargar sus datos");
      }
      return r.json();
    },
  });

  const measurements = useMemo(() => {
    const all = participant?.measurements || [];
    const sorted = [...all].sort(
      (a, b) => new Date(a.measuredAt).getTime() - new Date(b.measuredAt).getTime()
    );
    const cfg = RANGES.find((r) => r.id === range);
    if (!cfg || cfg.days === 0) return sorted;
    const cutoff = Date.now() - cfg.days * 24 * 60 * 60 * 1000;
    return sorted.filter((m) => new Date(m.measuredAt).getTime() >= cutoff);
  }, [participant, range]);

  // Valores efectivos por medición: si la ecuación no calculó (calc* null,
  // p. ej. InBody 230 por USB), se usa el valor del InBody y se marca la
  // fuente. Nunca se mezclan en silencio valores de ambas procedencias.
  const effList = useMemo(
    () => measurements.map((m) => effectiveComposition(m, participant?.heightCm)),
    [measurements, participant]
  );

  const mixedSources =
    effList.some((e) => e.source === "InBody") &&
    effList.some((e) => e.source === "Ecuación");

  const chartData = measurements.map((m, i) => ({
    fecha: new Date(m.measuredAt).toLocaleDateString("es-CR", {
      timeZone: APP_TIME_ZONE,
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
    }),
    "Masa libre de grasa (kg)": effList[i].ffm,
    "Masa grasa (kg)": effList[i].fm,
    "% Grasa": effList[i].fatPercent,
    "Masa muscular esquelética (kg)": effList[i].muscleMass,
    "Peso (kg)": m.weightKg ?? null,
    "Ángulo de fase (°)": m.calcPhaseAngle ?? m.phaseAngleDeg ?? null,
  }));

  const first = measurements[0] || null;
  const last = measurements[measurements.length - 1] || null;
  const effFirst = effList[0] || null;
  const effLast = measurements.length > 0 ? effList[measurements.length - 1] || null : null;

  const historyRows = useMemo(
    () => measurements.map((m, i) => ({ m, eff: effList[i] })).reverse(),
    [measurements, effList]
  );

  async function generatePdf(m: Measurement) {
    setGeneratingId(m.id);
    try {
      const r = await fetch(`/api/reports/${m.id}/generate-pdf`, { method: "POST" });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Error al generar PDF");
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("Reporte PDF generado");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setGeneratingId(null);
    }
  }

  // Estado: sin ficha vinculada
  if (!isLoading && !participant) {
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <TrendingUp className="w-6 h-6 text-primary" /> Mi evolución
          </h2>
          <p className="text-sm text-muted-foreground">
            Sus evaluaciones de composición corporal y su seguimiento longitudinal.
          </p>
        </div>
        <Card className="border-t-4 border-t-[var(--cedersa-orange)]">
          <CardContent className="py-12 flex flex-col items-center text-center gap-3">
            <div className="w-12 h-12 rounded-full bg-orange-500/10 flex items-center justify-center">
              <Info className="w-6 h-6 text-cedersa-orange" />
            </div>
            <div>
              <h3 className="text-base font-semibold">Aún no tiene evaluaciones vinculadas</h3>
              <p className="text-sm text-muted-foreground mt-1 max-w-md">
                Solicite al personal del centro que vincule su cuenta a su ficha.
                Una vez vinculado, podrá ver aquí sus evaluaciones, gráficos de
                evolución y descargar sus reportes.
              </p>
            </div>
          </CardContent>
        </Card>
        <MyConsentCard />
        <MyEmailConsentCard />
      </div>
    );
  }

  // Error
  if (error) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          Error al cargar sus datos. {String(error.message)}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <TrendingUp className="w-6 h-6 text-primary" /> Mi evolución
          </h2>
          <p className="text-sm text-muted-foreground">
            Sus evaluaciones de composición corporal y su seguimiento longitudinal.
          </p>
        </div>
        <Select value={range} onValueChange={setRange}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RANGES.map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin inline mr-2" />
            Cargando sus evaluaciones...
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Tarjetas resumen */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <SummaryCard
              label="Evaluaciones"
              value={String(measurements.length)}
            />
            <SummaryCard
              label="Peso actual"
              value={last ? fmt(last.weightKg, 1, " kg") : "—"}
            />
            <SummaryCard
              label="% Grasa actual"
              value={last && effLast ? fmt(effLast.fatPercent, 1, " %") : "—"}
            />
            <SummaryCard
              label="Última evaluación"
              value={last ? fmtDate(last.measuredAt) : "—"}
            />
          </div>

          {/* Consentimiento de investigación (Ley 8968) */}
          <MyConsentCard />

          {/* Consentimiento para recibir resultados por correo (Ley 8968) */}
          <MyEmailConsentCard />

          {/* Tabla comparativa */}
          {first && last && measurements.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Comparativa primera / actual
                </CardTitle>
                <CardDescription>
                  Diferencias entre su primera y última evaluación en el rango seleccionado.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Variable</TableHead>
                        <TableHead>Primera</TableHead>
                        <TableHead>Actual</TableHead>
                        <TableHead>Δ</TableHead>
                        <TableHead>% cambio</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <ComparisonRow
                        label="Peso (kg)"
                        first={first?.weightKg ?? null}
                        last={last?.weightKg ?? null}
                      />
                      <ComparisonRow
                        label="Masa grasa (kg)"
                        first={effFirst?.fm ?? null}
                        last={effLast?.fm ?? null}
                        firstSource={effFirst?.fmSource ?? null}
                        lastSource={effLast?.fmSource ?? null}
                      />
                      <ComparisonRow
                        label="% Grasa"
                        first={effFirst?.fatPercent ?? null}
                        last={effLast?.fatPercent ?? null}
                        firstSource={effFirst?.fatPercentSource ?? null}
                        lastSource={effLast?.fatPercentSource ?? null}
                      />
                      <ComparisonRow
                        label="Masa libre de grasa (kg)"
                        first={effFirst?.ffm ?? null}
                        last={effLast?.ffm ?? null}
                        firstSource={effFirst?.ffmSource ?? null}
                        lastSource={effLast?.ffmSource ?? null}
                      />
                      <ComparisonRow
                        label="FFMI (kg/m²)"
                        first={effFirst?.ffmi ?? null}
                        last={effLast?.ffmi ?? null}
                        firstSource={effFirst?.ffmiSource ?? null}
                        lastSource={effLast?.ffmiSource ?? null}
                      />
                      <ComparisonRow
                        label="Ángulo de fase (°)"
                        first={first?.calcPhaseAngle ?? first?.phaseAngleDeg ?? null}
                        last={last?.calcPhaseAngle ?? last?.phaseAngleDeg ?? null}
                      />
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Gráfico de evolución */}
          {measurements.length > 1 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Tendencia temporal</CardTitle>
                <CardDescription>
                  Variables de composición corporal a lo largo del tiempo.
                </CardDescription>
                <p className="text-xs text-muted-foreground">
                  Los puntos de mediciones InBody usan los valores del equipo; los demás, la ecuación seleccionada.
                </p>
                {mixedSources && (
                  <div className="text-xs text-muted-foreground bg-muted border border-border rounded-md px-3 py-2">
                    Hay mediciones de distinta fuente: compárelas con cautela.
                  </div>
                )}
              </CardHeader>
              <CardContent>
                <div className="h-80">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={chartData}
                      margin={{ top: 10, right: 20, left: 0, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="fecha" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip
                        contentStyle={{ fontSize: 12 }}
                        formatter={(v: any) =>
                          v === null ? "—" : Number(v).toFixed(1)
                        }
                      />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line
                        type="monotone"
                        dataKey="Peso (kg)"
                        stroke="#1e3a5f"
                        strokeWidth={2}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="Masa libre de grasa (kg)"
                        stroke="#c8102e"
                        strokeWidth={2}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="Masa grasa (kg)"
                        stroke="#e07b00"
                        strokeWidth={2}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="Masa muscular esquelética (kg)"
                        stroke="#0f766e"
                        strokeWidth={2}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="% Grasa"
                        stroke="#64748b"
                        strokeWidth={2}
                        connectNulls
                        strokeDasharray="4 2"
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="py-8 text-center text-sm text-muted-foreground">
                Se necesitan al menos 2 evaluaciones para mostrar la tendencia temporal.
              </CardContent>
            </Card>
          )}

          {/* Historial completo con descarga de PDF */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Historial de evaluaciones</CardTitle>
              <CardDescription>
                Descargue el reporte PDF de cualquiera de sus evaluaciones.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <Table>
                  <TableHeader className="sticky top-0 bg-card">
                    <TableRow>
                      <TableHead>Fecha</TableHead>
                      <TableHead>Dispositivo</TableHead>
                      <TableHead>Peso</TableHead>
                      <TableHead>% Grasa</TableHead>
                      <TableHead>FFMI</TableHead>
                      <TableHead>Fuente</TableHead>
                      <TableHead>Calidad</TableHead>
                      <TableHead className="text-right">Reporte</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {measurements.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={8}
                          className="text-muted-foreground text-sm"
                        >
                          Sin evaluaciones en el rango seleccionado.
                        </TableCell>
                      </TableRow>
                    ) : (
                      historyRows.map(({ m, eff }) => (
                        <TableRow key={m.id}>
                          <TableCell className="text-sm">
                            {fmtDate(m.measuredAt)}
                          </TableCell>
                          <TableCell className="text-sm">
                            {m.device.manufacturer} {m.device.model}
                          </TableCell>
                          <TableCell className="text-sm">
                            {fmt(m.weightKg, 1, " kg")}
                          </TableCell>
                          <TableCell className="text-sm">
                            {fmt(eff.fatPercent, 1, " %")}
                          </TableCell>
                          <TableCell className="text-sm">
                            {fmt(eff.ffmi, 1)}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {eff.source ?? "—"}
                          </TableCell>
                          <TableCell>
                            <QualityBadge score={m.qualityScore} />
                          </TableCell>
                          <TableCell className="text-right">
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
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function SummaryCard({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="py-4">
        <div className="text-[11px] text-muted-foreground uppercase tracking-wide">
          {label}
        </div>
        <div className="text-xl font-bold mt-1">{value}</div>
      </CardContent>
    </Card>
  );
}

function ComparisonRow({
  label,
  first,
  last,
  firstSource,
  lastSource,
}: {
  label: string;
  first: number | null;
  last: number | null;
  firstSource?: CompositionSource | null;
  lastSource?: CompositionSource | null;
}) {
  const delta =
    typeof first === "number" && typeof last === "number" ? last - first : null;
  const pct =
    delta !== null && first !== null && first !== 0 ? (delta / first) * 100 : null;
  // Origen de la primera frente a la última: se muestra solo si difiere.
  const sourceNote =
    firstSource && lastSource && firstSource !== lastSource
      ? `Primera: ${firstSource} · Actual: ${lastSource}`
      : null;
  return (
    <TableRow>
      <TableCell className="font-medium text-sm">
        {label}
        {sourceNote && (
          <div className="text-[10px] font-normal text-muted-foreground">
            {sourceNote}
          </div>
        )}
      </TableCell>
      <TableCell className="text-sm">{fmt(first, 1)}</TableCell>
      <TableCell className="text-sm">{fmt(last, 1)}</TableCell>
      <TableCell className="text-sm">
        {delta !== null ? (
          <span
            className={
              delta < 0 ? "text-cedersa-blue" : delta > 0 ? "text-cedersa-red" : ""
            }
          >
            {delta > 0 ? "+" : ""}
            {delta.toFixed(1)}
          </span>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell className="text-sm">
        {pct !== null ? (
          <span
            className={
              pct < 0 ? "text-cedersa-blue" : pct > 0 ? "text-cedersa-red" : ""
            }
          >
            {pct > 0 ? "+" : ""}
            {pct.toFixed(1)}%
          </span>
        ) : (
          "—"
        )}
      </TableCell>
    </TableRow>
  );
}
