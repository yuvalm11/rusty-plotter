import type { Vec2 } from "../geometry/vec";
import type { PenTiming } from "../protocol/messages";

/**
 * Everything that describes the physical machine. Defaults come from the
 * original prompter-plotter Python code (`vvelocity_motion.py`,
 * `run_plotter.py`, `servo-patch/main.cpp`).
 *
 * Coordinates are machine millimetres unless noted. The paper rectangle is
 * `[0, paperWidth] x [0, paperHeight]` in machine coordinates.
 */
export interface MachineConfig {
  /** Belt travel per motor revolution: 30-tooth GT2 pulley, 2 mm pitch. */
  mmPerRev: number;
  /** Angle of the V rails. The Y axis is scaled by sin(angle), as in the original kinematics. */
  armAngleDeg: number;
  invertA: boolean;
  invertB: boolean;
  /** Coil current as a fraction of full scale. */
  motorCurrent: number;

  drawSpeed: number;
  travelSpeed: number;
  drawAccel: number;
  travelAccel: number;
  /** Grbl-style junction deviation: how far a corner may be rounded, in mm. */
  junctionDeviation: number;

  /** Time the carriages wait after a pen-down command. */
  penDownMs: number;
  /** Time the carriages wait after a pen-up command. */
  penUpMs: number;
  pen: PenTiming;

  paperWidth: number;
  paperHeight: number;
  /**
   * Paper coordinates (u right, v down, as shown in the app) from machine
   * coordinates: u = flipX ? width - x : x, v = flipY ? height - y : y.
   * The original SVG import used both flips; its image import used only
   * flipY. Plot the calibration pattern to check which is right.
   */
  flipX: boolean;
  flipY: boolean;
  /** Reachable area, machine coordinates. */
  reach: Vec2[];
  /** Where the pen goes after a job, machine coordinates. */
  park: Vec2;

  homeSpeed: number;
  /** Distance between the two limit switches along X, measured with the carriages at the homing spread. */
  homeSpan: number;
  homeOffset: Vec2;
  /** Position assigned after homing. */
  homePosition: Vec2;
}

export const DEFAULT_CONFIG: MachineConfig = {
  mmPerRev: 60,
  armAngleDeg: 25,
  invertA: false,
  invertB: false,
  motorCurrent: 0.5,

  drawSpeed: 60,
  travelSpeed: 150,
  drawAccel: 1000,
  travelAccel: 2000,
  junctionDeviation: 0.05,

  penDownMs: 450,
  penUpMs: 250,
  pen: { stopUs: 1472, raiseUs: 1368, lowerUs: 1523, lowerMs: 400, raiseTimeoutMs: 1500 },

  paperWidth: 235,
  paperHeight: 305,
  flipX: true,
  flipY: true,
  reach: [
    [0, 0],
    [235, 0],
    [365, 305],
    [-130, 305],
  ],
  park: [0, 0],

  homeSpeed: 20,
  homeSpan: 550,
  homeOffset: [-25, -10],
  homePosition: [365, 305],
};

const STORAGE_KEY = "rusty-plotter.config";

export function loadConfig(): MachineConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return { ...DEFAULT_CONFIG, ...saved, pen: { ...DEFAULT_CONFIG.pen, ...saved.pen } };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function saveConfig(config: MachineConfig) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
}
