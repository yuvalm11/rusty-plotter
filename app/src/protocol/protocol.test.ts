import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crc16, encodeFrame, FrameReader } from "./framing";
import {
  BoardState,
  Command,
  decodeCommand,
  decodeReport,
  encodeCommand,
  encodeReport,
  Fault,
  Flags,
  Nack,
  Report,
  Role,
} from "./messages";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const vectors = new Map(
  readFileSync(new URL("../../../docs/protocol-vectors.txt", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ") as [string, string]),
);

const commands: [string, Command][] = [
  ["hello", { type: "hello" }],
  ["get_status", { type: "getStatus" }],
  ["samples", { type: "samples", first: 300, values: [0, 1, -1, 1_000_000] }],
  ["start", { type: "start", frame: 2047 }],
  ["finish", { type: "finish" }],
  ["halt", { type: "halt" }],
  ["set_position", { type: "setPosition", position: -102_400 }],
  ["set_current", { type: "setCurrent", amplitude: 512 }],
  ["set_limit_halt", { type: "setLimitHalt", enabled: true }],
  ["set_pen", { type: "setPen", down: true }],
  ["pen_config", { type: "penConfig", timing: { stopUs: 1472, raiseUs: 1368, lowerUs: 1523, lowerMs: 400, raiseTimeoutMs: 1500 } }],
  ["bootloader", { type: "bootloader" }],
];

const reports: [string, Report][] = [
  ["info", { type: "info", protocol: 1, role: Role.MotorB, firmware: [0, 1], capacity: 1024 }],
  [
    "status",
    {
      type: "status",
      state: BoardState.Running,
      fault: Fault.None,
      frame: 1234,
      cursor: 70_000,
      received: 70_250,
      position: -5000,
      free: 774,
      flags: Flags.Enabled | Flags.Switch,
    },
  ],
  ["nack", { type: "nack", command: 0x11, reason: Nack.LateStart }],
];

describe("protocol", () => {
  it("uses the standard CRC", () => {
    expect(crc16(new TextEncoder().encode("123456789"))).toBe(0x29b1);
  });

  it.each(commands)("encodes %s exactly like the firmware", (name, command) => {
    const payload = encodeCommand(command);
    expect(hex(encodeFrame(payload))).toBe(vectors.get(name));
    const decoded = decodeCommand(payload)!;
    expect(hex(encodeCommand(decoded))).toBe(hex(payload));
  });

  it.each(reports)("decodes %s exactly like the firmware", (name, report) => {
    const frame = Uint8Array.from(vectors.get(name)!.match(/../g)!, (h) => parseInt(h, 16));
    const [payload] = new FrameReader().push(frame);
    expect(decodeReport(payload)).toEqual(report);
    expect(hex(encodeFrame(encodeReport(report)))).toBe(vectors.get(name));
  });

  it("reassembles frames split across reads and skips corrupt ones", () => {
    const good = encodeFrame(encodeCommand({ type: "start", frame: 5 }));
    const bad = encodeFrame(encodeCommand({ type: "halt" }));
    bad[1] ^= 0x10;
    const stream = new Uint8Array([...bad, ...good, ...good]);
    const reader = new FrameReader();
    const out = [...reader.push(stream.subarray(0, 7)), ...reader.push(stream.subarray(7))];
    expect(out.map(hex)).toEqual([hex(encodeCommand({ type: "start", frame: 5 })), hex(encodeCommand({ type: "start", frame: 5 }))]);
    expect(reader.errors).toBe(1);
  });
});
