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

// [ROAM] page roaming placement math (ROAM-DESIGN §2.2-2.4, test plan §5.3), pure: MK.App.page
{
  const P = App.page;
  check(!!P && typeof P.box === 'function' && typeof P.top === 'function' && typeof P.drop === 'function', 'ROAM MK.App.page exports box / top / ground / lift / drop');
  if (P) {
    const med = { pxX: 9.97, pxPerCm: 9.6, ky: 5.08, H: 240, bCm: 0, ek: 12 };
    const sizes = [[1280, 800, 102.4, 107.1], [1440, 900, 118.4, 126.8], [760, 600, 50.2, 67.7]];
    for (const [vw, vh, wx, wz] of sizes) {
      const b = P.box({ ...med, vw, vh });
      check(b.ok && Math.abs(b.x1 - b.x0 - wx) < 0.3 && Math.abs(b.z1 - b.z0 - wz) < 0.3 && b.z0 < b.z1 && b.z1 < 0,
        `ROAM box ${vw}x${vh}: ${wx} x ${wz} cm (§2.3), z0 < z1 < 0`, { w: +(b.x1 - b.x0).toFixed(2), d: +(b.z1 - b.z0).toFixed(2), z1: +b.z1.toFixed(2) });
    }
    const small = P.box({ ...med, vw: 640, vh: 800 }), low = P.box({ ...med, vw: 1280, vh: 380 }), bad = P.box({ ...med, vw: 1280, vh: 800, ky: NaN });
    check(!small.ok && !low.ok && !bad.ok, 'ROAM box: too narrow (640 px) / too low (380 px) / no ky → page.ok false', [small.ok, low.ok, bad.ok]);
    const b8 = P.box({ ...med, vw: 1280, vh: 800 });
    check(Math.abs(b8.bandTop - (800 - 144)) < 1e-9 && Math.abs(P.box({ ...med, vw: 1280, vh: 500 }).bandTop - (500 - 115.2)) < 1e-9,
      'ROAM drop band = lowest max(18 % vh, 12 cm) (144 px at vh 800; 115.2 px at vh 500)', b8.bandTop);
    // identity at home: t = 0, z = 0 → today's top0 = vh − groundY − FLOOR_LIFT·pxPerCm, after device-px snapping
    let same = 0, n = 0;
    for (const vh of [600, 777, 800, 900, 1111]) for (const H of [180, 240, 324]) for (const d of [1, 1.25, 2, 3]) {
      const groundY = H * 21 / 25, ppc = H / 25;
      const top0 = vh - groundY - 1 * ppc;
      const tp = P.top({ vh, pxPerCm: ppc, eyeZ: 0, ky: 5.08, cy: 0, groundY, H, u: 0 });
      n++; if (Math.round(top0 * d) / d === Math.round(tp * d) / d && Math.abs(top0 - tp) < 1e-9) same++;
    }
    check(same === n && P.ground(201.6, 240, 0) === 201.6, 'ROAM mapping identity: t = 0, z = 0 → canvas top = today\'s top0 (60 sizes × dpr, snapped)', { same, n });
    check(Math.abs(P.ground(201.6, 240, 1) - 144) < 1e-9 && Math.abs(P.ground(201.6, 240, 0.5) - 172.8) < 1e-9, 'ROAM origin row 201.6 px (t 0) → 144 px (t 1) at medium');
    // canvas inside the viewport for the root anywhere in the box at t = 1 (eye on the root; ±3 cm eye lag → lens shift ≤ 16 px)
    let inside = 0, cnt = 0, maxShift = 0;
    for (const [vw, vh] of [[1280, 800], [1440, 900], [760, 600]]) {
      const b = P.box({ ...med, vw, vh });
      for (let i = 0; i <= 20; i++) {
        const z = b.z0 + (b.z1 - b.z0) * i / 20;
        const top = P.top({ vh, pxPerCm: 9.6, eyeZ: z, ky: 5.08, cy: 0, groundY: 201.6, H: 240, u: 1 });
        cnt++; if (top >= 8 - 1e-9 && top + 240 <= vh - 8 + 1e-9) inside++;
        for (const lag of [-3, 3]) {
          const t2 = P.top({ vh, pxPerCm: 9.6, eyeZ: z + lag, ky: 5.08, cy: 0, groundY: 201.6, H: 240, u: 1 });
          maxShift = Math.max(maxShift, Math.max(0, -t2), Math.max(0, t2 + 240 - vh));
        }
      }
    }
    check(inside === cnt && maxShift <= 16, 'ROAM t = 1: canvas inside the viewport (8 px margin) for the root anywhere in the box at 3 sizes; eye lag needs ≤ 16 px lens shift', { inside, cnt, maxShift: +maxShift.toFixed(2) });
    // carry rebase keeps the canvas top (lift-off and mid-page drop): top = pageTop − rise(R.y)
    let keep = 0, kn = 0;
    for (const z of [-5, -30, -60, -100, -120]) for (const u of [0, 1]) {
      const base = (eyeZ) => P.top({ vh: 800, pxPerCm: 9.6, eyeZ, ky: 5.08, cy: 0, groundY: 201.6, H: 240, u });
      const y0 = 3, eye0 = z + 0.7;
      const before = base(eye0) - y0 * 9.6;
      const r = P.lift(z, 5.08, 9.6);
      const after = base(eye0 + r.dz) - (y0 - r.dy) * 9.6;
      kn++; if (Math.abs(before - after) < 0.5) keep++;
      const yL = 25, d = P.drop({ floorY: base(eye0) + 201.6 - (u ? 144 : 201.6) + 0 * u, yL, pxPerCm: 9.6, bandTop: 656, ky: 5.08 });
      if (d.zone === 'page') { const after2 = base(eye0 + d.dz) - (y0 + 10 - d.dy) * 9.6, before2 = base(eye0) - (y0 + 10) * 9.6; kn++; if (Math.abs(before2 - after2) < 0.5) keep++; }
    }
    check(keep === kn, 'ROAM rebase (lift-off, mid-page drop) keeps the canvas top within 0.5 px', { keep, kn });
    // drop zone: landing point = lowest hanging point + 1.5 cm vs the band top
    const z1 = P.drop({ floorY: 790.4, yL: 3, pxPerCm: 9.6, bandTop: 656, ky: 5.08 });
    const z2 = P.drop({ floorY: 790.4, yL: 30, pxPerCm: 9.6, bandTop: 656, ky: 5.08 });
    const z3 = P.drop({ floorY: 790.4, yL: 15.5, pxPerCm: 9.6, bandTop: 656, ky: 5.08 });   // landY = 790.4 − 14·9.6 = 656.0 → home (on the line)
    check(z1.zone === 'home' && z1.dz === 0 && z2.zone === 'page' && Math.abs(z2.dy - 28.5) < 1e-9 && Math.abs(z2.dz + 28.5 * 9.6 / 5.08) < 1e-9 && z3.zone === 'home',
      'ROAM drop zone: low → home (no rebase); high → page, dy = yL − 1.5, dz = −dy·pxPerCm/ky; the band line itself is home', [z1, z2, z3].map((z) => z.zone));
    check(P.smooth(0) === 0 && P.smooth(1) === 1 && Math.abs(P.smooth(0.5) - 0.5) < 1e-12 && P.BLEND.walk === 0.8 && P.BLEND.lift === 0.5 && P.BLEND.drop === 0.8, 'ROAM camera blend: smoothstep, 0.8 (walking: the fastest; [polish] slower while the planted paws are spread in depth, <= 3 s) / 0.5 / 0.8 s');
  }
}

console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
