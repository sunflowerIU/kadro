// Exercises the property-line controls, preview composition and export.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import ffmpeg from 'ffmpeg-static';

const root = resolve(import.meta.dirname, '..');
const work = mkdtempSync(join(tmpdir(), 'kadro-boundary-ui-'));
const still = join(work, 'scene.png');
const video = join(work, 'pan.mp4');
const output = join(work, 'out.mp4');
const projectFile = join(work, 'boundary.vrproj');
const run = (args) => {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
};
let app;
try {
  run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=1', '-frames:v', '1', still]);
  run(['-loop', '1', '-framerate', '12', '-i', still, '-t', '2',
    '-vf', 'crop=320:180:x=80+n*2:y=70+n', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
  app = await electron.launch({ args: ['.'], cwd: root,
    env: { ...process.env, VR_DEV_SERVER_URL: '', KADRO_USER_DATA: join(work, 'profile') } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.waitForSelector('.timeline', { timeout: 30000 });
  await win.evaluate(() => window.__vr.setLang('en'));
  await win.evaluate(async (path) => { await window.__vr.importFiles([path]); }, video);
  await win.waitForFunction(() => window.__vr.useEditor.getState().project.media.length === 1 &&
    window.__vr.useEditor.getState().runtime[window.__vr.useEditor.getState().project.media[0].id]?.status === 'ready', null, { timeout: 30000 });
  const clipId = await win.evaluate(() => {
    const vr = window.__vr;
    const s = vr.useEditor.getState();
    vr.addMediaClip(s.project.media[0].id, { trackId: s.project.tracks.find((t) => t.name === 'V1').id, time: 0, overwrite: true });
    const id = vr.useEditor.getState().selection[0];
    vr.select([id]);
    vr.player.seek(0);
    return id;
  });
  await win.getByRole('button', { name: 'Add property lines' }).click();
  assert.equal(await win.locator('.property-editor-handle').count(), 4);
  assert.equal(await win.locator('.sel-box').count(), 1, 'Existing video transform handles disappeared');
  const h0 = await win.locator('.property-editor-handle').nth(0).boundingBox();
  const h1 = await win.locator('.property-editor-handle').nth(1).boundingBox();
  assert.ok(h0 && h1);
  await win.mouse.dblclick((h0.x + h0.width / 2 + h1.x + h1.width / 2) / 2,
    (h0.y + h0.height / 2 + h1.y + h1.height / 2) / 2);
  assert.equal(await win.locator('.property-editor-handle').count(), 5, 'Adding a corner failed');
  const added = await win.locator('.property-editor-handle').nth(1).boundingBox();
  assert.ok(added);
  await win.mouse.click(added.x + added.width / 2, added.y + added.height / 2, { button: 'right' });
  assert.equal(await win.locator('.property-editor-handle').count(), 4, 'Removing a corner failed');
  const first = await win.locator('.property-editor-handle').first().boundingBox();
  assert.ok(first);
  await win.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await win.mouse.down();
  await win.mouse.move(first.x + first.width / 2 + 25, first.y + first.height / 2 - 10, { steps: 4 });
  await win.mouse.up();
  const edited = await win.evaluate((id) => window.__vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.id === id).boundary.frames[0].points[0].x, clipId);
  assert.ok(edited > 0.32, `Corner drag did not update the project: ${edited}`);
  await win.getByRole('button', { name: 'Track from playhead' }).click();
  await win.waitForFunction((id) => window.__vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.id === id)?.boundary?.frames.length > 15,
    clipId, { timeout: 60000 });
  const tracked = await win.evaluate((id) => window.__vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.id === id).boundary.frames.length, clipId);
  await win.evaluate(() => window.__vr.player.seek(0.75));
  await win.getByRole('button', { name: 'Start at playhead' }).click();
  const startTime = await win.evaluate((id) => window.__vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.id === id).boundary.startTime, clipId);
  assert.ok(Math.abs(startTime - 0.75) < 0.02, `Wrong outline start: ${startTime}`);
  await win.evaluate(() => window.__vr.player.seek(0.25));
  await win.waitForFunction(() => document.querySelectorAll('.property-editor-handle').length === 0);
  const difference = await win.evaluate(async (id) => {
    const vr = window.__vr;
    const pixels = async () => {
      const blob = await vr.player.snapshot();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    const countAt = async (time) => {
      vr.player.seek(time);
      await new Promise((resolve) => setTimeout(resolve, 900));
      const withBoundary = await pixels();
      vr.edit((d) => { d.tracks.flatMap((t) => t.clips).find((c) => c.id === id).boundary.visible = false; });
      const withoutBoundary = await pixels();
      vr.undo();
      let changed = 0;
      for (let i = 0; i < withBoundary.length; i += 4) {
        if (Math.abs(withBoundary[i] - withoutBoundary[i]) + Math.abs(withBoundary[i + 1] - withoutBoundary[i + 1]) + Math.abs(withBoundary[i + 2] - withoutBoundary[i + 2]) > 60) changed++;
      }
      return changed;
    };
    return { before: await countAt(0.25), after: await countAt(1.5) };
  }, clipId);
  assert.equal(difference.before, 0, `Boundary appeared before its start: ${difference.before} pixels`);
  assert.ok(difference.after > 100, `Boundary was not visible after its start: ${difference.after} pixels`);
  const exported = await win.evaluate((path) => window.__vr.runExport({ outPath: path, format: 'mp4', width: 320, height: 180, fps: 12, quality: 'low' }, () => {}, { cancelled: false }), output);
  assert.ok(exported.ok && statSync(output).size > 1000, JSON.stringify(exported));
  const reopened = await win.evaluate(async (path) => {
    const vr = window.__vr;
    vr.useEditor.setState({ filePath: path });
    if (!await vr.saveProject()) return 0;
    await vr.openProjectFile(path);
    const boundary = vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.type === 'video')?.boundary;
    return { frames: boundary?.frames.length ?? 0, startTime: boundary?.startTime ?? -1 };
  }, projectFile);
  assert.ok(reopened.frames > 15 && Math.abs(reopened.startTime - 0.75) < 0.02, `Saved project lost boundary timing: ${JSON.stringify(reopened)}`);
  await win.evaluate(() => {
    const vr = window.__vr;
    const clip = vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.type === 'video');
    vr.select([clip.id]);
    vr.player.seek(0.5);
  });
  await win.getByRole('button', { name: 'Remove property lines' }).click();
  await win.getByRole('button', { name: 'Add property lines' }).click();
  const createdStart = await win.evaluate(() => window.__vr.useEditor.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.type === 'video').boundary.startTime);
  assert.ok(Math.abs(createdStart - 0.5) < 0.02, `New outline ignored the playhead: ${createdStart}`);
  await win.evaluate(() => window.__vr.saveProject());
  assert.deepEqual(errors, []);
  console.log(`Boundary UI: tracked ${tracked} frames, start ${startTime}s, new start ${createdStart}s, ${difference.before} pixels before / ${difference.after} after, exported ${statSync(output).size} bytes`);
} finally {
  if (app) await app.close();
  if (resolve(work).startsWith(resolve(tmpdir()) + sep)) rmSync(work, { recursive: true, force: true });
}
