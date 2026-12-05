#!/usr/bin/env node
// tools/shots-model.mjs — [model] contact sheets of the kitten model for visual review.
//
// Usage: node tools/shots-model.mjs --round=N [--only=coats,views,face,poses,page,clay] [--perf] [--dispose]
// Writes artifacts/model/round-N/*.png plus contact sheets (contact-*.png) and report.json
// (page errors, GL errors, stats). --perf measures frame time per quality; --dispose checks that dispose() frees
// every GL object and that context loss/restore works.
import { launch, fileUrl } from './chrome.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));
const ROUND = ARGS.round || 'dev';
const OUT = path.join(ROOT, 'artifacts/model', `round-${ROUND}`);
mkdirSync(OUT, { recursive: true });
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null;
const want = (k) => !ONLY || ONLY.has(k);
const VIEWER = fileUrl(path.join(ROOT, 'demo/viewer.html'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { round: ROUND, shots: [], problems: [] };

const COATS = ['ginger', 'brown-tabby', 'silver-tabby', 'black', 'white', 'tuxedo', 'calico', 'siamese'];
const POSES = ['stand', 'sit', 'crouch', 'loaf', 'walkToward', 'sideWalk', 'lookUp', 'headTurn', 'mouthOpen', 'eyesClosed', 'pawLift', 'tailUp', 'dangle'];

async function shot(browser, name, params, { width = 900, height = 640, dpr = 1, group = 'misc' } = {}) {
  const q = new URLSearchParams({ ui: '0', freeze: '1', ...params });
  const page = await browser.newPage(`${VIEWER}?${q}`, { width, height, dpr });
  try {
    await page.waitFor('window.viewer && window.viewer.ready', { timeout: 15000 });
    const info = await page.eval(`(() => { const v = window.viewer; v.render(); const gl = v.view.gl; return { ...v.info(), glError: gl.getError() }; })()`);
    await sleep(250);
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot(file);
    const errs = [...page.errors, ...page.console.filter((c) => c.type === 'error' || c.type === 'warning')];
    if (errs.length || info.glError) report.problems.push({ name, errs: errs.map((e) => e.text), glError: info.glError });
    report.shots.push({ name, group, file: path.relative(ROOT, file), params, info });
    return file;
  } finally {
    await page.close();
  }
}

/** Compose a contact sheet: grid of images with captions, rendered by Chrome itself. */
async function contact(browser, name, items, cols = 4, cell = 300) {
  if (!items.length) return;
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#e9e7e3;font:12px system-ui,sans-serif;color:#333}
    .g{display:grid;grid-template-columns:repeat(${cols},${cell}px);gap:6px;padding:6px}
    figure{margin:0;background:#fff;border-radius:6px;overflow:hidden}
    img{width:${cell}px;height:auto;display:block}
    figcaption{padding:3px 6px}
  </style><div class="g">${items.map((it) => `<figure><img src="${fileUrl(it.file)}"><figcaption>${it.caption}</figcaption></figure>`).join('')}</div>`;
  const tmp = path.join(OUT, `${name}.html`);
  writeFileSync(tmp, html);
  const rows = Math.ceil(items.length / cols);
  const page = await browser.newPage(fileUrl(tmp), { width: cols * (cell + 6) + 6, height: rows * (cell * 0.75 + 30) + 12, dpr: 1 });
  try {
    await sleep(400);
    const h = await page.eval('document.body.scrollHeight');
    await page.setViewport({ width: cols * (cell + 6) + 6, height: h, dpr: 1 });
    await sleep(200);
    await page.screenshot(path.join(OUT, `${name}.png`));
  } finally { await page.close(); }
}

async function main() {
  const browser = await launch();
  try {
    const sheets = {};
    const add = (sheet, file, caption) => { (sheets[sheet] = sheets[sheet] || []).push({ file, caption }); };
    if (want('coats')) {
      for (const coat of COATS) add('contact-coats', await shot(browser, `coat-${coat}`, { coat, pose: 'sit', yaw: 32, pitch: 9, dist: 74, target: '0,12,0' }, { group: 'coats' }), coat);
    }
    if (want('views')) {
      const views = { front: { yaw: 0, pitch: 6 }, side: { yaw: 90, pitch: 4 }, back: { yaw: 180, pitch: 10 }, top: { yaw: 20, pitch: 78, dist: 90 }, threequarter: { yaw: 35, pitch: 10 } };
      for (const [n, v] of Object.entries(views)) add('contact-views', await shot(browser, `view-${n}`, { coat: 'ginger', pose: 'stand', dist: 82, target: '0,10,-3', ...v }, { group: 'views' }), n);
    }
    if (want('clay')) {
      const views = { front: { yaw: 0, pitch: 6 }, side: { yaw: 90, pitch: 4 }, threequarter: { yaw: 35, pitch: 12 }, top: { yaw: 0, pitch: 80, dist: 90 } };
      for (const [n, v] of Object.entries(views)) add('contact-clay', await shot(browser, `clay-${n}`, { coat: 'ginger', pose: 'stand', debug: 1, dist: 82, target: '0,10,-3', ...v }, { group: 'clay' }), `clay ${n}`);
      for (const p of ['sit', 'loaf', 'dangle', 'crouch']) add('contact-clay', await shot(browser, `clay-${p}`, { coat: 'ginger', pose: p, debug: 1, yaw: 55, pitch: 8, dist: 80, target: '0,10,-2' }, { group: 'clay' }), `clay ${p}`);
      add('contact-clay', await shot(browser, 'clay-face', { coat: 'ginger', pose: 'stand', debug: 1, yaw: 18, pitch: 4, dist: 22, target: '0,15.4,11.5' }, { dpr: 2, width: 700, height: 560, group: 'clay' }), 'clay face');
      add('contact-clay', await shot(browser, 'clay-face-side', { coat: 'ginger', pose: 'stand', debug: 1, yaw: 90, pitch: 2, dist: 24, target: '0,15.4,11.5' }, { dpr: 2, width: 700, height: 560, group: 'clay' }), 'clay face side');
    }
    if (want('face')) {
      add('contact-face', await shot(browser, 'face-front', { coat: 'ginger', pose: 'stand', yaw: 0, pitch: 4, dist: 24, target: '0,15.6,11.5' }, { dpr: 2, width: 700, height: 560, group: 'face' }), 'face front');
      add('contact-face', await shot(browser, 'face-34', { coat: 'ginger', pose: 'stand', yaw: 32, pitch: 6, dist: 24, target: '0,15.6,11.5' }, { dpr: 2, width: 700, height: 560, group: 'face' }), 'face 3/4');
      add('contact-face', await shot(browser, 'face-side', { coat: 'ginger', pose: 'stand', yaw: 90, pitch: 3, dist: 26, target: '0,15.4,11' }, { dpr: 2, width: 700, height: 560, group: 'face' }), 'face profile');
      add('contact-face', await shot(browser, 'eye-closeup', { coat: 'ginger', pose: 'stand', yaw: 22, pitch: 2, dist: 9, target: '1.4,15.85,13' }, { dpr: 2, width: 700, height: 500, group: 'face' }), 'eye');
      add('contact-face', await shot(browser, 'face-mouth', { coat: 'ginger', pose: 'mouthOpen', yaw: 20, pitch: -2, dist: 24, target: '0,15.4,11.5' }, { dpr: 2, width: 700, height: 560, group: 'face' }), 'mouth open');
      add('contact-face', await shot(browser, 'face-closed', { coat: 'ginger', pose: 'eyesClosed', yaw: 15, pitch: 4, dist: 24, target: '0,15.4,11.5' }, { dpr: 2, width: 700, height: 560, group: 'face' }), 'eyes closed');
      for (const coat of ['black', 'white', 'siamese', 'brown-tabby']) {
        add('contact-face', await shot(browser, `face-${coat}`, { coat, pose: 'stand', yaw: 14, pitch: 4, dist: 24, target: '0,15.6,11.5' }, { dpr: 2, width: 700, height: 560, group: 'face' }), `face ${coat}`);
      }
    }
    if (want('poses')) {
      for (const p of POSES) {
        const lift = p === 'dangle' ? '0,20,-4' : '0,9,-2';
        add('contact-poses', await shot(browser, `pose-${p}`, { coat: 'ginger', pose: p, yaw: 48, pitch: 9, dist: p === 'dangle' ? 125 : 80, target: lift }, { group: 'poses' }), p);
      }
      add('contact-poses', await shot(browser, 'pose-sit-side', { coat: 'ginger', pose: 'sit', yaw: 90, pitch: 5, dist: 70, target: '0,10,-1' }, { group: 'poses' }), 'sit side');
      add('contact-poses', await shot(browser, 'pose-dangle-front', { coat: 'ginger', pose: 'dangle', yaw: 10, pitch: 5, dist: 115, target: '0,17,-1' }, { group: 'poses' }), 'dangle front');
      add('contact-poses', await shot(browser, 'pose-loaf-front', { coat: 'ginger', pose: 'loaf', yaw: 15, pitch: 10, dist: 62, target: '0,7,-1' }, { group: 'poses' }), 'loaf front');
      add('contact-poses', await shot(browser, 'pose-crouch-side', { coat: 'ginger', pose: 'crouch', yaw: 90, pitch: 6, dist: 70, target: '0,7,-1' }, { group: 'poses' }), 'crouch side');
    }
    if (want('joints')) {
      // deformation close-ups in clay (no fur hiding problems) and with fur
      const J = [
        ['sit-hip', 'sit', { yaw: 75, pitch: 10, dist: 34, target: '2.5,4.5,-3' }],
        ['sit-shoulder', 'sit', { yaw: 60, pitch: 8, dist: 34, target: '2,9,2' }],
        ['sit-back', 'sit', { yaw: 150, pitch: 20, dist: 40, target: '0,8,-3' }],
        ['crouch-elbow', 'crouch', { yaw: 70, pitch: 10, dist: 34, target: '2,4,3' }],
        ['loaf-front', 'loaf', { yaw: 35, pitch: 18, dist: 36, target: '0,4,3' }],
        ['dangle-shoulder', 'dangle', { yaw: 50, pitch: 4, dist: 40, target: '0,27,-5' }],
        ['dangle-hip', 'dangle', { yaw: 130, pitch: 4, dist: 40, target: '0,16,-6' }],
        ['head-neck-turn', 'headTurn', { yaw: 60, pitch: 6, dist: 30, target: '0,13.5,7' }],
        ['tail-base-up', 'tailUp', { yaw: 120, pitch: 8, dist: 36, target: '0,13,-9' }],
        ['paw-mouth', 'pawLift', { yaw: 40, pitch: 4, dist: 34, target: '-1,14,6' }],
      ];
      for (const [n, pose, cam] of J) {
        add('contact-joints', await shot(browser, `joint-${n}-clay`, { coat: 'ginger', pose, debug: 1, ...cam }, { group: 'joints' }), `${n} clay`);
        add('contact-joints', await shot(browser, `joint-${n}`, { coat: 'ginger', pose, ...cam }, { group: 'joints' }), n);
      }
    }
    if (want('page')) {
      // actual on-page size: 384x240 css canvas at dpr 2 on a page, default framing (SPEC §3.2)
      for (const [bg, label] of [['article', 'white page'], ['dark-article', 'dark page']]) {
        for (const pose of ['sit', 'stand', 'loaf']) {
          const f = await shot(browser, `page-${bg}-${pose}`, { coat: 'ginger', pose, bg, framing: 'default', w: 384, h: 240, x: 420, y: 330 }, { width: 960, height: 570, dpr: 2, group: 'page' });
          add('contact-page', f, `${label} ${pose}`);
        }
      }
      for (const coat of ['black', 'white', 'tuxedo', 'calico']) {
        add('contact-page', await shot(browser, `page-dark-${coat}`, { coat, pose: 'sit', bg: 'dark-article', framing: 'default', w: 384, h: 240, x: 420, y: 330 }, { width: 960, height: 570, dpr: 2, group: 'page' }), `dark page ${coat}`);
      }
    }
    for (const [n, items] of Object.entries(sheets)) await contact(browser, n, items, n === 'contact-page' ? 3 : 4, n === 'contact-page' ? 420 : 300);

    if (ARGS.perf) report.perf = await perf(browser);
    if (ARGS.dispose) report.lifecycle = await lifecycle(browser);
  } finally {
    await browser.close();
  }
  writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ out: path.relative(ROOT, OUT), shots: report.shots.length, problems: report.problems, perf: report.perf, lifecycle: report.lifecycle }, null, 2));
}

/**
 * Frame time per quality at the medium on-page size (384x240 css canvas, page dpr 2, default framing, sit pose).
 * GPU time is estimated as (frame + readPixels sync) - (clear + readPixels sync), after a sustained warm-up so the
 * GPU clock has ramped; the EXT_disjoint_timer_query_webgl2 median is reported too (on ANGLE/Metal it reads high).
 * JS time = setPose (FK + skin palette + dual quaternions) + render() submission.
 */
async function perf(browser) {
  const results = {};
  for (const quality of ['high', 'medium', 'low']) {
    const page = await browser.newPage(`${VIEWER}?${new URLSearchParams({ ui: '0', freeze: '1', coat: 'ginger', pose: 'sit', framing: 'default', w: 384, h: 240, bg: 'article', quality })}`, { width: 960, height: 600, dpr: 2 });
    try {
      await page.waitFor('window.viewer && window.viewer.ready', { timeout: 15000 });
      results[quality] = await page.eval(`(async () => {
        const v = window.viewer.view, gl = v.gl, pose = window.viewer.pose;
        const px = new Uint8Array(4);
        const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const frame = () => { v.setPose(pose); v.render(); };
        const clear = () => { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); };
        const batch = (n, fn) => { const t0 = performance.now(); for (let i = 0; i < n; i++) { fn(); sync(); } return (performance.now() - t0) / n; };
        const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
        const warm = performance.now(); while (performance.now() - warm < 1200) { frame(); sync(); }
        const f = [], c = [];
        for (let k = 0; k < 7; k++) { f.push(batch(40, frame)); c.push(batch(40, clear)); }
        // JS per frame (no GPU sync)
        let t0 = performance.now(); for (let i = 0; i < 3000; i++) v.setPose(pose); const setPoseMs = (performance.now() - t0) / 3000;
        t0 = performance.now(); for (let i = 0; i < 300; i++) v.render(); const renderSubmitMs = (performance.now() - t0) / 300;
        sync();
        // timer query
        v.gpuTimer(true);
        const g = [];
        for (let i = 0; i < 60; i++) { frame(); await new Promise((r) => requestAnimationFrame(r)); if (v.timer.last != null) g.push(v.timer.last); }
        v.gpuTimer(false);
        return { stats: v.stats(), canvas: [v.canvas.width, v.canvas.height], estGpuMs: +(med(f) - med(c)).toFixed(3),
          frameWithSyncMs: +med(f).toFixed(3), syncOverheadMs: +med(c).toFixed(3), timerQueryMedianMs: g.length ? +med(g.slice(10)).toFixed(3) : null,
          jsSetPoseMs: +setPoseMs.toFixed(4), jsRenderSubmitMs: +renderSubmitMs.toFixed(4) };
      })()`, { timeout: 90000 });
    } finally { await page.close(); }
  }
  return results;
}

/** dispose() frees every GL object; context loss → restore rebuilds and renders again. */
async function lifecycle(browser) {
  const page = await browser.newPage(`${VIEWER}?${new URLSearchParams({ ui: '0', freeze: '1', coat: 'ginger', pose: 'sit' })}`, { width: 800, height: 600, dpr: 1 });
  try {
    await page.waitFor('window.viewer && window.viewer.ready', { timeout: 15000 });
    return await page.eval(`(async () => {
      const out = {};
      // instrument WebGL2 object creation/deletion on a fresh canvas
      const P = WebGL2RenderingContext.prototype;
      const kinds = ['Buffer', 'Texture', 'Program', 'Shader', 'VertexArray', 'Query', 'Framebuffer', 'Renderbuffer'];
      const live = {};
      const orig = {};
      for (const k of kinds) {
        live[k] = 0;
        orig['c' + k] = P['create' + k]; orig['d' + k] = P['delete' + k];
        P['create' + k] = function (...a) { const o = orig['c' + k].apply(this, a); if (o) live[k]++; return o; };
        P['delete' + k] = function (o) { if (o) live[k]--; return orig['d' + k].call(this, o); };
      }
      const MK = window.MochiKitten;
      const c = document.createElement('canvas');
      c.style.cssText = 'position:absolute;left:0;top:0;width:384px;height:240px';
      document.body.appendChild(c);
      const v = MK.KittenView.create(c, { coat: 'calico', quality: 'medium' });
      v.resize(384, 240, 2);
      const pose = MK.Skeleton.createPose();
      v.setPose(pose); v.render();
      out.liveAfterCreate = { ...live };
      out.trackerAfterCreate = v.liveObjects();
      out.stats = v.stats();
      out.project = v.project([0, 0, 0]);
      out.projectExpected = [192, 240 * 21 / 25];
      const p10 = v.project([0, 10, 0]);
      out.cmPerPxCheck = { pxFor10cm: p10[1] - out.project[1], expected: -10 * 240 / 25 };
      const head = v.boneWorld('head'); const hp = v.project(head);
      out.hitHead = v.hitTest(hp[0], hp[1] - 8);
      const back = v.project([0, 13.2, -2]);
      out.hitBack = v.hitTest(back[0], back[1]);
      const tailP = v.project(v.boneWorld('tail6'));
      out.hitTailFromFront = v.hitTest(tailP[0], tailP[1]);   // hidden behind the body when facing the viewer
      out.hitEmpty = v.hitTest(5, 5);
      // facing screen-right (yaw +pi/2): the back, tail and legs are visible
      const side = MK.Skeleton.createPose();
      MK.Skeleton.setEuler(side, MK.Skeleton.get().index.root, 0, Math.PI / 2, 0);
      v.setPose(side);
      const at = (p) => { const s = v.project(p); return v.hitTest(s[0], s[1]); };
      const W = (n) => v.boneWorld(n);
      out.sideHits = {
        back: at([W('spine2')[0], 13.0, W('spine2')[2]]),
        belly: at([W('spine2')[0], 7.4, W('spine2')[2]]),
        tail: at(W('tail5')),
        head: at(W('head')),
        frontLeg: at(W('forearmR')),
        hindLeg: at(W('shinR')),
      };
      v.setPose(pose);
      out.supported = MK.KittenView.supported();
      let code = null;
      try { const bad = { getContext: () => null, addEventListener() {}, removeEventListener() {} }; MK.KittenView.create(bad, {}); } catch (e) { code = e.code; }
      out.noWebgl2Code = code;
      // context loss / restore
      let lostN = 0, restoredN = 0;
      v.onContextLost(() => lostN++);
      v.onContextRestored(() => restoredN++);
      const ext = v.gl.getExtension('WEBGL_lose_context');
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 100));
      v.render();   // must be a silent no-op
      ext.restoreContext();
      await new Promise((r) => setTimeout(r, 300));
      v.setPose(pose); v.render();
      out.lostCallbacks = lostN; out.restoredCallbacks = restoredN;
      out.glErrorAfterRestore = v.gl.getError();
      out.trackerAfterRestore = v.liveObjects();
      // pixels present after restore?
      const px = new Uint8Array(4);
      v.gl.readPixels(Math.round(c.width / 2), Math.round(c.height * 0.55), 1, 1, v.gl.RGBA, v.gl.UNSIGNED_BYTE, px);
      out.centerPixelAfterRestore = Array.from(px);
      for (const k of kinds) live[k] = 0;   // count only objects created after the restore
      // re-create to count objects from a clean state, then dispose
      const c2 = document.createElement('canvas');
      document.body.appendChild(c2);
      const v2 = MK.KittenView.create(c2, { coat: 'ginger', quality: 'low' });
      v2.resize(384, 240, 1); v2.setPose(pose); v2.gpuTimer(true); v2.render(); v2.render();
      const before = { ...live };
      v2.dispose();
      out.v2LiveBeforeDispose = before;
      out.v2LiveAfterDispose = { ...live };
      out.v2ContextLost = v2.gl.isContextLost();
      v.dispose();
      for (const k of kinds) { P['create' + k] = orig['c' + k]; P['delete' + k] = orig['d' + k]; }
      return out;
    })()`, { timeout: 30000 });
  } finally { await page.close(); }
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
