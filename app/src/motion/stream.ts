import type { Vec2 } from "../geometry/vec";
import type { Kinematics } from "./kinematics";
import type { Trajectory } from "./planner";

export const SAMPLE_PERIOD_S = 0.001;

const SPEED_RAMP_PER_SAMPLE = 1 / 400; // 0 to 1 in 0.4 s

export interface StreamSample {
  a: number;
  b: number;
  pen: 0 | 1;
  position: Vec2;
  stroke: number;
}

/** 1 kHz samples. `setSpeed` warps time, so the path stays the same and 0 is a pause on it. */
export class SampleStream {
  private time = 0;
  private speed: number;
  private targetSpeed: number;
  done = false;

  constructor(
    private readonly trajectory: Trajectory,
    private readonly kinematics: Kinematics,
    speed = 1,
  ) {
    this.speed = speed;
    this.targetSpeed = speed;
  }

  setSpeed(factor: number) {
    this.targetSpeed = Math.max(0, Math.min(1, factor));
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
