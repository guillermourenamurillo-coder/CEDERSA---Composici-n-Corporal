// Seudonimización para investigación — CEDERSA (Ley 8968).
// ============================================================================
// codigo_persona = "P-" + primeros 12 hex del HMAC-SHA256 de la clave
// RESEARCH_PSEUDONYM_KEY sobre el id de la ficha (participant.id), con
// node:crypto. El código es:
//   - ESTABLE: la misma ficha siempre produce el mismo código mientras la
//     clave no cambie (permite seguir a una persona entre exportaciones).
//   - NO REVERSIBLE sin la clave: un dataset filtrado no permite recalcular
//     la correspondencia.
// La clave NO tiene respaldo en el código: si falta la variable de entorno
// la exportación responde 503 con un mensaje claro. Nunca derive códigos
// con una constante propia.
// ============================================================================
import { createHmac } from "node:crypto";

// La clave de seudonimización, o null si el servidor no la tiene configurada.
export function getResearchPseudonymKey(): string | null {
  const key = process.env.RESEARCH_PSEUDONYM_KEY;
  return key && key.trim().length > 0 ? key : null;
}

// Mensaje estándar cuando falta la clave (para 503).
export const MISSING_KEY_MESSAGE =
  "falta configurar RESEARCH_PSEUDONYM_KEY en el servidor";

// Código seudonimizado estable de una ficha: "P-" + 12 hex del HMAC-SHA256.
export function researchCode(key: string, participantId: string): string {
  return (
    "P-" + createHmac("sha256", key).update(participantId).digest("hex").slice(0, 12)
  );
}
