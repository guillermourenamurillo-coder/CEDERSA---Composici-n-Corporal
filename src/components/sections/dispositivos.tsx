"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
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
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { APP_TIME_ZONE } from "@/lib/age";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Cpu, Plus, CpuIcon, Pencil, Trash2 } from "lucide-react";

interface Device {
  id: string;
  manufacturer: string;
  model: string;
  serialNumber: string | null;
  biaType: string;
  electrodesCount: number | null;
  frequenciesKHz: string | null;
  softwareName: string | null;
  softwareVersion: string | null;
  calibrationDate: string | null;
  createdAt: string;
  _count?: { measurements: number };
}

export function DispositivosSection() {
  const { data: session } = useSession();
  const role = (session?.user as any)?.role as string | undefined;
  // PUT admite ADMIN y EVALUADOR (como crear); DELETE es solo para ADMIN.
  const canEdit = role === "ADMIN" || role === "EVALUADOR";
  const isAdmin = role === "ADMIN";

  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // null = registrar uno nuevo; dispositivo = editar ese equipo.
  const [editing, setEditing] = useState<Device | null>(null);
  // Dispositivo pendiente de confirmar para eliminar.
  const [deleting, setDeleting] = useState<Device | null>(null);

  const { data, isLoading } = useQuery<Device[]>({
    queryKey: ["devices"],
    queryFn: async () => {
      const r = await fetch("/api/devices");
      if (!r.ok) throw new Error("Error al cargar dispositivos");
      return r.json();
    },
  });

  function openCreate() {
    setEditing(null);
    setOpen(true);
  }

  function openEdit(d: Device) {
    setEditing(d);
    setOpen(true);
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const body: any = Object.fromEntries(fd.entries());
    if (body.electrodesCount) body.electrodesCount = Number(body.electrodesCount);
    else delete body.electrodesCount;
    try {
      const r = await fetch(editing ? `/api/devices/${editing.id}` : "/api/devices", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Error al guardar");
      }
      toast.success(editing ? "Dispositivo actualizado" : "Dispositivo registrado");
      queryClient.invalidateQueries({ queryKey: ["devices"] });
      setOpen(false);
      (e.target as HTMLFormElement).reset();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      const r = await fetch(`/api/devices/${deleting.id}`, { method: "DELETE" });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Error al eliminar");
      }
      toast.success("Dispositivo eliminado");
      queryClient.invalidateQueries({ queryKey: ["devices"] });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Cpu className="w-6 h-6 text-primary" /> Dispositivos
          </h2>
          <p className="text-sm text-muted-foreground">
            BIA registrados en el centro (InBody, otro fabricante, tipo SFBIA/MFBIA/BIS).
          </p>
        </div>
        {/* INVESTIGADOR (solo lectura) no ve el botón de registro; el
            servidor además rechaza la escritura con 403. */}
        {canEdit && (
          <Dialog open={open} onOpenChange={setOpen}>
            <Button onClick={openCreate}><Plus className="w-4 h-4 mr-2" /> Registrar dispositivo</Button>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{editing ? "Editar dispositivo" : "Registrar dispositivo"}</DialogTitle>
              <DialogDescription>
                Incluya fabricante, modelo, tipo de BIA y, si se conoce, frecuencias y fecha de calibración.
              </DialogDescription>
            </DialogHeader>
            <form key={editing?.id || "nuevo"} onSubmit={handleSubmit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="manufacturer">Fabricante *</Label>
                  <Input id="manufacturer" name="manufacturer" required placeholder="InBody" defaultValue={editing?.manufacturer ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="model">Modelo *</Label>
                  <Input id="model" name="model" required placeholder="InBody 770" defaultValue={editing?.model ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="serialNumber">Número de serie</Label>
                  <Input id="serialNumber" name="serialNumber" defaultValue={editing?.serialNumber ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="biaType">Tipo de BIA *</Label>
                  <Select name="biaType" defaultValue={editing?.biaType ?? "SFBIA"}>
                    <SelectTrigger id="biaType"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="SFBIA">SFBIA — frecuencia única</SelectItem>
                      <SelectItem value="MFBIA">MFBIA — multifrecuencia</SelectItem>
                      <SelectItem value="BIS">BIS — espectroscópica</SelectItem>
                      {/* Equipos registrados desde «Otro» en una evaluación (tanda 7). */}
                      <SelectItem value="OTRO">OTRO — desconocido</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="electrodesCount">Electrodos</Label>
                  <Input id="electrodesCount" name="electrodesCount" type="number" placeholder="8" defaultValue={editing?.electrodesCount ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="frequenciesKHz">Frecuencias (kHz)</Label>
                  <Input id="frequenciesKHz" name="frequenciesKHz" placeholder="1,5,50,250,500" defaultValue={editing?.frequenciesKHz ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="softwareName">Software</Label>
                  <Input id="softwareName" name="softwareName" defaultValue={editing?.softwareName ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="softwareVersion">Versión</Label>
                  <Input id="softwareVersion" name="softwareVersion" defaultValue={editing?.softwareVersion ?? ""} />
                </div>
                <div className="space-y-1.5 col-span-2">
                  <Label htmlFor="calibrationDate">Fecha de calibración</Label>
                  <Input
                    id="calibrationDate"
                    name="calibrationDate"
                    type="date"
                    defaultValue={dateToInputValue(editing?.calibrationDate ?? null)}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancelar</Button>
                <Button type="submit">Guardar</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Dispositivos registrados ({data?.length || 0})</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fabricante / Modelo</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Electrodos</TableHead>
                  <TableHead>Frecuencias</TableHead>
                  <TableHead>Software</TableHead>
                  <TableHead>Calibración</TableHead>
                  <TableHead>Mediciones</TableHead>
                  {canEdit && <TableHead className="text-right">Acciones</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={canEdit ? 8 : 7} className="text-muted-foreground text-sm">Cargando...</TableCell>
                  </TableRow>
                ) : data && data.length > 0 ? (
                  data.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="font-medium">
                        {d.manufacturer} {d.model}
                        {d.serialNumber && <div className="text-[11px] text-muted-foreground">S/N: {d.serialNumber}</div>}
                      </TableCell>
                      <TableCell><Badge variant="secondary" className="text-[11px]">{d.biaType}</Badge></TableCell>
                      <TableCell className="text-sm">{d.electrodesCount ?? "—"}</TableCell>
                      <TableCell className="text-xs">{d.frequenciesKHz || "—"}</TableCell>
                      <TableCell className="text-sm">
                        {d.softwareName ? `${d.softwareName} ${d.softwareVersion || ""}` : "—"}
                      </TableCell>
                      <TableCell className="text-sm">
                        {d.calibrationDate ? new Date(d.calibrationDate).toLocaleDateString("es-CR", { timeZone: APP_TIME_ZONE }) : "—"}
                      </TableCell>
                      <TableCell className="text-sm">{d._count?.measurements ?? 0}</TableCell>
                      {canEdit && (
                        <TableCell className="text-right whitespace-nowrap">
                          <Button variant="ghost" size="sm" onClick={() => openEdit(d)}>
                            <Pencil className="w-4 h-4 mr-1" /> Editar
                          </Button>
                          {isAdmin && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setDeleting(d)}
                            >
                              <Trash2 className="w-4 h-4 mr-1" /> Eliminar
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={canEdit ? 8 : 7} className="text-muted-foreground text-sm">Sin dispositivos.</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Confirmación de eliminación */}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar dispositivo?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting && (
                <>
                  Se eliminará <strong>{deleting.manufacturer} {deleting.model}</strong>
                  {deleting.serialNumber
                    ? <> — número de serie <strong>{deleting.serialNumber}</strong></>
                    : " (sin número de serie)"}
                  . Esta acción no se puede deshacer. Si el equipo tiene evaluaciones
                  registradas, el servidor no permitirá eliminarlo.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// Fecha ISO (DateTime de Prisma) al formato yyyy-MM-dd que espera el input date.
// Usa UTC para devolver exactamente la fecha que se ingresó al crear/editar.
function dateToInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

// evita advertencia de import no usado
export const _Cpu = CpuIcon;
