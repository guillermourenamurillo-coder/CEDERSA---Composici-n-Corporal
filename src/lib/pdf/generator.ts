// Generador de reportes PDF para evaluaciones de composición corporal.
// Genera el documento con jsPDF + autotable y devuelve un Buffer.
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Prisma } from "@prisma/client";
import { NON_DIAGNOSTIC_FOOTER, HYDRATION_NOTE } from "@/lib/equations/hydration";
import {
  decodeInBodyRaw,
  type DecodedInBody230,
  type SegmentalValues,
} from "@/lib/composition";

type MeasurementWithRelations = Prisma.MeasurementGetPayload<{
  include: {
    participant: true;
    device: true;
    evaluator: true;
    equation: true;
    conditions: true;
    bodyComposition: true;
  };
}>;

function fmt(n: number | null | undefined, suffix = ""): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return `${n.toFixed(1)}${suffix}`;
}

// Formato entero, sin decimales (p. ej. metabolismo basal: "1311").
function fmtInt(n: number | null | undefined, suffix = ""): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return `${Math.round(n)}${suffix}`;
}

function fmtDate(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("es-CR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function computeAge(birthDate: Date | string, at: Date | string): number {
  const b = typeof birthDate === "string" ? new Date(birthDate) : birthDate;
  const a = typeof at === "string" ? new Date(at) : at;
  let age = a.getFullYear() - b.getFullYear();
  const m = a.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && a.getDate() < b.getDate())) age--;
  return age;
}

// Frecuencia reportada: la de la medición; si no, las del dispositivo
// ("20,100" → "20 y 100 kHz"); si tampoco, "—".
function frequencyLabel(freqKHz: number | null, deviceFreqs: string | null | undefined): string {
  if (freqKHz != null) return `${freqKHz} kHz`;
  const parts = (deviceFreqs || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return "—";
  if (parts.length === 1) return `${parts[0]} kHz`;
  return `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]} kHz`;
}

// IMC con el peso y la estatura de la medición (o, si no hay, la de la ficha).
function measurementImc(
  m: { weightKg: number | null; heightCm: number | null },
  participantHeightCm: number | null | undefined
): number | null {
  const h = m.heightCm != null ? m.heightCm : participantHeightCm ?? null;
  if (m.weightKg == null || h == null || h <= 0) return null;
  const hm = h / 100;
  return m.weightKg / (hm * hm);
}

// Filas del análisis segmentario del InBody 230 (nombres tal como los guarda
// toMeasurementFields). Si a un segmento le falta un dato, se omite la fila
// sin fallar (evaluaciones antiguas).
const SEGMENT_ROWS: [keyof SegmentalValues, string][] = [
  ["rightArm", "Brazo der."],
  ["leftArm", "Brazo izq."],
  ["trunk", "Tronco"],
  ["rightLeg", "Pierna der."],
  ["leftLeg", "Pierna izq."],
];

function buildSegmentalRows(decoded: DecodedInBody230 | null): string[][] {
  if (!decoded?.segmental || !decoded.impedance) return [];
  const rows: string[][] = [];
  for (const [key, label] of SEGMENT_ROWS) {
    const leanKg = decoded.segmental.leanKg?.[key];
    const leanPct = decoded.segmental.leanPct?.[key];
    const fatKg = decoded.segmental.fatKg?.[key];
    const fatPct = decoded.segmental.fatPct?.[key];
    const z20 = decoded.impedance["20"]?.[key];
    const z100 = decoded.impedance["100"]?.[key];
    const missing = [leanKg, leanPct, fatKg, fatPct, z20, z100].some(
      (v) => v === null || v === undefined || !Number.isFinite(v)
    );
    if (missing) continue;
    rows.push([
      label,
      fmt(leanKg),
      fmt(leanPct, " %"),
      fmt(fatKg),
      fmt(fatPct, " %"),
      fmt(z20),
      fmt(z100),
    ]);
  }
  return rows;
}

export function generateMeasurementPdf(measurement: MeasurementWithRelations): Buffer {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 40;

  // Encabezado institucional CEDERSA
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text("Universidad Nacional · CIEMHCAVI · CEDERSA", margin, 32);
  doc.setFontSize(16);
  doc.setTextColor(30, 58, 95); // azul oscuro institucional
  doc.text("Evaluación de Composición Corporal", margin, 54);
  // Franja tricolor del logo: rojo | azul | naranja
  const stripeY = 60;
  const stripeH = 3;
  const stripeW = (pageWidth - margin * 2) / 3;
  doc.setFillColor(200, 16, 46);   // rojo CEDERSA
  doc.rect(margin, stripeY, stripeW, stripeH, "F");
  doc.setFillColor(30, 58, 95);    // azul oscuro
  doc.rect(margin + stripeW, stripeY, stripeW, stripeH, "F");
  doc.setFillColor(224, 123, 0);   // naranja CEDERSA
  doc.rect(margin + stripeW * 2, stripeY, stripeW, stripeH, "F");

  let y = 80;

  // Datos generales
  doc.setFontSize(11);
  doc.setTextColor(20);
  doc.text("1. Datos generales", margin, y);
  y += 14;
  const p = measurement.participant;
  const age = computeAge(p.birthDate, measurement.measuredAt);
  autoTable(doc, {
    startY: y,
    head: [["Campo", "Valor"]],
    body: [
      ["Código interno", p.internalId],
      ["Nombre", p.fullName],
      ["Sexo", p.sex],
      ["Edad al medir", `${age} años`],
      ["Altura", fmt(p.heightCm, " cm")],
      // Peso e IMC de la medición (estatura de la medición o de la ficha).
      ["Peso", fmt(measurement.weightKg, " kg")],
      ["IMC", fmt(measurementImc(measurement, p.heightCm), " kg/m²")],
      ["Categoría", p.populationCategory || "—"],
      ["Fecha de medición", fmtDate(measurement.measuredAt)],
      ["Evaluador", measurement.evaluator.name],
    ],
    theme: "striped",
    headStyles: { fillColor: [30, 58, 95], textColor: 255, fontSize: 9 },
    bodyStyles: { fontSize: 9 },
    margin: { left: margin, right: margin },
  });
  y = (doc as any).lastAutoTable.finalY + 18;

  // Dispositivo y origen
  doc.setFontSize(11);
  doc.setTextColor(20);
  doc.text("2. Dispositivo y origen de los datos", margin, y);
  y += 14;
  autoTable(doc, {
    startY: y,
    head: [["Campo", "Valor"]],
    body: [
      ["Fabricante / Modelo", `${measurement.device.manufacturer} ${measurement.device.model}`],
      ["Tipo de BIA", measurement.device.biaType],
      ["Frecuencia", frequencyLabel(measurement.frequencyKHz, measurement.device.frequenciesKHz)],
      ["Origen de datos", measurement.dataOrigin],
    ],
    theme: "striped",
    headStyles: { fillColor: [30, 58, 95], textColor: 255, fontSize: 9 },
    bodyStyles: { fontSize: 9 },
    margin: { left: margin, right: margin },
  });
  y = (doc as any).lastAutoTable.finalY + 18;

  // Condiciones de medición
  doc.setFontSize(11);
  doc.setTextColor(20);
  doc.text("3. Condiciones de medición", margin, y);
  y += 14;
  const c = measurement.conditions;
  autoTable(doc, {
    startY: y,
    head: [["Condición", "Estado"]],
    body: [
      ["Hidratado", c?.hydrated ? "Sí" : c?.hydrated === false ? "No" : "—"],
      ["Sin ejercicio reciente", c?.recentExercise === false ? "Sí" : c?.recentExercise ? "No" : "—"],
      ["Sin alimentación reciente", c?.recentFood === false ? "Sí" : c?.recentFood ? "No" : "—"],
      ["Sin alcohol reciente", c?.recentAlcohol === false ? "Sí" : c?.recentAlcohol ? "No" : "—"],
      ["Vejiga vaciada", c?.voidedBladder ? "Sí" : c?.voidedBladder === false ? "No" : "—"],
      ["Sin edema", c?.edema === false ? "Sí" : c?.edema ? "No" : "—"],
      ["Metal retirado", c?.removedMetal ? "Sí" : "—"],
      ["Postura correcta", c?.correctPosture ? "Sí" : "—"],
      ["Calidad", qualityLabel(measurement.qualityScore)],
    ],
    theme: "striped",
    headStyles: { fillColor: [30, 58, 95], textColor: 255, fontSize: 9 },
    bodyStyles: { fontSize: 9 },
    margin: { left: margin, right: margin },
  });
  y = (doc as any).lastAutoTable.finalY + 18;

  // Resultados InBody
  doc.setFontSize(11);
  doc.setTextColor(20);
  doc.text("4. Resultados proporcionados por el dispositivo InBody", margin, y);
  y += 14;
  // Bloque decodificado del InBody 230 (solo lo entrega la lectura por USB).
  const decoded = decodeInBodyRaw(measurement.inbodyRawJson);
  const inbodyRows: [string, string][] = [];
  // Sin decoded (otros orígenes) la masa muscular se reporta del campo manual;
  // con decoded (origen USB) la fila repetiría "Masa muscular esquelética (kg)",
  // que ya viene en el bloque decodificado, así que se omite.
  if (!decoded) {
    inbodyRows.push(["Masa muscular (kg)", fmt(measurement.inbodyMuscleMass)]);
  }
  inbodyRows.push(
    ["Masa grasa (kg)", fmt(measurement.inbodyFatMass)],
    ["% de grasa", fmt(measurement.inbodyFatPercent, " %")],
    [
      "Grasa visceral",
      measurement.inbodyVisceralFat != null
        ? fmt(measurement.inbodyVisceralFat)
        : decoded
          ? "No registrada: el InBody 230 no la envía por USB. Debe anotarse a mano desde la pantalla del equipo."
          : "—",
    ],
    ["Agua corporal total (L)", fmt(measurement.inbodyTBW)],
    ["Agua extracelular (L)", fmt(measurement.inbodyECW)],
    ["Agua intracelular (L)", fmt(measurement.inbodyICW)]
  );
  if (decoded) {
    // Tercer elemento de la tupla: true → valor entero (metabolismo basal, kcal).
    const extra: [string, number | null | undefined, boolean?][] = [
      ["Masa libre de grasa (kg)", decoded.ffmKg],
      ["Masa magra blanda (kg)", decoded.softLeanMassKg],
      ["Proteína (kg)", decoded.proteinKg],
      ["Minerales (kg)", decoded.mineralKg],
      ["Masa muscular esquelética (kg)", decoded.smmKg],
      ["IMC según el equipo", decoded.bmi],
      ["Índice cintura-cadera", decoded.whr],
      ["Metabolismo basal (kcal)", decoded.bmrKcal, true],
      ["Peso objetivo (kg)", decoded.targetWeightKg],
      ["Control de peso (kg)", decoded.weightControlKg],
      ["Control de grasa (kg)", decoded.fatControlKg],
      ["Control de músculo (kg)", decoded.muscleControlKg],
    ];
    for (const [label, v, asInt] of extra) {
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      inbodyRows.push([label, asInt ? fmtInt(v) : fmt(v)]);
    }
  }
  autoTable(doc, {
    startY: y,
    head: [["Variable", "Valor"]],
    body: inbodyRows,
    theme: "striped",
    headStyles: { fillColor: [224, 123, 0], textColor: 255, fontSize: 9 }, // naranja CEDERSA (InBody)
    bodyStyles: { fontSize: 9 },
    margin: { left: margin, right: margin },
  });
  y = (doc as any).lastAutoTable.finalY + 10;

  // Análisis segmentario (masa magra, masa grasa e impedancia por segmento).
  // pageBreak "avoid": la tabla no se corta a la mitad; salta completa de página.
  const segmentalRows = buildSegmentalRows(decoded);
  if (segmentalRows.length > 0) {
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text("Análisis segmentario:", margin, y);
    y += 12;
    autoTable(doc, {
      startY: y,
      head: [
        [
          "Segmento",
          "Masa magra (kg)",
          "Masa magra (% de lo esperado)",
          "Masa grasa (kg)",
          "Masa grasa (%)",
          "Z 20 kHz (ohm)",
          "Z 100 kHz (ohm)",
        ],
      ],
      body: segmentalRows,
      theme: "striped",
      headStyles: { fillColor: [224, 123, 0], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      margin: { left: margin, right: margin },
      pageBreak: "avoid",
      rowPageBreak: "avoid",
    });
    y = (doc as any).lastAutoTable.finalY + 5;
    // Nota en gris pequeño bajo la tabla: explica el "% de lo esperado".
    doc.setFontSize(7.5);
    doc.setTextColor(120);
    const expectedNote =
      "% de lo esperado: comparación del InBody con el valor de referencia para la estatura y el peso de la persona (100 % = lo esperado).";
    const expectedWrap = doc.splitTextToSize(expectedNote, pageWidth - margin * 2);
    doc.text(expectedWrap, margin, y);
    y += expectedWrap.length * 9 + 4;
  }
  doc.setFontSize(8);
  doc.setTextColor(120);
  doc.text("Resultado proporcionado por el dispositivo InBody.", margin, y);
  y += 16;

  // Resultados calculados
  doc.setFontSize(11);
  doc.setTextColor(20);
  doc.text("5. Estimación científica (calculada mediante ecuación)", margin, y);
  y += 14;
  const eq = measurement.equation;
  if (measurement.resistanceR == null) {
    // InBody 230 por USB: sin R de cuerpo entero la ecuación no aplica.
    // En lugar de la tabla de guiones, un solo párrafo explicativo.
    doc.setFontSize(9);
    doc.setTextColor(40);
    const noRParagraph =
      "No aplica: el InBody 230 no entrega resistencia (R) ni reactancia (Xc) de cuerpo entero, que la ecuación necesita. Los resultados de esta evaluación son los del dispositivo (sección 4).";
    const wrapped = doc.splitTextToSize(noRParagraph, pageWidth - margin * 2);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 12 + 4;
  } else {
    const seeLine =
      eq?.see && measurement.calcFFM
        ? `Incertidumbre aproximada: ± ${(eq.see).toFixed(2)} kg (SEE)`
        : "Incertidumbre no disponible (sin SEE reportado).";
    autoTable(doc, {
      startY: y,
      head: [["Variable", "Valor"]],
      body: [
        ["Índice de resistencia H²/R", fmt(measurement.calcResistanceIndex, " cm²/ohm")],
        ["Masa libre de grasa (kg)", fmt(measurement.calcFFM)],
        ["Masa grasa (kg)", fmt(measurement.calcFM)],
        ["% de grasa", fmt(measurement.calcFatPercent, " %")],
        ["FFMI (kg/m²)", fmt(measurement.calcFFMI)],
        ["FMI (kg/m²)", fmt(measurement.calcFMI)],
        ["Ángulo de fase (°)", fmt(measurement.calcPhaseAngle)],
        ["Agua corporal total (kg)", fmt(measurement.calcTBW)],
      ],
      theme: "striped",
      headStyles: { fillColor: [200, 16, 46], textColor: 255, fontSize: 9 }, // rojo CEDERSA (científico)
      bodyStyles: { fontSize: 9 },
      margin: { left: margin, right: margin },
    });
    y = (doc as any).lastAutoTable.finalY + 6;
    doc.setFontSize(8);
    doc.setTextColor(120);
    if (eq) {
      doc.text(
        `Ecuación: ${eq.authors} (${eq.year}). ${eq.name}.`,
        margin,
        y
      );
      y += 10;
      doc.text(`Referencia: ${eq.reference}${eq.doi ? ` · DOI: ${eq.doi}` : ""}`, margin, y);
      y += 10;
      doc.text(`Fórmula: ${eq.formula}`, margin, y);
      y += 10;
    }
    doc.text(seeLine, margin, y);
    y += 14;
  }

  // Interpretación
  doc.setFontSize(11);
  doc.setTextColor(20);
  doc.text("6. Interpretación", margin, y);
  y += 14;
  const interpLines = buildInterpretation(measurement);
  doc.setFontSize(9);
  doc.setTextColor(40);
  for (const line of interpLines) {
    const wrapped = doc.splitTextToSize(line, pageWidth - margin * 2);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 12 + 4;
  }

  // Nota metodológica de hidratación
  y += 6;
  doc.setFontSize(8);
  doc.setTextColor(120);
  const hydroWrap = doc.splitTextToSize(`Nota metodológica: ${HYDRATION_NOTE}`, pageWidth - margin * 2);
  doc.text(hydroWrap, margin, y);
  y += hydroWrap.length * 11 + 8;

  // Pie de página en cada página
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const h = doc.internal.pageSize.getHeight();
    doc.setFontSize(7.5);
    doc.setTextColor(120);
    const footerWrapped = doc.splitTextToSize(NON_DIAGNOSTIC_FOOTER, pageWidth - margin * 2);
    doc.text(footerWrapped, margin, h - 24);
    doc.text(
      `Página ${i} de ${pageCount} · Generado ${fmtDate(new Date())} · CEDERSA`,
      margin,
      h - 12
    );
  }

  return Buffer.from(doc.output("arraybuffer"));
}

function qualityLabel(s: string): string {
  switch (s) {
    case "VERDE":
      return "Condiciones adecuadas";
    case "AMARILLO":
      return "Precaución";
    case "ROJO":
      return "Condiciones potencialmente inadecuadas";
    default:
      return s;
  }
}

// Frases interpretativas NO diagnósticas.
function buildInterpretation(m: MeasurementWithRelations): string[] {
  const lines: string[] = [];
  if (m.calcFFMI !== null && m.calcFFMI !== undefined) {
    if (m.participant.sex === "MASCULINO" && m.calcFFMI < 18.9) {
      lines.push("El índice de masa libre de grasa se ubica por debajo del rango de referencia utilizado para hombres adultos.");
    } else if (m.participant.sex === "FEMENINO" && m.calcFFMI < 14.9) {
      lines.push("El índice de masa libre de grasa se ubica por debajo del rango de referencia utilizado para mujeres adultas.");
    } else {
      lines.push("El índice de masa libre de grasa se encuentra dentro del rango de referencia utilizado.");
    }
  }
  if (m.calcFatPercent !== null && m.calcFatPercent !== undefined) {
    if (m.calcFatPercent > 25 && m.participant.sex === "MASCULINO") {
      lines.push("El porcentaje de grasa estimado se ubica por encima del rango de referencia utilizado para hombres adultos.");
    } else if (m.calcFatPercent > 32 && m.participant.sex === "FEMENINO") {
      lines.push("El porcentaje de grasa estimado se ubica por encima del rango de referencia utilizado para mujeres adultas.");
    } else {
      lines.push("El porcentaje de grasa estimado se encuentra dentro del rango de referencia utilizado.");
    }
  }
  if (m.qualityScore !== "VERDE") {
    lines.push("Las condiciones de medición pueden afectar la precisión del resultado; considere repetir la evaluación bajo protocolo estandarizado.");
  }
  lines.push("El resultado debe interpretarse junto con antecedentes clínicos, rendimiento físico y otras evaluaciones.");
  return lines;
}
