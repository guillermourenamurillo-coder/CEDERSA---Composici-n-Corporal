"use client";

import { useState, useEffect, useMemo, useRef, type Ref } from "react";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { useApiQuery } from "@/hooks/use-api-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { toast } from "sonner";
import {
  ClipboardPlus,
  ArrowRight,
  ArrowLeft,
  Check,
  Cpu,
  Calculator,
  Info,
  Loader2,
  Save,
  FlaskConical,
  FileDown,
  Usb,
  AlertTriangle,
  ChevronDown,
} from "lucide-react";
import { useAppStore } from "@/stores/app-store";
import { AccessRestricted } from "@/components/access-restricted";
import { ageAt, appDayStartUtc, appDateParts } from "@/lib/age";
import { ParticipantPicker } from "@/components/participant-picker";
import {
  missingReportFields,
  reportGapsWarning,
  profileForDevice,
  GENERIC_RXC_PROFILE,
  type ReportField,
} from "@/lib/report/device-profiles";
import { QualityBadge, InBodyBadge, CalculatedBadge, fmt } from "./_shared";
import { InBodyUsbPanel, type InBodyUsbResult } from "./inbody-usb-panel";
import { SendEmailButton } from "@/components/send-email-button";
import { ClipboardCheck } from "lucide-react";

interface Participant {
  id: string;
  internalId: string;
  fullName: string;
  sex: string;
  birthDate: string;
  heightCm: number;
  populationCategory: string | null;
  isAthlete: boolean;
  // Correo de contacto de la ficha (destinatario del reporte por correo).
  email: string | null;
  // Estado efectivo de consentimientos de la ficha (ficha + cuenta vinculada).
  consentState?: {
    servicio: { granted: boolean } | null;
    investigacion: { granted: boolean } | null;
    correo: { granted: boolean } | null;
  } | null;
}

// Borrador de evaluación pendiente de consentimiento (tanda 9).
interface DraftSummary {
  id: string;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  participant: { id: string; internalId: string; fullName: string };
  serviceConsentGranted: boolean;
}

// Estado del formulario que se guarda en un borrador (versión 1).
interface DraftFormState {
  v: 1;
  participantId: string;
  deviceId: string;
  otroFabricante: string;
  otroModelo: string;
  dataOrigin: string;
  isHistoricalFlag: boolean;
  histDate: string;
  histTime: string;
  checklist: Record<string, boolean>;
  qualityNotes: string;
  bia: Record<string, string>;
  equationId: string;
  usbExtras: {
    inbodySegmentalLean: string | null;
    multiFreqData: string | null;
    inbodyRawJson: string | null;
  } | null;
  usbMeasuredAt: string | null;
  // Momento en que se digitó la evaluación (ISO).
  capturedAt: string;
}

interface Device {
  id: string;
  manufacturer: string;
  model: string;
  serialNumber: string | null;
  biaType: string;
  // Frecuencias del equipo separadas por coma ("50" o "1,5,50,250,500").
  frequenciesKHz: string | null;
}

interface Equation {
  id: string;
  name: string;
  authors: string;
  year: number;
  formula: string;
  population: string;
  see: number | null;
  outputVariable: string;
  variablesRequired: string;
  limitations: string | null;
}

interface ExcludedEquation {
  id: string;
  name: string;
  authors: string;
  year: number;
  reason: string; // sexo | edad | variables | frecuencia
  frequencyKHz?: number | null;
  detail?: string | null;
}

interface SelectionResult {
  recommended: Equation | null;
  alternatives: Equation[];
  matchLevel: string;
  reason: string;
  excluded?: ExcludedEquation[];
}

const STEPS = [
  "Participante",
  "Dispositivo y origen",
  "Condiciones",
  "Bioimpedancia",
  "Resultados",
  "Interpretación",
  "Guardar",
];

// Opción «Otro» del selector de dispositivo (tanda 7): el equipo con que se
// midió no está registrado y se ingresa a mano (fabricante y modelo).
const OTRO_DEVICE = "__otro__";

const CHECKLIST_FIELDS = [
  { key: "hydrated", label: "Hidratado adecuadamente", bad: false },
  { key: "recentExercise", label: "Ejercicio intenso en las últimas 4 horas", bad: true },
  { key: "recentFood", label: "Consumió alimentos en las últimas 4 horas", bad: true },
  { key: "recentAlcohol", label: "Consumió alcohol en las últimas 24 horas", bad: true },
  { key: "voidedBladder", label: "Vejiga vaciada antes de medir", bad: false },
  { key: "edema", label: "Presenta edema o retención de líquidos", bad: true },
  { key: "removedMetal", label: "Retiró objetos metálicos", bad: false },
  { key: "correctPosture", label: "Postura correcta (decúbito supino / bipedestación)", bad: false },
  { key: "followedProtocol", label: "Se siguió el protocolo del dispositivo", bad: false },
  { key: "similarToPrior", label: "Condiciones similares a evaluaciones previas", bad: false },
] as const;

export function NuevaEvaluacionSection() {
  const { data: session } = useSession();
  const role = (session?.user as any)?.role as string | undefined;

  // Guardia de rol: solo ADMIN y EVALUADOR registran evaluaciones.
  // INVESTIGADOR es un rol de datos anónimos y no accede a fichas ni
  // evaluaciones identificables.
  if (role && !["ADMIN", "EVALUADOR"].includes(role)) {
    return <AccessRestricted required={["ADMIN", "EVALUADOR"]} />;
  }

  return <NuevaEvaluacionInner />;
}

function NuevaEvaluacionInner() {
  const { selectedParticipantId, selectParticipant, setSection, viewEvolutionFor } = useAppStore();
  // Invalida la lista de dispositivos tras registrar un equipo «Otro» (tanda 7).
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [participantId, setParticipantId] = useState<string>(selectedParticipantId || "");
  const [deviceId, setDeviceId] = useState<string>("");
  // Opción «Otro» del selector de dispositivo (tanda 7): fabricante y
  // modelo del equipo con que se midió cuando no está registrado. Se
  // busca o crea al guardar la evaluación, sin duplicar.
  const [otroFabricante, setOtroFabricante] = useState("");
  const [otroModelo, setOtroModelo] = useState("");
  const [dataOrigin, setDataOrigin] = useState<string>("MANUAL");
  // Evaluación anterior digitada de una hoja vieja (tanda 8): solo con
  // ingreso manual. Lleva su fecha real (y hora, opcional) y queda con
  // procedencia HISTORICO_MANUAL, para no mezclarla en investigación con las
  // evaluaciones en vivo.
  const [isHistoricalFlag, setIsHistoricalFlag] = useState(false);
  const [histDate, setHistDate] = useState(""); // AAAA-MM-DD
  const [histTime, setHistTime] = useState(""); // HH:MM (vacío = 12:00)
  // Descarga del PDF del reporte en la pantalla final.
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  // Muestra el selector de dispositivo aun cuando haya selección automática.
  const [showDeviceSelect, setShowDeviceSelect] = useState(false);
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [qualityNotes, setQualityNotes] = useState("");
  const [bia, setBia] = useState({
    weightKg: "",
    heightCm: "",
    resistanceR: "",
    reactanceXc: "",
    impedanceZ: "",
    phaseAngleDeg: "",
    // Frecuencia de la medición: se llena solo cuando el dispositivo elegido
    // mide a una única frecuencia; vacía = desconocida (el selector advierte
    // cuándo conviene verificarla).
    frequencyKHz: "",
    inbodyMuscleMass: "",
    inbodyFatMass: "",
    inbodyFatPercent: "",
    inbodyVisceralFat: "",
    inbodyTBW: "",
    inbodyECW: "",
    inbodyICW: "",
  });
  const [equationId, setEquationId] = useState<string>("");
  // equationId vigente para las respuestas asincrónicas del selector: el
  // efecto que dispara fetchSelection no depende de equationId, así que el
  // cierre capturaría un valor viejo.
  const equationIdRef = useRef(equationId);
  useEffect(() => {
    equationIdRef.current = equationId;
  }, [equationId]);
  // Frecuencia editada a mano por el evaluador: una vez editada, los cambios
  // de dispositivo ya no la sobreescriben.
  const frequencyEditedRef = useRef(false);
  const [selection, setSelection] = useState<SelectionResult | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  // Borrador (tanda 9): sin consentimiento de servicio vigente la evaluación
  // no se guarda; lo digitado queda como borrador en el servidor. draftId es
  // el borrador en uso (nuevo o retomado); draftSaved muestra el aviso de
  // "borrador guardado"; draftMeasuredAt conserva el momento en que se
  // digitó (para que una evaluación en vivo retomada otro día no quede con
  // la fecha del día en que se guarda).
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftSaved, setDraftSaved] = useState(false);
  const [draftMeasuredAt, setDraftMeasuredAt] = useState<string | null>(null);
  const [resumingDraftId, setResumingDraftId] = useState<string | null>(null);
  // Guardado en curso: deshabilita "Guardar evaluación" (y cualquier
  // "Siguiente") mientras dura la petición, para impedir el doble guardado.
  const [saving, setSaving] = useState(false);
  // Campos JSON extendidos que entrega el panel USB (se guardan aparte del resto de `bia`).
  const [usbExtras, setUsbExtras] = useState<{
    inbodySegmentalLean: string | null;
    multiFreqData: string | null;
    inbodyRawJson: string | null;
  } | null>(null);
  // Hora de la medición cuando el resultado llegó por USB: el momento en que
  // CEDERSA recibió el resultado (o en que se pulsó Aplicar, en la importación
  // del último resultado). Nunca se usa el reloj del InBody.
  const [usbMeasuredAt, setUsbMeasuredAt] = useState<string | null>(null);
  // Confirmación al guardar por USB sin grasa visceral: el InBody 230 no la
  // envía y se anota a mano. Con otros orígenes o el campo lleno, directo.
  const [confirmSkipVisceral, setConfirmSkipVisceral] = useState(false);
  // Referencia al campo Grasa visceral (paso Bioimpedancia) para el foco.
  const visceralFatRef = useRef<HTMLInputElement>(null);

  // Web Serial solo está disponible en Chrome/Edge (y en contexto seguro).
  const serialSupported =
    typeof navigator !== "undefined" && "serial" in navigator;

  const { data: participants } = useApiQuery<Participant[]>("/api/participants");
  const { data: devices, isLoading: devicesLoading } =
    useApiQuery<Device[]>("/api/devices");
  const { data: equations } = useApiQuery<Equation[]>("/api/equations");

  const participantsArr = Array.isArray(participants) ? participants : [];
  const devicesArr = Array.isArray(devices) ? devices : [];
  const equationsArr = Array.isArray(equations) ? equations : [];

  // Dispositivos InBody 230: fabricante InBody y modelo que contenga "230",
  // sin distinguir mayúsculas. Son los equipos válidos para la lectura por USB.
  const inbody230Devices = useMemo(
    () =>
      devicesArr.filter(
        (d) =>
          d.manufacturer.toLowerCase().includes("inbody") &&
          d.model.toLowerCase().includes("230")
      ),
    [devicesArr]
  );

  const participant = useMemo(
    () => participantsArr.find((p) => p.id === participantId) || null,
    [participantsArr, participantId]
  );

  // Ficha sin consentimiento de servicio vigente (ficha en papel o cuenta
  // vinculada, Ley 8968). Desde la tanda 9 el servidor NO guarda la
  // evaluación (403): el botón final guarda lo digitado como borrador.
  const serviceConsentMissing =
    !!participant && !(participant.consentState?.servicio?.granted ?? false);

  // Borradores pendientes (tanda 9): se listan en el paso Participante.
  // Se vuelve a leer al entrar: el consentimiento pudo registrarse recién.
  const { data: drafts, refetch: refetchDrafts } = useApiQuery<DraftSummary[]>(
    "/api/measurements/drafts",
    { refetchOnMount: "always" }
  );
  const draftsArr = Array.isArray(drafts) ? drafts : [];

  useEffect(() => {
    if (participantId) selectParticipant(participantId);
  }, [participantId, selectParticipant]);

  // Selección automática del dispositivo según el origen de los datos:
  // con USB se usa el InBody 230 registrado; con otros orígenes, si solo
  // hay un dispositivo, se preselecciona. Al cambiar el origen se
  // recalcula y se limpia el deviceId que ya no corresponda (la opción
  // «Otro» se conserva: no es un id de la lista, pero es válida).
  useEffect(() => {
    setDeviceId((cur) => {
      if (dataOrigin === "USB") {
        if (inbody230Devices.length === 1) return inbody230Devices[0].id;
        return inbody230Devices.some((d) => d.id === cur) ? cur : "";
      }
      if (devicesArr.length === 1) return devicesArr[0].id;
      return !cur || cur === OTRO_DEVICE || devicesArr.some((d) => d.id === cur) ? cur : "";
    });
    setShowDeviceSelect(false);
    // deviceId entra en las dependencias para que el reinicio del formulario
    // ("Nueva evaluación", que deja el selector vacío) vuelva a preseleccionar
    // el dispositivo único. La función es idempotente: no hay bucle.
  }, [dataOrigin, devices, deviceId]);

  // Frecuencia de la medición a partir del dispositivo elegido: si el equipo
  // mide a una sola frecuencia, el campo se llena con ella; si es
  // multifrecuencia o no reporta frecuencias, queda vacío (el selector ya
  // advierte "Verifique que R y Xc se midieron a X kHz"). Solo se
  // sobreescribe si el evaluador no la editó a mano.
  useEffect(() => {
    if (frequencyEditedRef.current) return;
    const chosen = devicesArr.find((d) => d.id === deviceId);
    setBia((b) => ({ ...b, frequencyKHz: deviceFrequencyKHz(chosen?.frequenciesKHz) }));
  }, [deviceId, devices]);

  // Calcular calidad en base al checklist
  const qualityScore = useMemo(() => {
    const badFlags = ["recentExercise", "recentFood", "recentAlcohol", "edema"];
    const requiredGood = ["hydrated", "removedMetal", "correctPosture", "followedProtocol"];
    let bad = 0;
    let good = 0;
    for (const f of CHECKLIST_FIELDS) {
      const val = checklist[f.key];
      if (val === undefined) continue;
      if (f.bad && val) bad++;
      if (!f.bad && val) good++;
    }
    if (bad >= 2 || (bad >= 1 && good < 3)) return "ROJO";
    if (bad === 1 || good < 3) return "AMARILLO";
    if (good >= 4) return "VERDE";
    return "AMARILLO";
  }, [checklist]);

  // Evaluación anterior: instante de la medición (fecha y hora de Costa
  // Rica) y el motivo por el que aún no es válida, si lo hay.
  const isHistorical = dataOrigin === "MANUAL" && isHistoricalFlag;
  const historicalMeasuredAt = useMemo(() => {
    if (!isHistorical) return null;
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(histDate);
    if (!d) return null;
    const t = /^(\d{2}):(\d{2})$/.exec(histTime);
    const minutes = t ? Number(t[1]) * 60 + Number(t[2]) : 12 * 60;
    const start = appDayStartUtc(Number(d[1]), Number(d[2]), Number(d[3]));
    return new Date(start.getTime() + minutes * 60000);
  }, [isHistorical, histDate, histTime]);
  const historicalError = useMemo(() => {
    if (!isHistorical) return null;
    if (!historicalMeasuredAt) return "Indique la fecha de la evaluación.";
    if (historicalMeasuredAt.getTime() > Date.now()) return "La fecha no puede ser futura.";
    if (participant && historicalMeasuredAt.getTime() < new Date(participant.birthDate).getTime()) {
      return "La fecha es anterior a la fecha de nacimiento de la ficha.";
    }
    return null;
  }, [isHistorical, historicalMeasuredAt, participant]);
  const todayCr = (() => {
    const t = appDateParts(new Date());
    return `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
  })();

  // Seleccionar ecuación automáticamente cuando hay participante + variables.
  // Edad exacta (años cumplidos en zona institucional, helper único), en la
  // fecha de la medición: hoy o la de la evaluación anterior.
  const age = participant ? ageAt(participant.birthDate, historicalMeasuredAt ?? new Date()) : 0;

  const variablesAvailable = useMemo(() => {
    const v: string[] = [];
    if (bia.heightCm || participant?.heightCm) v.push("height");
    if (bia.weightKg) v.push("weight");
    if (bia.resistanceR) v.push("R");
    if (bia.reactanceXc) v.push("Xc");
    if (age) v.push("age");
    v.push("sexCode");
    return v;
  }, [bia, participant, age]);

  async function fetchSelection() {
    if (!participant || variablesAvailable.length < 3) return;
    // Tipo de BIA del dispositivo elegido (p. ej. MFBIA) y frecuencia de la
    // medición en kHz: el campo Frecuencia del paso Bioimpedancia; vacío → null.
    const chosenDevice = devicesArr.find((d) => d.id === deviceId);
    const freqKHz = Number(bia.frequencyKHz);
    try {
      const r = await fetch("/api/equations/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sex: participant.sex,
          age,
          isAthlete: participant.isAthlete,
          populationCategory: participant.populationCategory,
          deviceType: chosenDevice?.biaType ?? null,
          frequencyKHz:
            bia.frequencyKHz.trim() !== "" && Number.isFinite(freqKHz) ? freqKHz : null,
          variablesAvailable,
        }),
      });
      if (r.ok) {
        const s: SelectionResult = await r.json();
        setSelection(s);
        // Si la ecuación elegida quedó descartada al cambiar la frecuencia,
        // el participante, el dispositivo o las variables, se reemplaza por
        // la recomendada — o queda sin ecuación — avisando por toast. Si
        // sigue siendo compatible (aunque no sea la recomendada, p. ej.
        // elegida a mano), se mantiene tal cual.
        const excludedPick = s.excluded?.find((x) => x.id === equationIdRef.current);
        if (excludedPick) {
          const motivo =
            motivoExclusion(excludedPick.reason) +
            (excludedPick.detail ? ` (${excludedPick.detail})` : "");
          if (s.recommended) {
            setEquationId(s.recommended.id);
            toast.warning(
              `La ecuación elegida se descartó (${motivo}). Se seleccionó: ${s.recommended.name}`
            );
          } else {
            setEquationId("");
            toast.warning(`La ecuación elegida se descartó (${motivo}). Queda sin ecuación.`);
          }
        } else if (s.recommended && !equationIdRef.current) {
          setEquationId(s.recommended.id);
        }
      }
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    const t = setTimeout(fetchSelection, 300);
    return () => clearTimeout(t);
    // La selección se repite al cambiar participante, variables, frecuencia
    // o dispositivo (el biaType participa en la recomendación).
  }, [participantId, variablesAvailable.join(","), bia.frequencyKHz, deviceId]);

  // Calcular el preview en el cliente (paridad con el backend)
  const computed = useMemo(() => {
    if (!participant) return null;
    const heightCm = bia.heightCm ? Number(bia.heightCm) : participant.heightCm;
    const R = bia.resistanceR ? Number(bia.resistanceR) : null;
    const Xc = bia.reactanceXc ? Number(bia.reactanceXc) : null;
    const weightKg = bia.weightKg ? Number(bia.weightKg) : null;
    const heightM = heightCm / 100;
    const ri = R ? (heightCm * heightCm) / R : null;
    const pa = R && Xc ? (Math.atan(Xc / R) * 180) / Math.PI : null;
    return { heightCm, R, Xc, weightKg, heightM, ri, pa };
  }, [participant, bia]);

  // Al recibir un resultado del InBody 230 por USB: llenar `bia` con los campos
  // del equipo (como texto) y guardar aparte los JSON extendidos. La grasa
  // visceral no llega por USB: el evaluador la copia de la pantalla del InBody.
  // También se conserva la hora de la medición que entrega el panel (recepción
  // del resultado o pulsación de Aplicar).
  function handleUsbResult(r: InBodyUsbResult, measuredAt: string) {
    const f = r.fields;
    setBia((b) => ({
      ...b,
      weightKg: f.weightKg != null ? String(f.weightKg) : b.weightKg,
      heightCm: f.heightCm != null ? String(f.heightCm) : b.heightCm,
      inbodyMuscleMass: f.inbodyMuscleMass != null ? String(f.inbodyMuscleMass) : "",
      inbodyFatMass: f.inbodyFatMass != null ? String(f.inbodyFatMass) : "",
      inbodyFatPercent: f.inbodyFatPercent != null ? String(f.inbodyFatPercent) : "",
      inbodyVisceralFat: "",
      inbodyTBW: f.inbodyTBW != null ? String(f.inbodyTBW) : "",
      inbodyECW: f.inbodyECW != null ? String(f.inbodyECW) : "",
      inbodyICW: f.inbodyICW != null ? String(f.inbodyICW) : "",
    }));
    setUsbExtras({
      inbodySegmentalLean: r.fields.inbodySegmentalLean ?? null,
      multiFreqData: r.fields.multiFreqData ?? null,
      inbodyRawJson: r.fields.inbodyRawJson ?? null,
    });
    setUsbMeasuredAt(measuredAt);
  }

  // Aviso para el personal en la pantalla final: campos que el perfil del
  // equipo espera para el reporte PDF y esta medición no trae. El reporte
  // saldrá sin ellos (nunca inventa); el personal puede anotarlos o
  // importarlos y volver a generar (src/lib/report/device-profiles.ts).
  const reportGapsText = useMemo(() => {
    const dev = devicesArr.find((d) => d.id === deviceId);
    if (!dev) return null;
    const toNum = (v: string | undefined) => {
      const t = (v ?? "").toString().trim();
      if (t === "") return null;
      const n = Number(t);
      return Number.isFinite(n) ? n : null;
    };
    const missing = missingReportFields(
      {
        weightKg: toNum(bia.weightKg),
        resistanceR: toNum(bia.resistanceR),
        reactanceXc: toNum(bia.reactanceXc),
        phaseAngleDeg: toNum(bia.phaseAngleDeg),
        calcPhaseAngle: computed?.pa ?? null,
        inbodyMuscleMass: toNum(bia.inbodyMuscleMass),
        inbodyFatMass: toNum(bia.inbodyFatMass),
        inbodyFatPercent: toNum(bia.inbodyFatPercent),
        inbodyVisceralFat: toNum(bia.inbodyVisceralFat),
        inbodyTBW: toNum(bia.inbodyTBW),
        inbodyRawJson: usbExtras?.inbodyRawJson ?? null,
        equationId: equationId || null,
      },
      { manufacturer: dev.manufacturer, model: dev.model }
    );
    return reportGapsWarning(missing);
  }, [devicesArr, deviceId, bia, usbExtras, equationId, computed]);

  // Perfil del equipo elegido (tanda 7): qué campos imprime la hoja de ese
  // equipo. Mismo perfil que usa el reporte PDF (device-profiles.ts): p.
  // ej. el InBody 230 imprime composición e impedancias segmentarias
  // (20 y 100 kHz), no R/Xc ni ángulo de fase globales. Con «Otro» se
  // usa el perfil genérico de R/Xc.
  const stepDeviceProfile = useMemo(() => {
    if (deviceId === OTRO_DEVICE) return GENERIC_RXC_PROFILE;
    const dev = devicesArr.find((d) => d.id === deviceId);
    return dev ? profileForDevice(dev) : GENERIC_RXC_PROFILE;
  }, [deviceId, devicesArr]);
  const profileHas = (field: ReportField) =>
    stepDeviceProfile.expected.some((e) => e.field === field);

  // Descarga del reporte PDF de la evaluación recién guardada: usa el id de
  // la medición guardada (nunca el nombre) y el nombre de archivo que fija el
  // servidor (CEDERSA_<código interno>_<fecha>.pdf).
  async function downloadSavedPdf() {
    if (!savedId) return;
    setDownloadingPdf(true);
    try {
      const r = await fetch(`/api/reports/${savedId}/generate-pdf`, {
        method: "POST",
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Error al generar el PDF");
      }
      const blob = await r.blob();
      const cd = r.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="?([^";]+)"?/);
      const fileName =
        m?.[1] || `CEDERSA_${participant?.internalId || "evaluacion"}.pdf`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("Reporte PDF descargado");
    } catch (e: any) {
      toast.error(e.message || "Error inesperado");
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function save() {
    // Doble guardado: si ya se guardó (o hay un guardado en curso), esta
    // función no hace nada. La pantalla final solo se alcanza una vez y el
    // botón queda deshabilitado; esto cubre además rellamadas accidentales
    // (p. ej. doble clic antes del repintado o Enter en el diálogo). El
    // dispositivo se valida en el paso 1 (id real u opción «Otro» completa).
    if (savedId || saving) return;
    if (!participant) {
      toast.error("Faltan datos obligatorios");
      return;
    }
    // Sin consentimiento de servicio vigente (tanda 9): el servidor no
    // guarda la evaluación; lo digitado se guarda como borrador.
    if (serviceConsentMissing) {
      await saveDraft();
      return;
    }
    try {
      setSaving(true);
      // Dispositivo «Otro»: buscar o crear el equipo antes de guardar
      // (sin duplicar si ya existe uno igual) y usar su id.
      let deviceToUse = deviceId;
      if (deviceId === OTRO_DEVICE) {
        const dev = await fetch("/api/devices/find-or-create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            manufacturer: otroFabricante.trim(),
            model: otroModelo.trim(),
          }),
        });
        const d = await dev.json().catch(() => ({}));
        if (!dev.ok) throw new Error(d.error || "No se pudo registrar el dispositivo");
        deviceToUse = d.id;
        // El equipo queda en la lista para la próxima evaluación.
        queryClient.invalidateQueries({ queryKey: ["/api/devices"] });
      }
      const body: any = {
        participantId,
        deviceId: deviceToUse,
        // Fecha de la medición: por USB se registra cuándo CEDERSA recibió el
        // resultado (o cuándo se pulsó Aplicar), nunca la hora de guardar ni el
        // reloj del InBody (que se conserva sin cambios en inbodyRawJson).
        measuredAt:
          dataOrigin === "USB" && usbMeasuredAt
            ? usbMeasuredAt
            : isHistorical && historicalMeasuredAt
              ? historicalMeasuredAt.toISOString()
              : // Retomada de un borrador: el momento en que se digitó.
                draftMeasuredAt ?? new Date().toISOString(),
        // Procedencia: evaluación anterior digitada → HISTORICO_MANUAL; en
        // los demás casos la deduce el servidor (USB / manual en vivo).
        ...(isHistorical ? { provenance: "HISTORICO_MANUAL" } : {}),
        ...Object.fromEntries(
          Object.entries(bia).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])
        ),
        // El InBody 230 por USB mide a 20 y 100 kHz (impedancias segmentarias);
        // no hay una frecuencia única de cuerpo entero que reportar: se guarda
        // null y el reporte muestra las frecuencias del dispositivo.
        ...(dataOrigin === "USB" ? { frequencyKHz: null } : {}),
        heightCm: computed?.heightCm,
        dataOrigin,
        // Campos extendidos que solo entrega la lectura directa por USB.
        ...(dataOrigin === "USB" && usbExtras
          ? {
              inbodySegmentalLean: usbExtras.inbodySegmentalLean,
              multiFreqData: usbExtras.multiFreqData,
              inbodyRawJson: usbExtras.inbodyRawJson,
            }
          : {}),
        equationId: equationId || null,
        qualityScore,
        qualityNotes,
        conditions: {
          ...Object.fromEntries(Object.entries(checklist)),
          notes: qualityNotes || null,
        },
        // Borrador retomado: el servidor lo elimina al guardar la evaluación.
        ...(draftId ? { draftId } : {}),
      };
      const r = await fetch("/api/measurements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        // El servidor detectó que falta el consentimiento de servicio (p. ej.
        // se retiró mientras se digitaba): se guarda como borrador.
        if (r.status === 403 && err.code === "SERVICE_CONSENT_MISSING") {
          toast.error(err.error);
          setSaving(false);
          await saveDraft();
          return;
        }
        throw new Error(err.error || "Error al guardar");
      }
      const saved = await r.json();
      if (draftId) {
        setDraftId(null);
        refetchDrafts();
      }
      setSavedId(saved.id);
      setPreview(saved);
      // Pantalla final: tras guardar se muestra "Evaluación registrada" con
      // el botón de descarga del reporte, el de envío por correo y el aviso
      // de campos faltantes.
      setStep(6);
      toast.success("Evaluación guardada con trazabilidad");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }

  // Guarda lo digitado como borrador (tanda 9). Si ya hay un borrador en uso
  // (nuevo o retomado), lo actualiza en vez de crear otro.
  async function saveDraft() {
    if (!participant) return;
    const formState: DraftFormState = {
      v: 1,
      participantId,
      deviceId,
      otroFabricante,
      otroModelo,
      dataOrigin,
      isHistoricalFlag,
      histDate,
      histTime,
      checklist,
      qualityNotes,
      bia,
      equationId,
      usbExtras,
      usbMeasuredAt,
      capturedAt: draftMeasuredAt ?? new Date().toISOString(),
    };
    try {
      setSaving(true);
      const r = await fetch("/api/measurements/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ participantId, formState, ...(draftId ? { draftId } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo guardar el borrador");
      setDraftId(d.id);
      setDraftMeasuredAt(formState.capturedAt);
      setDraftSaved(true);
      refetchDrafts();
      toast.success("Borrador guardado: no se perdió lo digitado");
    } catch (e: any) {
      toast.error(e.message || "No se pudo guardar el borrador");
    } finally {
      setSaving(false);
    }
  }

  // Retoma un borrador: carga el formulario completo y abre el paso
  // Resultados para revisar, completar y guardar.
  async function resumeDraft(id: string) {
    try {
      setResumingDraftId(id);
      const r = await fetch(`/api/measurements/drafts/${id}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "No se pudo abrir el borrador");
      const f = d.formState as DraftFormState;
      // El consentimiento pudo registrarse hace poco en Participantes: se
      // vuelve a leer el estado de las fichas.
      queryClient.invalidateQueries({ queryKey: ["/api/participants"] });
      resetForm();
      // La frecuencia guardada no se reemplaza por la del dispositivo.
      frequencyEditedRef.current = true;
      setParticipantId(f.participantId);
      // resetForm() vació la persona elegida en el resto de la app; si el
      // borrador es de la misma ficha que ya estaba, participantId no cambia y
      // el efecto no la vuelve a fijar: se fija aquí (tanda 10).
      selectParticipant(f.participantId);
      setDataOrigin(f.dataOrigin || "MANUAL");
      setDeviceId(f.deviceId || "");
      setOtroFabricante(f.otroFabricante || "");
      setOtroModelo(f.otroModelo || "");
      setIsHistoricalFlag(!!f.isHistoricalFlag);
      setHistDate(f.histDate || "");
      setHistTime(f.histTime || "");
      setChecklist(f.checklist || {});
      setQualityNotes(f.qualityNotes || "");
      setBia((b) => ({ ...b, ...(f.bia || {}) }));
      setEquationId(f.equationId || "");
      setUsbExtras(f.usbExtras ?? null);
      setUsbMeasuredAt(f.usbMeasuredAt ?? null);
      setDraftMeasuredAt(f.capturedAt || null);
      setDraftId(id);
      setStep(4);
      toast.success("Borrador cargado: revise los resultados y guarde la evaluación");
    } catch (e: any) {
      toast.error(e.message || "No se pudo abrir el borrador");
    } finally {
      setResumingDraftId(null);
    }
  }

  async function discardDraft(id: string, label: string) {
    if (!window.confirm(`¿Descartar el borrador de ${label}? Lo digitado se perderá.`)) return;
    const r = await fetch(`/api/measurements/drafts/${id}`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      toast.error(d.error || "No se pudo descartar el borrador");
      return;
    }
    if (draftId === id) setDraftId(null);
    refetchDrafts();
    toast.success("Borrador descartado");
  }

  // Reinicia el formulario completo para una evaluación nueva: participa-
  // cipante, dispositivo, condiciones, bioimpedancia, ecuación y pantalla
  // final. Lo llama el botón "Nueva evaluación" de la pantalla final (ahí ya
  // no se puede guardar dos veces: Anterior está oculto y save() es no-op).
  function resetForm() {
    setStep(0);
    setParticipantId("");
    selectParticipant(null);
    setDeviceId("");
    setDataOrigin("MANUAL");
    setIsHistoricalFlag(false);
    setHistDate("");
    setHistTime("");
    setChecklist({});
    setQualityNotes("");
    setOtroFabricante("");
    setOtroModelo("");
    setBia({
      weightKg: "",
      heightCm: "",
      resistanceR: "",
      reactanceXc: "",
      impedanceZ: "",
      phaseAngleDeg: "",
      frequencyKHz: "",
      inbodyMuscleMass: "",
      inbodyFatMass: "",
      inbodyFatPercent: "",
      inbodyVisceralFat: "",
      inbodyTBW: "",
      inbodyECW: "",
      inbodyICW: "",
    });
    setEquationId("");
    setSelection(null);
    setPreview(null);
    setSavedId(null);
    setUsbExtras(null);
    setUsbMeasuredAt(null);
    setConfirmSkipVisceral(false);
    setDraftId(null);
    setDraftSaved(false);
    setDraftMeasuredAt(null);
    frequencyEditedRef.current = false;
    refetchDrafts();
  }

  // Guardar evaluación: por USB con la grasa visceral vacía se pide
  // confirmación antes de guardar; en cualquier otro caso, igual que hoy.
  function attemptSave() {
    if (savedId || saving) return;
    if (dataOrigin === "USB" && bia.inbodyVisceralFat.trim() === "") {
      setConfirmSkipVisceral(true);
      return;
    }
    save();
  }

  // "Volver y anotarla": abre el paso de Bioimpedancia (donde está el campo)
  // y lleva el foco a Grasa visceral.
  function focusVisceralFat() {
    setStep(3);
    // El paso se pinta tras cerrar el diálogo: el foco se aplica al repintado.
    setTimeout(() => {
      visceralFatRef.current?.focus();
      visceralFatRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 80);
  }

  const canNext = (() => {
    switch (step) {
      case 0:
        return !!participantId;
      case 1:
        return (
          (deviceId === OTRO_DEVICE
            ? otroFabricante.trim() !== "" && otroModelo.trim() !== ""
            : !!deviceId) &&
          !(dataOrigin === "USB" && !serialSupported) &&
          !historicalError
        );
      case 2:
        return true;
      case 3:
        // Obligatorios solo peso y estatura (tanda 7): la estatura puede
        // venir de la ficha. Los valores eléctricos y de composición son
        // opcionales según lo que imprima la hoja del equipo.
        return !!(bia.weightKg && (bia.heightCm || participant?.heightCm));
      default:
        return true;
    }
  })();

  function next() {
    if (!canNext) {
      toast.error("Complete los campos requeridos antes de continuar");
      return;
    }
    if (step === 3) {
      // al pasar a resultados, calcular preview
      fetchSelection();
    }
    if (step === 5) {
      // Guardar: la pantalla final la pone save() si todo salió bien (si
      // falla, se queda en este paso con el error; nunca se avanza sin id).
      save();
      return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }
  function prev() {
    setStep((s) => Math.max(s - 1, 0));
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <ClipboardPlus className="w-6 h-6 text-primary" /> Nueva evaluación
        </h2>
        <p className="text-sm text-muted-foreground">
          Flujo guiado con checklist pre-medición, registro de bioimpedancia y resultados
          transparentes (InBody vs científicos).
        </p>
      </div>

      {/* Stepper */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {STEPS.map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <button
              onClick={() => i < step && setStep(i)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border transition-colors ${
                i === step
                  ? "bg-primary text-primary-foreground border-primary"
                  : i < step
                  ? "bg-blue-500/10 text-cedersa-blue border-blue-500/30 cursor-pointer"
                  : "text-muted-foreground border-border"
              }`}
              disabled={i > step}
            >
              <span className="font-medium">{i + 1}.</span> {s}
            </button>
            {i < STEPS.length - 1 && <ArrowRight className="w-3 h-3 text-muted-foreground" />}
          </div>
        ))}
      </div>

      {/* Paso 0: Participante */}
      {step === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Seleccionar participante</CardTitle>
            <CardDescription>
              Elija la persona a evaluar buscando por nombre, código o cédula.
              Si no existe, créelo primero en Participantes.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {/* Buscador de participantes (reglas compartidas de src/lib/search.ts):
                entrega siempre el id de la ficha elegida, nunca el nombre. */}
            <ParticipantPicker
              participants={participantsArr}
              value={participantId || null}
              onSelect={setParticipantId}
            />
            {participant && (
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                <Info2 label="Sexo" value={participant.sex} />
                <Info2 label="Edad" value={`${age} años`} />
                <Info2 label="Altura" value={`${participant.heightCm} cm`} />
                <Info2 label="Categoría" value={(participant.populationCategory || "—").replace("_", " ")} />
              </div>
            )}
            {serviceConsentMissing && (
              <Alert className="mt-4 border-amber-500/40 bg-amber-500/5">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <AlertTitle>Sin consentimiento de servicio vigente</AlertTitle>
                <AlertDescription className="text-xs leading-relaxed">
                  Esta ficha no tiene registrado el consentimiento de servicio
                  (papel o electrónico de la cuenta vinculada). Sin él, la
                  evaluación NO se guarda: puede digitarla igual y quedará como
                  borrador, sin perder nada. Registre el formulario firmado en
                  Participantes y luego retome el borrador aquí para guardarla.
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      {/* Borradores pendientes de consentimiento (tanda 9) */}
      {step === 0 && draftsArr.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Borradores pendientes</CardTitle>
            <CardDescription>
              Evaluaciones digitadas que no se guardaron porque la ficha no tenía
              consentimiento de servicio. Cuando el consentimiento esté registrado en
              Participantes, retómelas para revisarlas y guardarlas.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {draftsArr.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"
              >
                <div className="space-y-1">
                  <div className="font-medium">
                    {d.participant.fullName}{" "}
                    <span className="text-muted-foreground">({d.participant.internalId})</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Guardado el {new Date(d.updatedAt).toLocaleString("es-CR", { timeZone: "America/Costa_Rica" })}
                    {d.createdByName ? ` por ${d.createdByName}` : ""}
                  </div>
                  {d.serviceConsentGranted ? (
                    <Badge variant="outline" className="border-emerald-500/40 text-emerald-700 dark:text-emerald-400">
                      Consentimiento registrado: lista para guardar
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">
                      Aún sin consentimiento de servicio
                    </Badge>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => resumeDraft(d.id)}
                    disabled={resumingDraftId !== null}
                  >
                    {resumingDraftId === d.id && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                    Retomar
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => discardDraft(d.id, `${d.participant.fullName} (${d.participant.internalId})`)}
                  >
                    Descartar
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Paso 1: Dispositivo y origen */}
      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Dispositivo y origen de datos</CardTitle>
            <CardDescription>
              Especifique primero cómo se obtendrán los datos; el dispositivo se ajusta según ese origen.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label>Origen de los datos</Label>
              <Select value={dataOrigin} onValueChange={setDataOrigin}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="MANUAL">Ingreso manual</SelectItem>
                  <SelectItem value="API">API oficial InBody</SelectItem>
                  <SelectItem value="USB">InBody 230 por USB (Chrome/Edge)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {dataOrigin === "MANUAL" && (
              <div className="rounded-md border border-input p-3 space-y-3">
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="historical"
                    checked={isHistoricalFlag}
                    onCheckedChange={(v) => setIsHistoricalFlag(!!v)}
                  />
                  <div className="space-y-0.5">
                    <Label htmlFor="historical" className="text-sm font-normal cursor-pointer leading-snug">
                      Es una evaluación anterior (digitada de una hoja vieja)
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Queda con su fecha real y con procedencia «Histórico manual», separada de
                      las evaluaciones en vivo.
                    </p>
                  </div>
                </div>
                {isHistoricalFlag && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Fecha de la evaluación *</Label>
                      <Input
                        type="date"
                        value={histDate}
                        max={todayCr}
                        min={participant?.birthDate?.slice(0, 10)}
                        onChange={(e) => setHistDate(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Hora (opcional)</Label>
                      <Input type="time" value={histTime} onChange={(e) => setHistTime(e.target.value)} />
                    </div>
                    {historicalError ? (
                      <p className="sm:col-span-2 text-xs text-destructive">{historicalError}</p>
                    ) : (
                      <p className="sm:col-span-2 text-[11px] text-muted-foreground">
                        Sin hora se guarda a las 12:00. La edad y las ecuaciones se calculan a esa fecha.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
            <div>
              <Label>¿Con qué equipo se midió?</Label>
              <p className="text-xs text-muted-foreground">
                Indica de qué equipo salieron los datos: el ingreso manual solo
                significa que los valores se digitaron a mano. Si el equipo no
                está en la lista, elija «Otro».
              </p>
              {devicesLoading ? (
                <p className="text-sm text-muted-foreground px-1 py-2">Cargando dispositivos...</p>
              ) : dataOrigin === "USB" ? (
                inbody230Devices.length === 1 ? (
                  <div className="rounded-md border border-input bg-muted/30 px-3 py-2.5 text-sm">
                    <span className="font-medium">{usbDeviceLabel(inbody230Devices[0])}</span>
                    {inbody230Devices[0].serialNumber && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        S/N: {inbody230Devices[0].serialNumber}
                      </span>
                    )}
                  </div>
                ) : inbody230Devices.length > 1 ? (
                  <Select value={deviceId} onValueChange={setDeviceId}>
                    <SelectTrigger><SelectValue placeholder="Seleccione el InBody 230" /></SelectTrigger>
                    <SelectContent>
                      {inbody230Devices.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.manufacturer} {d.model}
                          {d.serialNumber ? ` — S/N: ${d.serialNumber}` : ""} ({d.biaType})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Alert variant="destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>No hay un InBody 230 registrado en Dispositivos</AlertTitle>
                    <AlertDescription className="flex flex-col items-start gap-2">
                      <span>Regístrelo antes de continuar.</span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-fit"
                        onClick={() => setSection("dispositivos")}
                      >
                        <Cpu className="w-4 h-4 mr-2" /> Ir a Dispositivos
                      </Button>
                    </AlertDescription>
                  </Alert>
                )
              ) : devicesArr.length === 1 && !showDeviceSelect ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-input bg-muted/30 px-3 py-2.5 text-sm">
                  <span>
                    <span className="font-medium">
                      {devicesArr[0].manufacturer} {devicesArr[0].model} ({devicesArr[0].biaType})
                    </span>
                    {devicesArr[0].serialNumber && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        S/N: {devicesArr[0].serialNumber}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="text-xs text-primary underline underline-offset-2 shrink-0"
                    onClick={() => setShowDeviceSelect(true)}
                  >
                    Cambiar
                  </button>
                </div>
              ) : (
                <>
                  <Select value={deviceId} onValueChange={setDeviceId}>
                    <SelectTrigger><SelectValue placeholder="Seleccione un dispositivo" /></SelectTrigger>
                    <SelectContent>
                      {devicesArr.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.manufacturer} {d.model} ({d.biaType})
                        </SelectItem>
                      ))}
                      {/* Opción «Otro» (tanda 7): registrar el equipo al
                          guardar, con fabricante y modelo. */}
                      <SelectItem value={OTRO_DEVICE}>Otro — registrar equipo…</SelectItem>
                    </SelectContent>
                  </Select>
                  {deviceId === OTRO_DEVICE && (
                    <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground">Fabricante *</Label>
                        <Input
                          value={otroFabricante}
                          onChange={(e) => setOtroFabricante(e.target.value)}
                          placeholder="p. ej. Tanita"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground">Modelo *</Label>
                        <Input
                          value={otroModelo}
                          onChange={(e) => setOtroModelo(e.target.value)}
                          placeholder="p. ej. BC-418"
                        />
                      </div>
                      <p className="sm:col-span-2 text-[11px] text-muted-foreground">
                        El equipo se registra al guardar la evaluación (sin duplicar si ya
                        existe uno igual) y queda en la lista para las próximas.
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
            {dataOrigin === "USB" && serialSupported && (
              <Alert>
                <Usb className="w-4 h-4" />
                <AlertTitle>InBody 230 por USB</AlertTitle>
                <AlertDescription>
                  Use Chrome o Edge y cierre LookinBody: el puerto solo puede usarlo un
                  programa a la vez.
                </AlertDescription>
              </Alert>
            )}
            {dataOrigin === "USB" && !serialSupported && (
              <Alert variant="destructive">
                <AlertTriangle className="w-4 h-4" />
                <AlertTitle>Este navegador no soporta Web Serial</AlertTitle>
                <AlertDescription>
                  Su navegador no permite leer el puerto serie. Use Chrome o Edge en
                  escritorio o elija otro origen de datos.
                </AlertDescription>
              </Alert>
            )}
            {dataOrigin === "API" && (
              <Alert>
                <Info className="w-4 h-4" />
                <AlertTitle>API oficial InBody</AlertTitle>
                <AlertDescription>
                  Próximamente — requiere documentación oficial del fabricante para el modelo específico.
                  Por ahora utilice importación CSV/XLSX o ingreso manual.
                </AlertDescription>
              </Alert>
            )}
            {/* Tanda 8: la importación de CSV/Excel salió de este asistente
                (antes era un callejón sin salida) y vive en su propia sección,
                con vista previa y la fecha real de cada evaluación. */}
            {dataOrigin === "MANUAL" && (
              <Alert>
                <FileDown className="w-4 h-4" />
                <AlertTitle>¿Evaluaciones anteriores en un archivo?</AlertTitle>
                <AlertDescription className="flex flex-col items-start gap-2">
                  <span>
                    Para traer evaluaciones hechas antes desde un archivo CSV o Excel, use la
                    sección Importar históricos.
                  </span>
                  <Button size="sm" variant="outline" className="w-fit" onClick={() => setSection("importar")}>
                    Ir a Importar históricos
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      {/* Paso 2: Condiciones */}
      {step === 2 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Checklist de condiciones pre-medición</CardTitle>
            <CardDescription>
              {isHistorical
                ? "Evaluación anterior: marque solo las condiciones que consten en la hoja; si no constan, déjelas sin marcar."
                : "Las condiciones afectan directamente la precisión de la estimación."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {CHECKLIST_FIELDS.map((f) => (
                <div key={f.key} className="flex items-start gap-2">
                  <Checkbox
                    id={f.key}
                    checked={!!checklist[f.key]}
                    onCheckedChange={(v) => setChecklist((c) => ({ ...c, [f.key]: !!v }))}
                  />
                  <Label htmlFor={f.key} className="text-sm font-normal cursor-pointer leading-snug">
                    {f.label}
                  </Label>
                </div>
              ))}
            </div>
            <Separator />
            <div>
              <Label>Notas de calidad</Label>
              <Textarea
                rows={2}
                value={qualityNotes}
                onChange={(e) => setQualityNotes(e.target.value)}
                placeholder="Observaciones adicionales sobre el estado del participante"
              />
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm text-muted-foreground">Calidad estimada:</span>
              <QualityBadge score={qualityScore} />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Paso 3: Bioimpedancia */}
      {step === 3 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Datos de bioimpedancia</CardTitle>
            <CardDescription>
              Solo el peso y la estatura son obligatorios. Los campos visibles
              corresponden a lo que el equipo seleccionado imprime en su hoja
              de resultados.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {dataOrigin === "USB" && participant && (
              <InBodyUsbPanel
                participant={{
                  internalId: participant.internalId,
                  heightCm: participant.heightCm,
                  sex: participant.sex,
                  birthDate: participant.birthDate,
                }}
                onResult={handleUsbResult}
              />
            )}
            {/* Composición (de la hoja): peso y estatura obligatorios; el
                resto solo si el perfil del equipo los imprime. */}
            <div>
              <h4 className="text-sm font-semibold mb-1">Composición (de la hoja)</h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-2">
                <NumField
                  label="Peso (kg) *"
                  value={bia.weightKg}
                  onChange={(v) => setBia({ ...bia, weightKg: v })}
                  hint="Peso al momento de la medición; en la hoja aparece como «Peso» o «Weight»."
                />
                <NumField
                  label="Altura (cm) *"
                  value={bia.heightCm}
                  onChange={(v) => setBia({ ...bia, heightCm: v })}
                  placeholder={participant?.heightCm ? String(participant.heightCm) : ""}
                  hint="Estatura con la que se midió; si se deja vacía se usa la registrada en la ficha."
                />
                {profileHas("smm") && (
                  <NumField label="Masa muscular (kg)" value={bia.inbodyMuscleMass} onChange={(v) => setBia({ ...bia, inbodyMuscleMass: v })} hint="Masa musculoesquelética; en la hoja InBody figura como «Masa Musculoesquelética» o «SMM»." />
                )}
                {profileHas("fatMass") && (
                  <NumField label="Masa grasa (kg)" value={bia.inbodyFatMass} onChange={(v) => setBia({ ...bia, inbodyFatMass: v })} hint="En la hoja InBody figura como «Masa grasa» o «BFM»." />
                )}
                {profileHas("fatPercent") && (
                  <NumField label="% Grasa" value={bia.inbodyFatPercent} onChange={(v) => setBia({ ...bia, inbodyFatPercent: v })} hint="Porcentaje de grasa corporal; en la hoja figura como «% grasa corporal» o «PBF»." />
                )}
                {profileHas("visceralFat") && (
                  <NumField
                    label="Grasa visceral"
                    value={bia.inbodyVisceralFat}
                    onChange={(v) => setBia({ ...bia, inbodyVisceralFat: v })}
                    inputRef={visceralFatRef}
                    hint={
                      dataOrigin === "USB"
                        ? "No llega por USB: anótela desde la pantalla del InBody al terminar la medición (la pantalla cambia rápido)."
                        : "Nivel de grasa visceral; en la hoja figura como «grasa visceral» o «VFA»."
                    }
                  />
                )}
                {profileHas("tbw") && (
                  <>
                    <NumField label="Agua total (L)" value={bia.inbodyTBW} onChange={(v) => setBia({ ...bia, inbodyTBW: v })} hint="Agua corporal total; en la hoja figura como «agua corporal total» o «TBW»." />
                    <NumField label="Agua extracel. (L)" value={bia.inbodyECW} onChange={(v) => setBia({ ...bia, inbodyECW: v })} hint="Agua fuera de las células; en la hoja figura como «agua extracelular» o «ECW»." />
                    <NumField label="Agua intracel. (L)" value={bia.inbodyICW} onChange={(v) => setBia({ ...bia, inbodyICW: v })} hint="Agua en el interior de las células; en la hoja figura como «agua intracelular» o «ICW»." />
                  </>
                )}
              </div>
            </div>
            <Separator />
            {/* Bioimpedancia eléctrica: plegable y opcional; solo si el
                perfil del equipo imprime valores eléctricos globales. */}
            {profileHas("resistance") || profileHas("reactance") || profileHas("phaseAngle") ? (
              <div>
                <Collapsible defaultOpen={false}>
                  <CollapsibleTrigger className="group flex w-full items-center justify-between text-sm font-semibold">
                    <span>Bioimpedancia eléctrica (avanzado, opcional)</span>
                    <ChevronDown className="w-4 h-4 transition-transform group-data-[state=open]:rotate-180" />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Valores eléctricos globales que imprime la hoja de algunos equipos. Son
                      opcionales: sin ellos, las ecuaciones que los requieren quedan marcadas
                      «no calculable» y la evaluación se guarda de todos modos.
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
                      <NumField label="Resistencia R (ohm)" value={bia.resistanceR} onChange={(v) => setBia({ ...bia, resistanceR: v })} hint="Oposición del cuerpo al paso de la corriente; en la hoja suele figurar como «R» o «Resistencia»." />
                      <NumField label="Reactancia Xc (ohm)" value={bia.reactanceXc} onChange={(v) => setBia({ ...bia, reactanceXc: v })} hint="Componente capacitivo de las membranas celulares; suele figurar como «Xc» o «Reactancia»." />
                      <NumField label="Impedancia Z (ohm)" value={bia.impedanceZ} onChange={(v) => setBia({ ...bia, impedanceZ: v })} hint="Magnitud total del vector eléctrico; suele figurar como «Z» o «Impedancia». Si la hoja solo trae R y Xc, déjela vacía." />
                      <NumField label="Ángulo de fase (°)" value={bia.phaseAngleDeg} onChange={(v) => setBia({ ...bia, phaseAngleDeg: v })} hint="Relación entre Xc y R; figura como «ángulo de fase». Si la hoja no lo trae y hay R y Xc, la app lo calcula." />
                      <NumField
                        label="Frecuencia (kHz)"
                        value={bia.frequencyKHz}
                        onChange={(v) => {
                          // Edición manual: a partir de aquí los cambios de
                          // dispositivo no sobreescriben la frecuencia.
                          frequencyEditedRef.current = true;
                          setBia({ ...bia, frequencyKHz: v });
                        }}
                        hint="Frecuencia de la corriente del equipo (los de frecuencia única suelen medir a 50 kHz). Déjela vacía si no la encuentra."
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
                {computed?.ri && (
                  <div className="text-xs text-muted-foreground bg-muted/50 p-2 rounded mt-3">
                    Índice de resistencia H²/R = <strong>{computed.ri.toFixed(1)}</strong> cm²/ohm ·
                    Ángulo de fase calculado = <strong>{computed.pa !== null ? computed.pa.toFixed(2) : "—"}°</strong>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-xs text-muted-foreground bg-muted/50 p-2 rounded">
                Según el perfil de {stepDeviceProfile.label} en CEDERSA, la hoja de este equipo no
                trae R, Xc ni ángulo de fase globales (sus impedancias son segmentarias, a 20 y
                100 kHz, y se registran al leer por USB). Esta medición se guardará sin valores
                eléctricos globales.
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Paso 4: Resultados */}
      {step === 4 && (
        <div className="space-y-4">
          <div>
            <h3 className="text-lg font-semibold mb-2">Resultados de la evaluación</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Se presentan por separado los valores proporcionados por el dispositivo InBody y
              las estimaciones científicas calculadas mediante ecuaciones publicadas.
            </p>
          </div>

          {/* Selector de ecuación */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Calculator className="w-4 h-4 text-primary" /> Ecuación utilizada para la estimación
              </CardTitle>
              <CardDescription>
                {selection?.recommended
                  ? `Recomendación ${selection.matchLevel.toLowerCase()}: ${selection.reason}`
                  : "Seleccione una ecuación de la biblioteca."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Select value={equationId} onValueChange={setEquationId}>
                <SelectTrigger><SelectValue placeholder="Seleccione una ecuación" /></SelectTrigger>
                <SelectContent>
                  {equationsArr.map((e) => {
                    const nc = selection?.excluded?.find(
                      (x) => x.id === e.id && x.reason === "variables"
                    );
                    return (
                      <SelectItem key={e.id} value={e.id}>
                        {e.name} ({e.year}){nc ? " — no calculable" : ""}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {selection?.recommended && (
                <div className="mt-3 text-xs text-muted-foreground space-y-1">
                  <div><strong>Fórmula:</strong> <code className="bg-muted px-1 rounded">{selection.recommended.formula}</code></div>
                  <div><strong>Población validada:</strong> {selection.recommended.population}</div>
                  {selection.recommended.see !== null && (
                    <div><strong>SEE:</strong> ± {selection.recommended.see} kg</div>
                  )}
                </div>
              )}
              {selection?.excluded && selection.excluded.length > 0 && (
                <Collapsible className="mt-3">
                  <CollapsibleTrigger className="text-xs text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground">
                    Ecuaciones descartadas ({selection.excluded.length})
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ul className="mt-2 space-y-1 text-xs text-muted-foreground list-disc pl-4">
                      {selection.excluded.map((x) => {
                        const eq = equationsArr.find((e) => e.id === x.id);
                        const missing =
                          x.reason === "variables" && eq
                            ? eq.variablesRequired
                                .split(",")
                                .map((s) => s.trim())
                                .filter(Boolean)
                                .filter(
                                  (v) => !variablesAvailable.includes(v) && !(v === "sexCode")
                                )
                                .map(variableLabel)
                                .join(", ")
                            : "";
                        return (
                          <li key={x.id}>
                            {x.reason === "variables" ? (
                              <>
                                <strong>No calculable</strong> — {x.name}: falta {missing || "alguna variable requerida"}.
                              </>
                            ) : (
                              <>
                                {x.name} — {motivoExclusion(x.reason)}
                                {x.detail ? ` (${x.detail})` : ""}
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              )}
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Resultado InBody */}
            <Card className="border-t-4 border-t-[var(--cedersa-orange)]">
              <CardHeader>
                <CardTitle className="text-base flex items-center justify-between">
                  <span>Resultado InBody</span>
                  <InBodyBadge />
                </CardTitle>
                <CardDescription>Valores proporcionados por el dispositivo.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                <Row label="Masa muscular" value={fmt(bia.inbodyMuscleMass ? Number(bia.inbodyMuscleMass) : null, 1, " kg")} />
                <Row label="Masa grasa" value={fmt(bia.inbodyFatMass ? Number(bia.inbodyFatMass) : null, 1, " kg")} />
                <Row label="% grasa" value={fmt(bia.inbodyFatPercent ? Number(bia.inbodyFatPercent) : null, 1, " %")} />
                <Row label="Grasa visceral" value={fmt(bia.inbodyVisceralFat ? Number(bia.inbodyVisceralFat) : null)} />
                <Row label="Agua corporal total" value={fmt(bia.inbodyTBW ? Number(bia.inbodyTBW) : null, 1, " L")} />
                <Row label="Agua extracelular" value={fmt(bia.inbodyECW ? Number(bia.inbodyECW) : null, 1, " L")} />
                <Row label="Agua intracelular" value={fmt(bia.inbodyICW ? Number(bia.inbodyICW) : null, 1, " L")} />
                <p className="text-[11px] text-cedersa-orange pt-2">
                  Resultado proporcionado por el dispositivo InBody.
                </p>
              </CardContent>
            </Card>

            {/* Estimación científica */}
            <Card className="border-t-4 border-t-[var(--cedersa-red)]">
              <CardHeader>
                <CardTitle className="text-base flex items-center justify-between">
                  <span>Estimación científica</span>
                  <CalculatedBadge />
                </CardTitle>
                <CardDescription>
                  {selection?.recommended
                    ? `${selection.recommended.authors} (${selection.recommended.year})`
                    : "Sin estimación científica: ninguna ecuación es calculable con los valores ingresados. Puede guardar la evaluación de todos modos."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                <Row label="Índice de resistencia H²/R" value={fmt(computed?.ri ?? null, 1, " cm²/ohm")} />
                <Row label="Masa libre de grasa" value={fmt(preview?.calcFFM ?? null, 1, " kg")} />
                <Row label="Masa grasa" value={fmt(preview?.calcFM ?? null, 1, " kg")} />
                <Row label="% grasa" value={fmt(preview?.calcFatPercent ?? null, 1, " %")} />
                <Row label="FFMI" value={fmt(preview?.calcFFMI ?? null, 1, " kg/m²")} />
                <Row label="FMI" value={fmt(preview?.calcFMI ?? null, 1, " kg/m²")} />
                <Row label="Ángulo de fase" value={fmt(computed?.pa ?? preview?.calcPhaseAngle ?? null, 2, "°")} />
                {selection?.recommended?.see !== null && selection?.recommended?.see !== undefined && preview?.calcFFM != null && (
                  <Alert className="mt-2 py-2">
                    <Info className="w-4 h-4" />
                    <AlertDescription className="text-xs">
                      Resultado estimado: {preview.calcFFM.toFixed(1)} kg — Incertidumbre aproximada: ± {selection.recommended.see} kg
                      (intervalo {Math.max(0, preview.calcFFM - selection.recommended.see).toFixed(1)} - {(preview.calcFFM + selection.recommended.see).toFixed(1)} kg).
                    </AlertDescription>
                  </Alert>
                )}
                <p className="text-[11px] text-muted-foreground pt-2">
                  La estimación supone una hidratación aproximada del 73% de la masa libre de grasa.
                  Este supuesto puede variar según edad, sexo, estado fisiológico, hidratación,
                  entrenamiento, enfermedad y otras características individuales.
                </p>
              </CardContent>
            </Card>
          </div>

          <Alert>
            <FlaskConical className="w-4 h-4" />
            <AlertDescription className="text-xs">
              La estimación científica se calcula en el servidor con la fórmula indicada. El resultado
              final se guarda con el identificador de la ecuación utilizada, la fecha de cálculo y la
              trazabilidad de versión.
            </AlertDescription>
          </Alert>
        </div>
      )}

      {/* Paso 5: Interpretación */}
      {step === 5 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Interpretación y guardado</CardTitle>
            <CardDescription>
              Frases interpretativas no diagnósticas basadas en rangos de referencia.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <ul className="text-sm space-y-2 list-disc pl-5">
              <li>El resultado debe interpretarse junto con antecedentes clínicos, rendimiento físico y otras evaluaciones.</li>
              {preview?.calcFFMI != null && (
                <li>
                  {participant?.sex === "MASCULINO"
                    ? preview.calcFFMI < 18.9
                      ? "El índice de masa libre de grasa se ubica por debajo del rango de referencia utilizado para hombres adultos."
                      : "El índice de masa libre de grasa se encuentra dentro del rango de referencia utilizado."
                    : preview.calcFFMI < 14.9
                    ? "El índice de masa libre de grasa se ubica por debajo del rango de referencia utilizado para mujeres adultas."
                    : "El índice de masa libre de grasa se encuentra dentro del rango de referencia utilizado."}
                </li>
              )}
              {qualityScore !== "VERDE" && (
                <li>Las condiciones de medición pueden afectar la precisión del resultado; considere repetir la evaluación bajo protocolo estandarizado.</li>
              )}
            </ul>
            <Alert>
              <Info className="w-4 h-4" />
              <AlertTitle>Importante</AlertTitle>
              <AlertDescription className="text-xs">
                Los resultados obtenidos mediante bioimpedancia corresponden a estimaciones de
                composición corporal dependientes del dispositivo, ecuación, estado de hidratación
                y condiciones de medición. No constituyen por sí solos un diagnóstico médico.
              </AlertDescription>
            </Alert>
            {serviceConsentMissing && !draftSaved && (
              <Alert className="border-amber-500/40 bg-amber-500/5">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <AlertTitle>Falta el consentimiento de servicio</AlertTitle>
                <AlertDescription className="text-xs leading-relaxed">
                  La ficha de {participant?.fullName} no tiene consentimiento de servicio
                  vigente, así que la evaluación no se puede guardar todavía. Al pulsar
                  «Guardar como borrador» lo digitado queda guardado; registre el formulario
                  firmado en Participantes y retome el borrador desde Nueva evaluación.
                </AlertDescription>
              </Alert>
            )}
            {draftSaved && (
              <Alert className="border-blue-500/40 bg-blue-500/5">
                <Save className="h-4 w-4 text-cedersa-blue" />
                <AlertTitle>Borrador guardado</AlertTitle>
                <AlertDescription className="text-xs leading-relaxed space-y-2">
                  <p>
                    Lo digitado para {participant?.fullName} quedó como borrador. No es una
                    evaluación todavía: no sale en reportes ni en investigación. Registre el
                    consentimiento de servicio en Participantes y luego, en Nueva evaluación,
                    pulse «Retomar» en «Borradores pendientes».
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => setSection("participantes")}>
                      Ir a Participantes
                    </Button>
                    <Button size="sm" variant="outline" onClick={resetForm}>
                      Empezar otra evaluación
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      {/* Paso 6: Guardado */}
      {step === 6 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Check className="w-5 h-5 text-cedersa-blue" /> Evaluación registrada
            </CardTitle>
            <CardDescription>
              La medición quedó almacenada con su trazabilidad completa.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {savedId && (
              <div className="text-sm">
                {/* Continuar con otra persona: reinicia el formulario. En esta
                    pantalla ya no se puede volver (Anterior oculto) ni volver
                    a guardar (save() es no-op con savedId). */}
                <Button size="sm" className="mt-3" onClick={resetForm}>
                  <ClipboardCheck className="w-4 h-4 mr-2" /> Nueva evaluación
                </Button>
                <div><strong>ID de medición:</strong> <code className="bg-muted px-1.5 py-0.5 rounded text-xs">{savedId}</code></div>
                <div className="mt-3 flex gap-3 flex-wrap items-start">
                  <Button size="sm" onClick={downloadSavedPdf} disabled={downloadingPdf}>
                    {downloadingPdf ? (
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                      <FileDown className="w-4 h-4 mr-2" />
                    )}
                    Descargar PDF
                  </Button>
                  {/* Envío del mismo PDF al correo de la ficha (requiere correo,
                      consentimiento CORREO y SMTP). Deshabilitado con
                      explicación y atajo a la ficha si falta algo. */}
                  <SendEmailButton
                    measurementId={savedId}
                    participantName={participant?.fullName || ""}
                    participantEmail={participant?.email ?? null}
                    correoConsented={
                      participant?.consentState?.correo?.granted ?? false
                    }
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      participantId ? viewEvolutionFor(participantId) : setSection("evolucion")
                    }
                  >
                    Ver evolución del participante
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setSection("reportes")}>
                    Generar reporte PDF
                  </Button>
                </div>
                {/* Aviso para el personal: campos del perfil del equipo que
                    la medición no trae; el PDF saldrá sin ellos. */}
                {reportGapsText && (
                  <Alert className="mt-3 border-amber-500/40 bg-amber-500/5">
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                    <AlertTitle>Este reporte saldrá incompleto</AlertTitle>
                    <AlertDescription className="text-xs leading-relaxed">
                      {reportGapsText} Puede completar los datos en Participantes
                      y volver a generar el reporte desde Reportes.
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Confirmación al guardar por USB sin grasa visceral */}
      <AlertDialog open={confirmSkipVisceral} onOpenChange={setConfirmSkipVisceral}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Falta la grasa visceral</AlertDialogTitle>
            <AlertDialogDescription>
              El InBody 230 no la envía por USB. Anótela desde la pantalla o la
              hoja impresa del equipo antes de guardar.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={focusVisceralFat}>
              Volver y anotarla
            </AlertDialogAction>
            <AlertDialogCancel onClick={() => save()}>
              Guardar sin grasa visceral
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Controles: en la pantalla final no hay navegación hacia atrás (el
          guardado ya ocurrió y volver expondría un segundo guardado); queda
          el botón "Nueva evaluación" dentro de la tarjeta. */}
      <div className="flex items-center justify-between pt-2">
        {step < 6 ? (
          <Button variant="outline" onClick={prev} disabled={step === 0 || saving}>
            <ArrowLeft className="w-4 h-4 mr-2" /> Anterior
          </Button>
        ) : (
          <span />
        )}
        {step < 5 ? (
          <Button onClick={next} disabled={saving}>
            {saving ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <ArrowRight className="w-4 h-4 ml-0 mr-2" />
            )}
            Siguiente
          </Button>
        ) : step === 5 ? (
          <Button onClick={attemptSave} disabled={saving || !!savedId}>
            {saving ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Save className="w-4 h-4 mr-2" />
            )}
            {savedId
              ? "Evaluación ya guardada"
              : serviceConsentMissing
                ? draftSaved
                  ? "Actualizar borrador"
                  : "Guardar como borrador"
                : "Guardar evaluación"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

// Traducción corta de las variables de una ecuación para el aviso de
// «no calculable» (paso Resultados).
function variableLabel(v: string): string {
  switch (v) {
    case "R":
      return "R (resistencia)";
    case "Xc":
      return "Xc (reactancia)";
    case "height":
      return "estatura";
    case "weight":
      return "peso";
    case "age":
      return "edad";
    default:
      return v;
  }
}

// Motivo breve para la lista plegable de ecuaciones descartadas.
function motivoExclusion(reason: string): string {
  switch (reason) {
    case "sexo":
      return "sexo no compatible";
    case "edad":
      return "fuera del rango de edad validado";
    case "variables":
      return "variables requeridas no disponibles";
    case "frecuencia":
      return "frecuencia de validación distinta";
    default:
      return reason;
  }
}

// Frecuencia con que se prellena el campo Frecuencia (kHz) según las
// frecuencias del dispositivo: un equipo monofrecuencia llena el campo; uno
// multifrecuencia o sin dato lo deja vacío (frecuencia desconocida).
export function deviceFrequencyKHz(frequenciesKHz: string | null | undefined): string {
  const freqs = (frequenciesKHz ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return freqs.length === 1 ? String(freqs[0]) : "";
}

function NumField({
  label,
  value,
  onChange,
  placeholder,
  hint,
  inputRef,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Input
        type="number"
        step="0.01"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        ref={inputRef}
      />
      {hint && <p className="text-[11px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-sm py-1 border-b last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold tabular-nums">{value}</span>
    </div>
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

// Etiqueta fija del equipo de lectura directa por USB, p. ej. "InBody 230 (por USB)".
// Evita repetir la marca cuando el modelo ya la incluye ("InBody InBody 230").
function usbDeviceLabel(d: { manufacturer: string; model: string }) {
  const brand = d.manufacturer.trim();
  const model = d.model.trim();
  const name =
    brand && model.toLowerCase().includes(brand.toLowerCase())
      ? model
      : `${brand} ${model}`.trim();
  return `${name} (por USB)`;
}
