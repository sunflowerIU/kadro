// End-to-end check of the optional OpenCV tracker using a panning synthetic clip.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import ffmpeg from 'ffmpeg-static';

const root = resolve(import.meta.dirname, '..');
const bundle = join(root, 'scripts', '.boundary-smoke.cjs');
const work = mkdtempSync(join(tmpdir(), 'kadro-boundary-'));
const still = join(work, 'scene.png');
const video = join(work, 'pan.mp4');
const run = (args) => {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
};
try {
  run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=1', '-frames:v', '1', still]);
  run(['-loop', '1', '-framerate', '12', '-i', still, '-t', '2',
    '-vf', 'crop=320:180:x=80+n*2:y=70+n', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
  await build({ entryPoints: [join(root, 'src', 'main', 'boundaryTracking.ts')], bundle: true,
    platform: 'node', format: 'cjs', target: 'node20', outfile: bundle,
    external: ['electron', 'ffmpeg-static', 'ffprobe-static', '@techstark/opencv-js'] });
  const require = createRequire(import.meta.url);
  const { trackBoundary } = require(bundle);
  const result = await trackBoundary({ jobId: 'smoke', path: video, sourceIn: 0, anchorTime: 0,
    duration: 1.8, width: 320, height: 180, fps: 12,
    points: [{ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.3 }, { x: 0.7, y: 0.7 }, { x: 0.3, y: 0.7 }] });
  assert.equal(result.lostAt, null, `Tracking stopped at ${result.lostAt}`);
  assert.ok(result.frames.length > 15, `Only ${result.frames.length} tracked frames`);
  const first = result.frames[0].points[0];
  const last = result.frames.at(-1).points[0];
  assert.ok(last.x < first.x - 0.07 && last.y < first.y - 0.04,
    `Expected panning left and up, got ${JSON.stringify({ first, last })}`);
  console.log(`Boundary tracker: ${result.frames.length} frames, x ${first.x.toFixed(3)} → ${last.x.toFixed(3)}, y ${first.y.toFixed(3)} → ${last.y.toFixed(3)}`);
} finally {
  try { unlinkSync(bundle); } catch { /* absent */ }
  // FFmpeg may still be releasing its input after the tracker closes it.
  await new Promise((resolve) => setTimeout(resolve, 200));
  if (resolve(work).startsWith(resolve(tmpdir()) + sep)) rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
