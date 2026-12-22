// Plantilla CSV de ejemplo para importar evaluaciones históricas (tanda 8).
// Es copia de public/inbody-template.csv, que es la que se descarga desde la
// app. Datos FICTICIOS. Las columnas se reconocen sin importar tildes,
// mayúsculas ni las unidades entre paréntesis (ver src/lib/inbody/parser.ts).
// La columna ID es el código interno de la ficha (o la cédula).
export const INBODY_TEMPLATE_CSV = `ID,Fecha (AAAA-MM-DD HH:MM),Estatura (cm),Peso (kg),Agua corporal total (L),Masa muscular esquelética (kg),Masa grasa (kg),% Grasa,Grasa visceral,Agua extracelular (L),Agua intracelular (L),Resistencia (ohm),Reactancia (ohm),Impedancia (ohm),Ángulo de fase (°)
P-EJEMPLO1,2025-03-14 08:30,175.0,78.5,42.3,35.1,12.4,15.8,7,16.2,26.1,475.2,52.3,478.0,6.3
P-EJEMPLO2,2025-06-02 10:15,162.0,58.0,30.5,22.0,15.0,25.9,6,11.7,18.8,520.1,58.0,523.0,6.4
`;
