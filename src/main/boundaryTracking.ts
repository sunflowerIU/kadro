// Ground-plane motion tracking for a user-drawn property polygon. Runs in the
// decode utility process; OpenCV is loaded only when the feature is used.
import type { BoundaryTrackResult, BoundaryTrackSpec } from '../shared/api';
import { decoderClose, decoderOpen, decoderRead } from './render';

type Cv = typeof import('@techstark/opencv-js');
type Mat = import('@techstark/opencv-js').Mat;
type Matrix = [number, number, number, number, number, number, number, number, number];
const cancelled = new Set<string>();

export function cancelBoundary(jobId: string): void { cancelled.add(jobId); }

function apply(h: Matrix, x: number, y: number): { x: number; y: number } {
  const z = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / z, y: (h[3] * x + h[4] * y + h[5]) / z };
}

function multiply(a: Matrix, b: Matrix): Matrix {
  const out = Array<number>(9).fill(0) as Matrix;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
    for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  const z = out[8];
  return out.map((v) => v / z) as Matrix;
}

function gray(cv: Cv, rgba: Uint8Array, width: number, height: number): Mat {
  const src = new cv.Mat(height, width, cv.CV_8UC4);
  const dst = new cv.Mat();
  try {
    src.data.set(rgba);
    cv.cvtColor(src, dst, cv.COLOR_RGBA2GRAY);
    return dst;
  } finally { src.delete(); }
}

function motion(cv: Cv, a: Mat, b: Mat, polygon: { x: number; y: number }[], width: number, height: number): { h: Matrix; confidence: number } | null {
  const mask = cv.Mat.zeros(height, width, cv.CV_8UC1);
  const corners = new cv.Mat();
  const forward = new cv.Mat();
  const backward = new cv.Mat();
  const status = new cv.Mat();
  const errors = new cv.Mat();
  const backStatus = new cv.Mat();
  const backErrors = new cv.Mat();
  let srcPts: Mat | null = null;
  let dstPts: Mat | null = null;
  let inliers: Mat | null = null;
  let hMat: Mat | null = null;
  try {
    // Prefer features close to the land being outlined, avoiding the sky and
    // moving traffic elsewhere in the frame.
    const xs = polygon.map((p) => p.x * width);
    const ys = polygon.map((p) => p.y * height);
    const left = Math.max(0, Math.floor(Math.min(...xs) - width * 0.18));
    const right = Math.min(width - 1, Math.ceil(Math.max(...xs) + width * 0.18));
    const top = Math.max(0, Math.floor(Math.min(...ys) - height * 0.18));
    const bottom = Math.min(height - 1, Math.ceil(Math.max(...ys) + height * 0.18));
    if (right > left && bottom > top) cv.rectangle(mask, new cv.Point(left, top), new cv.Point(right, bottom), [255, 255, 255, 255], -1);
    cv.goodFeaturesToTrack(a, corners, 350, 0.01, 7, mask);
    if (corners.rows < 16) cv.goodFeaturesToTrack(a, corners, 350, 0.01, 7);
    if (corners.rows < 10) return null;
    cv.calcOpticalFlowPyrLK(a, b, corners, forward, status, errors, new cv.Size(21, 21), 3);
    cv.calcOpticalFlowPyrLK(b, a, forward, backward, backStatus, backErrors, new cv.Size(21, 21), 3);
    const from: number[] = [];
    const to: number[] = [];
    for (let i = 0; i < corners.rows; i++) {
      if (!status.data[i] || !backStatus.data[i]) continue;
      const x = corners.data32F[2 * i];
      const y = corners.data32F[2 * i + 1];
      const nx = forward.data32F[2 * i];
      const ny = forward.data32F[2 * i + 1];
      if (Math.hypot(backward.data32F[2 * i] - x, backward.data32F[2 * i + 1] - y) > 2 ||
          !Number.isFinite(nx + ny)) continue;
      from.push(x, y);
      to.push(nx, ny);
    }
    if (from.length < 20) return null;
    srcPts = cv.matFromArray(from.length / 2, 1, cv.CV_32FC2, from);
    dstPts = cv.matFromArray(to.length / 2, 1, cv.CV_32FC2, to);
    inliers = new cv.Mat();
    hMat = cv.findHomography(srcPts, dstPts, cv.RANSAC, 3, inliers);
    if (hMat.empty()) return null;
    const accepted = Array.from(inliers.data).filter(Boolean).length;
    const confidence = accepted / (from.length / 2);
    if (accepted < 10 || confidence < 0.35) return null;
    const h = Array.from(hMat.data64F).slice(0, 9) as Matrix;
    const middle = apply(h, width / 2, height / 2);
    if (!Number.isFinite(middle.x + middle.y) || Math.hypot(middle.x - width / 2, middle.y - height / 2) > width * 0.6) return null;
    return { h, confidence };
  } finally {
    mask.delete(); corners.delete(); forward.delete(); backward.delete(); status.delete(); errors.delete(); backStatus.delete(); backErrors.delete();
    srcPts?.delete(); dstPts?.delete(); inliers?.delete(); hMat?.delete();
  }
}

export async function trackBoundary(spec: BoundaryTrackSpec, onProgress?: (progress: number) => void): Promise<BoundaryTrackResult> {
  if (spec.points.length < 3 || spec.duration <= 0) throw new Error('Mark at least three property corners before tracking.');
  // The package resolves to a self-thenable module: wrapping the value avoids
  // native await recursively assimilating its `then` method.
  const { cv } = await new Promise<{ cv: Cv }>((resolve, reject) => {
    (require('@techstark/opencv-js') as Promise<Cv>).then((ready) => resolve({ cv: ready }), reject);
  });
  onProgress?.(0.01);
  const width = Math.max(2, Math.round(spec.width / 2) * 2);
  const height = Math.max(2, Math.round(spec.height / 2) * 2);
  const fps = Math.max(4, Math.min(30, spec.fps));
  const decoder = decoderOpen({ path: spec.path, sourceIn: spec.sourceIn, speed: 1, fps, width, height, duration: spec.duration, format: 'rgba' });
  onProgress?.(0.02);
  const frames: BoundaryTrackResult['frames'] = [{ sourceTime: spec.anchorTime, points: spec.points, confidence: 1 }];
  let lostAt: number | null = null;
  let prev: Mat | null = null;
  let cumulative: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let index = 0;
  try {
    while (true) {
      if (cancelled.has(spec.jobId)) throw new Error('Tracking cancelled.');
      if (index / fps > spec.duration + 1e-6) break;
      const rgba = await decoderRead(decoder);
      if (index === 0) onProgress?.(0.03);
      if (!rgba) break;
      const next = gray(cv, rgba, width, height);
      if (prev) {
        const current = spec.points.map((p) => apply(cumulative, p.x * width, p.y * height)).map((p) => ({ x: p.x / width, y: p.y / height }));
        const step = motion(cv, prev, next, current, width, height);
        if (!step) {
          lostAt = spec.anchorTime + index / fps;
          next.delete();
          break;
        }
        cumulative = multiply(step.h, cumulative);
        const points = spec.points.map((p) => apply(cumulative, p.x * width, p.y * height)).map((p) => ({ x: p.x / width, y: p.y / height }));
        if (points.some((p) => !Number.isFinite(p.x + p.y))) {
          lostAt = spec.anchorTime + index / fps;
          next.delete();
          break;
        }
        frames.push({ sourceTime: spec.anchorTime + index / fps, points, confidence: step.confidence });
        prev.delete();
      }
      prev = next;
      index++;
      if (index % 3 === 0) onProgress?.(Math.min(1, index / Math.max(1, spec.duration * fps)));
    }
    onProgress?.(1);
    return { frames, lostAt };
  } finally {
    prev?.delete();
    decoderClose(decoder);
    cancelled.delete(spec.jobId);
  }
}
