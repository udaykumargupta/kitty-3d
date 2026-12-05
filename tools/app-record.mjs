#!/usr/bin/env node
// tools/app-record.mjs — deterministic page-view recordings of the real App on demo/playground.html (dev only).
// Uses the App's manual clock (MK.debug.clock), a seeded brain and the synthetic pointer, so the same command gives
// the same frames every run. Writes PNG frames + an MP4 with /opt/homebrew/bin/ffmpeg, plus (M2) 2x crops around the
// kitten every --stripEvery s and a filmstrip of them (<= 1600 px wide) for judging at page size.
//
//   node tools/app-record.mjs --what=wander [--seed=3] [--x=0.7] [--secs=13] [--fps=30] [--out=artifacts/motion-m2/app/rec]
//   node tools/app-record.mjs --what=hover[:kind] …      (pointer rests on the kitten: dwell → action → watching)
//   node tools/app-record.mjs --what=resize …            (click-wander; the window shrinks to --resizeTo css px at --resizeAt s)
//   options: --vw=1280 --vh=800 --dpr=2 --clipH=300 --size=medium --quality=medium --dark --gif --stripEvery=0.5 --name=…
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const what = String(A.what || 'wander');
const seed = +(A.seed || 3);
const fps = +(A.fps || 30);
const secs = +(A.secs || (what === 'hover' || what.startsWith('hover:') ? 7 : 13.5));
let vw = +(A.vw || 1280);
const vh = +(A.vh || 800), dpr = +(A.dpr || 2);
const clipH = +(A.clipH || 300);
const dark = !!A.dark;
const stripEvery = +(A.stripEvery || 0.5);
const resizeAt = +(A.resizeAt || 4), resizeTo = +(A.resizeTo || 760);
const name = A.name || `${what.replace(':', '-')}-w${vw}${dark ? '-dark' : ''}-x${A.x || 0.7}-s${seed}`;
const out = path.resolve(ROOT, A.out || 'artifacts/motion-m2/app/rec', name);
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const CROP_W = 300, CROP_H = 190;   // css px around the kitten (2x at dpr 2)

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, 'crop'), { recursive: true });
const url = `${fileUrl(path.join(ROOT, 'demo/playground.html'))}?panel=0&footer=${A.footer === undefined ? 0 : A.footer}&freeze=1&seed=${seed}&x=${A.x || 0.7}&size=${A.size || 'medium'}&quality=${A.quality || 'medium'}${dark ? '&dark=1' : ''}`;
const b = await launch({});
const log = [];
let nCrop = 0;
try {
  const p = await b.newPage(url, { width: vw, height: vh, dpr });
  await p.waitFor('window.PG && window.PG.handle', { timeout: 20000 });
  await p.eval('MochiKitten.debug.clock.step(0.5)');
  await new Promise((r) => setTimeout(r, 600)); // the 0.4 s CSS fade-in runs on the real clock
  const ext = 'MochiKitten.debug';
  if (what === 'wander' || what === 'resize') await p.eval(`${ext}.hover(); ${ext}.clock.step(1/60); ${ext}.click(); true`);
  else if (what.startsWith('hover')) {
    const kind = what.split(':')[1];
    if (kind) await p.eval(`${ext}.request('hover', { kind: ${JSON.stringify(kind)} }); true`);
    else await p.eval(`${ext}.hover(); true`);
  }
  const n = Math.round(secs * fps);
  const every = Math.max(1, Math.round(stripEvery * fps));
  let resized = false;
  for (let i = 0; i < n; i++) {
    if (what === 'resize' && !resized && i / fps >= resizeAt) {
      resized = true; vw = resizeTo;
      await p.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: dpr, mobile: false });
      await new Promise((r) => setTimeout(r, 250));
    }
    const info = await p.eval(`(() => { const i = ${ext}.clock.step(${1 / fps}, { fps: 60 }); return { t: i.clock.t, s: i.state, a: i.anim.state, x: i.anim.x, yaw: i.anim.facing, ph: i.wander.phase,
      cpu: i.frame.cpuMs, pageX: i.placement ? i.placement.pageX : i.canvas.x + i.canvas.width / 2, cx: i.canvas.x, off: i.canvas.imageOffset, vw: document.documentElement.clientWidth }; })()`);
    log.push(info);
    await p.screenshot(path.join(out, `f${String(i).padStart(4, '0')}.png`), { clip: { x: 0, y: vh - clipH, width: vw, height: clipH } });
    if (i % every === 0) {
      const cx = Math.max(0, Math.min(info.vw - CROP_W, Math.round(info.pageX - CROP_W / 2)));
      await p.screenshot(path.join(out, 'crop', `c${String(nCrop++).padStart(3, '0')}.png`), { clip: { x: cx, y: vh - CROP_H, width: CROP_W, height: CROP_H } });
    }
  }
  const fin = await p.eval(`${ext}.info()`);
  writeFileSync(path.join(out, 'log.json'), JSON.stringify({ url, seed, what, fps, dpr, final: { state: fin.state, wander: fin.wander, hover: fin.hover }, frames: log }, null, 1));
  console.log(JSON.stringify({ name, final: fin.state, wander: fin.wander.last, hover: fin.hover.last }));
} finally {
  await b.close();
}
if (existsSync(FFMPEG)) {
  const mp4 = `${out}.mp4`;
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(out, 'f%04d.png'), '-vf', 'scale=1280:-2', '-pix_fmt', 'yuv420p', mp4]);
  console.log('mp4', path.relative(ROOT, mp4));
  const cols = 6, rows = Math.ceil(nCrop / cols);
  const strip = `${out}-strip.png`;   // 6 columns x 260 px = 1560 px wide; each tile is 300x190 css px around the kitten
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(out, 'crop', 'c%03d.png'), '-vf', `scale=260:-2,tile=${cols}x${rows}:padding=2:color=gray`, '-frames:v', '1', strip]);
  console.log('strip', path.relative(ROOT, strip));
  if (A.gif) {
    const gif = `${out}.gif`;
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(out, 'f%04d.png'), '-vf', 'fps=15,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse', gif]);
    console.log('gif', path.relative(ROOT, gif));
  }
  if (!A.keep) for (const f of ['f']) execFileSync('/bin/sh', ['-c', `rm -f "${out}"/${f}*.png`]);   // the mp4 holds the full frames
}
