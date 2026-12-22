import { NextRequest } from "next/server";
import { getAppSession, unauthorizedResponse, logAction } from "@/lib/permissions";
import { CONSENT_VERSION } from "@/lib/consent";
import {
  effectiveEmailConsent,
  effectiveResearchConsent,
  getMyConsentState,
  hasCurrentServiceConsent,
  linkedParticipant,
  recordConsent,
  syncLinkedParticipantConsent,
} from "@/lib/consent-server";

// GET /api/me/consent — estado de consentimientos de la cuenta autenticada.
// Lo usa el diálogo bloqueante de re-consentimiento (cuentas USUARIO sin
// SERVICIO vigente) y la tarjeta de consentimiento de "Mi evolución".
export async function GET() {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  return Response.json(await getMyConsentState(user.id));
}

// POST /api/me/consent — registra consentimientos con método ELECTRÓNICO.
// body: { serviceConsent?: boolean, researchConsent?: boolean, emailConsent?: boolean }
// - SERVICIO: obligatorio para usar la aplicación; si se envía, debe ser true
//   (retirarlo no es posible por esta vía y bloquea el uso del servicio).
// - INVESTIGACION: opcional; otorgar/retirar crea un registro nuevo y
//   sincroniza el consentDataUse de la ficha vinculada (si la hay).
// Solo se crea registro cuando el estado realmente cambia (o cuando no hay
// registro previo), para no llenar el historial de duplicados sin cambio.
export async function POST(req: NextRequest) {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();

  const body = await req.json().catch(() => ({}));
  const serviceConsent = body.serviceConsent;
  const researchConsent = body.researchConsent;
  const emailConsent = body.emailConsent;

  if (
    serviceConsent !== undefined &&
    serviceConsent !== null &&
    typeof serviceConsent !== "boolean"
  ) {
    return Response.json(
      { error: "serviceConsent debe ser booleano." },
      { status: 400 }
    );
  }
  if (
    researchConsent !== undefined &&
    researchConsent !== null &&
    typeof researchConsent !== "boolean"
  ) {
    return Response.json(
      { error: "researchConsent debe ser booleano." },
      { status: 400 }
    );
  }
  if (
    emailConsent !== undefined &&
    emailConsent !== null &&
    typeof emailConsent !== "boolean"
  ) {
    return Response.json(
      { error: "emailConsent debe ser booleano." },
      { status: 400 }
    );
  }
  if (serviceConsent === false) {
    return Response.json(
      {
        error:
          "El consentimiento de uso del servicio es obligatorio: no puede registrarse como retirado.",
      },
      { status: 400 }
    );
  }
  if (
    serviceConsent === undefined &&
    researchConsent === undefined &&
    emailConsent === undefined
  ) {
    return Response.json(
      { error: "Nada que registrar: envíe serviceConsent, researchConsent o emailConsent." },
      { status: 400 }
    );
  }

  // SERVICIO: registrar solo si falta el otorgamiento de la versión vigente.
  if (serviceConsent === true) {
    const already = await hasCurrentServiceConsent(user.id);
    if (!already) {
      await recordConsent({
        kind: "SERVICIO",
        granted: true,
        method: "ELECTRONICO",
        userId: user.id,
      });
      await logAction(
        user.id,
        "CONSENT",
        `Consentimiento SERVICIO otorgado (v${CONSENT_VERSION}, electrónico)`
      );
    }
  }

  // INVESTIGACION: comparar contra el estado EFECTIVO (el registro más
  // reciente de la cuenta o de su ficha vinculada, o el consentimiento de
  // papel registrado en la ficha). Solo se crea registro cuando la decisión
  // recibida realmente cambia ese estado: así, una ficha con consentimiento
  // firmado en papel no se pierde por un diálogo que nadie tocó.
  if (researchConsent !== undefined) {
    const participant = await linkedParticipant(user.id);
    const effective = await effectiveResearchConsent(user.id, participant);
    if (!effective || effective.granted !== researchConsent) {
      await recordConsent({
        kind: "INVESTIGACION",
        granted: researchConsent,
        method: "ELECTRONICO",
        userId: user.id,
        // Si hay ficha vinculada, el registro también la referencia: así pasa
        // a ser el registro vigente de la ficha (y "registrado por" muestra
        // el nombre de la cuenta).
        participantId: participant?.id ?? null,
      });
      await logAction(
        user.id,
        "CONSENT",
        `Consentimiento INVESTIGACION ${
          researchConsent ? "otorgado" : "retirado"
        } (v${CONSENT_VERSION}, electrónico)`
      );
      // Sincronizar la ficha vinculada (consentDataUse es lo que filtra la
      // exportación de investigación).
      await syncLinkedParticipantConsent(user.id);
    }
  }

  // CORREO: igual que investigación, comparar contra el estado EFECTIVO
  // (el registro más reciente de la cuenta o de su ficha vinculada) y crear
  // registro solo si la decisión realmente cambia ese estado. No hay nada
  // que sincronizar en la ficha (no existe un consentDataUse de correo).
  if (emailConsent !== undefined && emailConsent !== null) {
    const participant = await linkedParticipant(user.id);
    const effective = await effectiveEmailConsent(user.id, participant);
    if (!effective || effective.granted !== emailConsent) {
      await recordConsent({
        kind: "CORREO",
        granted: emailConsent,
        method: "ELECTRONICO",
        userId: user.id,
        // Si hay ficha vinculada, el registro también la referencia: así pasa
        // a ser el registro vigente de la ficha (y "registrado por" muestra
        // el nombre de la cuenta).
        participantId: participant?.id ?? null,
      });
      await logAction(
        user.id,
        "CONSENT",
        `Consentimiento CORREO ${
          emailConsent ? "otorgado" : "retirado"
        } (v${CONSENT_VERSION}, electrónico)`
      );
    }
  }

  return Response.json(await getMyConsentState(user.id));
}
