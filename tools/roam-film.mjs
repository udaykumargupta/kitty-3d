#!/usr/bin/env node
// tools/roam-film.mjs — page-size recordings of "Walk all over the page" (ROAM-DESIGN 5.4), dev only.
// The real App on demo/playground.html (pagewalk=1) in headless Chrome for Testing, on the App's manual clock with a
// seeded brain and the synthetic pointer (MK.debug), so the same command gives the same frames every run.
//
// Segments (filmed in this order, one continuous simulation):
//   roam        fast-forward to just before the first page roam leaves home ('out', 25-35 s after the walk-in; a debug
//               start if it has not come by 40 s), then film --secs (default 25) of roaming
//   click-home  click the roaming kitten (synthetic click on the body); film until it sits at home (+1.5 s, cap 15 s)
//   drop-mid    debug start roam, 3 s, pick it up, carry it to the middle of the page, drop; film 5 s after the drop
//   drop-band   from roaming, carry it into the bottom band, drop; film until it sits (+1.5 s, cap 8 s)
//
// Output (artifacts/roam/film/): <name>-<segment>.mp4 (full viewport at device px, <= 2560 wide), <name>-<segment>-sheet.png (full page
// thumbnails, 1 per --sheetEvery s, 5 per row, 1600 px wide), <name>-<segment>-crops.png (css 300x220 crops around the
// kitten every --cropEvery s, 6 per row), <name>-log.json (per frame: t, phase, label, root page px, camera t, anim state)
// and stdout: where the kitten went (box thirds / halves, 3x3 cells, min/max page x/y of the root, time on camera t=1).
//
//   node tools/roam-film.mjs [--secs=25] [--fps=30] [--seed=7] [--x=0.6] [--dpr=1] [--vw=1280] [--vh=800] [--dark]
//                            [--only=roam,click-home,drop-mid,drop-band] [--box] [--labels=0] [--name=…] [--keep]
//   --box      draw the roam box / drop band / root trail (playground box=1) into the film
//   --labels=0 no phase label in the top-left corner
//   --keep     keep the PNG frames (artifacts/roam/film/_frames/<name>-<segment>/)
import { mkdirSync, existsSync, writeFileSync, renameSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const secs = +(A.secs || 25), fps = +(A.fps || 30), seed = +(A.seed || 7), homeFrac = +(A.x || 0.6);
const dpr = +(A.dpr || 1), vw = +(A.vw || 1280), vh = +(A.vh || 800);
const dark = !!A.dark, labels = A.labels !== '0', box = !!A.box, keep = !!A.keep;
const sheetEvery = +(A.sheetEvery || 1), cropEvery = +(A.cropEvery || 0.5);
const SEGS = ['roam', 'click-home', 'drop-mid', 'drop-band'];
const only = typeof A.only === 'string' ? new Set(A.only.split(',')) : new Set(SEGS);
const name = A.name || `roam-s${seed}-dpr${dpr}${dark ? '-dark' : ''}`;
const OUT = path.join(ROOT, 'artifacts/roam/film');
const FRAMES = path.join(OUT, '_frames');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const CROP_W = 300, CROP_H = 220;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(FRAMES, { recursive: true });

/** fresh frame folder: an old one is moved aside (never deleted recursively) */
function freshDir(dir) {
  if (existsSync(dir)) {
    const old = path.join(OUT, '_old');
    mkdirSync(old, { recursive: true });
    renameSync(dir, path.join(old, `${path.basename(dir)}.${Date.now()}`));
  }
  mkdirSync(path.join(dir, 'crop'), { recursive: true });
  return dir;
}

const url = `${fileUrl(path.join(ROOT, 'demo/playground.html'))}?panel=0&footer=0&freeze=1&pagewalk=1&seed=${seed}&x=${homeFrac}&size=medium&quality=medium${dark ? '&dark=1' : ''}${box ? '&box=1' : ''}`;
const D = 'MochiKitten.debug';

// in-page helpers (main world: the playground loads the App as classic scripts)
const HELPERS = `(() => {
  const MK = MochiKitten, D = MK.debug, a = D.anim;
  const F = window.__film = {};
  F.pg = () => { try { return D.page(); } catch (e) { return null; } };
  F.canvas = () => ({ x: D.overlay.left, y: D.overlay.top, w: D.info().canvas.width, h: D.info().canvas.height });
  F.bone = (n) => { const c = F.canvas(), q = D.view.project(D.view.boneWorld(n)); return { x: c.x + q[0], y: c.y + q[1] }; };
  F.atHome = () => { const P = F.pg(), R = (a.debug && a.debug.R) || {}; return D.brain.behaviour !== 'page' && (!P || P.t === 0) && a.state === 'sit' && !a.busy && Math.abs(R.z || 0) < 1e-6; };
  let lab = null;
  if (${labels ? 'true' : 'false'}) {
    lab = document.createElement('div');
    lab.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483646;font:12px/1.3 ui-monospace,Menlo,monospace;background:rgba(0,0,0,.55);color:#fff;padding:3px 7px;border-radius:4px;pointer-events:none;white-space:pre';
    document.body.appendChild(lab);
  }
  F.frame = (dt, seg) => {
    D.clock.step(dt, { fps: 60 });
    const P = F.pg(), R = (a.debug && a.debug.R) || {};
    const o = { t: +D.clock.t.toFixed(3), seg, ph: P ? P.phase || '-' : 'n/a', lb: D.brain.label, beh: D.brain.behaviour, st: a.state,
      cam: P ? +(+P.t).toFixed(3) : null, root: P && P.root ? [+P.root[0].toFixed(1), +P.root[1].toFixed(1)] : null,
      box: P && P.box ? P.box : null, band: P ? P.bandTop : null, zone: P ? P.lastZone : null,
      z: +(R.z || 0).toFixed(2), yaw: +((R.yaw || 0) * 57.2958).toFixed(1), v: +(Math.abs(R.speed || 0)).toFixed(2) };
    if (lab) lab.textContent = seg + '  t ' + o.t.toFixed(2) + ' s  ' + o.beh + '/' + o.ph + '  ' + o.lb + '  ' + o.st + '  cam ' + (o.cam == null ? '-' : o.cam.toFixed(2)) + '  v ' + o.v.toFixed(1) + ' cm/s';
    return o;
  };
  return true;
})()`;

const b = await launch({});
const log = [];
const made = [];
let wired = null;
try {
  const p = await b.newPage(url, { width: vw, height: vh, dpr });
  await p.waitFor('window.PG && window.PG.handle', { timeout: 20000 });
  await p.eval(`${D}.clock.step(0.5)`);
  await sleep(600);   // the 0.4 s CSS fade-in runs on the real clock
  wired = await p.eval(`(() => { const m = []; const D = ${D};
    if (typeof D.page !== 'function') m.push('MK.debug.page()'); if (!D.anim.supports('roamPage')) m.push("supports('roamPage')");
    if (typeof D.view.setPageCamera !== 'function') m.push('view.setPageCamera'); return m; })()`);
  if (wired.length) {
    console.error(`page roaming not wired yet: ${wired.join(', ')} — nothing to film`);
    process.exitCode = 2;
  } else {
    await p.eval(HELPERS);
    // home after the walk-in
    await p.eval(`(() => { for (let i = 0; i < 60 * 20 && !(${D}.brain.behaviour === 'home' && !${D}.anim.busy); i++) ${D}.clock.step(1 / 60, { render: 'none' }); return true; })()`);

    let seg = null, frames = 0, dir = null, nCrop = 0;
    const sheetK = Math.max(1, Math.round(sheetEvery * fps)), cropK = Math.max(1, Math.round(cropEvery * fps));
    const begin = (s) => { seg = s; frames = 0; nCrop = 0; dir = freshDir(path.join(FRAMES, `${name}-${s}`)); };
    const shoot = async () => {
      const o = await p.eval(`window.__film.frame(${1 / fps}, ${JSON.stringify(seg)})`);
      log.push(o);
      await p.screenshot(path.join(dir, `f${String(frames).padStart(4, '0')}.png`));
      if (frames % cropK === 0 && o.root) {
        const cx = Math.max(0, Math.min(vw - CROP_W, Math.round(o.root[0] - CROP_W / 2)));
        const cy = Math.max(0, Math.min(vh - CROP_H, Math.round(o.root[1] - CROP_H * 0.8)));
        await p.screenshot(path.join(dir, 'crop', `c${String(nCrop++).padStart(3, '0')}.png`), { clip: { x: cx, y: cy, width: CROP_W, height: CROP_H } });
      }
      frames++;
      return o;
    };
    const HOME = (x) => !!x && x.beh !== 'page' && x.beh !== 'carry' && x.st === 'sit' && x.cam === 0;
    const film = async (maxS, until) => { let o = null; for (let i = 0; i < Math.round(maxS * fps); i++) { o = await shoot(); if (until && until(o)) break; } return o; };
    const finish = () => {
      if (!existsSync(FFMPEG) || !frames) return;
      const base = path.join(OUT, `${name}-${seg}`);
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%04d.png'), '-vf', `scale=${Math.min(2560, vw * dpr)}:-2`, '-pix_fmt', 'yuv420p', `${base}.mp4`]);
      const nSheet = Math.ceil(frames / sheetK), rows = Math.ceil(nSheet / 5);
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%04d.png'), '-vf', `select='not(mod(n\\,${sheetK}))',scale=318:-2,tile=5x${rows}:padding=2:color=gray`, '-frames:v', '1', '-fps_mode', 'passthrough', `${base}-sheet.png`]);
      if (nCrop) {
        const cols = 6, crows = Math.ceil(nCrop / cols);
        execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(dir, 'crop', 'c%03d.png'), '-vf', `scale=264:-2,tile=${cols}x${crows}:padding=2:color=gray`, '-frames:v', '1', `${base}-crops.png`]);
      }
      made.push(`${base}.mp4`, `${base}-sheet.png`, ...(nCrop ? [`${base}-crops.png`] : []));
      if (!keep) {
        for (const sub of ['crop', '.']) { const d = path.join(dir, sub); for (const f of readdirSync(d)) if (f.endsWith('.png')) unlinkSync(path.join(d, f)); }
        try { rmdirSync(path.join(dir, 'crop')); rmdirSync(dir); } catch (_) { /* not empty: keep */ }
      }
    };

    // --- roam: fast-forward to just before 'out', then film
    const ff = await p.eval(`(() => { const D = ${D}, F = window.__film, buf = [];
      for (let i = 0; i < 60 * 40; i++) { const P = F.pg(); if (P && P.phase === 'out') return { out: true, t: D.clock.t }; D.clock.step(1 / 60, { render: 'none' }); }
      return { out: false, t: D.clock.t }; })()`);
    if (!ff.out) await p.eval(`${D}.brain.request('page', { mode: 'start' })`);
    if (only.has('roam')) { begin('roam'); await film(secs); finish(); }
    else await p.eval(`(() => { for (let i = 0; i < ${Math.round(secs * 60)}; i++) ${D}.clock.step(1 / 60, { render: 'none' }); return true; })()`);

    // --- click-home
    if (only.has('click-home')) {
      begin('click-home');
      await film(0.5);
      const tc = await p.eval(`(() => { const b = window.__film.bone('chest'); ${D}.hover(b.x, b.y); ${D}.clock.step(1 / 60); ${D}.click(b.x, b.y); ${D}.leave(); return ${D}.clock.t; })()`);
      const o = await film(15, HOME);
      await film(1.5);
      console.log(`click-home: ${HOME(o) ? 'sitting at home' : 'NOT home'} ${(o.t - tc).toFixed(2)} s after the click (target <= 12 s)`);
      finish();
    }

    // carry helper: synthetic press on the body, drag to (x, y) in n frames, hold, release
    const carry = async (to, filmIt) => {
      await p.eval(`(() => { const b = window.__film.bone('chest'); window.__film.from = b; ${D}.hover(b.x, b.y); ${D}.clock.step(1 / 60); ${D}.press(b.x, b.y); return true; })()`);
      const n = Math.round(0.8 * fps);
      for (let k = 1; k <= n; k++) {
        await p.eval(`(() => { const f = window.__film.from; ${D}.hover(f.x + (${to.x} - f.x) * ${k / n}, f.y + (${to.y} - f.y) * ${k / n}); return true; })()`);
        if (filmIt) await shoot(); else await p.eval(`window.__film.frame(${1 / fps}, 'carry')`);
      }
      if (filmIt) await film(0.4); else await p.eval(`(() => { for (let i = 0; i < 12; i++) window.__film.frame(${1 / fps}, 'carry'); return true; })()`);
      await p.eval(`(() => { ${D}.release(${to.x}, ${to.y}); ${D}.leave(); return true; })()`);
    };

    // --- drop-mid
    if (only.has('drop-mid') || only.has('drop-band')) {
      await p.eval(`${D}.brain.request('page', { mode: 'start' })`);
      await p.eval(`(() => { for (let i = 0; i < 60 * 8; i++) { const P = window.__film.pg(); if (P && P.phase === 'walk' && P.t >= 0.999) break; ${D}.clock.step(1 / 60, { render: 'none' }); } return true; })()`);
    }
    if (only.has('drop-mid')) {
      begin('drop-mid');
      await film(3);
      const P = await p.eval('window.__film.pg()');
      await carry({ x: Math.round((P.box.l + P.box.r) / 2), y: Math.round(P.box.t + (P.box.b - P.box.t) * 0.42) }, true);
      const o = await film(5);
      console.log(`drop-mid: zone ${o.zone}, phase ${o.ph}, root ${o.root}`);
      finish();
    }
    if (only.has('drop-band')) {
      begin('drop-band');
      await film(2);
      const P = await p.eval('window.__film.pg()');
      await carry({ x: Math.round(Math.min(vw - 220, Math.max(220, P.root[0] + 160))), y: vh - 70 }, true);
      const o = await film(8, HOME);
      await film(1.5);
      console.log(`drop-band: zone ${o.zone}, ${HOME(o) ? 'sitting at home (home life)' : `NOT home (${o.beh}/${o.st})`} at t ${o.t.toFixed(2)} s`);
      finish();
    }
  }
} finally {
  await b.close();
}

if (!wired || wired.length) process.exit(process.exitCode || 2);

// --- where the kitten went (roam segment; every segment's frames with phase walk/pause/out/home also listed)
function where(frames) {
  const f = frames.filter((x) => x.root && x.box && x.ph !== 'n/a');
  if (!f.length) return null;
  const B = f[f.length - 1].box;
  const cells = {}, cell9 = {};
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, t1 = 0;
  for (const x of f) {
    const [px, py] = x.root;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    if (x.cam >= 0.999) t1++;
    const fx = (px - x.box.l) / Math.max(1, x.box.r - x.box.l), fy = (py - x.box.t) / Math.max(1, x.box.b - x.box.t);
    if (fy < -0.02 || fy > 1.02) continue;
    const row = fy < 1 / 3 ? 'top' : fy < 2 / 3 ? 'middle' : 'bottom', side = fx < 0.5 ? 'left' : 'right', col = fx < 1 / 3 ? 'L' : fx < 2 / 3 ? 'C' : 'R';
    cells[row] = (cells[row] || 0) + 1; cells[side] = (cells[side] || 0) + 1;
    cell9[`${row[0].toUpperCase()}${col}`] = (cell9[`${row[0].toUpperCase()}${col}`] || 0) + 1;
  }
  const pct = (n) => `${Math.round((100 * (n || 0)) / f.length)}%`;
  const phases = f.reduce((m, x) => { m[x.ph] = (m[x.ph] || 0) + 1; return m; }, {});
  return {
    frames: f.length, box: B,
    thirds: { top: pct(cells.top), middle: pct(cells.middle), bottom: pct(cells.bottom) },
    halves: { left: pct(cells.left), right: pct(cells.right) },
    cells9: Object.fromEntries(['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'].map((k) => [k, pct(cell9[k])])),
    rootPx: { minX: +minX.toFixed(1), maxX: +maxX.toFixed(1), minY: +minY.toFixed(1), maxY: +maxY.toFixed(1) },
    camT1: pct(t1),
    phases: Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, pct(v)])),
    speedMedian: (() => { const s = f.map((x) => x.v).sort((a, b) => a - b); return s[s.length >> 1]; })(),
  };
}
const report = {};
for (const s of SEGS) { const fr = log.filter((x) => x.seg === s); if (fr.length) report[s] = where(fr); }
writeFileSync(path.join(OUT, `${name}-log.json`), JSON.stringify({ url, seed, fps, dpr, vw, vh, secs, report, frames: log }, null, 1));
console.log(`\n${name} — where the kitten went (root floor point, page px; box thirds/halves = share of frames):`);
for (const [k, v] of Object.entries(report)) {
  if (!v) { console.log(`  ${k.padEnd(10)} -`); continue; }
  console.log(`  ${k.padEnd(10)} thirds T/M/B ${v.thirds.top}/${v.thirds.middle}/${v.thirds.bottom}  halves L/R ${v.halves.left}/${v.halves.right}  `
    + `x ${v.rootPx.minX}-${v.rootPx.maxX}  y ${v.rootPx.minY}-${v.rootPx.maxY}  cam t=1 ${v.camT1}  v~${v.speedMedian} cm/s  phases ${JSON.stringify(v.phases)}`);
  console.log(`  ${''.padEnd(10)} 3x3 ${Object.entries(v.cells9).map(([c, x]) => `${c} ${x}`).join('  ')}`);
}
for (const f of made) console.log('wrote', path.relative(ROOT, f));
console.log('wrote', path.relative(ROOT, path.join(OUT, `${name}-log.json`)));
