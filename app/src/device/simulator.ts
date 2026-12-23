import { encodeFrame, FrameReader } from "../protocol/framing";
import {
  BoardState,
  Command,
  decodeCommand,
  encodeReport,
  Fault,
  Flags,
  Nack,
  PROTOCOL_VERSION,
  Report,
  Role,
  Status,
} from "../protocol/messages";
import type { Transport } from "./transport";

/**
 * A stand-in for the three boards that behaves like the firmware
 * (`crates/motion-core/src/channel.rs`), so the whole app can be used and
 * tested without hardware. All boards share one frame clock, like boards on
 * one USB bus.
 */
export class SimBus {
  private readonly t0: number;
  private readonly boards: SimBoard[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.t0 = now();
  }

  /** Frames since the bus started (1 ms each). */
  get frame(): number {
    return Math.floor(this.now() - this.t0);
  }

  add(board: SimBoard) {
    this.boards.push(board);
  }

  /** Advance every board to the current frame. Called by a timer, or by tests. */
  step() {
    const frame = this.frame;
    for (const board of this.boards) board.advanceTo(frame);
  }

  start() {
    this.timer ??= setInterval(() => this.step(), 4);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

class SimChannel {
  private buf = new Map<number, number>();
  received = 0;
  cursor = 0;
  finished = false;
  start = 0;
  state = BoardState.Idle;
  fault = Fault.None;
  position = 0;

  constructor(
    private readonly capacity: number,
    private readonly maxStep: number,
  ) {}

  get free() {
    return this.capacity - (this.received - this.cursor);
  }

  push(first: number, values: ArrayLike<number>): boolean {
    if (this.state === BoardState.Faulted) return false;
    if (this.state === BoardState.Idle && first === 0) {
      this.buf.clear();
      this.received = this.cursor = 0;
      this.finished = false;
    }
    if (first !== this.received || this.finished) return this.setFault(Fault.OutOfOrder);
    if (values.length > this.free) return this.setFault(Fault.Overflow);
    for (let i = 0; i < values.length; i++) {
      const previous = this.received === 0 ? this.position : this.buf.get(this.received - 1)!;
      if (Math.abs(values[i] - previous) > this.maxStep) return this.setFault(Fault.Jump);
      this.buf.set(this.received++, values[i]);
    }
    return true;
  }

  setFault(fault: Fault): false {
    this.state = BoardState.Faulted;
    this.fault = fault;
    return false;
  }

  halt() {
    this.state = BoardState.Idle;
    this.fault = Fault.None;
    this.received = this.cursor = 0;
    this.finished = false;
    this.buf.clear();
  }

  tick(frame: number) {
    if (this.state === BoardState.Armed) {
      if (frame < this.start) return;
      this.state = BoardState.Running;
    }
    if (this.state !== BoardState.Running) return;
    const k = frame - this.start;
    const last = this.received - 1;
    if (this.received > 0 && k < last) {
      this.cursor = k;
      this.position = this.buf.get(k)!;
      this.buf.delete(k - 2);
    } else if (this.finished) {
      if (this.received > 0) this.position = this.buf.get(last)!;
      this.cursor = this.received;
      this.state = BoardState.Idle;
    } else {
      if (this.received > 0 && k === last) this.position = this.buf.get(last)!;
      this.cursor = Math.min(k, this.received);
      this.setFault(Fault.Underrun);
    }
  }
}

export interface SimLimits {
  /** Motor A's switch closes at or below this position. */
  motorAMin: number;
  /** Motor B's switch closes at or above this position. */
  motorBMax: number;
}

export class SimBoard implements Transport {
  onData: ((chunk: Uint8Array) => void) | null = null;
  onClose: (() => void) | null = null;
  readonly label: string;
  private reader = new FrameReader();
  private channel: SimChannel;
  private frame = 0;
  private lastStatusFrame = 0;
  private amplitude = 0;
  private limitHalt = false;
  private penMovingUntil = 0;
  private closed = false;

  constructor(
    readonly role: Role,
    bus: SimBus,
    private readonly limits: SimLimits,
  ) {
    this.label = `simulated ${Role[role]}`;
    this.channel = new SimChannel(1024, role === Role.Pen ? 1 : 4096);
    bus.add(this);
  }

  private get switchClosed(): boolean {
    switch (this.role) {
      case Role.MotorA:
        return this.channel.position <= this.limits.motorAMin;
      case Role.MotorB:
        return this.channel.position >= this.limits.motorBMax;
      default:
        return this.channel.position === 0 && this.frame >= this.penMovingUntil;
    }
  }

  advanceTo(frame: number) {
    while (this.frame < frame) {
      this.frame++;
      const before = this.channel.position;
      if (this.limitHalt && this.channel.state === BoardState.Running && this.switchClosed) {
        this.channel.setFault(Fault.Limit);
      }
      this.channel.tick(this.frame);
      if (this.role === Role.Pen && this.channel.position !== before) this.penMovingUntil = this.frame + 150;
      if (this.frame - this.lastStatusFrame >= 20) {
        this.lastStatusFrame = this.frame;
        this.reply({ type: "status", ...this.status() });
      }
    }
  }

  private status(): Status {
    let flags = 0;
    if (this.switchClosed) flags |= Flags.Switch;
    if (this.limitHalt) flags |= Flags.LimitHalt;
    if (this.amplitude > 0) flags |= Flags.Enabled;
    if (this.role === Role.Pen && this.frame < this.penMovingUntil) flags |= Flags.PenMoving;
    return {
      state: this.channel.state,
      fault: this.channel.state === BoardState.Faulted ? this.channel.fault : Fault.None,
      frame: this.frame & 2047,
      cursor: this.channel.cursor,
      received: this.channel.received,
      position: this.channel.position,
      free: this.channel.free,
      flags,
    };
  }

  private reply(report: Report) {
    if (this.closed) return;
    const frame = encodeFrame(encodeReport(report));
    queueMicrotask(() => this.onData?.(frame));
  }

  async send(data: Uint8Array) {
    if (this.closed) throw new Error("port is closed");
    for (const payload of this.reader.push(data)) {
      const command = decodeCommand(payload);
      if (command) this.handle(command);
    }
  }

  private nack(command: number, reason: Nack) {
    this.reply({ type: "nack", command, reason });
  }

  private handle(command: Command) {
    const ch = this.channel;
    const isMotor = this.role !== Role.Pen;
    switch (command.type) {
      case "hello":
        return this.reply({ type: "info", protocol: PROTOCOL_VERSION, role: this.role, firmware: [0, 1], capacity: 1024 });
      case "samples":
        if (ch.push(command.first, command.values)) return;
        break;
      case "start": {
        const ahead = (command.frame - (this.frame & 2047)) & 2047;
        if (ahead > 1024) return this.nack(0x11, Nack.LateStart);
        if (ch.state !== BoardState.Idle || ch.received === 0) return this.nack(0x11, Nack.Busy);
        ch.start = this.frame + ahead;
        ch.cursor = 0;
        ch.state = BoardState.Armed;
        break;
      }
      case "finish":
        ch.finished = true;
        break;
      case "halt":
        ch.halt();
        break;
      case "setPosition":
        if (ch.state !== BoardState.Idle || ch.cursor !== ch.received) return this.nack(0x20, Nack.Busy);
        ch.position = isMotor ? command.position : Math.max(0, Math.min(1, command.position));
        break;
      case "setCurrent":
        if (!isMotor) return this.nack(0x21, Nack.Unsupported);
        this.amplitude = Math.min(1024, command.amplitude);
        break;
      case "setLimitHalt":
        if (!isMotor) return this.nack(0x22, Nack.Unsupported);
        this.limitHalt = command.enabled;
        break;
      case "setPen":
        if (isMotor) return this.nack(0x30, Nack.Unsupported);
        if (ch.state === BoardState.Armed || ch.state === BoardState.Running) return this.nack(0x30, Nack.Busy);
        if (ch.position !== (command.down ? 1 : 0)) this.penMovingUntil = this.frame + 150;
        if (ch.cursor === ch.received) ch.position = command.down ? 1 : 0;
        break;
      case "penConfig":
        if (isMotor) return this.nack(0x31, Nack.Unsupported);
        break;
      case "getStatus":
      case "bootloader":
        break;
    }
    this.reply({ type: "status", ...this.status() });
  }

  async close() {
    this.closed = true;
    this.onClose?.();
  }
}
