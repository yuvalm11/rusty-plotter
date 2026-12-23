import svgpath from "svgpath";
import type { Polyline, Vec2 } from "./vec";

type Segment = (typeof svgpath)["segments"][number];

const SKIP = new Set(["defs", "clipPath", "mask", "symbol", "marker", "pattern", "title", "desc", "metadata", "style", "script"]);

const num = (el: Element, name: string) => parseFloat(el.getAttribute(name) ?? "0") || 0;

/** Equivalent path data for basic shapes. */
function shapeToPath(el: Element): string | null {
  switch (el.localName) {
    case "path":
      return el.getAttribute("d");
    case "line":
      return `M${num(el, "x1")} ${num(el, "y1")}L${num(el, "x2")} ${num(el, "y2")}`;
    case "polyline":
    case "polygon": {
      const values = (el.getAttribute("points") ?? "").trim().split(/[\s,]+/).map(Number);
      if (values.length < 4) return null;
      let d = `M${values[0]} ${values[1]}`;
      for (let i = 2; i + 1 < values.length; i += 2) d += `L${values[i]} ${values[i + 1]}`;
      return el.localName === "polygon" ? d + "Z" : d;
    }
    case "rect": {
      const [x, y, w, h] = [num(el, "x"), num(el, "y"), num(el, "width"), num(el, "height")];
      return w > 0 && h > 0 ? `M${x} ${y}h${w}v${h}h${-w}Z` : null;
    }
    case "circle":
    case "ellipse": {
      const cx = num(el, "cx");
      const cy = num(el, "cy");
      const rx = el.localName === "circle" ? num(el, "r") : num(el, "rx");
      const ry = el.localName === "circle" ? rx : num(el, "ry");
      if (rx <= 0 || ry <= 0) return null;
      return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
    }
    default:
      return null;
  }
}

function hidden(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (SKIP.has(node.localName)) return true;
    if (node.getAttribute("display") === "none" || node.getAttribute("visibility") === "hidden") return true;
  }
  return false;
}

function normalizedSegments(el: Element): Segment[] {
  const d = shapeToPath(el);
  if (!d) return [];
  let path = svgpath(d);
  for (let node: Element | null = el; node; node = node.parentElement) {
    const transform = node.getAttribute("transform");
    if (transform) path = path.transform(transform);
  }
  return path.abs().unarc().unshort().segments;
}

/** Subdivide a cubic Bezier until it is within `tolerance` of a straight line. */
function flattenCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, tolerance: number, out: Polyline, depth = 0) {
  const mid: Vec2 = [(p0[0] + 3 * p1[0] + 3 * p2[0] + p3[0]) / 8, (p0[1] + 3 * p1[1] + 3 * p2[1] + p3[1]) / 8];
  const chord: Vec2 = [(p0[0] + p3[0]) / 2, (p0[1] + p3[1]) / 2];
  const flat = Math.hypot(mid[0] - chord[0], mid[1] - chord[1]) <= tolerance;
  // A curve can pass through its chord midpoint and still bulge (an S curve), so always split once.
  if (depth > 18 || (depth > 0 && flat)) {
    out.push(p3);
    return;
  }
  const l = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const p01 = l(p0, p1), p12 = l(p1, p2), p23 = l(p2, p3);
  const p012 = l(p01, p12), p123 = l(p12, p23);
  const p0123 = l(p012, p123);
  flattenCubic(p0, p01, p012, p0123, tolerance, out, depth + 1);
  flattenCubic(p0123, p123, p23, p3, tolerance, out, depth + 1);
}

function toPolylines(segments: Segment[], tolerance: number): Polyline[] {
  const paths: Polyline[] = [];
  let current: Polyline = [];
  let start: Vec2 = [0, 0];
  let here: Vec2 = [0, 0];
  const flush = () => {
    if (current.length > 1) paths.push(current);
    current = [];
  };
  for (const s of segments) {
    switch (s[0]) {
      case "M":
        flush();
        here = start = [s[1], s[2]];
        current = [here];
        break;
      case "L":
        here = [s[1], s[2]];
        current.push(here);
        break;
      case "H":
        here = [s[1], here[1]];
        current.push(here);
        break;
      case "V":
        here = [here[0], s[1]];
        current.push(here);
        break;
      case "C":
        flattenCubic(here, [s[1], s[2]], [s[3], s[4]], [s[5], s[6]], tolerance, current);
        here = [s[5], s[6]];
        break;
      case "Q": {
        const c: Vec2 = [s[1], s[2]];
        const end: Vec2 = [s[3], s[4]];
        const c1: Vec2 = [here[0] + (2 / 3) * (c[0] - here[0]), here[1] + (2 / 3) * (c[1] - here[1])];
        const c2: Vec2 = [end[0] + (2 / 3) * (c[0] - end[0]), end[1] + (2 / 3) * (c[1] - end[1])];
        flattenCubic(here, c1, c2, end, tolerance, current);
        here = end;
        break;
      }
      case "Z":
      case "z":
        current.push(start);
        here = start;
        flush();
        current = [here];
        break;
    }
  }
  flush();
  return paths;
}

/**
 * Parse SVG text into polylines in SVG user units (y down). Curves are
 * flattened so the result deviates by at most `toleranceMm` once the drawing
 * is scaled to fit `targetSize` millimetres.
 */
export function parseSvg(text: string, targetSize: Vec2, toleranceMm = 0.05): Polyline[] {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new Error("not a valid SVG file");
  const shapes: Segment[][] = [];
  for (const el of Array.from(doc.querySelectorAll("path, line, polyline, polygon, rect, circle, ellipse"))) {
    if (!hidden(el)) shapes.push(normalizedSegments(el));
  }

  // Control points bound the curves, which is all the tolerance needs.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const segments of shapes) {
    for (const s of segments) {
      for (let i = 1; i + 1 < s.length; i += 2) {
        const x = s[i] as number, y = s[i + 1] as number;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  if (minX === Infinity) return [];
  const mmPerUnit = Math.min(targetSize[0] / Math.max(maxX - minX, 1e-9), targetSize[1] / Math.max(maxY - minY, 1e-9));
  const tolerance = toleranceMm / mmPerUnit;
  return shapes.flatMap((segments) => toPolylines(segments, tolerance));
}
