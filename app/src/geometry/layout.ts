import { bounds, Polyline, Vec2 } from "./vec";

export interface Placement {
  /** Quarter turns clockwise. */
  rotation: 0 | 1 | 2 | 3;
  /** Size relative to the largest fit inside the margins, in percent. */
  scalePercent: number;
  margin: number;
  /** Shift from the centred position, in mm. */
  offset: Vec2;
}

export const DEFAULT_PLACEMENT: Placement = { rotation: 0, scalePercent: 100, margin: 10, offset: [0, 0] };

/** Rotate, scale to fit inside the paper margins, and centre. Paper coordinates, y down. */
export function place(paths: Polyline[], paper: Vec2, placement: Placement): Polyline[] {
  const turn = ([x, y]: Vec2): Vec2 => {
    switch (placement.rotation) {
      case 1:
        return [-y, x];
      case 2:
        return [-x, -y];
      case 3:
        return [y, -x];
      default:
        return [x, y];
    }
  };
  const turned = paths.map((path) => path.map(turn));
  const box = bounds(turned);
  if (!box) return [];
  const width = Math.max(box.maxX - box.minX, 1e-9);
  const height = Math.max(box.maxY - box.minY, 1e-9);
  const room: Vec2 = [paper[0] - 2 * placement.margin, paper[1] - 2 * placement.margin];
  const k = Math.min(room[0] / width, room[1] / height) * (placement.scalePercent / 100);
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const ox = paper[0] / 2 + placement.offset[0];
  const oy = paper[1] / 2 + placement.offset[1];
  return turned.map((path) => path.map(([x, y]): Vec2 => [ox + (x - cx) * k, oy + (y - cy) * k]));
}
