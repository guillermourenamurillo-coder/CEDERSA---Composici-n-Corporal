// Edad y zona horaria institucionales de CEDERSA (Costa Rica).
// ============================================================================
// Este módulo se importa tanto en el cliente como en el servidor: NO importar
// aquí nada de Prisma ni de la base de datos.
//
// APP_TIME_ZONE es la ÚNICA constante de zona horaria del sistema. Todo
// formateo o límite de fecha/hora (PDF, dashboard, pantallas, "hoy", "este
// mes") debe usarla, porque el servidor de producción corre en UTC y las
// evaluaciones se registran y se leen en hora de Costa Rica: sin esto, las
// mediciones después de las 18:00 hora local salen con la fecha del día
// siguiente y el PDF muestra la hora 6 horas adelantada.
// ============================================================================

export const APP_TIME_ZONE = "America/Costa_Rica";

// Partes de fecha (calendario) de un instante interpretado en la zona
// institucional. month es 1-12.
export function appDateParts(at: Date | string): {
  year: number;
  month: number;
  day: number;
} {
  const d = typeof at === "string" ? new Date(at) : at;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

// Años cumplidos entre una fecha de nacimiento y un instante.
// - La fecha de nacimiento se interpreta como FECHA DE CALENDARIO, sin
//   corrimiento por zona horaria (se guarda a medianoche UTC y se leen sus
//   componentes UTC): "1990-05-10" es 10 de mayo, en cualquier zona.
// - El instante "at" se interpreta en la zona institucional (Costa Rica):
//   una medición de las 20:00 del 20 de diciembre en Costa Rica se compara
//   contra la fecha calendario del 20 de diciembre, aunque el servidor esté
//   en UTC.
// - Compara mes y día: quien aún no cumplió años tiene la edad cumplida
//   (la resta simple de años le sumaba uno).
export function ageAt(birthDate: Date | string, at: Date | string): number {
  const b = typeof birthDate === "string" ? new Date(birthDate) : birthDate;
  const a = typeof at === "string" ? new Date(at) : at;
  if (isNaN(b.getTime()) || isNaN(a.getTime())) return 0;
  const by = b.getUTCFullYear();
  const bm = b.getUTCMonth();
  const bd = b.getUTCDate();
  const { year: ay, month: am, day: ad } = appDateParts(a);
  let age = ay - by;
  if (am - 1 < bm || (am - 1 === bm && ad < bd)) age--;
  return age;
}

// Offset en milisegundos de la zona institucional en un instante dado
// (Costa Rica: UTC-6 fijo, sin horario de verano). Se obtiene de Intl para
// no codificar el offset a mano.
function zoneOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TIME_ZONE,
    timeZoneName: "longOffset",
  }).formatToParts(at);
  const name = parts.find((p) => p.type === "timeZoneName")?.value || "GMT";
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name);
  if (!m) return 0;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3] || 0)) * 60000;
}

// Instante UTC de la 00:00 de una fecha calendario en la zona institucional.
// year y month1-12 (mes calendario). Con él se definen los límites de "hoy"
// y "este mes" del lado del servidor sin depender de su zona local.
export function appDayStartUtc(year: number, month: number, day: number): Date {
  const naive = Date.UTC(year, month - 1, day, 0, 0, 0);
  // Dos iteraciones bastan incluso si la zona tuviera horario de verano.
  let ts = naive - zoneOffsetMs(new Date(naive));
  ts = naive - zoneOffsetMs(new Date(ts));
  return new Date(ts);
}

// Inicio de "hoy" (00:00) en la zona institucional.
export function appTodayStartUtc(now: Date = new Date()): Date {
  const { year, month, day } = appDateParts(now);
  return appDayStartUtc(year, month, day);
}

// Inicio del mes calendario en curso en la zona institucional.
export function appMonthStartUtc(now: Date = new Date()): Date {
  const { year, month } = appDateParts(now);
  return appDayStartUtc(year, month, 1);
}
