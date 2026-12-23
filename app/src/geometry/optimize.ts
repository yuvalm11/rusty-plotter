import { distance, distanceToSegment, Polyline, polylineLength, Vec2 } from "./vec";

/** Ramer-Douglas-Peucker: drop points that deviate less than `tolerance` from the simplified line. */
export function simplify(points: Polyline, tolerance: number): Polyline {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    let worst = -1;
    let worstDistance = tolerance;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(points[i], points[first], points[last]);
      if (d > worstDistance) {
        worst = i;
        worstDistance = d;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([first, worst], [worst, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

export interface CleanupOptions {
  /** Maximum deviation introduced by simplification, mm. */
  tolerance: number;
  /** Strokes shorter than this are dropped, mm. */
  minLength: number;
}

export function cleanup(paths: Polyline[], options: CleanupOptions): Polyline[] {
  return paths
    .map((path) => simplify(path, options.tolerance))
    .filter((path) => path.length > 1 && polylineLength(path) >= options.minLength);
}

const isClosed = (path: Polyline) => path.length > 3 && distance(path[0], path[path.length - 1]) < 1e-6;

/** Start a closed loop at vertex `i` (the loop stays closed). */
function rotateLoop(path: Polyline, i: number): Polyline {
  if (i === 0) return path;
  const open = path.slice(0, -1);
  const rotated = [...open.slice(i), ...open.slice(0, i)];
  rotated.push(rotated[0]);
  return rotated;
}

/**
 * Greedy nearest-neighbour ordering to cut pen-up travel. Paths may be
 * reversed, and closed loops may start at whichever vertex is nearest.
 * A uniform grid over all candidate points keeps this fast for large drawings.
 */
export function order(paths: Polyline[], start: Vec2): Polyline[] {
  const n = paths.length;
  if (n === 0) return [];
  // Candidate entry points: [path, vertex].
  const entries: [number, number][] = [];
  paths.forEach((path, p) => {
    if (isClosed(path)) path.slice(0, -1).forEach((_, v) => entries.push([p, v]));
    else entries.push([p, 0], [p, path.length - 1]);
  });

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [p, v] of entries) {
    const [x, y] = paths[p][v];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const cell = Math.max((maxX - minX) / Math.sqrt(entries.length), (maxY - minY) / Math.sqrt(entries.length), 1e-6);
  const columns = Math.floor((maxX - minX) / cell) + 1;
  const rows = Math.floor((maxY - minY) / cell) + 1;
  const grid: number[][] = Array.from({ length: columns * rows }, () => []);
  const cellOf = ([x, y]: Vec2): [number, number] => [
    Math.min(columns - 1, Math.max(0, Math.floor((x - minX) / cell))),
    Math.min(rows - 1, Math.max(0, Math.floor((y - minY) / cell))),
  ];
  entries.forEach(([p, v], e) => {
    const [cx, cy] = cellOf(paths[p][v]);
    grid[cy * columns + cx].push(e);
  });

  const used = new Uint8Array(n);
  const out: Polyline[] = [];
  let here = start;
  for (let k = 0; k < n; k++) {
    const [cx, cy] = cellOf(here);
    let best = -1;
    let bestDistance = Infinity;
    for (let r = 0; r <= Math.max(columns, rows); r++) {
      // Every point in ring r is at least (r - 1) cells away.
      if (best >= 0 && (r - 1) * cell > bestDistance) break;
      for (let gy = cy - r; gy <= cy + r; gy++) {
        if (gy < 0 || gy >= rows) continue;
        for (let gx = cx - r; gx <= cx + r; gx++) {
          if (gx < 0 || gx >= columns || (Math.abs(gx - cx) !== r && Math.abs(gy - cy) !== r)) continue;
          const bucket = grid[gy * columns + gx];
          for (let i = bucket.length - 1; i >= 0; i--) {
            const e = bucket[i];
            const [p, v] = entries[e];
            if (used[p]) {
              bucket[i] = bucket[bucket.length - 1];
              bucket.pop();
              continue;
            }
            const d = distance(here, paths[p][v]);
            if (d < bestDistance) {
              bestDistance = d;
              best = e;
            }
          }
        }
      }
    }
    const [p, v] = entries[best];
    used[p] = 1;
    const path = paths[p];
    const next = isClosed(path) ? rotateLoop(path, v) : v === 0 ? path : [...path].reverse();
    out.push(next);
    here = next[next.length - 1];
  }
  return out;
}

/** Join consecutive paths whose gap is below `gap` so the pen stays down. */
export function merge(paths: Polyline[], gap: number): Polyline[] {
  const out: Polyline[] = [];
  for (const path of paths) {
    const last = out[out.length - 1];
    if (last && distance(last[last.length - 1], path[0]) <= gap) out[out.length - 1] = [...last, ...path.slice(1)];
    else out.push(path);
  }
  return out;
}

export interface PathStats {
  strokes: number;
  points: number;
  drawLength: number;
  travelLength: number;
}

export function stats(paths: Polyline[], start: Vec2): PathStats {
  let here = start;
  let drawLength = 0;
  let travelLength = 0;
  let points = 0;
  for (const path of paths) {
    travelLength += distance(here, path[0]);
    drawLength += polylineLength(path);
    points += path.length;
    here = path[path.length - 1];
  }
  return { strokes: paths.length, points, drawLength, travelLength };
}
