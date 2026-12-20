"use client";

// Buscador reutilizable de participantes y de cuentas — CEDERSA
// ============================================================================
// Selector con búsqueda para listas grandes (cientos de fichas), construido
// sobre los componentes command.tsx (cmdk) y popover.tsx ya existentes.
//
// Reglas de búsqueda (compartidas, en src/lib/search.ts): texto parcial en
// cualquier parte, sin distinguir mayúsculas ni tildes ni la ñ, y cada
// palabra buscada debe aparecer en algún campo, en cualquier orden.
//
// - ParticipantPicker: busca por nombre, código interno y cédula; cada
//   resultado muestra nombre completo, código y edad exacta (ageAt) para
//   distinguir nombres repetidos, y marca las fichas con nombre duplicado.
// - UserPicker: buscador equivalente sobre cuentas (nombre y correo), con
//   la opción "Sin vincular" siempre presente.
//
// La selección SIEMPRE entrega el id interno (nunca el nombre), de modo que
// se abre exactamente la ficha o la cuenta elegida aunque haya nombres
// repetidos.
//
// Navegación: flechas arriba/abajo, Enter para elegir y Escape para cerrar
// (cmdk + Popover lo traen de serie). El ancho es fluido para celulares.

import { useMemo, useState } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ageAt } from "@/lib/age";
import {
  normalizeSearchText,
  searchAndSort,
} from "@/lib/search";
import {
  ChevronsUpDown,
  Check,
  Unlink2,
  UserRoundX,
} from "lucide-react";

// Máximo de resultados mostrados en la lista antes del aviso de refinar.
export const PICKER_LIMIT = 50;

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

// Campos del participante que usa el buscador. Compatible con lo que
// devuelve GET /api/participants (sobran campos, no faltan).
export interface PickerParticipant {
  id: string;
  internalId: string;
  fullName: string;
  identification?: string | null;
  sex?: string | null;
  birthDate: string;
}

// Campos de la cuenta que usa el buscador de cuentas vinculables.
export interface PickerUser {
  id: string;
  name: string;
  email: string;
}

interface PickerBaseProps {
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  className?: string;
}

// ---------------------------------------------------------------------------
// Trigger común: botón que muestra la selección actual o el placeholder.
// ---------------------------------------------------------------------------

function PickerTriggerButton({
  open,
  className,
  children,
  placeholder,
  ...props
}: Omit<React.ComponentProps<"button">, "children"> & {
  open: boolean;
  children?: React.ReactNode | null;
  placeholder: string;
}) {
  return (
    <Button
      {...props}
      type="button"
      variant="outline"
      role="combobox"
      aria-expanded={open}
      className={cn(
        "w-full justify-between font-normal h-auto min-h-10 py-1.5 px-3",
        !children && "text-muted-foreground",
        className
      )}
    >
      {children ?? (
        <span className="truncate text-sm">{placeholder}</span>
      )}
      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Aviso de resultados recortados ("refine la búsqueda").
// ---------------------------------------------------------------------------

function TruncatedNotice({ shown }: { shown: number }) {
  return (
    <div className="border-t border-border px-3 py-2 text-center text-[11px] leading-snug text-muted-foreground">
      Se muestran {shown} de más resultados. Refine la búsqueda para
      reducir la lista.
    </div>
  );
}

// ---------------------------------------------------------------------------
// ParticipantPicker
// ---------------------------------------------------------------------------

export interface ParticipantPickerProps extends PickerBaseProps {
  participants: PickerParticipant[];
  // Id de la ficha seleccionada (null = ninguna).
  value: string | null;
  // Entrega SIEMPRE el id de la ficha elegida (nunca el nombre).
  onSelect: (participantId: string) => void;
}

export function ParticipantPicker({
  participants,
  value,
  onSelect,
  placeholder = "Seleccione un participante",
  searchPlaceholder = "Buscar por nombre, código o cédula…",
  disabled,
  className,
}: ParticipantPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  // Ficha seleccionada, para mostrarla en el botón.
  const selected = useMemo(
    () => participants.find((p) => p.id === value) || null,
    [participants, value]
  );

  // Cuántas fichas comparten cada nombre (normalizado, sin tildes): se
  // marca en cada resultado cuando hay más de una, para distinguirlas.
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of participants) {
      const key = normalizeSearchText(p.fullName);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [participants]);

  // Filtrado + orden con las reglas institucionales, máximo PICKER_LIMIT.
  const { items, truncated } = useMemo(
    () =>
      searchAndSort(
        participants,
        query,
        (p) => [p.fullName, p.internalId, p.identification || ""],
        PICKER_LIMIT
      ),
    [participants, query]
  );

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <PickerTriggerButton
          open={open}
          disabled={disabled}
          className={className}
          placeholder={placeholder}
        >
          {selected ? (
            <span className="flex min-w-0 flex-col items-start text-left leading-tight">
              <span className="w-full truncate text-sm font-medium text-foreground">
                {selected.fullName}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {selected.internalId} ·{" "}
                {ageAt(selected.birthDate, new Date())} años
              </span>
            </span>
          ) : null}
        </PickerTriggerButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="w-[min(24rem,calc(100vw-2rem))] p-0"
      >
        <Command shouldFilter={false} className="rounded-md">
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={searchPlaceholder}
          />
          <CommandList>
            {items.length === 0 ? (
              <CommandEmpty>
                Sin resultados. Pruebe con otra parte del nombre, el código
                o la cédula.
              </CommandEmpty>
            ) : (
              <div className="p-1">
                {items.map((p) => {
                  const dupCount = nameCounts.get(
                    normalizeSearchText(p.fullName)
                  ) || 1;
                  const isSelected = p.id === value;
                  return (
                    <CommandItem
                      key={p.id}
                      value={p.id}
                      onSelect={() => {
                        onSelect(p.id);
                        setOpen(false);
                        setQuery("");
                      }}
                      className="gap-2 px-2 py-2"
                    >
                      <Check
                        className={cn(
                          "h-4 w-4 shrink-0",
                          isSelected ? "opacity-100" : "opacity-0"
                        )}
                      />
                      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 leading-tight sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                        <span className="flex min-w-0 flex-col items-start">
                          <span className="w-full truncate text-sm font-medium">
                            {p.fullName}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            {p.internalId} ·{" "}
                            {ageAt(p.birthDate, new Date())} años
                            {p.sex ? " · " + (p.sex === "MASCULINO" ? "M" : "F") : ""}
                          </span>
                        </span>
                        {dupCount > 1 && (
                          <span className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                            {dupCount} fichas con este nombre
                          </span>
                        )}
                      </span>
                    </CommandItem>
                  );
                })}
              </div>
            )}
          </CommandList>
          {truncated && <TruncatedNotice shown={items.length} />}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// UserPicker — buscador de cuentas USUARIO vinculables, con "Sin vincular".
// ---------------------------------------------------------------------------

export interface UserPickerProps extends PickerBaseProps {
  users: PickerUser[];
  // Id de la cuenta vinculada; null = sin vincular.
  value: string | null;
  // Entrega el id de la cuenta elegida o null al elegir "Sin vincular".
  onSelect: (userId: string | null) => void;
  // Texto de respaldo cuando el id actual no está en la lista (p. ej.,
  // cuenta desactivada): se conserva el vínculo, no se desvincula.
  unlistedLabel?: string;
}

export function UserPicker({
  users,
  value,
  onSelect,
  placeholder = "Sin vincular",
  searchPlaceholder = "Buscar por nombre o correo…",
  disabled,
  className,
  unlistedLabel = "Cuenta vinculada actual (no aparece en la lista)",
}: UserPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const selected = useMemo(
    () => users.find((u) => u.id === value) || null,
    [users, value]
  );

  const { items, truncated } = useMemo(
    () =>
      searchAndSort(
        users,
        query,
        (u) => [u.name, u.email],
        PICKER_LIMIT
      ),
    [users, query]
  );

  const noLink = value == null;

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <PickerTriggerButton
          open={open}
          disabled={disabled}
          className={className}
          placeholder={placeholder}
        >
          {selected ? (
            <span className="flex min-w-0 flex-col items-start text-left leading-tight">
              <span className="w-full truncate text-sm font-medium text-foreground">
                {selected.name}
              </span>
              <span className="w-full truncate text-[11px] text-muted-foreground">
                {selected.email}
              </span>
            </span>
          ) : noLink ? (
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Unlink2 className="h-4 w-4 opacity-60" />
              Sin vincular
            </span>
          ) : (
            <span className="flex items-center gap-2 text-sm">
              <UserRoundX className="h-4 w-4 opacity-60" />
              {unlistedLabel}
            </span>
          )}
        </PickerTriggerButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="w-[min(24rem,calc(100vw-2rem))] p-0"
      >
        <Command shouldFilter={false} className="rounded-md">
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={searchPlaceholder}
          />
          <CommandList>
            <div className="p-1">
              {/* "Sin vincular" siempre disponible, sin importar la
                  búsqueda: es la forma de desvincular la ficha. */}
              <CommandItem
                value="__unlink__"
                onSelect={() => {
                  onSelect(null);
                  setOpen(false);
                  setQuery("");
                }}
                className="gap-2 px-2 py-2"
              >
                <Unlink2 className="h-4 w-4 shrink-0 opacity-70" />
                <span className="flex-1 text-sm text-muted-foreground">
                  Sin vincular
                </span>
                {noLink && <Check className="h-4 w-4 opacity-100" />}
              </CommandItem>
              {items.length === 0 ? (
                <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                  Sin cuentas que coincidan con la búsqueda.
                </div>
              ) : (
                items.map((u) => {
                  const isSelected = u.id === value;
                  return (
                    <CommandItem
                      key={u.id}
                      value={u.id}
                      onSelect={() => {
                        onSelect(u.id);
                        setOpen(false);
                        setQuery("");
                      }}
                      className="gap-2 px-2 py-2"
                    >
                      <Check
                        className={cn(
                          "h-4 w-4 shrink-0",
                          isSelected ? "opacity-100" : "opacity-0"
                        )}
                      />
                      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 leading-tight">
                        <span className="w-full truncate text-sm font-medium">
                          {u.name}
                        </span>
                        <span className="w-full truncate text-[11px] text-muted-foreground">
                          {u.email}
                        </span>
                      </span>
                    </CommandItem>
                  );
                })
              )}
            </div>
          </CommandList>
          {truncated && <TruncatedNotice shown={items.length} />}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
