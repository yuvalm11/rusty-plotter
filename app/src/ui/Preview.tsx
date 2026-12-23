import { useEffect, useMemo, useRef, useState } from "react";
import type { Polyline, Vec2 } from "../geometry/vec";

interface Props {
  paper: Vec2;
  reach: Vec2[];
  strokes: Polyline[];
  /** Strokes before this index are drawn. */
  doneStrokes: number;
  showTravel: boolean;
  position: Vec2 | null;
  penDown: boolean | null;
  outside: Vec2[];
  onPick?: (point: Vec2) => void;
}

const PADDING = 24;

function strokesPath(strokes: Polyline[], from = 0, to = strokes.length): Path2D {
  const path = new Path2D();
  for (let i = from; i < to; i++) {
    const stroke = strokes[i];
    path.moveTo(stroke[0][0], stroke[0][1]);
    for (let j = 1; j < stroke.length; j++) path.lineTo(stroke[j][0], stroke[j][1]);
  }
  return path;
}

/** Paper, reachable area, drawing, progress, and the live pen position, in paper millimetres. */
export function Preview({ paper, reach, strokes, doneStrokes, showTravel, position, penDown, outside, onPick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Vec2>([800, 600]);
  const [hover, setHover] = useState<Vec2 | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const observer = new ResizeObserver(([entry]) => setSize([entry.contentRect.width, entry.contentRect.height]));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // Fit the paper and the reachable area into the canvas.
  const view = useMemo(() => {
    const xs = [0, paper[0], ...reach.map((p) => p[0])];
    const ys = [0, paper[1], ...reach.map((p) => p[1])];
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const scale = Math.min((size[0] - 2 * PADDING) / (maxX - minX), (size[1] - 2 * PADDING) / (maxY - minY));
    const ox = (size[0] - (maxX - minX) * scale) / 2 - minX * scale;
    const oy = (size[1] - (maxY - minY) * scale) / 2 - minY * scale;
    return { scale: Math.max(scale, 0.01), ox, oy };
  }, [paper, reach, size]);

  const allPath = useMemo(() => strokesPath(strokes), [strokes]);
  const donePath = useMemo(() => strokesPath(strokes, 0, Math.min(doneStrokes, strokes.length)), [strokes, doneStrokes]);
  const travelPath = useMemo(() => {
    const path = new Path2D();
    for (let i = 1; i < strokes.length; i++) {
      const a = strokes[i - 1][strokes[i - 1].length - 1];
      path.moveTo(a[0], a[1]);
      path.lineTo(strokes[i][0][0], strokes[i][0][1]);
    }
    return path;
  }, [strokes]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size[0] * dpr);
    canvas.height = Math.round(size[1] * dpr);
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size[0], size[1]);
    ctx.save();
    ctx.translate(view.ox, view.oy);
    ctx.scale(view.scale, view.scale);
    const px = 1 / view.scale;

    ctx.beginPath();
    reach.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = "rgba(37, 99, 235, 0.04)";
    ctx.fill();
    ctx.setLineDash([6 * px, 4 * px]);
    ctx.strokeStyle = "rgba(37, 99, 235, 0.45)";
    ctx.lineWidth = px;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.shadowColor = "rgba(15, 23, 42, 0.18)";
    ctx.shadowBlur = 12;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, paper[0], paper[1]);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#cbd5e1";
    ctx.strokeRect(0, 0, paper[0], paper[1]);

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (showTravel) {
      ctx.setLineDash([3 * px, 3 * px]);
      ctx.strokeStyle = "rgba(234, 88, 12, 0.5)";
      ctx.lineWidth = px;
      ctx.stroke(travelPath);
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = doneStrokes > 0 ? "#94a3b8" : "#1e293b";
    ctx.lineWidth = Math.max(0.35, 1.2 * px);
    ctx.stroke(allPath);
    if (doneStrokes > 0) {
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = Math.max(0.5, 1.6 * px);
      ctx.stroke(donePath);
    }

    ctx.fillStyle = "#dc2626";
    for (const p of outside.slice(0, 500)) ctx.fillRect(p[0] - 1.5 * px, p[1] - 1.5 * px, 3 * px, 3 * px);

    if (position) {
      const r = 6 * px;
      ctx.beginPath();
      ctx.arc(position[0], position[1], r, 0, 2 * Math.PI);
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = penDown ? "#dc2626" : "#2563eb";
      ctx.fillStyle = penDown ? "rgba(220, 38, 38, 0.35)" : "rgba(37, 99, 235, 0.15)";
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(position[0] - 2 * r, position[1]);
      ctx.lineTo(position[0] + 2 * r, position[1]);
      ctx.moveTo(position[0], position[1] - 2 * r);
      ctx.lineTo(position[0], position[1] + 2 * r);
      ctx.lineWidth = px;
      ctx.stroke();
    }
    ctx.restore();
  }, [size, view, reach, paper, allPath, donePath, travelPath, showTravel, doneStrokes, position, penDown, outside]);

  const toPaper = (event: React.MouseEvent): Vec2 => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return [(event.clientX - rect.left - view.ox) / view.scale, (event.clientY - rect.top - view.oy) / view.scale];
  };

  return (
    <div className="preview">
      <canvas
        ref={canvasRef}
        onMouseMove={(e) => setHover(toPaper(e))}
        onMouseLeave={() => setHover(null)}
        onDoubleClick={(e) => onPick?.(toPaper(e))}
      />
      <div className="preview-readout">
        {position && (
          <span>
            pen {mm(position[0])}, {mm(position[1])} mm
          </span>
        )}
        {hover && (
          <span className="muted">
            cursor {mm(hover[0])}, {mm(hover[1])} mm{onPick ? " · double-click to move here" : ""}
          </span>
        )}
      </div>
    </div>
  );
}

function mm(value: number): string {
  const text = value.toFixed(1);
  return text === "-0.0" ? "0.0" : text;
}
