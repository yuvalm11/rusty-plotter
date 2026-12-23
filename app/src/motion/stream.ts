import type { Vec2 } from "../geometry/vec";
import type { Kinematics } from "./kinematics";
import type { Trajectory } from "./planner";

/** One sample per USB frame. */
export const SAMPLE_PERIOD_S = 0.001;

/** Largest change of the speed factor per sample: 0 to 100% in 0.4 s. */
const SPEED_RAMP_PER_SAMPLE = 1 / 400;

export interface StreamSample {
  a: number;
  b: number;
  pen: 0 | 1;
  position: Vec2;
  stroke: number;
}

/**
 * Samples a trajectory at 1 kHz with a time-warp factor. Lowering the speed
 * factor slows the whole trajectory down uniformly, so the path and corners
 * stay exactly the same; ramping it to zero is a smooth pause on the path.
 */
export class SampleStream {
  private time = 0;
  private speed: number;
  private targetSpeed: number;
  /** Samples produced so far. */
  count = 0;
  done = false;

  constructor(
    private readonly trajectory: Trajectory,
    private readonly kinematics: Kinematics,
    speed = 1,
  ) {
    this.speed = speed;
    this.targetSpeed = speed;
  }

  /** Speed factor in [0, 1]; changes are ramped to keep acceleration bounded. */
  setSpeed(factor: number) {
    this.targetSpeed = Math.max(0, Math.min(1, factor));
  }

  get progress(): number {
    return this.trajectory.duration === 0 ? 1 : this.time / this.trajectory.duration;
  }

  get elapsed(): number {
    return this.time;
  }

  get stalled(): boolean {
    return this.speed === 0 && this.targetSpeed === 0;
  }

  next(): StreamSample | null {
    if (this.done) return null;
    const s = this.trajectory.sample(this.time);
    const [a, b] = this.kinematics.paperToMotors(s.position);
    this.count++;
    if (this.time >= this.trajectory.duration) {
      this.done = true;
    } else {
      const delta = this.targetSpeed - this.speed;
      this.speed += Math.max(-SPEED_RAMP_PER_SAMPLE, Math.min(SPEED_RAMP_PER_SAMPLE, delta));
      this.time = Math.min(this.trajectory.duration, this.time + this.speed * SAMPLE_PERIOD_S);
    }
    return { a: Math.round(a), b: Math.round(b), pen: s.penDown ? 1 : 0, position: s.position, stroke: s.stroke };
  }
}
