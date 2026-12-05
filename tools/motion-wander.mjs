// tools/motion-wander.mjs — [motion] acceptance numbers for request('wander') on the animator alone (fixed dt 1/60).
// usage: node tools/motion-wander.mjs [--seeds=1..10] [--vw=1280,900,700] [--reduced] [--out=file.json] [--quiet]
// Checks (motion-m1 DESIGN §6.1 + review): A1 homeT, A2 doneT, A3 home error/yaw, A4 final sit = start sit, A5 path shape,
// A6 variety, A7 planted-paw drift, A9 planted height / floor, A9b planted z ≤ 1 cm, A10 gliding, A11 footfalls,
// A12 stage box, A14 per-frame continuity / yaw rates, reach-guard body drop. Exit code 1 on any failed limit.
import { loadMK } from './motion-load.mjs';
import { writeFileSync } from 'node:fs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const range = (s) => { const [a, b] = String(s).split('..').map(Number); return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : String(s).split(',').map(Number); };
const SEEDS = range(ARGS.seeds || '1..10'), VWS = String(ARGS.vw || '1280,900,700').split(',').map(Number);
const REDUCED = !!ARGS.reduced, DT = 1 / 60, PXCM = 9.6;   // medium: canvas 240 css px = 25 cm
const MK = loadMK();
const sk = MK.Skeleton.get(), NB = sk.count;
const BOX = MK.Animator.BOX;
const LIM = { homeT: [9.5, 10.5], doneAfter: 1.8, homeErr: 0.5, yawDeg: 5, sitJoint: 0.2, drift: 0.1, pawY: 0.05, plantZ: 1.0,
  jointStep: 1.0, jointStepHop: 2.0, dv: 1.0, yawWalk: 120, yawPivot: 200, yawAllPlanted: 10, drop: 0.3 };

function settledSit(a) { a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); const W = Float64Array.from(a.world); a.debug.lifeScale = 1; return W; }

function runOne(seed, vw) {
  const vwCm = vw / PXCM, Ek = 12;                    // root bounds from the kitten's own envelope (review), Ek ≈ max |extents.x| walking
  const minX = Ek + 1, maxX = vwCm - Ek - 1;
  const homeX = minX + (maxX - minX) * [0.5, 0.15, 0.85, 0.3, 0.7][seed % 5];
  const a = MK.Animator.create({ seed: 100 + seed, reducedMotion: REDUCED });
  a.setBounds(minX, maxX); a.setPosition(homeX, 0); a.request('sit');
  const W0 = settledSit(a);
  const W = a.world, P = a.debug.P, cur = a.debug.cur, R = a.debug.R;
  let res = null, tDone = -1;
  const t0 = a.time;
  a.debug.resetDrop();
  a.request('wander', { homeX, seed, duration: 10, lookAt: [homeX + 6, 14, 18] }).then((r) => { res = r; });
  const phases = []; a.on('wander', (e) => phases.push([e.phase, +e.t.toFixed(2)]));
  const steps = []; a.on('footstep', (e) => steps.push([e.leg, a.time - t0]));
  const m = { maxDrift: 0, pawYdev: 0, plantZmax: -9, glideMax: 0, boxViol: 0, jointStep: 0, dvMax: 0, yawWalk: 0, yawPivot: 0, yawAllPl: 0,
    path: 0, far: 0, reversals: 0, lift: [0, 0, 0, 0], minY: 9, speedSamples: [], constRun: 0, homeT: -1 };
  const anchor = [null, null, null, null];
  const prevW = Float64Array.from(W);
  let prevX = a.position.x, prevV = 0, prevYaw = a.facing, lastDir = 0, noLift = 0, allPlYaw = 0, runT = 0, runV = 0, inHop = false;
  const C = a.contacts();
  const worst = {};
  const W_ = (k, v, info) => { if (!worst[k] || v > worst[k][0]) worst[k] = [+v.toFixed(3), info]; };
  let busyOff = -1;
  for (let f = 0; f < 60 * 16 && busyOff < 0; f++) {
    a.update(DT);
    const t = a.time - t0, st = a.state;
    if (!a.busy) busyOff = t;
    a.contacts(C);
    // A7 / A9 / A9b
    let anyLift = false, allPlanted = true;
    for (let i = 0; i < 4; i++) {
      const c = C[i];
      m.lift[i] = Math.max(m.lift[i], c.y - a.debug.RS.pawY);
      if (c.planted) {
        if (!anchor[i]) anchor[i] = [c.x, c.y, c.z];
        else m.maxDrift = Math.max(m.maxDrift, Math.hypot(c.x - anchor[i][0], c.y - anchor[i][1], c.z - anchor[i][2]));
        m.pawYdev = Math.max(m.pawYdev, Math.abs(c.y - a.debug.RS.pawY));
        m.plantZmax = Math.max(m.plantZmax, c.z); W_('plantZ', c.z, `${t.toFixed(2)} ${st} ${c.leg} yaw ${(a.facing * 57.3).toFixed(0)}`);
      } else { anchor[i] = null; anyLift = true; allPlanted = false; }
    }
    // A10 gliding: root moves while no paw lifted for > 0.4 s
    const dx = a.position.x - prevX;
    noLift = anyLift ? 0 : noLift + DT;
    if (noLift > 0.4) { m.glideMax = Math.max(m.glideMax, Math.abs(dx) / DT); W_('glide', Math.abs(dx) / DT, `${t.toFixed(2)} ${st} noLift ${noLift.toFixed(2)}`); }
    // A12 box
    const e = a.extents();
    if (e.minX < BOX.minX || e.maxX > BOX.maxX || e.minY < BOX.minY || e.maxY > BOX.maxY) m.boxViol++;
    m.minY = Math.min(m.minY, e.minY);
    // A14 continuity
    inHop = R.air;
    let js = 0;
    let jb = 0;
    for (let b = 1; b < NB; b++) { const o = 16 * b; const q = Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13], W[o + 14] - prevW[o + 14]); if (q > js) { js = q; jb = b; } }
    W_('jointStep', js, `${t.toFixed(2)} ${st} ${sk.names[jb]}`);
    m.jointStep = Math.max(m.jointStep, js); prevW.set(W);
    const v = dx / DT; m.dvMax = Math.max(m.dvMax, Math.abs(v - prevV)); W_('dv', Math.abs(v - prevV), `${t.toFixed(2)} ${st} v ${v.toFixed(1)}`); prevV = v;
    let dyaw = a.facing - prevYaw; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw)); prevYaw = a.facing;
    const yr = Math.abs(dyaw) / DT * 180 / Math.PI;
    if (st === 'walk' || st === 'trot') m.yawWalk = Math.max(m.yawWalk, yr); else m.yawPivot = Math.max(m.yawPivot, yr);
    if (allPlanted) { allPlYaw += Math.abs(dyaw); m.yawAllPl = Math.max(m.yawAllPl, allPlYaw * 180 / Math.PI); W_('yawAllPl', allPlYaw * 57.3, `${t.toFixed(2)} ${st}`); } else allPlYaw = 0;
    // A5 path shape
    m.path += Math.abs(dx); m.far = Math.max(m.far, Math.abs(a.position.x - homeX));
    if (Math.abs(dx) > 1e-4) { const d = Math.sign(dx); if (lastDir && d !== lastDir && Math.abs(a.position.x - homeX) > 1) m.reversals++; lastDir = d; }
    if (st === 'walk' || st === 'trot') {
      m.speedSamples.push(Math.abs(v));
      if (Math.abs(Math.abs(v) - runV) < 0.05 * runV) { runT += DT; m.constRun = Math.max(m.constRun, runT); } else { runT = 0; runV = Math.abs(v); }
    }
    if (m.homeT < 0 && a.debug.wander.homeT > 0) m.homeT = a.debug.wander.homeT;
    prevX = a.position.x;
  }
  tDone = busyOff;
  // the promise resolves in a microtask; res is read after the loop
  return Promise.resolve().then(() => {
    const homeErr = Math.abs(a.position.x - homeX), yawDeg = Math.abs(a.facing) * 180 / Math.PI;
    const W1 = settledSit(a); let sitJ = 0;
    for (let b = 1; b < NB; b++) { const o = 16 * b; sitJ = Math.max(sitJ, Math.hypot(W1[o + 12] - a.position.x - (W0[o + 12] - homeX), W1[o + 13] - W0[o + 13], W1[o + 14] - W0[o + 14])); }
    const sp = m.speedSamples, mean = sp.reduce((p, q) => p + q, 0) / Math.max(1, sp.length);
    const sd = Math.sqrt(sp.reduce((p, q) => p + (q - mean) ** 2, 0) / Math.max(1, sp.length));
    // A11: footfall order during the longest run of steps (cruise)
    const ord = steps.map((s) => s[0]).join(' ');
    const d = a.debug.wander;
    return {
      seed, vw, homeX: +homeX.toFixed(1), bounds: [+minX.toFixed(1), +maxX.toFixed(1)], template: d.template, side: d.points.length ? Math.sign(d.points[0][0] - homeX) || 0 : 0,
      pauses: phases.filter((p) => p[0] === 'pause').length, result: res, homeT: +m.homeT.toFixed(2), doneT: +tDone.toFixed(2),
      doneAfter: +(tDone - m.homeT).toFixed(2), homeErr: +homeErr.toFixed(3), yawDeg: +yawDeg.toFixed(2), sitJointCm: +sitJ.toFixed(3),
      path: +m.path.toFixed(1), far: +m.far.toFixed(1), reversals: m.reversals, speedMean: +mean.toFixed(1), speedSDpct: +(100 * sd / Math.max(1e-6, mean)).toFixed(0), constRunS: +m.constRun.toFixed(2),
      driftCm: +m.maxDrift.toFixed(3), pawYdev: +m.pawYdev.toFixed(3), plantZmax: +m.plantZmax.toFixed(2), glide: +m.glideMax.toFixed(2), boxViol: m.boxViol, extMinY: +m.minY.toFixed(2),
      jointStep: +m.jointStep.toFixed(2), dvMax: +m.dvMax.toFixed(2), yawWalk: +m.yawWalk.toFixed(0), yawPivot: +m.yawPivot.toFixed(0), yawAllPlanted: +m.yawAllPl.toFixed(1),
      liftFore: +Math.max(m.lift[0], m.lift[1]).toFixed(2), liftHind: +Math.max(m.lift[2], m.lift[3]).toFixed(2), dropMax: +a.debug.dropMax.toFixed(2),
      phases: phases.map((p) => p.join('@')).join(' '), footfalls: ord.slice(0, 120), worst,
    };
  });
}

const rows = [];
for (const vw of VWS) for (const seed of SEEDS) rows.push(await runOne(seed, vw));
const fails = [];
for (const r of rows) {
  const f = [];
  if (REDUCED) {
    if (r.result !== 'done') f.push('result ' + r.result);
    if (r.doneT > 3.5) f.push('A15 done ' + r.doneT);
    if (r.homeErr > 0.5) f.push('A15 dx ' + r.homeErr);
  } else {
    if (!(r.homeT >= LIM.homeT[0] && r.homeT <= LIM.homeT[1])) f.push('A1 homeT ' + r.homeT);
    if (r.doneAfter > LIM.doneAfter) f.push('A2 doneAfter ' + r.doneAfter);
    if (r.homeErr > LIM.homeErr || r.yawDeg > LIM.yawDeg) f.push('A3 ' + r.homeErr + '/' + r.yawDeg);
    if (r.sitJointCm > LIM.sitJoint) f.push('A4 ' + r.sitJointCm);
    if (r.reversals < 1) f.push('A5 reversals');
    if (r.speedSDpct < 15) f.push('A5 speedSD ' + r.speedSDpct);
    if (r.constRunS > 2) f.push('A5 constRun ' + r.constRunS);
    if (r.driftCm > LIM.drift) f.push('A7 drift ' + r.driftCm);
    if (r.pawYdev > LIM.pawY) f.push('A9 pawY ' + r.pawYdev);
    if (r.plantZmax > LIM.plantZ) f.push('A9b plantZ ' + r.plantZmax);
    if (r.glide > 0.5) f.push('A10 glide ' + r.glide);
    if (r.boxViol) f.push('A12 box ' + r.boxViol);
    if (r.jointStep > LIM.jointStep) f.push('A14 jointStep ' + r.jointStep);
    if (r.dvMax > LIM.dv * 1.0001) f.push('A14 dv ' + r.dvMax);
    if (r.yawWalk > LIM.yawWalk) f.push('A14 yawWalk ' + r.yawWalk);
    if (r.yawPivot > LIM.yawPivot) f.push('A14 yawPivot ' + r.yawPivot);
    if (r.yawAllPlanted > LIM.yawAllPlanted) f.push('A14 yawAllPlanted ' + r.yawAllPlanted);
    if (r.dropMax > LIM.drop) f.push('reachGuard drop ' + r.dropMax);
  }
  r.fails = f; if (f.length) fails.push(`vw${r.vw} seed${r.seed}: ${f.join(', ')}`);
}
// A6 variety
const combos = new Set(rows.filter((r) => r.vw === VWS[0]).map((r) => `${r.template}/${r.side}/${r.pauses}`));
const summary = { reduced: REDUCED, n: rows.length, combosAtFirstVw: combos.size, homeT: [Math.min(...rows.map((r) => r.homeT)), Math.max(...rows.map((r) => r.homeT))],
  doneAfterMax: Math.max(...rows.map((r) => r.doneAfter)), driftMax: Math.max(...rows.map((r) => r.driftCm)), jointStepMax: Math.max(...rows.map((r) => r.jointStep)),
  boxViol: rows.reduce((p, r) => p + r.boxViol, 0), plantZmax: Math.max(...rows.map((r) => r.plantZmax)), dropMax: Math.max(...rows.map((r) => r.dropMax)), fails: fails.length };
if (!ARGS.quiet) for (const r of rows) console.log(JSON.stringify({ ...r, phases: undefined, footfalls: undefined, worst: ARGS.worst ? r.worst : undefined }));
console.log('SUMMARY', JSON.stringify(summary));
for (const f of fails) console.log('FAIL', f);
if (ARGS.out) writeFileSync(ARGS.out, JSON.stringify({ summary, rows, limits: LIM }, null, 1));
process.exit(fails.length ? 1 : 0);
