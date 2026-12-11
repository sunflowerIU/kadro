import type { BoundaryFrame, BoundaryPoint, PropertyBoundary } from './types';

export function defaultBoundary(sourceTime: number, startTime = 0): PropertyBoundary {
  return {
    startTime,
    frames: [{ sourceTime, confidence: 1, points: [
      { x: 0.32, y: 0.38 }, { x: 0.68, y: 0.38 },
      { x: 0.78, y: 0.74 }, { x: 0.22, y: 0.74 },
    ] }],
    color: '#52e7ff', strokeWidth: 6, glow: 18, fillOpacity: 12,
    drawDuration: 1.4, visible: true,
  };
}

/** Returns the user-defined polygon at an arbitrary source time. */
export function boundaryAt(frames: BoundaryFrame[], sourceTime: number): BoundaryPoint[] {
  if (!frames.length) return [];
  if (sourceTime <= frames[0].sourceTime) return frames[0].points;
  const last = frames[frames.length - 1];
  if (sourceTime >= last.sourceTime) return last.points;
  let lo = 1;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].sourceTime < sourceTime) lo = mid + 1;
    else hi = mid;
  }
  hi = lo;
  const a = frames[hi - 1];
  const b = frames[hi];
  if (a.points.length !== b.points.length) return sourceTime - a.sourceTime < b.sourceTime - sourceTime ? a.points : b.points;
  const f = (sourceTime - a.sourceTime) / (b.sourceTime - a.sourceTime);
  return a.points.map((p, i) => ({ x: p.x + (b.points[i].x - p.x) * f, y: p.y + (b.points[i].y - p.y) * f }));
}

export function setBoundaryFrame(boundary: PropertyBoundary, sourceTime: number, points: BoundaryPoint[], fps: number): void {
  const tolerance = 0.5 / fps;
  const frames = boundary.frames.filter((f) => Math.abs(f.sourceTime - sourceTime) > tolerance);
  frames.push({ sourceTime, points: points.map((p) => ({ ...p })), confidence: 1 });
  frames.sort((a, b) => a.sourceTime - b.sourceTime);
  boundary.frames = frames;
}
