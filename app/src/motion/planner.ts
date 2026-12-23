import { distance, dot, Polyline, scale, sub, Vec2 } from "../geometry/vec";
import type { MachineConfig } from "./config";

/** A pen-up or pen-down polyline the pen follows without stopping, or a pen change. */
export type Step =
  | { kind: "path"; points: Polyline; penDown: boolean; speed: number; accel: number; stroke: number }
  | { kind: "pen"; down: boolean; dwellMs: number; stroke: number };

export interface MovePiece {
  kind: "move";
  t0: number;
  duration: number;
  from: Vec2;
  dir: Vec2;
  length: number;
  vi: number;
  vc: number;
  vf: number;
  accel: number;
  tAcc: number;
  tCruise: number;
  dAcc: number;
  dCruise: number;
  penDown: boolean;
  stroke: number;
}

export interface DwellPiece {
  kind: "dwell";
  t0: number;
  duration: number;
  at: Vec2;
  penDown: boolean;
  stroke: number;
}

export type Piece = MovePiece | DwellPiece;

export interface Sample {
  position: Vec2;
  penDown: boolean;
  /** Index of the stroke being drawn or approached, -1 before the first. */
  stroke: number;
}

/** Time-parameterised motion with stops at every pen change. Times in seconds. */
export class Trajectory {
  readonly duration: number;
  private hint = 0;

  constructor(
    readonly pieces: Piece[],
    readonly start: Vec2,
    readonly startPenDown: boolean,
  ) {
    const last = pieces[pieces.length - 1];
    this.duration = last ? last.t0 + last.duration : 0;
  }

  sample(t: number): Sample {
    const pieces = this.pieces;
    if (pieces.length === 0) return { position: this.start, penDown: this.startPenDown, stroke: -1 };
    t = Math.max(0, Math.min(t, this.duration));
    let i = this.hint;
    if (pieces[i].t0 > t) i = 0;
    while (i < pieces.length - 1 && pieces[i].t0 + pieces[i].duration < t) i++;
    this.hint = i;
    const piece = pieces[i];
    if (piece.kind === "dwell") return { position: piece.at, penDown: piece.penDown, stroke: piece.stroke };
    const d = distanceAt(piece, t - piece.t0);
    return {
      position: [piece.from[0] + piece.dir[0] * d, piece.from[1] + piece.dir[1] * d],
      penDown: piece.penDown,
      stroke: piece.stroke,
    };
  }

  get end(): Vec2 {
    return this.sample(this.duration).position;
  }
}

function distanceAt(p: MovePiece, t: number): number {
  if (t <= p.tAcc) return p.vi * t + 0.5 * p.accel * t * t;
  if (t <= p.tAcc + p.tCruise) return p.dAcc + p.vc * (t - p.tAcc);
  const td = t - p.tAcc - p.tCruise;
  return Math.min(p.length, p.dAcc + p.dCruise + p.vc * td - 0.5 * p.accel * td * td);
}

/** Fastest speed through the corner between unit directions `u` and `w` (Grbl's junction deviation). */
export function junctionSpeed(u: Vec2, w: Vec2, accel: number, deviation: number, vmax: number): number {
  const cos = -dot(u, w);
  if (cos > 0.999999) return 0;
  if (cos < -0.999999) return vmax;
  const sinHalf = Math.sqrt(0.5 * (1 - cos));
  return Math.min(vmax, Math.sqrt((accel * deviation * sinHalf) / (1 - sinHalf)));
}

/** Drop points closer than `epsilon` to the previous one. */
function dedupe(points: Polyline, epsilon = 1e-6): Polyline {
  const out: Polyline = [];
  for (const p of points) {
    if (out.length === 0 || distance(out[out.length - 1], p) > epsilon) out.push(p);
  }
  return out;
}

export function plan(steps: Step[], start: Vec2, startPenDown: boolean, deviation: number): Trajectory {
  const pieces: Piece[] = [];
  let t = 0;
  let here = start;
  let penDown = startPenDown;

  for (const step of steps) {
    if (step.kind === "pen") {
      penDown = step.down;
      pieces.push({ kind: "dwell", t0: t, duration: step.dwellMs / 1000, at: here, penDown, stroke: step.stroke });
      t += step.dwellMs / 1000;
      continue;
    }
    const points = dedupe([here, ...step.points]);
    if (points.length < 2) continue;
    const { speed: vmax, accel: a } = step;
    const n = points.length - 1;
    const lengths: number[] = [];
    const dirs: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const L = distance(points[i], points[i + 1]);
      lengths.push(L);
      dirs.push(scale(sub(points[i + 1], points[i]), 1 / L));
    }

    // Speeds at the n + 1 nodes: stop at both ends, corners limited by
    // junction deviation, then limited by what acceleration allows.
    const v = new Array<number>(n + 1).fill(0);
    for (let i = 1; i < n; i++) v[i] = junctionSpeed(dirs[i - 1], dirs[i], a, deviation, vmax);
    for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * a * lengths[i]));
    for (let i = 1; i <= n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 2 * a * lengths[i - 1]));

    for (let i = 0; i < n; i++) {
      const L = lengths[i];
      const vi = v[i];
      const vf = v[i + 1];
      const vc = Math.max(Math.min(vmax, Math.sqrt((2 * a * L + vi * vi + vf * vf) / 2)), vi, vf);
      const dAcc = (vc * vc - vi * vi) / (2 * a);
      const dDec = (vc * vc - vf * vf) / (2 * a);
      const dCruise = Math.max(0, L - dAcc - dDec);
      const tAcc = (vc - vi) / a;
      const tDec = (vc - vf) / a;
      const tCruise = vc > 0 ? dCruise / vc : 0;
      const duration = tAcc + tCruise + tDec;
      pieces.push({
        kind: "move",
        t0: t,
        duration,
        from: points[i],
        dir: dirs[i],
        length: L,
        vi,
        vc,
        vf,
        accel: a,
        tAcc,
        tCruise,
        dAcc,
        dCruise,
        penDown: step.penDown,
        stroke: step.stroke,
      });
      t += duration;
    }
    here = points[n];
  }
  return new Trajectory(pieces, start, startPenDown);
}

export interface JobOptions {
  /** Return to the park position at the end. */
  park?: Vec2 | null;
}

/** Turn strokes (paper coordinates) into planner steps: travel, pen down, draw, pen up. */
export function jobSteps(strokes: Polyline[], penIsDown: boolean, config: MachineConfig, options: JobOptions = {}): Step[] {
  const steps: Step[] = [];
  const travel = (points: Polyline, stroke: number): Step => ({
    kind: "path",
    points,
    penDown: false,
    speed: config.travelSpeed,
    accel: config.travelAccel,
    stroke,
  });
  if (penIsDown) steps.push({ kind: "pen", down: false, dwellMs: config.penUpMs, stroke: -1 });
  strokes.forEach((stroke, index) => {
    if (stroke.length === 0) return;
    steps.push(travel([stroke[0]], index));
    steps.push({ kind: "pen", down: true, dwellMs: config.penDownMs, stroke: index });
    steps.push({ kind: "path", points: stroke, penDown: true, speed: config.drawSpeed, accel: config.drawAccel, stroke: index });
    steps.push({ kind: "pen", down: false, dwellMs: config.penUpMs, stroke: index });
  });
  if (options.park) steps.push(travel([options.park], strokes.length));
  return steps;
}
