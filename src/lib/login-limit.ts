// Límite de intentos de inicio de sesión (tanda 9) — solo servidor.
// ============================================================================
// La app corre en Vercel sin servidor: un contador en memoria no se comparte
// entre instancias, así que cada intento se guarda en Postgres (LoginAttempt).
//
// Criterio (acordado con el autor):
//   - por CORREO: 5 intentos fallidos dentro de 15 minutos bloquean ese
//     correo 15 minutos, contados desde el último fallo. Un inicio de sesión
//     correcto reinicia la cuenta de fallos de ese correo;
//   - por IP: 30 intentos fallidos dentro de 15 minutos bloquean esa conexión
//     15 minutos. El límite es alto porque en el centro varias personas
//     comparten la red de la UNA; un acierto NO lo reinicia.
// Mientras dura el bloqueo se rechaza incluso la contraseña correcta, y los
// intentos bloqueados no se cuentan (el bloqueo no se alarga solo).
//
// Privacidad (Ley 8968): ni el correo ni la IP se guardan en claro, solo su
// huella HMAC-SHA256 con NEXTAUTH_SECRET. Los registros de más de 24 h se
// borran en cada intento.
//
// El mensaje al usuario es el mismo exista o no el correo: no revela si hay
// una cuenta con ese correo.
// ============================================================================
import { createHmac } from "crypto";
import { db } from "@/lib/db";

export const LOGIN_MAX_FAILS_PER_EMAIL = 5;
export const LOGIN_MAX_FAILS_PER_IP = 30;
export const LOGIN_WINDOW_MINUTES = 15;
const WINDOW_MS = LOGIN_WINDOW_MINUTES * 60 * 1000;
const RETENTION_MS = 24 * 60 * 60 * 1000;

export { LOGIN_BLOCKED_PREFIX, loginBlockedMessage } from "@/lib/login-limit-shared";

function hmacKey(): string {
  // En producción NEXTAUTH_SECRET siempre existe (sin ella auth.ts no firma
  // sesiones); el respaldo es solo para desarrollo local.
  const s = process.env.NEXTAUTH_SECRET;
  return s && s.trim() ? s : "cedersa-dev-login-limit";
}

function fingerprint(kind: "email" | "ip", value: string): string {
  return createHmac("sha256", hmacKey()).update(`${kind}:${value}`).digest("hex");
}

// IP del cliente. En Vercel, x-forwarded-for la pone la plataforma (el
// primer valor es la IP real); x-real-ip como respaldo.
export function clientIpFromHeaders(
  headers: Record<string, string | string[] | undefined> | undefined
): string {
  const get = (name: string): string | undefined => {
    const v = headers?.[name];
    return Array.isArray(v) ? v[0] : v;
  };
  const xff = get("x-forwarded-for");
  const first = xff?.split(",")[0]?.trim();
  return first || get("x-real-ip")?.trim() || "desconocida";
}

export interface LoginKeys {
  emailHash: string;
  ipHash: string;
}

export function loginKeys(email: string, ip: string): LoginKeys {
  return {
    emailHash: fingerprint("email", email.toLowerCase().trim()),
    ipHash: fingerprint("ip", ip),
  };
}

export interface LoginBlockState {
  blocked: boolean;
  // Minutos que faltan para poder intentar de nuevo (si está bloqueado).
  minutesLeft: number;
  reason: "correo" | "ip" | null;
}

// Fallos recientes (más nuevos primero) de un correo, posteriores a su
// último acierto, y de una IP.
async function recentFailures(keys: LoginKeys, now: number) {
  const since = new Date(now - WINDOW_MS);
  const lastSuccess = await db.loginAttempt.findFirst({
    where: { emailHash: keys.emailHash, success: true, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const emailSince = lastSuccess && lastSuccess.createdAt > since ? lastSuccess.createdAt : since;
  const [emailFails, ipFails] = await Promise.all([
    db.loginAttempt.findMany({
      where: { emailHash: keys.emailHash, success: false, createdAt: { gt: emailSince } },
      orderBy: { createdAt: "desc" },
      take: LOGIN_MAX_FAILS_PER_EMAIL,
      select: { createdAt: true },
    }),
    db.loginAttempt.findMany({
      where: { ipHash: keys.ipHash, success: false, createdAt: { gt: since } },
      orderBy: { createdAt: "desc" },
      take: LOGIN_MAX_FAILS_PER_IP,
      select: { createdAt: true },
    }),
  ]);
  return { emailFails, ipFails };
}

// ¿Está bloqueado este correo o esta IP en este momento?
export async function getLoginBlock(keys: LoginKeys, now = Date.now()): Promise<LoginBlockState> {
  const { emailFails, ipFails } = await recentFailures(keys, now);
  // El bloqueo dura WINDOW desde el fallo más reciente; como los intentos
  // bloqueados no se registran, al vencer ya no quedan fallos en la ventana.
  const left = (fails: { createdAt: Date }[]) =>
    (fails[0].createdAt.getTime() + WINDOW_MS - now) / 60000;
  if (emailFails.length >= LOGIN_MAX_FAILS_PER_EMAIL) {
    return { blocked: true, minutesLeft: left(emailFails), reason: "correo" };
  }
  if (ipFails.length >= LOGIN_MAX_FAILS_PER_IP) {
    return { blocked: true, minutesLeft: left(ipFails), reason: "ip" };
  }
  return { blocked: false, minutesLeft: 0, reason: null };
}

// Registra un intento (acierto o fallo) y borra los registros vencidos.
// Devuelve el estado de bloqueo tras registrarlo: si un fallo alcanzó el
// límite, `blocked` es true (el bloqueo empieza con este intento).
export async function recordLoginAttempt(
  keys: LoginKeys,
  success: boolean,
  now = Date.now()
): Promise<LoginBlockState> {
  await db.loginAttempt.create({
    data: { emailHash: keys.emailHash, ipHash: keys.ipHash, success, createdAt: new Date(now) },
  });
  await db.loginAttempt
    .deleteMany({ where: { createdAt: { lt: new Date(now - RETENTION_MS) } } })
    .catch(() => undefined);
  if (success) return { blocked: false, minutesLeft: 0, reason: null };
  return getLoginBlock(keys, now);
}
