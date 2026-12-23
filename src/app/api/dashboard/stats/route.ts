import { db } from "@/lib/db";
import { getAppSession, unauthorizedResponse, forbiddenResponse } from "@/lib/permissions";
import { ageAt, appTodayStartUtc, appMonthStartUtc } from "@/lib/age";

// GET /api/dashboard/stats — resumen administrativo de CEDERSA.
// Solo ADMIN y EVALUADOR: además de agregados, incluye las últimas
// evaluaciones con nombre y código interno de la persona evaluada, un dato
// personal que el rol INVESTIGADOR (datos anónimos) no puede ver.
// USUARIO: 403 (no tiene acceso a estadísticas del centro).
export async function GET() {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN" && user.role !== "EVALUADOR") return forbiddenResponse();

  // "Hoy" y "este mes" en la zona institucional (America/Costa_Rica): el
  // servidor de producción corre en UTC y sin esto las evaluaciones de
  // después de las 18:00 hora local se contarían en el día siguiente.
  const now = new Date();
  const startToday = appTodayStartUtc(now);
  const startMonth = appMonthStartUtc(now);

  const [todayCount, monthCount, participantsCount, measurementsCount, devicesCount] = await Promise.all([
    // Las evaluaciones anuladas no cuentan (tanda 7).
    db.measurement.count({ where: { measuredAt: { gte: startToday }, voided: false } }),
    db.measurement.count({ where: { measuredAt: { gte: startMonth }, voided: false } }),
    // Personas con al menos una evaluación no anulada (no todas las fichas).
    db.participant.count({ where: { measurements: { some: { voided: false } } } }),
    db.measurement.count({ where: { voided: false } }),
    db.device.count(),
  ]);

  // Distribución por sexo
  const sexDist = await db.participant.groupBy({
    by: ["sex"],
    _count: true,
  });

  // Rangos etarios (calculados en JS para portabilidad entre motores SQL)
  const participants = await db.participant.findMany({ select: { birthDate: true } });
  const ageBuckets = { "<18": 0, "18-40": 0, "41-60": 0, "61+": 0 };
  for (const p of participants) {
    // Edad exacta (años cumplidos, comparando mes y día).
    const age = ageAt(p.birthDate, now);
    if (age < 18) ageBuckets["<18"]++;
    else if (age <= 40) ageBuckets["18-40"]++;
    else if (age <= 60) ageBuckets["41-60"]++;
    else ageBuckets["61+"]++;
  }

  // Distribución por población
  const popDist = await db.participant.groupBy({
    by: ["populationCategory"],
    _count: true,
  });

  // Últimas evaluaciones (las anuladas no cuentan, tanda 7).
  const recent = await db.measurement.findMany({
    where: { voided: false },
    orderBy: { measuredAt: "desc" },
    take: 6,
    include: {
      participant: { select: { internalId: true, fullName: true } },
      device: { select: { manufacturer: true, model: true } },
    },
  });

  return Response.json({
    todayCount,
    monthCount,
    participantsCount,
    measurementsCount,
    devicesCount,
    sexDist,
    ageBuckets,
    popDist,
    recent,
  });
}
