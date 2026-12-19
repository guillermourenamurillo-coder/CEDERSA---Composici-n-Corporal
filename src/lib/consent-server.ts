// Helpers de consentimiento informado (Ley 8968) — solo servidor.
// El historial es append-only: nunca se edita ni se borra un ConsentRecord;
// el estado vigente es el ÚLTIMO registro de cada tipo para esa persona.
import { db } from "@/lib/db";
import { CONSENT_VERSION, type ConsentKind } from "@/lib/consent";
import type { ConsentRecord } from "@prisma/client";

export interface ConsentStateDTO {
  granted: boolean;
  textVersion: string;
  method: string;
  // null cuando el estado no proviene de un ConsentRecord propio (p. ej.
  // un consentimiento de papel registrado solo en la ficha, previo al
  // historial electrónico).
  createdAt: string | null; // ISO
  // "FICHA" cuando el estado se hereda del consentDataUse de la ficha
  // vinculada (sin registro propio: no se inventa historial).
  source?: "FICHA";
}

function toState(r: ConsentRecord): ConsentStateDTO {
  return {
    granted: r.granted,
    textVersion: r.textVersion,
    method: r.method,
    createdAt: r.createdAt.toISOString(),
  };
}

// Último registro del tipo para una cuenta (estado vigente de la cuenta).
export async function latestUserConsent(
  userId: string,
  kind: ConsentKind
): Promise<ConsentRecord | null> {
  return db.consentRecord.findFirst({
    where: { userId, kind },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

// El más reciente de dos registros (mismo criterio de orden que las
// consultas: createdAt desc, id desc).
function newerConsentRecord(a: ConsentRecord, b: ConsentRecord): ConsentRecord {
  const ta = a.createdAt.getTime();
  const tb = b.createdAt.getTime();
  if (ta !== tb) return ta > tb ? a : b;
  return a.id > b.id ? a : b;
}

// Ficha vinculada a una cuenta (si existe).
export async function linkedParticipant(
  userId: string
): Promise<{ id: string; consentDataUse: boolean } | null> {
  return db.participant.findFirst({
    where: { linkedUserId: userId },
    select: { id: true, consentDataUse: true },
  });
}

// Último registro del tipo para una ficha de participante.
export async function latestParticipantConsent(
  participantId: string,
  kind: ConsentKind
): Promise<ConsentRecord | null> {
  return db.consentRecord.findFirst({
    where: { participantId, kind },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

// ¿La cuenta tiene OTORGADO el consentimiento de SERVICIO de la versión
// vigente? Es la condición que abre el diálogo de re-consentimiento.
export async function hasCurrentServiceConsent(userId: string): Promise<boolean> {
  const r = await db.consentRecord.findFirst({
    where: {
      userId,
      kind: "SERVICIO",
      granted: true,
      textVersion: CONSENT_VERSION,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return r !== null;
}

export interface MyConsentState {
  textVersion: string;
  needsServiceConsent: boolean;
  service: ConsentStateDTO | null;
  research: ConsentStateDTO | null;
  participantId: string | null;
}

// Estado EFECTIVO de investigación de una cuenta (Ley 8968): el registro
// INVESTIGACION más reciente entre la propia cuenta (userId) y su ficha
// vinculada (participantId). Si no hay ningún registro pero la ficha tiene
// consentDataUse=true (formulario en papel firmado antes de existir el
// historial electrónico), se devuelve otorgado con source "FICHA" y sin
// fecha: nunca se pierde un consentimiento firmado por carecer de registro
// electrónico propio. Este es el estado que decide si hay cambio real al
// registrar una decisión nueva (GET y POST de /api/me/consent).
export async function effectiveResearchConsent(
  userId: string,
  // Resultado ya consultado de linkedParticipant (páselo si ya lo tiene,
  // para no repetir la consulta; null = ya se consultó y no hay ficha).
  participant?: { id: string; consentDataUse: boolean } | null
): Promise<ConsentStateDTO | null> {
  const p = participant !== undefined ? participant : await linkedParticipant(userId);
  const [accountRecord, fichaRecord] = await Promise.all([
    latestUserConsent(userId, "INVESTIGACION"),
    p ? latestParticipantConsent(p.id, "INVESTIGACION") : Promise.resolve(null),
  ]);
  // El más reciente entre ambos (si un registro lleva userId y
  // participantId a la vez, es el mismo registro en las dos consultas).
  const effective =
    accountRecord && fichaRecord
      ? newerConsentRecord(accountRecord, fichaRecord)
      : accountRecord ?? fichaRecord;
  if (effective) return toState(effective);
  // Sin registros: la ficha con consentimiento de papel cuenta como
  // otorgado (sin fecha y sin inventar un registro histórico).
  if (p?.consentDataUse) {
    return {
      granted: true,
      textVersion: CONSENT_VERSION,
      method: "PAPEL",
      createdAt: null,
      source: "FICHA",
    };
  }
  return null;
}

// Estado de consentimientos de la cuenta autenticada (para /api/me/consent).
export async function getMyConsentState(userId: string): Promise<MyConsentState> {
  const [service, participant] = await Promise.all([
    latestUserConsent(userId, "SERVICIO"),
    linkedParticipant(userId),
  ]);
  const research = await effectiveResearchConsent(userId, participant);
  return {
    textVersion: CONSENT_VERSION,
    // Solo cuenta como vigente un SERVICIO otorgado de la versión actual.
    needsServiceConsent: !(service && service.granted && service.textVersion === CONSENT_VERSION),
    service: service ? toState(service) : null,
    // Estado EFECTIVO de investigación (cuenta + ficha vinculada).
    research,
    participantId: participant?.id ?? null,
  };
}

// Registra un consentimiento (siempre append: crea un registro nuevo).
export async function recordConsent(data: {
  kind: ConsentKind;
  granted: boolean;
  method: "ELECTRONICO" | "PAPEL";
  userId?: string | null;
  participantId?: string | null;
  recordedById?: string | null;
  notes?: string | null;
}): Promise<ConsentRecord> {
  return db.consentRecord.create({
    data: {
      kind: data.kind,
      granted: data.granted,
      textVersion: CONSENT_VERSION,
      method: data.method,
      userId: data.userId ?? null,
      participantId: data.participantId ?? null,
      recordedById: data.recordedById ?? null,
      notes: data.notes ?? null,
    },
  });
}

// Tras otorgar/retirar INVESTIGACION desde una cuenta: sincroniza el
// consentDataUse de la ficha vinculada (que es lo que filtra la exportación
// de investigación). Devuelve la ficha actualizada, o null si no aplica.
export async function syncLinkedParticipantConsent(
  userId: string
): Promise<{ id: string; consentDataUse: boolean } | null> {
  const latest = await latestUserConsent(userId, "INVESTIGACION");
  if (!latest) return null;
  const p = await db.participant.findFirst({
    where: { linkedUserId: userId },
    select: { id: true, consentDataUse: true },
  });
  if (!p || p.consentDataUse === latest.granted) return null;
  return db.participant.update({
    where: { id: p.id },
    data: { consentDataUse: latest.granted },
    select: { id: true, consentDataUse: true },
  });
}

// Al vincular una cuenta con una ficha: si la cuenta tiene OTORGADO (vigente)
// el consentimiento de investigación, se aplica a la ficha y se registra.
// Solo aplica consentimientos positivos: nunca sobrescribe un consentimiento
// de papel vigente por una ausencia/retiro en la cuenta, y no inventa
// registros para fichas existentes (Ley 8968: sin historiales ficticios).
export async function applyAccountResearchConsentOnLink(
  userId: string,
  participantId: string
): Promise<void> {
  const latest = await latestUserConsent(userId, "INVESTIGACION");
  if (!latest || !latest.granted) return;
  const p = await db.participant.findUnique({
    where: { id: participantId },
    select: { id: true, consentDataUse: true },
  });
  if (!p || p.consentDataUse) return;
  await db.participant.update({
    where: { id: participantId },
    data: { consentDataUse: true },
  });
  await db.consentRecord.create({
    data: {
      kind: "INVESTIGACION",
      granted: true,
      textVersion: latest.textVersion,
      method: "ELECTRONICO",
      userId,
      participantId,
      notes: "Aplicado al vincular la cuenta con la ficha.",
    },
  });
}
