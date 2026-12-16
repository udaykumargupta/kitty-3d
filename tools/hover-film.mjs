#!/usr/bin/env node
// tools/hover-film.mjs — page-size film of a continuous hover session (HOVER-DESIGN §3-5), dev only.
// The real App on demo/playground.html in headless Chrome for Testing, on the App's manual clock with a fixed seed and
// the synthetic pointer (MK.debug.hover: one real move onto the kitten's chest, then it rests), so the same command
// gives the same frames every run. A small ring marks where the pointer rests (drawn in the page, click-through).
//
//   node tools/hover-film.mjs [--secs=60] [--fps=30] [--seed=7] [--x=0.6] [--w=1280] [--h=800] [--dpr=1] [--page]
//                             [--kinds=wave,dance,...] [--reduced] [--leave=S] [--dark] [--labels=0] [--name=...] [--keep]
//   --page     "Walk all over the page" on: a debug page roam first, the pointer rests on the walking kitten
//   --kinds    force the first gestures in this order (brain.request('hoverOrder')), then the normal draw
//   --leave=S  move the pointer off the kitten at S s (shows the wrap-up / the walk on)
//   --labels=0 no info label in the top-left corner
//
// Output (artifacts/hover2/film/ by default, --out=DIR): <name>.mp4 (the viewport at device px), <name>-sheet.png
// (full-page thumbnails, one per --sheetEvery s, 6 per row), <name>-crops.png (css 300 x 240 crops around the kitten
// every --cropEvery s, 8 per row), <name>-log.json (per frame t / label / kind / loop phase; the chain of gestures)
// and stdout: the chain (t, kind) and gap stats.
import { mkdirSync, existsSync, writeFileSync, renameSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const secs = +(A.secs || 60), fps = +(A.fps || 30), seed = +(A.seed || 7), homeFrac = +(A.x || 0.6);
const vw = +(A.w || 1280), vh = +(A.h || 800), dpr = +(A.dpr || 1);
const onPage = !!A.page, reduced = !!A.reduced, dark = !!A.dark, labels = A.labels !== '0', keep = !!A.keep;
const kinds = typeof A.kinds === 'string' ? A.kinds.split(',').filter(Boolean) : null;
const leaveAt = A.leave !== undefined ? +A.leave : NaN;
const sheetEvery = +(A.sheetEvery || 1), cropEvery = +(A.cropEvery || 0.5);
const name = A.name || `hover-${onPage ? 'page' : 'home'}-s${seed}-${secs}s${reduced ? '-reduced' : ''}`;
const OUT = A.out ? path.resolve(String(A.out)) : path.join(ROOT, 'artifacts/hover2/film');   // [hover2] (2.2.0: artifacts/hover/film)
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const CROP_W = 300, CROP_H = 240;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(OUT, { recursive: true });
const dir = path.join(OUT, '_frames', name);
if (existsSync(dir)) { const old = path.join(OUT, '_old'); mkdirSync(old, { recursive: true }); renameSync(dir, path.join(old, `${name}.${Date.now()}`)); }
mkdirSync(path.join(dir, 'crop'), { recursive: true });

const url = `${fileUrl(path.join(ROOT, 'demo/playground.html'))}?panel=0&footer=0&freeze=1&seed=${seed}&x=${homeFrac}&size=medium&quality=medium&pagewalk=${onPage ? 1 : 0}${dark ? '&dark=1' : ''}`;
const HELPERS = `(() => {
  const MK = MochiKitten, D = MK.debug, a = D.anim;
  const F = window.__hf = { chain: [], last: null, n: 0 };
  F.R = () => (a.debug && a.debug.R) || { x: a.position.x, z: 0, yaw: 0, speed: 0 };
  F.bone = (n) => { const q = D.view.project(D.view.boneWorld(n)); return { x: D.overlay.left + q[0], y: D.overlay.top + q[1] }; };
  F.pg = () => { try { return typeof D.page === 'function' ? D.page() : null; } catch (e) { return null; } };
  const ring = document.createElement('div');
  ring.style.cssText = 'position:fixed;width:14px;height:14px;margin:-8px 0 0 -8px;border:2px solid rgba(220,40,90,.85);border-radius:50%;z-index:2147483646;pointer-events:none;display:none';
  document.body.appendChild(ring);
  F.ptr = (x, y) => { if (x == null) { ring.style.display = 'none'; return; } ring.style.display = 'block'; ring.style.left = x + 'px'; ring.style.top = y + 'px'; };
  let lab = null;
  if (${labels}) {
    lab = document.createElement('div');
    lab.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483646;font:12px/1.35 ui-monospace,Menlo,monospace;background:rgba(0,0,0,.55);color:#fff;padding:3px 7px;border-radius:4px;pointer-events:none;white-space:pre';
    document.body.appendChild(lab);
  }
  F.ff = (sec, until) => { for (let i = 0; i < Math.round(sec * 60); i++) { D.clock.step(1 / 60, { render: 'none' }); if (until && until()) return true; } return !until; };
  F.frame = (dt) => {
    D.clock.step(dt, { fps: 60 });
    const h = D.brain.info().hover, R = F.R(), P = F.pg(), t = D.clock.t;
    const kind = h.loop && h.phase === 'gesture' ? h.action : null;
    if (kind && (F.last === null || F.n !== h.n)) { F.chain.push([+t.toFixed(2), kind, h.n]); F.n = h.n; }
    F.last = kind;
    const c = F.bone('chest');
    const o = { t: +t.toFixed(3), lb: D.brain.label, beh: D.brain.behaviour, kind, ph: h.phase, loop: h.loop, n: h.n, calm: h.calm, bk: h.beatKind,
      st: a.state, x: +R.x.toFixed(2), z: +(R.z || 0).toFixed(2), yaw: +((R.yaw || 0) * 57.2958).toFixed(1), page: P ? P.phase : null, cx: Math.round(c.x), cy: Math.round(c.y) };
    if (lab) lab.textContent = 't ' + t.toFixed(2) + ' s   ' + o.lb + '   ' + (o.loop ? 'loop #' + o.n + ' ' + (o.ph === 'beat' && o.bk === 'look' ? 'look beat' : o.ph) + (o.calm ? ' (calm)' : '') : 'no loop') + '\\n' + 'state ' + o.st + (P ? '   page ' + (P.phase || '-') : '');
    return o;
  };
  return true;
})()`;

const b = await launch({});
const log = [];
let frames = 0, nCrop = 0;
try {
  const p = await b.newPage('about:blank', { width: vw, height: vh, dpr });
  if (reduced) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await p.goto(url);
  await p.waitFor('window.PG && window.PG.handle', { timeout: 20000 });
  await p.eval('MochiKitten.debug.clock.step(0.5)');
  await sleep(600);   // the 0.4 s CSS fade-in runs on the real clock
  await p.eval(HELPERS);
  await p.eval("__hf.ff(25, () => MochiKitten.debug.brain.behaviour === 'home' && !MochiKitten.debug.anim.busy && MochiKitten.debug.anim.state === 'sit')");
  if (onPage) {
    await p.eval("MochiKitten.debug.brain.request('page', { mode: 'start' })");
    await p.eval("__hf.ff(15, () => { const P = __hf.pg(); return P && P.phase === 'walk' && P.t >= 0.999; })");
    await p.eval('__hf.ff(2)');
  }
  const supported = await p.eval('(MochiKitten.Animator.HOVER_KINDS || []).filter((k) => MochiKitten.debug.anim.supports(k))');
  if (kinds) await p.eval(`MochiKitten.debug.brain.request('hoverOrder', { kinds: ${JSON.stringify(kinds)} })`);
  const sheetK = Math.max(1, Math.round(sheetEvery * fps)), cropK = Math.max(1, Math.round(cropEvery * fps));
  const shoot = async () => {
    const o = await p.eval(`__hf.frame(${1 / fps})`);
    log.push(o);
    await p.screenshot(path.join(dir, `f${String(frames).padStart(4, '0')}.png`));
    if (frames % cropK === 0) {
      const cx = Math.max(0, Math.min(vw - CROP_W, Math.round(o.cx - CROP_W / 2)));
      const cy = Math.max(0, Math.min(vh - CROP_H, Math.round(o.cy - CROP_H * 0.55)));
      await p.screenshot(path.join(dir, 'crop', `c${String(nCrop++).padStart(3, '0')}.png`), { clip: { x: cx, y: cy, width: CROP_W, height: CROP_H } });
    }
    frames++;
    return o;
  };
  // 0.5 s before the pointer arrives, then one move onto the chest; it rests there
  for (let i = 0; i < Math.round(0.5 * fps); i++) await shoot();
  const at = await p.eval('(() => { const c = __hf.bone("chest"); MochiKitten.debug.hover(c.x, c.y); __hf.ptr(c.x, c.y); return [c.x, c.y]; })()');
  const n = Math.round(secs * fps);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(leaveAt) && i === Math.round(leaveAt * fps)) {
      await p.eval(`(() => { const x = ${at[0]} > ${vw / 2} ? ${at[0]} - 420 : ${at[0]} + 420; MochiKitten.debug.hover(x, ${Math.max(40, at[1] - 160)}); __hf.ptr(x, ${Math.max(40, at[1] - 160)}); return true; })()`);
    }
    await shoot();
  }
  const chain = await p.eval('__hf.chain');
  // gaps between the end of one gesture and the start of the next (loop on, no gesture)
  let gap = 0, gapMax = 0;
  for (let i = 1; i < log.length; i++) { if (log[i].loop && !log[i].kind) { gap += 1 / fps; gapMax = Math.max(gapMax, gap); } else gap = 0; }
  writeFileSync(path.join(OUT, `${name}-log.json`), JSON.stringify({ seed, secs, page: onPage, reduced, kinds, supported, pointer: at, chain, frames: log }, null, 0));
  console.log(`supported: ${supported.join(',')}`);
  console.log(`chain (${chain.length} gestures; longest gap ${gapMax.toFixed(2)} s):`);
  for (const c of chain) console.log(`  ${c[0].toFixed(2).padStart(7)} s  #${c[2]}  ${c[1]}`);
} finally {
  await b.close();
}

if (existsSync(FFMPEG) && frames) {
  const base = path.join(OUT, name);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%04d.png'), '-vf', `scale=${Math.min(2560, vw * dpr)}:-2`, '-pix_fmt', 'yuv420p', `${base}.mp4`]);
  const sheetN = Math.ceil(frames / sheetK0()), rows = Math.ceil(sheetN / 6);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%04d.png'), '-vf', `select='not(mod(n\\,${sheetK0()}))',scale=264:-2,tile=6x${rows}:padding=2:color=gray`, '-frames:v', '1', '-fps_mode', 'passthrough', `${base}-sheet.png`]);
  if (nCrop) {
    const cols = 8, crows = Math.ceil(nCrop / cols);
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(dir, 'crop', 'c%03d.png'), '-vf', `scale=200:-2,tile=${cols}x${crows}:padding=2:color=gray`, '-frames:v', '1', `${base}-crops.png`]);
  }
  console.log(`wrote ${base}.mp4, ${base}-sheet.png${nCrop ? `, ${base}-crops.png` : ''}, ${base}-log.json`);
  if (!keep) {
    for (const sub of ['crop', '.']) { const d = path.join(dir, sub); for (const f of readdirSync(d)) if (f.endsWith('.png')) unlinkSync(path.join(d, f)); }
    try { rmdirSync(path.join(dir, 'crop')); rmdirSync(dir); } catch (_) { /* not empty: keep */ }
  }
}
function sheetK0() { return Math.max(1, Math.round(sheetEvery * fps)); }
