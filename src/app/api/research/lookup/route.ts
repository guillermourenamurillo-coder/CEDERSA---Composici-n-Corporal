import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import {
  getAppSession,
  forbiddenResponse,
  unauthorizedResponse,
  notFoundResponse,
  logAction,
} from "@/lib/permissions";
import { getResearchPseudonymKey, researchCode, MISSING_KEY_MESSAGE } from "@/lib/research/pseudonym";

// POST /api/research/lookup — ¿a quién pertenece un código de investigación?
// SOLO ADMIN (INVESTIGADOR y EVALUADOR: 403). Es la llave de
// reidentificación del dataset seudonimizado y debe quedar en la bitácora:
// cada consulta registra "Consulta de código de investigación P-xxxx →
// internalId" en la bitácora de auditoría.
//
// Recibe { codigo } (con o sin prefijo "P-"). Responde con el código interno
// (internalId) y el nombre de la persona, o 404 si ningún participante
// produce ese código con la clave actual.
// Sin RESEARCH_PSEUDONYM_KEY configurada responde 503 (no hay forma de
// calcular los códigos, y no existe respaldo).
export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();

  const key = getResearchPseudonymKey();
  if (!key) {
    return Response.json({ error: MISSING_KEY_MESSAGE }, { status: 503 });
  }

  const body = await req.json().catch(() => ({}));
  const raw = typeof body?.codigo === "string" ? body.codigo.trim() : "";
  if (!raw) {
    return Response.json({ error: "Indique el código a consultar (P-xxxxxxxxxxxx)." }, { status: 400 });
  }
  // Normalizar: se acepta "P-abc..." o "abc...", en mayúsculas o minúsculas
  // (el prefijo se completa; el HMAC se emite en hex minúscula).
  const hex = raw.toLowerCase().replace(/^p-/, "");
  if (!/^[0-9a-f]{12}$/.test(hex)) {
    return Response.json(
      { error: "El código no es válido: se espera P- seguido de 12 caracteres hexadecimales." },
      { status: 400 }
    );
  }
  const wanted = `P-${hex}`;

  // Se calcula el HMAC de cada ficha y se busca la coincidencia exacta.
  const participants = await db.participant.findMany({
    select: { id: true, internalId: true, fullName: true },
  });
  const match = participants.find((p) => researchCode(key, p.id) === wanted);

  if (!match) {
    // También se registra el intento fallido (auditoría de la llave).
    await logAction(user.id, "LOOKUP", `Consulta de código de investigación ${wanted} → sin coincidencia`);
    return notFoundResponse("Ninguna ficha corresponde a ese código con la clave actual.");
  }

  await logAction(
    user.id,
    "LOOKUP",
    `Consulta de código de investigación ${wanted} → ${match.internalId}`
  );

  return Response.json({ codigo: wanted, internalId: match.internalId, fullName: match.fullName });
}
