// tools/motion-hover.mjs — [motion] hover-action acceptance on the animator alone (fixed dt 1/60).
// usage: node tools/motion-hover.mjs [--seeds=1..5] [--reduced] [--interrupt] [--out=file.json] [--quiet]
//   B2: every P0 kind supported, 1.2-4.5 s, ends in the home sit at the start x ± 0.5 cm, yaw 0 ± 3°, sit = start sit
//   B4: dance hops (count, airborne time per hop, apex, lateral travel along stage x, arch of the mid spine)
//   A12/A14 during actions (stage box, per-frame joint step ≤ 1 cm, ≤ 2 cm during hops/swipes), planted z ≤ 1 cm
//   --interrupt: every kind × click (wander) at 0.1 s, 0.4 s, 25/50/75/95 % and mid-air → homeT, home error, pose jumps
import { loadMK } from './motion-load.mjs';
import { writeFileSync } from 'node:fs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const range = (s) => { const [a, b] = String(s).split('..').map(Number); return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : String(s).split(',').map(Number); };
const SEEDS = range(ARGS.seeds || '1..5'), REDUCED = !!ARGS.reduced, DT = 1 / 60;
const MK = loadMK();
const sk = MK.Skeleton.get(), NB = sk.count, I = sk.index, BOX = MK.Animator.BOX;
const P0 = ['dance', 'pawLifts', 'headTilt', 'bat', 'groom', 'stretch', 'knead', 'slowBlink'];
const HOME = 60;
// M2: P0 + every extra kind the animator supports (pounceInPlace/wiggle/roll), or --kinds=a,b
const KLIST = ARGS.kinds ? String(ARGS.kinds).split(',') : P0.concat(['pounceInPlace', 'wiggle', 'roll'].filter((k) => MK.Animator.create({ seed: 1 }).supports(k)));
const HOPPY = { dance: 1, pounceInPlace: 1 };

function mk(seed) {
  const a = MK.Animator.create({ seed: 200 + seed, reducedMotion: REDUCED });
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); a.debug.lifeScale = 1;
  return a;
}
function sitDiff(a, W0) {
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); a.debug.lifeScale = 1;
  const W = a.world; let d = 0;
  for (let b = 1; b < NB; b++) { const o = 16 * b; d = Math.max(d, Math.hypot(W[o + 12] - a.position.x - (W0[o + 12] - HOME), W[o + 13] - W0[o + 13], W[o + 14] - W0[o + 14])); }
  return d;
}

function runAction(kind, seed, interruptAt) {
  const a = mk(seed);
  const W0 = Float64Array.from(a.world), W = a.world, R = a.debug.R;
  const C = a.contacts();
  const prevW = Float64Array.from(W);
  const m = { dur: 0, box: 0, jump: 0, jumpHop: 0, plantZ: -9, hops: [], arch: 0, onlyHind: 0, states: new Set() };
  let hop = null;
  a.on('hop', (e) => { if (e.phase === 'up') hop = { t0: a.time, x0: a.position.x, apex: 0 }; else if (hop) { hop.air = a.time - hop.t0; hop.dx = a.position.x - hop.x0; m.hops.push(hop); hop = null; } });
  const restSpine = Float64Array.from([W0[16 * I.spine2 + 13]]);
  void restSpine;
  const t0 = a.time;
  a.request(kind, { look: [HOME + 6, 12, 18], seed });
  let done = -1, interrupted = null, prevX = a.position.x;
  for (let f = 0; f < 60 * (interruptAt != null ? 24 : 9); f++) {
    const t = a.time - t0;
    if (interruptAt != null && !interrupted && (interruptAt === 'air' ? R.air : t >= interruptAt)) {
      interrupted = { at: +t.toFixed(2), state: a.state, air: R.air, t0: a.time, homeT: -1 };
      a.request('wander', { homeX: HOME, seed, duration: 10 }).then((r) => { interrupted.result = r; });
    }
    a.update(DT);
    const tt = a.time - t0;
    a.contacts(C);
    for (const c of C) if (c.planted) m.plantZ = Math.max(m.plantZ, c.z);
    const e = a.extents(); if (e.minX < BOX.minX || e.maxX > BOX.maxX || e.minY < BOX.minY || e.maxY > BOX.maxY) m.box++;
    const dx = a.position.x - prevX; prevX = a.position.x;
    let js = 0; for (let b = 1; b < NB; b++) { const o = 16 * b; js = Math.max(js, Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13], W[o + 14] - prevW[o + 14])); }
    prevW.set(W);
    const hopFrame = R.air || hop || m.wasHop; m.wasHop = R.air || !!hop;
    if (hopFrame || a.state === 'bat') m.jumpHop = Math.max(m.jumpHop, js); else if (js > m.jump) { m.jump = js; m.jumpAt = (a.time - t0).toFixed(2) + ' ' + a.state; }
    if (hop) hop.apex = Math.max(hop.apex, a.position.y);
    m.states.add(a.state);
    if (kind === 'dance') {
      // arch: mid spine (spine2 joint) height above the line pelvis→chest joints
      const yP = W[16 * I.spine1 + 13], yS = W[16 * I.spine2 + 13], yC = W[16 * I.chest + 13];
      m.arch = Math.max(m.arch, yS - (yP + yC) / 2);
      const cc = a.contacts(), py = a.debug.RS.pawY;
      if (cc[0].y > py + 0.25 && cc[1].y > py + 0.25 && !R.air) { m.hindRun = (m.hindRun || 0) + DT; m.onlyHind = Math.max(m.onlyHind, m.hindRun); } else m.hindRun = 0;
    }
    if (interrupted) {
      if (interrupted.homeT < 0 && a.debug.wander.homeT > 0) interrupted.homeT = +(a.debug.wander.homeT).toFixed(2);
      if (!a.busy) { interrupted.doneT = +(a.time - interrupted.t0).toFixed(2); break; }
    } else if (!a.busy) { done = tt; break; }
  }
  return Promise.resolve().then(() => {
    const out = { kind, seed, sup: a.supports(kind), states: [...m.states].join('/'), box: m.box, jump: +m.jump.toFixed(2), jumpAt: m.jumpAt, jumpHop: +m.jumpHop.toFixed(2), plantZ: +m.plantZ.toFixed(2) };
    if (interrupted) {
      Object.assign(out, { interruptAt: interruptAt, at: interrupted.at, fromState: interrupted.state, air: interrupted.air, result: interrupted.result || null, homeT: interrupted.homeT, doneT: interrupted.doneT,
        homeErr: +Math.abs(a.position.x - HOME).toFixed(3), yawDeg: +(Math.abs(a.facing) * 57.2958).toFixed(2) });
    } else {
      Object.assign(out, { dur: +done.toFixed(2), endX: +(a.position.x - HOME).toFixed(3), yawDeg: +(Math.abs(a.facing) * 57.2958).toFixed(2), state: a.state, sitDiff: +sitDiff(a, W0).toFixed(3) });
      if (kind === 'dance') Object.assign(out, { hops: m.hops.map((h) => ({ air: +h.air.toFixed(3), apex: +h.apex.toFixed(2), dx: +h.dx.toFixed(2) })), archCm: +m.arch.toFixed(2), onlyHindS: +m.onlyHind.toFixed(2) });
    }
    return out;
  });
}

const rows = [], fails = [];
if (!ARGS.interrupt) {
  for (const kind of KLIST) for (const seed of SEEDS) {
    const r = await runAction(kind, seed);
    const f = [];
    if (!r.sup) f.push('unsupported');
    if (!(r.dur >= 1.2 && r.dur <= 4.5)) f.push('B2 dur ' + r.dur);
    if (Math.abs(r.endX) > 0.5) f.push('B2 endX ' + r.endX);
    if (r.yawDeg > 3) f.push('B2 yaw ' + r.yawDeg);
    if (r.state !== 'sit') f.push('B2 end state ' + r.state);
    if (r.sitDiff > 0.2) f.push('A4 sit ' + r.sitDiff);
    if (r.box) f.push('A12 box ' + r.box);
    if (r.jump > 1.0) f.push('A14 jump ' + r.jump);
    if (r.jumpHop > 2.0) f.push('A14 hop jump ' + r.jumpHop);
    if (r.plantZ > 1.0) f.push('A9b plantZ ' + r.plantZ);
    if (kind === 'dance' && !REDUCED) {
      const side = r.hops.filter((h) => Math.abs(h.dx) >= 1.0);   // M2: side hops travel; the pronk (only in the 'pronk' finale) is in place
      if (side.length < 2 || side.length > 5) f.push('B4 hops ' + side.length);
      for (const h of r.hops) { if (h.air < 0.08) f.push('B4 air ' + h.air); if (h.apex < 0.5 || h.apex > 3.0) f.push('B4 apex ' + h.apex); }   // repair: judges asked for 2-3 cm hops (was 0.5-1.5)
      for (const h of side) if (Math.abs(h.dx) < 1.5 || Math.abs(h.dx) > 5.2) f.push('B4 dx ' + h.dx);   // repair: the return hop carries both out-hops (≤ 5)
      if (r.archCm < 0.8) f.push('B4 arch ' + r.archCm);
      if (r.onlyHindS > 0.6) f.push('B4 hind-only ' + r.onlyHindS);
    }
    r.fails = f; rows.push(r); if (f.length) fails.push(`${kind} seed${seed}: ${f.join(', ')}`);
  }
} else {
  for (const kind of KLIST) {
    const base = await runAction(kind, 1);
    const L = base.dur;
    for (const at of [0.1, 0.4, 0.25 * L, 0.5 * L, 0.75 * L, 0.95 * L, ...(HOPPY[kind] ? ['air'] : [])]) {
      const r = await runAction(kind, 1, at);
      const f = [];
      if (r.result !== 'done') f.push('result ' + r.result);
      if (!(r.homeT >= 9.4 && r.homeT <= 10.6)) f.push('A1 homeT ' + r.homeT);
      if (r.homeErr > 0.5 || r.yawDeg > 5) f.push('A3 ' + r.homeErr + '/' + r.yawDeg);
      if (r.jump > 1.0) f.push('A14 jump ' + r.jump);
      if (r.jumpHop > 2.0) f.push('A14 hop jump ' + r.jumpHop);
      if (r.box) f.push('A12 box ' + r.box);
      r.fails = f; rows.push(r); if (f.length) fails.push(`${kind}@${typeof at === 'number' ? at.toFixed(2) : at}: ${f.join(', ')}`);
    }
  }
}
if (!ARGS.quiet) for (const r of rows) console.log(JSON.stringify(r));
const summary = { mode: ARGS.interrupt ? 'interrupt' : 'actions', reduced: REDUCED, n: rows.length, fails: fails.length,
  supported: MK.Animator.HOVER_KINDS.filter((k) => mk(1).supports(k)) };
console.log('SUMMARY', JSON.stringify(summary));
for (const f of fails) console.log('FAIL', f);
if (ARGS.out) writeFileSync(ARGS.out, JSON.stringify({ summary, rows }, null, 1));
process.exit(fails.length ? 1 : 0);
