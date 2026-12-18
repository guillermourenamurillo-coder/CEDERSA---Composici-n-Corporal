import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import bcrypt from "bcryptjs";
import { CONSENT_VERSION } from "@/lib/consent";
import { recordConsent } from "@/lib/consent-server";

// POST /api/auth/register — registro público de nuevas cuentas.
// Por defecto, las nuevas cuentas se crean con rol USUARIO (principio de
// menor privilegio). Un administrador podrá cambiar el rol posteriormente
// desde el panel Ajustes → Usuarios.
// NOTA DE PRIVACIDAD: el registro NO vincula la cuenta a ninguna ficha de
// participante. La coincidencia de correo no es prueba de identidad; el
// personal del centro debe verificar la identidad y vincular manualmente.
// CONSENTIMIENTO (Ley 8968): se exige el consentimiento de SERVICIO
// (casilla obligatoria) y se registra uno por cada casilla, el de
// INVESTIGACIÓN también cuando no se marca (granted=false).
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { name, email, password, serviceConsent, researchConsent } = body;

    // --- Validaciones de entrada ---
    if (!name || typeof name !== "string" || name.trim().length < 2) {
      return Response.json(
        { error: "El nombre debe tener al menos 2 caracteres." },
        { status: 400 }
      );
    }
    if (!email || typeof email !== "string") {
      return Response.json({ error: "El correo es obligatorio." }, { status: 400 });
    }
    const emailNorm = email.toLowerCase().trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(emailNorm)) {
      return Response.json(
        { error: "El formato del correo no es válido." },
        { status: 400 }
      );
    }
    if (!password || typeof password !== "string" || password.length < 8) {
      return Response.json(
        { error: "La contraseña debe tener al menos 8 caracteres." },
        { status: 400 }
      );
    }

    // --- Consentimiento informado (Ley 8968) ---
    // La casilla de SERVICIO es obligatoria: sin ella no hay registro.
    if (serviceConsent !== true) {
      return Response.json(
        {
          error:
            "Debe aceptar el consentimiento de uso del servicio (obligatorio) para crear la cuenta.",
        },
        { status: 400 }
      );
    }
    const researchGranted = researchConsent === true;

    // --- Verificar correo no registrado ---
    const existing = await db.user.findUnique({ where: { email: emailNorm } });
    if (existing) {
      return Response.json(
        { error: "Ya existe una cuenta con ese correo electrónico." },
        { status: 409 }
      );
    }

    // --- Crear usuario con rol USUARIO por defecto ---
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await db.user.create({
      data: {
        name: name.trim(),
        email: emailNorm,
        passwordHash,
        role: "USUARIO",
        active: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        createdAt: true,
      },
    });

    // Bitácora de auditoría.
    try {
      await db.auditLog.create({
        data: {
          userId: user.id,
          action: "REGISTER",
          details: `Registro de cuenta: ${user.email} (rol USUARIO)`,
        },
      });
    } catch {
      // la bitácora no debe bloquear el registro
    }

    // Consentimientos registrados en el propio registro (método ELECTRÓNICO):
    // SERVICIO otorgado (validado arriba) e INVESTIGACIÓN según la casilla,
    // también con granted=false si no la marcó. Historial append-only.
    await recordConsent({
      kind: "SERVICIO",
      granted: true,
      method: "ELECTRONICO",
      userId: user.id,
    });
    await recordConsent({
      kind: "INVESTIGACION",
      granted: researchGranted,
      method: "ELECTRONICO",
      userId: user.id,
    });
    await logRegisterConsent(user.id, researchGranted);

    // Sin vinculación automática a Participant (privacidad): el acceso a una
    // ficha requiere vinculación manual por parte del personal del centro.

    return Response.json(
      {
        ok: true,
        message:
          "Cuenta creada correctamente. Ahora puede iniciar sesión con sus credenciales.",
        user: { id: user.id, email: user.email, name: user.name, role: user.role },
        consentVersion: CONSENT_VERSION,
      },
      { status: 201 }
    );
  } catch {
    return Response.json(
      { error: "Error al registrar la cuenta. Intente nuevamente." },
      { status: 500 }
    );
  }
}

// Bitácora de los consentimientos aceptados en el registro (best-effort:
// no bloquea el alta, el ConsentRecord ya quedó guardado).
async function logRegisterConsent(userId: string, researchGranted: boolean) {
  try {
    await db.auditLog.create({
      data: {
        userId,
        action: "CONSENT",
        details: `Consentimientos en el registro (v${CONSENT_VERSION}): SERVICIO otorgado; INVESTIGACION ${
          researchGranted ? "otorgado" : "no otorgado"
        }`,
      },
    });
  } catch {
    // best-effort
  }
}
