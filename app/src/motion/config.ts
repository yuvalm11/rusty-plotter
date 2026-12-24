import type { Vec2 } from "../geometry/vec";
import type { PenTiming } from "../protocol/messages";

/** Machine millimetres. Defaults are from the old prompter-plotter. */
export interface MachineConfig {
  /** 30-tooth GT2 pulley, 2 mm pitch. */
  mmPerRev: number;
  /** V-rail angle. Y is scaled by sin(angle). Homing's Y correction uses tan. */
  armAngleDeg: number;
  invertA: boolean;
  invertB: boolean;
  /** Fraction of full coil current. */
  motorCurrent: number;

  drawSpeed: number;
  travelSpeed: number;
  drawAccel: number;
  travelAccel: number;
  /** How far a corner may be rounded, mm. */
  junctionDeviation: number;

  penDownMs: number;
  penUpMs: number;
  pen: PenTiming;

  paperWidth: number;
  paperHeight: number;
  /** u = flipX ? width - x : x, v = flipY ? height - y : y. Check with the calibration pattern. */
  flipX: boolean;
  flipY: boolean;
  reach: Vec2[];
  park: Vec2;

  homeSpeed: number;
  /** Distance between the limit switches along X, at the homing spread. */
  homeSpan: number;
  homeOffset: Vec2;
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
