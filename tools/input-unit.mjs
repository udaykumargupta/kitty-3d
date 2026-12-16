#!/usr/bin/env node
// tools/input-unit.mjs — MK.Interaction unit tests (node, fake DOM, manual 60 Hz clock): M3 brief §1.3, §3.7, §3.8, §4.5.
//   drag-move / drag-end on every end path + the 10 s watchdog; the stroke detector positives and negatives; dwell
//   coexistence (jitter still fires hover-rest at 0.45 s); touch gating, long-press pet, 8 px carry slop, tap; guards
//   (pointerdown/selectstart/dragstart preventDefault, click swallower), cursor grab/grabbing, click { n } bursts,
//   onGesture, calm timers, cursorDist, pointerType/buttons, listener stability; strokeDetector is pure.
//
//   node tools/input-unit.mjs [--json]      → pass/fail list, exit 1 on any failure
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(path.join(ROOT, 'extension/app/interaction.js'), 'utf8');
const results = [];
const check = (ok, msg, detail) => { results.push({ ok: !!ok, msg, detail }); };
const FPS = 60, DT = 1 / FPS;

// ------------------------------------------------------------------ fake DOM
function counted(target, tally) {
  const add = target.addEventListener.bind(target), rem = target.removeEventListener.bind(target);
  target.addEventListener = (t, f, o) => { tally.n++; tally.types.push(t); add(t, f, o); };
  target.removeEventListener = (t, f, o) => { tally.n--; rem(t, f, o); };
  return target;
}
function makeMql(matches) { const m = new EventTarget(); m.matches = matches; m.media = '(any-pointer: coarse)'; return m; }

function loadMK(o = {}) {
  const tally = { n: 0, types: [] };
  const win = counted(new EventTarget(), tally);
  const doc = counted(new EventTarget(), tally);
  doc.visibilityState = 'visible';
  doc.documentElement = { clientWidth: 1280, clientHeight: 800 };
  const sel = { rangeCount: 0, isCollapsed: true };
  doc.getSelection = () => sel;
  const mql = counted(makeMql(!!o.coarse), tally);
  if (o.matchMedia !== false) win.matchMedia = (q) => (q === '(any-pointer: coarse)' ? mql : makeMql(false));
  win.navigator = { maxTouchPoints: o.maxTouchPoints || 0 };
  const ctx = vm.createContext({ console, EventTarget, Event, Math, Promise, Float32Array, Float64Array, Uint8Array,
    Number, Object, Array, window: win, document: doc, performance });
  ctx.globalThis = ctx;
  vm.runInContext(SRC, ctx, { filename: 'extension/app/interaction.js' });
  return { MK: ctx.MochiKitten, win, doc, mql, sel, tally };
}

function ev(type, props) {
  const e = new Event(type, { cancelable: true, bubbles: true });
  const all = { isPrimary: true, pointerType: 'mouse', buttons: 0, button: 0, pointerId: 1, timeStamp: 0, ...props };
  for (const k of Object.keys(all)) Object.defineProperty(e, k, { value: all[k] });
  return e;
}

// Kitten geometry (css px; medium size: s = 1, 9.6 px per cm). The canvas is 384×240 at (500, 560).
const HEAD = { x: 692, y: 666, r: 24 };
const NECK_Y_PX = 690;                       // the neck base
const toCm = (x, y) => [(x - 692) / 9.6, (800 - y) / 9.6, 0];
function kittenHit(x, y) {
  if (Math.hypot(x - HEAD.x, y - HEAD.y) <= HEAD.r) return { part: 'head', point: toCm(x, y), bone: 'head' };
  if (x >= 655 && x <= 735 && y > 688 && y <= 700) return { part: 'back', point: toCm(x, y), bone: 'spine2' };
  if (x >= 660 && x <= 730 && y > 700 && y <= 780) return { part: 'body', point: toCm(x, y), bone: 'chest' };
  if (x > 730 && x <= 790 && y >= 740 && y <= 780) return { part: 'tail', point: toCm(x, y), bone: 'tail3' };
  if (x >= 660 && x <= 730 && y > 780 && y <= 800) return { part: 'leg', point: toCm(x, y), bone: 'shinL' };
  return null;
}

function makeWorld(o = {}) {
  const env = loadMK(o);
  const { MK, win, doc } = env;
  const canvas = counted(new EventTarget(), env.tally);
  canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
  const overlay = {
    canvas, left: 500, top: 560, W: 384, H: 240, interactive: false, cursorKind: 'grab',
    setInteractive(v) { this.interactive = !!v; },
    setCursor(k) { this.cursorKind = k; },
    get cursor() { return this.interactive ? this.cursorKind : 'default'; },
  };
  let hits = 0, frameHits = 0, gestures = 0, presses = 0;
  const hit = (x, y) => { hits++; frameHits++; return kittenHit(x, y); };
  const input = MK.Interaction.create({ overlay, hit, onPress: () => { presses++; }, onGesture: () => { gestures++; },
    neckBaseY: () => (800 - NECK_Y_PX) / 9.6, head: o.noHead ? undefined : () => [HEAD.x, HEAD.y] });
  let t = 0, maxFrameHits = 0;
  const log = [];
  const w = {
    ...env, canvas, overlay, input, log,
    get t() { return t; }, get hits() { return hits; }, get maxFrameHits() { return maxFrameHits; },
    get gestures() { return gestures; }, get presses() { return presses; },
    frame() {
      frameHits = 0;
      t += DT;
      const evs = input.frame(DT, false);
      maxFrameHits = Math.max(maxFrameHits, frameHits);
      for (const e of evs) log.push({ t, ...e });
      return evs;
    },
    step(sec) { const n = Math.round(sec / DT); for (let i = 0; i < n; i++) w.frame(); },
    move(x, y, p = {}) { win.dispatchEvent(ev('pointermove', { clientX: x, clientY: y, ...p })); },
    /** drive a path f(τ) → [x, y] with samples every `sdt` s for `dur` s (τ from 0); frames run at 60 Hz */
    path(f, dur, sdt = 0.02, p = {}) {
      const t0 = t; let next = 0;
      while (t - t0 < dur - 1e-9) {
        while (next <= t + DT - t0 + 1e-9 && next <= dur + 1e-9) { const q = f(next); w.move(q[0], q[1], p); next += sdt; }
        w.frame();
      }
      return t0;
    },
    first(type, after = -1) { return log.find((e) => e.type === type && e.t > after); },
    all(type, after = -1) { return log.filter((e) => e.type === type && e.t > after); },
    down(x, y, p = {}) {
      w.move(x, y, { buttons: 1, ...p });
      win.dispatchEvent(ev('pointerdown', { clientX: x, clientY: y, buttons: 1, ...p }));
      const e = ev('pointerdown', { clientX: x, clientY: y, buttons: 1, ...p });
      canvas.dispatchEvent(e);
      return e;
    },
    up(x, y, p = {}) {
      win.dispatchEvent(ev('pointerup', { clientX: x, clientY: y, ...p }));
      canvas.dispatchEvent(ev('pointerup', { clientX: x, clientY: y, ...p }));
    },
  };
  return w;
}

// ------------------------------------------------------------------ paths
const sinH = (cx, cy, amp, period) => (τ) => [cx + Math.sin(2 * Math.PI * τ / period) * amp, cy];
const tri = (v) => { const p = ((v % 4) + 4) % 4; return p < 1 ? p : p < 3 ? 2 - p : p - 4; };   // −1..1 triangle, period 4
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** hover the head first (dwell timing has its own anchor), then run a stroke path; returns onset info */
function strokeCase(name, f, dur, o = {}) {
  const w = makeWorld();
  w.move(f(0)[0] + (o.enterDx ?? 30), f(0)[1]);      // arrive from beside, then the stroke starts
  w.frame();
  const t0 = w.path(f, dur, o.sdt ?? 0.02);
  const ps = w.first('pet-start', t0);
  const rest = w.all('hover-rest', t0 - 1e-9);
  return { w, t0, onset: ps ? ps.t - t0 : null, rest: rest.length, level: w.input.state.pet.level };
}

// ================================================================== 1. drag paths
{
  const w = makeWorld();
  const k = { x: 690, y: 740 };
  w.move(k.x, k.y); w.frame();
  const pd = w.down(k.x, k.y);
  check(pd.defaultPrevented, 'mouse pointerdown on the canvas is preventDefault-ed (no selection, no focus steal)');
  check(w.gestures === 1 && w.presses === 1, 'onGesture + onPress on the mouse pointerdown', { g: w.gestures, p: w.presses });
  w.frame();
  for (let i = 1; i <= 10; i++) { w.move(k.x - i * 6, k.y - i * 3, { buttons: 1 }); w.frame(); }
  const ds = w.all('drag-start');
  check(ds.length === 1, 'drag-start once after > 5 px', ds.length);
  check(w.overlay.cursor === 'grabbing', 'cursor grabbing while dragging', w.overlay.cursor);
  const dm = w.all('drag-move');
  check(dm.length >= 9 && dm.every((e) => typeof e.vx === 'number'), 'drag-move every frame while dragging', dm.length);
  const lastM = dm[dm.length - 1];
  check(lastM.vx < -200 && lastM.vx > -420 && lastM.vy < -100, 'drag-move velocity ≈ the pointer velocity (−360, −180 px/s; τ 35 ms)', { vx: lastM.vx, vy: lastM.vy });
  const se = ev('selectstart', {}); w.win.dispatchEvent(se);
  check(se.defaultPrevented, 'selectstart is prevented while a press is live');
  const dg = ev('dragstart', {}); w.canvas.dispatchEvent(dg);
  check(dg.defaultPrevented, 'dragstart on the canvas is prevented');
  w.up(k.x - 60, k.y - 30, { timeStamp: 1000 });
  w.frame();
  const de = w.all('drag-end');
  check(de.length === 1 && de[0].cancel === false, 'pointerup after a move → one drag-end (cancel false)', de);
  check(w.all('click').length === 0, 'no click after a drag');
  check(w.overlay.cursor === 'grab', 'cursor back to grab after the drag', w.overlay.cursor);
  // the page click that follows is swallowed
  let pageClicks = 0;
  w.win.addEventListener('click', () => { pageClicks++; }, true);
  const ce = ev('click', { timeStamp: 1010 });
  w.win.dispatchEvent(ce);
  check(pageClicks === 0 && ce.defaultPrevented, 'the click after a moved press is swallowed', { pageClicks });
  w.win.dispatchEvent(ev('click', { timeStamp: 5000 }));
  check(pageClicks === 1, 'later page clicks pass through', pageClicks);
  const se2 = ev('selectstart', {}); w.win.dispatchEvent(se2);
  check(!se2.defaultPrevented, 'selectstart free again after the press');
}
// every other end path: exactly one drag-end each, cancel true
const ENDS = {
  pointercancel: (w) => w.win.dispatchEvent(ev('pointercancel', {})),
  lostpointercapture: (w) => w.canvas.dispatchEvent(ev('lostpointercapture', {})),
  blur: (w) => w.win.dispatchEvent(ev('blur', {})),
  hidden: (w) => { w.doc.visibilityState = 'hidden'; w.doc.dispatchEvent(ev('visibilitychange', {})); },
  pagehide: (w) => w.win.dispatchEvent(ev('pagehide', {})),
  'buttons 0 on a move': (w) => w.move(600, 700, { buttons: 0 }),
  'watchdog 10 s': (w) => w.step(10.1),
};
for (const [name, fn] of Object.entries(ENDS)) {
  const w = makeWorld();
  w.move(690, 740); w.frame();
  w.down(690, 740); w.frame();
  for (let i = 1; i <= 4; i++) { w.move(690 - i * 5, 740, { buttons: 1 }); w.frame(); }
  fn(w);
  w.frame(); w.frame();
  // the follow-ups must not add another
  w.win.dispatchEvent(ev('pointerup', { clientX: 600, clientY: 700 }));
  w.canvas.dispatchEvent(ev('pointerup', { clientX: 600, clientY: 700 }));
  w.canvas.dispatchEvent(ev('lostpointercapture', {}));
  w.win.dispatchEvent(ev('blur', {}));
  w.frame();
  const de = w.all('drag-end');
  check(de.length === 1 && de[0].cancel === true, `drag-end exactly once on ${name} (cancel true)`, de.map((e) => e.cancel));
  check(w.all('drag-move', de[0] ? de[0].t : 0).length === 0, `no drag-move after the drag-end (${name})`);
}
{ // watchdog: a moving pointer keeps the drag alive past 10 s
  const w = makeWorld();
  w.move(690, 740); w.frame(); w.down(690, 740); w.frame();
  for (let i = 0; i < 12 * 60; i++) { w.move(690 - 10 - (i % 20), 740, { buttons: 1 }); w.frame(); }
  check(w.all('drag-end').length === 0, 'watchdog: no drag-end while pointer events keep coming (12 s)');
}

// ================================================================== 2. stroke detector positives
{
  const r = strokeCase('pet-purr', (τ) => [HEAD.x + Math.sin(τ / 0.12) * 22, HEAD.y + Math.cos(τ / 0.18) * 4], 2.4);
  check(r.onset !== null && r.onset <= 1.0, 'pet-purr path (±22 px, 0.75 s period, 20 ms) activates ≤ 1.0 s', r.onset);
  const ps = r.w.first('pet-start', r.t0);
  check(ps && ps.part === 'head', 'pet-start { part: head }', ps);
  const lv = r.w.log.find((e) => e.type === 'pet-start') && r.level;
  check(r.w.input.state.pet.active && lv >= 0.35, 'level ≥ 0.35 while active', lv);
  check(r.rest === 0, 'pet-purr path: no hover-rest', r.rest);
  check(r.w.maxFrameHits <= 1, 'stroke: at most one hit test per frame', r.w.maxFrameHits);
  check(r.w.input.state.pet.sessions === 1, 'one session', r.w.input.state.pet.sessions);
  const hand = r.w.input.state.pet.hand;
  check(hand && hand.part === 'head' && Array.isArray(hand.point) || (hand && hand.point && hand.point.length === 3), 'state.pet.hand { part, point }', hand);
  // stop: L reaches 0 within 0.30-0.42 s of the last motion
  const tStop = r.w.t;
  let zeroAt = null, endAt = null;
  for (let i = 0; i < 60; i++) { r.w.frame(); if (endAt === null && r.w.first('pet-end', tStop)) endAt = r.w.t - tStop; if (zeroAt === null && r.w.input.state.pet.level === 0) zeroAt = r.w.t - tStop; }
  check(zeroAt !== null && zeroAt >= 0.30 && zeroAt <= 0.42, 'L reaches 0 within 0.30-0.42 s of the last motion', zeroAt);
  check(endAt !== null && endAt >= 0.28 && endAt <= 0.34, 'pet-end ≈ 0.30 s after the last motion (hand-rest grace)', endAt);
}
{ // arriving from far away (a fast 4-step move onto the head) does not spoil the first leg
  const w = makeWorld();
  w.move(200, 300); w.frame();
  for (let i = 1; i <= 4; i++) { w.move(200 + (HEAD.x - 200) * i / 4, 300 + (HEAD.y - 300) * i / 4); w.frame(); }
  const t0 = w.path((τ) => [HEAD.x + Math.sin(τ / 0.12) * 22, HEAD.y + Math.cos(τ / 0.18) * 4], 2.0);
  const ps = w.first('pet-start', t0);
  check(ps && ps.t - t0 <= 1.0, 'arrival from far away + pet-purr path still activates ≤ 1.0 s', ps && ps.t - t0);
  check(w.all('hover-rest', t0).length === 0, 'arrival + strokes: no hover-rest');
}
{ // the real headless-Chrome pace (one pointermove every 2 frames, so the path is 1.65× slower) still freezes the dwell
  const w = makeWorld();
  w.move(HEAD.x, HEAD.y + 4); w.frame();
  const t0 = w.path((τ) => [HEAD.x + Math.sin(τ / 0.2) * 22, HEAD.y + Math.cos(τ / 0.3) * 4], 3.0, 1 / 30);
  const ps = w.first('pet-start', t0);
  check(ps && ps.t - t0 <= 1.6 && w.all('hover-rest', t0).length === 0, 'slow-paced pet-purr path (33 ms samples): activates ≤ 1.6 s, no hover-rest', { onset: ps && ps.t - t0, rest: w.all('hover-rest', t0).length });
}
{
  const amp = 25, v = 60, P = 4 * amp / v;
  const r = strokeCase('slow', (τ) => [HEAD.x + tri(4 * τ / P) * amp, HEAD.y], 2.6);
  check(r.onset !== null && r.onset <= 1.8, 'slow stroke ±25 px at 60 px/s activates ≤ 1.8 s', r.onset);
  check(r.rest === 0, 'slow stroke: no hover-rest', r.rest);
}
{
  const r = strokeCase('vertical', (τ) => [HEAD.x, HEAD.y + Math.sin(2 * Math.PI * 1.5 * τ) * 18], 2.0, { enterDx: 0 });
  check(r.onset !== null && r.onset <= 1.2, 'vertical scrub ±18 px at 1.5 Hz activates ≤ 1.2 s', r.onset);
  check(r.rest === 0, 'vertical scrub: no hover-rest', r.rest);
}
{
  const r = strokeCase('circle', (τ) => [HEAD.x + Math.cos(2 * Math.PI * τ) * 15, HEAD.y + Math.sin(2 * Math.PI * τ) * 15], 2.0, { enterDx: 0 });
  check(r.onset !== null && r.onset <= 1.2, '15 px circular rub at 1 Hz activates ≤ 1.2 s', r.onset);
  check(r.rest === 0, 'circular rub: no hover-rest', r.rest);
}
{ // back strokes and the upper body count; the lower body and the tail do not
  const r = strokeCase('back', (τ) => [HEAD.x + Math.sin(2 * Math.PI * τ / 0.75) * 30, 694], 2.0);
  check(r.onset !== null && r.onset <= 1.2, 'back strokes activate', r.onset);
  const r2 = strokeCase('upper body', (τ) => [HEAD.x + Math.sin(2 * Math.PI * τ / 0.75) * 30, 708], 2.0);
  check(r2.onset !== null, 'upper body (≤ 2.5 cm below the neck base) activates', r2.onset);
  const r3 = strokeCase('lower body', (τ) => [HEAD.x + Math.sin(2 * Math.PI * τ / 0.75) * 30, 760], 2.4);
  check(r3.onset === null, 'lower body strokes never activate', r3.onset);
  const r4 = strokeCase('tail', (τ) => [760 + Math.sin(2 * Math.PI * τ / 0.75) * 25, 760], 2.4);
  check(r4.onset === null, 'tail strokes never activate', r4.onset);
}

// ================================================================== 3. negatives + dwell coexistence
{ // resting jitter ±3 px (uniform, every 20 ms) for 3 s: no pet; hover-rest at 0.45 s ± 1 frame (M2 rule kept)
  const w = makeWorld();
  const R = rng(11);
  const t0 = w.t;
  w.path(() => [HEAD.x + (R() * 2 - 1) * 3, HEAD.y + (R() * 2 - 1) * 3], 3.0);
  const he = w.first('hover-enter', t0 - 1e-9), hr = w.first('hover-rest', t0 - 1e-9);
  const dt = hr && he ? hr.t - he.t : null;
  check(!w.first('pet-start'), 'jitter ±3 px for 3 s never activates');
  check(dt !== null && Math.abs(dt - 0.45) <= DT + 1e-6, 'jitter: hover-rest at 0.45 s ± 1 frame after hover-enter', dt);
  const w0 = makeWorld();
  w0.move(HEAD.x, HEAD.y); w0.step(1.0);
  const b = w0.first('hover-rest').t - w0.first('hover-enter').t;
  check(Math.abs(dt - b) <= DT + 1e-6, 'jitter: the same frame as a perfectly still pointer (± 1 frame)', { jitter: dt, still: b });
}
{
  const r = strokeCase('scrub6', (τ) => [HEAD.x + Math.sin(2 * Math.PI * 2 * τ) * 6, HEAD.y], 3.0, { enterDx: 0 });
  check(r.onset === null, '±6 px at 2 Hz never activates', r.onset);
  check(r.rest === 0, '±6 px scrub at 2 Hz: no hover-rest while scrubbing (path re-anchor + scrub freeze)', r.rest);
}
{
  const r = strokeCase('shake', (τ) => [HEAD.x + Math.sin(2 * Math.PI * 12 * τ) * 10, HEAD.y], 3.0, { sdt: 1 / 120, enterDx: 0 });
  check(r.onset === null, '±10 px at 12 Hz (shake) never activates', r.onset);
}
{
  const w = makeWorld();
  w.move(400, HEAD.y); w.frame();
  const t0 = w.path((τ) => [400 + 800 * τ, HEAD.y], 0.6, 1 / 120);
  w.step(1.0);
  check(!w.first('pet-start', t0), 'one 300 px pass at 800 px/s never activates');
}
{
  const cx = HEAD.x + HEAD.r + 30 + 22;
  const r = strokeCase('beside', (τ) => [cx + Math.sin(2 * Math.PI * τ / 0.75) * 22, HEAD.y], 3.0, { enterDx: 0 });
  check(r.onset === null, 'strokes 30 px beside the head never activate', r.onset);
}
{ // a button held (drag-ish) is never a pet
  const w = makeWorld();
  w.move(400, 300); w.frame();
  w.win.dispatchEvent(ev('pointerdown', { clientX: 400, clientY: 300, buttons: 1 }));
  w.path((τ) => [HEAD.x + Math.sin(2 * Math.PI * τ / 0.75) * 22, HEAD.y], 2.0, 0.02, { buttons: 1 });
  check(!w.first('pet-start'), 'strokes with a button held never activate');
}

// ================================================================== 4. press / blur end the session at once
for (const how of ['press', 'blur']) {
  const w = makeWorld();
  w.move(HEAD.x + 30, HEAD.y); w.frame();
  const f = (τ) => [HEAD.x + Math.sin(τ / 0.12) * 22, HEAD.y];
  w.path(f, 1.4);
  const active = w.input.state.pet.active;
  const tA = w.t;
  if (how === 'press') { w.down(HEAD.x, HEAD.y); } else { w.win.dispatchEvent(ev('blur', {})); }
  w.frame();
  const pe = w.first('pet-end', tA);
  check(active && pe && pe.t - tA <= DT + 1e-9, `a ${how} ends the session at once`, { active, dt: pe && pe.t - tA });
  w.step(0.2);
  check(w.input.state.pet.level === 0, `${how}: level 0 within 0.2 s (0.10 s release)`, w.input.state.pet.level);
  if (how === 'press') { w.up(HEAD.x, HEAD.y); w.frame(); check(w.all('click', tA).length === 1, 'press after a pet: the click still wins'); }
}
{ // re-trigger without a cooldown
  const w = makeWorld();
  w.move(HEAD.x + 30, HEAD.y); w.frame();
  const f = (τ) => [HEAD.x + Math.sin(τ / 0.12) * 22, HEAD.y];
  w.path(f, 1.4); w.step(0.8); w.path(f, 1.4);
  check(w.all('pet-start').length === 2 && w.input.state.pet.sessions === 2, 'a second stroke burst starts a second session', w.input.state.pet.sessions);
}
{ // leaving the near-zone > 0.35 s ends the session even while still moving
  const w = makeWorld();
  w.move(HEAD.x + 30, HEAD.y); w.frame();
  w.path((τ) => [HEAD.x + Math.sin(τ / 0.12) * 22, HEAD.y], 1.4);
  const tA = w.t;
  w.path((τ) => [300 + Math.sin(τ / 0.12) * 22, 300], 1.0);
  const pe = w.first('pet-end', tA);
  check(pe && pe.t - tA <= 0.40, 'moving away from the kitten ends the session ≤ 0.40 s', pe && pe.t - tA);
}

// ================================================================== 5. touch
{
  const w = makeWorld({ coarse: true });
  check(w.input.debug().touchCapture === true, 'any-pointer coarse → touch capture installed');
  const T = { pointerType: 'touch', pointerId: 5 };
  // tap < 0.5 s → click (from the window, the canvas is pointer-events none on touch)
  w.win.dispatchEvent(ev('pointerdown', { clientX: HEAD.x, clientY: HEAD.y, buttons: 1, ...T }));
  const ts = ev('touchstart', { touches: [{ clientX: HEAD.x, clientY: HEAD.y }] });
  w.win.dispatchEvent(ts);
  check(ts.defaultPrevented, 'touchstart on the kitten is preventDefault-ed (no page scroll)');
  w.step(0.2);
  const g0 = w.gestures;
  w.win.dispatchEvent(ev('pointerup', { clientX: HEAD.x, clientY: HEAD.y, ...T }));
  w.frame();
  check(w.all('click').length === 1, 'touch tap < 0.5 s → click', w.all('click').length);
  check(w.gestures === g0 + 1, 'onGesture on the touch pointerup', w.gestures - g0);
  const ts2 = ev('touchstart', { touches: [{ clientX: 100, clientY: 100 }] });
  w.win.dispatchEvent(ts2);
  check(!ts2.defaultPrevented, 'touchstart off the kitten is left to the page');
  // move > 8 px within 0.5 s → drag-start
  const tB = w.t;
  w.win.dispatchEvent(ev('pointerdown', { clientX: 690, clientY: 740, buttons: 1, ...T }));
  w.step(0.1);
  w.move(696, 740, { buttons: 1, ...T }); w.frame();
  check(!w.first('drag-start', tB), 'touch: 6 px is inside the 8 px slop');
  w.move(702, 740, { buttons: 1, ...T }); w.frame();
  check(!!w.first('drag-start', tB), 'touch: > 8 px within 0.5 s → drag-start');
  w.win.dispatchEvent(ev('pointerup', { clientX: 702, clientY: 740, ...T })); w.frame();
  check(w.all('drag-end', tB).length === 1, 'touch drag ends with one drag-end');
  // long-press 0.5 s on the head, then strokes → pet, never drag-start
  const tC = w.t;
  w.win.dispatchEvent(ev('pointerdown', { clientX: HEAD.x, clientY: HEAD.y, buttons: 1, ...T }));
  w.step(0.55);
  const lp = w.first('pet-start', tC);
  check(!!lp && lp.t - tC >= 0.49 && lp.t - tC <= 0.55, 'touch long-press 0.5 s on the head → pet-start ("noticed")', lp && lp.t - tC);
  w.step(0.5);
  check(Math.abs(w.input.state.pet.level - 0.45) < 0.03, 'resting finger: level ≈ 0.45', w.input.state.pet.level);
  w.path((τ) => [HEAD.x + Math.sin(τ / 0.12) * 20, HEAD.y], 1.5, 0.02, { buttons: 1, ...T });
  check(!w.first('drag-start', tC), 'long-press + strokes never become a carry');
  check(w.input.state.pet.active && w.input.state.pet.level >= 0.35, 'touch strokes keep the session (L ≥ 0.35)', w.input.state.pet.level);
  w.win.dispatchEvent(ev('pointerup', { clientX: HEAD.x, clientY: HEAD.y, ...T }));
  const tU = w.t;
  w.step(0.6);
  const pe = w.first('pet-end', tC);
  check(pe && pe.t - tU >= 0.25 && pe.t - tU <= 0.36, 'finger up → pet-end after the 0.30 s grace', pe && pe.t - tU);
  check(w.all('click', tC).length === 0, 'no click from a long-press');
  // resting finger without strokes holds ≤ 3 s
  const tD = w.t;
  w.win.dispatchEvent(ev('pointerdown', { clientX: HEAD.x, clientY: HEAD.y, buttons: 1, ...T }));
  w.step(4.0);
  const pe2 = w.first('pet-end', tD);
  check(pe2 && pe2.t - tD >= 3.4 && pe2.t - tD <= 3.6, 'resting finger holds the session ≤ 3 s after the long-press', pe2 && pe2.t - tD);
  w.win.dispatchEvent(ev('pointerup', { clientX: HEAD.x, clientY: HEAD.y, ...T })); w.frame();
  check(w.all('hover-enter').length === 0 && w.all('hover-rest').length === 0, 'touch never hovers');
}
{ // gating: fine-only → no listener; coarse via change → listener; back → removed; maxTouchPoints > 0 → listener
  const w = makeWorld({ coarse: false });
  const has = () => w.tally.types.includes('touchstart') && w.input.debug().touchCapture;
  check(w.input.debug().touchCapture === false, 'fine-only pointer, maxTouchPoints 0 → no touch capture');
  const n0 = w.input.listeners;
  w.mql.matches = true; w.mql.dispatchEvent(new Event('change'));
  check(has() && w.input.listeners === n0 + 1, 'media change to coarse → touchstart listener installed', w.input.listeners - n0);
  w.mql.matches = false; w.mql.dispatchEvent(new Event('change'));
  check(w.input.debug().touchCapture === false && w.input.listeners === n0, 'media change back → touchstart listener removed');
  const w2 = makeWorld({ maxTouchPoints: 5 });
  check(w2.input.debug().touchCapture === true, 'maxTouchPoints > 0 (touchscreen laptop) → touch capture');
  const w3 = makeWorld({ matchMedia: false });
  check(w3.input.debug().touchCapture === false, 'no matchMedia and no touch points → no touch capture');
}

// ================================================================== 6. clicks, gesture, calm, cursorDist, state
{
  const w = makeWorld();
  w.move(690, 740); w.frame();
  const clickAt = (x, y) => { w.down(x, y); w.frame(); w.up(x, y); w.step(0.25); };
  clickAt(690, 740); clickAt(694, 742); clickAt(688, 738);
  w.step(1.0);
  clickAt(690, 740);
  clickAt(710, 740);
  const ns = w.all('click').map((e) => e.n);
  check(JSON.stringify(ns) === '[1,2,3,1,1]', 'click { n }: 3 presses in 1.2 s within 12 px → 1,2,3; later or > 12 px away → new burst', ns);
  check(w.input.state.pointerType === 'mouse', 'state.pointerType mouse', w.input.state.pointerType);
  w.move(700, 740, { buttons: 0, pointerType: 'pen' }); w.frame();
  check(w.input.state.pointerType === 'pen' && w.input.state.buttons === 0, 'state.pointerType / buttons follow the last pointer', [w.input.state.pointerType, w.input.state.buttons]);
  // calm
  w.step(1);
  const c0 = { ...w.input.state.calm };
  w.win.dispatchEvent(ev('scroll', {})); w.frame();
  check(w.input.state.calm.scrollT === 0 && c0.scrollT > 1e6, 'calm.scrollT resets on scroll', [c0.scrollT, w.input.state.calm.scrollT]);
  w.step(1);
  check(Math.abs(w.input.state.calm.scrollT - 1) < 0.02, 'calm.scrollT counts sim seconds', w.input.state.calm.scrollT);
  w.win.dispatchEvent(ev('wheel', {})); w.frame();
  check(w.input.state.calm.scrollT === 0, 'calm.scrollT resets on wheel');
  w.win.dispatchEvent(ev('keydown', {})); w.step(0.5);
  check(Math.abs(w.input.state.calm.keyT - 0.5 + DT) < 0.02, 'calm.keyT', w.input.state.calm.keyT);
  w.sel.rangeCount = 1; w.sel.isCollapsed = false; w.doc.dispatchEvent(ev('selectionchange', {})); w.frame();
  check(w.input.state.calm.selecting === true, 'calm.selecting on a non-empty selection');
  w.sel.isCollapsed = true; w.doc.dispatchEvent(ev('selectionchange', {})); w.frame();
  check(w.input.state.calm.selecting === false, 'calm.selecting off when collapsed');
  w.move(HEAD.x + 300, HEAD.y); w.frame();
  check(w.input.state.calm.nearMoveT === 0, 'calm.nearMoveT 0 after a move within 400 px');
  w.step(0.5);
  w.move(HEAD.x + 500, HEAD.y - 300); w.step(0.5);
  check(w.input.state.calm.nearMoveT > 0.95, 'calm.nearMoveT grows while moves are far', w.input.state.calm.nearMoveT);
  w.move(HEAD.x + 30, HEAD.y + 40); w.frame();
  check(Math.abs(w.input.state.cursorDist - 50) < 0.01, 'cursorDist = css px from the head point', w.input.state.cursorDist);
  w.input.synth.leave(); w.frame();
  check(w.input.state.cursorDist === Infinity, 'cursorDist Infinity when the pointer is unknown');
  const f = w.input.debug().features;
  check(f.includes('drag-end') && f.includes('pet'), "debug().features lists 'drag-end' and 'pet'", f);
}
{ // head fallback from the canvas when main gives none; setHead overrides
  const w = makeWorld({ noHead: true });
  w.move(692, 666); w.frame();
  check(Math.abs(w.input.state.cursorDist - Math.hypot(692 - 692, 666 - (560 + 240 * 11 / 25))) < 0.01, 'cursorDist fallback: canvas centre line 10 cm above the floor line', w.input.state.cursorDist);
  w.input.setHead(600, 666);
  check(Math.abs(w.input.state.cursorDist - 92) < 0.01, 'input.setHead overrides the fallback', w.input.state.cursorDist);
}
{ // listener stability over 20 create/dispose
  const env = loadMK({ coarse: true });
  const counts = [];
  for (let i = 0; i < 20; i++) {
    const canvas = counted(new EventTarget(), env.tally);
    canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
    const ov = { canvas, left: 0, top: 0, W: 384, H: 240, setInteractive() {}, setCursor() {} };
    const inp = env.MK.Interaction.create({ overlay: ov, hit: () => null });
    counts.push(inp.listeners);
    inp.dispose();
    if (inp.listeners !== 0) counts.push('left');
  }
  check(new Set(counts).size === 1 && env.tally.n === 0, 'listeners stable over 20 create/dispose; none left on window/document/canvas', { counts: [...new Set(counts)], left: env.tally.n });
}

// ================================================================== 7. synth paths + the pure detector
{
  const w = makeWorld();
  w.input.synth.press(690, 740); w.frame();
  for (let i = 1; i <= 6; i++) { w.input.synth.move(690 - i * 4, 740 - i * 2); w.frame(); }
  w.input.synth.release(); w.frame();
  check(w.all('drag-start').length === 1 && w.all('drag-move').length >= 5 && w.all('drag-end').length === 1, 'synth.press/move/release → drag-start, drag-move, drag-end');
  w.input.synth.press(690, 740); w.frame(); w.input.synth.release(); w.frame();
  check(w.all('click').length === 1, 'synth.press/release without a move → click');
  w.step(0.6);
  w.input.synth.move(HEAD.x + 30, HEAD.y); w.frame();
  const t0 = w.t;
  const dur = w.input.synth.stroke({ x: HEAD.x, y: HEAD.y, amp: 22, period: 0.75, dur: 2 });
  w.step(dur);
  const ps = w.first('pet-start', t0);
  check(ps && ps.t - t0 <= 1.0 && w.all('hover-rest', t0).length === 0, 'synth.stroke → pet-start ≤ 1.0 s, no hover-rest', ps && ps.t - t0);
}
{
  const { MK } = loadMK();
  const d = MK.Interaction.strokeDetector.create({ s: 1 });
  let on = null;
  for (let i = 0; i <= 100; i++) { const t = i * 0.02; d.sample(100 + Math.sin(2 * Math.PI * t / 0.75) * 22, 50, t, true); const st = d.update(t); if (st.started && on === null) on = t; }
  check(on !== null && on <= 1.0, 'strokeDetector is pure (no DOM): the same path activates ≤ 1.0 s', on);
  const d2 = MK.Interaction.strokeDetector.create({ s: 1.35 });
  let on2 = null;
  for (let i = 0; i <= 100; i++) { const t = i * 0.02; d2.sample(100 + Math.sin(2 * Math.PI * t / 0.75) * 22 * 1.35, 50, t, true); const st = d2.update(t); if (st.started && on2 === null) on2 = t; }
  check(on2 !== null && on2 <= 1.0, 'size large (s 1.35): the scaled path activates ≤ 1.0 s', on2);
  // timing per update (no allocation; p99 cheap)
  const d3 = MK.Interaction.strokeDetector.create({ s: 1 });
  const times = [];
  for (let i = 0; i < 3000; i++) { const t = i / 60; const a = performance.now(); d3.sample(100 + Math.sin(t * 8) * 22, 50, t, true); d3.update(t); times.push(performance.now() - a); }
  times.sort((a, b) => a - b);
  check(times[Math.floor(times.length * 0.99)] < 0.1, 'detector sample+update p99 < 0.1 ms', times[Math.floor(times.length * 0.99)]);
}

// ------------------------------------------------------------------ M4 prey tracker (§3.12, §5.3 step 1)
// viewport 1280×800, head at (692, 666): the band is y ≥ 710; the kitten covers x 655-790 below the head
const preyEv = (w, t0, ph) => w.log.filter((e) => e.type === 'prey' && e.t > t0 && (!ph || e.phase === ph));
const flick = (x0, x1, y, dur) => (τ) => [x0 + (x1 - x0) * Math.min(1, τ / dur), y];
{
  const w = makeWorld();
  w.move(300, 760); w.step(0.5);
  const t0 = w.path(flick(300, 560, 760, 0.5), 0.5);       // 260 px in 0.5 s (520 px/s), then still
  w.step(1.0);
  const sc = preyEv(w, t0, 'scurry')[0], fr = preyEv(w, t0, 'freeze')[0];
  check(sc && fr && fr.t - (t0 + 0.5) >= 0.33 && fr.t - (t0 + 0.5) <= 0.45 && Math.abs(fr.x - 560) < 1 && Math.abs(fr.dx - (560 - 692)) < 1,
    'prey: flick 260 px along the band + pause → scurry, then freeze 0.35 s after the stop (dx from the nose)', { sc, fr });
  w.step(3.2);
  check(preyEv(w, fr ? fr.t : t0, 'gone').length === 1, 'prey: a frozen prey with no moves for 3 s → gone', preyEv(w, t0));
  check(w.input.debug().prey.phase === null && w.input.debug().features.indexOf('prey') >= 0, 'prey: debug().prey + features', w.input.debug().prey);
}
{
  const w = makeWorld();
  w.move(300, 640); w.step(0.5);
  const t0 = w.path(flick(300, 560, 640, 0.5), 0.5); w.step(1.0);       // 120 px higher (out of the band)
  check(preyEv(w, t0).length === 0, 'prey: the same flick 120 px higher → no prey events', preyEv(w, t0));
}
{
  const w = makeWorld();
  w.move(300, 760); w.step(0.5);
  const t0 = w.path(flick(300, 560, 760, 2.6), 2.6); w.step(1.0);       // 100 px/s: slow, never a segment > 150 px/s
  check(preyEv(w, t0).length === 0, 'prey: a slow 100 px/s move along the band → none', preyEv(w, t0));
}
{
  const w = makeWorld();
  w.move(300, 760, { buttons: 1 }); w.step(0.5);
  const t0 = w.path(flick(300, 560, 760, 0.5), 0.5, 0.02, { buttons: 1 }); w.step(1.0);   // a drag (selection / slider)
  check(preyEv(w, t0).length === 0, 'prey: a fast drag with the button down → none', preyEv(w, t0));
}
{
  const w = makeWorld();
  w.move(300, 760, { pointerType: 'touch' }); w.step(0.5);
  const t0 = w.path(flick(300, 560, 760, 0.5), 0.5, 0.02, { pointerType: 'touch' }); w.step(1.0);
  check(preyEv(w, t0).length === 0, 'prey: touch → none', preyEv(w, t0));
}
{
  const w = makeWorld();
  w.move(400, 760); w.step(0.5);
  const t0 = w.path(flick(400, 670, 760, 0.5), 0.5); w.step(1.0);       // stops 22 px from the nose (< 50 px)
  check(preyEv(w, t0, 'freeze').length === 0, 'prey: a freeze within 50 px of the nose → no freeze', preyEv(w, t0));
}
{
  const w = makeWorld();
  w.move(200, 760); w.step(0.5);
  const t0 = w.path(flick(200, 460, 760, 0.5), 0.5);
  w.win.dispatchEvent(new Event('blur')); w.step(1.0);
  check(preyEv(w, t0, 'freeze').length === 0 && preyEv(w, t0, 'gone').length === 1, 'prey: blur while armed → gone, no freeze', preyEv(w, t0));
}
{
  const w = makeWorld();
  w.move(250, 420); w.step(0.5);
  const t0 = w.path((τ) => { const k = Math.min(1, τ / 0.6); return [250 + 200 * k, 420 + 360 * k]; }, 0.6); w.step(1.0);   // a reach down to a link
  check(preyEv(w, t0).length === 0, 'prey: a fast diagonal reach down into the band + stop → none', preyEv(w, t0));
}
{
  // 10 sim minutes of reading: slow drifts and small jumps anywhere, scroll-wheel reading, the pointer often resting
  // in the bottom band; plus a fast flick that keeps moving (no freeze in range) → 0 freezes
  const w = makeWorld();
  const r = rng(77);
  let x = 640, y = 400;
  const t0 = w.t;
  while (w.t - t0 < 600) {
    const mode = r();
    const tx = 80 + r() * 1100, ty = r() < 0.4 ? 720 + r() * 70 : 100 + r() * 600;
    const sp = mode < 0.85 ? 20 + r() * 110 : 40 + r() * 80;          // reading drift: 20-130 px/s
    const d = Math.hypot(tx - x, ty - y), dur = Math.max(0.2, d / sp);
    const x0 = x, y0 = y;
    w.path((τ) => { const k = Math.min(1, τ / dur); return [x0 + (tx - x0) * k, y0 + (ty - y0) * k]; }, dur, 1 / 30);
    x = tx; y = ty;
    w.step(0.5 + r() * 6);
  }
  check(preyEv(w, t0, 'freeze').length === 0, 'prey: 10-min reading trace (drift 20-130 px/s, rests in the band) → 0 freezes', preyEv(w, t0).length);
}
{
  const { MK } = loadMK();
  const p = MK.Interaction.preyTracker.create({ s: 1 });
  const times = [];
  for (let i = 0; i < 6000; i++) { const t = i / 60; const a = performance.now(); p.sample(t, 300 + 200 * Math.sin(t), 760); p.update(t, 300, 760, true); times.push(performance.now() - a); }
  times.sort((a, b) => a - b);
  check(times[Math.floor(times.length * 0.99)] < 0.1, 'prey tracker sample+update p99 < 0.1 ms', times[Math.floor(times.length * 0.99)]);
}

// ------------------------------------------------------------------ report

// ------------------------------------------------------------------ [ROAM] the kitten anywhere on the page (ROAM-DESIGN §1.4)
// The same input with the canvas mid-page (top-left third, 1280 x 800): hover, click, stroke and carry work on the kitten
// wherever it is; presses next to it (inside the canvas rect, outside the silhouette) are not the kitten's; no prey up there.
{
  const DX = 300 - 500, DY = 150 - 560;          // canvas (500, 560) → (300, 150)
  const H2 = { x: HEAD.x + DX, y: HEAD.y + DY };
  const env = loadMK();
  const { MK, win } = env;
  const canvas = counted(new EventTarget(), env.tally);
  canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
  const overlay = { canvas, left: 300, top: 150, W: 384, H: 240, interactive: false, cursorKind: 'grab',
    setInteractive(v) { this.interactive = !!v; }, setCursor(k) { this.cursorKind = k; }, get cursor() { return this.interactive ? this.cursorKind : 'default'; } };
  const input = MK.Interaction.create({ overlay, hit: (x, y) => kittenHit(x - DX, y - DY), neckBaseY: () => (800 - NECK_Y_PX) / 9.6, head: () => [H2.x, H2.y] });
  const log = []; let t = 0;
  const frame = () => { t += DT; for (const e of input.frame(DT, true)) log.push({ t, ...e }); };
  const step = (sec) => { for (let i = 0; i < Math.round(sec / DT); i++) frame(); };
  const move = (x, y, p = {}) => win.dispatchEvent(ev('pointermove', { clientX: x, clientY: y, ...p }));
  const all = (ty, after = -1) => log.filter((e) => e.type === ty && e.t > after);
  // hover onto the body: interactive (grab cursor) only over the kitten
  move(H2.x - 200, H2.y); step(0.2);
  const offBefore = overlay.interactive;
  move(690 + DX, 740 + DY); step(0.2);
  const onBody = overlay.interactive;
  move(520 + DX, 600 + DY); step(0.2);   // inside the canvas rect, not the kitten
  check(!offBefore && onBody && !overlay.interactive, 'ROAM mid-page: the canvas takes the pointer only over the kitten (clicks next to it reach the page)');
  // click on the kitten
  input.synth.press(690 + DX, 740 + DY); frame(); input.synth.release(); frame();
  const ck = all('click');
  check(ck.length === 1 && Math.abs(ck[0].x - (690 + DX)) < 1e-9 && Math.abs(ck[0].y - (740 + DY)) < 1e-9, 'ROAM mid-page: a click on the kitten → click at the page point', ck[0]);
  // a press next to the kitten (inside the canvas rect) is not a kitten click
  const n0 = all('click').length;
  // (the canvas is pointer-events: none there, so only the window sees the press)
  move(520 + DX, 600 + DY, { buttons: 1 }); win.dispatchEvent(ev('pointerdown', { clientX: 520 + DX, clientY: 600 + DY, buttons: 1 })); frame();
  win.dispatchEvent(ev('pointerup', { clientX: 520 + DX, clientY: 600 + DY })); frame(); step(0.3);
  check(all('click').length === n0 && all('drag-start').length === 0, 'ROAM mid-page: a press next to the kitten (window only) is not a kitten click');
  step(0.6);
  // stroke the head → pet-start
  move(H2.x + 30, H2.y); frame();
  const t0 = t;
  const dur = input.synth.stroke({ x: H2.x, y: H2.y, amp: 22, period: 0.75, dur: 2 });
  step(dur);
  const ps = all('pet-start', t0)[0];
  check(ps && ps.t - t0 <= 1.0, 'ROAM mid-page: stroking the head → pet-start ≤ 1.0 s', ps && ps.t - t0);
  step(1.5);
  // carry: press + drag + release far up the page → drag-start / drag-move / drag-end with the release point
  input.synth.press(690 + DX, 740 + DY); frame();
  for (let i = 1; i <= 15; i++) { input.synth.move(690 + DX + i * 8, 740 + DY - i * 3); frame(); }
  input.synth.release(); frame();
  const de = all('drag-end');
  check(all('drag-start').length === 1 && all('drag-move').length >= 5 && de.length === 1 && Math.abs(de[0].x - (690 + DX + 120)) < 1e-6,
    'ROAM mid-page: press + drag + release → drag-start, drag-move, drag-end at the release point', de[0]);
  check(all('prey').length === 0, 'ROAM mid-page: no prey events from pointer moves up the page');
  input.dispose();
}

const fails = results.filter((r) => !r.ok);
if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 1));
else {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.msg}${r.ok ? '' : '  ' + JSON.stringify(r.detail)}`);
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
}
process.exit(fails.length ? 1 : 0);
