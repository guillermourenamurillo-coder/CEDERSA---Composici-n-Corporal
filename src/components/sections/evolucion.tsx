"use client";

import { useState, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useQuery } from "@tanstack/react-query";
import { useApiQuery } from "@/hooks/use-api-query";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { TrendingUp, ArrowDown, ArrowUp, Minus } from "lucide-react";
import { useAppStore } from "@/stores/app-store";
import { AccessRestricted } from "@/components/access-restricted";
import { fmt, fmtDate, QualityBadge } from "./_shared";
import { ageAt, APP_TIME_ZONE } from "@/lib/age";
import {
  effectiveComposition,
  type CompositionSource,
  type EffectiveComposition,
} from "@/lib/composition";

interface Participant {
  id: string;
  internalId: string;
  fullName: string;
  sex: string;
  birthDate: string;
  heightCm: number;
}

interface Measurement {
  id: string;
  measuredAt: string;
  weightKg: number | null;
  heightCm: number | null;
  resistanceR: number | null;
  reactanceXc: number | null;
  phaseAngleDeg: number | null;
  inbodyFatMass: number | null;
  inbodyFatPercent: number | null;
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
  calcResistanceIndex: number | null;
  qualityScore: string;
  equation?: { name: string; authors: string; year: number } | null;
  device?: { manufacturer: string; model: string };
}

const RANGES = [
  { id: "7d", label: "7 días", days: 7 },
  { id: "30d", label: "30 días", days: 30 },
  { id: "3m", label: "3 meses", days: 90 },
  { id: "6m", label: "6 meses", days: 180 },
  { id: "1a", label: "1 año", days: 365 },
  { id: "all", label: "Todo", days: 0 },
];

export function EvolucionSection() {
  const { data: session } = useSession();
  const role = (session?.user as any)?.role as string | undefined;

  // Evolución solo para ADMIN y EVALUADOR: muestra fichas y nombres de las
  // personas evaluadas. INVESTIGADOR es un rol de datos anónimos (y sus
  // endpoints responden 403); USUARIO solo puede ver sus propios resultados
  // (manejo futuro); por ahora mostramos acceso restringido para evitar
  // crashes por 403 en endpoints.
  if (role && !["ADMIN", "EVALUADOR"].includes(role)) {
    return <AccessRestricted required={["ADMIN", "EVALUADOR"]} />;
  }

  return <EvolucionInner />;
}

function EvolucionInner() {
  const { selectedParticipantId, selectParticipant } = useAppStore();
  const [range, setRange] = useState("all");

  const { data: participants } = useApiQuery<Participant[]>("/api/participants");
  const participantsArr = Array.isArray(participants) ? participants : [];

  const participant = participantsArr.find((p) => p.id === selectedParticipantId) || null;

  const { data: fullParticipant } = useQuery<{
    measurements: Measurement[];
  } | null>({
    queryKey: ["participant", selectedParticipantId],
    queryFn: async () => {
      if (!selectedParticipantId) return null;
      const r = await fetch(`/api/participants/${selectedParticipantId}`);
      if (!r.ok) return null;
      return r.json();
    },
    enabled: !!selectedParticipantId,
  });

  const measurements = useMemo(() => {
    const all = fullParticipant?.measurements || [];
    const sorted = [...all].sort(
      (a, b) => new Date(a.measuredAt).getTime() - new Date(b.measuredAt).getTime()
    );
    const cfg = RANGES.find((r) => r.id === range);
    if (!cfg || cfg.days === 0) return sorted;
    const cutoff = Date.now() - cfg.days * 24 * 60 * 60 * 1000;
    return sorted.filter((m) => new Date(m.measuredAt).getTime() >= cutoff);
  }, [fullParticipant, range]);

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
    fecha: new Date(m.measuredAt).toLocaleDateString("es-CR", { timeZone: APP_TIME_ZONE, day: "2-digit", month: "2-digit", year: "2-digit" }),
    "Masa libre de grasa (kg)": effList[i].ffm,
    "Masa grasa (kg)": effList[i].fm,
    "% Grasa": effList[i].fatPercent,
    "FFMI (kg/m²)": effList[i].ffmi,
    "Masa muscular esquelética (kg)": effList[i].muscleMass,
    "Peso (kg)": m.weightKg ?? null,
  }));

  const first = measurements[0] || null;
  const prev = measurements.length >= 2 ? measurements[measurements.length - 2] : null;
  const last = measurements[measurements.length - 1] || null;
  const effFirst = effList[0] || null;
  const effPrev = measurements.length >= 2 ? effList[measurements.length - 2] || null : null;
  const effLast = measurements.length > 0 ? effList[measurements.length - 1] || null : null;

  const historyRows = useMemo(
    () => measurements.map((m, i) => ({ m, eff: effList[i] })).reverse(),
    [measurements, effList]
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <TrendingUp className="w-6 h-6 text-primary" /> Evolución
        </h2>
        <p className="text-sm text-muted-foreground">
          Seguimiento longitudinal de composición corporal por participante.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Selección de participante</CardTitle>
        </CardHeader>
        <CardContent>
          <Select
            value={selectedParticipantId || ""}
            onValueChange={(v) => selectParticipant(v)}
          >
            <SelectTrigger><SelectValue placeholder="Seleccione un participante" /></SelectTrigger>
            <SelectContent>
              {participantsArr.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.fullName} ({p.internalId})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {participant && (
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <Info2 label="Sexo" value={participant.sex} />
              <Info2 label="Altura" value={`${participant.heightCm} cm`} />
              <Info2 label="Edad" value={`${ageAt(participant.birthDate, new Date())} años`} />
              <Info2 label="Evaluaciones" value={String(measurements.length)} />
            </div>
          )}
        </CardContent>
      </Card>

      {participant && measurements.length > 0 && (
        <>
          <Card>
            <CardHeader>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Comparativa primera / anterior / actual</CardTitle>
                  <CardDescription>Diferencias en valor absoluto y porcentual.</CardDescription>
                </div>
                <Select value={range} onValueChange={setRange}>
                  <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {RANGES.map((r) => (
                      <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Variable</TableHead>
                      <TableHead>Primera</TableHead>
                      <TableHead>Anterior</TableHead>
                      <TableHead>Actual</TableHead>
                      <TableHead>Δ (anterior → actual)</TableHead>
                      <TableHead>% cambio</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <ComparisonRows
                      first={first}
                      prev={prev}
                      last={last}
                      effFirst={effFirst}
                      effPrev={effPrev}
                      effLast={effLast}
                    />
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Tendencia temporal</CardTitle>
              <CardDescription>
                Variables seleccionadas a lo largo del tiempo.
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
                  <LineChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                    <XAxis dataKey="fecha" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{ fontSize: 12 }}
                      formatter={(v: any) => (v === null ? "—" : Number(v).toFixed(1))}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line type="monotone" dataKey="Masa libre de grasa (kg)" stroke="#0f766e" strokeWidth={2} connectNulls />
                    <Line type="monotone" dataKey="Masa grasa (kg)" stroke="#db2777" strokeWidth={2} connectNulls />
                    <Line type="monotone" dataKey="Masa muscular esquelética (kg)" stroke="#e07b00" strokeWidth={2} connectNulls />
                    <Line type="monotone" dataKey="FFMI (kg/m²)" stroke="#059669" strokeWidth={2} connectNulls />
                    <Line type="monotone" dataKey="Peso (kg)" stroke="#64748b" strokeWidth={2} connectNulls strokeDasharray="4 2" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Historial completo</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <Table>
                  <TableHeader className="sticky top-0 bg-card">
                    <TableRow>
                      <TableHead>Fecha</TableHead>
                      <TableHead>Calidad</TableHead>
                      <TableHead>Peso</TableHead>
                      <TableHead>% Grasa</TableHead>
                      <TableHead>FFM</TableHead>
                      <TableHead>FFMI</TableHead>
                      <TableHead>Fuente</TableHead>
                      <TableHead>Ecuación</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {historyRows.map(({ m, eff }) => (
                      <TableRow key={m.id}>
                        <TableCell className="text-sm">{fmtDate(m.measuredAt)}</TableCell>
                        <TableCell><QualityBadge score={m.qualityScore} /></TableCell>
                        <TableCell className="text-sm">{fmt(m.weightKg, 1, " kg")}</TableCell>
                        <TableCell className="text-sm">{fmt(eff.fatPercent, 1, " %")}</TableCell>
                        <TableCell className="text-sm">{fmt(eff.ffm, 1, " kg")}</TableCell>
                        <TableCell className="text-sm">{fmt(eff.ffmi, 1)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {eff.source ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {m.equation ? `${m.equation.authors.split(",")[0]} (${m.equation.year})` : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {participant && measurements.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground text-sm">
            Sin evaluaciones registradas para este participante en el rango seleccionado.
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ComparisonRows({
  first,
  prev,
  last,
  effFirst,
  effPrev,
  effLast,
}: {
  first: Measurement | null;
  prev: Measurement | null;
  last: Measurement | null;
  effFirst: EffectiveComposition | null;
  effPrev: EffectiveComposition | null;
  effLast: EffectiveComposition | null;
}) {
  interface RowDef {
    label: string;
    suffix?: string;
    digits?: number;
    first: number | null;
    prev: number | null;
    last: number | null;
    firstSource?: CompositionSource | null;
    lastSource?: CompositionSource | null;
  }
  const rows: RowDef[] = [
    {
      label: "Peso",
      suffix: " kg",
      first: first?.weightKg ?? null,
      prev: prev?.weightKg ?? null,
      last: last?.weightKg ?? null,
    },
    {
      label: "Masa libre de grasa",
      suffix: " kg",
      first: effFirst?.ffm ?? null,
      prev: effPrev?.ffm ?? null,
      last: effLast?.ffm ?? null,
      firstSource: effFirst?.ffmSource ?? null,
      lastSource: effLast?.ffmSource ?? null,
    },
    {
      label: "Masa grasa",
      suffix: " kg",
      first: effFirst?.fm ?? null,
      prev: effPrev?.fm ?? null,
      last: effLast?.fm ?? null,
      firstSource: effFirst?.fmSource ?? null,
      lastSource: effLast?.fmSource ?? null,
    },
    {
      label: "% grasa",
      suffix: " %",
      first: effFirst?.fatPercent ?? null,
      prev: effPrev?.fatPercent ?? null,
      last: effLast?.fatPercent ?? null,
      firstSource: effFirst?.fatPercentSource ?? null,
      lastSource: effLast?.fatPercentSource ?? null,
    },
    {
      label: "FFMI",
      suffix: " kg/m²",
      first: effFirst?.ffmi ?? null,
      prev: effPrev?.ffmi ?? null,
      last: effLast?.ffmi ?? null,
      firstSource: effFirst?.ffmiSource ?? null,
      lastSource: effLast?.ffmiSource ?? null,
    },
    { label: "FMI", suffix: " kg/m²", first: first?.calcFMI ?? null, prev: prev?.calcFMI ?? null, last: last?.calcFMI ?? null },
    { label: "Agua corporal total", suffix: " kg", first: first?.calcTBW ?? null, prev: prev?.calcTBW ?? null, last: last?.calcTBW ?? null },
    { label: "Ángulo de fase", suffix: "°", digits: 2, first: first?.calcPhaseAngle ?? null, prev: prev?.calcPhaseAngle ?? null, last: last?.calcPhaseAngle ?? null },
    { label: "Resistencia R", suffix: " ohm", first: first?.resistanceR ?? null, prev: prev?.resistanceR ?? null, last: last?.resistanceR ?? null },
  ];
  return (
    <>
      {rows.map((f) => {
        const delta =
          typeof f.prev === "number" && typeof f.last === "number" ? f.last - f.prev : null;
        const pct = delta !== null && f.prev !== 0 ? (delta / f.prev) * 100 : null;
        const digits = f.digits ?? 1;
        // Origen de la primera frente a la última: se muestra solo si difiere.
        const sourceNote =
          f.firstSource && f.lastSource && f.firstSource !== f.lastSource
            ? `Primera: ${f.firstSource} · Actual: ${f.lastSource}`
            : null;
        return (
          <TableRow key={f.label}>
            <TableCell className="font-medium text-sm">
              {f.label}
              {sourceNote && (
                <div className="text-[10px] font-normal text-muted-foreground">{sourceNote}</div>
              )}
            </TableCell>
            <TableCell className="text-sm">{fmt(f.first, digits, f.suffix)}</TableCell>
            <TableCell className="text-sm">{fmt(f.prev, digits, f.suffix)}</TableCell>
            <TableCell className="text-sm">{fmt(f.last, digits, f.suffix)}</TableCell>
            <TableCell>
              <DeltaBadge delta={delta} digits={digits} />
            </TableCell>
            <TableCell className="text-sm">
              {pct !== null ? (
                <span className={pct < 0 ? "text-cedersa-blue" : pct > 0 ? "text-cedersa-red" : ""}>
                  {pct > 0 ? "+" : ""}
                  {pct.toFixed(1)}%
                </span>
              ) : (
                "—"
              )}
            </TableCell>
          </TableRow>
        );
      })}
    </>
  );
}

function DeltaBadge({ delta, digits }: { delta: number | null; digits: number }) {
  if (delta === null) return <span className="text-muted-foreground">—</span>;
  const Icon = delta < 0 ? ArrowDown : delta > 0 ? ArrowUp : Minus;
  const color = delta < 0 ? "text-cedersa-blue" : delta > 0 ? "text-cedersa-red" : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-1 text-sm font-medium ${color}`}>
      <Icon className="w-3.5 h-3.5" />
      {delta > 0 ? "+" : ""}
      {delta.toFixed(digits)}
    </span>
  );
}

function Info2({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-sm font-medium capitalize">{value.replace("_", " ")}</div>
    </div>
  );
}
