// tools/motion-report.mjs — [motion] numeric verification of MK.Animator: foot slip per gait/transition, stage-box
// violations, update() timing, heap growth (allocation check), determinism and a 10-simulated-minute fuzz.
// usage: node tools/motion-report.mjs   (also imported by shots-motion.mjs)
import { loadMK } from './motion-load.mjs';
import v8 from 'node:v8';
import vm from 'node:vm';

const DT = 1 / 60;
export function runReport({ fuzzMinutes = 10 } = {}) {
  const MK = loadMK();
  const sk = MK.Skeleton.get(), I = sk.index;
  const PAWS = [I.fingersL, I.fingersR, I.toesL, I.toesR];
  const mk = (seed = 7) => { const a = MK.Animator.create({ seed }); a.setBounds(-300, 300); a.setPosition(0, 0); return a; };
  const nanPose = (a) => { for (const v of a.pose.rot) if (!Number.isFinite(v)) return true; for (const v of a.pose.pos) if (!Number.isFinite(v)) return true; return !Number.isFinite(a.pose.pupil) || !Number.isFinite(a.pose.whiskers) || !Number.isFinite(a.pose.furPuff); };

  // ---------------- foot slip
  function slip(a, sec, script = []) {
    const W = a.world; const anchor = [null, null, null, null]; let max = 0, frames = 0, planted = 0; const byState = {};
    script = script.slice();
    for (let f = 0, t = 0; f < Math.round(sec / DT); f++, t += DT) {
      while (script.length && script[0][0] <= t + 1e-9) script.shift()[1](a);
      a.update(DT); frames++;
      for (let i = 0; i < 4; i++) {
        const L = a.gait.legs[i]; const o = 16 * PAWS[i];
        const w = a.debug.cur[a.debug.P['w' + i]];
        if (L.planted && !a.debug.R.air && !a.debug.R.carried && w < 0.02) {
          planted++;
          if (!anchor[i]) anchor[i] = [W[o + 12], W[o + 13], W[o + 14]];
          else { const s = Math.hypot(W[o + 12] - anchor[i][0], W[o + 13] - anchor[i][1], W[o + 14] - anchor[i][2]); max = Math.max(max, s); byState[a.state] = Math.max(byState[a.state] || 0, s); }
        } else anchor[i] = null;
      }
    }
    for (const k in byState) byState[k] = +byState[k].toFixed(4);
    return { maxSlipCm: +max.toFixed(4), byState, plantedSamples: planted };
  }
  const slipRes = {
    walk: slip(mk(), 6, [[0, (a) => a.request('walkTo', { x: 120 })]]),
    trot: slip(mk(), 5, [[0, (a) => a.request('walkTo', { x: 200, gait: 'trot' })]]),
    walkBackAndForth: slip(mk(), 12, [[0, (a) => a.request('walkTo', { x: 40 })], [3, (a) => a.request('walkTo', { x: -30 })], [6.5, (a) => a.request('walkTo', { x: 10, gait: 'trot' })], [8, (a) => a.request('walkTo', { x: -20 })]]),
    turnInPlace: slip(mk(), 4, [[0, (a) => a.request('walkTo', { x: -2 })]]),
    sitDownStandUp: slip(mk(), 6, [[0, (a) => a.request('sit')], [3, (a) => a.request('stand')]]),
    stretch: slip(mk(), 5, [[0, (a) => a.request('stretch')]]),
  };
  // gait metrics (frequency, speed, duty, footfall order)
  function gaitMetrics(g, x) {
    const a = mk(); const order = []; a.on('footstep', (e) => order.push(e.leg));
    a.request('walkTo', { x, gait: g });
    let t = 0, x0 = 0, f0 = 0, stance = [0, 0, 0, 0], n = 0;
    for (; t < 3.5; t += DT) { a.update(DT); if (t > 1.5) { if (!x0) { x0 = a.position.x; f0 = t; } n++; for (let i = 0; i < 4; i++) stance[i] += a.gait.legs[i].planted ? 1 : 0; } }
    return { freqHz: +a.gait.freq.toFixed(2), speedCmS: +((a.position.x - x0) / (t - f0)).toFixed(1), duty: stance.map((s) => +(s / n).toFixed(2)), footfalls: order.slice(4, 12).join(' ') };
  }
  const gaits = { walk: gaitMetrics('walk', 150), trot: gaitMetrics('trot', 300) };

  // ---------------- stage box over a tour of every action
  const ext = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  function boxTour() {
    const a = mk(11); const B = a.BOX; let viol = 0, frames = 0; const worst = { minX: 0, maxX: 0, minY: 0, maxY: 0 }; const byState = {};
    const tour = [['sit'], ['groom'], ['stretch'], ['yawn'], ['meow', { kind: 'meow' }], ['loaf'], ['sleep'], ['wake'], ['stand'], ['walkTo', { x: 40 }], ['walkTo', { x: -40, gait: 'trot' }],
      ['crouch'], ['pounce', { x: 10 }], ['bat', { x: 0, y: 14 }], ['knead'], ['slowBlink'], ['shake'], ['pickup'], ['drop'], ['enter', { fromX: -70, toX: 0 }], ['exit', { toX: 70 }]];
    for (const [act, o] of tour) {
      const p = a.request(act, o);
      let done = false; p.then(() => { done = true; });
      for (let t = 0; t < 9; t += DT) {
        if (act === 'pickup') a.dragTo(Math.sin(t * 4) * 12, 30 + 4 * Math.sin(t * 2.3));
        a.update(DT); frames++;
        a.extents(ext);
        const bad = ext.minX < B.minX || ext.maxX > B.maxX || ext.minY < B.minY || ext.maxY > B.maxY;
        if (bad) { viol++; byState[a.state] = (byState[a.state] || 0) + 1; }
        worst.minX = Math.min(worst.minX, ext.minX); worst.maxX = Math.max(worst.maxX, ext.maxX); worst.minY = Math.min(worst.minY, ext.minY); worst.maxY = Math.max(worst.maxY, ext.maxY);
        if (act === 'pickup' && t > 2.5) break;
        if (done && t > 0.5) break;
      }
    }
    for (const k in worst) worst[k] = +worst[k].toFixed(2);
    return { frames, violations: viol, byState, extentsCm: worst, box: B };
  }
  const box = boxTour();

  // ---------------- timing + heap growth
  function timing() {
    const a = mk(5); const times = [];
    const script = [[0, 'walkTo', { x: 60 }], [4, 'sit'], [6, 'groom'], [11, 'walkTo', { x: -40, gait: 'trot' }], [14, 'stretch'], [18, 'sleep'], [24, 'wake'], [26, 'pounce', { x: 0 }]];
    let k = 0;
    for (let t = 0; t < 30; t += DT) {
      while (k < script.length && script[k][0] <= t) { a.request(script[k][1], script[k][2]); k++; }
      a.setLookTarget([Math.sin(t) * 30, 15, 20]);
      const t0 = performance.now(); a.update(DT); times.push(performance.now() - t0);
    }
    const warm = times.slice(300).sort((x, y) => x - y);
    const q = (p) => +warm[Math.floor(p * (warm.length - 1))].toFixed(4);
    // heap growth over 3000 updates with no requests (steady walking + look target)
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc');
    const b = mk(9); b.request('walkTo', { x: 280 }); const lt = [10, 15, 20];
    for (let i = 0; i < 300; i++) b.update(DT);
    gc(); const h0 = process.memoryUsage().heapUsed;
    for (let i = 0; i < 3000; i++) { b.setLookTarget(lt); b.update(DT); }
    const h1 = process.memoryUsage().heapUsed;
    return { medianMs: q(0.5), p95Ms: q(0.95), p99Ms: q(0.99), maxMs: q(1), samples: warm.length, heapGrowthBytesPer3000Updates: h1 - h0 };
  }
  const time = timing();

  // ---------------- determinism
  function trace(seed) {
    const a = mk(seed); const out = [];
    const r = MK.math.rng(99);
    const acts = ['sit', 'groom', 'walkTo', 'stretch', 'meow', 'pounce', 'sleep', 'wake', 'stand', 'knead'];
    for (let f = 0; f < 3600; f++) {
      if (f % 120 === 0) a.request(acts[Math.floor(r() * acts.length)], { x: (r() - 0.5) * 80, kind: 'trill' });
      a.update(f % 7 === 0 ? 1 / 30 : DT);
      if (f % 60 === 0) out.push(Array.from(a.pose.rot).join(','));
    }
    return out.join('|');
  }
  const deterministic = trace(3) === trace(3);
  const seedsDiffer = trace(3) !== trace(4);

  // ---------------- fuzz
  function fuzz(minutes) {
    const a = mk(1234); const r = MK.math.rng(4321);
    const ACTS = ['sit', 'stand', 'loaf', 'sleep', 'wake', 'groom', 'stretch', 'yawn', 'knead', 'slowBlink', 'shake', 'meow', 'walkTo', 'enter', 'exit', 'crouch', 'pounce', 'bat', 'pickup', 'drop', 'bogus',
      // motion-m1: wander + hover kinds
      'wander', 'wander', 'walkPath', 'perk', 'sniff', 'lookAround', 'lookAbout', 'dance', 'dance', 'pawLifts', 'headTilt', 'pounceInPlace'];
    let requested = 0, settled = 0, nan = 0, frames = 0, t = 0, nextReq = 0, interrupted = 0, doneN = 0, maxY = 0, minX = 1e9, maxX = -1e9;
    const pend = new Set();
    const junk = [NaN, Infinity, -Infinity, undefined, null, 1e9, -1e9, 'x'];
    const val = (s) => (r() < 0.08 ? junk[Math.floor(r() * junk.length)] : (r() - 0.5) * s);
    a.setBounds(-120, 120);
    while (t < minutes * 60) {
      if (t >= nextReq) {
        const act = ACTS[Math.floor(r() * ACTS.length)];
        const o = { x: val(300), y: val(40), fromX: val(300), toX: val(300), gait: r() < 0.5 ? 'trot' : 'walk', kind: ['mew', 'meow', 'trill', 'zzz'][Math.floor(r() * 4)],
          homeX: val(200), seed: Math.floor(r() * 1e6), duration: r() < 0.1 ? val(40) : 10, look: r() < 0.5 ? [val(200), val(40), val(40)] : undefined,
          points: r() < 0.9 ? [[val(200), 0], [val(200), 0], [val(200), 0]] : 'junk', dur: val(4), pauses: r() < 0.5 ? [{ at: 1, kind: 'sniff', dur: val(3) }] : undefined };
        if (r() < 0.2) a.setHome(val(200));
        const p = a.request(act, r() < 0.05 ? undefined : o); requested++;
        const tok = {}; pend.add(tok);
        p.then((res) => { settled++; pend.delete(tok); if (res === 'interrupted') interrupted++; else doneN++; });
        nextReq = t + 0.05 + r() * 3;
      }
      if (r() < 0.02) a.setLookTarget(r() < 0.2 ? null : [val(200), val(80), val(60)]);
      if (r() < 0.02) a.setPetting(r() < 0.1 ? NaN : r());
      if (r() < 0.3) a.dragTo(val(200), val(80));
      if (r() < 0.002) a.setBounds(val(200), val(200));
      if (r() < 0.002) a.setBounds(-120, 120);
      if (r() < 0.001) a.setPosition(val(100), r() < 0.5 ? 0 : r() * 30);
      const dt = r() < 0.01 ? junk[Math.floor(r() * 3)] : r() < 0.05 ? r() * 0.25 : r() < 0.02 ? 0 : 1 / 60 + (r() - 0.5) * 0.01;
      a.update(dt);
      t += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
      frames++;
      if (nanPose(a) || !Number.isFinite(a.position.x) || !Number.isFinite(a.position.y) || !Number.isFinite(a.facing)) nan++;
      maxY = Math.max(maxY, a.position.y); minX = Math.min(minX, a.position.x); maxX = Math.max(maxX, a.position.x);
    }
    // let the last request finish
    const last = a.request('sit'); requested++; let lastDone = false; last.then(() => { lastDone = true; settled++; });
    return { simulatedMinutes: minutes, frames, requested, nanFrames: nan, pendingBeforeFinal: pend.size, interrupted, done: doneN, rangeX: [+minX.toFixed(1), +maxX.toFixed(1)], maxY: +maxY.toFixed(1), finish: () => { for (let i = 0; i < 600; i++) a.update(DT); return { lastDone, settled, requested, unsettled: requested - settled }; } };
  }
  const fz = fuzz(fuzzMinutes);
  return { fz, slipRes, gaits, box, time, deterministic, seedsDiffer,
    get summary() { return { gaits, slip: Object.fromEntries(Object.entries(slipRes).map(([k, v]) => [k, v.maxSlipCm])), box: { violations: box.violations, frames: box.frames, extents: box.extentsCm, byState: box.byState }, timing: time, deterministic, seedsDiffer, fuzz: this.fuzzSummary }; } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rep = runReport();
  await new Promise((r) => setTimeout(r, 0));
  const fin = rep.fz.finish();
  await new Promise((r) => setTimeout(r, 0));
  const fin2 = { ...fin, settled: fin.settled };
  rep.fuzzSummary = { ...rep.fz, finish: undefined, after: fin2 };
  console.log(JSON.stringify({ gaits: rep.gaits, slip: rep.slipRes, box: rep.box, timing: rep.time, deterministic: rep.deterministic, seedsDiffer: rep.seedsDiffer, fuzz: rep.fuzzSummary }, null, 1));
}
