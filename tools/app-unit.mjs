#!/usr/bin/env node
// tools/app-unit.mjs — App brain + interaction unit tests (node, no browser), on a manual clock with
// tools/app-fake-animator.mjs. Covers DESIGN §2.1/2.2/2.4 and the review must-fixes 1, 4 (fallback), 8, 9.
//
//   node tools/app-unit.mjs            → prints a pass/fail list, exit 1 on any failure
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createFakeAnimator, HOVER_KINDS } from './app-fake-animator.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (ok, msg, detail) => { results.push({ ok: !!ok, msg, detail }); };

function loadMK() {
  const win = new EventTarget();
  const doc = new EventTarget();
  doc.visibilityState = 'visible';
  doc.documentElement = { clientWidth: 1280, clientHeight: 800 };
  const ctx = vm.createContext({ console, EventTarget, Event, Math, Promise, window: win, document: doc, performance });
  ctx.globalThis = ctx;
  for (const f of ['extension/engine/math.js', 'extension/app/interaction.js', 'extension/app/brain.js']) {
    vm.runInContext(readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return { MK: ctx.MochiKitten, win, doc };
}

function ev(type, props) {
  const e = new Event(type);
  const all = { isPrimary: true, pointerType: 'mouse', buttons: 0, button: 0, pointerId: 1, timeStamp: 0, ...props };
  for (const k of Object.keys(all)) Object.defineProperty(e, k, { value: all[k] });
  return e;
}

/** A world: fake animator + brain + interaction; the kitten "body" is a 60×60 px box around its x. */
function makeWorld(o = {}) {
  const { MK, win, doc } = loadMK();
  if (o.hoverKinds) MK.Animator = { HOVER_KINDS: o.hoverKinds };
  const anim = createFakeAnimator({ supports: o.supports || 'all', lateInterrupt: o.lateInterrupt, hoverDur: o.hoverDur });
  const pxPerCm = 9.6;
  const homeX = o.homeX ?? 100;
  anim.setPosition(homeX);
  const canvas = new EventTarget();
  canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
  const overlay = { canvas, interactive: false, setInteractive(v) { this.interactive = v; } };
  let hits = 0, frameHits = 0;
  const kittenPx = () => anim.position.x * pxPerCm;
  const hit = (x, y) => { hits++; frameHits++; return Math.abs(x - kittenPx()) < 30 && Math.abs(y - 740) < 30 ? 'body' : null; };
  const input = MK.Interaction.create({ overlay, hit });
  const brain = MK.Brain.create({ anim, seed: o.seed || 7, reduced: !!o.reduced });
  const vwCm = (o.vw || 1280) / pxPerCm;
  let minX = 11, maxX = vwCm - 11;
  let hx = homeX;
  if (maxX - minX < 24) { minX = maxX = hx = vwCm / 2; anim.setPosition(hx); }
  brain.setWorld({ vwCm, homeX: hx, minX, maxX });
  const ctx = { cursor: null, over: false, hitNow: input.hitNow, disarm: input.disarm };
  let maxFrameHits = 0;
  const log = [];
  let lastLabel = null;
  const w = {
    MK, anim, brain, input, win, doc, canvas, overlay, log,
    get hits() { return hits; },
    get maxFrameHits() { return maxFrameHits; },
    kittenPx,
    async step(sec, fps = 60) {
      const n = Math.round(sec * fps);
      for (let i = 0; i < n; i++) {
        frameHits = 0;
        const evs = input.frame(1 / fps, brain.moving);
        ctx.over = input.over;
        ctx.cursor = input.has ? [input.x / pxPerCm, (800 - input.y) / pxPerCm, 18] : null;
        brain.update(1 / fps, evs, ctx);
        anim.update(1 / fps);
        maxFrameHits = Math.max(maxFrameHits, frameHits);
        if (brain.label !== lastLabel) { log.push([anim.time, brain.label]); lastLabel = brain.label; }
        await null; await null; // let promise continuations run (like real microtasks between frames)
      }
    },
    move(x, y) { win.dispatchEvent(ev('pointermove', { clientX: x, clientY: y })); },
    async click(x, y) {
      w.move(x, y);
      await w.step(1 / 60);
      win.dispatchEvent(ev('pointerdown', { clientX: x, clientY: y }));
      canvas.dispatchEvent(ev('pointerdown', { clientX: x, clientY: y }));
      await w.step(0.06);
      win.dispatchEvent(ev('pointerup', { clientX: x, clientY: y }));
      canvas.dispatchEvent(ev('pointerup', { clientX: x, clientY: y, timeStamp: 60 }));
    },
    hoverActions() { return anim.requests.filter((r) => HOVER_KINDS.includes(r[0])); },
  };
  return w;
}

const KY = 740;

// 1. dwell timing
{
  const w = makeWorld();
  w.move(w.kittenPx(), KY);
  await w.step(0.43);
  check(w.hoverActions().length === 0, 'dwell: no action before 0.45 s of rest');
  await w.step(0.05);
  check(w.hoverActions().length === 1 && w.hoverActions()[0][0] === 'dance', 'dwell: one action after 0.45 s; first hover = dance', w.hoverActions().map((r) => r[0]));
  check(w.maxFrameHits <= 1, 'at most one hit test per frame', w.maxFrameHits);
}
// 2. moving > 12 px restarts the dwell
{
  const w = makeWorld();
  const x = w.kittenPx();
  w.move(x - 20, KY);
  for (let i = 0; i < 6; i++) { await w.step(0.2); w.move(x - 20 + (i % 2 ? 0 : 13), KY); }
  check(w.hoverActions().length === 0, 'dwell: moving > 12 px every 0.2 s never triggers');
  await w.step(0.5);
  check(w.hoverActions().length === 1, 'dwell: resting afterwards triggers');
}
// 3. press freezes the dwell
{
  const w = makeWorld();
  w.move(w.kittenPx(), KY);
  await w.step(0.1);
  w.win.dispatchEvent(ev('pointerdown', { clientX: w.kittenPx(), clientY: KY }));
  await w.step(1.0);
  check(w.hoverActions().length === 0, 'press anywhere freezes the dwell');
}
// 4. click, then a still pointer for 12 s → wander, 0 hover actions (review must-fix 1)
{
  const w = makeWorld();
  const x = w.kittenPx();
  w.move(x - 3, KY);
  await w.step(0.15);
  await w.click(x, KY);
  await w.step(0.1);
  check(w.brain.behaviour === 'wander' && w.anim.requests.some((r) => r[0] === 'wander'), 'click → anim.request("wander")');
  const wr = w.anim.requests.find((r) => r[0] === 'wander');
  check(wr && Math.abs(wr[1].homeX - 100) < 1e-9 && wr[1].duration === 10 && wr[1].seed > 0 && Array.isArray(wr[1].lookAt), 'wander opts {homeX, seed, duration:10, lookAt}', wr && wr[1]);
  await w.step(12);
  check(w.brain.behaviour === 'home', 'wander ended → home', w.brain.behaviour);
  check(w.hoverActions().length === 0, 'still pointer after the click: 0 hover actions in 12 s', w.hoverActions().map((r) => r[0]));
  const last = w.brain.info().wander.last;
  check(last && last.result === 'done' && last.homeErrCm < 0.5, 'wander.last recorded (done, home error)', last);
  // now a real move > 12 px off and back arms again
  w.move(x + 200, KY); await w.step(0.3); w.move(x, KY); await w.step(0.6);
  check(w.hoverActions().length === 1, 'after a real leave + return the hover works again');
}
// 5. bag: 30 hovers, no immediate repeats, every kind before any appears 3 times
{
  const w = makeWorld({ hoverKinds: HOVER_KINDS, hoverDur: 0.5 });
  const x = w.kittenPx();
  const seq = [];
  for (let i = 0; i < 30; i++) {
    w.move(x + (i % 2 ? 1 : -1) * 2, KY);
    await w.step(0.5);
    const a = w.hoverActions();
    if (a.length) seq.push(a[a.length - 1][0]);
    await w.step(0.6);
    w.move(x + 300, KY); await w.step(0.25);
  }
  const hov = [];
  for (const r of w.hoverActions()) hov.push(r[0]);
  let rep = 0; for (let i = 1; i < hov.length; i++) if (hov[i] === hov[i - 1]) rep++;
  check(hov.length >= 30 && hov[0] === 'dance', 'bag: one action per hover, first = dance', hov.length);
  check(rep === 0, 'bag: no immediate repeat over 30 hovers', hov.join(','));
  const counts = {}; let ok = true; const seen = new Set();
  const MAIN = HOVER_KINDS.filter((k) => !w.MK.Brain.MAIN_EXCLUDE.includes(k));
  for (const k of hov) { counts[k] = (counts[k] || 0) + 1; seen.add(k); if (counts[k] >= 3 && seen.size < MAIN.length) ok = false; }
  check(ok && MAIN.every((k) => seen.has(k)), 'bag: every main-bag kind appears before any kind appears 3 times (B3, 10 lively kinds)', counts);
  check(!hov.includes('slowBlink'), 'bag (I4): slowBlink is never drawn from the main bag', counts);
}
// 5b. I4: slowBlink still appears as a calm extra (pointer keeps resting)
{
  let seenExtra = false;
  for (let s = 1; s <= 12 && !seenExtra; s++) {
    const w = makeWorld({ hoverKinds: HOVER_KINDS, hoverDur: 1.0, seed: s });
    w.move(w.kittenPx(), KY);
    await w.step(16);
    const a = w.hoverActions().map((r) => r[0]);
    if (a.slice(1).includes('slowBlink')) seenExtra = true;
  }
  check(seenExtra, 'I4: slowBlink still drawn as a calm extra while the pointer rests');
}
// 5c. a kind whose supports() turns true mid-session joins at the next bag refill
{
  const base = ['dance', 'pawLifts', 'headTilt', 'bat', 'groom', 'stretch', 'knead', 'slowBlink', 'wander', 'walkPath', 'perk', 'sniff', 'lookAround', 'lookAbout', 'walkTo', 'sit', 'stand'];
  const w = makeWorld({ hoverKinds: HOVER_KINDS, hoverDur: 0.5, supports: base });
  const x = w.kittenPx();
  const hover = async () => { w.move(x + 2, KY); await w.step(0.5); w.move(x - 1, KY); await w.step(0.6); w.move(x + 300, KY); await w.step(0.25); };
  for (let i = 0; i < 4; i++) await hover();
  const before = w.hoverActions().map((r) => r[0]);
  w.anim.supportSet.add('pounceInPlace');
  for (let i = 0; i < 16; i++) await hover();
  const after = w.hoverActions().map((r) => r[0]).slice(before.length);
  const firstNew = after.indexOf('pounceInPlace');
  check(!before.includes('pounceInPlace') && firstNew >= 0 && firstNew <= 7 + 7, 'a kind flipping supports() mid-session joins the next bag refill', { before, after });
  check(!w.hoverActions().some((r) => r[0] === 'wiggle' || r[0] === 'roll'), 'unsupported kinds are never requested', after);
}
// 6. pointer keeps resting → ≤ 2 calm extras
{
  const w = makeWorld({ hoverDur: 1.5 });
  w.move(w.kittenPx(), KY);
  await w.step(20);
  const a = w.hoverActions().map((r) => r[0]);
  check(a[0] === 'dance' && a.length === 3 && a.slice(1).every((k) => w.MK.Brain.CALM.includes(k)), 'resting: dance + exactly 2 calm extras in 20 s', a);
  const gaps = w.hoverActions().map((r) => r[2]);
  check(gaps.length < 2 || gaps[1] - gaps[0] >= 1.5 + 3.4, 'first extra ≥ 3.5 s after the previous action ended', gaps);
}
// 7. click during a hover action, the old promise resolves 'interrupted' LATE → the wander keeps running
{
  const w = makeWorld({ lateInterrupt: true });
  const x = w.kittenPx();
  w.move(x, KY);
  await w.step(0.6);
  check(w.brain.behaviour === 'hover', 'hover action running');
  await w.click(x + 2, KY);
  await w.step(1.0);
  check(w.brain.behaviour === 'wander', 'late "interrupted" from the hover action does not end the wander', w.brain.behaviour);
  check(w.brain.info().hover.last && w.brain.info().hover.last.result === 'interrupted', 'hover.last.result = interrupted');
  const nReq = w.anim.requests.length;
  w.brain.dispose(); w.input.dispose();
  await w.step(13);
  check(w.anim.requests.length === nReq, 'after dispose mid-wander: no further animator requests', w.anim.requests.slice(nReq).map((r) => r[0]));
}
// 8. click during the wander → glance only
{
  const w = makeWorld();
  const x = w.kittenPx();
  w.move(x, KY); await w.step(0.1);
  await w.click(x, KY);
  await w.step(3);
  const n = w.anim.requests.length;
  const kx = w.kittenPx();
  w.move(kx, KY); await w.step(0.05);
  await w.click(kx, KY);
  await w.step(0.2);
  check(w.anim.requests.length === n && w.brain.behaviour === 'wander', 'click during the wander: no new request', w.anim.requests.slice(n).map((r) => r[0]));
  check(Array.isArray(w.anim.look), 'click during the wander: glance (look target set)');
  await w.step(1.0);
  check(w.anim.look === null, 'glance released after 0.8 s');
}
// 9. blur / hidden then back without a move → no action (review must-fix 9)
{
  const w = makeWorld();
  w.move(w.kittenPx(), KY);
  await w.step(0.2);
  w.win.dispatchEvent(new Event('blur'));
  await w.step(0.1);
  w.win.dispatchEvent(new Event('focus'));
  await w.step(2);
  check(w.hoverActions().length === 0, 'blur before the dwell, return without moving: no action');
  w.doc.visibilityState = 'hidden'; w.doc.dispatchEvent(new Event('visibilitychange'));
  w.doc.visibilityState = 'visible'; w.doc.dispatchEvent(new Event('visibilitychange'));
  w.move(w.kittenPx(), KY); // same coordinates as before: Chrome's fake move after a tab switch
  await w.step(2);
  check(w.hoverActions().length === 0, 'tab hidden/visible + a same-coordinate move: no action');
}
// 10. body moving under a still pointer does not arm / disarm the hover
{
  const w = makeWorld();
  w.move(w.kittenPx() + 200, KY); // pointer off the kitten, still
  await w.step(0.2);
  w.anim.setPosition(w.anim.position.x + 200 / 9.6); // the kitten moves under the still pointer
  await w.step(2);
  check(w.hoverActions().length === 0 && !w.input.over, 'kitten moving under a still pointer never starts a hover');
}
// 11. fallback wander (animator without 'wander'): targets in bounds, home in ≈ 10 s
{
  const res = [];
  for (const vw of [1280, 900, 700, 420]) {
    for (let s = 1; s <= 6; s++) {
      const vwCm = vw / 9.6;
      const w = makeWorld({ supports: 'legacy', seed: s, vw, homeX: Math.min(vwCm - 21, Math.max(21, vwCm * (s % 3) / 2)) });
      const x = w.kittenPx();
      w.move(x, KY); await w.step(0.05);
      await w.click(x, KY);
      await w.step(1 / 60);
      let t = 0; let minX = 1e9, maxX = -1e9;
      while (w.brain.behaviour === 'wander' && t < 25) { await w.step(0.1); t += 0.1; minX = Math.min(minX, w.anim.position.x); maxX = Math.max(maxX, w.anim.position.x); }
      const b = w.brain.world;
      const last = w.brain.info().wander.last;
      res.push({ vw, s, t: +t.toFixed(1), homeT: last && last.homeT, inB: minX >= b.minX - 1e-6 && maxX <= b.maxX + 1e-6, mode: last && last.mode, err: last && +last.homeErrCm.toFixed(2), span: +(maxX - minX).toFixed(1) });
    }
  }
  check(res.every((r) => r.inB), 'fallback wander: root stays in bounds', res.filter((r) => !r.inB));
  const walk = res.filter((r) => r.mode === 'fallback-legs');
  check(walk.length >= 12, 'fallback wander ran in walking mode for the wide viewports', res.map((r) => r.mode));
  check(walk.every((r) => r.homeT !== null && r.homeT >= 8.8 && r.homeT <= 11.2 && r.err < 0.5), 'fallback wander: home at 10 ± 1.2 s, error < 0.5 cm', walk);
  const narrow = res.filter((r) => r.vw === 420);
  check(narrow.every((r) => r.mode === 'fallback-reduced' && r.span < 0.5 && r.t <= 3.6), 'narrow viewport: in-place look-about ≤ 3.5 s', narrow);
}
// 12. reduced motion: hover kinds limited, wander delegated to the animator unchanged
{
  const w = makeWorld({ reduced: true });
  const kinds = w.brain.actions();
  check(kinds.every((k) => w.MK.Brain.REDUCED_OK.includes(k)) && !kinds.includes('dance'), 'reduced: hover bag has only calm kinds', kinds);
  const seq = [];
  const x = w.kittenPx();
  for (let i = 0; i < 12; i++) { w.move(x + (i % 2 ? 1 : -1) * 2, KY); await w.step(0.5); w.move(x - 1, KY); await w.step(2.8); w.move(x + 300, KY); await w.step(0.3); }
  for (const r of w.hoverActions()) seq.push(r[0]);
  check(seq.length >= 6 && seq.every((k) => w.MK.Brain.REDUCED_OK.includes(k)), 'reduced: every hover draws a calm kind (bag policy unchanged by I4)', seq);
}

// =====================================================================================================================
// M3 (BRIEF §4.6): the brain driven directly with §1.3 events and ctx fields on the fake animator (independent of the
// interaction.js build). Every M3 check prints its label with an "M3" prefix.
// =====================================================================================================================
const M3 = process.argv.includes('--m2') ? null : {};
const SEEDS = +(process.argv.find((a) => a.startsWith('--seeds='))?.slice(8) || 200);

function brainWorld(o = {}) {
  const { MK } = loadMK();
  const anim = createFakeAnimator({ supports: o.supports || 'all', dur: o.dur, reduced: !!o.reduced, seed: o.seed || 7, hoverDur: o.hoverDur });
  const pxPerCm = 9.6;
  const vwCm = (o.vw || 1280) / pxPerCm;
  const minX = 11, maxX = vwCm - 11;
  const homeX = o.homeX ?? 60;
  anim.setPosition(homeX);
  const vocals = [], homes = [], users = [];
  const brain = MK.Brain.create({
    anim, seed: o.seed || 7, reduced: !!o.reduced,
    onVocal: (k, v) => { vocals.push([k, v && v.level, anim.time]); anim.vocalize(k, v); },
    onHomeChange: (x) => homes.push([x, anim.time]),
  });
  brain.setWorld({ vwCm, homeX, minX, maxX, floorCm: o.floorCm ?? (maxX - minX), pxPerCm,
    homeMin: o.homeMin ?? 21, homeMax: o.homeMax ?? vwCm - 21 });
  brain.setSettings({ roam: o.roam ?? true, sound: true });
  const ctx = { cursor: null, over: false, hitNow: () => null, disarm() {}, cursorDist: Infinity,
    calm: { scrollT: 1e9, keyT: 1e9, selecting: false, nearMoveT: 1e9 },
    pet: { active: false, level: 0, hand: null, sessions: 0 }, pointerType: 'mouse', buttons: 0 };
  const queue = [];
  const labels = [];
  const reqLog = [];   // [frame, kind]
  let frame = 0;
  let lastLabel = null;
  const w = {
    MK, anim, brain, ctx, vocals, homes, users, labels,
    get frame() { return frame; },
    get t() { return anim.time; },
    event(e) { queue.push(e); if (/^(click|drag-start|drag-move|drag-end|pet-start)$/.test(e.type)) users.push(anim.time); },
    park(px) { ctx.cursorDist = px; ctx.cursor = Number.isFinite(px) ? [anim.position.x + px / pxPerCm, 10, 18] : null; },
    nearMove(px) { w.park(px); ctx.calm.nearMoveT = 0; },
    async step(sec, fps = 60, each) {
      const n = Math.round(sec * fps);
      const dt = 1 / fps;
      for (let i = 0; i < n; i++) {
        if (each) each(w, dt);
        brain.update(dt, queue.splice(0), ctx);
        anim.update(dt);
        frame++;
        const c = ctx.calm; c.scrollT += dt; c.keyT += dt; c.nearMoveT += dt;
        if (brain.label !== lastLabel) { labels.push([anim.time, brain.label]); lastLabel = brain.label; }
        await null; await null;
      }
    },
    async until(pred, max = 60, fps = 60) { const n = Math.round(max * fps); for (let i = 0; i < n && !pred(w); i++) await w.step(1 / fps, fps); return pred(w); },
    reqs(kind, t0 = -1) { return anim.requests.filter((r) => (!kind || r[0] === kind) && r[2] >= t0); },
    reqAfter(t0) { return anim.requests.filter((r) => r[2] >= t0 - 1e-9).map((r) => r[0]); },
    petOn(level = 0.8, part = 'head') { ctx.pet.active = true; ctx.pet.level = level; ctx.pet.hand = { part, point: [anim.position.x, 11, 2] }; },
    petOff() { ctx.pet.active = false; ctx.pet.level = 0; ctx.pet.hand = null; },
  };
  return w;
}
const FR = 1 / 60;
const within = (t, t0, frames = 3) => t !== undefined && t >= t0 - 1e-9 && t - t0 <= frames * FR + 1e-6;
/** First request of `kind` at or after t0: its time, or undefined. */
const firstReq = (w, kind, t0) => { const r = w.anim.requests.find((q) => q[0] === kind && q[2] >= t0 - 1e-9); return r ? r[2] : undefined; };

/** Bring a fresh world to a given state. */
async function toSleepPhase(w, phase) {
  // cursor unknown (far from the start), no input: loaf at 30, sleep request at 45
  await w.until(() => w.brain.behaviour === 'sleep', 60, 30);
  if (phase === 'settle') return;
  await w.until(() => w.anim.state === phase, 60, 30);
}
const sleepWorld = (o = {}) => brainWorld({ roam: false, dur: { drowsy: 14, lie: 4, ...(o.dur || {}) }, ...o });

if (M3) {
  // ------------------------------------------------------------------ task 0: fake animator surface
  {
    const w = brainWorld();
    const a = w.anim;
    const kinds = ['loaf', 'sleep', 'wake', 'yawn', 'stretchWake', 'groomSit', 'roamTo', 'shift', 'pickup', 'drop'];
    check(kinds.every((k) => a.supports(k)) && typeof a.vocalize === 'function' && typeof a.setPetting === 'function'
      && typeof a.dragTo === 'function' && a.hangLow > 0 && a.debug.sleep, 'M3 task0: fake animator has every §1.2 M3 kind and API');
  }

  // ------------------------------------------------------------------ task 1: matrix rows
  // row 1: home sit
  {
    let w = brainWorld(); await w.step(1);
    let t0 = w.t; w.event({ type: 'click', x: 600, y: 740, n: 1 }); await w.step(0.1);
    check(within(firstReq(w, 'wander', t0), t0) && w.vocals.length === 1 && ['mew', 'meow'].includes(w.vocals[0][0]), 'M3 row1: sit × click → wander + mew/meow ≤ 3 frames', w.vocals);
    w = brainWorld(); await w.step(1);
    t0 = w.t;
    for (let i = 1; i <= 3; i++) { w.event({ type: 'click', x: 600, y: 740, n: i }); await w.step(0.3); }
    await w.step(1);
    check(w.reqs('wander').length === 1 && w.vocals.filter((v) => v[0] === 'trill').length === 1, 'M3 row1: sit × 3 rapid clicks → one wander + trill', { v: w.vocals, n: w.reqs('wander').length });
    w = brainWorld(); await w.step(1); t0 = w.t; w.event({ type: 'drag-start', x: 600, y: 740 }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0) && w.brain.label === 'carried', 'M3 row1: sit × drag-start → pickup, label carried');
    w = brainWorld(); await w.step(1); t0 = w.t; w.event({ type: 'hover-rest', x: 600, y: 740 }); await w.step(0.1);
    check(within(firstReq(w, 'dance', t0), t0), 'M3 row1: sit × hover-rest → hover action (dance)');
    w = brainWorld(); await w.step(1); t0 = w.t; w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.5);
    check(w.brain.behaviour === 'pet' && w.anim.petLog.length && w.anim.petLog[0][1] && w.anim.petLog[0][1].part === 'head' && w.reqAfter(t0).length === 0,
      'M3 row1: sit × pet-start → pet, setPetting(level, hand), no request', w.reqAfter(t0));
    w = brainWorld(); await w.step(1); t0 = w.t; w.ctx.calm.scrollT = 0; await w.step(3);
    check(w.reqAfter(t0).length === 0 && w.brain.behaviour === 'home', 'M3 row1: sit × scroll → nothing');
  }
  // row 2: self acts
  for (const act of ['groom', 'roam', 'yawn']) {
    const mk = async () => { const w = brainWorld(); await w.step(2); w.brain.request('quiet', { t: 25 }); w.brain.request('act', { kind: act }); await w.step(0.2); return w; };
    let w = await mk();
    const ok0 = w.brain.behaviour === 'idle' && w.brain.label === `idle-${act}`;
    let t0 = w.t; w.event({ type: 'click', x: 600, y: 740, n: 1 }); await w.step(0.1);
    check(ok0 && within(firstReq(w, 'wander', t0), t0) && w.vocals.length === 1, `M3 row2: ${act} × click → wander + mew`, w.brain.label);
    w = await mk(); t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0), `M3 row2: ${act} × drag-start → pickup`);
    w = await mk(); t0 = w.t; w.event({ type: 'hover-rest' }); await w.step(0.1);
    if (act === 'roam') {
      await w.step(8);
      check(!w.anim.requests.some((r) => HOVER_KINDS.includes(r[0]) && r[2] >= t0), 'M3 row2: roam × hover-rest → ignored');
    } else {
      const during = w.anim.requests.some((r) => HOVER_KINDS.includes(r[0]) && r[2] >= t0);
      await w.until(() => w.brain.behaviour === 'hover', 12);
      check(!during && w.brain.behaviour === 'hover', `M3 row2: ${act} × hover-rest → hover after the act (pendingRest)`);
    }
    w = await mk(); t0 = w.t; w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.1);
    if (act === 'roam') check(w.brain.behaviour === 'idle' && !w.anim.petLog.length, 'M3 row2: roam × pet-start → ignored');
    else check(w.brain.behaviour === 'pet' && within(firstReq(w, 'sit', t0), t0), `M3 row2: ${act} × pet-start → pet (act cut to the sit)`);
    w = await mk(); t0 = w.t; w.ctx.calm.scrollT = 0; await w.step(0.1);
    const still = w.brain.behaviour === 'idle' && w.reqAfter(t0).length === 0;
    if (act === 'roam') {
      await w.until(() => w.brain.behaviour === 'home', 10);
      check(still && w.reqs('roamTo').length === 1, 'M3 row2: roam × scroll → the roam finishes its leg');
    } else check(still, `M3 row2: ${act} × scroll → the act continues`);
  }
  {
    // roam calm: no roam start within 4 s of a scroll (many seeds, scroll every 3.5 s)
    let bad = 0, roams = 0;
    for (let s = 1; s <= 20; s++) {
      const w = brainWorld({ seed: s });
      let lastScroll = -1e9;
      await w.step(28, 30, (ww) => { if (ww.t - lastScroll >= 3.5 && ww.t > 3) { ww.ctx.calm.scrollT = 0; lastScroll = ww.t; } });
      for (const r of w.reqs('roamTo')) { roams++; if (r[2] - lastScroll < 4 && r[2] >= lastScroll) bad++; }
    }
    check(bad === 0 && roams === 0, 'M3 row2/R1: no roam within 4 s of a scroll (scrolls every 3.5 s → 0 roams)', { bad, roams });
  }
  // row 3: loaf
  {
    const mk = async () => { const w = brainWorld({ roam: false }); w.park(250); await w.step(2); w.brain.request('loaf'); await w.step(2); return w; };
    let w = await mk();
    const ok0 = w.anim.state === 'loaf' && w.brain.behaviour === 'home';
    let t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.1);
    check(ok0 && within(firstReq(w, 'wander', t0), t0), 'M3 row3: loaf × click → wander (rise in the animator)');
    w = await mk(); t0 = w.t; w.event({ type: 'hover-rest' }); await w.step(0.1);
    check(within(firstReq(w, 'dance', t0), t0), 'M3 row3: loaf × hover-rest → hover action');
    w = await mk(); t0 = w.t; w.petOn(); w.event({ type: 'pet-start', part: 'back' }); await w.step(1);
    check(w.brain.behaviour === 'pet' && w.anim.state === 'loaf' && w.reqAfter(t0).length === 0 && w.brain.label === 'purr', 'M3 row3: loaf × pet-start → pet, stays loafed, purrs', w.brain.label);
    w = await mk(); const q0 = w.brain.info().idle.quiet; t0 = w.t; w.nearMove(120); await w.step(1 / 60);
    const q1 = w.brain.info().idle.quiet; await w.step(1.1);
    check(q0 > 3 && q1 < 0.05 && firstReq(w, 'sit', t0) >= t0 + 0.95, 'M3 row3: loaf × near move → quiet reset, sit up after 1 s', { q0, q1, sit: firstReq(w, 'sit', t0) - t0 });
    w = await mk(); t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0), 'M3 row3: loaf × drag-start → pickup');
  }
  // rows 4-6: sleep sub-phases
  for (const ph of ['settle', 'drowsy', 'lie', 'sleep']) {
    const mk = async () => { const w = sleepWorld({ dur: { settle: 1.75 } }); if (ph === 'settle') { w.brain.request('quiet', { t: 40, far: 30 }); w.brain.request('loaf'); await w.step(0.05); w.brain.request('sleep'); await w.step(0.3); } else await toSleepPhase(w, ph); return w; };
    // the fake starts 'sleep' with skipLoaf when loafed; for 'settle' force a settle by sleeping from the sit
    const mkSettle = async () => { const w = sleepWorld(); await w.step(1); w.brain.request('sleep'); await w.step(0.3); return w; };
    const make = ph === 'settle' ? mkSettle : mk;
    let w = await make();
    const lab = w.brain.label;
    // near move held 0.3 s
    let t0 = w.t; w.nearMove(100); await w.step(0.25); const early = w.reqAfter(t0).length; await w.step(0.1);
    const r = w.reqAfter(t0);
    if (ph === 'settle' || ph === 'drowsy') check(early === 0 && r[0] === 'loaf' && w.brain.behaviour === 'home' && w.brain.info().idle.quiet < 0.5, `M3 row4: ${ph} (${lab}) × near move held 0.3 s → loaf, quiet reset`, r);
    else if (ph === 'lie') check(early === 0 && r[0] === 'wake' && w.reqs('wake', t0)[0][1].mode === 'approach' && w.reqs('wake', t0)[0][1].stretch === false && w.reqs('wake', t0)[0][1].end === 'sit', `M3 row5: lie × near move → wake approach {stretch:false, end:sit}`, r);
    else {
      const stir = w.reqs('wake', t0)[0];
      await w.step(1.2);
      const appr = w.reqs('wake', t0).find((q) => q[1].mode === 'approach');
      check(early === 0 && stir && stir[1].mode === 'stir' && appr && Math.abs(appr[2] - stir[2] - 1.2) < 0.05, 'M3 row6: sleep × near move held → stir, then approach at 1.2 s', w.reqs('wake', t0).map((q) => [q[1].mode, +(q[2] - t0).toFixed(2)]));
      // leaving at 1.0 s → stir only, back to sleep
      w = await make(); t0 = w.t; w.nearMove(100); await w.step(1.0); w.park(400); await w.step(2);
      check(w.reqs('wake', t0).length === 1 && w.anim.state === 'sleep' && w.brain.behaviour === 'sleep', 'M3 row6: sleep × near move leaving at 1.0 s → stir only, back to sleep', w.reqs('wake', t0).map((q) => q[1].mode));
      // 20 s approach guard: a second approach within 20 s only stirs
      await w.step(1); w.event({ type: 'click', n: 1 }); await w.step(0.1); // wake full by click (not pointer-caused)
      const w2 = sleepWorld({ dur: { drowsy: 2, lie: 1, approach: 2, settle: 0.5 } }); await toSleepPhase(w2, 'sleep'); t0 = w2.t; w2.nearMove(100); await w2.step(1.6); await w2.until(() => w2.brain.behaviour === 'home', 12);
      w2.brain.request('sleep'); await w2.until(() => w2.anim.state === 'sleep', 30, 30);
      const t1 = w2.t; w2.nearMove(100); await w2.step(1.6);
      const modes = w2.reqs('wake', t1).map((q) => q[1].mode);
      check(t1 - t0 < 20 && modes.join() === 'stir', 'M3 row6: second pointer approach within 20 s only stirs', { modes, dt: t1 - t0 });
    }
    // pet-start
    w = await make(); t0 = w.t; w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.1);
    if (ph === 'settle' || ph === 'drowsy') check(w.brain.behaviour === 'pet' && firstReq(w, 'loaf', t0) !== undefined, `M3 row4: ${ph} × pet-start → loaf + pet`);
    else if (ph === 'lie') { const q = w.reqs('wake', t0)[0]; check(w.brain.behaviour === 'pet' && q && q[1].mode === 'approach' && q[1].end === 'loaf' && q[1].stretch === false, 'M3 row5: lie × pet-start → wake approach {end:loaf} + pet'); }
    else {
      await w.step(5.5);
      const asleep = w.brain.behaviour === 'sleep' && w.anim.state === 'sleep' && w.reqs('wake', t0).length === 0 && w.anim.purring;
      await w.step(0.6);
      const q = w.reqs('wake', t0)[0];
      check(asleep && q && q[1].mode === 'approach' && q[1].end === 'loaf' && q[1].stretch === false && q[1].yawn === false && Math.abs(q[2] - t0 - 6) < 0.1 && w.brain.behaviour === 'pet',
        'M3 row6/task5: sleep × 6 s pet → stays asleep purring, then wake approach {end:loaf, stretch:false, yawn:false} into the pet', q && [q[1], q[2] - t0]);
      await w.until(() => w.anim.state === 'loaf', 10);
      check(w.brain.behaviour === 'pet' && w.anim.state === 'loaf' && w.anim.purring, 'M3 task5: after the pet-wake it keeps purring in the loaf');
    }
    // click
    w = await make(); t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.1);
    const qc = w.reqs('wake', t0)[0];
    const expMode = ph === 'settle' || ph === 'drowsy' ? 'approach' : 'full';
    check(qc && qc[1].mode === expMode && within(qc[2], t0) && (expMode === 'full' || (qc[1].stretch === false && qc[1].end === 'sit')) && !w.reqs('wander', t0).length,
      `M3 row${ph === 'lie' ? 5 : ph === 'sleep' ? 6 : 4}: ${ph} × click → wake ${expMode}, no wander`, qc && qc[1]);
    const tw = w.labels.find((l) => l[1] === 'wake' && l[0] >= t0);
    await w.step(1);
    const mews = w.vocals.filter((v) => v[2] >= t0);
    check(mews.length === 1 && mews[0][0] === 'mew' && mews[0][1] === 0.7 && tw && Math.abs(mews[0][2] - (tw[0] - FR) - 0.4) <= FR + 1e-6,
      `M3 task4: ${ph} × click → exactly one sleepy mew (0.7) 0.4 s ± 1 frame after wake`, { mews, tw });
    if (ph === 'sleep') {
      // 2nd click at 0.7 s → wander after the uncurl
      w = await make(); t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.7); w.event({ type: 'click', n: 2 }); await w.step(1.2);
      const tWander = firstReq(w, 'wander', t0);
      check(tWander !== undefined && tWander >= t0 + 0.69, 'M3 row6: sleep × click, 2nd click at 0.7 s → wander after the uncurl', tWander && tWander - t0);
      w = await make(); t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.3); w.event({ type: 'click', n: 2 }); await w.step(1.2);
      check(firstReq(w, 'wander', t0) === undefined, 'M3 row6: 2nd click before 0.6 s → glance only, no wander');
      // scroll, keydown, still pointer never wake
      w = await make(); t0 = w.t; w.ctx.calm.scrollT = 0; await w.step(1); w.ctx.calm.keyT = 0; await w.step(1); w.park(80); await w.step(3);
      check(w.reqAfter(t0).length === 0 && w.brain.behaviour === 'sleep', 'M3 row6: scroll / keydown / still pointer at 80 px never wake');
      // stir × pet-start → as asleep (stays asleep, purrs)
      w = await make(); t0 = w.t; w.nearMove(100); await w.step(0.4); w.park(400); w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(3);
      check(w.brain.behaviour === 'sleep' && w.anim.purring && w.reqs('wake', t0).map((q) => q[1].mode).join() === 'stir' && w.brain.info().pet.asleep, 'M3 row6: stir × pet-start → stays asleep and purrs');
      // stir × click → full
      w = await make(); t0 = w.t; w.nearMove(100); await w.step(0.5); w.event({ type: 'click', n: 1 }); await w.step(0.1);
      check(w.reqs('wake', t0).map((q) => q[1].mode).join() === 'stir,full', 'M3 row6: stir × click → wake full');
    }
    // drag-start
    w = await make(); t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0) && w.brain.label === 'carried', `M3 row${ph === 'lie' ? 5 : ph === 'sleep' ? 6 : 4}: ${ph} × drag-start → pickup`);
  }
  // row 7: pet
  {
    const mk = async () => { const w = brainWorld({ roam: false }); w.park(100); await w.step(1); w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(1); return w; };
    let w = await mk(); let t0 = w.t; w.petOff(); w.event({ type: 'click', n: 1 }); await w.step(0.1);
    check(within(firstReq(w, 'wander', t0), t0) && w.anim.petLog.some((p) => p[0] === 0 && p[2] >= t0), 'M3 row7: pet × click → wander, petting ends');
    w = await mk(); t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0), 'M3 row7: pet × drag-start → pickup');
    w = await mk(); t0 = w.t; w.event({ type: 'hover-rest' }); await w.step(0.5);
    check(w.reqAfter(t0).length === 0 && w.brain.behaviour === 'pet', 'M3 row7: pet × hover-rest → ignored');
    w = await mk(); t0 = w.t; w.petOff(); w.event({ type: 'pet-end' }); await w.step(0.5);
    const mid = w.brain.behaviour;
    await w.step(0.5);
    check(mid === 'pet' && w.brain.behaviour === 'home' && !w.anim.purring && w.brain.info().pet.sessions === 1, 'M3 row7: pet × pet-end → home once the purr goes off', { mid, b: w.brain.behaviour });
  }
  // a stroke that began during a wander becomes a pet when the wander ends (no second pet-start event)
  {
    const w = brainWorld({ roam: false }); await w.step(1); w.event({ type: 'click', n: 1 }); await w.step(2);
    w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.5);
    const during = w.brain.behaviour;
    await w.until(() => w.brain.behaviour !== 'wander', 15);
    await w.step(0.1);
    check(during === 'wander' && w.brain.behaviour === 'pet' && w.brain.info().pet.sessions === 1, 'M3 row7: a stroke still active when the wander ends → pet', { during, b: w.brain.behaviour });
  }
  // row 8: carried / fall / land
  {
    const mk = async (stage) => {
      const w = brainWorld(); await w.step(1); w.event({ type: 'drag-start' }); await w.step(0.2);
      if (stage === 'carried') { w.anim.dragTo(70, 40); return w; }
      w.anim.dragTo(70, 40); await w.step(0.3, 60, (ww) => ww.anim.dragTo(70, 40));
      w.event({ type: 'drag-end', vx: 0, vy: 0 });
      await w.until(() => w.anim.state === stage, 3);
      return w;
    };
    for (const st of ['carried', 'fall', 'land']) {
      let w = await mk(st); let t0 = w.t; const n0 = w.anim.requests.length;
      w.event({ type: 'click', n: 1 }); w.event({ type: 'hover-rest' }); w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.1);
      check(w.anim.requests.length === n0, `M3 row8: ${st} × click / hover-rest / pet-start → ignored`, w.anim.requests.slice(n0).map((r) => r[0]));
      if (st === 'carried') {
        w = await mk(st); t0 = w.t; w.event({ type: 'drag-end', vx: 300, vy: -100, vxCm: 300 / 9.6, vyCm: 100 / 9.6 }); await w.step(0.1);
        const d = w.reqs('drop', t0)[0];
        check(d && within(d[2], t0) && Math.abs(d[1].vx - 0.5 * 300 / 9.6) < 1e-6 && Math.abs(d[1].vy - 0.5 * 100 / 9.6) < 1e-6, 'M3 row8: carried × drag-end → drop {vx, vy} in cm/s (0.5 × hand)', d && d[1]);
        w = await mk(st); t0 = w.t; w.event({ type: 'drag-end', vx: 0, vy: 0, cancel: true }); await w.step(0.1);
        check(within(firstReq(w, 'drop', t0), t0), 'M3 row8/task6: blur mid-carry (drag-end cancel) → drop');
        await w.step(0.05); w.event({ type: 'drag-end', vx: 0, vy: 0 }); await w.step(1.5);
        check(w.reqs('drop', t0).length === 1, 'M3 task6: a second drag-end (already dropping / landed) is ignored');
      }
      if (st === 'fall') {
        w = await mk(st); t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.05);
        check(!w.reqs('pickup', t0).length, 'M3 row8/task6: drag-start while airborne (fall) → ignored');
      }
    }
  }
  // row 9: wander and hover action
  {
    let w = brainWorld(); await w.step(1); w.event({ type: 'click', n: 1 }); await w.step(2);
    let t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0) && !w.brain.wanderActive, 'M3 row9: wander × drag-start → pickup (wander ends)');
    w = brainWorld(); await w.step(1); w.event({ type: 'click', n: 1 }); await w.step(2);
    t0 = w.t; w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.5);
    check(w.brain.behaviour === 'wander' && w.reqAfter(t0).length === 0, 'M3 row9: wander × pet-start → ignored');
    t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.1);
    check(w.reqAfter(t0).length === 0 && Array.isArray(w.anim.look), 'M3 row9: wander × click → glance only');
    w = brainWorld(); await w.step(1); w.event({ type: 'hover-rest' }); await w.step(0.5);
    t0 = w.t; w.event({ type: 'drag-start' }); await w.step(0.1);
    check(within(firstReq(w, 'pickup', t0), t0), 'M3 row9: hover action × drag-start → pickup');
    w = brainWorld(); await w.step(1); w.event({ type: 'hover-rest' }); await w.step(0.5);
    t0 = w.t; w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(0.1);
    check(w.brain.behaviour === 'pet' && within(firstReq(w, 'sit', t0), t0), 'M3 row9: hover action × pet-start → pet (back to the sit)');
    w = brainWorld(); await w.step(1); w.event({ type: 'hover-rest' }); await w.step(0.5);
    t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.1);
    check(within(firstReq(w, 'wander', t0), t0), 'M3 row9: hover action × click → wander');
  }

  // ------------------------------------------------------------------ task 2: idle timeline (SEEDS seeds, no input)
  {
    const stat = { first: [], loaf: [], sleep: [], loco: [], acts30: [], repeats: 0, roamsOff: 0, vocals: 0, badFirst: [], badLoaf: [], badSleep: [], badLoco: [] };
    for (let s = 1; s <= SEEDS; s++) {
      const roam = s % 4 !== 0;
      const w = brainWorld({ seed: s * 7919, roam });
      let loco = 0, px = w.anim.position.x;
      await w.step(47, 30, (ww) => { const x = ww.anim.position.x; if (ww.t < 30 && Math.abs(x - px) > 1e-6) loco += 1 / 30; px = x; });
      const acts = w.anim.requests.filter((r) => ['groomSit', 'roamTo', 'lookAbout', 'shift', 'stretchWake', 'yawn', 'walkTo', 'slowBlink'].includes(r[0]));
      const log = w.brain.info();
      const first = acts.length ? acts[0][2] : Infinity;
      const loafT = firstReq(w, 'loaf', 0), sleepT = firstReq(w, 'sleep', 0);
      if (!(first >= 6 - 0.05 && first <= 20.05)) stat.badFirst.push([s, first]);
      if (!(Math.abs(loafT - 30) <= 1)) stat.badLoaf.push([s, loafT]);
      if (!(Math.abs(sleepT - 45) <= 0.2)) stat.badSleep.push([s, sleepT]);
      if (loco > 3.0) stat.badLoco.push([s, +loco.toFixed(2)]);
      stat.acts30.push(acts.filter((r) => r[2] < 30).length);
      if (!roam) stat.roamsOff += w.reqs('roamTo').length + w.reqs('walkTo').length;
      stat.vocals += w.vocals.length;
      const kinds = w.brain.info().idle.acts;
      const seq = (w.brain.info() && []);
      void kinds; void seq; void log;
      const ilog = acts.map((r) => r[0]);
      for (let i = 1; i < ilog.length; i++) if (ilog[i] === ilog[i - 1]) stat.repeats++;
      stat.loco.push(loco);
    }
    check(!stat.badFirst.length, `M3 task2: first act at 6-20 s (${SEEDS} seeds)`, stat.badFirst.slice(0, 5));
    check(!stat.badLoaf.length, 'M3 task2: loaf at quiet 30 ± 1 s', stat.badLoaf.slice(0, 5));
    check(!stat.badSleep.length, 'M3 task2: sleep starts at quiet 45 with far ≥ 10 (± 0.2 s)', stat.badSleep.slice(0, 5));
    check(!stat.badLoco.length, 'M3 task2: locomotion ≤ 10 % of the first 30 s (every seed)', { bad: stat.badLoco.slice(0, 5), mean: +(stat.loco.reduce((a, b) => a + b, 0) / stat.loco.length / 30 * 100).toFixed(2) + '%' });
    check(Math.max(...stat.acts30) <= 3, 'M3 task2: ≤ 3 acts in the first 30 s', Math.max(...stat.acts30));
    check(stat.repeats === 0, 'M3 task2: never the same act twice in a row', stat.repeats);
    check(stat.roamsOff === 0, 'M3 task2: roam off → 0 roams', stat.roamsOff);
    check(stat.vocals === 0, 'M3 task4: 0 vocal calls from self acts, loaf and sleep (no input)', stat.vocals);
  }
  // R1: 10 idle minutes with the pointer passing near every 25 s (keeps it awake), then far → sleep
  {
    const res = [];
    for (let s = 1; s <= 12; s++) {
      for (const roam of [true, false]) {
        const w = brainWorld({ seed: s * 31, roam });
        let nextMove = 25;
        await w.step(600, 30, (ww) => { if (ww.t >= nextMove) { ww.nearMove(140); nextMove += 25; } else if (ww.ctx.calm.nearMoveT > 0.5) ww.park(Infinity); });
        const roamsAwake = w.reqs('roamTo').length;
        const home = 60;
        const inRange = w.reqs('roamTo').every((r) => Math.abs(r[1].x - home) <= 25 + 1e-6 && r[1].x >= w.brain.world.minX && r[1].x <= w.brain.world.maxX);
        w.park(Infinity);
        await w.step(80, 30);
        const asleep = w.brain.behaviour === 'sleep';
        const tS = w.t;
        await w.step(120, 30);
        res.push({ s, roam, roamsAwake, inRange, asleep, roamsAsleep: w.reqs('roamTo', tS).length });
      }
    }
    const on = res.filter((r) => r.roam), off = res.filter((r) => !r.roam);
    check(on.every((r) => r.roamsAwake >= 4 && r.roamsAwake <= 12 && r.inRange && r.asleep && r.roamsAsleep === 0), 'M3 R1: roam on → 4-12 roams in 10 awake minutes, all within home ± 25 cm and the bounds, none asleep', on.map((r) => [r.s, r.roamsAwake, r.inRange, r.asleep, r.roamsAsleep]));
    check(off.every((r) => r.roamsAwake === 0 && r.roamsAsleep === 0), 'M3 R1: roam off → 0 roamTo in 10 idle minutes', off.map((r) => r.roamsAwake));
  }
  // reduced: 0 roamTo / stretchWake over 10 min
  {
    let bad = 0, sleeps = 0;
    for (let s = 1; s <= 10; s++) {
      const w = brainWorld({ seed: s, reduced: true });
      let nextMove = 25;
      await w.step(600, 30, (ww) => { if (ww.t < 400 && ww.t >= nextMove) { ww.nearMove(140); nextMove += 25; } else if (ww.ctx.calm.nearMoveT > 0.5) ww.park(Infinity); });
      bad += w.reqs('roamTo').length + w.reqs('stretchWake').length + w.reqs('walkTo').length;
      bad += w.anim.requests.filter((r) => r[0] === 'groomSit' && (r[1].variant !== 'face' || r[1].wipes !== false)).length;
      if (w.reqs('sleep').length) sleeps++;
    }
    check(bad === 0 && sleeps === 10, 'M3 task2: reduced → 0 roamTo / stretchWake / walkTo, groom face only without wipes, still sleeps', { bad, sleeps });
  }

  // ------------------------------------------------------------------ task 3: cursor parked at 200 px, then far
  {
    const res = [];
    for (let s = 1; s <= 20; s++) {
      const w = brainWorld({ seed: s, roam: false });
      w.nearMove(200); await w.step(1 / 30, 30); w.park(200);
      await w.step(120, 30);
      const loafT = firstReq(w, 'loaf', 0);
      const noSleep = !w.reqs('sleep').length && w.anim.state === 'loaf';
      const t0 = w.t; w.park(320);
      await w.until(() => w.reqs('sleep').length > 0, 20, 30);
      const dtS = firstReq(w, 'sleep', 0) - t0;
      res.push({ s, loafT, noSleep, dtS });
    }
    check(res.every((r) => Math.abs(r.loafT - 30) <= 1 && r.noSleep), 'M3 task3: cursor parked at 200 px → loaf at 30 s, no sleep for 120 s', res.filter((r) => !r.noSleep));
    check(res.every((r) => Math.abs(r.dtS - 10) <= 0.2), 'M3 task3: moved to ≥ 300 px → sleep request 10 ± 0.2 s later', res.map((r) => +r.dtS.toFixed(2)));
  }
  // self-wake: some seeds wake after 3-8 min asleep, the timeline restarts at the loaf
  {
    let woke = 0, okT = true, reLoaf = true;
    for (let s = 1; s <= 12; s++) {
      const w = sleepWorld({ seed: s * 13 });
      await toSleepPhase(w, 'sleep');
      const t0 = w.t;
      await w.step(500, 15);
      const q = w.reqs('wake', t0)[0];
      if (q) {
        woke++;
        if (q[1].mode !== 'full' || q[2] - t0 < 179 || q[2] - t0 > 481) okT = false;
        if (!w.reqs('loaf', q[2]).length) reLoaf = false;
      }
    }
    check(woke >= 2 && woke <= 10 && okT && reLoaf, 'M3 task3: self-wake (p 0.5) after 3-8 min → wake full, then the loaf again', { woke, okT, reLoaf });
  }

  // ------------------------------------------------------------------ task 4: voice
  {
    // 10 Hz click storm at home (n resets every 2 clicks so it is never a burst) → ≤ 1 per 0.9 s, ≤ 6 per 60 s
    const w = brainWorld({ roam: false });
    await w.step(1);
    let k = 0;
    await w.step(20, 60, (ww) => { if (ww.frame % 6 === 0) { ww.event({ type: 'click', n: 1 + (k++ % 2) }); } });
    const ts = w.vocals.map((v) => v[2]);
    let minGap = Infinity; for (let i = 1; i < ts.length; i++) minGap = Math.min(minGap, ts[i] - ts[i - 1]);
    let max60 = 0; for (const t of ts) max60 = Math.max(max60, ts.filter((u) => u > t - 60 && u <= t).length);
    check(ts.length >= 1 && minGap >= 0.9 - 1e-6 && max60 <= 6, 'M3 task4: 10 Hz click storm → ≥ 0.9 s apart, ≤ 6 per 60 s', { n: ts.length, minGap, max60 });
    // every vocal had a user event in the previous 1 s
    const all = [w];
    const w2 = sleepWorld(); await toSleepPhase(w2, 'sleep'); w2.event({ type: 'click', n: 1 }); await w2.step(3); all.push(w2);
    const w3 = brainWorld(); await w3.step(1); for (let i = 1; i <= 3; i++) { w3.event({ type: 'click', n: i }); await w3.step(0.2); } await w3.step(2); all.push(w3);
    let orphan = 0;
    for (const x of all) for (const v of x.vocals) if (!x.users.some((u) => v[2] - u >= -1e-9 && v[2] - u <= 1.0 + 1e-6)) orphan++;
    check(orphan === 0, 'M3 task4: 0 vocal calls without a user event in the previous 1 s', orphan);
    check(w3.vocals.map((v) => v[0]).filter((k2) => k2 === 'trill').length === 1 && w3.reqs('wander').length === 1, 'M3 task4: 3rd rapid click (0.2 s apart) → trill + one wander', w3.vocals);
    // hover / roam never vocalise
    const w4 = brainWorld(); await w4.step(1); w4.event({ type: 'hover-rest' }); await w4.step(4);
    check(w4.vocals.length === 0, 'M3 task4: hover actions never vocalise');
  }

  // ------------------------------------------------------------------ task 5: pet + the 3 s calm-extra window
  for (const gap of [2.0, 3.1]) {
    const hk = HOVER_KINDS;
    const w = brainWorld({ roam: false });
    w.MK.Animator = { HOVER_KINDS: hk };
    await w.step(1);
    w.event({ type: 'hover-rest' }); await w.step(3.5);   // the first hover = dance, spends the first-hover rule
    w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(2);
    w.petOff(); w.event({ type: 'pet-end' });
    await w.until(() => w.brain.behaviour === 'home', 3);
    const tEnd = w.t;
    await w.step(gap - (w.t - tEnd));
    const t0 = w.t; w.event({ type: 'hover-rest' }); await w.step(0.1);
    const k = w.anim.requests.find((r) => HOVER_KINDS.includes(r[0]) && r[2] >= t0 - 1e-9);
    if (gap < 3) check(k && w.MK.Brain.CALM.includes(k[0]) && w.brain.info().hover.extras >= 1, 'M3 task5: hover-rest 2.0 s after a pet → one calm extra only', k && k[0]);
    else check(k && w.brain.info().hover.extras === 0, 'M3 task5: hover-rest 3.1 s after a pet → the normal bag', k && k[0]);
  }

  // ------------------------------------------------------------------ task 6: carry + walk-home
  {
    const carryOnce = async (w, x, y, ev = { vx: 0, vy: 0 }) => {
      w.event({ type: 'drag-start' }); await w.step(0.1);
      await w.step(0.6, 60, (ww) => ww.anim.dragTo(x, y));
      w.event({ type: 'drag-end', ...ev });
      await w.until(() => w.brain.behaviour === 'home' || w.brain.behaviour === 'idle', 8);
    };
    let w = brainWorld({ roam: true });
    await w.step(1); await w.event({ type: 'hover-rest' }); await w.step(4); w.event({ type: 'click', n: 1 }); await w.step(12);
    const before = w.homes.length;
    await carryOnce(w, 80, 30);
    const labs = w.labels.map((l) => l[1]);
    const i0 = labs.lastIndexOf('carried');
    const seq = labs.slice(i0).filter((l, i, a) => a.indexOf(l) === i);
    check(before === 0 && w.homes.length === 1 && Math.abs(w.homes[0][0] - 80) < 0.5 && w.brain.world.homeX === w.homes[0][0], 'M3 task6: hover + wander → 0 onHomeChange; one drop → exactly one onHomeChange (landing x)', w.homes);
    check(seq.slice(0, 4).join() === 'carried,fall,land,sit', 'M3 task6: labels carried → fall → land → sit', seq);
    const last = w.brain.info().carry.last;
    check(last && last.landT > 0 && last.landT < 1.0 && Math.abs(last.h - 18) < 1, 'M3 task6: carry.last { h, landT } recorded', last);
    // landing 10 cm outside the home range → one roamTo home (roam on and off), quiet not reset by the walk; none in reduced
    for (const o of [{ roam: true }, { roam: false }, { roam: true, reduced: true }]) {
      w = brainWorld({ ...o, homeMin: 30, homeMax: 100 });
      await w.step(1);
      const t0 = w.t;
      await carryOnce(w, 20, 30);
      await w.until(() => w.brain.behaviour === 'home', 5);
      const walks = w.reqs('roamTo', t0);
      const d = w.reqs('drop', t0)[0];
      if (o.reduced) check(walks.length === 0 && d && Math.abs(d[1].x - 30) < 1e-6 && w.homes.length === 1 && Math.abs(w.anim.position.x - 30) < 0.01, 'M3 task6: reduced → drop {x: clamped home}, no walk-home', { walks: walks.length, d: d && d[1] });
      else {
        const q = w.brain.info().idle.quiet;
        const tLand = w.homes[0][1];
        check(walks.length === 1 && Math.abs(walks[0][1].x - 30) < 1e-6 && walks[0][1].speed >= 12.5 && walks[0][1].speed <= 18 && walks[0][1].pauses === 0
          && w.homes.length === 1 && Math.abs(w.anim.position.x - 30) < 0.5 && Math.abs(q - (w.t - tLand)) < 0.05 && w.labels.some((l) => l[1] === 'walk'),
        `M3 task6: landing 10 cm outside the home range → one roamTo home (roam ${o.roam ? 'on' : 'off'}), label walk, quiet not reset`, { walks: walks.map((r) => r[1]), q, since: w.t - tLand });
      }
    }
    // roam → no onHomeChange
    w = brainWorld({ seed: 3 }); await w.step(2); w.brain.request('quiet', { t: 10 }); w.brain.request('act', { kind: 'roam' }); await w.until(() => w.brain.behaviour === 'home', 10);
    check(w.homes.length === 0 && w.reqs('roamTo').length === 1 && Math.abs(w.brain.restX - w.reqs('roamTo')[0][1].x) < 0.01 && w.brain.world.homeX === 60, 'M3 task6: a roam moves the rest spot, never onHomeChange / the saved home');
    // carry from sleep → after the landing it yawns (p 0.7) over seeds
    let yawns = 0;
    for (let s = 1; s <= 20; s++) {
      const ws = sleepWorld({ seed: s }); await toSleepPhase(ws, 'sleep');
      const t0 = ws.t; await carryOnce(ws, ws.anim.position.x, 25); await ws.step(0.2);
      if (ws.reqs('yawn', t0).length) yawns++;
    }
    check(yawns >= 9 && yawns <= 19, 'M3 task6: carry from sleep → sits and yawns (p 0.7)', yawns);
  }
  // reduced: sleep / wake opts
  {
    const w = sleepWorld({ reduced: true }); await toSleepPhase(w, 'sleep');
    const t0 = w.t; w.event({ type: 'click', n: 1 }); await w.step(0.1);
    const q = w.reqs('wake', t0)[0];
    check(q && q[1].stretch === false && q[1].end === 'sit', 'M3 reduced: wake → { end: sit, stretch: false }', q && q[1]);
  }
  // features + info shape
  {
    const w = brainWorld(); await w.step(0.5);
    const i = w.brain.info();
    check(['brain-sleep', 'brain-pet', 'brain-carry'].every((f) => i.features.includes(f)) && i.idle && i.pet && i.carry && i.sleep && i.voice
      && 'quiet' in i.idle && 'far' in i.idle && 'nextAct' in i.idle && 'suppressT' in i.idle && 'lastAct' in i.idle && 'acts' in i.idle
      && 'sessions' in i.pet && 'count' in i.carry && 'sleptT' in i.sleep && 'capped' in i.voice, 'M3 §1.4: info() features and fields');
  }
}

// =====================================================================================================================
// M4 (BRIEF §3.12, §3.14, §3.15, §5.3): hunt (H-4), idle bat, arrive / leave, cross-tab adopt, tab return, the
// judge3-charm roam fix. The integration worlds drive the REAL interaction.js prey tracker into the brain.
// =====================================================================================================================
const M4 = process.argv.includes('--m2') ? null : {};
/** brain + real interaction on a fake DOM (viewport 1280×800); kitten head at (x·9.6, 700) css px; body box 60×60 at y 760. */
function huntWorld(o = {}) {
  const { MK, win, doc } = loadMK();
  doc.hasFocus = () => (o.focus !== false);
  const sel = { rangeCount: 0, isCollapsed: true };
  doc.getSelection = () => sel;
  const anim = createFakeAnimator({ supports: o.supports || 'all', dur: o.dur, reduced: !!o.reduced, seed: o.seed || 7 });
  const pxPerCm = 9.6, vwCm = 1280 / pxPerCm;
  const homeX = o.homeX ?? 80;
  anim.setPosition(homeX);
  const canvas = new EventTarget();
  canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
  const overlay = { canvas, interactive: false, H: 240, setInteractive(v) { this.interactive = v; } };
  const kittenPx = () => anim.position.x * pxPerCm;
  const hit = (x, y) => (Math.abs(x - kittenPx()) < 30 && Math.abs(y - 760) < 40 ? 'body' : null);
  const input = MK.Interaction.create({ overlay, hit, head: () => [kittenPx(), 700] });
  const vocals = [];
  const brain = MK.Brain.create({ anim, seed: o.seed || 7, reduced: !!o.reduced, onVocal: (k) => vocals.push([k, anim.time]) });
  brain.setWorld({ vwCm, homeX, minX: 11, maxX: vwCm - 11, floorCm: vwCm - 22, pxPerCm });
  brain.setSettings({ roam: o.roam ?? true, sound: true });
  const ctx = { cursor: null, over: false, hitNow: input.hitNow, disarm: input.disarm, cursorDist: Infinity, calm: null, pet: null, pointerType: null, buttons: 0 };
  const w = {
    MK, anim, brain, input, win, doc, sel, vocals,
    get t() { return anim.time; },
    async step(sec) {
      const n = Math.round(sec * 60);
      for (let i = 0; i < n; i++) {
        const evs = input.frame(1 / 60, brain.moving);
        const st = input.state;
        ctx.over = input.over;
        ctx.cursor = input.has ? [input.x / pxPerCm, (800 - pxPerCm - input.y) / pxPerCm, 18] : null;
        ctx.cursorDist = st.cursorDist; ctx.calm = st.calm; ctx.pet = st.pet; ctx.pointerType = st.pointerType; ctx.buttons = st.buttons;
        brain.update(1 / 60, evs, ctx);
        anim.update(1 / 60);
        await null; await null;
      }
    },
    move(x, y, p = {}) { win.dispatchEvent(ev('pointermove', { clientX: x, clientY: y, ...p })); },
    /** a straight move x0,y0 → x1,y1 over dur s (samples at 60 Hz), then `rest` s still */
    async line(x0, y0, x1, y1, dur, rest = 0, p = {}) {
      const n = Math.max(1, Math.round(dur * 60));
      for (let i = 1; i <= n; i++) { w.move(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, p); await w.step(1 / 60); }
      if (rest > 0) await w.step(rest);
    },
    scroll() { win.dispatchEvent(new Event('scroll')); },
    hunts(t0 = -1) { return anim.requests.filter((r) => r[0] === 'hunt' && r[2] >= t0); },
    looks() { return brain.info().hunt.looks; },
  };
  return w;
}
/** the standard trigger: a flick along the bottom band (260 px in 0.5 s, y 770) to the left of the kitten, then a pause */
const flickLeft = (w, rest = 1.0, y = 770) => w.line(400, y, 660, y, 0.5, rest);   // kitten nose at 768 px: stops 108 px away

if (M4) {
  // ------------------------------------------------------------------ H-4: trigger and no-false traces
  {
    const w = huntWorld(); w.move(400, 770); await w.step(3);
    const t0 = w.t; await flickLeft(w, 1.0);
    const h = w.hunts(t0)[0];
    check(h && h[2] - (t0 + 0.5) >= 0.33 && h[2] - (t0 + 0.5) <= 0.5 && typeof h[1].getTarget === 'function' && Math.abs(h[1].homeX - 80) < 0.01,
      'M4 H-4: a flick along the bottom band + 0.35 s pause → hunt { getTarget, homeX } ≤ 0.5 s after the stop', h && [h[2] - t0, h[1].homeX]);
    const tg = h && h[1].getTarget();
    check(tg && Math.abs(tg[0] - 660 / 9.6) < 0.2 && tg[1] >= 0 && tg[1] < 3, 'M4 H-4: getTarget → the prey in stage cm (x ±0.2, low)', tg);
    check(w.brain.behaviour === 'hunt' && w.brain.label === 'hunt', 'M4 H-4: behaviour and label "hunt"', [w.brain.behaviour, w.brain.label]);
    await w.step(8);
    const i = w.brain.info().hunt;
    check(w.brain.behaviour === 'home' && i.last && i.last.result === 'done' && Math.abs(w.anim.position.x - 80) <= 0.5 && w.vocals.length === 0,
      'M4 H-4: the hunt ends at home ±0.5 cm, silent', [w.brain.behaviour, i.last, w.vocals]);
  }
  {
    const w = huntWorld(); w.move(400, 650); await w.step(3);
    const t0 = w.t; await w.line(400, 650, 660, 650, 0.5, 1.5);
    check(w.hunts(t0).length === 0 && w.looks() === 0, 'M4 H-4: the same flick 120 px higher → no hunt', w.brain.info().hunt);
  }
  {
    const w = huntWorld(); w.move(300, 770, { buttons: 1 }); await w.step(3);
    const t0 = w.t; await w.line(300, 770, 660, 770, 2.4, 1.5, { buttons: 1 });
    await w.line(660, 770, 400, 770, 0.5, 1.5, { buttons: 1 });
    check(w.hunts(t0).length === 0, 'M4 H-4: slow and fast drags along the band (button down) → none');
  }
  {
    const w = huntWorld(); w.move(400, 770, { pointerType: 'touch' }); await w.step(3);
    const t0 = w.t; await w.line(400, 770, 660, 770, 0.5, 1.5, { pointerType: 'touch' });
    check(w.hunts(t0).length === 0 && w.looks() === 0, 'M4 H-4: touch → none');
  }
  {
    const w = huntWorld({ focus: false }); w.move(400, 770); await w.step(3);
    const t0 = w.t; await flickLeft(w, 1.5);
    check(w.hunts(t0).length === 0, 'M4 H-4: page not focused → none');
  }
  {
    const w = huntWorld(); w.move(400, 770); await w.step(3);
    w.scroll(); await w.step(1);
    const t0 = w.t; await flickLeft(w, 1.5);
    check(w.hunts(t0).length === 0 && w.brain.info().hunt.blocked === 'calm', 'M4 H-4: a scroll 1.5 s before → none (calm 4 s)', w.brain.info().hunt.blocked);
    w.sel.rangeCount = 1; w.sel.isCollapsed = false; w.doc.dispatchEvent(new Event('selectionchange'));
    await w.step(6);
    const t1 = w.t; await w.line(660, 770, 400, 770, 0.5, 1.5);
    check(w.hunts(t1).length === 0, 'M4 H-4: a text selection → none');
  }
  {
    // 10 sim minutes of reading: scroll every 2-9 s, slow drifts, fast reaches to links (some to the bottom band),
    // the pointer often resting low; 0 hunts, 0 wanders, 0 sounds
    const w = huntWorld({ roam: false });
    let s = 99; const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    let x = 600, y = 400, nextScroll = 2;
    const t0 = w.t;
    while (w.t - t0 < 600) {
      const tx = 60 + r() * 1150, ty = r() < 0.35 ? 715 + r() * 75 : 80 + r() * 600;
      const fast = r() < 0.25, sp = fast ? 400 + r() * 900 : 20 + r() * 110;
      const dur = Math.max(0.1, Math.hypot(tx - x, ty - y) / sp);
      await w.line(x, y, tx, ty, dur, 0);
      x = tx; y = ty;
      let rest = 0.4 + r() * 7;
      while (rest > 0) { const d = Math.min(rest, nextScroll - (w.t - t0)); if (d > 0) { await w.step(d); rest -= d; } if (w.t - t0 >= nextScroll) { w.scroll(); nextScroll += 2 + r() * 7; } }
    }
    check(w.hunts(t0).length === 0 && w.looks() === 0 && w.anim.requests.filter((q) => q[0] === 'wander').length === 0 && w.vocals.length === 0,
      'M4 H-4: 10-min reading trace (scrolls every 2-9 s, drifts, fast reaches) → 0 hunts, 0 wanders, 0 sounds',
      { hunts: w.hunts(t0).length, looks: w.looks(), v: w.vocals.length, freezes: w.brain.info().hunt.freezes, why: w.brain.info().hunt.why });
    console.log('  [reading trace] prey freezes seen:', w.brain.info().hunt.freezes, JSON.stringify(w.brain.info().hunt.why));
  }
  {
    // normal mouse use without scrolling (10 sim min, 3 seeds): reaches anywhere incl. the bottom band at 400-1300 px/s,
    // drifts, rests → 0 hunts (the prey must run ALONG the floor band ≥ 100 px and freeze 50-400 px from the nose)
    const res = [];
    for (const seed of [5, 17, 123]) {
      const w = huntWorld({ roam: false });
      let s = seed; const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      let x = 600, y = 400;
      const t0 = w.t;
      while (w.t - t0 < 600) {
        const tx = 60 + r() * 1150, ty = r() < 0.35 ? 715 + r() * 75 : 80 + r() * 600;
        const fast = r() < 0.3, sp = fast ? 400 + r() * 900 : 20 + r() * 110;
        await w.line(x, y, tx, ty, Math.max(0.1, Math.hypot(tx - x, ty - y) / sp), 0.4 + r() * 5);
        x = tx; y = ty;
      }
      const hi = w.brain.info().hunt;
      res.push({ seed, hunts: w.hunts(t0).length + hi.looks, freezes: hi.freezes, why: hi.why });
    }
    console.log('  [mouse-only trace]', JSON.stringify(res));
    check(res.every((q) => q.hunts === 0), 'M4 H-4: 10-min normal mouse use, no scrolls (3 seeds) → 0 hunts', res);
  }
  {
    // e2e hunt-no-false in the unit: 60 s of reading-like drift along the bottom + a scroll every 2 s
    const w = huntWorld();
    const t0 = w.t; let x = 200, dir = 1;
    for (let k = 0; k < 30; k++) {
      w.scroll();
      const tx = Math.max(100, Math.min(1180, x + dir * (60 + 120 * ((k * 37) % 10) / 10)));
      await w.line(x, 760, tx, 765, 1.0, 1.0); x = tx; if (k % 4 === 3) dir = -dir;
    }
    check(w.hunts(t0).length === 0 && w.looks() === 0 && w.vocals.length === 0, 'M4 H-4: 60 s drift along the bottom + a scroll every 2 s → 0 hunts, 0 sounds');
  }
  {
    // cool-downs: a second trigger 8 s after a hunt → blocked (cool or afterPlay); ≤ 3 per 2 min with a trigger every 21 s
    const w = huntWorld(); w.move(400, 770); await w.step(3);
    const starts = []; const dbgC = [];
    for (let k = 0; k < 12; k++) {
      const t0 = w.t; await flickLeft(w, 0.6); const h = w.hunts(t0)[0]; if (h) starts.push(h[2]);
      await w.step(9); await w.line(660, 770, 400, 770, 0.3, 0); await w.step(1); dbgC.push([+w.t.toFixed(1), w.brain.info().hunt.blocked, w.brain.behaviour]);
    }
    starts.length = 0; for (const q of w.hunts()) starts.push(q[2]);
    let maxWin = 0;
    for (const a of starts) maxWin = Math.max(maxWin, starts.filter((b) => b >= a && b - a < 120).length);
    const gaps = starts.slice(1).map((b, i) => b - starts[i]);
    check(starts.length >= 2 && maxWin <= 3 && gaps.every((g) => g >= 20 - 1e-6), 'M4 H-4: cool-down ≥ 20 s between hunts and ≤ 3 per 2 min (trigger every ~11 s)', { starts: starts.map((t) => +t.toFixed(1)), maxWin, dbgC });
  }
  {
    const w = huntWorld(); w.move(400, 770); await w.step(2);
    w.brain.request('wander'); await w.step(0.2);
    await w.until?.(() => false, 0);
    for (let i = 0; i < 20 && w.brain.behaviour === 'wander'; i++) await w.step(1);
    const tEnd = w.t;
    await w.step(2); let t0 = w.t; await flickLeft(w, 1.0);
    const blocked = w.brain.info().hunt.blocked;
    check(w.hunts(t0).length === 0 && blocked === 'afterPlay', 'M4 H-4: 3 s after a wander → no hunt (≥ 10 s)', blocked);
    await w.step(Math.max(0, 10.5 - (w.t - tEnd))); await w.line(660, 770, 400, 770, 0.3, 0.2);
    t0 = w.t; await w.line(400, 770, 660, 770, 0.5, 1.0);
    check(w.hunts(t0).length === 1, 'M4 H-4: ≥ 10 s after the wander → hunt', w.brain.info().hunt.blocked);
  }
  {
    for (const o of [{ roam: false }, { reduced: true }, { supports: 'm3' }]) {
      const w = huntWorld(o); w.move(400, 770); await w.step(3);
      const t0 = w.t; await flickLeft(w, 0.45);
      const b0 = w.brain.behaviour; const look = w.anim.look;
      await w.step(1.6);
      check(w.hunts(t0).length === 0 && w.looks() === 1 && b0 === 'hunt' && look && Math.abs(look[0] - 660 / 9.6) < 0.3 && w.brain.behaviour === 'home'
        && Math.abs(w.anim.position.x - 80) < 1e-6, `M4 H-4: ${JSON.stringify(o)} → a 1.5 s lock-on look only (no travel)`, [b0, look, w.brain.behaviour]);
    }
  }
  {
    const w = huntWorld(); w.move(400, 770); await w.step(3);
    w.brain.request('loaf'); await w.step(2.5);
    const t0 = w.t; await flickLeft(w, 0.1);
    await w.step(2);
    const sit = w.anim.requests.find((q) => q[0] === 'sit' && q[2] >= t0);
    const h = w.hunts(t0)[0];
    check(sit && h && h[2] - sit[2] >= 1.2 - 1e-6 && h[2] - sit[2] <= 1.5, 'M4 H-4: from the loaf → rise (sit) first, hunt ≥ 1.2 s later', [sit && sit[2] - t0, h && h[2] - t0, w.brain.info().hunt, w.anim.state, w.brain.behaviour]);
  }
  {
    const w = huntWorld({ roam: false, dur: { drowsy: 2, lie: 1 } }); w.move(400, 770); await w.step(1);
    w.brain.request('sleep'); await w.step(5);
    const t0 = w.t; await flickLeft(w, 1.0);
    check(w.hunts(t0).length === 0 && w.looks() === 0 && w.brain.behaviour === 'sleep', 'M4 H-4: asleep → never a hunt', w.brain.behaviour);
  }
  {
    // prey lost mid-hunt (pressed / left the band) → getTarget null; a still prey (3 s idle) stays the target
    const w = huntWorld({ dur: { huntLead: 3.6 } }); w.move(400, 770); await w.step(3);
    const t0 = w.t; await flickLeft(w, 0.4);
    const h = w.hunts(t0)[0];
    await w.step(3.0);
    const still = h && h[1].getTarget();
    check(h && still && w.anim.debug.hunt.aborted === 0, 'M4 H-4: a prey resting 3.4 s (tracker idle timeout) is still the hunt target', w.anim.debug.hunt);
    const w2 = huntWorld(); w2.move(400, 770); await w2.step(3);
    const t1 = w2.t; await flickLeft(w2, 0.4);
    const h2 = w2.hunts(t1)[0];
    await w2.line(660, 770, 660, 600, 0.2, 0.1);              // the pointer leaves the band
    check(h2 && h2[1].getTarget() === null, 'M4 H-4: the prey leaves the band → getTarget null (the hunt aborts)');
    await w2.step(1.5);
    check(w2.anim.debug.hunt.aborted === 1 && w2.brain.behaviour === 'home', 'M4 H-4: aborted hunt settles home ≤ 1.5 s', [w2.anim.debug.hunt, w2.brain.behaviour]);
  }
  {
    // interrupts: a click during the stalk → wander; a drag → carry; hover-rest during the hunt → ignored
    const w = huntWorld(); w.move(400, 770); await w.step(3);
    await flickLeft(w, 0.6);
    const b0 = w.brain.behaviour;
    w.brain.update(1 / 60, [{ type: 'hover-rest', x: 700, y: 760 }], { cursor: null, over: true });
    const b1 = w.brain.behaviour;
    w.brain.update(1 / 60, [{ type: 'click', x: 700, y: 760, n: 1 }], { cursor: null, over: true });
    await w.step(0.2);
    check(b0 === 'hunt' && b1 === 'hunt' && w.brain.behaviour === 'wander' && !w.brain.info().hunt.active, 'M4 H-4: hover-rest ignored, a click during the hunt → wander', [b0, b1, w.brain.behaviour]);
  }
  // ------------------------------------------------------------------ idle bat
  {
    const w = brainWorld({ roam: false, homeX: 60 }); await w.step(1);
    const parkAt = (dx, y) => { w.ctx.cursor = [60 + dx, y, 18]; w.ctx.cursorDist = 40; };
    parkAt(9, 9); await w.step(0.5); parkAt(4.5, 8); const t0 = w.t; await w.step(0.5);
    const b = w.reqs('bat', t0)[0];
    check(b && b[2] - t0 >= 0.3 - 1e-6 && b[2] - t0 <= 0.36 && Math.abs(b[1].x - 64.5) < 0.01 && Math.abs(b[1].y - 8) < 0.01 && w.brain.label === 'hover-bat',
      'M4 bat: cursor moved in and resting 0.3 s 8 cm up, 4.5 cm from the head → bat { x, y }', b && [b[2] - t0, b[1].x, b[1].y]);
    await w.step(4);
    const t1 = w.t; await w.step(6);
    check(w.reqs('bat', t1).length === 0, 'M4 bat: a still cursor does not bat again (a real move re-arms)');
    let n = 0; const t2 = w.t;
    for (let k = 0; k < 8; k++) { parkAt(k % 2 ? 4 : 5, 7); await w.step(4.5); }
    n = w.reqs('bat', t2).length;
    const ts = w.reqs('bat', t2).map((q) => q[2]);
    check(n <= 3 && ts.slice(1).every((t, i) => t - ts[i] >= 8 - 1e-6), 'M4 bat: cool-down 8 s and ≤ 3 in a row', ts);
    const w2 = brainWorld({ roam: false, homeX: 60 }); await w2.step(1);
    w2.ctx.cursor = [70, 8, 18]; await w2.step(0.5); w2.ctx.cursor = [69, 20, 18]; await w2.step(1);
    w2.ctx.cursor = [70, 8, 18]; await w2.step(0.2); w2.ctx.cursor = [64, 1, 18]; await w2.step(1);
    check(w2.reqs('bat').length === 0, 'M4 bat: outside the box (10 cm away, 20 cm up, 1 cm up) → none');
    const w3 = brainWorld({ roam: false, homeX: 60 }); w3.ctx.hitNow = () => 'head'; await w3.step(1);
    w3.ctx.cursor = [70, 8, 18]; await w3.step(0.3); w3.ctx.cursor = [62, 10, 18]; await w3.step(1);
    check(w3.reqs('bat').length === 0, 'M4 bat: resting ON the kitten → none (the hover policy owns it)');
  }
  // ------------------------------------------------------------------ arrive / leave
  {
    for (const [hx, side] of [[20, -1], [110, 1]]) {
      const w = brainWorld({ homeX: hx });
      const plan = w.brain.arrive();
      const q = w.reqs('enter')[0];
      check(plan && plan.mode === 'walk' && plan.side === side && q && q[1].toX === hx && (side < 0 ? q[1].fromX < 0 : q[1].fromX > 133.3) && w.brain.behaviour === 'enter',
        `M4 arrive: home ${hx} → enter from the ${side < 0 ? 'left' : 'right'} edge`, [plan, q && q[1]]);
      w.event({ type: 'click', x: 10, y: 760, n: 1 }); w.event({ type: 'drag-start', x: 10, y: 760 });
      await w.step(1);
      check(w.brain.behaviour === 'enter' && w.reqs('wander').length === 0 && w.reqs('pickup').length === 0 && w.vocals.length === 0,
        `M4 arrive: a click / drag during the walk-in → glance only, silent (home ${hx})`, w.brain.behaviour);
      await w.step(5);
      check(w.brain.behaviour === 'home' && Math.abs(w.anim.position.x - hx) <= 0.5 && w.brain.label === 'sit', `M4 arrive: home ${hx} → sits at home ±0.5 cm`, [w.brain.behaviour, w.anim.position.x]);
    }
    {
      const w = brainWorld({ homeX: 30 });
      const ok = w.brain.enter({ fromX: -16, toX: 30 });
      const q = w.reqs('enter')[0];
      w.petOn(); w.event({ type: 'pet-start', part: 'head' }); w.event({ type: 'hover-rest' });
      await w.step(0.5);
      const mid = [w.brain.behaviour, w.brain.label, w.reqs('sit').length + w.reqs('dance').length];
      w.petOff(); w.event({ type: 'pet-end' });
      await w.step(5);
      check(ok === true && q && q[1].fromX === -16 && q[1].toX === 30 && mid[0] === 'enter' && mid[1] === 'enter' && mid[2] === 0 && w.brain.behaviour !== 'enter'
        && w.brain.info().idle.quiet < 5 && w.brain.enter({ fromX: -16, toX: 30 }) === true,
        'M4 arrive: main shape enter({ fromX, toX }) → true; enter label held, no pet / hover meanwhile; then home, quiet from the arrival', [ok, mid, w.brain.behaviour]);
    }
    const r = brainWorld({ reduced: true }); const pr = r.brain.arrive();
    const u = brainWorld({ supports: 'm3' }); const pu = u.brain.arrive();
    await r.step(0.5); await u.step(0.5);
    check(pr.mode === 'fade' && pu.mode === 'fade' && r.reqs('enter').length === 0 && r.brain.behaviour === 'home' && u.brain.behaviour === 'home',
      'M4 arrive: reduced / no enter kind → fade plan (M1 fade-in sitting)', [pr, pu]);
  }
  {
    // leave from every state
    const setups = {
      home: async (w) => {}, enter: async (w) => { w.brain.arrive(); await w.step(0.5); },
      groom: async (w) => { w.brain.request('act', { kind: 'groom' }); await w.step(0.5); },
      roam: async (w) => { w.brain.request('act', { kind: 'roam' }); await w.step(0.5); },
      hover: async (w) => { w.event({ type: 'hover-rest' }); await w.step(0.5); },
      wander: async (w) => { w.event({ type: 'click', n: 1 }); await w.step(0.5); },
      pet: async (w) => { w.petOn(); w.event({ type: 'pet-start', part: 'head' }); await w.step(1); },
      carried: async (w) => { w.event({ type: 'drag-start' }); await w.step(0.3); w.anim.dragTo(60, 20); await w.step(0.2); },
      falling: async (w) => { w.event({ type: 'drag-start' }); await w.step(0.3); w.anim.dragTo(60, 40); await w.step(0.1); w.event({ type: 'drag-end', vx: 0, vy: 0 }); await w.step(0.1); },
      loaf: async (w) => { w.brain.request('loaf'); await w.step(2); },
      sleep: async (w) => { w.brain.request('sleep'); await w.step(4); },
      wake: async (w) => { w.brain.request('sleep'); await w.step(4); w.brain.request('wake', { mode: 'full' }); await w.step(0.5); },
      hunt: async (w) => { w.ctx.cursor = [45, 1, 18]; w.event({ type: 'prey', phase: 'freeze', x: 400, y: 770, dx: -150 }); await w.step(0.5); },
    };
    const want = { carried: 'fade', falling: 'fade', sleep: 'fade' };
    const bad = [];
    for (const [name, setup] of Object.entries(setups)) {
      const w = brainWorld({ roam: name === 'roam', dur: { drowsy: 2, lie: 1 } });
      await w.step(name === 'roam' ? 21 : 1);
      await setup(w);
      const b0 = w.brain.behaviour;
      const walked = w.brain.exit({ auto: true });
      const plan = w.brain.info().edge.exitPlan;
      const t0 = w.t;
      await w.step(3);
      const after = w.reqAfter(t0).filter((k) => k !== 'exit');
      const m = want[name] || 'walk';
      const ok = plan && plan.mode === m && w.brain.behaviour === 'exit' && w.brain.label === 'exit' && after.length === 0
        && (m !== 'walk' || (w.reqs('exit', t0 - 1e-6).length === 1 && w.anim.state === 'stand' && w.anim.position.x < 0))
        && w.anim.petLevel === 0 && w.brain.exit({ auto: true }) === walked && walked === (m === 'walk');
      if (!ok) bad.push({ name, b0, plan, after, beh: w.brain.behaviour, pet: w.anim.petLevel });
    }
    check(bad.length === 0, 'M4 leave: exit from every state (home, enter, groom, roam, hover, wander, pet, carried, falling, loaf, sleep, wake, hunt) → walk off (fade when carried / airborne / asleep), nothing else requested, idempotent', bad);
    const r = brainWorld({ reduced: true }); await r.step(1);
    check(r.brain.exit({ auto: true }) === false && r.reqs('exit').length === 0, 'M4 leave: reduced → fade (false)');
    const m = brainWorld(); await m.step(1);
    const m0 = m.brain.exit();
    const mt = brainWorld(); await mt.step(1);
    const m1 = mt.brain.exit({ toX: 150, deadline: 2.45 });
    check(m0 === false && m.reqs('exit').length === 0 && m1 === true && mt.reqs('exit')[0][1].toX === 150 && m.brain.behaviour === 'exit',
      'M4 leave: exit() alone stops everything with no request (M3); exit({ toX, deadline }) requests it → true');
  }
  // ------------------------------------------------------------------ cross-tab adopt, tab return
  {
    const w = brainWorld({ roam: false, homeX: 60 }); await w.step(2);
    const t0 = w.t; const ra = w.brain.adoptHome(90); await w.step(0.1);
    const q = w.reqs('roamTo', t0)[0];
    await w.step(5);
    check(q && q[1].x === 90 && w.brain.behaviour === 'home' && Math.abs(w.anim.position.x - 90) <= 0.5 && w.brain.restX === 90 && w.brain.world.homeX === 90
      && q[1].speed * 4.5 >= 30 && ra === 'walk', 'M4 adopt: awake at home, roam off → walks to the new spot (≤ 4.5 s), rest = home = 90', [q && q[1], w.anim.position.x, w.brain.restX]);
    const s = sleepWorld({ homeX: 60, dur: { drowsy: 2, lie: 1 } }); await s.step(1); s.brain.request('sleep'); await s.step(5);
    const t1 = s.t; const rd = s.brain.adoptHome(40); await s.step(2);
    const none = rd === 'deferred' && s.reqs('roamTo', t1).length === 0 && s.brain.behaviour === 'sleep' && Math.abs(s.anim.position.x - 60) < 1e-6;
    s.event({ type: 'click', n: 1 }); await s.step(12);
    check(none && s.reqs('roamTo', t1).length === 1 && Math.abs(s.anim.position.x - 40) <= 0.5 && s.brain.restX === 40, 'M4 adopt: asleep → stays put, walks to the new spot after waking', [none, s.anim.position.x, s.brain.restX]);
  }
  {
    const a = brainWorld({ roam: false }); await a.step(2);
    const r30 = a.brain.tabReturn(30), r180 = a.brain.tabReturn(180);
    await a.step(2.5);
    check(r30 === 'resume' && r180 === 'loaf' && a.anim.state === 'loaf' && a.brain.info().idle.quiet >= 30, 'M4 tab return: 30 s → resume; 3 min → loaf (quiet 30)', [r30, r180, a.anim.state]);
    const b = brainWorld({ roam: false }); await b.step(2);
    const r720 = b.brain.tabReturn(720);
    check(r720 === 'sleep' && b.brain.behaviour === 'sleep' && b.reqs('sleep').length === 1 && b.brain.tabReturn(900) === 'asleep', 'M4 tab return: 12 min → sleep; asleep stays asleep', [r720, b.brain.behaviour]);
  }
  // ------------------------------------------------------------------ judge3-charm: no roam right after the mount
  {
    let early = 0, scrolly = 0, total = 0;
    for (let s = 1; s <= 40; s++) {
      const w = brainWorld({ seed: s, roam: true });
      await w.step(20, 30);
      early += w.reqs('roamTo').length;
      const w2 = brainWorld({ seed: s, roam: true });
      await w2.step(60, 30, (ww, dt) => { if ((Math.round(ww.t * 30) % 180) === 0) ww.ctx.calm.scrollT = 0; });   // a scroll every 6 s
      scrolly += w2.reqs('roamTo').length;
      const w3 = brainWorld({ seed: s, roam: true }); await w3.step(60, 30); total += w3.reqs('roamTo').length;
    }
    check(early === 0 && scrolly === 0 && total > 0, 'M4 charm fix: no roam in the first 20 s (40 seeds); scroll every 6 s → 0 roams (8 s calm); roams still come later', { early, scrolly, total });
  }
  {
    const w = brainWorld(); await w.step(0.5);
    const i = w.brain.info();
    check(['brain-hunt', 'brain-bat', 'brain-edge', 'brain-adopt'].every((f) => i.features.includes(f)) && i.hunt && i.edge && 'count' in i.hunt && 'plan' in i.edge,
      'M4 §1.4: info() hunt / edge fields and features');
  }
}

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.msg}${!r.ok && r.detail !== undefined ? `  — ${JSON.stringify(r.detail)}` : ''}`);
}
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
