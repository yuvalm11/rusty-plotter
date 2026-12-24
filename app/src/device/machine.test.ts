import { afterEach, describe, expect, it, vi } from "vitest";
import type { Polyline } from "../geometry/vec";
import { DEFAULT_CONFIG } from "../motion/config";
import { Machine } from "./machine";

describe("machine with simulated boards", () => {
  let machine: Machine;

  afterEach(() => machine?.disconnectAll());

  async function connected() {
    machine = new Machine({ ...DEFAULT_CONFIG, travelSpeed: 400, homeSpeed: 200, penDownMs: 50, penUpMs: 50 });
    machine.connectSimulator();
    await vi.waitFor(() => expect(machine.snapshot.ready).toBe(true), { timeout: 2000 });
    expect(machine.snapshot.position).toEqual([235, 305]);
    expect(machine.snapshot.motorsOn).toBe(true);
    return machine;
  }

  it("moves to a position in lockstep", async () => {
    const m = await connected();
    await m.moveTo([200, 280]);
    const [x, y] = m.snapshot.position!;
    expect(x).toBeCloseTo(200, 2);
    expect(y).toBeCloseTo(280, 2);
  });

  it("homes against the simulated switches", async () => {
    const m = await connected();
    await m.home();
    expect(m.snapshot.homed).toBe(true);
    const [x, y] = m.kin.fromPaper(m.snapshot.position!);
    expect(x).toBeCloseTo(DEFAULT_CONFIG.homePosition[0], 2);
    expect(y).toBeCloseTo(DEFAULT_CONFIG.homePosition[1], 2);
  }, 20_000);

  it("runs a job, raising and lowering the pen, and parks", async () => {
    const m = await connected();
    await m.runJob([
      [[200, 280], [190, 280], [190, 270]],
      [[180, 270], [170, 260]],
    ]);
    expect(m.snapshot.activity).toBe("idle");
    expect(m.snapshot.penDown).toBe(false);
    const park = m.kin.toPaper(DEFAULT_CONFIG.park);
    expect(m.snapshot.position![0]).toBeCloseTo(park[0], 2);
    expect(m.snapshot.position![1]).toBeCloseTo(park[1], 2);
    expect(m.snapshot.log.some((e) => e.text.startsWith("Plot finished"))).toBe(true);
  }, 20_000);

  it("continues a stopped plot from the interruption and then parks", async () => {
    const m = await connected();
    const strokes: Polyline[] = [
      [[200, 280], [100, 280], [100, 180]],
      [[180, 270], [170, 260]],
    ];
    const job = m.runJob(strokes);
    await vi.waitFor(() => expect(m.snapshot.penDown).toBe(true), { timeout: 5000 });
    await m.stop();
    await job;
    expect(m.snapshot.canContinue).toBe(true);
    expect(m.resumeMatches(strokes)).toBe(true);
    expect(m.snapshot.penDown).toBe(false);
    await m.continueJob();
    expect(m.snapshot.activity).toBe("idle");
    expect(m.snapshot.canContinue).toBe(false);
    expect(m.snapshot.penDown).toBe(false);
    const park = m.kin.toPaper(DEFAULT_CONFIG.park);
    expect(m.snapshot.position![0]).toBeCloseTo(park[0], 1);
    expect(m.snapshot.position![1]).toBeCloseTo(park[1], 1);
  }, 20_000);

  it("stops a job immediately and lifts the pen", async () => {
    const m = await connected();
    const job = m.runJob([[[200, 280], [100, 280], [100, 180]]]);
    await vi.waitFor(() => expect(m.snapshot.penDown).toBe(true), { timeout: 5000 });
    await m.stop();
    await job;
    expect(m.snapshot.activity).toBe("idle");
    await vi.waitFor(() => expect(m.snapshot.penDown).toBe(false), { timeout: 2000 });
    expect(m.snapshot.log.some((e) => e.text.startsWith("Plot stopped"))).toBe(true);
  }, 20_000);
});
