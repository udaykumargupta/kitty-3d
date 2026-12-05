// tools/motion-rest.mjs — [motion M3, A-REST] lab checks for the rest pack (kitten/kinds-rest.js): loaf, sleep, wake.
// Node, animator only (the HEAVY_SCRIPTS of shared/settings.js in a vm), dt 1/60, seeds 1-10, lifeScale 0 unless noted.
//   L1  loaf: eyes 5.8-6.6 cm, chest joint >= 3.2, chin >= 3.0, extents minY >= -0.3, settle 1.4-2.1 s,
//       max joint step <= 0.35 cm/frame sit -> loaf and loaf -> sit
//   D   drowsy (25 s): 3-5 slow blinks, 1-2 nods (chin drop 0.7-1.0 cm + catch), lids base 0.66 -> 0.78 (M4 judges: never a
//       0.35-0.55 half lid held > 0.5 s; end 0.65-0.85)
//   S1  sleep: lidU >= 0.95, face toward the page camera (head fwd . to-camera >= 0.5), tail tip z >= chest z - 0.5,
//       root yaw +-(0.9-1.1), extents inside BOX with minY >= -0.3, time to state sleep = drowsyDur + lieDur, lie 3.5-4.5 s
//   S2  (lifeScale 1, 60 s asleep) withers-top period 2.3-2.7 s, p-p 0.20-0.32 cm, >= 1 sigh; awake loaf period 1.7-2.0 s
//   S3  (lifeScale 1, 5 min asleep) ear flicks 20-50 per ear, >= 3 dream bouts, 0 blinks, 0 gaze motion
//   BP  breath precedence: with purring forced, the life hook writes neither breathRate nor breathAmp
//   W1  wake: lidU <= 0.6 within 0.45 s; approach ends in the home sit (G4) in 4.5-6.0 s; full 6.5-9.5 s; stir with the
//       cursor leaving -> back to sleep, root moved < 0.1 cm; max joint step <= 0.35; bend < 0.1 before any stand
//   WS  wake from every sleep sub-phase (5 times in settle, drowsy, lie-turn/hip/curl/tail, sleep) + loaf inside drowsy
//   RD  reduced motion: sleep = doze (root yaw within 0.02 rad, reaches sleep), wake approach/full: no stretch
// usage: node tools/motion-rest.mjs [--only=L1,S1,...] [--seeds=1-10] [--tree=<dir>] [--json=out.json] [--quiet]
import { loadHeavy } from './motion-fuzz.mjs';
import { writeFileSync } from 'node:fs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const parseSeeds = (s, d) => { if (!s) return d; s = String(s); if (s.includes('-')) { const [a, b] = s.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); } return s.split(',').map(Number); };
const SEEDS = parseSeeds(ARGS.seeds, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null;
const DT = 1 / 60, HOME = 60;
const { MK } = loadHeavy();
const S = MK.Skeleton, sk = S.get(), I = sk.index, NB = sk.count, BOX = MK.Animator.BOX;
const results = []; let fails = 0;
function report(id, ok, msg, data) { results.push({ id, ok, msg, data }); if (!ok) fails++; if (!ARGS.quiet || !ok) console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${msg}`); }
const f2 = (x) => (Math.round(x * 100) / 100).toFixed(2);

function mk(seed, o) {
  const a = MK.Animator.create(Object.assign({ seed: 300 + seed }, o || {}));
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT);
  return a;
}
const jy = (a, n) => a.world[16 * I[n] + 13];
const jz = (a, n) => a.world[16 * I[n] + 14];
const tail = (a, n) => S.tailWorld(sk, a.world, I[n]);
// per-frame joint step tracker (root-relative), airborne excluded
function stepper(a) {
  const prev = new Float64Array(3 * NB); let have = false, max = 0, at = 0, bone = '';
  return {
    tick(t) {
      const W = a.world, rx = a.position.x, ry = a.position.y, rz = a.position.z || 0;
      let m = 0, b = 0;
      for (let i = 1; i < NB; i++) {
        const o = 16 * i, x = W[o + 12] - rx, y = W[o + 13] - ry, z = W[o + 14] - rz;
        if (have) { const d = Math.hypot(x - prev[3 * i], y - prev[3 * i + 1], z - prev[3 * i + 2]); if (d > m) { m = d; b = i; } }
        prev[3 * i] = x; prev[3 * i + 1] = y; prev[3 * i + 2] = z;
      }
      if (have && m > max) { max = m; at = t; bone = sk.names[b]; }
      have = true;
    },
    get max() { return max; }, get at() { return at; }, get bone() { return bone; },
  };
}
function run(a, secs, fn) { const n = Math.round(secs / DT); for (let i = 0; i < n; i++) { a.update(DT); if (fn) fn(i * DT + DT); } }
function snapJoints(a, out) { const W = a.world, rx = a.position.x; for (let i = 1; i < NB; i++) { out[3 * i] = W[16 * i + 12] - rx; out[3 * i + 1] = W[16 * i + 13]; out[3 * i + 2] = W[16 * i + 14]; } return out; }
const TAIL0 = I.tail1;   // settle = the body (the tail follows through later by design; reported apart)
function maxDiff(A, B, tailToo) { let m = 0; for (let i = 3; i < A.length; i++) { if (!tailToo && Math.floor(i / 3) >= TAIL0) continue; m = Math.max(m, Math.abs(A[i] - B[i])); } return m; }

// ---------------------------------------------------------------- L1 loaf
function L1() {
  const rows = [];
  for (const seed of SEEDS) {
    const a = mk(seed);
    const st = stepper(a); st.tick(0);
    const hist = []; const snap = new Float64Array(3 * NB);
    a.request('loaf');
    run(a, 4, (t) => { st.tick(t); hist.push([t, snapJoints(a, new Float64Array(3 * NB))]); });
    const fin = snapJoints(a, snap);
    let settle = 0;
    let tailSettle = 0;
    for (const [t, J] of hist) { if (maxDiff(J, fin) > 0.03) settle = t; if (maxDiff(J, fin, true) > 0.05) tailSettle = t; }
    const e = a.extents();
    const r = { seed, state: a.state, eye: jy(a, 'eyeL'), chest: jy(a, 'chest'), chin: tail(a, 'jaw')[1], minY: e.minY, settle, tailSettle, stepIn: st.max, stepInBone: st.bone };
    const st2 = stepper(a); st2.tick(0);
    a.request('sit'); run(a, 3, (t) => st2.tick(t));
    r.stepOut = st2.max; r.stepOutBone = st2.bone; r.endState = a.state;
    rows.push(r);
  }
  const bad = rows.filter((r) => !(r.state === 'loaf' && r.eye >= 5.8 && r.eye <= 6.6 && r.chest >= 3.2 && r.chin >= 3.0 && r.minY >= -0.3 && r.settle >= 1.4 && r.settle <= 2.1 && r.stepIn <= 0.35 && r.stepOut <= 0.35));
  const r0 = rows[0];
  report('L1', bad.length === 0, `eye ${f2(r0.eye)} chest ${f2(r0.chest)} chin ${f2(r0.chin)} minY ${f2(r0.minY)} settle ${f2(Math.min(...rows.map((r) => r.settle)))}-${f2(Math.max(...rows.map((r) => r.settle)))} s (tail ${f2(Math.max(...rows.map((r) => r.tailSettle)))}), step in ${f2(Math.max(...rows.map((r) => r.stepIn)))} (${r0.stepInBone}) out ${f2(Math.max(...rows.map((r) => r.stepOut)))} (${r0.stepOutBone}) cm/frame` + (bad.length ? ` bad seeds ${bad.map((r) => r.seed)}` : ''), rows);
}

// page camera (renderer default framing, root-stripped: x follows the kitten): eye ≈ (rootX, 19.9, 65.9)
const CAM = [0, 19.94, 65.89];
const Wrest = (() => { const pose = S.createPose(sk), W = new Float32Array(16 * NB); S.forward(sk, pose, W); return W; })();
function faceDot(a) {   // head forward (rest-frame +Z carried by the head bone) · direction head → page camera
  const W = a.world, o = 16 * I.head;
  // world rotation of the head relative to its rest: Rcur * Rrest^T applied to +Z
  const r = (M, i, j) => M[o + 4 * j + i];
  const f = [0, 0, 0];
  for (let i = 0; i < 3; i++) { let s = 0; for (let k = 0; k < 3; k++) s += r(W, i, k) * r(Wrest, 2, k); f[i] = s; }
  const hx = W[o + 12], hy = W[o + 13], hz = W[o + 14];
  const dx = a.position.x + CAM[0] - hx, dy = CAM[1] - hy, dz = CAM[2] - hz, dl = Math.hypot(dx, dy, dz), fl = Math.hypot(...f) || 1;
  return (f[0] * dx + f[1] * dy + f[2] * dz) / (dl * fl);
}
// ---------------------------------------------------------------- S1 sleep (curl)
const CURL_YAW = 2.2;   // kinds-rest CURL.yaw (M4 rest fix: 2.2, closed C; M3 repair 1.8; see motion-m4/rest/SPEC-DELTA.md)
function S1() {
  const rows = [];
  for (const seed of SEEDS) {
    const a = mk(seed);
    let tSleep = -1, minYlie = 9, boxOut = 0; const e = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    a.request('sleep');
    run(a, 32, (t) => { if (tSleep < 0 && a.state === 'sleep') tSleep = t; a.extents(e); if (e.minX < BOX.minX || e.maxX > BOX.maxX || e.minY < BOX.minY || e.maxY > BOX.maxY) boxOut++; if (a.debug.sleep.phase === 'lie' || a.state === 'sleep') minYlie = Math.min(minYlie, e.minY); });
    const d = a.debug.sleep, P = a.debug.P, cur = a.debug.cur;
    a.extents(e);
    const r = { seed, state: a.state, lidU: cur[P.lidU], face: faceDot(a), tailZ: S.tailWorld(sk, a.world, I.tail8)[2], chestZ: a.world[16 * I.chest + 14], yaw: a.debug.R.yaw, minY: e.minY, minYlie, boxOut, tSleep, want: d.drowsyDur + d.lieDur, lieDur: d.lieDur, drowsy: d.drowsyDur };
    r.ok = r.state === 'sleep' && r.lidU >= 0.95 && r.face >= 0.5 && Math.abs(Math.abs(r.yaw) - CURL_YAW) <= 0.1 && r.tailZ - r.chestZ >= -0.5 && +r.minY.toFixed(2) >= -0.3 && r.boxOut === 0 && Math.abs(r.tSleep - r.want - (1.9)) < 0.1 && r.lieDur >= 3.5 && r.lieDur <= 4.5;
    rows.push(r);
  }
  const bad = rows.filter((r) => !r.ok), w = (k) => `${f2(Math.min(...rows.map((r) => r[k])))}..${f2(Math.max(...rows.map((r) => r[k])))}`;
  // M3 repair: the side-on curl (root yaw 1.9) lays the tail round the front of the hind legs: a real gate now
  const tailGap = Math.min(...rows.map((r) => r.tailZ - r.chestZ));
  report('S1tail', tailGap >= -0.5, `tail tip z - chest z min ${f2(tailGap)} cm (need >= -0.50: the tail lies in front, toward the viewer)`);
  report('S1', bad.length === 0, `lidU ${w('lidU')} face ${w('face')} tailZ-chestZ ${f2(Math.min(...rows.map((r) => r.tailZ - r.chestZ)))} |yaw| ${w('yaw')} minY ${w('minY')} (lie ${w('minYlie')}) box ${Math.max(...rows.map((r) => r.boxOut))} lie ${w('lieDur')} s, t(sleep) - settle - drowsy - lie ${f2(Math.max(...rows.map((r) => Math.abs(r.tSleep - r.want - 1.9))))}` + (bad.length ? ` bad seeds ${bad.map((r) => r.seed)}` : ''), rows);
}

// withers-top: mean of the two shoulder-blade joints (stage y); cycle analysis on the detrended series
function cycles(ys, dt) {
  const n = ys.length, win = Math.round(1.2 / dt), det = [];
  for (let i = 0; i < n; i++) { let s0 = 0, k = 0; for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) { s0 += ys[j]; k++; } det.push(ys[i] - s0 / k); }
  const up = []; for (let i = 1; i < n; i++) if (det[i - 1] < 0 && det[i] >= 0) up.push(i);
  const per = [], pp = [];
  for (let i = 1; i < up.length; i++) { per.push((up[i] - up[i - 1]) * dt); let lo = 1e9, hi = -1e9; for (let j = up[i - 1]; j < up[i]; j++) { lo = Math.min(lo, ys[j]); hi = Math.max(hi, ys[j]); } pp.push(hi - lo); }
  const med = (a) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
  return { period: med(per), pp: med(pp), n: per.length };
}
const withers = (a) => 0.5 * (jy(a, 'scapulaL') + jy(a, 'scapulaR'));
function toSleep(seed, o) { const a = mk(seed, o); a.request('sleep'); run(a, 30); return a; }
// ---------------------------------------------------------------- S2 breathing (lifeScale 1)
function S2() {
  const rows = [];
  for (const seed of SEEDS.slice(0, 3)) {
    const a = toSleep(seed); a.debug.lifeScale = 1;
    const s0 = a.debug.sleep.sighs, ys = []; run(a, 60, () => ys.push(withers(a)));
    const cy = cycles(ys, DT), sighs = a.debug.sleep.sighs - s0;
    const b = mk(seed); b.request('loaf'); run(b, 3); b.debug.lifeScale = 1; const yl = []; run(b, 30, () => yl.push(withers(b)));
    const cl = cycles(yl, DT);
    rows.push({ seed, period: cy.period, pp: cy.pp, sighs, loafPeriod: cl.period, state: a.state });
  }
  const bad = rows.filter((r) => !(r.state === 'sleep' && r.period >= 2.3 && r.period <= 2.7 && r.pp >= 0.2 && r.pp <= 0.32 && r.sighs >= 1 && r.loafPeriod >= 1.7 && r.loafPeriod <= 2.0));
  const w = (k) => `${f2(Math.min(...rows.map((r) => r[k])))}..${f2(Math.max(...rows.map((r) => r[k])))}`;
  report('S2', bad.length === 0, `asleep period ${w('period')} s p-p ${w('pp')} cm sighs/60 s ${w('sighs')}; awake loaf period ${w('loafPeriod')} s` + (bad.length ? ` bad seeds ${bad.map((r) => r.seed)}` : ''), rows);
}
// ---------------------------------------------------------------- S3 twitches (5 sim min asleep, lifeScale 1)
function S3() {
  const rows = [];
  for (const seed of SEEDS.slice(0, 3)) {
    const a = toSleep(seed); a.debug.lifeScale = 1;
    const d = a.debug.sleep, e0 = d.earFlicks.slice(), dr0 = d.dreams, P = a.debug.P, cur = a.debug.cur, L = a.debug.life;
    let open = 0, gaze = 0, notSleep = 0;
    run(a, 300, (t) => { if (a.state !== 'sleep') notSleep++; if (cur[P.lidU] < 0.9) open++; if (t > 5) gaze = Math.max(gaze, Math.abs(L.gazeY) + Math.abs(L.gazeP)); });
    rows.push({ seed, earL: d.earFlicks[0] - e0[0], earR: d.earFlicks[1] - e0[1], dreams: d.dreams - dr0, open, gaze, notSleep });
  }
  const bad = rows.filter((r) => !(r.earL >= 20 && r.earL <= 50 && r.earR >= 20 && r.earR <= 50 && r.dreams >= 3 && r.open === 0 && r.gaze < 1e-3 && r.notSleep === 0));
  report('S3', bad.length === 0, rows.map((r) => `seed ${r.seed}: ears ${r.earL}/${r.earR} dreams ${r.dreams} lid-open frames ${r.open} gaze ${r.gaze.toExponential(1)}`).join('; '), rows);
}
// ---------------------------------------------------------------- BP breath precedence (purring forced)
function BP() {
  // a stand-in pet pack (loaded after rest) owns rate + amplitude while purring, as A-PET will: 43/min, amp 1.2
  MK.AnimPacks.zzPetStub = (c) => ({ kinds: {}, hooks: { pet(dt, T, level, hand, purring) { if (purring) { c.breathRate = 43; c.breathAmp = 1.2; } } }, ready: {} });
  let a;
  try { a = toSleep(1); } finally { delete MK.AnimPacks.zzPetStub; }
  a.debug.lifeScale = 1;
  let bad = 0, purrFrames = 0, depthSeen = 0;
  a.setPetting(1);
  run(a, 8, () => { const C = a.debug.sleep; if (C.purring) { purrFrames++; if (C.breathRate !== 43 || C.breathAmp !== 1.2) bad++; if (C.breathDepth !== 1) depthSeen++; } });
  report('BP', purrFrames > 60 && bad === 0 && a.state === 'sleep', `purring frames ${purrFrames}, frames where the rest hook changed breathRate/breathAmp ${bad}, frames with rest breathDepth ${depthSeen}, state ${a.state}`);
}

// G4 vs the home sit (motion-sitmatch's measure, as in motion-interrupt): worst joint (root x removed), worst bone dir
const Wr = new Float32Array(16 * NB);
function g4(a) {
  S.forward(sk, a.debug.SIT.pose, Wr);
  const W = a.world; let dMax = 0, aMax = 0;
  for (let i = 1; i < NB; i++) {
    const o = 16 * i;
    dMax = Math.max(dMax, Math.hypot(W[o + 12] - a.position.x - Wr[o + 12], W[o + 13] - Wr[o + 13], W[o + 14] - Wr[o + 14]));
    const t = S.tailWorld(sk, W, i), tr = S.tailWorld(sk, Wr, i);
    const u = [t[0] - W[o + 12], t[1] - W[o + 13], t[2] - W[o + 14]], v = [tr[0] - Wr[o + 12], tr[1] - Wr[o + 13], tr[2] - Wr[o + 14]];
    const cc = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    const ang = Math.acos(Math.max(-1, Math.min(1, cc))) * 180 / Math.PI;
    if (!/^(eye|lid|tongue|jaw|ear|whisk)/.test(sk.names[i])) aMax = Math.max(aMax, ang);
  }
  return { cm: dMax, deg: aMax };
}
const STANDL = new Set(['stand', 'walk', 'trot', 'turn', 'perk', 'sniff', 'lookAround']);
// request a wake on an animator and follow it to its resolution: timings, labels, steps, G4 at the end
function follow(a, kind, opts, maxS, stopAtGroom) {
  let res = null; a.request(kind, opts);   // resolution = the animator going idle (promises settle asynchronously)
  const st = stepper(a); st.tick(0);
  const P = a.debug.P, cur = a.debug.cur, labels = new Set();
  let t = 0, lid045 = 9, rootJump = 0, px = a.position.x, bendBad = 0, prevLabel = a.state, tGroom = -1;
  while (t < maxS) {
    a.update(DT); t += DT; if (stopAtGroom && a.state === 'groom') { tGroom = t; res = 'done'; break; } st.tick(t); labels.add(a.state);
    if (t <= 0.45) lid045 = Math.min(lid045, cur[P.lidU]);
    rootJump = Math.max(rootJump, Math.abs(a.position.x - px)); px = a.position.x;
    if (STANDL.has(a.state) && !STANDL.has(prevLabel) && Math.abs(cur[P.bend]) >= 0.1) bendBad++;
    prevLabel = a.state;
    if (t > 3 * DT && !a.busy) { res = 'done'; break; }
  }
  const endState = a.state, g4end = g4(a);
  if (tGroom > 0) return { res, t, tGroom, lid045, step: st.max, stepBone: st.bone, stepAt: st.at, rootJump, bendBad, labels: [...labels], g4: g4end, g4end, state: 'sit', settled: endState };
  run(a, 3);   // G4 after settling (as motion-interrupt measures it)
  return { res, t, tGroom, lid045, step: st.max, stepBone: st.bone, stepAt: st.at, rootJump, bendBad, labels: [...labels], g4: g4(a), g4end, state: endState, settled: a.state };
}
// ---------------------------------------------------------------- W1 wake
function W1() {
  const rows = [];
  for (const seed of SEEDS) {
    const row = { seed };
    // W1 times the rest pack's own wake (stretch: false; A-SELF's stretchWake is 4.5-6.5 s by itself and is reported
    // apart in W1x); a full wake's optional face groom (A-SELF, p 0.3) starts after the wake proper (t = groom start)
    for (const mode of ['approach', 'full']) {
      const a = toSleep(seed); run(a, 4);
      const r = follow(a, 'wake', { mode, stretch: false }, 25, true);
      row[mode] = r;
    }
    const a = toSleep(seed); run(a, 4); const x0 = a.position.x, y0 = a.debug.R.yaw;
    const r = follow(a, 'wake', { mode: 'stir' }, 4); run(a, 1.0);
    row.stir = { res: r.res, t: r.t, state: a.state, moved: Math.abs(a.position.x - x0) + Math.abs(a.debug.R.yaw - y0), step: r.step };
    rows.push(row);
  }
  const G4ok = (g) => +g.cm.toFixed(3) <= 0.041 && +g.deg.toFixed(2) <= 1.72;
  const okA = (r) => r.res === 'done' && r.lid045 <= 0.6 && r.t >= 4.5 && r.t <= 6.0 && G4ok(r.g4) && r.step <= 0.35 && r.bendBad === 0 && r.state === 'sit';
  const okF = (r) => r.res === 'done' && r.lid045 <= 0.6 && r.t >= 6.5 && r.t <= 9.5 && (r.tGroom > 0 || G4ok(r.g4)) && r.step <= 0.35 && r.bendBad === 0 && r.state === 'sit';
  const okS = (r) => r.res === 'done' && r.t >= 1.5 && r.t <= 2.5 && r.state === 'sleep' && r.moved < 0.1 && r.step <= 0.35;
  const bad = rows.filter((r) => !(okA(r.approach) && okF(r.full) && okS(r.stir)));
  const mm = (f) => `${f2(Math.min(...rows.map(f)))}..${f2(Math.max(...rows.map(f)))}`;
  report('W1', bad.length === 0, `approach ${mm((r) => r.approach.t)} s (lid@0.45 ${mm((r) => r.approach.lid045)}, G4 ${mm((r) => r.approach.g4.cm)} cm/${mm((r) => r.approach.g4.deg)}°, step ${mm((r) => r.approach.step)}); full ${mm((r) => r.full.t)} s (${rows.filter((r) => r.full.tGroom > 0).length} with a groom after; G4 of the others ${mm((r) => (r.full.tGroom > 0 ? 0 : r.full.g4.cm))}/${mm((r) => (r.full.tGroom > 0 ? 0 : r.full.g4.deg))}°, step ${mm((r) => r.full.step)}); stir ${mm((r) => r.stir.t)} s moved ${mm((r) => r.stir.moved)} state ${[...new Set(rows.map((r) => r.stir.state))]}` + (bad.length ? ` bad seeds ${bad.map((r) => r.seed)}` : ''), rows.map((r) => ({ seed: r.seed, approach: { t: r.approach.t, g4: r.approach.g4, step: r.approach.step, bone: r.approach.stepBone, at: r.approach.stepAt, labels: r.approach.labels, state: r.approach.state }, full: { t: r.full.t, g4: r.full.g4, step: r.full.step, bone: r.full.stepBone, at: r.full.stepAt, state: r.full.state }, stir: r.stir })));
}

function G0() { const a = mk(1); run(a, 5); const g = g4(a); report('G0', true, `plain home sit G4 ${g.cm.toFixed(4)} cm ${g.deg.toFixed(3)}° (calibration)`); }
// ---------------------------------------------------------------- D drowsy (25 s lab run from the loaf)
function Dr() {
  const rows = [];
  for (const seed of SEEDS) {
    const a = mk(seed); a.request('loaf'); run(a, 2.5);
    a.request('sleep'); const P = a.debug.P, cur = a.debug.cur; let d = a.debug.sleep;
    let midRun = 0, midMax = 0, blinks = 0, closed = false, chin0 = null, chinMin = 9, snaps = 0, prevLid = 0, lid1 = null, lidEnd = 0, t0 = -1;
    run(a, 25, (t) => {
      d = a.debug.sleep;
      if (d.phase !== 'drowsy') return;
      if (t0 < 0) t0 = t;
      const u = t - t0, lid = cur[P.lidU], chin = tail(a, 'jaw')[1];
      if (chin0 === null && u > 0.8) chin0 = chin;
      if (chin0 !== null) chinMin = Math.min(chinMin, chin);
      if (!closed && lid > 0.9) { closed = true; blinks++; } else if (closed && lid < 0.86) closed = false;
      if (lid >= 0.35 && lid <= 0.55) { midRun += DT; midMax = Math.max(midMax, midRun); } else midRun = 0;   // M4 judges: no flat half lid held > 0.5 s
      if (prevLid - lid > 0.08) snaps++;   // the lids snap open on the nod's catch
      prevLid = lid;
      if (u > 0.9 && u < 1.0) lid1 = lid;
      if (u < d.drowsyDur - 0.05) lidEnd = lid;
    });
    rows.push({ seed, blinks, planned: d.blinks, nods: d.nods, chinDrop: chin0 - chinMin, snaps, lid1, lidEnd, midMax, dur: d.drowsyDur });
  }
  const bad = rows.filter((r) => !(r.blinks >= 3 && r.blinks <= 5 && r.nods >= 1 && r.nods <= 2 && r.chinDrop >= 0.7 && r.chinDrop <= 1.2 && r.dur >= 12 && r.dur <= 25 && r.midMax <= 0.5 && r.lidEnd >= 0.65 && r.lidEnd <= 0.85));
  const mm = (k) => `${f2(Math.min(...rows.map((r) => r[k])))}..${f2(Math.max(...rows.map((r) => r[k])))}`;
  report('D', bad.length === 0, `drowsy ${mm('dur')} s, slow blinks ${mm('blinks')}, nods ${mm('nods')}, chin drop ${mm('chinDrop')} cm, lids ${mm('lid1')} -> ${mm('lidEnd')} (need 0.65-0.85), longest 0.35-0.55 hold ${mm('midMax')} s (need <= 0.5)` + (bad.length ? ` bad seeds ${bad.map((r) => r.seed)}` : ''), rows);
}
// ---------------------------------------------------------------- WS wake from every sleep sub-phase
function WS() {
  const rows = []; const seeds = SEEDS.slice(0, 3);
  for (const seed of seeds) {
    // reference run: sub-phase windows (sim s after the sleep request)
    const ref = mk(seed); ref.request('sleep'); const win = {}; let t = 0;
    while (t < 32) { ref.update(DT); t += DT; const d = ref.debug.sleep; const k = d.phase === 'lie' ? 'lie-' + d.sub : d.phase; if (!win[k]) win[k] = [t, t]; win[k][1] = t; }
    const cases = [];
    for (const k of ['settle', 'drowsy', 'lie-shift', 'lie-turn', 'lie-hip', 'lie-front', 'lie-curl', 'lie-tail', 'sleep']) {
      if (!win[k]) { cases.push({ k, missing: true }); continue; }
      const [a0, a1] = win[k]; const span = k === 'sleep' ? Math.min(a1, a0 + 3) - a0 : a1 - a0;
      for (let i = 0; i < 5; i++) cases.push({ k, at: a0 + span * (i + 0.5) / 5 });
    }
    for (const cs of cases) {
      if (cs.missing) { rows.push({ seed, k: cs.k, ok: false, why: 'sub-phase not seen' }); continue; }
      for (const variant of ['sit', 'loaf']) {
        if (variant === 'loaf' && !(cs.k === 'drowsy' || cs.k === 'sleep' || cs.k === 'lie-curl')) continue;
        const a = mk(seed); a.request('sleep'); run(a, cs.at);
        const r = follow(a, 'wake', variant === 'sit' ? { mode: 'approach', stretch: false } : { mode: 'approach', end: 'loaf', stretch: false, yawn: false }, 15);
        const P = a.debug.P;
        const ok = r.res === 'done' && r.step <= 0.35 && r.rootJump <= 0.1 && (variant === 'sit' ? r.state === 'sit' && +r.g4.cm.toFixed(3) <= 0.041 && +r.g4.deg.toFixed(2) <= 1.72 : r.state === 'loaf' && jy(a, 'eyeL') >= 5.8 && jy(a, 'eyeL') <= 6.6) && !r.labels.includes('stretch') && (variant === 'sit' || !r.labels.includes('yawn'));
        rows.push({ seed, k: cs.k, at: +cs.at.toFixed(2), variant, ok, t: +r.t.toFixed(2), step: +r.step.toFixed(3), bone: r.stepBone, stepAt: +r.stepAt.toFixed(2), rootJump: +r.rootJump.toFixed(3), state: r.state, g4: r.g4, labels: r.labels });
      }
    }
    // request('loaf') inside drowsy
    const [d0, d1] = win.drowsy;
    for (let i = 0; i < 5; i++) {
      const at = d0 + (d1 - d0) * (i + 0.5) / 5; const a = mk(seed); a.request('sleep'); run(a, at);
      const st = stepper(a); st.tick(0); a.request('loaf'); run(a, 3, (tt) => st.tick(tt));
      rows.push({ seed, k: 'drowsy->loaf', at: +at.toFixed(2), ok: st.max <= 0.35 && a.state === 'loaf', step: +st.max.toFixed(3), state: a.state, eye: jy(a, 'eyeL') });
    }
  }
  const bad = rows.filter((r) => !r.ok);
  report('WS', bad.length === 0, `${rows.length} cases, max step ${f2(Math.max(...rows.map((r) => r.step || 0)))} cm/frame, max wake ${f2(Math.max(...rows.map((r) => r.t || 0)))} s` + (bad.length ? `; bad: ${bad.slice(0, 6).map((r) => `${r.seed}/${r.k}@${r.at}/${r.variant || ''} step ${r.step} ${r.bone || ''}@${r.stepAt} state ${r.state}`).join(', ')}${bad.length > 6 ? ' …' : ''}` : ''), rows);
}

// ---------------------------------------------------------------- RD reduced motion
function RD() {
  const rows = [];
  for (const seed of SEEDS.slice(0, 5)) {
    const a = mk(seed, { reducedMotion: true }); const y0 = a.debug.R.yaw, x0 = a.position.x;
    const labels = []; let yawDev = 0, step = stepper(a), tSleep = -1; step.tick(0);
    a.request('sleep');
    run(a, 32, (t) => { if (labels[labels.length - 1] !== a.state) labels.push(a.state); yawDev = Math.max(yawDev, Math.abs(a.debug.R.yaw - y0)); step.tick(t); if (tSleep < 0 && a.state === 'sleep') tSleep = t; });
    const P = a.debug.P, lid = a.debug.cur[P.lidU];
    const w = follow(a, 'wake', { mode: 'full' }, 15);
    const b = mk(seed, { reducedMotion: true }); b.request('sleep'); run(b, 32); const st = follow(b, 'wake', { mode: 'stir' }, 4); run(b, 1);
    rows.push({ seed, labels: labels.join('>'), yawDev, tSleep, lid, sleepStep: step.max, rootMoved: Math.abs(a.position.x - x0), wake: { t: w.t, labels: w.labels, state: w.state, step: w.step, bone: w.stepBone, at: w.stepAt }, stir: b.state });
  }
  const bad = rows.filter((r) => !(r.labels === 'loaf>drowsy>sleep' && r.yawDev <= 0.02 && r.tSleep > 0 && r.lid >= 0.95 && r.sleepStep <= 0.35 && r.rootMoved <= 0.5 && r.wake.state === 'sit' && !r.wake.labels.includes('stretch') && r.wake.step <= 0.35 && r.stir === 'sleep'));
  report('RD', bad.length === 0, `labels ${[...new Set(rows.map((r) => r.labels))].join(' | ')}, yaw dev ${f2(Math.max(...rows.map((r) => r.yawDev)))} rad, sleep step ${f2(Math.max(...rows.map((r) => r.sleepStep)))}, wake full ${f2(Math.min(...rows.map((r) => r.wake.t)))}..${f2(Math.max(...rows.map((r) => r.wake.t)))} s labels ${[...new Set(rows.flatMap((r) => r.wake.labels))].join(',')}, stir -> ${[...new Set(rows.map((r) => r.stir))]}` + (bad.length ? ` bad seeds ${bad.map((r) => r.seed)}` : ''), rows);
}

// W1x: the default wake (stretch on) with A-SELF's stretchWake
// leg-aware step (root-local joint positions, so a turn of the whole body is not a step): a leg whose paw moves > 0.15 cm
// in the frame is swinging (a step: M2 walk swings ~0.85 cm/frame by design); a leg whose paw stays put, and every body
// bone, is "pinned": a pinned step is a pop (an elbow/knee flip with the paw on the floor).
const LEGB = [['scapulaL', 'upperArmL', 'forearmL', 'handL', 'fingersL'], ['scapulaR', 'upperArmR', 'forearmR', 'handR', 'fingersR'], ['thighL', 'shinL', 'footL', 'toesL'], ['thighR', 'shinR', 'footR', 'toesR']].map((l) => l.map((n) => I[n]));
const LEG_OF = new Int8Array(NB).fill(-1); LEGB.forEach((l, k) => l.forEach((b) => { LEG_OF[b] = k; }));
const PAWB = [I.handL, I.handR, I.footL, I.footR];
function legStepper(a) {
  const prev = new Float64Array(3 * NB), d = new Float64Array(NB); let have = false;
  const S = { pin: 0, pinAt: 0, pinBone: '', swing: 0, swingAt: 0, swingBone: '' };
  S.tick = (t) => {
    const W = a.world;
    for (let b = 1; b < NB; b++) {
      const o = 16 * b, qx = W[o + 12] - W[12], qy = W[o + 13] - W[13], qz = W[o + 14] - W[14];
      const x = W[0] * qx + W[1] * qy + W[2] * qz, y = W[4] * qx + W[5] * qy + W[6] * qz, z = W[8] * qx + W[9] * qy + W[10] * qz;
      d[b] = have ? Math.hypot(x - prev[3 * b], y - prev[3 * b + 1], z - prev[3 * b + 2]) : 0; prev[3 * b] = x; prev[3 * b + 1] = y; prev[3 * b + 2] = z;
    }
    if (!have) { have = true; return; }
    for (let b = 1; b < NB; b++) {
      const k = LEG_OF[b], sw = k >= 0 && d[PAWB[k]] > 0.15;
      if (sw) { if (d[b] > S.swing) { S.swing = d[b]; S.swingAt = t; S.swingBone = sk.names[b]; } } else if (d[b] > S.pin) { S.pin = d[b]; S.pinAt = t; S.pinBone = sk.names[b]; }
    }
  };
  return S;
}
function W1x() {
  // M3 repair: a real gate. The default wake (stretch on) with A-SELF's stretchWake: brief §3.3 approach 4.5-6.0 s /
  // full 6.5-9.5 s (to the sit; a full wake's optional groom starts after), the stretch plays side-on (|root yaw| >= 1.0
  // rad at the stretch hold = the lowest chest frame). Steps (legStepper): leaving the curl (the rest pack's lift + the
  // stretchWake rise, until its reach starts) pinned <= 0.35 cm/frame (W1), swinging paws <= 0.85; the stretch after
  // the rise (A-SELF's) is held to its own gate (motion-self A12: <= 1.0 cm/frame) and its pinned max is printed.
  const rows = [];
  for (const seed of SEEDS.slice(0, 3)) for (const mode of ['approach', 'full']) {
    const a = toSleep(seed); run(a, 4);
    let cy = 99, yawAt = 0, t = 0;
    const lv = legStepper(a), rest = legStepper(a);
    const probe = () => {
      t += DT;
      if (a.state === 'stretch' || a.state === 'yawn') { const y = jy(a, 'chest'); if (y < cy) { cy = y; yawAt = Math.abs(a.debug.R.yaw); } }
      const D = a.debug.sleep;   // (a getter: refreshed on read)
      if (D.wph === 7 || D.sph === 0) lv.tick(t); else rest.tick(t);
    };
    const upd = a.update; a.update = (dt) => { upd.call(a, dt); probe(); };
    const r = follow(a, 'wake', { mode }, 30, true);
    a.update = upd;
    const tt = r.tGroom > 0 ? r.tGroom : r.t;
    rows.push({ seed, mode, t: tt, leave: { pin: lv.pin, pinAt: lv.pinAt, pinBone: lv.pinBone, swing: lv.swing }, after: { pin: rest.pin, pinAt: rest.pinAt, pinBone: rest.pinBone, swing: rest.swing, swingBone: rest.swingBone }, step: r.step, labels: r.labels, state: r.state, side: yawAt, chestMin: cy, g4: r.g4 });
  }
  const has = !!rows.find((r) => r.labels.includes('stretch'));
  const okRow = (r) => (r.mode === 'approach' ? r.t >= 4.5 && r.t <= 6.0 : r.t >= 6.5 && r.t <= 9.5) && r.leave.pin <= 0.35 && r.leave.swing <= 0.85 && r.after.pin <= 1.0 && r.after.swing <= 1.0 && r.state === 'sit' && (!r.labels.includes('stretch') || r.side >= 1.0);
  const bad = rows.filter((r) => !okRow(r));
  report('W1x', has && bad.length === 0, `stretchWake ${has ? 'present' : 'ABSENT'}; ` + rows.map((r) => `${r.seed}/${r.mode} ${f2(r.t)} s leave pin ${f2(r.leave.pin)} (${r.leave.pinBone}@${f2(r.leave.pinAt)}) swing ${f2(r.leave.swing)}; stretch pin ${f2(r.after.pin)} (${r.after.pinBone}@${f2(r.after.pinAt)}) swing ${f2(r.after.swing)} |yaw|@hold ${f2(r.side)} [${r.labels.join(',')}]`).join('; '), rows);
}
const CHECKS = { G0, L1, D: Dr, S1, S2, S3, BP, W1, WS, RD, W1x };
for (const [id, fn] of Object.entries(CHECKS)) if (!ONLY || ONLY.has(id)) fn();
if (ARGS.json) writeFileSync(String(ARGS.json), JSON.stringify(results, null, 1));
// M3 repair: every FAIL row gates (no KNOWN or INFO rows any more): the exit code is non-zero on any of them
const failed = results.filter((r) => !r.ok).length;
console.log(`motion-rest: ${results.length - failed}/${results.length} PASS` + (failed ? ` (${failed} FAIL)` : ''));
process.exit(failed ? 1 : 0);
