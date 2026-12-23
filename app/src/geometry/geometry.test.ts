// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { place } from "./layout";
import { cleanup, merge, order, simplify, stats } from "./optimize";
import { parseSvg } from "./svg";
import { trace } from "./trace";
import { bounds, distanceToSegment, insidePolygon, Polyline } from "./vec";

describe("svg import", () => {
  it("reads shapes, applies nested transforms, and closes loops", () => {
    const paths = parseSvg(
      `<svg xmlns="http://www.w3.org/2000/svg">
        <g transform="translate(10 0)">
          <rect x="0" y="0" width="10" height="5" transform="scale(2)"/>
          <line x1="0" y1="0" x2="0" y2="7"/>
        </g>
        <defs><path d="M0 0L1000 1000"/></defs>
        <polyline points="1,1 2,2 3,1" display="none"/>
      </svg>`,
      [100, 100],
    );
    expect(paths).toHaveLength(2);
    expect(paths[0]).toEqual([[10, 0], [30, 0], [30, 10], [10, 10], [10, 0]]);
    expect(paths[1]).toEqual([[10, 0], [10, 7]]);
  });

  it("flattens curves within tolerance at the target size", () => {
    const [circle] = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg"><circle cx="0" cy="0" r="1"/></svg>`, [100, 100], 0.05);
    // Radius 1 unit becomes 50 mm, so 0.05 mm is 0.001 units.
    for (let i = 1; i < circle.length; i++) {
      const [ax, ay] = circle[i - 1];
      const [bx, by] = circle[i];
      const mid = Math.hypot((ax + bx) / 2, (ay + by) / 2);
      expect(1 - mid).toBeLessThan(0.0011);
      expect(Math.hypot(bx, by)).toBeCloseTo(1, 3);
    }
    expect(circle[0]).toEqual(circle[circle.length - 1]);
  });

  it("rejects invalid files", () => {
    expect(() => parseSvg("<svg", [10, 10])).toThrow();
  });
});

describe("image tracing", () => {
  it("outlines a dark square as one closed loop", () => {
    const width = 20, height = 20;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 5; y < 15; y++) {
      for (let x = 5; x < 15; x++) data.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3);
    }
    const paths = trace({ width, height, data });
    expect(paths).toHaveLength(1);
    const box = bounds(paths)!;
    expect([box.minX, box.minY, box.maxX, box.maxY]).toEqual([4.5, 4.5, 14.5, 14.5]);
    expect(paths[0][0]).toEqual(paths[0][paths[0].length - 1]);
  });
});

describe("layout", () => {
  it("fits inside the margins, centred, keeping aspect ratio", () => {
    const placed = place([[[0, 0], [10, 20]]], [235, 305], { rotation: 0, scalePercent: 100, margin: 10, offset: [0, 0] });
    const box = bounds(placed)!;
    expect(box.maxY - box.minY).toBeCloseTo(285);
    expect(box.maxX - box.minX).toBeCloseTo(142.5);
    expect((box.minX + box.maxX) / 2).toBeCloseTo(117.5);
    const turned = place([[[0, 0], [10, 20]]], [235, 305], { rotation: 1, scalePercent: 50, margin: 10, offset: [5, 0] });
    const b2 = bounds(turned)!;
    expect(b2.maxX - b2.minX).toBeCloseTo(107.5);
    expect((b2.minX + b2.maxX) / 2).toBeCloseTo(122.5);
  });
});

describe("path optimisation", () => {
  it("simplifies within tolerance", () => {
    const wiggly: Polyline = Array.from({ length: 101 }, (_, i) => [i, i % 2 ? 0.01 : 0]);
    const simple = simplify(wiggly, 0.05);
    expect(simple).toEqual([[0, 0], [100, 0]]);
    for (const p of wiggly) expect(distanceToSegment(p, simple[0], simple[1])).toBeLessThanOrEqual(0.05);
  });

  it("drops short strokes", () => {
    expect(cleanup([[[0, 0], [0.1, 0]], [[0, 0], [5, 0]]], { tolerance: 0.01, minLength: 0.5 })).toEqual([[[0, 0], [5, 0]]]);
  });

  it("orders, reverses, and rotates loops to cut travel", () => {
    const paths: Polyline[] = [
      [[100, 0], [90, 0]],
      [[10, 0], [20, 0]],
      [[50, 0], [40, 0]],
      [[60, 10], [70, 10], [70, 0], [60, 0], [60, 10]],
    ];
    const ordered = order(paths, [0, 0]);
    expect(ordered[0]).toEqual([[10, 0], [20, 0]]);
    expect(ordered[1]).toEqual([[40, 0], [50, 0]]);
    expect(ordered[2][0]).toEqual([60, 0]);
    expect(ordered[3]).toEqual([[90, 0], [100, 0]]);
    expect(stats(ordered, [0, 0]).travelLength).toBeLessThan(stats(paths, [0, 0]).travelLength);
  });

  it("orders thousands of paths quickly and keeps every one", () => {
    const paths: Polyline[] = Array.from({ length: 5000 }, (_, i) => [
      [(i * 7919) % 300, (i * 104729) % 300],
      [((i * 7919) % 300) + 1, (i * 104729) % 300],
    ]);
    const t = performance.now();
    const ordered = order(paths, [0, 0]);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(ordered).toHaveLength(5000);
  });

  it("merges touching paths", () => {
    expect(merge([[[0, 0], [1, 0]], [[1, 0], [2, 0]], [[5, 0], [6, 0]]], 0.1)).toEqual([[[0, 0], [1, 0], [2, 0]], [[5, 0], [6, 0]]]);
  });

  it("tests points against the reachable area", () => {
    const reach: Polyline = [[0, 0], [235, 0], [365, 305], [-130, 305]];
    expect(insidePolygon([0, 0], reach)).toBe(true);
    expect(insidePolygon([-100, 300], reach)).toBe(true);
    expect(insidePolygon([-10, 10], reach)).toBe(false);
  });
});
