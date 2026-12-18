// @ts-check
/**
 * InBody 230 — protocolo serie por USB (FTDI) y cliente Web Serial.
 *
 * Protocolo deducido por observación el 17-12-2026 (captura LookinBody 120 ↔ InBody 230)
 * y validado con dos pruebas activas. No es documentación oficial del fabricante.
 *
 * Trama: STX(02) DIR LEN_LO LEN_HI CMD1 CMD2 [datos] CHK ETX(03)
 *   DIR: 'z' (0x7A) PC→equipo, 'a' (0x61) equipo→PC
 *   N = longitud total: LEN_LO = N%64 + 4, LEN_HI = floor(N/64) + 10
 *   CHK = (suma de bytes desde DIR hasta antes de CHK) % 64 + 10
 *   Campos separados por ESC (0x1B); cada número termina en SUB (0x1A).
 *   Números: float32 little-endian escrito como 8 caracteres hex ASCII.
 *
 * Comandos usados (los únicos que este módulo envía):
 *   P0  estado → 'i','b','l' (en espera), 'm' (midiendo), 'r' (resultado listo)
 *   DP  encabezado del resultado: ID, sexo, estatura, edad, peso
 *   DR  resultado completo (≈2451 bytes)
 */

export const INBODY230_USB_FILTER = { usbVendorId: 0x0403, usbProductId: 0x6001 };
export const INBODY230_SERIAL_OPTIONS = /** @type {const} */ ({
  baudRate: 19200, dataBits: 8, parity: "none", stopBits: 1, flowControl: "none",
});

const STX = 0x02, ETX = 0x03, ESC = 0x1b, SUB = 0x1a, DIR_PC = 0x7a, DIR_DEVICE = 0x61;
const MAX_FRAME = 4096; // la trama más larga observada (DR) mide 2451 bytes

/** @param {number[]} payload comando + datos @returns {Uint8Array} */
export function buildFrame(payload) {
  const n = payload.length + 6;
  const body = [DIR_PC, (n % 64) + 4, Math.floor(n / 64) + 10, ...payload];
  const sum = body.reduce((a, b) => a + b, 0);
  return Uint8Array.from([STX, ...body, (sum % 64) + 10, ETX]);
}

export const COMMANDS = Object.freeze({
  P0: buildFrame([0x50, 0x30]),
  DP: buildFrame([0x44, 0x50]),
  DR: buildFrame([0x44, 0x52, ESC]),
});

/** @param {number} lo @param {number} hi */
export function frameLength(lo, hi) { return (hi - 10) * 64 + (lo - 4); }

/** @param {ArrayLike<number>} f */
export function checksumOk(f) {
  if (f.length < 6 || f[0] !== STX || f[f.length - 1] !== ETX) return false;
  let s = 0;
  for (let i = 1; i < f.length - 2; i++) s += f[i];
  return (s % 64) + 10 === f[f.length - 2];
}

/** Reensambla tramas a partir de trozos de bytes en cualquier corte. */
export class FrameReader {
  constructor() { /** @type {number[]} */ this.buf = []; this.discardedBytes = 0; }
  /** @param {ArrayLike<number>} bytes @returns {Uint8Array[]} */
  push(bytes) {
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i]);
    /** @type {Uint8Array[]} */ const out = [];
    for (;;) {
      const s = this.buf.indexOf(STX);
      if (s < 0) { this.discardedBytes += this.buf.length; this.buf = []; break; }
      if (s > 0) { this.discardedBytes += s; this.buf.splice(0, s); }
      if (this.buf.length < 4) break;
      const dir = this.buf[1], lo = this.buf[2], hi = this.buf[3];
      const n = frameLength(lo, hi);
      const headerOk = (dir === DIR_DEVICE || dir === DIR_PC) && lo >= 4 && lo <= 67 && hi >= 10 && n >= 8 && n <= MAX_FRAME;
      if (!headerOk) { this.buf.shift(); this.discardedBytes++; continue; }
      if (this.buf.length < n) break;
      const f = Uint8Array.from(this.buf.slice(0, n));
      if (checksumOk(f)) { this.buf.splice(0, n); out.push(f); }
      else { this.buf.shift(); this.discardedBytes++; } // re-sincronizar en el siguiente STX
    }
    return out;
  }
  /** Descarta un encabezado incompleto que quedó esperando (p. ej. tras un byte perdido). */
  resync() {
    if (this.buf.length && this.buf[0] === STX) { this.buf.shift(); this.discardedBytes++; }
    return this.push([]);
  }
}

/**
 * @typedef {{ fromDevice: boolean, cmd: string, data: string, bytes: Uint8Array }} Frame
 * @param {Uint8Array} f @returns {Frame}
 */
export function parseFrame(f) {
  let data = "";
  for (let i = 6; i < f.length - 2; i++) data += String.fromCharCode(f[i]);
  return { fromDevice: f[1] === DIR_DEVICE, cmd: String.fromCharCode(f[4], f[5]), data, bytes: f };
}

/** "6666E641" → 28.8  @param {string} hex */
export function hexToFloat(hex) {
  const b = new Uint8Array(4);
  for (let i = 0; i < 4; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  const v = new DataView(b.buffer).getFloat32(0, true);
  return Math.round(v * 1000) / 1000;
}

/** @param {Frame} p  Respuesta a P0 → letra de estado */
export function statusOf(p) { return p.data.charAt(0); }

/**
 * @typedef {{ id: string, sex: string, heightCm: number|null, age: number|null, weightKg: number|null }} InBodyHeader
 * @param {Frame} p @returns {InBodyHeader}
 */
export function decodeDP(p) {
  if (p.cmd !== "DP") throw new Error(`Se esperaba DP y llegó ${p.cmd}`);
  const fields = p.data.split(String.fromCharCode(ESC));
  const rest = fields.slice(2).join("\u0000");
  const nums = (rest.match(/[0-9A-F]{8}/g) || []).map(hexToFloat);
  return {
    id: fields[0] || "",
    sex: fields[1] || "",            // "M" / ¿"F"? (solo se ha visto "M")
    heightCm: nums.length > 0 ? nums[0] : null,
    age: nums.length > 1 ? Math.round(nums[1]) : null,
    weightKg: nums.length > 2 ? nums[nums.length - 1] : null,
  };
}

/** Índices del bloque de valores del DR (campo 4), confirmados contra la hoja impresa. */
export const DR_INDEX = Object.freeze({
  icwL: 0, ecwL: 1, proteinKg: 2, mineralKg: 3, bodyFatMassKg: 4, tbwL: 5,
  softLeanMassKg: 6, ffmKg: 7, boneMineralKg: 8, smmKg: 18, bmi: 22, pbf: 24, whr: 25,
  targetWeightKg: 64, weightControlKg: 65, fatControlKg: 66, muscleControlKg: 67, bmrKcal: 70,
  visceralFatCandidate: 234, // NO confirmado: valor cercano pero no idéntico al nivel de la hoja
  leanKg: [27, 28, 29, 30, 31], leanPct: [37, 38, 39, 40, 41],
  fatKg: [88, 89, 90, 91, 92], fatPct: [260, 261, 262, 263, 264],
  z20: [244, 245, 246, 247, 248], z100: [249, 250, 251, 252, 253],
  range: {
    tbwL: [257, 256], proteinKg: [148, 147], mineralKg: [150, 149], bodyFatMassKg: [152, 151],
    weightKg: [154, 153], bmrKcal: [171, 172], whr: [162, 161], bmi: [158, 157], pbf: [160, 159],
  },
});
const SEGMENTS = /** @type {const} */ (["rightArm", "leftArm", "trunk", "rightLeg", "leftLeg"]);

/**
 * @param {Frame} p
 */
export function decodeDR(p) {
  if (p.cmd !== "DR") throw new Error(`Se esperaba DR y llegó ${p.cmd}`);
  const fields = p.data.split(String.fromCharCode(ESC));
  const values = (fields[4] || "").split(String.fromCharCode(SUB))
    .filter((s) => /^[0-9A-F]{8}$/.test(s)).map(hexToFloat);
  if (values.length < 265) throw new Error(`DR incompleto: ${values.length} valores`);
  const v = (/** @type {number} */ i) => values[i];
  const seg = (/** @type {number[]} */ idx) =>
    Object.fromEntries(SEGMENTS.map((s, k) => [s, values[idx[k]]]));
  const ts = fields[0] || "";
  const deviceDateTime = /^\d{14}$/.test(ts)
    ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}`
    : null; // hora local del reloj del InBody (puede estar desajustado)
  const I = DR_INDEX;
  return {
    deviceDateTime,
    tbwL: v(I.tbwL), icwL: v(I.icwL), ecwL: v(I.ecwL),
    proteinKg: v(I.proteinKg), mineralKg: v(I.mineralKg), bodyFatMassKg: v(I.bodyFatMassKg),
    ffmKg: v(I.ffmKg), softLeanMassKg: v(I.softLeanMassKg), boneMineralKg: v(I.boneMineralKg),
    smmKg: v(I.smmKg), bmi: v(I.bmi), pbf: v(I.pbf), whr: v(I.whr), bmrKcal: v(I.bmrKcal),
    targetWeightKg: v(I.targetWeightKg), weightControlKg: v(I.weightControlKg),
    fatControlKg: v(I.fatControlKg), muscleControlKg: v(I.muscleControlKg),
    visceralFatCandidate: v(I.visceralFatCandidate),
    segmental: { leanKg: seg(I.leanKg), leanPct: seg(I.leanPct), fatKg: seg(I.fatKg), fatPct: seg(I.fatPct) },
    impedance: { "20": seg(I.z20), "100": seg(I.z100) },
    ranges: Object.fromEntries(Object.entries(I.range).map(([k, [lo, hi]]) => [k, [values[lo], values[hi]]])),
    header: fields.slice(0, 4),
    values,
  };
}

/** @param {Uint8Array} b */
export function toHex(b) { return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); }

/**
 * Convierte DP + DR al cuerpo que ya acepta POST /api/measurements de CEDERSA.
 * No llena resistanceR/reactanceXc/impedanceZ: el InBody 230 solo entrega impedancias
 * segmentarias (Z) a 20 y 100 kHz, que van a multiFreqData.
 * @param {InBodyHeader} dp @param {ReturnType<typeof decodeDR>} dr
 * @param {{ dpFrame?: Uint8Array, drFrame?: Uint8Array }} [raw]
 */
export function toMeasurementFields(dp, dr, raw = {}) {
  return {
    weightKg: dp.weightKg,
    heightCm: dp.heightCm,
    inbodyMuscleMass: dr.smmKg,
    inbodyFatMass: dr.bodyFatMassKg,
    inbodyFatPercent: dr.pbf,
    inbodyVisceralFat: null, // índice aún no confirmado: el evaluador lo copia de la pantalla del InBody
    inbodyTBW: dr.tbwL,
    inbodyECW: dr.ecwL,
    inbodyICW: dr.icwL,
    inbodySegmentalLean: JSON.stringify(dr.segmental.leanKg),
    multiFreqData: JSON.stringify({ "20": { Z: dr.impedance["20"] }, "100": { Z: dr.impedance["100"] } }),
    inbodyRawJson: JSON.stringify({
      source: "InBody230-USB", protocol: "observado-2026-12-17",
      deviceDateTime: dr.deviceDateTime, header: dp, decoded: { ...dr, values: undefined },
      values: dr.values, drHeader: dr.header,
      dpHex: raw.dpFrame ? toHex(raw.dpFrame) : undefined, drHex: raw.drFrame ? toHex(raw.drFrame) : undefined,
    }),
    dataOrigin: "USB",
  };
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Cliente Web Serial (Chrome/Edge). Solo envía P0, DP y DR.
 * Uso:
 *   const port = await navigator.serial.requestPort({ filters: [INBODY230_USB_FILTER] });
 *   const c = new InBody230Client(port); await c.open();
 *   const r = await c.waitForResult({ onStatus: s => ..., signal });
 *   await c.close();
 */
export class InBody230Client {
  /** @param {any} port SerialPort  @param {{ onFrame?: (f: Frame, dir: 'in'|'out') => void }} [opts] */
  constructor(port, opts = {}) {
    this.port = port; this.onFrame = opts.onFrame;
    this.fr = new FrameReader();
    /** @type {{cmd:string, resolve:(f:Frame)=>void, reject:(e:any)=>void, t:any}[]} */ this.waiters = [];
    this.reader = null; this.writer = null; this.readLoopDone = null; this.closed = false;
  }
  async open() {
    await this.port.open(INBODY230_SERIAL_OPTIONS);
    if (this.port.setSignals) await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.readLoopDone = this._readLoop();
  }
  async _readLoop() {
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const f of this.fr.push(value)) this._dispatch(parseFrame(f));
      }
    } catch (e) {
      if (!this.closed) for (const w of this.waiters.splice(0)) { clearTimeout(w.t); w.reject(e); }
    }
  }
  /** @param {Frame} p */
  _dispatch(p) {
    this.onFrame?.(p, "in");
    const i = this.waiters.findIndex((w) => w.cmd === p.cmd);
    if (i >= 0) { const [w] = this.waiters.splice(i, 1); clearTimeout(w.t); w.resolve(p); }
  }
  /** @param {Uint8Array} frame @param {string} cmd @param {number} timeoutMs @returns {Promise<Frame>} */
  request(frame, cmd, timeoutMs) {
    return new Promise((resolve, reject) => {
      const w = { cmd, resolve, reject, t: /** @type {any} */ (null) };
      w.t = setTimeout(() => {
        const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1);
        for (const f of this.fr.resync()) this._dispatch(parseFrame(f));
        reject(new Error(`El InBody no respondió a ${cmd}`));
      }, timeoutMs);
      this.waiters.push(w);
      this.onFrame?.(parseFrame(frame), "out");
      this.writer.write(frame).catch(reject);
    });
  }
  async status() { return statusOf(await this.request(COMMANDS.P0, "P0", 1000)); }

  /**
   * Sondea P0 hasta tener un resultado y lo descarga (DP + DR).
   * freshOnly (por defecto true): exige ver 'm' (midiendo) y luego 'r' en ESTA sesión,
   * para no importar el resultado anterior que el equipo conserva en 'r'.
   * @param {{ onStatus?: (s: string) => void, signal?: AbortSignal, freshOnly?: boolean,
   *           pollMs?: number, timeoutMs?: number }} [o]
   */
  async waitForResult(o = {}) {
    const { onStatus, signal, freshOnly = true, pollMs = 650, timeoutMs = 15 * 60 * 1000 } = o;
    const start = Date.now();
    let sawMeasuring = false, misses = 0;
    for (;;) {
      if (signal?.aborted) throw new Error("Lectura cancelada");
      if (Date.now() - start > timeoutMs) throw new Error("Tiempo de espera agotado");
      let s;
      try { s = await this.status(); misses = 0; }
      catch (e) { if (++misses >= 5) throw new Error("El InBody no responde. ¿Está encendido y con LookinBody cerrado?"); await sleep(pollMs); continue; }
      onStatus?.(s);
      if (s === "m") sawMeasuring = true;
      if (s === "r" && (!freshOnly || sawMeasuring)) break;
      await sleep(pollMs);
    }
    await sleep(300);
    const dpF = await this.request(COMMANDS.DP, "DP", 3000);
    await sleep(300);
    const drF = await this.request(COMMANDS.DR, "DR", 8000);
    const dp = decodeDP(dpF), dr = decodeDR(drF);
    return { dp, dr, receivedAt: new Date().toISOString(), fields: toMeasurementFields(dp, dr, { dpFrame: dpF.bytes, drFrame: drF.bytes }) };
  }
  async close() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) { clearTimeout(w.t); w.reject(new Error("Conexión cerrada")); }
    try { await this.reader?.cancel(); } catch {}
    try { await this.readLoopDone; } catch {}
    try { this.reader?.releaseLock(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
  }
}
