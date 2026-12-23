// Message encoding, identical to crates/protocol/src/lib.rs.

export const PROTOCOL_VERSION = 1;
export const MAX_SAMPLES_PER_MESSAGE = 64;

export enum Role {
  MotorA = 1,
  MotorB = 2,
  Pen = 3,
}

export const ROLE_NAMES: Record<Role, string> = {
  [Role.MotorA]: "Motor A",
  [Role.MotorB]: "Motor B",
  [Role.Pen]: "Pen",
};

export enum BoardState {
  Idle = 0,
  Armed = 1,
  Running = 2,
  Faulted = 3,
}

export enum Fault {
  None = 0,
  Underrun = 1,
  OutOfOrder = 2,
  Overflow = 3,
  Jump = 4,
  LateStart = 5,
  Limit = 6,
  PenTimeout = 7,
}

export const FAULT_TEXT: Record<Fault, string> = {
  [Fault.None]: "",
  [Fault.Underrun]: "ran out of samples (USB too slow?)",
  [Fault.OutOfOrder]: "samples arrived out of order",
  [Fault.Overflow]: "sample buffer overflow",
  [Fault.Jump]: "position jump rejected",
  [Fault.LateStart]: "start frame already passed",
  [Fault.Limit]: "limit switch hit",
  [Fault.PenTimeout]: "pen did not reach the up switch",
};

export const Flags = {
  Switch: 1 << 0,
  LimitHalt: 1 << 1,
  PenMoving: 1 << 2,
  Enabled: 1 << 3,
} as const;

export enum Nack {
  Busy = 1,
  Malformed = 2,
  Unsupported = 3,
  LateStart = 4,
  BadCrc = 5,
}

export interface PenTiming {
  stopUs: number;
  raiseUs: number;
  lowerUs: number;
  lowerMs: number;
  raiseTimeoutMs: number;
}

export type Command =
  | { type: "hello" }
  | { type: "getStatus" }
  | { type: "samples"; first: number; values: ArrayLike<number> }
  | { type: "start"; frame: number }
  | { type: "finish" }
  | { type: "halt" }
  | { type: "setPosition"; position: number }
  | { type: "setCurrent"; amplitude: number }
  | { type: "setLimitHalt"; enabled: boolean }
  | { type: "setPen"; down: boolean }
  | { type: "penConfig"; timing: PenTiming }
  | { type: "bootloader" };

export interface Status {
  state: BoardState;
  fault: Fault;
  /** Host USB frame number (11 bits) when the status was taken. */
  frame: number;
  /** Stream index being played. */
  cursor: number;
  /** Next stream index the board expects. */
  received: number;
  /** Phase counts for motors, 0/1 for the pen. */
  position: number;
  free: number;
  flags: number;
}

export type Report =
  | { type: "info"; protocol: number; role: Role; firmware: [number, number]; capacity: number }
  | ({ type: "status" } & Status)
  | { type: "nack"; command: number; reason: Nack };

const ID = {
  hello: 0x01,
  getStatus: 0x02,
  samples: 0x10,
  start: 0x11,
  finish: 0x12,
  halt: 0x13,
  setPosition: 0x20,
  setCurrent: 0x21,
  setLimitHalt: 0x22,
  setPen: 0x30,
  penConfig: 0x31,
  bootloader: 0x7f,
  info: 0x81,
  status: 0x82,
  nack: 0x83,
} as const;

export function encodeCommand(command: Command): Uint8Array {
  switch (command.type) {
    case "samples": {
      const n = command.values.length;
      if (n > MAX_SAMPLES_PER_MESSAGE) throw new Error(`at most ${MAX_SAMPLES_PER_MESSAGE} samples per message`);
      const out = new Uint8Array(6 + 4 * n);
      const view = new DataView(out.buffer);
      out[0] = ID.samples;
      view.setUint32(1, command.first, true);
      out[5] = n;
      for (let i = 0; i < n; i++) view.setInt32(6 + 4 * i, command.values[i], true);
      return out;
    }
    case "start":
      return withBody(ID.start, 2, (v) => v.setUint16(1, command.frame, true));
    case "setPosition":
      return withBody(ID.setPosition, 4, (v) => v.setInt32(1, command.position, true));
    case "setCurrent":
      return withBody(ID.setCurrent, 2, (v) => v.setUint16(1, command.amplitude, true));
    case "setLimitHalt":
      return new Uint8Array([ID.setLimitHalt, command.enabled ? 1 : 0]);
    case "setPen":
      return new Uint8Array([ID.setPen, command.down ? 1 : 0]);
    case "penConfig": {
      const t = command.timing;
      return withBody(ID.penConfig, 10, (v) => {
        [t.stopUs, t.raiseUs, t.lowerUs, t.lowerMs, t.raiseTimeoutMs].forEach((x, i) => v.setUint16(1 + 2 * i, x, true));
      });
    }
    default:
      return new Uint8Array([ID[command.type]]);
  }
}

function withBody(id: number, length: number, fill: (view: DataView) => void): Uint8Array {
  const out = new Uint8Array(1 + length);
  out[0] = id;
  fill(new DataView(out.buffer));
  return out;
}

export function decodeReport(payload: Uint8Array): Report | null {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const body = payload.length - 1;
  switch (payload[0]) {
    case ID.info:
      if (body !== 6) return null;
      return {
        type: "info",
        protocol: payload[1],
        role: payload[2] as Role,
        firmware: [payload[3], payload[4]],
        capacity: view.getUint16(5, true),
      };
    case ID.status:
      if (body !== 20) return null;
      return {
        type: "status",
        state: payload[1] as BoardState,
        fault: payload[2] as Fault,
        frame: view.getUint16(3, true),
        cursor: view.getUint32(5, true),
        received: view.getUint32(9, true),
        position: view.getInt32(13, true),
        free: view.getUint16(17, true),
        flags: payload[19],
      };
    case ID.nack:
      if (body !== 2) return null;
      return { type: "nack", command: payload[1], reason: payload[2] as Nack };
    default:
      return null;
  }
}

/** Only used by tests and the simulator, which play the board side. */
export function encodeReport(report: Report): Uint8Array {
  switch (report.type) {
    case "info": {
      const out = new Uint8Array(7);
      out.set([ID.info, report.protocol, report.role, ...report.firmware]);
      new DataView(out.buffer).setUint16(5, report.capacity, true);
      return out;
    }
    case "status": {
      const out = new Uint8Array(21);
      const v = new DataView(out.buffer);
      out.set([ID.status, report.state, report.fault]);
      v.setUint16(3, report.frame, true);
      v.setUint32(5, report.cursor, true);
      v.setUint32(9, report.received, true);
      v.setInt32(13, report.position, true);
      v.setUint16(17, report.free, true);
      out[19] = report.flags;
      return out;
    }
    case "nack":
      return new Uint8Array([ID.nack, report.command, report.reason]);
  }
}

/** Only used by the simulator. */
export function decodeCommand(payload: Uint8Array): Command | null {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  switch (payload[0]) {
    case ID.hello:
      return { type: "hello" };
    case ID.getStatus:
      return { type: "getStatus" };
    case ID.samples: {
      const n = payload[5];
      if (payload.length !== 6 + 4 * n) return null;
      const values = new Int32Array(n);
      for (let i = 0; i < n; i++) values[i] = view.getInt32(6 + 4 * i, true);
      return { type: "samples", first: view.getUint32(1, true), values };
    }
    case ID.start:
      return { type: "start", frame: view.getUint16(1, true) };
    case ID.finish:
      return { type: "finish" };
    case ID.halt:
      return { type: "halt" };
    case ID.setPosition:
      return { type: "setPosition", position: view.getInt32(1, true) };
    case ID.setCurrent:
      return { type: "setCurrent", amplitude: view.getUint16(1, true) };
    case ID.setLimitHalt:
      return { type: "setLimitHalt", enabled: payload[1] !== 0 };
    case ID.setPen:
      return { type: "setPen", down: payload[1] !== 0 };
    case ID.penConfig: {
      const u = (i: number) => view.getUint16(1 + 2 * i, true);
      return { type: "penConfig", timing: { stopUs: u(0), raiseUs: u(1), lowerUs: u(2), lowerMs: u(3), raiseTimeoutMs: u(4) } };
    }
    case ID.bootloader:
      return { type: "bootloader" };
    default:
      return null;
  }
}
