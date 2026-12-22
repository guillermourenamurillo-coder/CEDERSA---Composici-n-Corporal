import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { getAppSession, forbiddenResponse, unauthorizedResponse, logAction } from "@/lib/permissions";
import { consentDeniedResponse } from "@/lib/consent-server";
import {
  analyzeImport,
  parseImportFile,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
} from "@/lib/import/historical";

// Importación de evaluaciones históricas desde CSV o Excel (tanda 8).
// Multipart/form-data:
//   file       archivo .csv, .xlsx o .xls (máx. 5 MB, 2000 filas)
//   mode       "preview" (por defecto): analiza y devuelve cada fila con su
//              estado, sin escribir nada.
//              "commit": vuelve a analizar el archivo y guarda las filas
//              válidas elegidas.
//   deviceId   (commit) equipo con que se midieron
//   rows       (commit, opcional) JSON con los índices de fila a guardar;
//              si falta, se guardan todas las válidas.
// Cada evaluación guardada queda con procedencia HISTORICO_CSV, el modo de
// ingreso CSV o XLSX, su fecha real (caso A3) y un lote común
// (importBatchId) registrado en la bitácora. Solo ADMIN y EVALUADOR.
// Tanda 9: las filas de fichas sin consentimiento de servicio vigente salen
// con error en la vista previa y nunca se guardan; si todo lo elegido está
// en ese caso, el commit responde 403 con el motivo.
export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "La solicitud debe enviar un archivo." }, { status: 400 });
  }
  const file = form.get("file");
  if (!file || typeof file === "string") {
    return Response.json({ error: "Archivo no recibido." }, { status: 400 });
  }
  if (file.size > IMPORT_MAX_BYTES) {
    return Response.json({ error: "El archivo pesa más de 5 MB." }, { status: 400 });
  }
  const name = file.name.toLowerCase();
  if (!/\.(csv|txt|xlsx|xls)$/.test(name)) {
    return Response.json({ error: "Formato no admitido: use .csv, .xlsx o .xls." }, { status: 400 });
  }
  const mode = form.get("mode") === "commit" ? "commit" : "preview";

  let parsedFile;
  try {
    parsedFile = await parseImportFile(file);
  } catch (e: any) {
    return Response.json({ error: `No se pudo leer el archivo: ${e?.message || e}` }, { status: 400 });
  }
  const { fileType, parsed } = parsedFile;
  if (parsed.records.length === 0) {
    return Response.json({ error: "El archivo no tiene filas con datos." }, { status: 400 });
  }
  if (parsed.records.length > IMPORT_MAX_ROWS) {
    return Response.json(
      { error: `El archivo tiene ${parsed.records.length} filas; el máximo es ${IMPORT_MAX_ROWS}. Divídalo.` },
      { status: 400 }
    );
  }
  if (parsed.recognizedCount === 0) {
    return Response.json(
      { error: "No se reconoció ninguna columna. Use la plantilla CSV de CEDERSA." },
      { status: 400 }
    );
  }

  const analysis = await analyzeImport(fileType, parsed);
  if (mode === "preview") return Response.json(analysis);

  // --- commit ---
  const deviceId = (form.get("deviceId") as string) || "";
  const device = deviceId ? await db.device.findUnique({ where: { id: deviceId } }) : null;
  if (!device) {
    return Response.json({ error: "Elija el equipo con que se midieron las evaluaciones." }, { status: 400 });
  }
  let selected: Set<number> | null = null;
  const rowsParam = form.get("rows");
  if (typeof rowsParam === "string" && rowsParam.trim()) {
    try {
      const arr = JSON.parse(rowsParam);
      if (!Array.isArray(arr)) throw new Error();
      selected = new Set(arr.map(Number).filter(Number.isInteger));
    } catch {
      return Response.json({ error: "Lista de filas no válida." }, { status: 400 });
    }
  }

  const toSave = analysis.rows.filter(
    (r) => r.errors.length === 0 && r.participant && r.measuredAt && (!selected || selected.has(r.index))
  );
  if (toSave.length === 0) {
    // Consentimiento verificado en el servidor (tanda 9): si lo elegido no se
    // puede guardar por falta de consentimiento de servicio, 403 con el motivo.
    const blockedByConsent = analysis.rows.filter(
      (r) => r.consentMissing && (!selected || selected.has(r.index))
    );
    if (blockedByConsent.length > 0) {
      const codes = Array.from(new Set(blockedByConsent.map((r) => r.participant?.internalId).filter(Boolean)));
      return consentDeniedResponse(
        "SERVICE_CONSENT_MISSING",
        `No se guardó ninguna fila: ${codes.length === 1 ? "la ficha" : "las fichas"} ${codes.join(", ")} ` +
          `${codes.length === 1 ? "no tiene" : "no tienen"} consentimiento de servicio vigente. ` +
          "Regístrelo en Participantes y vuelva a importar."
      );
    }
    return Response.json({ error: "No hay filas válidas para guardar." }, { status: 400 });
  }

  const batchId = randomUUID();
  const data = toSave.map((r) => {
    const v = r.values;
    const R = v.resistanceR;
    const Xc = v.reactanceXc;
    const H = v.heightCm;
    return {
      participantId: r.participant!.id,
      deviceId: device.id,
      evaluatorId: user.id,
      measuredAt: new Date(r.measuredAt!),
      weightKg: v.weightKg,
      heightCm: H,
      resistanceR: R,
      reactanceXc: Xc,
      impedanceZ: v.impedanceZ,
      phaseAngleDeg: v.phaseAngleDeg,
      frequencyKHz: v.frequencyKHz,
      segRArmR: v.segRArmR,
      segLArmR: v.segLArmR,
      segTrunkR: v.segTrunkR,
      segRLegR: v.segRLegR,
      segLLegR: v.segLLegR,
      segRArmXc: v.segRArmXc,
      segLArmXc: v.segLArmXc,
      segTrunkXc: v.segTrunkXc,
      segRLegXc: v.segRLegXc,
      segLLegXc: v.segLLegXc,
      inbodyMuscleMass: v.inbodyMuscleMass,
      inbodyFatMass: v.inbodyFatMass,
      inbodyFatPercent: v.inbodyFatPercent,
      inbodyVisceralFat: v.inbodyVisceralFat,
      inbodyTBW: v.inbodyTBW,
      inbodyECW: v.inbodyECW,
      inbodyICW: v.inbodyICW,
      // Trazabilidad SIN datos personales: solo los valores reconocidos, la
      // fila del archivo y la fecha tal como venía (ni nombre ni cédula).
      inbodyRawJson: JSON.stringify({
        source: `import-${fileType.toLowerCase()}`,
        line: r.line,
        hasTime: r.hasTime,
        values: v,
      }),
      dataOrigin: fileType,
      provenance: "HISTORICO_CSV",
      importBatchId: batchId,
      // Mismos cálculos transparentes que el ingreso manual (sin ecuación:
      // se puede elegir después al corregir la evaluación).
      calcResistanceIndex: R && H ? (H * H) / R : null,
      calcPhaseAngle: R && Xc ? (Math.atan(Xc / R) * 180) / Math.PI : null,
      qualityScore: "AMARILLO",
      qualityNotes: "Evaluación histórica importada de CSV/Excel: condiciones previas desconocidas.",
    };
  });

  const result = await db.measurement.createMany({ data });
  await logAction(
    user.id,
    "IMPORT",
    `Importación ${fileType} de evaluaciones históricas: ${result.count} guardadas, ` +
      `${analysis.rows.length - toSave.length} omitidas (lote ${batchId}, equipo ${device.manufacturer} ${device.model})`
  );

  return Response.json({
    created: result.count,
    skipped: analysis.rows.length - toSave.length,
    batchId,
  });
}
