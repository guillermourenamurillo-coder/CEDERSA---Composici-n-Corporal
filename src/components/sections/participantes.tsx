"use client";

import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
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
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { UserPicker } from "@/components/participant-picker";
import { matchesAllWords, normalizeSearchText } from "@/lib/search";
import { toast } from "sonner";
import { Plus, Search, Users, TrendingUp, Pencil } from "lucide-react";
import { useSession } from "next-auth/react";
import { useAppStore } from "@/stores/app-store";
import { fmtDate } from "./_shared";
import { ageAt } from "@/lib/age";

interface Participant {
  id: string;
  internalId: string;
  fullName: string;
  identification: string | null;
  email: string | null;
  sex: string;
  birthDate: string;
  heightCm: number;
  physicalActivity: string | null;
  populationCategory: string | null;
  isAthlete: boolean;
  sport: string | null;
  observations: string | null;
  consentDataUse: boolean;
  linkedUserId: string | null;
  createdAt: string;
  _count?: { measurements: number };
  // Último registro de consentimiento de investigación (estado vigente).
  consentRecords?: ConsentRecordLite[];
  // Estado EFECTIVO de SERVICIO e INVESTIGACIÓN de la ficha (ficha + cuenta
  // vinculada), calculado por el servidor para mostrarlo en la ficha.
  consentState?: ParticipantConsentState | null;
}

interface ConsentState {
  granted: boolean;
  textVersion: string;
  method: string;
  createdAt: string | null;
  source?: "FICHA";
  notes?: string | null;
  byName?: string | null;
  neverGranted?: boolean;
}

interface ParticipantConsentState {
  servicio: ConsentState | null;
  investigacion: ConsentState | null;
  correo: ConsentState | null;
}

interface ConsentRecordLite {
  id: string;
  kind: string;
  granted: boolean;
  textVersion: string;
  method: string;
  notes: string | null;
  createdAt: string;
  recordedBy?: { name: string } | null;
  user?: { name: string } | null;
}

interface LinkableUser {
  id: string;
  name: string;
  email: string;
}

// Valor interno del selector para "Sin vincular" (Radix no permite "" en SelectItem).
const NO_LINK = "__none__";

// Edad exacta (años cumplidos) en la fecha de consulta, helper único.
function age(birthDate: string) {
  return ageAt(birthDate, new Date());
}

// Estado vigente de un consentimiento de la ficha (Ley 8968): otorgado o
// retirado, método (papel/electrónico), fecha en hora CR, referencia del
// formulario y quién lo registró. "FICHA" = papel previo al historial
// electrónico (consentDataUse), sin registro propio.
function ConsentStateInfo({
  title,
  state,
}: {
  title: string;
  state: ConsentState | null | undefined;
}) {
  return (
    <div className="text-xs text-muted-foreground bg-muted border border-border rounded-md px-3 py-2 leading-relaxed">
      {title}: {""}
      {!state ? (
        <>
          <span className="font-medium text-foreground">sin registros</span>. La
          casilla marca el estado inicial y, si se marca, se registra el
          formulario en papel.
        </>
      ) : state.source === "FICHA" ? (
        <>
          <span className="font-medium text-foreground">otorgado</span> · papel
          registrado antes del historial electrónico (consta en la ficha).
        </>
      ) : (
        <>
          <span
            className={`
              font-medium ${state.granted || state.neverGranted ? "text-foreground" : "text-cedersa-red"}
            `}
          >
            {state.granted ? "otorgado" : state.neverGranted ? "no otorgado" : "retirado"}
          </span>
          {state.createdAt && <> el {fmtDate(state.createdAt)}</>}
          {" "}· método {state.method === "PAPEL" ? "papel" : "electrónico"}
          {state.byName && (
            <>
              {" "}· {state.method === "PAPEL" || !state.granted ? "registrado por" : "otorgado por"}{" "}
              {state.byName}
            </>
          )}
          {state.notes && <> · referencia: {state.notes}</>}
        </>
      )}
    </div>
  );
}

export function ParticipantesSection() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Participant | null>(null);
  const [emailValue, setEmailValue] = useState("");
  const [linkedSel, setLinkedSel] = useState<string>(NO_LINK);
  const [formSeq, setFormSeq] = useState(0);
  const { startEvaluationFor, viewEvolutionFor } = useAppStore();

  // Estado vigente de los consentimientos de la ficha editada (ficha +
  // cuenta vinculada), calculado por el servidor en el listado.
  const consentState = editing?.consentState ?? null;
  // Personal que registrará los formularios en papel si cambian las casillas.
  const whoRegisters = (session?.user as any)?.name || "el personal que guarda";

  const { data, isLoading } = useQuery<Participant[]>({
    queryKey: ["participants"],
    queryFn: async () => {
      const r = await fetch("/api/participants");
      if (!r.ok) throw new Error("Error al cargar participantes");
      return r.json();
    },
  });

  // Cuentas USUARIO activas disponibles para vincular (excluye las vinculadas
  // a otro participante; al editar incluye la cuenta ya vinculada a esta ficha).
  const { data: linkableUsers } = useQuery<LinkableUser[]>({
    queryKey: ["users-linkable", editing?.id || "new"],
    queryFn: async () => {
      const qs = editing ? `?participantId=${editing.id}` : "";
      const r = await fetch(`/api/users/linkable${qs}`);
      if (!r.ok) return []; // best-effort: el selector queda solo con "Sin vincular"
      return r.json();
    },
  });

  // Al abrir el diálogo: sincronizar el correo y el selector con la ficha
  // editada (o limpiarlos para una ficha nueva) y remontar el formulario para
  // que los defaultValue no queden obsoletos entre aperturas.
  useEffect(() => {
    if (open) {
      setEmailValue(editing?.email || "");
      setLinkedSel(editing?.linkedUserId || NO_LINK);
      setFormSeq((n) => n + 1);
    }
  }, [open, editing]);

  // Sugerencia: si el correo coincide con una cuenta USUARIO activa sin
  // vincular (y no es el vínculo actual de esta ficha), avisar al personal.
  const emailNorm = emailValue.trim().toLowerCase();
  const suggestion = emailNorm
    ? (linkableUsers || []).find(
        (u) => u.email.toLowerCase() === emailNorm && u.id !== editing?.linkedUserId
      ) || null
    : null;

  // Filtro con las mismas reglas del buscador de participantes (reglas
  // institucionales en src/lib/search.ts): texto parcial en cualquier parte,
  // sin mayúsculas ni tildes ni ñ, cada palabra en cualquier orden y cédula
  // incluida.
  const filtered = (data || []).filter((p) =>
    matchesAllWords(
      [p.fullName, p.internalId, p.identification || ""].map(normalizeSearchText),
      search
    )
  );

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = Object.fromEntries(fd.entries());
    body.heightCm = Number(body.heightCm);
    body.isAthlete = body.isAthlete === "on";
    body.consentDataUse = body.consentDataUse === "on";
    // Casilla de consentimiento de SERVICIO firmado en papel (Ley 8968).
    body.serviceConsentPaper = body.serviceConsentPaper === "on";
    // Casilla de consentimiento CORREO (envío de resultados por correo)
    // firmado en papel (Ley 8968).
    body.emailConsentPaper = body.emailConsentPaper === "on";
    // Cuenta vinculada: el vínculo solo se guarda al enviar el formulario.
    let linkedUserId: string | null = null;
    if (linkedSel !== NO_LINK) {
      linkedUserId = linkedSel;
    } else if (
      editing?.linkedUserId &&
      !(linkableUsers || []).some((u) => u.id === editing.linkedUserId)
    ) {
      // La cuenta actual no aparece en la lista (p. ej., desactivada o error de
      // carga del selector): conservar el vínculo para no desvincular por
      // accidente. El personal puede desvincular cuando la cuenta es visible.
      linkedUserId = editing.linkedUserId;
    }
    body.linkedUserId = linkedUserId;
    try {
      const url = editing ? `/api/participants/${editing.id}` : "/api/participants";
      const method = editing ? "PUT" : "POST";
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Error al guardar");
      }
      toast.success(editing ? "Participante actualizado" : "Participante creado");
      queryClient.invalidateQueries({ queryKey: ["participants"] });
      setOpen(false);
      setEditing(null);
      (e.target as HTMLFormElement).reset();
    } catch (e: any) {
      toast.error(e.message || "Error inesperado");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Users className="w-6 h-6 text-primary" /> Participantes
          </h2>
          <p className="text-sm text-muted-foreground">
            Registro de personas evaluadas en el centro.
          </p>
        </div>
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setEditing(null); }}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="w-4 h-4 mr-2" /> Nuevo participante
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editing ? "Editar participante" : "Nuevo participante"}</DialogTitle>
              <DialogDescription>
                Registre los datos demográficos y antropométricos básicos.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSubmit} key={formSeq} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="fullName">Nombre completo *</Label>
                  <Input id="fullName" name="fullName" required defaultValue={editing?.fullName} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="internalId">Código interno</Label>
                  <Input id="internalId" name="internalId" placeholder="Auto" defaultValue={editing?.internalId} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="identification">Identificación</Label>
                  <Input id="identification" name="identification" defaultValue={editing?.identification || ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Correo electrónico</Label>
                  <Input
                    id="email"
                    name="email"
                    type="email"
                    placeholder="correo@ejemplo.com"
                    value={emailValue}
                    onChange={(e) => {
                      const v = e.target.value;
                      setEmailValue(v);
                      // Si el correo coincide con una cuenta USUARIO sin vincular,
                      // preseleccionarla en el selector (el vínculo solo se
                      // guarda al enviar el formulario).
                      const norm = v.trim().toLowerCase();
                      if (!norm) return;
                      const match = (linkableUsers || []).find(
                        (u) => u.email.toLowerCase() === norm
                      );
                      if (match) setLinkedSel(match.id);
                    }}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Dato de contacto. Si coincide con una cuenta existente, se
                    sugerirá en el selector de cuenta vinculada.
                  </p>
                  {suggestion && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 leading-snug">
                      Hay una cuenta con este correo: {suggestion.name}{" "}
                      ({suggestion.email}). Vincúlela solo después de verificar la
                      identidad de la persona.
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sex">Sexo *</Label>
                  <Select name="sex" defaultValue={editing?.sex || "MASCULINO"}>
                    <SelectTrigger id="sex"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="MASCULINO">Masculino</SelectItem>
                      <SelectItem value="FEMENINO">Femenino</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="birthDate">Fecha de nacimiento *</Label>
                  <Input id="birthDate" name="birthDate" type="date" required defaultValue={editing?.birthDate?.slice(0, 10)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="heightCm">Altura (cm) *</Label>
                  {/* step="any": el navegador no rechaza 182.005; el servidor lo guarda con un decimal (tanda 10). */}
                  <Input id="heightCm" name="heightCm" type="number" step="any" required defaultValue={editing?.heightCm} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="populationCategory">Categoría</Label>
                  <Select name="populationCategory" defaultValue={editing?.populationCategory || "poblacion_general"}>
                    <SelectTrigger id="populationCategory"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="poblacion_general">Población general</SelectItem>
                      <SelectItem value="atleta">Atleta</SelectItem>
                      <SelectItem value="adulto_mayor">Adulto mayor</SelectItem>
                      <SelectItem value="otro">Otro</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="physicalActivity">Actividad física</Label>
                  <Select name="physicalActivity" defaultValue={editing?.physicalActivity || "moderado"}>
                    <SelectTrigger id="physicalActivity"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sedentario">Sedentario</SelectItem>
                      <SelectItem value="ligero">Ligero</SelectItem>
                      <SelectItem value="moderado">Moderado</SelectItem>
                      <SelectItem value="activo">Activo</SelectItem>
                      <SelectItem value="muy_activo">Muy activo</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sport">Deporte</Label>
                  <Input id="sport" name="sport" defaultValue={editing?.sport || ""} />
                </div>
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="observations">Observaciones</Label>
                  <Textarea id="observations" name="observations" rows={2} defaultValue={editing?.observations || ""} />
                </div>
                <div className="flex items-center gap-2 col-span-2">
                  <Checkbox id="isAthlete" name="isAthlete" defaultChecked={editing?.isAthlete} />
                  <Label htmlFor="isAthlete" className="text-sm font-normal cursor-pointer">Es atleta</Label>
                </div>
                {/* Consentimiento para investigación (papel en la ficha) */}
                <div className="flex items-center gap-2 col-span-2">
                  <Checkbox id="consentDataUse" name="consentDataUse" defaultChecked={editing?.consentDataUse} />
                  <Label htmlFor="consentDataUse" className="text-sm font-normal cursor-pointer">
                    Consentimiento para uso anónimo de datos en investigación
                  </Label>
                </div>
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="consentFormRef">Referencia del formulario firmado</Label>
                  <Input
                    id="consentFormRef"
                    name="consentFormRef"
                    placeholder="N.º de formulario o folio (opcional)"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Se registra solo si en este guardado cambia la casilla de
                    consentimiento (método PAPEL, a cargo de{" "}
                    {whoRegisters}).
                  </p>
                </div>
                {/* Consentimiento de servicio firmado en papel (papel en la
                    ficha; independiente del de investigación) */}
                <div className="flex items-center gap-2 col-span-2">
                  <Checkbox
                    id="serviceConsentPaper"
                    name="serviceConsentPaper"
                    defaultChecked={editing ? (consentState?.servicio?.granted ?? false) : false}
                  />
                  <Label htmlFor="serviceConsentPaper" className="text-sm font-normal cursor-pointer">
                    Consentimiento de servicio firmado en papel
                  </Label>
                </div>
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="serviceConsentRef">Referencia del formulario de servicio</Label>
                  <Input
                    id="serviceConsentRef"
                    name="serviceConsentRef"
                    placeholder="Folio o número (opcional)"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Se registra solo si en este guardado cambia la casilla de
                    servicio (método PAPEL, a cargo de {whoRegisters}). Si el
                    consentimiento vigente venía de la cuenta vinculada y se
                    desmarca, se registra el retiro en papel.
                  </p>
                </div>
                {/* Consentimiento CORREO (envío de resultados por correo)
                    firmado en papel; misma mecánica que el de servicio */}
                <div className="flex items-center gap-2 col-span-2">
                  <Checkbox
                    id="emailConsentPaper"
                    name="emailConsentPaper"
                    defaultChecked={editing ? (consentState?.correo?.granted ?? false) : false}
                  />
                  <Label htmlFor="emailConsentPaper" className="text-sm font-normal cursor-pointer">
                    Consentimiento para recibir resultados por correo
                  </Label>
                </div>
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="emailConsentRef">Referencia del formulario de correo</Label>
                  <Input
                    id="emailConsentRef"
                    name="emailConsentRef"
                    placeholder="Folio o número (opcional)"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Se registra solo si en este guardado cambia la casilla de
                    correo (método PAPEL, a cargo de {whoRegisters}). Sin este
                    consentimiento vigente el sistema no envía reportes por
                    correo a esta persona.
                  </p>
                </div>
                {/* Estado vigente de SERVICIO, INVESTIGACIÓN y CORREO de la
                    ficha, considerando también el consentimiento electrónico
                    de la cuenta vinculada (Ley 8968) */}
                {editing && (
                  <div className="col-span-2 space-y-1.5">
                    <ConsentStateInfo
                      title="Consentimiento de servicio"
                      state={consentState?.servicio ?? null}
                    />
                    <ConsentStateInfo
                      title="Consentimiento de investigación"
                      state={consentState?.investigacion ?? null}
                    />
                    <ConsentStateInfo
                      title="Consentimiento de correo"
                      state={consentState?.correo ?? null}
                    />
                  </div>
                )}
                <div className="col-span-2 space-y-1.5 border-t pt-3">
                  <Label htmlFor="linkedUserId">Cuenta vinculada (rol USUARIO)</Label>
                  {/* Buscador de cuentas (nombre o correo, sin tildes, palabras
                      en cualquier orden) con la opción "Sin vincular"; la
                      lógica de vinculación es la misma: el vínculo se guarda
                      solo al enviar el formulario. */}
                  <UserPicker
                    users={linkableUsers || []}
                    value={linkedSel === NO_LINK ? null : linkedSel}
                    onSelect={(userId) => setLinkedSel(userId || NO_LINK)}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Solo cuentas activas con rol USUARIO no vinculadas a otra
                    ficha. El vínculo se guarda al guardar el formulario, tras
                    verificar la identidad de la persona.
                  </p>
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancelar</Button>
                <Button type="submit">Guardar</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <CardTitle className="text-base">Listado ({filtered.length})</CardTitle>
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Buscar por nombre, código o cédula"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
            <Table>
              <TableHeader className="sticky top-0 bg-card">
                <TableRow>
                  <TableHead>Participante</TableHead>
                  <TableHead>Sexo</TableHead>
                  <TableHead>Edad</TableHead>
                  <TableHead>Altura</TableHead>
                  <TableHead>Categoría</TableHead>
                  <TableHead>Evaluaciones</TableHead>
                  <TableHead>Registro</TableHead>
                  <TableHead className="text-right">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-muted-foreground text-sm">Cargando...</TableCell>
                  </TableRow>
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-muted-foreground text-sm">Sin participantes.</TableCell>
                  </TableRow>
                ) : (
                  filtered.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-medium">
                        {p.fullName}
                        <div className="text-[11px] text-muted-foreground">{p.internalId}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary" className="text-[11px]">
                          {p.sex === "MASCULINO" ? "M" : "F"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{age(p.birthDate)}a</TableCell>
                      <TableCell className="text-sm">{p.heightCm.toFixed(0)} cm</TableCell>
                      <TableCell className="text-sm capitalize">
                        {(p.populationCategory || "—").replace("_", " ")}
                      </TableCell>
                      <TableCell className="text-sm">{p._count?.measurements ?? 0}</TableCell>
                      <TableCell className="text-sm">{fmtDate(p.createdAt)}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => viewEvolutionFor(p.id)}
                            title="Ver evolución"
                          >
                            <TrendingUp className="w-4 h-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => startEvaluationFor(p.id)}
                          >
                            <Plus className="w-4 h-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => { setEditing(p); setOpen(true); }}
                            title="Editar"
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
