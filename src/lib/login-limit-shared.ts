// Límite de intentos de inicio de sesión (tanda 9): textos compartidos entre
// el servidor (src/lib/login-limit.ts) y la pantalla de inicio. Este archivo
// se importa en el cliente: NO importar aquí nada de la base de datos.

// Comienzo fijo del mensaje de bloqueo: la pantalla de inicio lo reconoce
// para mostrarlo tal cual (cualquier otro error se muestra como
// "Credenciales inválidas").
export const LOGIN_BLOCKED_PREFIX = "Demasiados intentos fallidos";

export function loginBlockedMessage(minutes: number): string {
  const m = Math.max(1, Math.ceil(minutes));
  return (
    `${LOGIN_BLOCKED_PREFIX}. Por seguridad, el acceso queda bloqueado por ` +
    `unos minutos: intente de nuevo en ${m} ${m === 1 ? "minuto" : "minutos"}.`
  );
}
