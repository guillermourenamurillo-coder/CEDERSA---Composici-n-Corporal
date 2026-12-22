// Consentimiento informado — CEDERSA (Ley 8968, Costa Rica).
// ============================================================================
// Fuente única de los textos y de la versión vigente. Este archivo se importa
// tanto en el cliente como en el servidor: NO importar aquí nada de Prisma
// ni de la base de datos.
//
// IMPORTANTE: los textos son un BORRADOR neutral. Deben ser reemplazados por
// el texto aprobado por el Comité Ético Científico de la UNA antes de usarse
// como versión definitiva (y bump de CONSENT_VERSION).
// ============================================================================

export const CONSENT_VERSION = "2026-12-borrador";

export type ConsentKind = "SERVICIO" | "INVESTIGACION" | "CORREO";

export interface ConsentText {
  kind: ConsentKind;
  title: string;
  body: string; // párrafos separados por líneas en blanco
}

export const CONSENT_SERVICE: ConsentText = {
  kind: "SERVICIO",
  title: "Consentimiento para el uso del servicio",
  body: [
    "BORRADOR: reemplazar por el texto aprobado por el Comité Ético Científico de la UNA.",
    "Finalidad: El Centro de Acondicionamiento Físico CEDERSA (Universidad Nacional, CIEMHCAVI) realizará evaluaciones de composición corporal mediante bioimpedancia eléctrica, con fines de servicio, seguimiento y orientación física. La bioimpedancia no constituye por sí sola un diagnóstico médico.",
    "Datos que se almacenan: sus datos de identificación (nombre, fecha de nacimiento, sexo, altura) y los resultados de cada evaluación, necesarios para su seguimiento y para generar los reportes que usted y el personal autorizado puedan consultar.",
    "Sus derechos: puede solicitar el acceso, la rectificación o la supresión de sus datos ante el personal del centro, y retirar este consentimiento en cualquier momento. Retirarlo puede limitar el uso del servicio, pues el sistema no permite gestionar evaluaciones sin este consentimiento.",
    "El acceso al sistema queda registrado con fines de auditoría.",
  ].join("\n\n"),
};

export const CONSENT_RESEARCH: ConsentText = {
  kind: "INVESTIGACION",
  title: "Consentimiento para el uso anónimo de datos en investigación",
  body: [
    "BORRADOR: reemplazar por el texto aprobado por el Comité Ético Científico de la UNA.",
    "Finalidad: sus datos de evaluación, una vez anonimizados (sin nombre, código interno, identificación ni correo), podrán utilizarse en estudios científicos y en la publicación de resultados agregados que no permitan identificarle.",
    "Carácter opcional: este consentimiento es voluntario. Negarse a otorgarlo, o retirarlo posteriormente, no afecta de ninguna manera el servicio de evaluación.",
    "Cómo ejercerlo: puede otorgarlo o retirarlo en cualquier momento desde su cuenta (sección Mi evolución), o mediante el formulario en papel que el personal del centro registra en su ficha.",
    "Las exportaciones de datos con fines de investigación no incluyen nombres ni identificadores personales.",
  ].join("\n\n"),
};

export const CONSENT_EMAIL: ConsentText = {
  kind: "CORREO",
  title: "Consentimiento para recibir resultados por correo electrónico",
  body: [
    "BORRADOR: reemplazar por el texto aprobado por el Comité Ético Científico de la UNA.",
    "Autorizo que CEDERSA me envíe los resultados de mis evaluaciones al correo registrado en mi ficha. El correo electrónico no es un medio totalmente seguro. Puedo retirar esta autorización en cualquier momento.",
  ].join("\n\n"),
};

const CONSENTS: Record<ConsentKind, ConsentText> = {
  SERVICIO: CONSENT_SERVICE,
  INVESTIGACION: CONSENT_RESEARCH,
  CORREO: CONSENT_EMAIL,
};

export function consentTextFor(kind: ConsentKind): ConsentText {
  return CONSENTS[kind];
}

export function consentKindLabel(kind: ConsentKind): string {
  switch (kind) {
    case "SERVICIO":
      return "uso del servicio";
    case "CORREO":
      return "envío de resultados por correo electrónico";
    default:
      return "uso anónimo de datos en investigación";
  }
}
