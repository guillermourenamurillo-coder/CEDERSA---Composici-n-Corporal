// Búsqueda de texto normalizada — CEDERSA
// ============================================================================
// Normalización compartida entre todos los buscadores de la interfaz
// (selector de participantes, filtro de la tabla Participantes y buscador de
// cuentas vinculables). Las reglas son institucionales:
//
//  - Sin distinguir mayúsculas.
//  - Sin distinguir tildes ni la ñ ("jose" encuentra "José", "munoz"
//    encuentra "Muñoz").
//  - Texto parcial, en cualquier parte del valor ("gonz" encuentra
//    "González").
//  - Varias palabras en cualquier orden: cada palabra buscada debe aparecer
//    en ALGUNO de los campos del registro ("gonz mar" encuentra
//    "María González" porque "gonz" está en el apellido y "mar" en el nombre).
//
// Este módulo se importa tanto en el cliente como en el servidor: NO importar
// aquí nada de Prisma ni de la base de datos.

// Aplica NFD y elimina las marcas diacríticas combinantes: á→a, é→e, ñ→n,
// ü→u. También plegar mayúsculas, convertir todo espacio (incluidos tab y
// saltos) a un solo espacio y recortar los extremos.
export function normalizeSearchText(value: string): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Divide una consulta en palabras normalizadas (ignora espacios extra).
export function searchWords(query: string): string[] {
  return normalizeSearchText(query).split(" ").filter(Boolean);
}

// ¿Coincide un registro cuyos campos ya normalizados son `normFields` con la
// consulta `query`? Cada palabra de la consulta debe estar contenida (substring)
// en al menos uno de los campos normalizados, sin importar el orden.
export function matchesAllWords(normFields: string[], query: string): boolean {
  const words = searchWords(query);
  if (words.length === 0) return true; // consulta vacía: coincide todo
  return words.every((w) => normFields.some((f) => f.includes(w)));
}

// Rango de coincidencia para ordenar resultados:
//   0 = algún campo EMPIEZA con la consulta completa (mejor coincidencia);
//   1 = el resto (las palabras aparecen pero no al inicio).
// Solo se evalúa si la consulta tiene una única palabra o varias; con la
// consulta vacía todo es rango 0.
export function searchRank(normFields: string[], query: string): 0 | 1 {
  const q = normalizeSearchText(query);
  if (!q) return 0;
  return normFields.some((f) => f.startsWith(q)) ? 0 : 1;
}

// Comparación alfabética entre dos textos normalizados (es-CL de respaldo
// para colas). Determinista y sin depender del locale del navegador.
export function compareNormalized(a: string, b: string): number {
  const na = normalizeSearchText(a);
  const nb = normalizeSearchText(b);
  return na < nb ? -1 : na > nb ? 1 : 0;
}

// Resultado de un filtrado con límite.
export interface SearchWindow<T> {
  // Elementos que caben en la ventana (máximo `limit`), ya ordenados.
  items: T[];
  // true si hubo que recortar: hay más coincidencias que las mostradas y
  // conviene refinar la búsqueda.
  truncated: boolean;
}

// Filtra una lista con las reglas de búsqueda institucionales y la ordena:
// primero los que empiezan con lo buscado, luego alfabéticamente; recorta a
// `limit` resultados. `getFields` devuelve los campos sin normalizar del
// registro (se normalizan aquí una sola vez por elemento).
export function searchAndSort<T>(
  list: T[],
  query: string,
  getFields: (item: T) => string[],
  limit = 50
): SearchWindow<T> {
  const q = normalizeSearchText(query);
  // Precalcular los campos normalizados de cada elemento una sola vez.
  const normFields = new Map<T, string[]>();
  const matches: T[] = [];
  for (const item of list) {
    const fields = getFields(item).map(normalizeSearchText);
    normFields.set(item, fields);
    if (matchesAllWords(fields, q)) matches.push(item);
  }
  matches.sort((a, b) => {
    const ra = searchRank(normFields.get(a)!, q);
    const rb = searchRank(normFields.get(b)!, q);
    if (ra !== rb) return ra - rb;
    return compareNormalized(
      getFields(a)[0] || "",
      getFields(b)[0] || ""
    );
  });
  return {
    items: matches.slice(0, limit),
    truncated: matches.length > limit,
  };
}
