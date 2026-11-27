"use client";

import { useState, useMemo } from "react";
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
import { TrendingUp, FileDown, Loader2, Info } from "lucide-react";
import { toast } from "sonner";
import { fmt, fmtDate, QualityBadge } from "./_shared";

interface Measurement {
  id: string;
  measuredAt: string;
  weightKg: number | null;
  inbodyFatPercent: number | null;
  inbodyFatMass: number | null;
  inbodyMuscleMass: number | null;
  inbodyTBW: number | null;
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

export function MiEvolucionSection() {
  const [range, setRange] = useState("all");
  const [generatingId, setGeneratingId] = useState<string | null>(null);

  const { data: participant, isLoading, error } = useQuery<MyParticipant>({
    queryKey: ["me-participant"],
    queryFn: async () => {
      const r = await fetch("/api/me/participant");
      if (r.status === 404) return null;
      if (!r.ok) throw new Error("Error al cargar sus datos");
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

  const chartData = measurements.map((m) => ({
    fecha: new Date(m.measuredAt).toLocaleDateString("es-CR", {
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
    }),
    "Masa libre de grasa (kg)": m.calcFFM ?? null,
    "Masa grasa (kg)": m.calcFM ?? null,
    "% Grasa": m.calcFatPercent ?? m.inbodyFatPercent ?? null,
    "Peso (kg)": m.weightKg ?? null,
    "Ángulo de fase (°)": m.calcPhaseAngle ?? m.phaseAngleDeg ?? null,
  }));

  const first = measurements[0] || null;
  const last = measurements[measurements.length - 1] || null;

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
                Solicite al personal del centro que registre su correo electrónico
                en su ficha de participante. Una vez vinculado, podrá ver aquí sus
                evaluaciones, gráficos de evolución y descargar sus reportes.
              </p>
            </div>
          </CardContent>
        </Card>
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
              value={
                last
                  ? fmt(last.calcFatPercent ?? last.inbodyFatPercent, 1, " %")
                  : "—"
              }
            />
            <SummaryCard
              label="Última evaluación"
              value={last ? fmtDate(last.measuredAt) : "—"}
            />
          </div>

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
                        first={first.weightKg}
                        last={last.weightKg}
                      />
                      <ComparisonRow
                        label="Masa grasa (kg)"
                        first={first.calcFM}
                        last={last.calcFM}
                      />
                      <ComparisonRow
                        label="% Grasa"
                        first={first.calcFatPercent ?? first.inbodyFatPercent}
                        last={last.calcFatPercent ?? last.inbodyFatPercent}
                      />
                      <ComparisonRow
                        label="Masa libre de grasa (kg)"
                        first={first.calcFFM}
                        last={last.calcFFM}
                      />
                      <ComparisonRow
                        label="FFMI (kg/m²)"
                        first={first.calcFFMI}
                        last={last.calcFFMI}
                      />
                      <ComparisonRow
                        label="Ángulo de fase (°)"
                        first={first.calcPhaseAngle ?? first.phaseAngleDeg}
                        last={last.calcPhaseAngle ?? last.phaseAngleDeg}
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
                      <TableHead>Calidad</TableHead>
                      <TableHead className="text-right">Reporte</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {measurements.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={7}
                          className="text-muted-foreground text-sm"
                        >
                          Sin evaluaciones en el rango seleccionado.
                        </TableCell>
                      </TableRow>
                    ) : (
                      [...measurements].reverse().map((m) => (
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
                            {fmt(
                              m.calcFatPercent ?? m.inbodyFatPercent,
                              1,
                              " %"
                            )}
                          </TableCell>
                          <TableCell className="text-sm">
                            {fmt(m.calcFFMI, 1)}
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
}: {
  label: string;
  first: number | null;
  last: number | null;
}) {
  const delta =
    typeof first === "number" && typeof last === "number" ? last - first : null;
  const pct =
    delta !== null && first !== null && first !== 0 ? (delta / first) * 100 : null;
  return (
    <TableRow>
      <TableCell className="font-medium text-sm">{label}</TableCell>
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
