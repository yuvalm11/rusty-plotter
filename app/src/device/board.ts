import { encodeFrame, FrameReader } from "../protocol/framing";
import { Command, decodeReport, encodeCommand, Nack, Report, Role, Status } from "../protocol/messages";
import type { Transport } from "./transport";

type Info = Extract<Report, { type: "info" }>;
type NackReport = Extract<Report, { type: "nack" }>;

/** One connected board: sends commands, tracks its latest status. */
export class Board {
  info: Info | null = null;
  status: Status | null = null;
  /** `performance.now()` when the last status arrived. */
  statusAt = 0;
  private reader = new FrameReader();
  private statusListeners = new Set<(status: Status) => void>();
  private nackListeners = new Set<(nack: NackReport) => void>();
  private infoWaiters: ((info: Info) => void)[] = [];

  constructor(readonly transport: Transport) {
    transport.onData = (chunk) => {
      for (const payload of this.reader.push(chunk)) {
        const report = decodeReport(payload);
        if (report) this.handle(report);
      }
    };
  }

  get role(): Role | null {
    return this.info?.role ?? null;
  }

  private handle(report: Report) {
    switch (report.type) {
      case "info":
        this.info = report;
        this.infoWaiters.splice(0).forEach((resolve) => resolve(report));
        break;
      case "status": {
        const { type: _, ...status } = report;
        this.status = status;
        this.statusAt = performance.now();
        this.statusListeners.forEach((listener) => listener(status));
        break;
      }
      case "nack":
        this.nackListeners.forEach((listener) => listener(report));
        break;
    }
  }

  send(command: Command): Promise<void> {
    return this.transport.send(encodeFrame(encodeCommand(command)));
  }

  onStatus(listener: (status: Status) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onNack(listener: (nack: NackReport) => void): () => void {
    this.nackListeners.add(listener);
    return () => this.nackListeners.delete(listener);
  }

  async hello(timeoutMs = 1500): Promise<Info> {
    const info = new Promise<Info>((resolve) => this.infoWaiters.push(resolve));
    await this.send({ type: "hello" });
    return withTimeout(info, timeoutMs, "board did not answer");
  }

  /** Wait for a status that satisfies `predicate` (the current one counts). */
  waitFor(predicate: (status: Status) => boolean, timeoutMs: number, what = "board state"): Promise<Status> {
    if (this.status && predicate(this.status)) return Promise.resolve(this.status);
    let stop = () => {};
    const found = new Promise<Status>((resolve) => {
      stop = this.onStatus((status) => {
        if (predicate(status)) resolve(status);
      });
    });
    return withTimeout(found, timeoutMs, `timed out waiting for ${what}`).finally(stop);
  }

  /**
   * Send a command and wait for a status that reflects it. Periodic status
   * reports can overtake the reply, so pass `applied` when the caller needs
   * to see the command's effect.
   */
  async command(command: Command, applied: (status: Status) => boolean = () => true, timeoutMs = 500): Promise<Status> {
    let stopStatus = () => {};
    let stopNack = () => {};
    const reply = new Promise<Status>((resolve, reject) => {
      stopStatus = this.onStatus((status) => {
        if (applied(status)) resolve(status);
      });
      stopNack = this.onNack((nack) => reject(new Error(`${command.type} rejected: ${Nack[nack.reason] ?? nack.reason}`)));
    });
    await this.send(command);
    return withTimeout(reply, timeoutMs, `${command.type} not acknowledged`).finally(() => {
      stopStatus();
      stopNack();
    });
  }

  requestStatus(): Promise<Status> {
    return this.command({ type: "getStatus" });
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
