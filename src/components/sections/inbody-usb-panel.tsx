"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Usb,
  Loader2,
  X,
  History,
  AlertTriangle,
  CheckCircle2,
  Info,
  Send,
} from "lucide-react";
import {
  InBody230Client,
  INBODY230_USB_FILTER,
  buildMS,
  MS_ID_PATTERN,
  MS_ID_TESTED_MAX,
  decodeDP,
  decodeDR,
  toMeasurementFields,
} from "@/lib/inbody/inbody230";
import { fmt } from "./_shared";
import { ageAt, APP_TIME_ZONE } from "@/lib/age";

type DpResult = ReturnType<typeof decodeDP>;
type DrResult = ReturnType<typeof decodeDR>;
type UsbFields = ReturnType<typeof toMeasurementFields>;

/** Resultado completo que entrega el cliente del InBody 230. */
export interface InBodyUsbResult {
  dp: DpResult;
  dr: DrResult;
  receivedAt: string;
  fields: UsbFields;
}

/** Resultado de USB; dpMatchesSent solo lo trae "Enviar datos y medir". */
type UsbResult = InBodyUsbResult & { dpMatchesSent?: boolean };

const SEGMENT_LABELS: Record<string, string> = {
  rightArm: "Brazo der.",
  leftArm: "Brazo izq.",
  trunk: "Tronco",
  rightLeg: "Pierna der.",
  leftLeg: "Pierna izq.",
};

// Letras de estado de P0 (ver módulo): i/b/l = en espera, m = midiendo, r = listo.
const STATUS_TEXT: Record<string, string> = {
  i: "Esperando que el participante se suba al InBody",
  b: "Esperando que el participante se suba al InBody",
  l: "Esperando que el participante se suba al InBody",
  m: "Midiendo…",
  r: "Resultado listo, descargando…",
};

function fullYears(birthDate: string): number {
  // Helper único: años cumplidos en la zona institucional. Debe seguir
  // enviando al InBody la misma edad correcta que antes (resta de años con
  // ajuste de mes y día), ahora sin depender de la zona del navegador.
  return ageAt(birthDate, new Date());
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString("es-CR", { timeZone: APP_TIME_ZONE, dateStyle: "short", timeStyle: "short" });
}

/**
 * Panel de lectura directa del InBody 230 por USB (Web Serial, Chrome/Edge).
 * "Enviar datos y medir" envía al equipo el ID, sexo, estatura y edad de la
 * ficha (nunca el nombre ni otros datos personales). Al recibir un resultado
 * llama a onResult para que el asistente llene el estado `bia`, guarde aparte
 * los campos JSON extendidos y registre la hora de la medición del flujo usado.
 */
export function InBodyUsbPanel({
  participant,
  onResult,
}: {
  participant: {
    internalId: string;
    heightCm: number;
    sex: string;
    birthDate: string;
  };
  onResult: (r: InBodyUsbResult, measuredAt: string) => void;
}) {
  const serialSupported = typeof navigator !== "undefined" && "serial" in navigator;
  const [busy, setBusy] = useState<null | "send" | "fresh" | "last">(null);
  const [statusText, setStatusText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UsbResult | null>(null);
  const [pendingLast, setPendingLast] = useState<InBodyUsbResult | null>(null);
  const clientRef = useRef<InBody230Client | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // true cuando ya se enviaron los datos del participante al InBody en la
  // ejecución en curso (para matizar el mensaje tras cancelar).
  const msSentRef = useRef(false);

  // Cerrar siempre la conexión al desmontar el componente.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      void clientRef.current?.close().catch(() => undefined);
    };
  }, []);

  /** Puerto ya autorizado (getPorts) con VID/PID del FTDI del InBody 230,
   *  o solicitud de permiso al usuario (requestPort) si no hay ninguno. */
  async function acquirePort(): Promise<SerialPort> {
    const ports = await navigator.serial.getPorts();
    const match = ports.find((p) => {
      const info = p.getInfo();
      return (
        info.usbVendorId === INBODY230_USB_FILTER.usbVendorId &&
        info.usbProductId === INBODY230_USB_FILTER.usbProductId
      );
    });
    if (match) return match;
    return navigator.serial.requestPort({ filters: [INBODY230_USB_FILTER] });
  }

  async function run(mode: "send" | "fresh" | "last") {
    setError(null);
    setPendingLast(null);
    // "Enviar datos y medir": validar primero los datos de la ficha con la
    // misma validación del módulo (buildMS); si algo no sirve, no se conecta.
    let measure: { id: string; sex: "M" | "F"; heightCm: number; age: number } | null =
      null;
    if (mode === "send") {
      const p = {
        id: participant.internalId,
        sex: (participant.sex === "MASCULINO" ? "M" : "F") as "M" | "F",
        heightCm: participant.heightCm,
        age: fullYears(participant.birthDate),
      };
      try {
        buildMS(p);
        measure = p;
      } catch (e: any) {
        setError(e?.message || "Los datos de la ficha no son válidos para el InBody.");
        setStatusText("");
        return;
      }
    }
    setBusy(mode);
    setStatusText("Abriendo el puerto serie…");
    const ac = new AbortController();
    abortRef.current = ac;
    msSentRef.current = false;
    let seenIdleInRun = false;
    let client: InBody230Client | null = null;
    try {
      client = new InBody230Client(await acquirePort());
      clientRef.current = client;
      await client.open();
      const r =
        mode === "send"
          ? await client.measureWithParticipant({
              participant: measure!,
              onStatus: (s) => {
                if (s === "b" || s === "l") seenIdleInRun = true;
                // Tras enviar los datos, un "i" no debe tapar el mensaje de
                // confirmación del equipo.
                if (!(msSentRef.current && s === "i")) {
                  setStatusText(
                    s === "b" || s === "l"
                      ? "Pida a la persona que se suba a la plataforma descalza"
                      : s === "i" && !seenIdleInRun
                      ? "Pida a la persona que se baje y vuelva a subirse"
                      : s === "i"
                      ? "Persona en la plataforma…"
                      : s === "m"
                      ? "Midiendo… la persona debe sujetar los electrodos de mano"
                      : STATUS_TEXT[s] ?? `Estado del equipo: ${s}`
                  );
                }
              },
              onEvent: (ev) => {
                if (ev.type === "ms-sent") {
                  msSentRef.current = true;
                  setStatusText("Enviando datos al InBody…");
                } else if (ev.type === "ms-accepted") {
                  setStatusText(
                    ev.weightKg != null
                      ? `Datos confirmados por el InBody (peso en plataforma: ${ev.weightKg} kg). Midiendo…`
                      : "Datos confirmados por el InBody. Midiendo…"
                  );
                }
              },
              signal: ac.signal,
            })
          : await client.waitForResult({
              onStatus: (s) => setStatusText(STATUS_TEXT[s] ?? `Estado del equipo: ${s}`),
              signal: ac.signal,
              freshOnly: mode === "fresh",
            });
      if (mode === "last") {
        setPendingLast(r);
        setStatusText("");
      } else {
        setResult(r);
        // La medición se fecha en el momento en que CEDERSA recibió el resultado.
        onResult(r, r.receivedAt);
        setStatusText("Resultado recibido");
      }
    } catch (e: any) {
      if (ac.signal.aborted) {
        setStatusText(
          msSentRef.current
            ? "Lectura cancelada. Si el InBody ya empezó, cancele la medición en el equipo."
            : "Lectura cancelada"
        );
      } else if (e?.name === "NotFoundError") {
        // El usuario cerró el diálogo del navegador sin elegir un puerto.
        setError("No se seleccionó ningún puerto USB del InBody 230.");
        setStatusText("");
      } else {
        setError(e?.message || "Error al comunicarse con el InBody 230");
        setStatusText("");
      }
    } finally {
      // Siempre cerrar: al terminar, al cancelar y en error.
      abortRef.current = null;
      if (client) void client.close().catch(() => undefined);
      clientRef.current = null;
      setBusy(null);
    }
  }

  function cancel() {
    abortRef.current?.abort();
    void clientRef.current?.close().catch(() => undefined);
  }

  // Advertencias de consistencia (no bloquean el guardado).
  const warnings = useMemo(() => {
    const w: string[] = [];
    if (!result) return w;
    const { dp, dr } = result;
    if (dp.heightCm != null && Math.abs(dp.heightCm - participant.heightCm) > 1) {
      w.push(
        `La estatura del resultado (${fmt(dp.heightCm, 1, " cm")}) difiere más de 1 cm de la estatura de la ficha (${fmt(participant.heightCm, 1, " cm")}).`
      );
    }
    if (dp.sex === "M") {
      if (participant.sex !== "MASCULINO") {
        w.push(
          `El sexo del resultado (M) no corresponde al sexo de la ficha (${participant.sex}).`
        );
      }
    } else {
      // Solo el código "M" está confirmado en el protocolo observado.
      w.push(
        `Sexo no verificado: el equipo envió el código "${dp.sex || "—"}", que no se puede contrastar con el sexo de la ficha.`
      );
    }
    const fichaAge = fullYears(participant.birthDate);
    if (dp.age != null && dp.age !== fichaAge) {
      w.push(
        `La edad del resultado (${dp.age} años) difiere de la calculada con la fecha de nacimiento de la ficha (${fichaAge} años).`
      );
    }
    if (result.dpMatchesSent === false) {
      w.push(
        "Los datos del resultado no coinciden con los enviados (ID/sexo/estatura/edad); verifique antes de guardar."
      );
    }
    return w;
  }, [result, participant]);

  // El reloj del InBody no se usa como fecha de la medición: se registra la
  // fecha y hora de CEDERSA. Si difiere más de 5 minutos solo se informa con
  // una nota gris, nunca como advertencia.
  const clockMismatch = useMemo(() => {
    if (!result?.dr.deviceDateTime) return false;
    const t = new Date(result.dr.deviceDateTime).getTime();
    return !isNaN(t) && Math.abs(Date.now() - t) > 5 * 60 * 1000;
  }, [result]);

  // Datos que se enviarían al InBody: solo internalId, sexo, estatura y edad
  // (nunca el nombre, la identificación ni el correo).
  const internalId = participant.internalId || "";
  const idAccepted = MS_ID_PATTERN.test(internalId);
  const idOverTested = internalId.length > MS_ID_TESTED_MAX;
  const sentSex = participant.sex === "MASCULINO" ? "M" : "F";
  const sentHeightCm = Math.round(participant.heightCm);
  const sentAge = fullYears(participant.birthDate);
  const heightHasDecimals = !Number.isInteger(participant.heightCm);

  if (!serialSupported) {
    return (
      <Alert variant="destructive">
        <AlertTriangle className="w-4 h-4" />
        <AlertTitle>Este navegador no soporta Web Serial</AlertTitle>
        <AlertDescription>
          Use Chrome o Edge en escritorio para leer el InBody 230 por USB, o
          elija otro origen de datos.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Card className="border-t-4 border-t-[var(--cedersa-orange)]">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Usb className="w-4 h-4" /> InBody 230 por USB
        </CardTitle>
        <CardDescription>
          Lectura directa del equipo. Cierre LookinBody antes de conectar: el
          puerto solo puede usarlo un programa a la vez.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Datos que se enviarán al InBody */}
        <div className="rounded-md border bg-muted/30 px-3 py-2.5 space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">
            Se enviará al InBody
          </div>
          <div className="text-sm grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1">
            <div>ID: <strong>{internalId}</strong></div>
            <div>Sexo: {sentSex}</div>
            <div>
              Estatura: {participant.heightCm} cm
              {heightHasDecimals ? ` (se envía redondeada: ${sentHeightCm} cm)` : ""}
            </div>
            <div>Edad: {sentAge} años</div>
          </div>
          <div className="text-xs text-muted-foreground">
            No se envía el nombre ni ningún otro dato de la ficha.
          </div>
        </div>
        {!idAccepted && (
          <div className="flex items-center gap-2 text-sm text-destructive">
            <AlertTriangle className="w-4 h-4" />
            El ID de la ficha tiene caracteres que el InBody no acepta; use Solo
            leer o corrija el ID.
          </div>
        )}
        {idAccepted && idOverTested && (
          <div className="text-xs text-muted-foreground">
            ID de más de {MS_ID_TESTED_MAX} caracteres: no probado aún en el equipo.
          </div>
        )}

        {/* Controles */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={() => run("send")}
            disabled={busy !== null || !idAccepted}
          >
            {busy === "send" ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Send className="w-4 h-4 mr-2" />
            )}
            {busy === "send" ? "En proceso…" : "Enviar datos y medir"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => run("fresh")}
            disabled={busy !== null}
          >
            {busy === "fresh" ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Usb className="w-4 h-4 mr-2" />
            )}
            {busy === "fresh" ? "Conectando…" : "Solo leer (datos tecleados en el InBody)"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => run("last")}
            disabled={busy !== null}
          >
            {busy === "last" ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <History className="w-4 h-4 mr-2" />
            )}
            Importar el último resultado del equipo
          </Button>
          {busy !== null && (
            <Button type="button" variant="destructive" onClick={cancel}>
              <X className="w-4 h-4 mr-2" /> Cancelar
            </Button>
          )}
        </div>

        {/* Ayuda */}
        <div className="text-xs text-muted-foreground">
          Enviar datos y medir: conecte antes de que la persona se suba. CEDERSA
          envía ID, sexo, estatura y edad; no hace falta teclear nada en el
          InBody.
        </div>

        {/* Estado en vivo */}
        {busy !== null && statusText && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" />
            {statusText}
          </div>
        )}
        {busy === null && statusText && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Info className="w-4 h-4" />
            {statusText}
          </div>
        )}

        {/* Error */}
        {error && (
          <Alert variant="destructive">
            <AlertTriangle className="w-4 h-4" />
            <AlertTitle>No se pudo leer el InBody</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Confirmación para importar el último resultado del equipo */}
        {pendingLast && (
          <Alert>
            <History className="w-4 h-4" />
            <AlertTitle>¿Importar el último resultado del equipo?</AlertTitle>
            <AlertDescription className="space-y-2">
              <div className="space-y-1">
                <div className="text-base">
                  Peso: <strong>{fmt(pendingLast.dp.weightKg, 1, " kg")}</strong>
                </div>
                <div className="text-xs text-muted-foreground">
                  Fecha y hora del equipo: {fmtDateTime(pendingLast.dr.deviceDateTime)}{" "}
                  (según el reloj del InBody, que puede no estar en hora).
                </div>
                <div>
                  Verifique que corresponde al participante seleccionado antes de
                  aplicarlo.
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setResult(pendingLast);
                    // Al aplicar el último resultado, la medición se fecha en el
                    // momento de pulsar Aplicar (no con el reloj del equipo).
                    onResult(pendingLast, new Date().toISOString());
                    setPendingLast(null);
                    setStatusText("Resultado importado");
                  }}
                >
                  <CheckCircle2 className="w-4 h-4 mr-1" /> Aplicar
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPendingLast(null)}
                >
                  Descartar
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {/* Resumen visual del resultado */}
        {result && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="w-4 h-4 text-cedersa-blue" />
              <span>
                Resultado recibido del equipo ({fmtDateTime(result.receivedAt)}).
                La <strong>grasa visceral no llega por USB</strong>: anótela
                usted desde la pantalla o la hoja impresa del InBody en el
                campo Grasa visceral.
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {/* Composición corporal */}
              <div className="rounded-md border overflow-hidden">
                <table className="w-full text-sm">
                  <tbody>
                    <SumRow label="Agua total (L)" value={fmt(result.dr.tbwL, 1)} />
                    <SumRow label="Proteína (kg)" value={fmt(result.dr.proteinKg, 1)} />
                    <SumRow label="Minerales (kg)" value={fmt(result.dr.mineralKg, 1)} />
                    <SumRow label="Grasa (kg)" value={fmt(result.dr.bodyFatMassKg, 1)} />
                    <SumRow label="MLG (kg)" value={fmt(result.dr.ffmKg, 1)} />
                    <SumRow label="MME (kg)" value={fmt(result.dr.smmKg, 1)} />
                    <SumRow label="IMC" value={fmt(result.dr.bmi, 1)} />
                    <SumRow label="% grasa" value={fmt(result.dr.pbf, 1)} />
                    <SumRow label="Metabolismo basal (kcal)" value={fmt(result.dr.bmrKcal, 0)} />
                  </tbody>
                </table>
              </div>
              {/* Por segmento */}
              <div className="rounded-md border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-muted/50 text-[11px] text-muted-foreground">
                      <th className="text-left font-medium px-2 py-1.5">Segmento</th>
                      <th className="text-right font-medium px-2 py-1.5">Magra (kg)</th>
                      <th className="text-right font-medium px-2 py-1.5">Grasa (kg)</th>
                      <th className="text-right font-medium px-2 py-1.5">Z 20 kHz</th>
                      <th className="text-right font-medium px-2 py-1.5">Z 100 kHz</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.keys(SEGMENT_LABELS).map((k) => (
                      <tr key={k} className="border-t">
                        <td className="px-2 py-1.5">{SEGMENT_LABELS[k]}</td>
                        <td className="text-right px-2 py-1.5 tabular-nums">
                          {fmt(result.dr.segmental.leanKg[k], 1)}
                        </td>
                        <td className="text-right px-2 py-1.5 tabular-nums">
                          {fmt(result.dr.segmental.fatKg[k], 1)}
                        </td>
                        <td className="text-right px-2 py-1.5 tabular-nums">
                          {fmt(result.dr.impedance["20"][k], 0)}
                        </td>
                        <td className="text-right px-2 py-1.5 tabular-nums">
                          {fmt(result.dr.impedance["100"][k], 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Advertencias de consistencia (el reloj va en una nota aparte) */}
            {warnings.length > 0 ? (
              <Alert className="border-amber-500/50 bg-amber-500/10 text-amber-900 dark:text-amber-200 [&>svg]:text-amber-600">
                <AlertTriangle className="w-4 h-4" />
                <AlertTitle>Verifique antes de guardar</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc pl-4 space-y-1">
                    {warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <CheckCircle2 className="w-4 h-4 text-cedersa-blue" />
                Estatura, sexo y edad coinciden con la ficha.
              </div>
            )}

            {/* Nota informativa: el reloj del InBody no se usa como fecha */}
            {clockMismatch && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Info className="w-4 h-4" />
                El reloj del InBody no coincide con el de CEDERSA; se registra la
                fecha y hora de CEDERSA.
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SumRow({ label, value }: { label: string; value: string }) {
  return (
    <tr className="border-t first:border-t-0">
      <td className="px-2 py-1.5 text-muted-foreground">{label}</td>
      <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{value}</td>
    </tr>
  );
}
