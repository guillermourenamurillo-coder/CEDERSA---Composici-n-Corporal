import { db } from "@/lib/db";
import { getAppSession, unauthorizedResponse, forbiddenResponse } from "@/lib/permissions";
import { ageAt } from "@/lib/age";
import { computeEquationOutput } from "@/lib/equations/bia";

interface AgeAuditItem {
  measurementId: string;
  internalId: string;
  fullName: string;
  measuredAt: string;
  equationName: string;
  equationYear: number;
  oldAge: number;
  exactAge: number;
  outputVariable: string;
  storedValue: number | null;
  recomputedValue: number | null;
}

// GET /api/measurements/age-audit — consulta de SOLO LECTURA para ADMIN.
// Lista las evaluaciones guardadas cuya ecuación usa la edad en su fórmula y
// en las que la edad con que se calculó (resta de años del método antiguo)
// difiere de la edad exacta (años cumplidos en la fecha de la medición, en
// zona America/Costa_Rica). Para cada una muestra la edad usada, la exacta,
// el valor guardado y el que daría la ecuación con la edad exacta.
// NO reescribe ninguna evaluación: es solo para revisión del personal.
export async function GET() {
  const user = await getAppSession();
  if (!user) return unauthorizedResponse();
  if (user.role !== "ADMIN") return forbiddenResponse();

  // Solo mediciones con ecuación y con R (sin R la ecuación no se calculó).
  const rows = await db.measurement.findMany({
    where: {
      equationId: { not: null },
      resistanceR: { not: null },
    },
    include: {
      participant: {
        select: { internalId: true, fullName: true, birthDate: true, sex: true },
      },
      equation: true,
    },
    orderBy: { measuredAt: "desc" },
  });

  const out: AgeAuditItem[] = [];
  for (const m of rows) {
    const eq = m.equation;
    if (!eq) continue;
    // ¿La fórmula de la ecuación usa la edad?
    const vars = (eq.variablesRequired || "")
      .split(",")
      .map((s) => s.trim().toLowerCase());
    if (!vars.includes("age")) continue;
    // Edad con la que se guardó (método antiguo: año menos año, en UTC como
    // se calculaba en el servidor de producción) vs edad exacta.
    const oldAge =
      m.measuredAt.getUTCFullYear() - m.participant.birthDate.getUTCFullYear();
    const exactAge = ageAt(m.participant.birthDate, m.measuredAt);
    if (oldAge === exactAge) continue;
    // Valor guardado (salida principal de la ecuación) y el que daría la
    // edad exacta con los mismos datos de la medición.
    const storedValue =
      eq.outputVariable === "FFM"
        ? m.calcFFM
        : eq.outputVariable === "TBW"
          ? m.calcTBW
          : null;
    let recomputedValue: number | null = null;
    if (m.heightCm != null && m.resistanceR != null) {
      try {
        const sexCode = m.participant.sex === "MASCULINO" ? 1 : 0;
        const { value } = computeEquationOutput(eq, {
          height: m.heightCm,
          weight: m.weightKg ?? undefined,
          R: m.resistanceR,
          Xc: m.reactanceXc ?? undefined,
          age: exactAge,
          sexCode,
        });
        recomputedValue = value;
      } catch {
        recomputedValue = null;
      }
    }
    out.push({
      measurementId: m.id,
      internalId: m.participant.internalId,
      fullName: m.participant.fullName,
      measuredAt: m.measuredAt.toISOString(),
      equationName: eq.name,
      equationYear: eq.year,
      oldAge,
      exactAge,
      outputVariable: eq.outputVariable,
      storedValue,
      recomputedValue,
    });
  }

  return Response.json(out);
}
