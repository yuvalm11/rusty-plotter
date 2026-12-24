import type { Transport } from "./transport";

/** Byte pipe to a board whose USB port is held by the machine running the server. */
export class SocketTransport implements Transport {
  onData: ((chunk: Uint8Array) => void) | null = null;
  onClose: (() => void) | null = null;

  private constructor(
    private readonly socket: WebSocket,
    readonly label: string,
  ) {}

  static open(url: string, label: string): Promise<SocketTransport> {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    return new Promise((resolve, reject) => {
      let opened = false;
      socket.onopen = () => {
        opened = true;
        const transport = new SocketTransport(socket, label);
        socket.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) transport.onData?.(new Uint8Array(event.data));
        };
        socket.onclose = () => transport.onClose?.();
        resolve(transport);
      };
      socket.onerror = () => {
        if (!opened) reject(new Error(`${label} socket failed`));
      };
    });
  }

  async send(data: Uint8Array) {
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error("socket is closed");
    const copy = new ArrayBuffer(data.byteLength);
    new Uint8Array(copy).set(data);
    this.socket.send(copy);
  }

  async close() {
    this.socket.close();
  }
}
