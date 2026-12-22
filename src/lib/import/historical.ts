// Importación de evaluaciones históricas desde CSV/Excel (tanda 8).
// ============================================================================
// Solo servidor (usa la base de datos). Lo usa POST
// /api/measurements/import-inbody en sus dos modos:
//   - "preview": analiza el archivo y devuelve cada fila con su estado, SIN
//     escribir nada;
//   - "commit": vuelve a analizar el MISMO archivo (no se confía en lo que
//     diga el cliente) y guarda solo las filas válidas que se eligieron.
//
// Reglas de cada fila (las de error impiden guardarla):
//   - ficha: por código interno (columna ID) o, si no aparece, por cédula;
//     no se crean fichas nuevas;
//   - la ficha debe tener consentimiento de SERVICIO vigente (tanda 9);
//   - fecha obligatoria, existente, no futura, no anterior al nacimiento
//     (caso A3: antes todo quedaba con la fecha de hoy);
//   - peso obligatorio; todos los valores dentro de los rangos plausibles de
//     src/lib/measurements/validate.ts (la misma tabla del ingreso manual);
//   - sin duplicados: ni otra evaluación vigente de la ficha en esa fecha y
//     hora, ni otra fila igual en el mismo archivo.
// ============================================================================
import { db } from "@/lib/db";
import { effectiveConsentStatesForParticipants } from "@/lib/consent-server";
import { ageAt, appDateParts } from "@/lib/age";
import { inbodyAdapter, type InBodyParseResult } from "@/lib/inbody/adapter";
import { parseImportDates } from "@/lib/inbody/import-date";
import { MEASUREMENT_FIELD_SPECS, parseMeasurementField } from "@/lib/measurements/validate";

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 2000;

// Campos numéricos que se importan: nombre del parser → campo de Measurement.
const NUMERIC_FIELDS: { from: string; to: string }[] = [
  { from: "weight", to: "weightKg" },
  { from: "height", to: "heightCm" },
  ...MEASUREMENT_FIELD_SPECS.filter((s) => s.field !== "weightKg" && s.field !== "heightCm").map((s) => ({
    from: s.field,
    to: s.field,
  })),
];

export interface ImportRowResult {
  index: number; // posición entre los registros del archivo (0-based)
  line: number; // número de fila en el archivo (1-based)
  code: string | null; // código o cédula leído del archivo
  participant: { id: string; internalId: string; fullName: string } | null;
  measuredAt: string | null; // ISO
  hasTime: boolean;
  values: Record<string, number | null>;
  errors: string[];
  warnings: string[];
  // La ficha existe pero no tiene consentimiento de servicio vigente (tanda 9).
  consentMissing: boolean;
}

export interface ImportAnalysis {
  fileType: "CSV" | "XLSX";
  rows: ImportRowResult[];
  recognizedHeaders: { raw: string; field: string }[];
  unrecognizedHeaders: string[];
  dateNote: string | null;
  validCount: number;
  errorCount: number;
}

const normCode = (s: string) => s.trim().toUpperCase();
// Cédula sin guiones, espacios ni puntos: "1-2345-6789" = "123456789".
const normId = (s: string) => s.replace(/[^0-9A-Za-z]/g, "").toUpperCase();

export async function parseImportFile(file: File): Promise<{
  fileType: "CSV" | "XLSX";
  parsed: InBodyParseResult;
}> {
  const name = file.name.toLowerCase();
  const buf = Buffer.from(await file.arrayBuffer());
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    return { fileType: "XLSX", parsed: await inbodyAdapter.importExcel(buf) };
  }
  return { fileType: "CSV", parsed: await inbodyAdapter.importCSV(buf) };
}

export async function analyzeImport(
  fileType: "CSV" | "XLSX",
  parsed: InBodyParseResult
): Promise<ImportAnalysis> {
  const records = parsed.records;
  const { results: dates, note: dateNote } = parseImportDates(records.map((r) => r.measuredAtRaw));

  // Fichas: se cargan todas (pocos campos; el centro tiene cientos, no
  // millones) para emparejar por código interno o por cédula normalizada.
  const participants = await db.participant.findMany({
    select: {
      id: true,
      internalId: true,
      fullName: true,
      identification: true,
      birthDate: true,
      heightCm: true,
      linkedUserId: true,
      consentDataUse: true,
    },
  });
  // Consentimiento de SERVICIO vigente de cada ficha (tanda 9): sin él, la
  // fila sale con error y no se guarda (igual que el ingreso manual).
  const consentStates = await effectiveConsentStatesForParticipants(participants);
  const byCode = new Map(participants.map((p) => [normCode(p.internalId), p]));
  const byIdent = new Map(
    participants.filter((p) => p.identification).map((p) => [normId(p.identification as string), p])
  );

  // Evaluaciones vigentes de esas fichas (para detectar duplicados).
  const participantIds = participants.map((p) => p.id);
  const existing = participantIds.length
    ? await db.measurement.findMany({
        where: { participantId: { in: participantIds }, voided: false, superseded: false },
        select: { participantId: true, measuredAt: true },
      })
    : [];
  const existingByParticipant = new Map<string, Date[]>();
  for (const e of existing) {
    const list = existingByParticipant.get(e.participantId) ?? [];
    list.push(e.measuredAt);
    existingByParticipant.set(e.participantId, list);
  }
  const dayKey = (d: Date) => {
    const p = appDateParts(d);
    return `${p.year}-${p.month}-${p.day}`;
  };

  const now = Date.now();
  const seenInFile = new Map<string, number>(); // participante|instante → línea
  const rows: ImportRowResult[] = records.map((rec, index) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    let consentMissing = false;

    // Ficha
    const code = rec.internalId?.trim() || rec.identification?.trim() || null;
    const p =
      (rec.internalId ? byCode.get(normCode(rec.internalId)) : undefined) ??
      (rec.identification ? byIdent.get(normId(rec.identification)) : undefined) ??
      (rec.internalId ? byIdent.get(normId(rec.internalId)) : undefined) ??
      null;
    if (!code) errors.push("Falta el código de la ficha (columna ID).");
    else if (!p) errors.push(`No hay una ficha con el código o la cédula «${code}».`);
    else if (consentStates.get(p.id)?.servicio?.granted !== true) {
      consentMissing = true;
      errors.push(
        `La ficha ${p.internalId} no tiene consentimiento de servicio vigente: ` +
          "regístrelo en Participantes y vuelva a importar esta fila."
      );
    }

    // Fecha (caso A3)
    const dr = dates[index];
    const measuredAt = dr.date;
    if (dr.error) errors.push(dr.error);
    else if (measuredAt) {
      if (measuredAt.getTime() > now + 5 * 60000) errors.push("La fecha está en el futuro.");
      else if (measuredAt.getUTCFullYear() < 1990) errors.push("La fecha es anterior a 1990.");
      if (p && measuredAt.getTime() < new Date(p.birthDate).getTime()) {
        errors.push("La fecha es anterior a la fecha de nacimiento de la ficha.");
      }
      if (!dr.hasTime) warnings.push("Sin hora: se guarda a las 12:00.");
    }

    // Valores numéricos con la tabla única de rangos.
    const values: Record<string, number | null> = {};
    for (const { from, to } of NUMERIC_FIELDS) {
      const raw = (rec as any)[from];
      const r = parseMeasurementField(to, raw);
      if (r.ok) values[to] = r.value;
      else {
        values[to] = null;
        errors.push(r.error);
      }
    }
    if (values.weightKg == null && !errors.some((e) => e.includes("Peso"))) {
      errors.push("Falta el peso.");
    }
    if (values.heightCm == null && p) {
      values.heightCm = p.heightCm;
      warnings.push("Sin estatura: se usa la de la ficha.");
    }
    if (p && measuredAt && !dr.error) {
      const age = ageAt(p.birthDate, measuredAt);
      if (age < 3) errors.push(`La edad en esa fecha sería de ${age} años: revise la fecha.`);
    }

    // Duplicados
    if (p && measuredAt && !dr.error) {
      const same = (existingByParticipant.get(p.id) ?? []).some((d) =>
        dr.hasTime
          ? Math.abs(d.getTime() - measuredAt.getTime()) < 60000
          : dayKey(d) === dayKey(measuredAt)
      );
      if (same) errors.push("Ya existe una evaluación de esta ficha en esa fecha y hora.");
      const key = `${p.id}|${dr.hasTime ? measuredAt.getTime() : dayKey(measuredAt)}`;
      const prev = seenInFile.get(key);
      if (prev !== undefined) errors.push(`Repite la fila ${prev} del archivo (misma ficha y fecha).`);
      else seenInFile.set(key, rec.line);
    }

    return {
      index,
      line: rec.line,
      code,
      participant: p ? { id: p.id, internalId: p.internalId, fullName: p.fullName } : null,
      measuredAt: measuredAt ? measuredAt.toISOString() : null,
      hasTime: dr.hasTime,
      values,
      errors,
      warnings,
      consentMissing,
    };
  });

  const validCount = rows.filter((r) => r.errors.length === 0).length;
  return {
    fileType,
    rows,
    recognizedHeaders: parsed.recognizedHeaders,
    unrecognizedHeaders: parsed.unrecognizedHeaders,
    dateNote,
    validCount,
    errorCount: rows.length - validCount,
  };
}
