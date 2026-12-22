import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { logAction } from "@/lib/permissions";
import { maskEmail } from "@/lib/mailer";
import {
  clientIpFromHeaders,
  getLoginBlock,
  loginBlockedMessage,
  loginKeys,
  recordLoginAttempt,
  LOGIN_MAX_FAILS_PER_EMAIL,
  LOGIN_MAX_FAILS_PER_IP,
  LOGIN_WINDOW_MINUTES,
} from "@/lib/login-limit";

// Hash bcrypt de una cadena aleatoria descartada (nadie conoce su texto):
// se compara contra él cuando el correo no tiene cuenta, para que el tiempo
// de respuesta sea el mismo que con una cuenta real.
const DUMMY_PASSWORD_HASH = "$2b$10$xm/t4yrsE07oTqt2U4JUpeYa6F1JQ.Jld2Mq0xIE0/vmu1r1iP8.y";

// Secreto de firma de las sesiones JWT.
// - En producción (NODE_ENV=production) la falta de NEXTAUTH_SECRET es un
//   error fatal al USARSE: nunca se firman sesiones con un secreto escrito
//   en el código fuente.
// - El respaldo de desarrollo existe solo para `next dev`.
// Se resuelve de forma perezosa (getter de `authOptions.secret`), no al
// importar el módulo, para que `next build` no falle en entornos sin la
// variable: el valor solo se evalúa cuando una solicitud lo necesita.
function resolveAuthSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET;
  if (secret && secret.trim().length > 0) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "NEXTAUTH_SECRET no está definida en este entorno de producción. " +
        "Genere un secreto aleatorio (p. ej. `openssl rand -base64 32`) y " +
        "configúrelo como variable de entorno del despliegue. Por seguridad " +
        "no se permite firmar sesiones sin él."
    );
  }
  return "cedersa-dev-secret-change-in-production";
}

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: "CEDERSA",
      credentials: {
        email: { label: "Correo electrónico", type: "email" },
        password: { label: "Contraseña", type: "password" },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null;
        const email = credentials.email.toLowerCase().trim();
        // Límite de intentos (tanda 9): por correo y por IP, guardado en
        // Postgres. Bloqueado → se rechaza sin revisar la contraseña (ni
        // siquiera la correcta) y sin contar el intento.
        const keys = loginKeys(email, clientIpFromHeaders(req?.headers as any));
        const block = await getLoginBlock(keys);
        if (block.blocked) throw new Error(loginBlockedMessage(block.minutesLeft));

        const user = await db.user.findUnique({ where: { email } });
        // Sin cuenta (o desactivada) se compara igual contra un hash de
        // relleno: el tiempo de respuesta no revela si el correo existe.
        const valid = await bcrypt.compare(
          credentials.password,
          user?.passwordHash ?? DUMMY_PASSWORD_HASH
        );
        if (!user || !user.active || !valid) {
          const after = await recordLoginAttempt(keys, false);
          if (after.blocked) {
            // Auditoría del bloqueo (solo si el correo es de una cuenta: la
            // bitácora exige una cuenta). Nunca se anota la IP.
            if (user) {
              await logAction(
                user.id,
                "LOGIN_BLOCKED",
                after.reason === "correo"
                  ? `Acceso bloqueado ${LOGIN_WINDOW_MINUTES} min: ${LOGIN_MAX_FAILS_PER_EMAIL} intentos fallidos seguidos con ${maskEmail(email)}`
                  : `Acceso bloqueado ${LOGIN_WINDOW_MINUTES} min: ${LOGIN_MAX_FAILS_PER_IP} intentos fallidos desde una misma conexión (último con ${maskEmail(email)})`
              );
            }
            throw new Error(loginBlockedMessage(after.minutesLeft));
          }
          return null;
        }
        await recordLoginAttempt(keys, true);
        // NOTA: el inicio de sesión NO vincula cuentas. El acceso de un USUARIO a
        // una ficha requiere que el personal del centro lo vincule explícitamente
        // (verificación de identidad incluida) desde Participantes.
        // Registro de auditoría de inicio de sesión
        await db.auditLog
          .create({
            data: {
              userId: user.id,
              action: "LOGIN",
              details: `Inicio de sesión: ${user.email}`,
            },
          })
          .catch(() => undefined);
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          passwordChangedAt: user.passwordChangedAt,
        } as any;
      },
    }),
  ],
  session: { strategy: "jwt", maxAge: 60 * 60 * 8 }, // 8 horas
  pages: { signIn: "/" },
  callbacks: {
    // El token se refresca en CADA solicitud: rol, nombre, correo y estado
    // (active) se leen de la base para que un cambio de rol o una
    // desactivación surtan efecto de inmediato, sin esperar el vencimiento
    // del JWT (8 h).
    //
    // Invalidación por cambio de contraseña: NO se usa iat, porque NextAuth
    // v4 re-firma la cookie en cada consulta (p. ej. GET /api/auth/session)
    // y re-emite iat=ahora, así que un token viejo "reviviría" con solo
    // consultar la sesión. En su lugar, al iniciar sesión se congela en el
    // token pwdAt = passwordChangedAt de ese momento (ms; 0 si era null) y
    // la sesión es válida solo mientras ese valor siga IGUAL en la base
    // (cambiar la contraseña, propia o asignada por ADMIN, lo altera).
    // Los tokens emitidos antes de este despliegue no traen pwdAt: se
    // tratan como 0 y siguen siendo válidos mientras passwordChangedAt
    // sea null en la base.
    //
    // La invalidación es PEGAJOSA: una vez token.valid === false se
    // devuelve tal cual, sin consultar la base, y jamás vuelve a true
    // (tampoco si la cuenta se reactiva: la persona inicia sesión de
    // nuevo y obtiene un token nuevo).
    async jwt({ token, user }) {
      if (user) {
        token.id = (user as any).id;
        token.role = (user as any).role;
        const pwdAt = (user as any).passwordChangedAt;
        token.pwdAt = pwdAt ? new Date(pwdAt).getTime() : 0;
      }
      // PEGAJOSO: si esta sesión ya fue invalidada, se queda así.
      if (token.valid === false) return token;
      if (token.id) {
        const dbUser = await db.user
          .findUnique({
            where: { id: token.id as string },
            select: {
              email: true,
              name: true,
              role: true,
              active: true,
              passwordChangedAt: true,
            },
          })
          .catch(() => null);
        const dbPwdAt = dbUser?.passwordChangedAt
          ? dbUser.passwordChangedAt.getTime()
          : 0;
        // Sin pwdAt (token anterior al despliegue) se compara como 0.
        const tokenPwdAt = typeof token.pwdAt === "number" ? token.pwdAt : 0;
        if (!dbUser || !dbUser.active || dbPwdAt !== tokenPwdAt) {
          token.valid = false;
        } else {
          token.valid = true;
          token.role = dbUser.role;
          token.name = dbUser.name;
          token.email = dbUser.email;
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        if (token.valid === false) {
          // Sesión invalidada en el servidor (contraseña cambiada, cuenta
          // desactivada o eliminada): responder como no autenticado.
          return { expires: session.expires };
        }
        (session.user as any).id = token.id;
        (session.user as any).role = token.role;
        (session.user as any).name = token.name ?? session.user.name;
        if (token.email) session.user.email = token.email as string;
      }
      return session;
    },
  },
  get secret() {
    return resolveAuthSecret();
  },
};
