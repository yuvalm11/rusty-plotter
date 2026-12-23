import type { Vec2 } from "../geometry/vec";
import type { MachineConfig } from "./config";

/** Phase counts per motor revolution (50 electrical cycles x 2048). */
export const COUNTS_PER_REV = 102_400;

/**
 * Two carriages on one rail drive a V-shaped arm. Moving both carriages
 * together moves the pen in X; changing their spread moves it in Y:
 *
 *   a = (x + k y) / 2,  b = (x - k y) / 2   (in motor revolutions)
 *
 * with k = sin(arm angle), exactly as `vvelocity_motion.py`. The map is
 * linear, so straight lines stay straight in motor space and linear
 * interpolation between samples is exact.
 */
export class Kinematics {
  private readonly countsPerMm: number;
  private readonly k: number;
  private readonly signA: number;
  private readonly signB: number;

  constructor(private readonly config: MachineConfig) {
    this.countsPerMm = COUNTS_PER_REV / config.mmPerRev;
    this.k = Math.sin((config.armAngleDeg * Math.PI) / 180);
    this.signA = config.invertA ? -1 : 1;
    this.signB = config.invertB ? -1 : 1;
  }

  /** Machine coordinates to motor positions (fractional counts). */
  toMotors([x, y]: Vec2): Vec2 {
    const c = this.countsPerMm / 2;
    return [this.signA * c * (x + this.k * y), this.signB * c * (x - this.k * y)];
  }

  fromMotors([a, b]: Vec2): Vec2 {
    const sa = a * this.signA;
    const sb = b * this.signB;
    return [(sa + sb) / this.countsPerMm, (sa - sb) / (this.countsPerMm * this.k)];
  }

  /** Machine coordinates to paper coordinates as shown in the app (y down). */
  toPaper([x, y]: Vec2): Vec2 {
    const { paperWidth: w, paperHeight: h, flipX, flipY } = this.config;
    return [flipX ? w - x : x, flipY ? h - y : y];
  }

  fromPaper([u, v]: Vec2): Vec2 {
    return this.toPaper([u, v]);
  }

  paperToMotors(p: Vec2): Vec2 {
    return this.toMotors(this.fromPaper(p));
  }

  motorsToPaper(m: Vec2): Vec2 {
    return this.toPaper(this.fromMotors(m));
  }

  /** The reachable area in paper coordinates. */
  reachOnPaper(): Vec2[] {
    return this.config.reach.map((p) => this.toPaper(p));
  }
}
