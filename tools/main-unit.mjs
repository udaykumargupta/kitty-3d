#!/usr/bin/env node
// tools/main-unit.mjs — [APP-MAIN, M3 §3.11] node unit tests for app/main.js pure parts: the time-based sleep throttle
// MK.App.sleepGate(acc, frameMs) and the tick's decision MK.App.frameGate(asleep, acc, frameMs).
//   node tools/main-unit.mjs        exit code 0 = all passed
// Fake rAF timestamps at 60, 120 and 144 Hz (± 0.3 ms jitter, seeded) over 10 s asleep: rendered fps ≤ 20.0 and the
// median render interval ≥ 48 ms at each rate; leaving sleep renders the very next frame; awake renders every frame.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = { console, Math, Number, Promise, Object, Array, Error, Date, performance: { now: () => 0 } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'extension/app/main.js'), 'utf8'), sandbox, { filename: 'main.js' });
const App = sandbox.MochiKitten && sandbox.MochiKitten.App;

let fails = 0, n = 0;
function check(ok, name, detail) { n++; if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); }
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

check(!!App && typeof App.sleepGate === 'function' && typeof App.frameGate === 'function', 'MK.App exports sleepGate and frameGate');
if (!App || typeof App.sleepGate !== 'function') { // [M4] v1 battery fix: awake, at home and not moving → about 30 fps (a frame is skipped if < 31 ms passed); leaving idle
// renders the very next frame with the accumulated time
function runIdle(hz, seconds, idleAt, seed) {
  const r = rng(seed), period = 1000 / hz;
  let t = 0, acc = 0, lastRender = 0, sum = 0;
  const intervals = [], renders = [];
  for (let i = 1; i <= Math.round(seconds * hz); i++) {
    const nt = i * period + (r() * 2 - 1) * 0.3; const frameMs = nt - t; t = nt;
    const g = App.frameGate(false, acc, frameMs, idleAt(i));
    acc = g.acc;
    if (g.render) { renders.push(i); sum += g.dtMs; if (lastRender) intervals.push(t - lastRender); lastRender = t; }
  }
  return { renders, intervals, sum, t };
}
check(App.IDLE_GATE === 31, 'IDLE_GATE = 31 ms', App.IDLE_GATE);
for (const hz of [60, 90, 120, 144]) {
  const { renders, intervals, sum, t } = runIdle(hz, 10, () => true, 3 * hz);
  const fps = renders.length / 10;
  check(fps >= 24 && fps <= 31 && median(intervals) >= 31, `idle at home ${hz} Hz: ~30 fps (24-31), median interval ≥ 31 ms`, { fps, median: +median(intervals).toFixed(2) });
  check(Math.abs(sum - t) < 40, `idle ${hz} Hz: the sim gets the accumulated real time (no lost frames)`, { simMs: +sum.toFixed(1), realMs: +t.toFixed(1) });
  const at = Math.round(2 * hz) + 1;
  const lv = runIdle(hz, 3, (i) => i < at, 11 + hz);
  const after = lv.renders.filter((i) => i >= at);
  check(after[0] === at && after.length === Math.round(3 * hz) - at + 1, `${hz} Hz: leaving idle (a walk / hover starts) renders the very next frame and every frame after`, { first: after[0], at });
}
{ const g = App.frameGate(true, 20, 16.7, true); check(g.render === false && Math.abs(g.acc - 36.7) < 1e-9, 'asleep wins over idle (49 ms sleep gate)', g); }

// [M4 §3.15] tab return plan (pure): hidden < 2 min → none; ≥ 2 min awake idle at home → loaf; ≥ 10 min → sleep;
// asleep / mid-act / busy → none; already loafed and < 10 min → none
check(typeof App.returnPlan === 'function', 'MK.App exports returnPlan');
if (typeof App.returnPlan === 'function') {
  const home = { behaviour: 'home', busy: false, state: 'sit' };
  const cases = [
    [30e3, home, 'none'], [119e3, home, 'none'], [120e3, home, 'loaf'], [3 * 60e3, home, 'loaf'], [9.9 * 60e3, home, 'loaf'],
    [10 * 60e3, home, 'sleep'], [12 * 60e3, home, 'sleep'], [3 * 60e3, { behaviour: 'home', busy: false, state: 'loaf' }, 'none'],
    [12 * 60e3, { behaviour: 'home', busy: false, state: 'loaf' }, 'sleep'], [12 * 60e3, { behaviour: 'sleep', busy: false, state: 'sleep' }, 'none'],
    [3 * 60e3, { behaviour: 'idle', busy: true, state: 'walk' }, 'none'], [3 * 60e3, { behaviour: 'wander', busy: true, state: 'walk' }, 'none'],
    [3 * 60e3, { behaviour: 'home', busy: true, state: 'sit' }, 'none'], [NaN, home, 'none'],
  ];
  for (const [ms, st, want] of cases) { const got = App.returnPlan(ms, st); check(got === want, `returnPlan(${ms / 60e3} min, ${st.behaviour}/${st.state}${st.busy ? '/busy' : ''}) = ${want}`, got); }
}

console.log(`\n${n - fails}/${n} passed`); process.exit(1); }

// pure: same input, same output; fresh object; no shared state
{
  const a = App.sleepGate(30, 16.7), b = App.sleepGate(30, 16.7), c = App.sleepGate(40, 9);
  check(a.render === false && Math.abs(a.acc - 46.7) < 1e-9 && b.acc === a.acc && a !== b, 'sleepGate pure: 30 + 16.7 → no render, acc 46.7', a);
  check(c.render === true && c.acc === 0 && Math.abs(c.dtMs - 49) < 1e-9, 'sleepGate: reaching 49 ms renders, resets acc, dt = accumulated', c);
}

function run(hz, seconds, asleepAt, seed) {
  const r = rng(seed), period = 1000 / hz;
  let t = 0, acc = 0, lastRender = 0;
  const intervals = [], renders = [];
  const frames = Math.round(seconds * hz);
  for (let i = 1; i <= frames; i++) {
    const nt = i * period + (r() * 2 - 1) * 0.3;
    const frameMs = nt - t; t = nt;
    const asleep = asleepAt(i, t);
    const g = App.frameGate(asleep, acc, frameMs);
    acc = g.acc;
    if (g.render) { renders.push({ i, t, asleep, dtMs: g.dtMs }); if (lastRender) intervals.push(t - lastRender); lastRender = t; }
  }
  return { renders, intervals, frames };
}
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

for (const hz of [60, 120, 144]) {
  for (const seed of [1, 7, 4242]) {
    const { renders, intervals } = run(hz, 10, () => true, seed * 31 + hz);
    const fps = renders.length / 10, med = median(intervals);
    const sumDt = renders.reduce((a, x) => a + x.dtMs, 0);
    check(fps <= 20.0 && med >= 48, `asleep ${hz} Hz (seed ${seed}): fps ≤ 20.0, median interval ≥ 48 ms`, { fps, median: +med.toFixed(2) });
    check(Math.abs(sumDt - renders[renders.length - 1].t) < 60, `asleep ${hz} Hz (seed ${seed}): the sim gets the accumulated real time`, { simMs: +sumDt.toFixed(1), realMs: +renders[renders.length - 1].t.toFixed(1) });
  }
  // leaving sleep: frames 1..300 asleep, then awake → the very next frame renders, and every later one
  const wakeAt = Math.round(3 * hz) + 1;
  const { renders } = run(hz, 4, (i) => i < wakeAt, 99 + hz);
  const after = renders.filter((x) => x.i >= wakeAt).map((x) => x.i);
  const expect = []; for (let i = wakeAt; i <= Math.round(4 * hz); i++) expect.push(i);
  check(after[0] === wakeAt && after.length === expect.length, `${hz} Hz: leaving sleep renders the very next frame and every frame after`, { first: after[0], wakeAt, n: after.length, want: expect.length });
  // awake: every frame renders with its own dt (M2 behaviour unchanged)
  const aw = run(hz, 2, () => false, 5 + hz);
  check(aw.renders.length === aw.frames && aw.renders.every((x) => x.dtMs > 0 && x.dtMs < 1000 / hz + 1), `${hz} Hz awake: every frame renders with its own frame time`, { renders: aw.renders.length, frames: aw.frames });
}

// [M4] v1 battery fix: awake, at home and not moving → about 30 fps (a frame is skipped if < 31 ms passed); leaving idle
// renders the very next frame with the accumulated time
function runIdle(hz, seconds, idleAt, seed) {
  const r = rng(seed), period = 1000 / hz;
  let t = 0, acc = 0, lastRender = 0, sum = 0;
  const intervals = [], renders = [];
  for (let i = 1; i <= Math.round(seconds * hz); i++) {
    const nt = i * period + (r() * 2 - 1) * 0.3; const frameMs = nt - t; t = nt;
    const g = App.frameGate(false, acc, frameMs, idleAt(i));
    acc = g.acc;
    if (g.render) { renders.push(i); sum += g.dtMs; if (lastRender) intervals.push(t - lastRender); lastRender = t; }
  }
  return { renders, intervals, sum, t };
}
check(App.IDLE_GATE === 31, 'IDLE_GATE = 31 ms', App.IDLE_GATE);
for (const hz of [60, 90, 120, 144]) {
  const { renders, intervals, sum, t } = runIdle(hz, 10, () => true, 3 * hz);
  const fps = renders.length / 10;
  check(fps >= 24 && fps <= 31 && median(intervals) >= 31, `idle at home ${hz} Hz: ~30 fps (24-31), median interval ≥ 31 ms`, { fps, median: +median(intervals).toFixed(2) });
  check(Math.abs(sum - t) < 40, `idle ${hz} Hz: the sim gets the accumulated real time (no lost frames)`, { simMs: +sum.toFixed(1), realMs: +t.toFixed(1) });
  const at = Math.round(2 * hz) + 1;
  const lv = runIdle(hz, 3, (i) => i < at, 11 + hz);
  const after = lv.renders.filter((i) => i >= at);
  check(after[0] === at && after.length === Math.round(3 * hz) - at + 1, `${hz} Hz: leaving idle (a walk / hover starts) renders the very next frame and every frame after`, { first: after[0], at });
}
{ const g = App.frameGate(true, 20, 16.7, true); check(g.render === false && Math.abs(g.acc - 36.7) < 1e-9, 'asleep wins over idle (49 ms sleep gate)', g); }

// [M4 §3.15] tab return plan (pure): hidden < 2 min → none; ≥ 2 min awake idle at home → loaf; ≥ 10 min → sleep;
// asleep / mid-act / busy → none; already loafed and < 10 min → none
check(typeof App.returnPlan === 'function', 'MK.App exports returnPlan');
if (typeof App.returnPlan === 'function') {
  const home = { behaviour: 'home', busy: false, state: 'sit' };
  const cases = [
    [30e3, home, 'none'], [119e3, home, 'none'], [120e3, home, 'loaf'], [3 * 60e3, home, 'loaf'], [9.9 * 60e3, home, 'loaf'],
    [10 * 60e3, home, 'sleep'], [12 * 60e3, home, 'sleep'], [3 * 60e3, { behaviour: 'home', busy: false, state: 'loaf' }, 'none'],
    [12 * 60e3, { behaviour: 'home', busy: false, state: 'loaf' }, 'sleep'], [12 * 60e3, { behaviour: 'sleep', busy: false, state: 'sleep' }, 'none'],
    [3 * 60e3, { behaviour: 'idle', busy: true, state: 'walk' }, 'none'], [3 * 60e3, { behaviour: 'wander', busy: true, state: 'walk' }, 'none'],
    [3 * 60e3, { behaviour: 'home', busy: true, state: 'sit' }, 'none'], [NaN, home, 'none'],
  ];
  for (const [ms, st, want] of cases) { const got = App.returnPlan(ms, st); check(got === want, `returnPlan(${ms / 60e3} min, ${st.behaviour}/${st.state}${st.busy ? '/busy' : ''}) = ${want}`, got); }
}

console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
