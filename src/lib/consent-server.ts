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
  // Referencia del formulario en papel cuando el registro vigente la trae.
  notes?: string | null;
  // Quién otorgó/retiró (cuenta vinculada, ELECTRONICO) o registró (personal,
  // PAPEL) el registro vigente. Solo informativo para la ficha.
  byName?: string | null;
  // true cuando el estado vigente es "no" y nunca hubo un registro otorgado
  // de este tipo (cuenta ni ficha): la pantalla dice "no otorgado" en vez de
  // "retirado" (p. ej. no marcó la casilla al registrarse). Tanda 11.
  neverGranted?: boolean;
}

function toState(r: ConsentRecord): ConsentStateDTO {
  return {
    granted: r.granted,
    textVersion: r.textVersion,
    method: r.method,
    createdAt: r.createdAt.toISOString(),
    notes: r.notes,
  };
}

// ¿Hubo alguna vez un registro OTORGADO de este tipo para la cuenta o la
// ficha? Distingue "no otorgado" de "retirado" (tanda 11).
async function everGranted(
  kind: ConsentKind,
  userId: string | null,
  participantId: string | null
): Promise<boolean> {
  const or = [
    ...(userId ? [{ userId }] : []),
    ...(participantId ? [{ participantId }] : []),
  ];
  if (or.length === 0) return false;
  const r = await db.consentRecord.findFirst({
    where: { kind, granted: true, OR: or },
    select: { id: true },
  });
  return r !== null;
}

// Marca neverGranted en un estado "no" sin ningún otorgamiento previo.
async function markNeverGranted(
  state: ConsentStateDTO | null,
  kind: ConsentKind,
  userId: string | null,
  participantId: string | null
): Promise<ConsentStateDTO | null> {
  if (!state || state.granted || state.source) return state;
  if (!(await everGranted(kind, userId, participantId))) state.neverGranted = true;
  return state;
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
// consultas: createdAt desc, id desc). Genérico para conservar subtipos
// (p. ej. registros con relaciones incluidas).
function newerConsentRecord<T extends ConsentRecord>(a: T, b: T): T {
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
  // Estado EFECTIVO del consentimiento CORREO (cuenta + ficha vinculada).
  // Lleva el nombre inglés como service/research: es el estado de la cuenta.
  email: ConsentStateDTO | null;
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
  if (effective) {
    return markNeverGranted(toState(effective), "INVESTIGACION", userId, p?.id ?? null);
  }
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

// Estado EFECTIVO de un consentimiento para una FICHA: el registro más
// reciente entre los registros de la propia ficha (participantId, papel) y
// los de la cuenta vinculada (userId, electrónico). Es la misma lógica de
// efectivo que usa la cuenta para investigación, pero vista desde la ficha.
// Si no hay ningún registro y kind es INVESTIGACION, la ficha con
// consentDataUse=true cuenta como otorgado (papel previo al historial
// electrónico, sin inventar registro histórico).
export async function effectiveParticipantConsent(
  participant: { id: string; linkedUserId: string | null; consentDataUse: boolean },
  kind: ConsentKind
): Promise<ConsentStateDTO | null> {
  const [pRecord, uRecord] = await Promise.all([
    latestParticipantConsent(participant.id, kind),
    participant.linkedUserId
      ? latestUserConsent(participant.linkedUserId, kind)
      : Promise.resolve(null),
  ]);
  const effective =
    pRecord && uRecord
      ? newerConsentRecord(pRecord, uRecord)
      : pRecord ?? uRecord;
  if (effective) {
    return markNeverGranted(toState(effective), kind, participant.linkedUserId, participant.id);
  }
  if (kind === "INVESTIGACION" && participant.consentDataUse) {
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

export interface ParticipantConsentStates {
  servicio: ConsentStateDTO | null;
  investigacion: ConsentStateDTO | null;
  correo: ConsentStateDTO | null;
}

// Estados efectivos (SERVICIO, INVESTIGACION y CORREO) de varias fichas en
// una sola consulta: para cada ficha, el registro más reciente entre la
// propia ficha y su cuenta vinculada. Lo usa GET /api/participants para
// pintar el estado vigente en la ficha, para que "Nueva evaluación" avise si
// falta el consentimiento de servicio y para habilitar/deshabilitar el envío
// del reporte por correo (Reportes y pantalla final). (El historial de
// consentimientos es pequeño: un registro por decisión; el orden ascendente
// hace que el último gane.)
export async function effectiveConsentStatesForParticipants(
  participants: {
    id: string;
    linkedUserId: string | null;
    consentDataUse: boolean;
  }[]
): Promise<Map<string, ParticipantConsentStates>> {
  const out = new Map<string, ParticipantConsentStates>();
  if (participants.length === 0) return out;
  const linkedUserIds = Array.from(
    new Set(
      participants
        .map((p) => p.linkedUserId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const records = await db.consentRecord.findMany({
    where: {
      OR: [
        { participantId: { in: participants.map((p) => p.id) } },
        ...(linkedUserIds.length > 0 ? [{ userId: { in: linkedUserIds } }] : []),
      ],
    },
    include: {
      recordedBy: { select: { name: true } },
      user: { select: { name: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  // Registro con los nombres de quien otorgó (cuenta) o registró (personal).
  type RecordWithName = ConsentRecord & {
    recordedBy: { name: string } | null;
    user: { name: string } | null;
  };
  // Último registro por (ficha o cuenta, kind): el orden ascendente deja el
  // más reciente al final.
  const byParticipant = new Map<string, RecordWithName>();
  const byUser = new Map<string, RecordWithName>();
  // Fichas y cuentas con algún registro OTORGADO por tipo (para distinguir
  // "no otorgado" de "retirado", tanda 11).
  const everGrantedKeys = new Set<string>();
  for (const r of records as RecordWithName[]) {
    if (r.participantId) byParticipant.set(`${r.participantId}|${r.kind}`, r);
    if (r.userId) byUser.set(`${r.userId}|${r.kind}`, r);
    if (r.granted) {
      if (r.participantId) everGrantedKeys.add(`p|${r.participantId}|${r.kind}`);
      if (r.userId) everGrantedKeys.add(`u|${r.userId}|${r.kind}`);
    }
  }
  const toDto = (r: RecordWithName | undefined): ConsentStateDTO | null =>
    r
      ? {
          granted: r.granted,
          textVersion: r.textVersion,
          method: r.method,
          createdAt: r.createdAt.toISOString(),
          notes: r.notes,
          byName: r.user?.name ?? r.recordedBy?.name ?? null,
        }
      : null;
  for (const p of participants) {
    const pick = (kind: ConsentKind): ConsentStateDTO | null => {
      const a = byParticipant.get(`${p.id}|${kind}`);
      const b = p.linkedUserId
        ? byUser.get(`${p.linkedUserId}|${kind}`)
        : undefined;
      // Un mismo registro puede llevar userId y participantId: newerConsentRecord
      // lo devolvería intacto; con undefined se comporta igual (a ?? b).
      const effective =
        a && b ? newerConsentRecord(a, b) : a ?? b;
      if (effective) {
        const dto = toDto(effective)!;
        if (
          !dto.granted &&
          !everGrantedKeys.has(`p|${p.id}|${kind}`) &&
          !(p.linkedUserId && everGrantedKeys.has(`u|${p.linkedUserId}|${kind}`))
        ) {
          dto.neverGranted = true;
        }
        return dto;
      }
      if (kind === "INVESTIGACION" && p.consentDataUse) {
        return {
          granted: true,
          textVersion: CONSENT_VERSION,
          method: "PAPEL",
          createdAt: null,
          source: "FICHA",
        };
      }
      return null;
    };
    out.set(p.id, {
      servicio: pick("SERVICIO"),
      investigacion: pick("INVESTIGACION"),
      correo: pick("CORREO"),
    });
  }
  return out;
}

// Estado EFECTIVO del consentimiento CORREO de una cuenta: el registro más
// reciente entre la propia cuenta (userId) y su ficha vinculada. A diferencia
// del de investigación, no hay equivalente de consentDataUse: sin registros
// no hay consentimiento.
export async function effectiveEmailConsent(
  userId: string,
  participant?: { id: string } | null
): Promise<ConsentStateDTO | null> {
  const p =
    participant !== undefined
      ? participant
      : await linkedParticipant(userId).then((f) =>
          f ? { id: f.id } : null
        );
  const [accountRecord, fichaRecord] = await Promise.all([
    latestUserConsent(userId, "CORREO"),
    p ? latestParticipantConsent(p.id, "CORREO") : Promise.resolve(null),
  ]);
  const effective =
    accountRecord && fichaRecord
      ? newerConsentRecord(accountRecord, fichaRecord)
      : accountRecord ?? fichaRecord;
  return markNeverGranted(effective ? toState(effective) : null, "CORREO", userId, p?.id ?? null);
}

// Estado de consentimientos de la cuenta autenticada (para /api/me/consent).
export async function getMyConsentState(userId: string): Promise<MyConsentState> {
  const [service, participant] = await Promise.all([
    latestUserConsent(userId, "SERVICIO"),
    linkedParticipant(userId),
  ]);
  const research = await effectiveResearchConsent(userId, participant);
  const email = await effectiveEmailConsent(userId, participant);
  return {
    textVersion: CONSENT_VERSION,
    // Solo cuenta como vigente un SERVICIO otorgado de la versión actual.
    needsServiceConsent: !(service && service.granted && service.textVersion === CONSENT_VERSION),
    service: service ? toState(service) : null,
    // Estado EFECTIVO de investigación (cuenta + ficha vinculada).
    research,
    // Estado EFECTIVO del consentimiento CORREO (cuenta + ficha vinculada).
    email,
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

// === Verificación en el servidor (tanda 9) ===
// La pantalla ya revisa los consentimientos, pero el servidor también lo
// hace: sin el consentimiento que corresponde responde 403 con un motivo
// claro y un código estable que la pantalla puede reconocer.
export type ConsentDeniedCode =
  | "SERVICE_CONSENT_MISSING"
  | "EMAIL_CONSENT_MISSING";

export function consentDeniedResponse(code: ConsentDeniedCode, error: string): Response {
  return Response.json({ error, code }, { status: 403 });
}

// ¿La ficha tiene OTORGADO el consentimiento de SERVICIO (el registro más
// reciente entre la ficha y su cuenta vinculada)? Mismo criterio que el
// aviso de Nueva evaluación.
export async function participantHasServiceConsent(participant: {
  id: string;
  linkedUserId: string | null;
  consentDataUse: boolean;
}): Promise<boolean> {
  const state = await effectiveParticipantConsent(participant, "SERVICIO");
  return state?.granted === true;
}

// Cuentas USUARIO (tanda 10): sin el consentimiento de SERVICIO de la versión
// vigente, el servidor no entrega sus datos (ficha, evaluaciones, PDF). Es la
// misma condición que abre el diálogo de consentimiento (needsServiceConsent).
// Quedan abiertas /api/me (sesión), /api/me/consent (para aceptarlo) y
// /api/me/password. Devuelve la respuesta 403, o null si puede seguir (o si
// el rol no es USUARIO).
export async function usuarioServiceConsentDenied(user: {
  id: string;
  role: string;
}): Promise<Response | null> {
  if (user.role !== "USUARIO") return null;
  if (await hasCurrentServiceConsent(user.id)) return null;
  return consentDeniedResponse(
    "SERVICE_CONSENT_MISSING",
    "Para ver sus datos debe aceptar el consentimiento de uso del servicio vigente. " +
      "Recargue la página y acéptelo en el aviso que aparece."
  );
}
