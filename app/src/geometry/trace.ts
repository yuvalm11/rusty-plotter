import { simplify } from "./optimize";
import { polylineLength, Polyline, Vec2 } from "./vec";

export interface Raster {
  width: number;
  height: number;
  /** RGBA, as in ImageData. */
  data: Uint8ClampedArray;
}

export interface TraceOptions {
  /** Pixels darker than this (0-255) are ink. */
  threshold: number;
  /** Drop outlines shorter than this many pixels. */
  minLength: number;
  /** Simplification tolerance in pixels. */
  tolerance: number;
}

export const DEFAULT_TRACE: TraceOptions = { threshold: 128, minLength: 6, tolerance: 0.6 };

// Marching-squares segments per case, as pairs of cell edges: 0 top, 1 right, 2 bottom, 3 left.
// Corner bits: 1 top-left, 2 top-right, 4 bottom-right, 8 bottom-left.
const CASES: number[][] = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2],
  [2, 3], [2, 0], [0, 1, 2, 3], [2, 1], [1, 3], [1, 0], [0, 3], [],
];

/**
 * Outline the dark regions of an image, like the original OpenCV
 * `findContours` step. Returns closed polylines in pixel coordinates (y down).
 */
export function trace(raster: Raster, options: TraceOptions = DEFAULT_TRACE): Polyline[] {
  // Pad by one light pixel so every outline closes.
  const w = raster.width + 2;
  const h = raster.height + 2;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width; x++) {
      const i = 4 * (y * raster.width + x);
      const alpha = raster.data[i + 3] / 255;
      const luma = 0.299 * raster.data[i] + 0.587 * raster.data[i + 1] + 0.114 * raster.data[i + 2];
      ink[(y + 1) * w + x + 1] = luma * alpha + 255 * (1 - alpha) < options.threshold ? 1 : 0;
    }
  }

  // Edge midpoints are keyed on a doubled integer grid.
  const key = (x2: number, y2: number) => y2 * (2 * w + 1) + x2;
  const edgePoint = (x: number, y: number, edge: number): [number, number] => {
    switch (edge) {
      case 0:
        return [2 * x + 1, 2 * y];
      case 1:
        return [2 * x + 2, 2 * y + 1];
      case 2:
        return [2 * x + 1, 2 * y + 2];
      default:
        return [2 * x, 2 * y + 1];
    }
  };
  const links = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const la = links.get(a);
    if (la) la.push(b);
    else links.set(a, [b]);
    const lb = links.get(b);
    if (lb) lb.push(a);
    else links.set(b, [a]);
  };
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const c = ink[y * w + x] | (ink[y * w + x + 1] << 1) | (ink[(y + 1) * w + x + 1] << 2) | (ink[(y + 1) * w + x] << 3);
      const edges = CASES[c];
      for (let i = 0; i < edges.length; i += 2) {
        const [ax, ay] = edgePoint(x, y, edges[i]);
        const [bx, by] = edgePoint(x, y, edges[i + 1]);
        link(key(ax, ay), key(bx, by));
      }
    }
  }

  const toPoint = (k: number): Vec2 => {
    const x2 = k % (2 * w + 1);
    const y2 = (k - x2) / (2 * w + 1);
    return [x2 / 2 - 1, y2 / 2 - 1];
  };
  const paths: Polyline[] = [];
  const visited = new Set<number>();
  for (const start of links.keys()) {
    if (visited.has(start)) continue;
    const loop: number[] = [start];
    visited.add(start);
    let previous = -1;
    let current = start;
    for (;;) {
      const next = links.get(current)!.find((n) => n !== previous && !visited.has(n));
      if (next === undefined) break;
      visited.add(next);
      loop.push(next);
      previous = current;
      current = next;
    }
    loop.push(start);
    const path = simplify(loop.map(toPoint), options.tolerance);
    if (path.length > 2 && polylineLength(path) >= options.minLength) paths.push(path);
  }
  return paths;
}

/** Decode an image file and scale it so its longest side is at most `maxSize` pixels. */
export async function loadRaster(file: Blob, maxSize = 1024): Promise<Raster> {
  const bitmap = await createImageBitmap(file);
  const k = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * k));
  const height = Math.max(1, Math.round(bitmap.height * k));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}
