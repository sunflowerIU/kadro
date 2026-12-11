import type { BoundaryPoint, PropertyBoundary } from '../core/types';

const rasters = new Map<string, { canvas: HTMLCanvasElement; key: string }>();

/** A full-source-frame transparent layer, aligned by the video's ordinary transform. */
export function rasterizeBoundary(cacheId: string, boundary: PropertyBoundary, points: BoundaryPoint[],
  contentW: number, contentH: number, renderScale: number, localTime: number): { canvas: HTMLCanvasElement; key: string } {
  const scale = Math.min(4096 / Math.max(contentW, contentH), Math.max(0.25, renderScale));
  const width = Math.max(2, Math.round(contentW * scale));
  const height = Math.max(2, Math.round(contentH * scale));
  const elapsed = localTime - (boundary.startTime ?? 0);
  const progress = boundary.drawDuration <= 0 ? 1 : Math.max(0, Math.min(1, elapsed / boundary.drawDuration));
  const key = JSON.stringify([points, boundary.color, boundary.strokeWidth, boundary.glow, boundary.fillOpacity, width, height, Math.round(progress * 1000)]);
  let cached = rasters.get(cacheId);
  if (cached?.key === key) return cached;
  const canvas = cached?.canvas ?? document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d')!;
  g.clearRect(0, 0, width, height);
  if (points.length < 3) return { canvas, key };

  const xy = points.map((p) => ({ x: p.x * width, y: p.y * height }));
  g.beginPath();
  xy.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y));
  g.closePath();
  const fillAlpha = (boundary.fillOpacity / 100) * Math.max(0, Math.min(1, (progress - 0.78) / 0.22));
  g.fillStyle = boundary.color;
  g.globalAlpha = fillAlpha;
  g.fill();
  g.globalAlpha = 1;

  const lengths = xy.map((p, i) => Math.hypot(xy[(i + 1) % xy.length].x - p.x, xy[(i + 1) % xy.length].y - p.y));
  const total = lengths.reduce((a, b) => a + b, 0);
  g.beginPath();
  g.moveTo(xy[0].x, xy[0].y);
  let remaining = total * progress;
  for (let i = 0; i < xy.length && remaining > 0; i++) {
    const fraction = Math.min(1, remaining / Math.max(1e-6, lengths[i]));
    g.lineTo(xy[i].x + (xy[(i + 1) % xy.length].x - xy[i].x) * fraction,
      xy[i].y + (xy[(i + 1) % xy.length].y - xy[i].y) * fraction);
    remaining -= lengths[i];
  }
  const stroke = Math.max(1, boundary.strokeWidth * scale);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = 'rgba(0, 0, 0, 0.58)';
  g.lineWidth = stroke + 3 * scale;
  g.stroke();
  g.strokeStyle = boundary.color;
  g.lineWidth = stroke;
  g.shadowColor = boundary.color;
  g.shadowBlur = Math.max(0, boundary.glow * scale);
  g.stroke();
  g.shadowBlur = 0;
  cached = { canvas, key };
  rasters.set(cacheId, cached);
  return cached;
}
