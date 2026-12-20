// Generador de reportes PDF para la persona evaluada — CEDERSA
// ============================================================================
// Diseño: A4 vertical, fondo blanco, una sola página cuando sea posible.
// Segunda página (mismo encabezado) solo si aplica: estimación por ecuación
// e historial. El PDF SOLO LEE datos guardados: nunca inventa ni estima un
// dato que no esté en la medición (regla de trazabilidad).
//
// Reglas dinámicas: sin filas, tarjetas ni recuadros vacíos — si un valor no
// existe se omite; si una sección queda sin datos se omite entera; si solo
// hay un panel segmental ocupa el ancho; las tarjetas se redistribuyen.
//
// Origen de los valores: los del equipo van SIN marca (son la mayoría);
// solo se marca la excepción con una letra en superíndice:
//   C = calculado por la app (p. ej. IMC) · A = anotado por el evaluador.
// La leyenda al pie de cada página lo explica.
//
// Formato es-CR: coma decimal, un decimal. Letra mínima 8 pt.

import { jsPDF } from "jspdf";
import type { Prisma } from "@prisma/client";
import { readFileSync } from "fs";
import path from "path";
import {
  decodeInBodyRaw,
  effectiveComposition,
  type SegmentalValues,
} from "@/lib/composition";
import { ageAt, APP_TIME_ZONE } from "@/lib/age";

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

// Evaluaciones previas (no reemplazadas) para el historial de la página 2.
export interface HistoryRow {
  id: string;
  measuredAt: Date;
  weightKg: number | null;
  inbodyMuscleMass: number | null;
  inbodyFatMass: number | null;
  inbodyFatPercent: number | null;
  calcFM: number | null;
  calcFatPercent: number | null;
}

export interface PdfOptions {
  history?: HistoryRow[];
}

// ---------------------------------------------------------------------------
// Colores institucionales (se imprimen bien en escala de grises).
// ---------------------------------------------------------------------------
const NAVY: [number, number, number] = [30, 58, 95];
const WINE: [number, number, number] = [122, 30, 50];
const ORANGE: [number, number, number] = [214, 116, 0];
const GRAY: [number, number, number] = [104, 106, 112];
const LIGHT_GRAY: [number, number, number] = [244, 245, 247];
const LIGHT_BLUE: [number, number, number] = [233, 240, 248];
const BLUE_SILHOUETTE: [number, number, number] = [86, 130, 178];
const CREAM: [number, number, number] = [252, 246, 237];
const ORANGE_SILHOUETTE: [number, number, number] = [232, 143, 40];
const DARK: [number, number, number] = [34, 36, 40];
const MARK_GRAY: [number, number, number] = [108, 110, 116];

// Marcas de origen: SOLO las excepciones (C/A). Los valores del equipo no
// llevan marca; la leyenda al pie lo aclara.
type Origin = "C" | "A";

const ORIGIN_LEGEND =
  "Valores del equipo salvo: C = calculado por la app; A = anotado por el evaluador.";

const FOOTER_TEXT =
  "Los resultados de bioimpedancia son estimaciones dependientes del dispositivo, sus ecuaciones, la hidratación y las condiciones de medición. " +
  "Deben interpretarse con otros antecedentes y evaluaciones. Los colores distinguen tipos de tejido; no representan una clasificación clínica.";

// ---------------------------------------------------------------------------
// Constantes de página (A4 vertical, pt).
// ---------------------------------------------------------------------------
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 36;
const CONTENT_W = PAGE_W - 2 * MARGIN;
// Reserva para el pie (aviso + leyenda + número de página).
const BOTTOM_LIMIT = PAGE_H - 92;

// ---------------------------------------------------------------------------
// Formato es-CR: coma decimal, un decimal (o los que se pidan).
// ---------------------------------------------------------------------------
function fmtCR(n: number | null | undefined, decimals = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toFixed(decimals).replace(".", ",");
}

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return String(Math.round(n));
}

function fmtDateTime(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  // Hora institucional (Costa Rica). Formato 24 h en UNA línea para que la
  // fecha de medición nunca se parta en dos renglones: "20/12/2026 · 10:31".
  const parts = new Intl.DateTimeFormat("es-CR", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} · ${get("hour")}:${get("minute")}`;
}

function fmtDateShort(d: Date): string {
  // dd/mm/aaaa en hora institucional (Costa Rica).
  return new Intl.DateTimeFormat("es-CR", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

// Frase para la persona evaluada según la calidad registrada (nunca la
// palabra "Precaución").
function qualityLabel(s: string): string {
  switch (s) {
    case "VERDE":
      return "Condiciones adecuadas";
    case "AMARILLO":
      return "Condiciones con observaciones";
    case "ROJO":
      return "Condiciones no óptimas; interpretar con cautela";
    default:
      return s;
  }
}

// Color del punto de calidad (verde / ámbar / rojo).
function qualityColor(s: string): [number, number, number] {
  switch (s) {
    case "VERDE":
      return [43, 122, 80];
    case "AMARILLO":
      return [204, 145, 0];
    case "ROJO":
      return [166, 47, 40];
    default:
      return GRAY;
  }
}

function sexLabel(s: string): string {
  return s === "MASCULINO" ? "Masculino" : s === "FEMENINO" ? "Femenino" : s;
}

// Cómo ingresaron los datos (recibidos por USB, digitados o importados).
function dataOriginLabel(o: string): string {
  switch (o) {
    case "USB":
      return "Recibidos por USB del equipo";
    case "MANUAL":
      return "Digitados por el evaluador";
    case "CSV":
      return "Importados de una exportación CSV";
    case "XLSX":
      return "Importados de una exportación XLSX";
    default:
      return o;
  }
}

// ---------------------------------------------------------------------------
// Logo institucional (public/cedersa-logo.jpg). Se lee una vez por proceso.
// ---------------------------------------------------------------------------
let logoCache: Uint8Array | null | undefined;
function loadLogo(): Uint8Array | null {
  if (logoCache !== undefined) return logoCache;
  try {
    const file = path.join(process.cwd(), "public", "cedersa-logo.jpg");
    logoCache = new Uint8Array(readFileSync(file));
  } catch {
    logoCache = null; // sin logo: no rompe el reporte
  }
  return logoCache;
}

// Marca de la UNA en texto (no hay archivo del logo en el repositorio).
// FÁCIL DE CAMBIAR POR UNA IMAGEN: reemplazar el cuerpo de esta función por
// doc.addImage(loadUnaLogo(), "PNG", x, y, w, h) con el mismo anclaje.
function drawUnaMark(doc: jsPDF, topY: number): void {
  const right = PAGE_W - MARGIN;
  doc.setTextColor(...WINE);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(23);
  doc.text("UNA", right, topY + 21, { align: "right" });
  doc.setFontSize(8);
  doc.text("UNIVERSIDAD NACIONAL", right, topY + 32, { align: "right" });
  doc.text("COSTA RICA", right, topY + 41, { align: "right" });
}

// Encabezado institucional (igual en todas las páginas). Devuelve la Y donde
// puede empezar el contenido.
function drawHeader(doc: jsPDF): number {
  // Logo CEDERSA a la izquierda: ~18 mm de ancho, manteniendo la proporción
  // de la imagen original (fuente de alta resolución: se ve nítido).
  const logo = loadLogo();
  if (logo) {
    try {
      const props = doc.getImageProperties(logo);
      const logoW = 51; // 18 mm
      const logoH = (logoW * props.height) / props.width;
      doc.addImage(logo, "JPEG", MARGIN, 24, logoW, logoH);
    } catch {
      // imagen corrupta: se omite sin romper el reporte
    }
  }
  // Nombre completo del centro a la derecha del logo, en azul marino.
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  const centerName =
    "Centro de Estudios para el Desarrollo del Rendimiento Físico y la Salud";
  // Si no cabe en una línea se reduce (mínimo 8 pt) y se envuelve.
  const textX = MARGIN + 62;
  let nameSize = 9;
  doc.setFontSize(nameSize);
  while (doc.getTextWidth(centerName) > 385 && nameSize > 8) {
    nameSize -= 0.25;
    doc.setFontSize(nameSize);
  }
  const nameLines = doc.splitTextToSize(centerName, 388);
  doc.text(nameLines.slice(0, 2), textX, 38);
  // Subtítulo gris debajo.
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text("Universidad Nacional · CIEMHCAVI", textX, 38 + nameLines.length * 11);
  // Marca de la UNA a la derecha, en color vino.
  drawUnaMark(doc, 26);
  // Línea horizontal vino a todo el ancho.
  doc.setDrawColor(...WINE);
  doc.setLineWidth(1.2);
  doc.line(MARGIN, 78, PAGE_W - MARGIN, 78);
  return 92;
}

// Título y subtítulo del reporte.
function drawTitle(doc: jsPDF, y: number): number {
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("Evaluación de composición corporal", MARGIN, y + 14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...GRAY);
  doc.text(
    "Resultados de evaluación · Distribución de masa magra y masa grasa por región corporal",
    MARGIN,
    y + 27
  );
  return y + 38;
}

// Título de sección (con nota opcional a la derecha, en gris).
function sectionHeading(doc: jsPDF, y: number, title: string, rightNote?: string): number {
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(title, MARGIN, y + 11);
  if (rightNote) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(rightNote, PAGE_W - MARGIN, y + 10, { align: "right" });
  }
  return y + 18;
}

// Marca de origen de una excepción (C/A) en superíndice: pequeña pero
// legible, en negrita para que no parezca una raya suelta.
function markOrigin(doc: jsPDF, x: number, y: number, origin: Origin): void {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...MARK_GRAY);
  doc.text(origin, x, y);
}

// Marca de una línea de puntos (evita dibujar fuera del margen).
function fitText(doc: jsPDF, text: string, maxW: number, minSize = 8): [string, number] {
  let size = doc.getFontSize();
  while (doc.getTextWidth(text) > maxW && size > minSize) {
    size -= 0.25;
    doc.setFontSize(size);
  }
  return [text, size];
}

// ---------------------------------------------------------------------------
// (c) Caja de datos: 5 columnas etiqueta arriba / valor en negrita.
// ---------------------------------------------------------------------------
function drawDataBox(doc: jsPDF, y: number, m: MeasurementWithRelations): number {
  const p = m.participant;
  const age = ageAt(p.birthDate, m.measuredAt);
  const boxH = 50;
  doc.setFillColor(...LIGHT_GRAY);
  doc.setDrawColor(...LIGHT_GRAY);
  doc.roundedRect(MARGIN, y, CONTENT_W, boxH, 5, 5, "F");

  type Col = { label: string; value: string; sub?: string; single?: boolean };
  const cols: Col[] = [
    { label: "Persona evaluada", value: p.fullName, sub: p.internalId },
    { label: "Edad", value: `${age} años` },
    { label: "Sexo", value: sexLabel(p.sex) },
    {
      label: "Estatura",
      value: `${fmtCR(m.heightCm ?? p.heightCm)} cm`,
    },
    // Fecha en formato 24 h, en UNA línea (nunca se parte en dos renglones).
    { label: "Fecha de medición", value: fmtDateTime(m.measuredAt), single: true },
  ];
  // La primera columna (nombre) es más ancha; el resto se reparte.
  const nameW = 138;
  const x0 = MARGIN + 12;
  const otherW = (CONTENT_W - 24 - nameW) / (cols.length - 1);
  let x = x0;
  cols.forEach((c, i) => {
    // Etiqueta arriba, en gris.
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(c.label, x, y + 15);
    // Valor en negrita (la fecha se ajusta para no partirse jamás).
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(...DARK);
    const maxW = i === 0 ? nameW - 6 : otherW - 8;
    const valueLines = c.single
      ? [fitText(doc, c.value, maxW, 8)[0]]
      : doc.splitTextToSize(c.value, maxW).slice(0, 2);
    doc.text(valueLines, x, y + 29);
    // Subdato (código interno) pequeño debajo del nombre.
    if (c.sub) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(...GRAY);
      doc.text(c.sub, x, y + 41);
    }
    x += i === 0 ? nameW : otherW;
  });
  return y + boxH + 10;
}

// ---------------------------------------------------------------------------
// (d) Resumen corporal: tarjetas con barra de color arriba.
// ---------------------------------------------------------------------------
interface CardDef {
  label: string;
  value: string;
  unit?: string;
  mark?: Origin;
  subline?: string;
  subMark?: Origin;
  bar: "navy" | "orange";
}

function drawCards(doc: jsPDF, y: number, cards: CardDef[]): number {
  if (cards.length === 0) return y;
  const H = 66;
  const gap = 10;
  const w = (CONTENT_W - gap * (cards.length - 1)) / cards.length;
  cards.forEach((c, i) => {
    const x = MARGIN + i * (w + gap);
    // Tarjeta blanca con borde suave.
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(214, 216, 220);
    doc.setLineWidth(0.7);
    doc.roundedRect(x, y, w, H, 4, 4, "FD");
    // Barra de color arriba.
    doc.setFillColor(...(c.bar === "orange" ? ORANGE : NAVY));
    doc.roundedRect(x, y, w, 4, 2, 2, "F");
    doc.setDrawColor(...(c.bar === "orange" ? ORANGE : NAVY));
    // Etiqueta.
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(c.label, x + 9, y + 19);
    // Valor grande + unidad + marca de origen.
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(...NAVY);
    doc.text(c.value, x + 9, y + 38);
    let after = x + 9 + doc.getTextWidth(c.value) + 3;
    if (c.unit) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(...GRAY);
      doc.text(c.unit, after, y + 38);
      after += doc.getTextWidth(c.unit) + 2;
    }
    if (c.mark) markOrigin(doc, after, y + 38 - 5, c.mark);
    // Sublínea (IMC, % de grasa, agua intra/extra).
    if (c.subline) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(...GRAY);
      doc.text(c.subline, x + 9, y + 53);
      if (c.subMark) {
        const wSub = doc.getTextWidth(c.subline);
        markOrigin(doc, x + 9 + wSub + 2, y + 53 - 3.5, c.subMark);
      }
    }
  });
  return y + H + 12;
}

// ---------------------------------------------------------------------------
// (e) Análisis por segmentos: panel con silueta humana y 5 recuadros.
// ---------------------------------------------------------------------------
interface SegBox {
  label: string;
  kg: number | null | undefined;
  pct: number | null | undefined;
  side: "left-top" | "right-top" | "left-bottom" | "right-bottom" | "trunk";
}

// Panel segmental con una figura humana frontal completa y reconocible:
// cabeza, cuello, hombros, torso, brazos a los lados del cuerpo, manos,
// cadera, dos piernas y pies, centrada en el panel. Los recuadros de brazos
// y piernas van FUERA de la figura (a izquierda y derecha), unidos con una
// línea fina al brazo o pierna correspondiente; el recuadro del tronco se
// apoya sobre la parte baja del torso, sin tapar la cabeza ni los brazos.
// DERECHA e IZQUIERDA van en una fila propia encima de la figura, sin nada
// encima. Vista anterior: el lado DERECHO de la persona queda a la IZQUIERDA
// del lector; los recuadros y sus valores respetan esa correspondencia.
function drawSegmentalPanel(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: {
    title: string;
    bg: [number, number, number];
    silhouette: [number, number, number];
    boxes: SegBox[];
    footnote: string;
  }
): void {
  doc.setFillColor(...opts.bg);
  doc.setDrawColor(214, 216, 220);
  doc.setLineWidth(0.7);
  doc.roundedRect(x, y, w, h, 6, 6, "FD");
  // Título del panel (valores del equipo: sin marca de origen).
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...NAVY);
  doc.text(opts.title, x + 12, y + 15);
  // Fila propia de lateralidad, encima de la figura y sin nada encima.
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text("DERECHA", x + 12, y + 28);
  doc.text("IZQUIERDA", x + w - 12, y + 28, { align: "right" });

  const cx = x + w / 2;
  const figTop = y + 36; // borde superior de la cabeza
  const col = opts.silhouette;
  const trunk = opts.boxes.find((b) => b.side === "trunk");
  const bw = 74;
  const bh = 34;

  // --- Figura humana frontal completa --------------------------------------
  doc.setFillColor(...col);
  // Cabeza y cuello.
  doc.circle(cx, figTop + 7, 7, "F");
  doc.rect(cx - 2.5, figTop + 13.5, 5, 4.5, "F");
  // Torso: hombros anchos, cintura y cadera.
  polygon(
    doc,
    [
      [cx - 14, figTop + 20],
      [cx + 14, figTop + 20],
      [cx + 15, figTop + 27],
      [cx + 10.5, figTop + 49],
      [cx + 12, figTop + 68],
      [cx - 12, figTop + 68],
      [cx - 10.5, figTop + 49],
      [cx - 15, figTop + 27],
    ],
    col
  );
  // Brazos a los lados, ligeramente separados del cuerpo, con manos.
  polygon(
    doc,
    [
      [cx - 14, figTop + 21],
      [cx - 8.5, figTop + 24],
      [cx - 32, figTop + 48],
      [cx - 38, figTop + 49],
    ],
    col
  );
  polygon(
    doc,
    [
      [cx + 14, figTop + 21],
      [cx + 8.5, figTop + 24],
      [cx + 32, figTop + 48],
      [cx + 38, figTop + 49],
    ],
    col
  );
  doc.circle(cx - 39.5, figTop + 52.5, 3.3, "F"); // mano del lado derecho
  doc.circle(cx + 39.5, figTop + 52.5, 3.3, "F"); // mano del lado izquierdo
  // Dos piernas y pies.
  polygon(
    doc,
    [
      [cx - 12, figTop + 68],
      [cx - 4.5, figTop + 68],
      [cx - 5.5, figTop + 101],
      [cx - 12.5, figTop + 101],
    ],
    col
  );
  polygon(
    doc,
    [
      [cx + 4.5, figTop + 68],
      [cx + 12, figTop + 68],
      [cx + 12.5, figTop + 101],
      [cx + 5.5, figTop + 101],
    ],
    col
  );
  doc.roundedRect(cx - 18, figTop + 101, 13, 4.5, 2, 2, "F"); // pie derecho
  doc.roundedRect(cx + 5, figTop + 101, 13, 4.5, 2, 2, "F"); // pie izquierdo

  // --- Recuadros de valores --------------------------------------------------
  // Columnas laterales pegadas a los bordes del panel (o cerca de la figura
  // cuando el panel es ancho) para que las líneas conectoras sean cortas.
  const leftX = Math.max(x + 8, cx - 198);
  const rightX = Math.min(x + w - 8 - bw, cx + 124);
  // Recuadro blanco con etiqueta arriba y valores centrados.
  const drawValueBox = (bx: number, by: number, b: SegBox, boxW: number) => {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(205, 207, 213);
    doc.setLineWidth(0.6);
    doc.roundedRect(bx, by, boxW, bh, 3, 3, "FD");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(b.label, bx + boxW / 2, by + 12, { align: "center" });
    const kgText = b.kg != null ? `${fmtCR(b.kg)} kg` : "";
    const pctText = b.pct != null ? `${fmtCR(b.pct)} %` : "";
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...DARK);
    // El valor en una línea si cabe (ajustando el cuerpo, mínimo 8 pt);
    // si no, en dos líneas (kg arriba, porcentaje abajo).
    let size = 8.5;
    doc.setFontSize(size);
    const oneLine = [kgText, pctText].filter(Boolean).join(" · ");
    while (doc.getTextWidth(oneLine) > boxW - 8 && size > 8) {
      size -= 0.25;
      doc.setFontSize(size);
    }
    if (doc.getTextWidth(oneLine) <= boxW - 8) {
      doc.text(oneLine, bx + boxW / 2, by + 25, { align: "center" });
    } else {
      if (kgText) doc.text(kgText, bx + boxW / 2, by + 22, { align: "center" });
      if (pctText) doc.text(pctText, bx + boxW / 2, by + 31, { align: "center" });
    }
  };
  const armBoxes = opts.boxes.filter((b) => b.side.endsWith("-top"));
  const legBoxes = opts.boxes.filter((b) => b.side.endsWith("-bottom"));
  // Líneas conectoras primero (los recuadros van encima).
  doc.setDrawColor(180, 182, 188);
  doc.setLineWidth(0.5);
  for (const b of armBoxes) {
    const fromLeft = b.side.startsWith("left");
    const edgeX = fromLeft ? leftX + bw : rightX;
    doc.line(edgeX, y + 59, fromLeft ? cx - 24 : cx + 24, y + 72);
  }
  for (const b of legBoxes) {
    const fromLeft = b.side.startsWith("left");
    const startX = fromLeft ? leftX + bw - 12 : rightX + 12;
    // Sale de la parte baja del recuadro y llega por debajo del recuadro
    // del tronco hasta la pierna correspondiente.
    doc.line(startX, y + 122, fromLeft ? cx - 12 : cx + 12, y + 130);
  }
  for (const b of armBoxes) {
    drawValueBox(b.side.startsWith("left") ? leftX : rightX, y + 42, b, bw);
  }
  for (const b of legBoxes) {
    drawValueBox(b.side.startsWith("left") ? leftX : rightX, y + 88, b, bw);
  }
  // Tronco: recuadro blanco sobre la parte baja del torso, sin tocar la
  // cabeza ni los brazos (terminan antes, a los costados).
  if (trunk) {
    drawValueBox(cx - 35, y + 86, trunk, 70);
  }
  // Nota al pie del panel.
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text(doc.splitTextToSize(opts.footnote, w - 24), x + 12, y + h - 21);
}

function polygon(
  doc: jsPDF,
  pts: [number, number][],
  color: [number, number, number]
): void {
  // doc.lines recibe deltas desde el punto inicial.
  const [x0, y0] = pts[0];
  const deltas: [number, number][] = [];
  for (let i = 1; i < pts.length; i++) {
    deltas.push([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]);
  }
  // Cerrar el polígono.
  deltas.push([x0 - pts[pts.length - 1][0], y0 - pts[pts.length - 1][1]]);
  doc.setFillColor(...color);
  doc.lines(deltas, x0, y0, [1, 1], "F", true);
}

function collectSegBoxes(
  kg: SegmentalValues | null | undefined,
  pct: SegmentalValues | null | undefined,
  titles: Record<keyof SegmentalValues, string>
): SegBox[] {
  const order: (keyof SegmentalValues)[] = [
    "rightArm",
    "leftArm",
    "trunk",
    "rightLeg",
    "leftLeg",
  ];
  const sides: Record<keyof SegmentalValues, SegBox["side"]> = {
    rightArm: "left-top",
    leftArm: "right-top",
    trunk: "trunk",
    rightLeg: "left-bottom",
    leftLeg: "right-bottom",
  };
  const out: SegBox[] = [];
  for (const key of order) {
    const k = kg?.[key];
    const q = pct?.[key];
    if (k == null && q == null) continue;
    out.push({ label: titles[key], kg: k, pct: q, side: sides[key] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// (f) Indicadores complementarios: recuadros pequeños en fila.
// ---------------------------------------------------------------------------
function drawComplementary(doc: jsPDF, y: number, items: { label: string; value: string; mark?: Origin }[]): number {
  if (items.length === 0) return y;
  const H = 40;
  const gap = 8;
  const w = (CONTENT_W - gap * (items.length - 1)) / items.length;
  items.forEach((it, i) => {
    const x = MARGIN + i * (w + gap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(214, 216, 220);
    doc.setLineWidth(0.7);
    doc.roundedRect(x, y, w, H, 4, 4, "FD");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    // Etiqueta (puede ocupar hasta 2 líneas).
    const labelLines = doc.splitTextToSize(it.label, w - 12).slice(0, 2);
    labelLines.forEach((l: string, k: number) =>
      doc.text(l, x + 7, y + 12 + k * 9)
    );
    const valueY = y + Math.max(labelLines.length * 9, 10) + 20;
    const [val] = fitText(doc, it.value, w - 30);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...NAVY);
    doc.text(val, x + 7, valueY);
    if (it.mark) {
      const vw = doc.getTextWidth(val);
      markOrigin(doc, x + 7 + vw + 2, valueY - 3.5, it.mark);
    }
  });
  return y + H + 12;
}

// ---------------------------------------------------------------------------
// (g) Equipo y trazabilidad / Condiciones de medición.
// ---------------------------------------------------------------------------
function drawInfoBoxes(doc: jsPDF, y: number, m: MeasurementWithRelations): number {
  const w = (CONTENT_W - 10) / 2;
  const c = m.conditions;

  // Frases afirmativas de lo que se cumplió (sin dobles negaciones); lo
  // que no se cumplió va en una línea aparte; lo no registrado se omite.
  const met: string[] = [];
  const notMet: string[] = [];
  if (c) {
    if (c.hydrated != null) {
      if (c.hydrated) met.push("Hidratación adecuada");
      else notMet.push("hidratación adecuada");
    }
    if (c.recentExercise != null) {
      if (!c.recentExercise) met.push("Sin ejercicio reciente");
      else notMet.push("sin ejercicio reciente");
    }
    if (c.recentFood != null) {
      if (!c.recentFood) met.push("Sin alimentación reciente");
      else notMet.push("sin alimentación reciente");
    }
    if (c.recentAlcohol != null) {
      if (!c.recentAlcohol) met.push("Sin alcohol reciente");
      else notMet.push("sin alcohol reciente");
    }
    if (c.voidedBladder != null) {
      if (c.voidedBladder) met.push("Vejiga vaciada");
      else notMet.push("vejiga vaciada");
    }
    if (c.edema != null) {
      if (!c.edema) met.push("Sin edema");
      else notMet.push("sin edema");
    }
    if (c.removedMetal != null) {
      if (c.removedMetal) met.push("Metal retirado");
      else notMet.push("metal retirado");
    }
    if (c.correctPosture != null) {
      if (c.correctPosture) met.push("Postura correcta");
      else notMet.push("postura correcta");
    }
    if (c.followedProtocol != null) {
      if (c.followedProtocol) met.push("Protocolo seguido");
      else notMet.push("protocolo seguido");
    }
  }

  // Medir las líneas envueltas para dimensionar ambas cajas por igual.
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  const wrap = (t: string) => doc.splitTextToSize(t, w - 22) as string[];
  const equipoLines = [
    `Modelo: ${m.device.manufacturer} ${m.device.model}`,
    `Tipo de BIA: ${m.device.biaType}`,
    `Ingreso de datos: ${dataOriginLabel(m.dataOrigin)}`,
  ].flatMap(wrap);
  const metLines = met.length ? wrap(met.join(" · ")) : [];
  const notMetLines = notMet.length ? wrap(`No se cumplió: ${notMet.join(" · ")}`) : [];
  const notesLines = c?.notes ? wrap(`Notas: ${c.notes}`) : [];
  const quality = qualityLabel(m.qualityScore);
  // Línea de calidad (1) + frases cumplidas + no cumplidas + notas.
  const condCount =
    (quality ? 1 : 0) + metLines.length + notMetLines.length + notesLines.length;
  const H = Math.max(74, 30 + Math.max(equipoLines.length, condCount) * 10.5 + 10);

  // Caja izquierda: equipo y trazabilidad.
  doc.setFillColor(...LIGHT_GRAY);
  doc.setDrawColor(...LIGHT_GRAY);
  doc.roundedRect(MARGIN, y, w, H, 5, 5, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...NAVY);
  doc.text("Equipo y trazabilidad", MARGIN + 10, y + 15);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  equipoLines.forEach((l, i) => doc.text(l, MARGIN + 10, y + 30 + i * 10.5));

  // Caja derecha: condiciones de medición registradas.
  const x2 = MARGIN + w + 10;
  doc.setFillColor(...LIGHT_GRAY);
  doc.setDrawColor(...LIGHT_GRAY);
  doc.roundedRect(x2, y, w, H, 5, 5, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...NAVY);
  doc.text("Condiciones de medición", x2 + 10, y + 15);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  let ly = y + 30;
  if (quality) {
    // Punto de color + frase de calidad para la persona evaluada.
    doc.setFillColor(...qualityColor(m.qualityScore));
    doc.circle(x2 + 13, ly - 2.5, 2.6, "F");
    doc.setTextColor(...DARK);
    doc.text(`Calidad: ${quality}`, x2 + 19, ly);
    ly += 10.5;
  }
  doc.setTextColor(...GRAY);
  metLines.forEach((l) => {
    doc.text(l, x2 + 10, ly);
    ly += 10.5;
  });
  notMetLines.forEach((l) => {
    doc.text(l, x2 + 10, ly);
    ly += 10.5;
  });
  notesLines.forEach((l) => {
    doc.text(l, x2 + 10, ly);
    ly += 10.5;
  });
  return y + H + 12;
}

// ---------------------------------------------------------------------------
// (i, primera parte) Estimación por ecuación.
// ---------------------------------------------------------------------------
function drawEquationSection(doc: jsPDF, y: number, m: MeasurementWithRelations): number {
  const eq = m.equation;
  // Filas medias (R, Xc, ángulo de fase) y calculadas; se omiten las vacías.
  // R/Xc digitados a mano = anotados por el evaluador (A); del equipo, sin
  // marca (son valores del dispositivo).
  type Row = { label: string; value: string; mark?: Origin };
  const rows: Row[] = [];
  const measuredMark: Origin | undefined =
    m.dataOrigin === "MANUAL" ? "A" : undefined;
  if (m.resistanceR != null)
    rows.push({ label: "Resistencia (R)", value: `${fmtCR(m.resistanceR)} ohm`, mark: measuredMark });
  if (m.reactanceXc != null)
    rows.push({ label: "Reactancia (Xc)", value: `${fmtCR(m.reactanceXc)} ohm`, mark: measuredMark });
  const phase = m.phaseAngleDeg ?? m.calcPhaseAngle;
  if (phase != null)
    rows.push({
      label: "Ángulo de fase",
      value: `${fmtCR(phase)} °`,
      mark: m.phaseAngleDeg != null ? measuredMark : "C",
    });
  if (m.calcFFM != null) rows.push({ label: "Masa libre de grasa (FFM)", value: `${fmtCR(m.calcFFM)} kg`, mark: "C" });
  if (m.calcFM != null) rows.push({ label: "Masa grasa (FM)", value: `${fmtCR(m.calcFM)} kg`, mark: "C" });
  if (m.calcFatPercent != null) rows.push({ label: "Porcentaje de grasa", value: `${fmtCR(m.calcFatPercent)} %`, mark: "C" });
  if (m.calcFFMI != null) rows.push({ label: "FFMI", value: `${fmtCR(m.calcFFMI)} kg/m²`, mark: "C" });
  if (eq == null && rows.length === 0) return y;
  // Nota de origen a la derecha del título: solo las excepciones presentes.
  const marks = new Set<Origin>();
  rows.forEach((r) => {
    if (r.mark) marks.add(r.mark);
  });
  y = sectionHeading(
    doc,
    y,
    "Estimación por ecuación",
    originNoteText(rows.some((r) => !r.mark), marks)
  );
  // Un poco más de espacio entre el título y la línea de la ecuación.
  let boxY = y + 6;
  if (eq) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    const eqLine = `Ecuación: ${eq.name} · ${eq.authors} (${eq.year})`;
    doc.text(doc.splitTextToSize(eqLine, CONTENT_W).slice(0, 2), MARGIN, y + 8);
    boxY = y + 22;
  }
  if (rows.length === 0) return boxY + 4;

  // Caja con las filas en dos columnas (para ocupar menos alto).
  const H = Math.ceil(rows.length / 2) * 18 + 16;
  doc.setFillColor(...LIGHT_GRAY);
  doc.setDrawColor(...LIGHT_GRAY);
  doc.roundedRect(MARGIN, boxY, CONTENT_W, H, 5, 5, "F");
  const colW = CONTENT_W / 2;
  rows.forEach((r, i) => {
    const cx = MARGIN + (i % 2) * colW + 12;
    const cy = boxY + 22 + Math.floor(i / 2) * 18;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(r.label, cx, cy);
    // Valor pegado al borde derecho de la columna, con su marca de origen
    // a continuación (sin invadir la columna vecina).
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...DARK);
    const valueX = cx + colW - 58;
    doc.text(r.value, valueX, cy);
    if (r.mark) markOrigin(doc, valueX + doc.getTextWidth(r.value) + 2, cy - 3.5, r.mark);
  });
  return boxY + H + 14;
}

// Altura estimada de la sección de ecuación (para decidir el salto de página).
function equationSectionHeight(m: MeasurementWithRelations): number {
  const eq = m.equation;
  const count =
    (m.resistanceR != null ? 1 : 0) +
    (m.reactanceXc != null ? 1 : 0) +
    (m.phaseAngleDeg != null || m.calcPhaseAngle != null ? 1 : 0) +
    (m.calcFFM != null ? 1 : 0) +
    (m.calcFM != null ? 1 : 0) +
    (m.calcFatPercent != null ? 1 : 0) +
    (m.calcFFMI != null ? 1 : 0);
  const boxH = count === 0 ? 0 : Math.ceil(count / 2) * 18 + 16;
  return 18 + (eq ? 22 + boxH + 14 : 6 + boxH + 14);
}

// ---------------------------------------------------------------------------
// (i, segunda parte) Historial: tabla + gráficos de líneas.
// ---------------------------------------------------------------------------
function drawHistory(doc: jsPDF, y: number, rows: HistoryRow[]): number {
  y = sectionHeading(
    doc,
    y,
    "Historial",
    "Últimas 6 evaluaciones, hasta la de este reporte"
  );
  // Tabla: fecha, peso, masa musculoesquelética, masa grasa, % grasa.
  const headers = ["Fecha", "Peso", "Masa musculoesquelética", "Masa grasa", "% de grasa"];
  // colX: borde izquierdo de Fecha y borde derecho de las demás columnas.
  const colX = [MARGIN, MARGIN + 120, MARGIN + 300, MARGIN + 425, MARGIN + CONTENT_W];
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...NAVY);
  headers.forEach((h, i) => {
    // Encabezados alineados igual que sus valores: todo a la derecha salvo
    // la fecha (izquierda, con el mismo desplazamiento que sus valores).
    if (i === 0) doc.text(h, colX[i] + 4, y + 9);
    else doc.text(h, colX[i], y + 9, { align: "right" });
  });
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(0.8);
  doc.line(MARGIN, y + 13, PAGE_W - MARGIN, y + 13);
  let ry = y + 13;
  rows.forEach((r, idx) => {
    const isCurrent = idx === rows.length - 1;
    if (isCurrent) {
      doc.setFillColor(...LIGHT_GRAY);
      doc.rect(MARGIN, ry, CONTENT_W, 15, "F");
    }
    const fm = r.calcFM ?? r.inbodyFatMass;
    const pct = r.calcFatPercent ?? r.inbodyFatPercent;
    const cells = [
      fmtDateShort(new Date(r.measuredAt)),
      r.weightKg != null ? `${fmtCR(r.weightKg)} kg` : "—",
      r.inbodyMuscleMass != null ? `${fmtCR(r.inbodyMuscleMass)} kg` : "—",
      fm != null ? `${fmtCR(fm)} kg` : "—",
      pct != null ? `${fmtCR(pct)} %` : "—",
    ];
    doc.setFont("helvetica", isCurrent ? "bold" : "normal");
    doc.setFontSize(8);
    doc.setTextColor(...DARK);
    cells.forEach((cell, i) => {
      if (i === 0) doc.text(cell, colX[i] + 4, ry + 11);
      else doc.text(cell, colX[i], ry + 11, { align: "right" });
    });
    ry += 15;
    doc.setDrawColor(226, 228, 232);
    doc.setLineWidth(0.5);
    doc.line(MARGIN, ry, PAGE_W - MARGIN, ry);
  });
  y = ry + 12;

  // Gráficos de líneas simples: peso y % de grasa, lado a lado.
  const chartW = (CONTENT_W - 10) / 2;
  const chartH = 92;
  const weights = rows.map((r) => r.weightKg);
  const fatPercents = rows.map((r) => r.calcFatPercent ?? r.inbodyFatPercent);
  drawLineChart(doc, MARGIN, y, chartW, chartH, "Peso (kg)", weights, NAVY, false);
  drawLineChart(doc, MARGIN + chartW + 10, y, chartW, chartH, "% de grasa", fatPercents, ORANGE, true);
  return y + chartH + 10;
}

// Gráfico de líneas simple: eje, línea, puntos y su valor. Sin números en
// los ejes (el valor exacto acompaña a cada punto) y con un rango vertical
// mínimo de ±2 alrededor de los datos, para no exagerar cambios pequeños.
function drawLineChart(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  values: (number | null)[],
  color: [number, number, number],
  asPercent: boolean
): void {
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(214, 216, 220);
  doc.setLineWidth(0.7);
  doc.roundedRect(x, y, w, h, 4, 4, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...NAVY);
  doc.text(title, x + 8, y + 12);
  const pts = values
    .map((v, i) => ({ v, i }))
    .filter((p): p is { v: number; i: number } => p.v != null && Number.isFinite(p.v));
  if (pts.length < 2) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text("Sin datos suficientes para graficar.", x + 8, y + h / 2);
    return;
  }
  // Rango con margen mínimo de ±2 (kg o puntos porcentuales) alrededor de
  // los datos: los cambios pequeños se ven pequeños.
  const allValues = pts.map((p) => p.v);
  const lo = Math.min(...allValues) - 2;
  const hi = Math.max(...allValues) + 2;
  const span = hi - lo;
  const top = y + 22;
  const bottom = y + h - 16;
  const left = x + 14;
  const right = x + w - 12;
  const n = values.length;
  const px = (i: number) => left + (n === 1 ? 0 : ((right - left) * i) / (n - 1));
  const py = (v: number) => bottom - ((bottom - top) * (v - lo)) / span;
  // Ejes (sin números: el valor exacto acompaña a cada punto).
  doc.setDrawColor(200, 202, 208);
  doc.setLineWidth(0.5);
  doc.line(left - 6, bottom, right, bottom);
  doc.line(left - 6, bottom, left - 6, top - 4);
  // Línea de la serie.
  doc.setDrawColor(...color);
  doc.setLineWidth(1.1);
  pts.forEach((p, k) => {
    if (k === 0) return;
    const prev = pts[k - 1];
    doc.line(px(prev.i), py(prev.v), px(p.i), py(p.v));
  });
  // Puntos y su valor. En un mínimo local (la línea pasa por encima del
  // punto) la etiqueta va DEBAJO para no montarse con la línea.
  pts.forEach((p, k) => {
    doc.setFillColor(...color);
    doc.circle(px(p.i), py(p.v), 1.7, "F");
    const prev = pts[k - 1];
    const next = pts[k + 1];
    const isLocalMin =
      (prev === undefined || prev.v > p.v) && (next === undefined || next.v > p.v);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...DARK);
    const label = asPercent ? `${fmtCR(p.v)} %` : fmtCR(p.v);
    doc.text(label, px(p.i), isLocalMin ? py(p.v) + 12 : py(p.v) - 6, {
      align: "center",
    });
  });
}

// Altura estimada del historial (para el salto de página).
function historyHeight(rows: HistoryRow[]): number {
  return 18 + 13 + rows.length * 15 + 12 + 92 + 10;
}

// ---------------------------------------------------------------------------
// Pie de página: aviso, leyenda de orígenes y número de página.
// ---------------------------------------------------------------------------
function drawFooters(doc: jsPDF, generatedAt: Date): void {
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    // Aviso en dos líneas con interlineado holgado; la leyenda y el número
    // de página van más abajo, sin montarse entre sí.
    const footerLines = doc
      .splitTextToSize(FOOTER_TEXT, CONTENT_W)
      .slice(0, 2);
    footerLines.forEach((l: string, k: number) =>
      doc.text(l, MARGIN, PAGE_H - 64 + k * 10.5)
    );
    doc.text(ORIGIN_LEGEND, MARGIN, PAGE_H - 37);
    doc.text(
      `Página ${i} de ${pages} · Generado ${fmtDateTime(generatedAt)} · CEDERSA`,
      PAGE_W - MARGIN,
      PAGE_H - 18,
      { align: "right" }
    );
  }
}

// ---------------------------------------------------------------------------
// Generación principal.
// ---------------------------------------------------------------------------
export function generateMeasurementPdf(
  measurement: MeasurementWithRelations,
  options: PdfOptions = {}
): Buffer {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const m = measurement;
  const p = m.participant;
  const decoded = decodeInBodyRaw(m.inbodyRawJson);
  const eff = effectiveComposition(m, p.heightCm);

  // ---- Página 1 ----------------------------------------------------------
  let y = drawHeader(doc);
  y = drawTitle(doc, y);
  y = drawDataBox(doc, y, m);

  // (d) Resumen corporal: tarjetas solo con lo que existe. Los valores del
  // equipo van sin marca; solo se marcan las excepciones (C/A).
  const originOfWeight: Origin | undefined =
    m.dataOrigin === "MANUAL" ? "A" : undefined;
  const cards: CardDef[] = [];
  if (m.weightKg != null) {
    const h = m.heightCm ?? p.heightCm;
    const imc = h != null && h > 0 ? m.weightKg / ((h / 100) * (h / 100)) : null;
    cards.push({
      label: "Peso corporal",
      value: fmtCR(m.weightKg),
      unit: "kg",
      mark: originOfWeight,
      subline: imc != null ? `IMC ${fmtCR(imc)} kg/m²` : undefined,
      subMark: imc != null ? "C" : undefined,
      bar: "navy",
    });
  }
  const smm = m.inbodyMuscleMass ?? decoded?.smmKg ?? null;
  if (smm != null) {
    cards.push({
      label: "Masa musculoesquelética",
      value: fmtCR(smm),
      unit: "kg",
      bar: "navy",
    });
  }
  if (eff.fm != null) {
    cards.push({
      label: "Masa grasa corporal",
      value: fmtCR(eff.fm),
      unit: "kg",
      mark: eff.fmSource === "Ecuación" ? "C" : undefined,
      subline:
        eff.fatPercent != null
          ? `% de grasa ${fmtCR(eff.fatPercent)} %`
          : undefined,
      subMark:
        eff.fatPercent != null && eff.fatPercentSource === "Ecuación"
          ? "C"
          : undefined,
      bar: "orange",
    });
  }
  const tbw = m.inbodyTBW ?? m.calcTBW ?? null;
  if (tbw != null) {
    const intraExtra =
      m.inbodyICW != null && m.inbodyECW != null
        ? `Intra ${fmtCR(m.inbodyICW)} L · Extra ${fmtCR(m.inbodyECW)} L`
        : "Agua intra y extracelular";
    cards.push({
      label: "Agua corporal total",
      value: fmtCR(tbw),
      unit: "L",
      mark: m.inbodyTBW != null ? undefined : "C",
      subline: intraExtra,
      bar: "navy",
    });
  }
  if (cards.length > 0) {
    y = sectionHeading(doc, y, "Resumen corporal", cardsOriginNote(cards));
    y = drawCards(doc, y, cards);
  } else {
    y = sectionHeading(doc, y, "Resumen corporal");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(
      "Sin valores de resumen corporal registrados en esta medición.",
      MARGIN,
      y + 4
    );
    y += 16;
  }

  // (e) Análisis por segmentos corporales (solo si hay datos segmentales).
  const segTitles: Record<keyof SegmentalValues, string> = {
    rightArm: "Brazo derecho",
    leftArm: "Brazo izquierdo",
    trunk: "Tronco",
    rightLeg: "Pierna derecha",
    leftLeg: "Pierna izquierda",
  };
  const leanBoxes = collectSegBoxes(
    decoded?.segmental?.leanKg,
    decoded?.segmental?.leanPct,
    segTitles
  );
  const fatBoxes = collectSegBoxes(
    decoded?.segmental?.fatKg,
    decoded?.segmental?.fatPct,
    segTitles
  );
  if (leanBoxes.length > 0 || fatBoxes.length > 0) {
    y = sectionHeading(
      doc,
      y,
      "Análisis por segmentos corporales",
      "Vista anterior · Lateralidad de la persona evaluada"
    );
    const panelH = 180;
    if (leanBoxes.length > 0 && fatBoxes.length > 0) {
      const w = (CONTENT_W - 10) / 2;
      drawSegmentalPanel(doc, MARGIN, y, w, panelH, {
        title: "Masa magra segmental",
        bg: LIGHT_BLUE,
        silhouette: BLUE_SILHOUETTE,
        boxes: leanBoxes,
        footnote: "100 % = valor esperado según la referencia del dispositivo.",
      });
      drawSegmentalPanel(doc, MARGIN + w + 10, y, w, panelH, {
        title: "Masa grasa segmental",
        bg: CREAM,
        silhouette: ORANGE_SILHOUETTE,
        boxes: fatBoxes,
        footnote: "Estimación de grasa segmental proporcionada por el equipo.",
      });
    } else {
      // Un solo panel: ocupa el ancho completo.
      const only = leanBoxes.length > 0 ? leanBoxes : fatBoxes;
      drawSegmentalPanel(doc, MARGIN, y, CONTENT_W, panelH, {
        title:
          leanBoxes.length > 0
            ? "Masa magra segmental"
            : "Masa grasa segmental",
        bg: leanBoxes.length > 0 ? LIGHT_BLUE : CREAM,
        silhouette:
          leanBoxes.length > 0 ? BLUE_SILHOUETTE : ORANGE_SILHOUETTE,
        boxes: only,
        footnote:
          leanBoxes.length > 0
            ? "100 % = valor esperado según la referencia del dispositivo."
            : "Estimación de grasa segmental proporcionada por el equipo.",
      });
    }
    y += panelH + 12;
  }

  // (f) Indicadores complementarios (solo se marcan las excepciones).
  const comp: { label: string; value: string; mark?: Origin }[] = [];
  if (eff.ffm != null) {
    comp.push({
      label: "Masa libre de grasa",
      value: `${fmtCR(eff.ffm)} kg`,
      mark: eff.ffmSource === "Ecuación" ? "C" : undefined,
    });
  }
  if (decoded?.softLeanMassKg != null) {
    comp.push({
      label: "Masa magra blanda",
      value: `${fmtCR(decoded.softLeanMassKg)} kg`,
    });
  }
  if (decoded?.bmrKcal != null) {
    comp.push({
      label: "Metabolismo basal",
      value: `${fmtInt(decoded.bmrKcal)} kcal/día`,
    });
  }
  if (decoded?.whr != null) {
    comp.push({
      label: "Índice cintura-cadera",
      value: fmtCR(decoded.whr, 2),
    });
  }
  if (m.inbodyVisceralFat != null) {
    // El InBody 230 no la entrega por USB: si está, la anotó el evaluador;
    // en importaciones viene del archivo (valor del equipo, sin marca).
    comp.push({
      label: "Grasa visceral",
      value: `Nivel ${fmtInt(m.inbodyVisceralFat)}`,
      mark: m.dataOrigin === "USB" || m.dataOrigin === "MANUAL" ? "A" : undefined,
    });
  }
  if (comp.length > 0) {
    const compMarks = new Set<Origin>();
    comp.forEach((it) => {
      if (it.mark) compMarks.add(it.mark);
    });
    y = sectionHeading(
      doc,
      y,
      "Indicadores complementarios",
      originNoteText(comp.some((it) => !it.mark), compMarks)
    );
    y = drawComplementary(doc, y, comp);
  }

  // (g) Equipo y condiciones.
  y = drawInfoBoxes(doc, y, m);

  // ---- Secciones de la página 2 (si aplican) -----------------------------
  // Estimación por ecuación: si hay ecuación aplicada o valores calculados.
  const eqApplies =
    m.equation != null ||
    [m.calcFFM, m.calcFM, m.calcFatPercent, m.calcFFMI].some((v) => v != null);
  if (eqApplies) {
    const needed = equationSectionHeight(m);
    if (y + needed > BOTTOM_LIMIT) {
      doc.addPage();
      y = drawHeader(doc);
    }
    y = drawEquationSection(doc, y, m);
  }

  // Historial: 2 o más evaluaciones no reemplazadas (últimas 6, hasta la actual).
  const history = options.history || [];
  if (history.length >= 2) {
    const rows = history.slice(-6);
    const needed = historyHeight(rows);
    if (y + needed > BOTTOM_LIMIT) {
      doc.addPage();
      y = drawHeader(doc);
    }
    y = drawHistory(doc, y, rows);
  }

  drawFooters(doc, new Date());
  return Buffer.from(doc.output("arraybuffer"));
}

// Nota "Origen:" de una sección (a la derecha del título, en gris): los
// valores del equipo van sin marca, así que la nota solo menciona las
// excepciones presentes en esa sección.
function originNoteText(
  hasDeviceValues: boolean,
  marks: Set<Origin>
): string | undefined {
  if (marks.size === 0) return undefined;
  const parts: string[] = [];
  if (marks.has("C")) parts.push("C = calculado por la app");
  if (marks.has("A")) parts.push("A = anotado por el evaluador");
  return hasDeviceValues
    ? `Origen: valores del equipo salvo ${parts.join(" · ")}`
    : `Origen: ${parts.join(" · ")}`;
}

// Nota de origen del resumen corporal a partir de sus tarjetas.
function cardsOriginNote(cards: CardDef[]): string | undefined {
  const marks = new Set<Origin>();
  let hasDevice = false;
  for (const c of cards) {
    if (c.mark) marks.add(c.mark);
    else hasDevice = true;
    if (c.subline) {
      if (c.subMark) marks.add(c.subMark);
      else hasDevice = true;
    }
  }
  return originNoteText(hasDevice, marks);
}
