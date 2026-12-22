"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { PROVENANCES, PROVENANCE_LABELS, type Provenance } from "@/lib/provenance";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { toast } from "sonner";
import { FlaskConical, Download, ShieldCheck, Lock } from "lucide-react";

interface Equation {
  id: string;
  name: string;
  authors: string;
  year: number;
}

export function InvestigacionSection() {
  const { data: session } = useSession();
  const role = (session?.user as any)?.role as string | undefined;
  const isAdmin = role === "ADMIN";

  const [sex, setSex] = useState("ALL");
  const [ageMin, setAgeMin] = useState("");
  const [ageMax, setAgeMax] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [equationId, setEquationId] = useState("ALL");
  const [population, setPopulation] = useState("ALL");
  // Procedencias incluidas (tanda 8). Por defecto, todas: la columna
  // "procedencia" permite separarlas después en el análisis.
  const [provenances, setProvenances] = useState<Provenance[]>([...PROVENANCES]);
  const noProvenance = provenances.length === 0;
  const [preview, setPreview] = useState<{ headers: string[]; rows: string[][]; total: number } | null>(null);
  const [downloading, setDownloading] = useState(false);
  // Consulta de código (solo ADMIN): ¿a quién pertenece este código?
  const [lookupCode, setLookupCode] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState<
    { internalId: string; fullName: string; codigo: string } | null
  >(null);
  const [lookupError, setLookupError] = useState("");

  const { data: equations } = useApiQuery<Equation[]>("/api/equations");
  const equationsArr = Array.isArray(equations) ? equations : [];

  function buildUrl() {
    const params = new URLSearchParams();
    if (sex !== "ALL") params.set("sex", sex);
    if (ageMin) params.set("ageMin", ageMin);
    if (ageMax) params.set("ageMax", ageMax);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (equationId !== "ALL") params.set("equationId", equationId);
    if (population !== "ALL") params.set("population", population);
    // Todas marcadas = sin filtro.
    if (provenances.length > 0 && provenances.length < PROVENANCES.length) {
      params.set("provenance", provenances.join(","));
    }
    return `/api/research/export?${params.toString()}`;
  }

  // Mensaje real del servidor (p. ej. "falta RESEARCH_PSEUDONYM_KEY", 503)
  // en vez de un error genérico.
  async function serverError(r: Response, fallback: string): Promise<Error> {
    const body = await r.json().catch(() => null);
    return new Error(body?.error || `${fallback} (código ${r.status})`);
  }

  async function previewData() {
    try {
      const r = await fetch(buildUrl());
      if (!r.ok) throw await serverError(r, "Error al obtener datos");
      const text = await r.text();
      const lines = text.split("\n").filter(Boolean);
      const headers = lines[0].split(",");
      const rows = lines.slice(1, 11).map((l) => l.split(","));
      setPreview({ headers, rows, total: lines.length - 1 });
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  async function downloadCsv() {
    setDownloading(true);
    try {
      const r = await fetch(buildUrl());
      if (!r.ok) throw await serverError(r, "Error al exportar");
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cedersa_dataset_anonimo_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Exportación completada");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setDownloading(false);
    }
  }

  // Consulta de reidentificación (solo ADMIN): cada consulta queda
  // registrada en la bitácora de auditoría.
  async function lookupOwner() {
    setLookupBusy(true);
    setLookupResult(null);
    setLookupError("");
    try {
      const r = await fetch("/api/research/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codigo: lookupCode }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Error al consultar el código");
      setLookupResult(data);
      toast.success("Consulta registrada en la bitácora");
    } catch (e: any) {
      setLookupError(e.message || "Error al consultar el código");
    } finally {
      setLookupBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <FlaskConical className="w-6 h-6 text-primary" /> Investigación
        </h2>
        <p className="text-sm text-muted-foreground">
          Exportación de dataset anonimizado para fines de investigación.
        </p>
      </div>

      <Alert className="border-blue-500/30 bg-blue-500/5">
        <ShieldCheck className="w-4 h-4 text-cedersa-blue" />
        <AlertDescription className="text-sm">
          No incluye nombres ni identificadores personales. Cada persona se identifica
          únicamente con un código seudonimizado (P-…) estable entre exportaciones y no
          reversible sin la clave del servidor. La exportación respeta el consentimiento
          informado y queda registrada en la bitácora de auditoría.
        </AlertDescription>
      </Alert>

      {/* Consulta de código — SOLO ADMIN (la llave de reidentificación del
          dataset; cada consulta queda en la bitácora). INVESTIGADOR no la ve. */}
      {isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Lock className="w-4 h-4 text-primary" /> ¿A quién pertenece este código?
            </CardTitle>
            <CardDescription>
              Disponible solo para el administrador. Cada consulta de reidentificación
              queda registrada en la bitácora de auditoría.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                placeholder="P-xxxxxxxxxxxx"
                className="font-mono"
                onKeyDown={(e) => {
                  if (e.key === "Enter") lookupOwner();
                }}
              />
              <Button onClick={lookupOwner} disabled={lookupBusy || !lookupCode.trim()} className="sm:w-auto w-full">
                {lookupBusy ? "Consultando…" : "Consultar"}
              </Button>
            </div>
            {lookupResult && (
              <div className="text-sm bg-muted border border-border rounded-md px-3 py-2 leading-relaxed">
                El código <span className="font-mono font-medium">{lookupResult.codigo}</span>{" "}
 corresponde a{" "}
                <span className="font-medium">{lookupResult.fullName}</span> — código
                interno <span className="font-mono font-medium">{lookupResult.internalId}</span>.
              </div>
            )}
            {lookupError && (
              <div className="text-sm text-cedersa-red">{lookupError}</div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filtros del dataset</CardTitle>
          <CardDescription>
            Aplique filtros demográficos, temporales y por ecuación.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <Label className="text-xs">Sexo</Label>
              <Select value={sex} onValueChange={setSex}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Todos</SelectItem>
                  <SelectItem value="MASCULINO">Masculino</SelectItem>
                  <SelectItem value="FEMENINO">Femenino</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Edad mínima</Label>
              <Input type="number" value={ageMin} onChange={(e) => setAgeMin(e.target.value)} placeholder="0" />
            </div>
            <div>
              <Label className="text-xs">Edad máxima</Label>
              <Input type="number" value={ageMax} onChange={(e) => setAgeMax(e.target.value)} placeholder="100" />
            </div>
            <div>
              <Label className="text-xs">Población</Label>
              <Select value={population} onValueChange={setPopulation}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Todas</SelectItem>
                  <SelectItem value="poblacion_general">Población general</SelectItem>
                  <SelectItem value="atleta">Atleta</SelectItem>
                  <SelectItem value="adulto_mayor">Adulto mayor</SelectItem>
                  <SelectItem value="otro">Otro</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Desde</Label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Hasta</Label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div className="col-span-2">
              <Label className="text-xs">Ecuación</Label>
              <Select value={equationId} onValueChange={setEquationId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Todas</SelectItem>
                  {equationsArr.map((e) => (
                    <SelectItem key={e.id} value={e.id}>{e.name} ({e.year})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="mt-4">
            <Label className="text-xs">Procedencia de las evaluaciones</Label>
            <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PROVENANCES.map((p) => (
                <div key={p} className="flex items-center gap-2">
                  <Checkbox
                    id={`prov-${p}`}
                    checked={provenances.includes(p)}
                    onCheckedChange={(v) =>
                      setProvenances((cur) =>
                        v ? PROVENANCES.filter((x) => x === p || cur.includes(x)) : cur.filter((x) => x !== p)
                      )
                    }
                  />
                  <Label htmlFor={`prov-${p}`} className="text-sm font-normal cursor-pointer">
                    {PROVENANCE_LABELS[p]}
                  </Label>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1.5">
              La columna «procedencia» del archivo indica el origen de cada fila, para no
              mezclar en el análisis las evaluaciones en vivo con los registros históricos.
            </p>
            {noProvenance && (
              <p className="text-xs text-destructive mt-1">Marque al menos una procedencia.</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2 mt-4">
            <Button variant="outline" onClick={previewData} disabled={noProvenance}>
              <Lock className="w-4 h-4 mr-2" /> Vista previa anonimizada
            </Button>
            <Button onClick={downloadCsv} disabled={downloading || noProvenance}>
              <Download className="w-4 h-4 mr-2" /> Exportar CSV
            </Button>
          </div>
        </CardContent>
      </Card>

      {preview && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center justify-between">
              <span>Vista previa seudonimizada</span>
              <Badge variant="secondary">n = {preview.total}</Badge>
            </CardTitle>
            <CardDescription>
              Se muestran hasta 10 registros de muestra. La exportación completa contiene todos los
              registros que coinciden con los filtros y con consentimiento informado.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    {preview.headers.map((h: string) => (
                      <TableHead key={h} className="text-[11px] whitespace-nowrap">{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map((row: string[], i: number) => (
                    <TableRow key={i}>
                      {row.map((cell, j) => (
                        <TableCell key={j} className="text-[11px] font-mono">{cell}</TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
