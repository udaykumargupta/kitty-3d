#!/usr/bin/env node
// tools/look-shots.mjs — [look-dev] the fixed look-dev shot set, identical for every variant (REALISM.md section 5).
//
// Usage: node tools/look-shots.mjs <outDir> [--tree=<project root>] [--only=cmp,face,eye,coats,page,timings]
// Writes (dpr 2):
//   cmp-side.png cmp-walk-34.png cmp-lookup.png cmp-sit.png cmp-face.png   reference | render (hero), via tools/ref-compare.mjs
//   face-front.png face-34.png     hero close-ups, 1000x1200 px (ginger, sit)
//   eye-macro.png                  hero macro of the left eye, 1200x800 px
//   coats.png                      all 8 coats sitting in 3/4 (hero), 4x2 grid composed in Chrome
//   page-white.png page-dark.png   the kitten at real page size (384x240 css canvas, KittenView default framing, medium)
//                                  over a white article page and a dark page
//   page-white-2x.png page-dark-2x.png  the same two pages screenshotted at page dpr 2 (1800x1120, canvas pixels 1:1)
//   timings.json                   GPU ms (EXT_disjoint_timer_query_webgl2) and CPU ms (render() call + gl.finish) per level
// Everything is rendered by demo/viewer.html of the chosen tree; temp files are removed.
import { launch, fileUrl } from './chrome.mjs';
import { mkdirSync, writeFileSync, existsSync, rmSync, renameSync, readdirSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const ARGS = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return [m[1], m[2] ?? true]; }));
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(HERE, '..', 'artifacts', 'look-shots'));
const TREE = path.resolve(ARGS.tree || path.join(HERE, '..'));
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null;
const want = (k) => !ONLY || ONLY.has(k);
const VIEWER = fileUrl(path.join(TREE, 'demo/viewer.html'));
const COATS = ['ginger', 'brown-tabby', 'silver-tabby', 'black', 'white', 'tuxedo', 'calico', 'siamese'];
mkdirSync(OUT, { recursive: true });
const TMP = path.join(OUT, '_tmp');
mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// camera aimed at the head: target = midpoint of the eyes (+ offset in head space), yaw relative to the head's facing
const HEAD_CAM = (yawOff, pitch, dist, fov, up = 0, fwd = 0) => `(() => {
  const v = window.viewer, V = v.view;
  const L = V.boneWorld('eyeL'), R = V.boneWorld('eyeR'), H = V.boneWorld('head');
  const c = [(L[0] + R[0]) / 2, (L[1] + R[1]) / 2, (L[2] + R[2]) / 2];
  const f = [c[0] - H[0], 0, c[2] - H[2]], fl = Math.hypot(f[0], f[2]) || 1;
  const yaw = Math.atan2(f[0] / fl, f[2] / fl) * 180 / Math.PI + ${yawOff};
  V.setCamera({ yaw: yaw * Math.PI / 180, pitch: ${pitch} * Math.PI / 180, dist: ${dist}, fov: ${fov},
    target: [c[0] + f[0] / fl * ${fwd}, c[1] + ${up}, c[2] + f[2] / fl * ${fwd}] });
  v.render();
})()`;

async function shot(browser, params, file, { w, h, evalJs = '', backdrop = null, eyeL = false, pageDpr = 1 } = {}) {
  const q = new URLSearchParams({ ui: '0', freeze: '1', bg: 'white', dpr: '2', w: String(w), h: String(h), ...params });
  const page = await browser.newPage(`${VIEWER}?${q}`, { width: w, height: h, dpr: pageDpr });
  try {
    await page.waitFor('window.viewer && window.viewer.ready', { timeout: 60000 });
    if (backdrop) await page.eval(`document.body.style.background = ${JSON.stringify(backdrop)}`);
    if (evalJs) await page.eval(evalJs);
    await page.eval('window.viewer.render()');
    await sleep(150);
    await page.screenshot(file);
    if (page.errors.length) console.log('[look-shots] page errors', file, page.errors.map((e) => e.text));
  } finally { await page.close(); }
  void eyeL;
  return file;
}

/** Compose a grid of images (Chrome renders it); cells: [{file, caption}]. */
async function grid(browser, file, cells, cols, cellH) {
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#2b2b2b;font:13px system-ui,sans-serif;color:#eee}
    .g{display:inline-grid;grid-template-columns:repeat(${cols},auto);gap:6px;padding:6px}figure{margin:0}
    img{height:${cellH}px;width:auto;display:block}figcaption{padding:3px 2px}</style>
    <div class="g">${cells.map((c) => `<figure><img src="${fileUrl(c.file)}"><figcaption>${c.caption}</figcaption></figure>`).join('')}</div>`;
  const tmp = path.join(TMP, 'grid.html');
  writeFileSync(tmp, html);
  const page = await browser.newPage(fileUrl(tmp), { width: 3000, height: 2400, dpr: 1 });
  try {
    await sleep(300);
    const size = await page.eval(`(() => { const r = document.querySelector('.g').getBoundingClientRect(); return [Math.ceil(r.right), Math.ceil(r.bottom)]; })()`);
    await page.screenshot(file, { clip: { x: 0, y: 0, width: size[0], height: size[1] } });
  } finally { await page.close(); }
}

// 1. reference comparisons (hero), renamed to the shared file names
if (want('cmp')) {
  const cmpDir = path.join(TMP, 'cmp');
  const r = spawnSync(process.execPath, [path.join(TREE, 'tools/ref-compare.mjs'), cmpDir, '--quality=hero', `--tree=${TREE}`], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ref-compare failed');
  const names = { side: 'cmp-side.png', walk34: 'cmp-walk-34.png', lookup: 'cmp-lookup.png', sit: 'cmp-sit.png', face: 'cmp-face.png' };
  for (const [id, name] of Object.entries(names)) copyFileSync(path.join(cmpDir, `${id}.png`), path.join(OUT, name));
}

const browser = await launch();
try {
  // 2. face close-ups and eye macro (hero, ginger, sitting, soft neutral backdrop)
  if (want('face')) {
    await shot(browser, { coat: 'ginger', pose: 'sit', quality: 'hero' }, path.join(OUT, 'face-front.png'),
      { w: 500, h: 600, backdrop: '#d9d4cf', evalJs: HEAD_CAM(0, 4, 17.5, 30, -0.1, 0) });   // [push-r3 anatomy] framing for the bigger head/ears
    await shot(browser, { coat: 'ginger', pose: 'sit', quality: 'hero' }, path.join(OUT, 'face-34.png'),
      { w: 500, h: 600, backdrop: '#d9d4cf', evalJs: HEAD_CAM(-35, 6, 19.5, 30, 0.15, 0) });
  }
  if (want('eye')) {
    // left eye (the kitten's left = +x), seen from slightly to that side
    await shot(browser, { coat: 'ginger', pose: 'sit', quality: 'hero' }, path.join(OUT, 'eye-macro.png'), {
      w: 600, h: 400, backdrop: '#d9d4cf', evalJs: `(() => {
        const v = window.viewer, V = v.view, E = V.boneWorld('eyeL'), H = V.boneWorld('head');
        const f = [E[0] - H[0], 0, E[2] - H[2]], fl = Math.hypot(f[0], f[2]) || 1;
        const yaw = Math.atan2(f[0] / fl, f[2] / fl) * 180 / Math.PI + 18;
        V.setCamera({ yaw: yaw * Math.PI / 180, pitch: 3 * Math.PI / 180, dist: 5.2, fov: 22, target: E }); v.render(); })()` });
  }
  // 3. all coats, sitting, 3/4
  if (want('coats')) {
    const cells = [];
    for (const coat of COATS) {
      const f = path.join(TMP, `coat-${coat}.png`);
      await shot(browser, { coat, pose: 'sit', quality: 'hero', yaw: '-32', pitch: '12', dist: '43', target: '0,5.9,0.6', fov: '22' }, f,
        { w: 360, h: 400, backdrop: '#d9d4cf' });
      cells.push({ file: f, caption: coat });
    }
    await grid(browser, path.join(OUT, 'coats.png'), cells, 4, 400);
  }
  // 4. real page size: 384x240 css canvas, KittenView default framing, medium, over white and dark pages
  if (want('page')) {
    for (const [bg, name] of [['article', 'page-white.png'], ['dark-article', 'page-dark.png']]) {
      await shot(browser, { coat: 'ginger', pose: 'sit', quality: 'medium', bg, framing: 'default', w: '384', h: '240', x: '300', y: '220' },
        path.join(OUT, name), { w: 900, h: 560 });
    }
    // [push-r5 body] the same pages screenshotted at page dpr 2 (1800x1120 px): the canvas pixels 1:1, as a retina user sees them
    for (const [bg, name] of [['article', 'page-white-2x.png'], ['dark-article', 'page-dark-2x.png']]) {
      await shot(browser, { coat: 'ginger', pose: 'sit', quality: 'medium', bg, framing: 'default', w: '384', h: '240', x: '300', y: '220' },
        path.join(OUT, name), { w: 900, h: 560, pageDpr: 2 });
    }
  }
  // 5. timings per quality level (384x240 css canvas at dpr 2, KittenView default framing, ginger walkToward)
  if (want('timings')) {
    const res = { canvas: [384, 240], dpr: 2, framing: 'default', pose: 'walkToward', coat: 'ginger', levels: {} };
    for (const quality of ['hero', 'high', 'medium', 'low']) {
      const q = new URLSearchParams({ ui: '0', freeze: '1', bg: 'white', dpr: '2', w: '384', h: '240', framing: 'default', coat: 'ginger', pose: 'walkToward', quality });
      const page = await browser.newPage(`${VIEWER}?${q}`, { width: 384, height: 240, dpr: 1 });
      try {
        await page.waitFor('window.viewer && window.viewer.ready', { timeout: 60000 });
        const r = await page.eval(`(async () => {
          const v = window.viewer, V = v.view, gl = V.gl;
          const frame = () => new Promise((r) => requestAnimationFrame(r));
          for (let i = 0; i < 5; i++) { v.render(); gl.finish(); }
          const cpu = [];
          const px = new Uint8Array(4);
          for (let i = 0; i < 20; i++) { const t0 = performance.now(); v.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); cpu.push(performance.now() - t0); await frame(); }
          const sub = [];
          for (let i = 0; i < 20; i++) { const t0 = performance.now(); v.render(); sub.push(performance.now() - t0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); await frame(); }
          let t0 = performance.now();
          for (let i = 0; i < 30; i++) v.render();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const throughput = (performance.now() - t0) / 30;
          V.gpuTimer(true);
          const gpu = [];
          for (let i = 0; i < 120 && gpu.length < 40; i++) { v.render(); await frame(); const s = V.stats(); if (s.gpuMs != null) gpu.push(s.gpuMs); }
          V.gpuTimer(false);
          const med = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? +b[b.length >> 1].toFixed(3) : null; };
          const s = V.stats();
          return { gpuMsMedian: med(gpu), gpuMsMin: gpu.length ? +Math.min(...gpu).toFixed(3) : null, gpuSamples: gpu.length, cpuMsMedian_submit: med(sub), wallMsMedian_renderPlusSync: med(cpu), throughputMsPerFrame: +throughput.toFixed(3), strands: s.strands, triangles: s.triangles, dpr: s.dpr };
        })()`);
        res.levels[quality] = r;
      } finally { await page.close(); }
    }
    res.note = 'gpuMs from EXT_disjoint_timer_query_webgl2 (median and min of up to 40 frames; min is the least disturbed by other GPU work); cpuMsMedian_submit = JS time inside render() (CPU cost); wallMsMedian_renderPlusSync = render() + 1px readPixels sync (CPU + GPU + sync overhead); throughputMsPerFrame = 30 back-to-back render() calls + one sync, divided by 30 (GPU-bound frame cost)';
    writeFileSync(path.join(OUT, 'timings.json'), JSON.stringify(res, null, 2));
    console.log(JSON.stringify(res.levels));
  }
} finally {
  await browser.close();
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`[look-shots] wrote ${readdirSync(OUT).join(', ')}`);
void existsSync; void renameSync;
