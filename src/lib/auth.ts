import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";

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
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null;
        const user = await db.user.findUnique({
          where: { email: credentials.email.toLowerCase().trim() },
        });
        if (!user || !user.active) return null;
        const valid = await bcrypt.compare(credentials.password, user.passwordHash);
        if (!valid) return null;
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
    // del JWT (8 h). Además, un token emitido antes del último cambio de
    // contraseña (User.passwordChangedAt) queda invalidado.
    async jwt({ token, user }) {
      if (user) {
        token.id = (user as any).id;
        token.role = (user as any).role;
      }
      if (token.id) {
        const dbUser = await db.user
          .findUnique({
            where: { id: token.id as string },
            select: {
              id: true,
              email: true,
              name: true,
              role: true,
              active: true,
              passwordChangedAt: true,
            },
          })
          .catch(() => null);
        const issuedAtMs = typeof token.iat === "number" ? token.iat * 1000 : null;
        if (
          !dbUser ||
          !dbUser.active ||
          (dbUser.passwordChangedAt !== null &&
            issuedAtMs !== null &&
            // Comparación con granularidad de SEGUNDOS: iat se emite truncado
            // al segundo, así que un inicio de sesión realizado en el mismo
            // segundo que el cambio de contraseña no debe rechazarse.
            Math.floor(issuedAtMs / 1000) < Math.floor(dbUser.passwordChangedAt.getTime() / 1000))
        ) {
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
