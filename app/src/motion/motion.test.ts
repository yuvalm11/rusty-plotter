import { describe, expect, it } from "vitest";
import { distance, Polyline, Vec2 } from "../geometry/vec";
import { DEFAULT_CONFIG, MachineConfig } from "./config";
import { Kinematics } from "./kinematics";
import { jobSteps, junctionSpeed, plan, resumePoint, Trajectory } from "./planner";
import { SampleStream } from "./stream";

const config: MachineConfig = { ...DEFAULT_CONFIG, drawSpeed: 50, drawAccel: 500, travelSpeed: 100, travelAccel: 1000 };

function samples(trajectory: Trajectory, dt = 0.001): Vec2[] {
  const out: Vec2[] = [];
  for (let t = 0; t <= trajectory.duration + dt; t += dt) out.push(trajectory.sample(t).position);
  return out;
}

function maxSpeed(points: Vec2[], dt = 0.001) {
  let max = 0;
  for (let i = 1; i < points.length; i++) max = Math.max(max, distance(points[i - 1], points[i]) / dt);
  return max;
}

describe("kinematics", () => {
  const kinematics = new Kinematics(DEFAULT_CONFIG);

  it("round-trips paper positions through motor counts", () => {
    for (const p of [[0, 0], [100, 200], [-50, 12.5]] as Vec2[]) {
      const back = kinematics.motorsToPaper(kinematics.paperToMotors(p));
      expect(back[0]).toBeCloseTo(p[0], 9);
      expect(back[1]).toBeCloseTo(p[1], 9);
    }
  });

  it("matches the original Python kinematics", () => {
    // run_plotter: actuator revs = (x + y sin25) / 2 / 60, one rev = 102400 counts.
    const [a, b] = kinematics.toMotors([60, 0]);
    expect(a).toBeCloseTo(51_200);
    expect(b).toBeCloseTo(51_200);
    const [a2, b2] = kinematics.toMotors([0, 10]);
    expect(a2).toBeCloseTo((10 * Math.sin((25 * Math.PI) / 180) * 102_400) / 120);
    expect(b2).toBeCloseTo(-a2);
  });

  it("maps the machine origin to the paper corner the original import used", () => {
    expect(kinematics.toPaper([0, 0])).toEqual([235, 305]);
    expect(kinematics.fromPaper([235, 305])).toEqual([0, 0]);
  });
});

describe("planner", () => {
  it("moves in a straight line from rest to rest within limits", () => {
    const trajectory = plan(
      [{ kind: "path", points: [[100, 0]], penDown: false, speed: 100, accel: 1000, stroke: 0 }],
      [0, 0],
      false,
      0.05,
    );
    // 0.1 s to accelerate, 0.9 s cruise, 0.1 s to stop.
    expect(trajectory.duration).toBeCloseTo(1.1, 6);
    expect(trajectory.sample(0).position).toEqual([0, 0]);
    expect(trajectory.end[0]).toBeCloseTo(100, 9);
    expect(maxSpeed(samples(trajectory))).toBeLessThanOrEqual(100 + 1e-6);
  });

  it("uses a triangular profile when the move is too short to reach full speed", () => {
    const trajectory = plan(
      [{ kind: "path", points: [[1, 0]], penDown: false, speed: 100, accel: 1000, stroke: 0 }],
      [0, 0],
      false,
      0.05,
    );
    expect(trajectory.duration).toBeCloseTo(2 * Math.sqrt(1 / 1000), 6);
  });

  it("slows down for corners and keeps acceleration bounded along each segment", () => {
    const square: Polyline = [[50, 0], [50, 50], [0, 50], [0, 0]];
    const trajectory = plan([{ kind: "path", points: square, penDown: true, speed: 50, accel: 500, stroke: 0 }], [0, 0], true, 0.05);
    const moves = trajectory.pieces.filter((p) => p.kind === "move");
    expect(moves).toHaveLength(4);
    const corner = junctionSpeed([1, 0], [0, 1], 500, 0.05, 50);
    for (const move of moves.slice(1)) expect(move.vi).toBeCloseTo(corner, 9);
    expect(corner).toBeLessThan(15);
    expect(trajectory.end[0]).toBeCloseTo(0, 9);
    expect(trajectory.end[1]).toBeCloseTo(0, 9);

    // Speed is continuous across segments, capped, and each profile covers exactly its segment.
    moves.forEach((move, i) => {
      if (move.kind !== "move") return;
      if (i > 0) expect(move.vi).toBeCloseTo((moves[i - 1] as typeof move).vf, 9);
      expect(move.vc).toBeLessThanOrEqual(50);
      const dDec = (move.vc ** 2 - move.vf ** 2) / (2 * move.accel);
      expect(move.dAcc + move.dCruise + dDec).toBeCloseTo(move.length, 9);
    });
    expect(maxSpeed(samples(trajectory))).toBeLessThanOrEqual(50 + 1e-6);
  });

  it("does not slow down for collinear points", () => {
    const trajectory = plan(
      [{ kind: "path", points: [[10, 0], [20, 0], [100, 0]], penDown: true, speed: 100, accel: 1000, stroke: 0 }],
      [0, 0],
      true,
      0.05,
    );
    expect(trajectory.duration).toBeCloseTo(1.1, 6);
  });

  it("builds jobs as travel, pen down, draw, pen up", () => {
    const steps = jobSteps([[[10, 10], [20, 10]]], true, config, [0, 0]);
    expect(steps.map((s) => (s.kind === "pen" ? `pen-${s.down ? "down" : "up"}` : s.penDown ? "draw" : "travel"))).toEqual([
      "pen-up",
      "travel",
      "pen-down",
      "draw",
      "pen-up",
      "travel",
    ]);
    const trajectory = plan(steps, [5, 5], true, config.junctionDeviation);
    const pen = samples(trajectory, 0.01).map((_, i) => trajectory.sample(i * 0.01).penDown);
    expect(pen[0]).toBe(false);
    expect(pen.some(Boolean)).toBe(true);
    expect(trajectory.sample(trajectory.duration).penDown).toBe(false);
  });

  it("resumes a stroke from the point where the pen stopped", () => {
    const strokes: [number, number][][] = [
      [[0, 0], [100, 0]],
      [[100, 0], [100, 40]],
    ];
    const mid = resumePoint(strokes, 0, true, [40, 0]);
    expect(mid).toEqual({ fromStroke: 0, cut: [[40, 0], [100, 0]] });
    const off = resumePoint(strokes, 0, true, [40, 10]);
    expect(off).toEqual({ fromStroke: 0, cut: [[40, 0], [100, 0]] });
    const done = resumePoint(strokes, 0, false, [100, 0]);
    expect(done).toEqual({ fromStroke: 1, cut: null });
    const traveling = resumePoint(strokes, 1, false, [20, 0]);
    expect(traveling).toEqual({ fromStroke: 1, cut: null });
    expect(resumePoint(strokes, 2, false, [100, 40])).toEqual({ fromStroke: 2, cut: null });
  });
});

describe("sample stream", () => {
  const kinematics = new Kinematics(DEFAULT_CONFIG);
  const trajectory = () =>
    plan([{ kind: "path", points: [[100, 0]], penDown: false, speed: 100, accel: 1000, stroke: 0 }], [0, 0], false, 0.05);

  it("produces one sample per millisecond and ends exactly on the target", () => {
    const stream = new SampleStream(trajectory(), kinematics);
    const out = [];
    for (let s = stream.next(); s; s = stream.next()) out.push(s);
    expect(out.length).toBeGreaterThanOrEqual(1101);
    expect(out.length).toBeLessThanOrEqual(1102);
    expect(out[0].position).toEqual([0, 0]);
    const [a, b] = kinematics.paperToMotors([100, 0]);
    expect(out[out.length - 1].a).toBe(Math.round(a));
    expect(out[out.length - 1].b).toBe(Math.round(b));
  });

  it("pauses smoothly on the path and resumes", () => {
    const stream = new SampleStream(trajectory(), kinematics);
    for (let i = 0; i < 300; i++) stream.next();
    stream.setSpeed(0);
    let previous = stream.next()!.position;
    let steps = 0;
    while (!stream.stalled) {
      const p = stream.next()!.position;
      expect(distance(previous, p)).toBeLessThanOrEqual(0.1 + 1e-9);
      previous = p;
      steps++;
    }
    expect(steps).toBeLessThanOrEqual(401);
    const held = stream.next()!.position;
    expect(stream.next()!.position).toEqual(held);
    stream.setSpeed(1);
    while (stream.next());
    expect(stream.done).toBe(true);
  });
});
