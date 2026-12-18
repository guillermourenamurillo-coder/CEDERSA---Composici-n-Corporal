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
  createdAt: string; // ISO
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

// Estado de consentimientos de la cuenta autenticada (para /api/me/consent).
export async function getMyConsentState(userId: string): Promise<MyConsentState> {
  const [service, research, participant] = await Promise.all([
    latestUserConsent(userId, "SERVICIO"),
    latestUserConsent(userId, "INVESTIGACION"),
    db.participant.findFirst({
      where: { linkedUserId: userId },
      select: { id: true },
    }),
  ]);
  return {
    textVersion: CONSENT_VERSION,
    // Solo cuenta como vigente un SERVICIO otorgado de la versión actual.
    needsServiceConsent: !(service && service.granted && service.textVersion === CONSENT_VERSION),
    service: service ? toState(service) : null,
    research: research ? toState(research) : null,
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
