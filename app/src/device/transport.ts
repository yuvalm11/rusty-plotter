/** A byte pipe to one board. */
export interface Transport {
  readonly label: string;
  send(data: Uint8Array): Promise<void>;
  onData: ((chunk: Uint8Array) => void) | null;
  onClose: (() => void) | null;
  close(): Promise<void>;
}

/** USB IDs every plotter board reports (pid.codes test VID/PID). */
export const USB_FILTER: SerialPortFilter = { usbVendorId: 0x1209, usbProductId: 0x0001 };

export class WebSerialTransport implements Transport {
  onData: ((chunk: Uint8Array) => void) | null = null;
  onClose: (() => void) | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private closed = false;

  private constructor(
    private readonly port: SerialPort,
    readonly label: string,
  ) {}

  static async open(port: SerialPort): Promise<WebSerialTransport> {
    // USB CDC ignores the baud rate, but Web Serial requires one.
    await port.open({ baudRate: 115200, bufferSize: 16384 });
    const info = port.getInfo();
    const transport = new WebSerialTransport(port, `USB ${info.usbVendorId?.toString(16)}:${info.usbProductId?.toString(16)}`);
    transport.writer = port.writable!.getWriter();
    void transport.readLoop();
    return transport;
  }

  private async readLoop() {
    while (!this.closed && this.port.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) this.onData?.(value);
        }
      } catch {
        break;
      } finally {
        this.reader.releaseLock();
        this.reader = null;
      }
    }
    if (!this.closed) {
      this.closed = true;
      this.onClose?.();
    }
  }

  async send(data: Uint8Array) {
    if (!this.writer) throw new Error("port is closed");
    await this.writer.write(data);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.reader?.cancel();
      this.writer?.releaseLock();
      await this.port.close();
    } catch {
      // The device may already be gone.
    }
    this.onClose?.();
  }
}
