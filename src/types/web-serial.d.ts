// Tipos mínimos de la Web Serial API (W3C) — solo lo que usa CEDERSA para
// leer el InBody 230 por USB. Declaración local para evitar una dependencia
// adicional (@types/w3c-web-serial); si lib.dom.d.ts incorpora la API en el
// futuro, estos nombres se fusionan sin conflicto mientras las firmas coincidan.

interface SerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialOptions {
  baudRate: number;
  dataBits?: number;
  parity?: "none" | "even" | "odd";
  stopBits?: number;
  bufferSize?: number;
  flowControl?: "none" | "hardware";
}

interface SerialOutputSignals {
  dataTerminalReady?: boolean;
  requestToSend?: boolean;
  break?: boolean;
}

interface SerialPort {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: SerialOptions): Promise<void>;
  close(): Promise<void>;
  getInfo(): SerialPortInfo;
  setSignals?(signals: SerialOutputSignals): Promise<void>;
  forget?(): Promise<void>;
}

interface SerialPortRequestOptions {
  filters?: Array<{ usbVendorId?: number; usbProductId?: number }>;
}

interface Serial extends EventTarget {
  requestPort(options?: SerialPortRequestOptions): Promise<SerialPort>;
  getPorts(): Promise<SerialPort[]>;
}

interface Navigator {
  readonly serial: Serial;
}
