import type { Polyline, Vec2 } from "./vec";

/**
 * A 100 mm square with an "F" in one corner and an arrow pointing up the
 * page. Measure the square to check the kinematics scale; the F reads
 * correctly only if the paper orientation (flip X / flip Y) is right.
 */
export function calibrationPattern(paper: Vec2): Polyline[] {
  const [cx, cy] = [paper[0] / 2, paper[1] / 2];
  const s = 50;
  const at = (x: number, y: number): Vec2 => [cx + x, cy + y];
  return [
    [at(-s, -s), at(s, -s), at(s, s), at(-s, s), at(-s, -s)],
    // F: stem, top bar, middle bar.
    [at(-35, 35), at(-35, -35), at(5, -35)],
    [at(-35, 0), at(-5, 0)],
    // Arrow pointing to the top of the page.
    [at(30, 35), at(30, -35)],
    [at(20, -25), at(30, -35), at(40, -25)],
  ];
}
