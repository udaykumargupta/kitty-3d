// tools/motion-pet.mjs — [motion M3, A-PET] petting checks on the animator alone (Node, sim time, dt 1/60).
// Loads shared/settings.js HEAVY_SCRIPTS (all packs) like motion-fuzz. Checks (M3 brief §3.7 / §4.3):
//   follow   hand swept +-2.5 cm at 1.3 Hz across the head: head-yaw vs hand-x correlation >= 0.7 at a lag of
//            0.08-0.2 s, |yaw| <= 14 deg (head forward vector vs the body)
//   lean     the head moves 0.35-0.7 cm toward a crown hand (projection on the head->hand direction) within 0.8 s
//   purr     'purr' on by 0.35 s (+1 frame), off 0.60-0.70 s after setPetting(0)
//   bunt     first ~1.2 s, then every 2.0-3.5 s; ear-tip travel >= 0.9 cm per bunt
//   blink    first slow blink ~1.8 s, then every 3-5 s, lids >= 0.95; a final one ~1.0 s after the hand stops
//   tail     standing, back strokes: tail-tip lateral spectrum peak in 9-11 Hz during bursts (no 4.9 Hz wag);
//            sitting: no quiver
//   knead    starts at 4 s +- 0.2 of continuous petting from the sit; paw lift 0.85-1.35 cm; ~1.5 Hz
//   drift    20 s session: root x moves <= 0.3 cm, no footsteps
//   breath   cycle 1.3-1.5 s while purring awake AND asleep; back to the rest/stub rate after the purr
//            (stub life hook writes breathRate 24 while not purring when the A-REST pack is not loaded)
//   asleep   petting a sleeping kitten: purr on, lean 0, no bunt/blink, root and pelvis still (<= 0.05 cm + breath)
//   reduced  lids/ears/purr only: no follow (|yaw| change <= 2 deg), no bunt, no knead, no quiver
//   lick     one chest lick at >= 45 s, purrLevel 0.7
//   interrupt  wander / pickupDrop mid-lean and later (hand released or held): joint step <= 0.35 cm/frame
//            (0.5 the first 0.35 s after a pickup) while the pet layer still acts (until it has faded + 0.5 s; later
//            steps are the core's and are reported as jointStepRun), no box/NaN/stuck, G4 vs the home sit after settling (failures the
//            paired control - same seed, interrupter and time, no petting - shows too are "inherited", as in motion-interrupt)
//   fuzz     120 s x seeds of random requests + random setPetting (junk levels/hands): no NaN, no box, a final sit
//            resolves 'done', the pet layer fully faded at the end
//   cpu      update() p99 while petting (info + gate 0.25 ms) and no heap growth per frame (info)
// usage: node --expose-gc tools/motion-pet.mjs [--tree=<dir>] [--only=follow,purr,...] [--out=file.json] [--seeds=1-3]
import fs from 'node:fs';
import { loadHeavy } from './motion-fuzz.mjs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null;
const SEEDS = ARGS.seeds ? (String(ARGS.seeds).includes('-') ? (([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))(String(ARGS.seeds).split('-').map(Number)) : String(ARGS.seeds).split(',').map(Number)) : [1, 2, 3];
const DT = 1 / 60, HOME = 60, DEG = 180 / Math.PI;
const { MK } = loadHeavy();
const S = MK.Skeleton, sk = S.get(), I = sk.index, NB = sk.count, BOX = MK.Animator.BOX;
// the A-REST pack (if it is in) owns the non-purr sleep breathing; otherwise a stub proves the precedence
const probe0 = MK.Animator.create({ seed: 1 });
const restIn = (probe0.debug.kinds || []).some((k) => k.pack === 'rest');
let lastCtx = null; MK.AnimPacks.zzPetProbe = (c) => { lastCtx = c; return { kinds: {}, hooks: {}, ready: {} }; };   // test-only: reads ctx.omg
if (!restIn) MK.AnimPacks.zzPetTestStub = (c) => ({ kinds: {}, hooks: { life() { if (!c.purring) c.breathRate = 24; } }, ready: {} });

const results = {}; let fails = 0;
function check(name, ok, info) { results[name] = Object.assign({ pass: !!ok }, info); if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(info)); }
const want = (n) => !ONLY || ONLY.has(n);

function mk(seed, o = {}) {
  const a = MK.Animator.create({ seed: 300 + seed, reducedMotion: !!o.reduced });
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request(o.stand ? 'stand' : 'sit');
  for (let i = 0; i < 240; i++) a.update(DT);
  return a;
}
const bone = (a, n, out = [0, 0, 0]) => { const W = a.world, o = 16 * I[n]; out[0] = W[o + 12]; out[1] = W[o + 13]; out[2] = W[o + 14]; return out; };
const tip = (a, n) => Array.from(S.tailWorld(sk, a.world, I[n]));
function headYaw(a) { const W = a.world, o = 16 * I.head; return Math.atan2(W[o + 8], W[o + 10]) - a.facing; }
function pearson(x, y) { const n = x.length; let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += x[i]; my += y[i]; } mx /= n; my /= n; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { const dx = x[i] - mx, dy = y[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; } return sxy / Math.sqrt(sxx * syy || 1); }
function crownHand(a, h0, dx = 0) { return { part: 'head', x: h0[0] + dx, y: h0[1] + 1.6, z: h0[2] + 0.6 }; }

// ---------------------------------------------------------------- follow + lean + purr + bunt + blink (seeds)
if (want('follow') || want('lean') || want('purr') || want('bunt') || want('blink')) {
  const fr = [];
  for (const seed of SEEDS) {
    const a = mk(seed); const h0 = bone(a, 'head'); const tipL0 = tip(a, 'earL'), tipR0 = tip(a, 'earR');
    let purrOn = -1, purrOff = -1, t = 0; const ev = [];
    a.on('purr', (p) => { if (p.on && purrOn < 0) purrOn = t; if (!p.on) purrOff = t; });
    // lean: crown hand still (no sweep) for 0.6 s
    const hand = crownHand(a, h0);
    let leanD = 0;
    const hd = [hand.x - h0[0], hand.y - h0[1], hand.z - h0[2]], hn = Math.hypot(...hd);
    for (let i = 0; i < 48; i++) { a.setPetting(0.8, hand); a.update(DT); t += DT; const h = bone(a, 'head'); const d = ((h[0] - h0[0]) * hd[0] + (h[1] - h0[1]) * hd[1] + (h[2] - h0[2]) * hd[2]) / hn; if (d > leanD) leanD = d; }
    // then the sweep for 14 s
    const hx = [], yaw = [], bunts = [], blinks = []; let yawMax = 0, prevB = 0, prevBl = 0, earT = 0, buntStart = -1, earMax = 0, lidMax = 0;
    const ear0L = tipL0, ear0R = tipR0; let eL = null, eR = null;
    for (let i = 0; i < 60 * 14; i++) {
      const x = 2.5 * Math.sin(2 * Math.PI * 1.3 * i * DT);
      a.setPetting(0.8, { part: 'head', x: h0[0] + x, y: h0[1] + 1.4, z: h0[2] + 0.8 });
      a.update(DT); t += DT;
      const y = headYaw(a); hx.push(x); yaw.push(y); if (i > 60 && Math.abs(y) > yawMax) yawMax = Math.abs(y);
      const dp = a.debug.pet;
      if (dp.bunts > prevB) { bunts.push(+t.toFixed(2)); prevB = dp.bunts; buntStart = i; eL = tip(a, 'earL'); eR = tip(a, 'earR'); }
      if (buntStart >= 0 && i - buntStart <= 54) { const l = tip(a, 'earL'), r = tip(a, 'earR'); earT = Math.max(earT, Math.hypot(l[0] - eL[0], l[1] - eL[1], l[2] - eL[2]), Math.hypot(r[0] - eR[0], r[1] - eR[1], r[2] - eR[2])); }
      if (buntStart >= 0 && i - buntStart === 54) { earMax = earMax ? Math.min(earMax, earT) : earT; earT = 0; buntStart = -1; }
      if (dp.blinks > prevBl) { blinks.push(+t.toFixed(2)); prevBl = dp.blinks; }
      lidMax = Math.max(lidMax, a.debug.cur[a.debug.P.lidU]);
    }
    // stop: purr off timing + final blink
    a.setPetting(0); const tStop = t; let finalBlink = -1, prevB2 = a.debug.pet.blinks;
    for (let i = 0; i < 150; i++) { a.update(DT); t += DT; if (a.debug.pet.blinks > prevB2 && finalBlink < 0) finalBlink = +(t - tStop).toFixed(2); }
    // correlation vs lag (skip the first 1.5 s of the sweep)
    let best = -2, bestLag = 0; const s0 = 90;
    for (let L = 0; L <= 30; L++) { const r = pearson(hx.slice(s0, hx.length - 30), yaw.slice(s0 + L, yaw.length - 30 + L)); if (r > best) { best = r; bestLag = L * DT; } }
    const bi = bunts.slice(1).map((b, k) => +(b - bunts[k]).toFixed(2)), bl = blinks.slice(1).map((b, k) => +(b - blinks[k]).toFixed(2));
    fr.push({ seed, corr: +best.toFixed(3), lag: +bestLag.toFixed(3), yawMaxDeg: +(yawMax * DEG).toFixed(1), leanCm: +leanD.toFixed(2), purrOn: +purrOn.toFixed(3), purrOffAfter: +(purrOff - tStop).toFixed(3),
      firstBunt: bunts[0], buntGaps: bi, earTipMinCm: +earMax.toFixed(2), firstBlink: blinks[0], blinkGaps: bl, lidMax: +lidMax.toFixed(2), finalBlinkAfterStop: finalBlink });
  }
  // (bunt/blink times are from the sweep start + the 0.8 s lean = from the petting start)
  if (want('follow')) check('follow', fr.every((r) => r.corr >= 0.7 && r.lag >= 0.08 && r.lag <= 0.2 && r.yawMaxDeg <= 14), { runs: fr.map((r) => ({ seed: r.seed, corr: r.corr, lag: r.lag, yawMaxDeg: r.yawMaxDeg })) });
  if (want('lean')) check('lean', fr.every((r) => r.leanCm >= 0.4 && r.leanCm <= 0.6), { leanCm: fr.map((r) => r.leanCm) });
  if (want('purr')) check('purr', fr.every((r) => r.purrOn > 0 && r.purrOn <= 0.35 + 1.5 * DT && r.purrOffAfter >= 0.6 && r.purrOffAfter <= 0.7), { on: fr.map((r) => r.purrOn), offAfter: fr.map((r) => r.purrOffAfter) });
  if (want('bunt')) check('bunt', fr.every((r) => Math.abs(r.firstBunt - 1.2) <= 0.1 && r.buntGaps.every((g) => g >= 2.0 - 0.05 && g <= 3.5 + 0.05) && r.earTipMinCm >= 0.9), { runs: fr.map((r) => ({ first: r.firstBunt, gaps: r.buntGaps, earTipMinCm: r.earTipMinCm })), note: 'start-to-start gaps' });
  if (want('blink')) check('blink', fr.every((r) => Math.abs(r.firstBlink - 1.8) <= 0.1 && r.blinkGaps.every((g) => g >= 3 - 0.05 && g <= 5 + 0.05) && r.lidMax >= 0.95 && r.finalBlinkAfterStop >= 0.9 && r.finalBlinkAfterStop <= 1.2), { runs: fr.map((r) => ({ first: r.firstBlink, gaps: r.blinkGaps, lidMax: r.lidMax, final: r.finalBlinkAfterStop })) });
}

// ---------------------------------------------------------------- tail quiver (standing, back strokes) + sit (no quiver)
function dftPeak(sig, lo, hi) {   // returns { f, p } of the strongest bin in [lo, hi] Hz (0.1 Hz steps) and the power at 4.9 Hz
  const n = sig.length; let m = 0; for (const v of sig) m += v; m /= n;
  const pw = (f) => { let re = 0, im = 0; for (let i = 0; i < n; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)), v = (sig[i] - m) * w; re += v * Math.cos(2 * Math.PI * f * i * DT); im += v * Math.sin(2 * Math.PI * f * i * DT); } return re * re + im * im; };
  let best = { f: 0, p: -1 }; for (let f = lo; f <= hi + 1e-9; f += 0.1) { const p = pw(f); if (p > best.p) best = { f: +f.toFixed(1), p }; }
  return { f: best.f, p: best.p, p49: pw(4.9) };
}
if (want('tail')) {
  const rr = [];
  for (const seed of SEEDS) {
    const a = mk(seed, { stand: true }); a.debug.lifeScale = 0;
    const pel = bone(a, 'pelvis'); const segs = []; const inBurst = [];
    let prevQ = 0, qStart = -1, standLift = 0;
    for (let i = 0; i < 60 * 12; i++) {
      a.setPetting(0.8, { part: 'back', x: pel[0], y: pel[1] + 2.2, z: pel[2] + 1.5 + 1.5 * Math.sin(2 * Math.PI * 0.7 * i * DT) });
      a.update(DT);
      const t7 = tip(a, 'tail8'), b6 = bone(a, 'tail7'); segs.push(t7[0] - b6[0]);
      const q = a.debug.pet.quivers; if (q > prevQ) { prevQ = q; qStart = i; }
      inBurst.push(qStart >= 0 && i - qStart >= 6 && i - qStart < 36 ? 1 : 0);
      standLift = Math.max(standLift, a.debug.cur[a.debug.P.tLift]);
    }
    // concatenate the burst windows (each ~0.5 s of steady quiver)
    const sig = segs.filter((_, i) => inBurst[i]);
    const pk = sig.length > 30 ? dftPeak(sig, 2, 20) : { f: 0, p: 0, p49: 0 };
    const amp = sig.length ? (Math.max(...sig) - Math.min(...sig)) / 2 : 0;
    rr.push({ seed, quivers: prevQ, peakHz: pk.f, ratio49: +(pk.p49 / (pk.p || 1)).toFixed(3), tipAmpCm: +amp.toFixed(3), state: a.state, tLiftMax: +standLift.toFixed(2) });
  }
  // sitting: no quiver bursts
  const s = mk(1); const h0 = bone(s, 'head'); for (let i = 0; i < 60 * 6; i++) { s.setPetting(0.8, crownHand(s, h0, Math.sin(i * 0.13))); s.update(DT); }
  check('tail', rr.every((r) => r.quivers >= 3 && r.peakHz >= 9 && r.peakHz <= 11 && r.ratio49 < 0.1 && r.tLiftMax >= 1.15) && s.debug.pet.quivers === 0, { runs: rr, sitQuivers: s.debug.pet.quivers });
}

// ---------------------------------------------------------------- knead + drift (20 s)
if (want('knead') || want('drift')) {
  const kr = [];
  for (const seed of SEEDS) {
    const a = mk(seed); const h0 = bone(a, 'head'); const x0 = a.position.x; let steps = 0; a.on('footstep', () => steps++);
    const f0 = bone(a, 'fingersL')[1], f1 = bone(a, 'fingersR')[1]; let kAt = -1, liftMax = 0, xMax = 0; const lifts = [], kneading = [];
    for (let i = 0; i < 60 * 20; i++) {
      a.setPetting(0.8, crownHand(a, h0, 1.5 * Math.sin(2 * Math.PI * 1.1 * i * DT)));
      a.update(DT);
      if (kAt < 0 && a.debug.pet.kneading) kAt = (i + 1) * DT;
      kneading.push(a.debug.pet.kneading && a.debug.pet.kneadAmt >= 0.99 ? 1 : 0);
      const l = Math.max(bone(a, 'fingersL')[1] - f0, bone(a, 'fingersR')[1] - f1); liftMax = Math.max(liftMax, l); lifts.push(bone(a, 'fingersL')[1] - f0);
      xMax = Math.max(xMax, Math.abs(a.position.x - x0));
    }
    // knead rate: upward crossings of 0.5 cm by the left paw per second while lifting
    let ups = 0, kT = 0; for (let i = 1; i < lifts.length; i++) { if (kneading[i]) { kT += DT; if (lifts[i - 1] < 0.5 && lifts[i] >= 0.5) ups++; } }
    const hz = kT > 0 ? ups / kT : 0;
    kr.push({ seed, kneadAt: +kAt.toFixed(2), liftMaxCm: +liftMax.toFixed(2), leftPawHz: +hz.toFixed(2), kneads: a.debug.pet.kneads, driftCm: +xMax.toFixed(3), footsteps: steps });
  }
  if (want('knead')) check('knead', kr.every((r) => Math.abs(r.kneadAt - 4) <= 0.2 && r.liftMaxCm >= 0.9 && r.liftMaxCm <= 1.35 && r.kneads >= 2 && r.leftPawHz >= 1.3 && r.leftPawHz <= 1.7), { runs: kr.map((r) => ({ seed: r.seed, at: r.kneadAt, liftMaxCm: r.liftMaxCm, kneads: r.kneads, leftPawHzInBursts: r.leftPawHz })) });
  if (want('drift')) check('drift', kr.every((r) => r.driftCm <= 0.3 && r.footsteps === 0), { runs: kr.map((r) => ({ seed: r.seed, driftCm: r.driftCm, footsteps: r.footsteps })) });
}

// ---------------------------------------------------------------- breath (awake + asleep) + asleep variant
function breathCycles(a, dur, fn) {
  const ins = []; let t = 0; const off = a.on ? null : null; const cb = (b) => { if (b.phase === 'in') ins.push(t); };
  a.on('breath', cb);
  for (let i = 0; i < Math.round(dur * 60); i++) { fn && fn(i); a.update(DT); t += DT; }
  const gaps = ins.slice(1).map((v, k) => v - ins[k]);
  return { ins, gaps };
}
if (want('breath') || want('asleep')) {
  const out = {};
  // awake
  { const a = mk(1); const h0 = bone(a, 'head'); for (let i = 0; i < 60; i++) { a.setPetting(0.8, crownHand(a, h0)); a.update(DT); }
    const r = breathCycles(a, 8, () => a.setPetting(0.8, crownHand(a, h0))); const g = r.gaps.slice(1);
    out.awake = { mean: +(g.reduce((s, v) => s + v, 0) / g.length).toFixed(3), min: +Math.min(...g).toFixed(3), max: +Math.max(...g).toFixed(3) }; }
  // asleep (A-REST sleep if loaded, else the core sleep)
  const a = mk(2); a.request('sleep', { skipCircle: true }); let k = 0; while (a.state !== 'sleep' && k < 60 * 60) { a.update(DT); k++; }
  for (let i = 0; i < 120; i++) a.update(DT);
  const pre = breathCycles(a, 6); const preG = pre.gaps.slice(1);
  out.asleepBefore = { state: a.state, mean: +(preG.reduce((s, v) => s + v, 0) / (preG.length || 1)).toFixed(3) };
  const p0 = a.position.x, pel0 = bone(a, 'pelvis'); let pelMax = 0, leanMax = 0, purr = false; a.on('purr', (p) => { purr = p.on; });
  const h0 = bone(a, 'head'); const b0 = a.debug.pet.bunts, bl0 = a.debug.pet.blinks;
  for (let i = 0; i < 60; i++) { a.setPetting(0.8, crownHand(a, h0, Math.sin(i * 0.1))); a.update(DT); }
  const r = breathCycles(a, 8, (i) => { a.setPetting(0.8, crownHand(a, h0, Math.sin(i * 0.1))); const pp = bone(a, 'pelvis'); pelMax = Math.max(pelMax, Math.hypot(pp[0] - pel0[0], pp[2] - pel0[2])); leanMax = Math.max(leanMax, a.debug.pet.lean); });
  const g = r.gaps.slice(1);
  out.asleep = { state: a.state, posture: a.posture, purr, mean: +(g.reduce((s, v) => s + v, 0) / g.length).toFixed(3), min: +Math.min(...g).toFixed(3), max: +Math.max(...g).toFixed(3), rootMove: +Math.abs(a.position.x - p0).toFixed(3), pelvisXZ: +pelMax.toFixed(3), leanMax, bunts: a.debug.pet.bunts - b0, blinks: a.debug.pet.blinks - bl0 };
  a.setPetting(0); for (let i = 0; i < 90; i++) a.update(DT);
  const post = breathCycles(a, 8); const pg = post.gaps.slice(1);
  out.asleepAfter = { mean: +(pg.reduce((s, v) => s + v, 0) / (pg.length || 1)).toFixed(3), restPack: restIn };
  const inR = (v) => v >= 1.3 && v <= 1.5;
  if (want('breath')) check('breath', inR(out.awake.min) && inR(out.awake.max) && inR(out.asleep.min) && inR(out.asleep.max) && (restIn || Math.abs(out.asleepAfter.mean - 2.5) < 0.1), out);
  if (want('asleep')) check('asleep', out.asleep.posture === 'sleep' && out.asleep.purr && out.asleep.leanMax === 0 && out.asleep.bunts === 0 && out.asleep.blinks === 0 && out.asleep.rootMove === 0 && out.asleep.pelvisXZ <= 0.05, out.asleep);
}

// ---------------------------------------------------------------- reduced motion
if (want('reduced')) {
  const a = mk(1, { reduced: true }); const h0 = bone(a, 'head'); let purr = false, lid = 0, ear = 0, lidL = 0; const hx = [], yw = []; a.on('purr', (p) => { purr = purr || p.on; });
  for (let i = 0; i < 60 * 8; i++) { const x = 2.5 * Math.sin(2 * Math.PI * 1.3 * i * DT); a.setPetting(0.8, { part: 'head', x: h0[0] + x, y: h0[1] + 1.4, z: h0[2] + 0.8 }); a.update(DT); hx.push(x); yw.push(headYaw(a)); lid = Math.max(lid, a.debug.cur[a.debug.P.lidU]); ear = Math.min(ear, a.debug.cur[a.debug.P.earOut]); lidL = Math.max(lidL, a.debug.cur[a.debug.P.lidL]); }
  let corr = 0; for (let L = 0; L <= 30; L++) corr = Math.max(corr, pearson(hx.slice(60, 420), yw.slice(60 + L, 420 + L)));
  const d = a.debug.pet;
  check('reduced', purr && d.bunts === 0 && d.kneads === 0 && d.quivers === 0 && d.blinks === 0 && d.lean === 0 && lid >= 0.55 && lidL >= 0.3 && ear <= -0.04 && corr < 0.3, { purr, bunts: d.bunts, kneads: d.kneads, quivers: d.quivers, blinks: d.blinks, lean: d.lean, lidMax: +lid.toFixed(2), earOutMin: +ear.toFixed(2), lidLMax: +lidL.toFixed(2), followCorr: +corr.toFixed(2) });
}

// ---------------------------------------------------------------- P8 chest lick at >= 45 s
if (want('lick')) {
  const a = mk(1); const h0 = bone(a, 'head'); let lickAt = -1, pl = 0;
  for (let i = 0; i < 60 * 48; i++) { a.setPetting(0.8, crownHand(a, h0, Math.sin(i * 0.12))); a.update(DT); if (lickAt < 0 && a.debug.pet.licks > 0) lickAt = +(i * DT).toFixed(2); pl = a.debug.pet.purrLevel; }
  check('lick', a.debug.pet.licks === 1 && lickAt >= 45 && lickAt <= 47 && pl === 0.7, { lickAt, licks: a.debug.pet.licks, purrLevel: pl });
}

// ---------------------------------------------------------------- interrupt sweep (motion-interrupt rules)
const Wr = new Float32Array(16 * NB), prevW = new Float64Array(16 * NB);
function g4(a) {
  S.forward(sk, a.debug.SIT.pose, Wr);
  const W = a.world; let dMax = 0, aMax = 0;
  for (let i = 1; i < NB; i++) {
    const o = 16 * i;
    dMax = Math.max(dMax, Math.hypot(W[o + 12] - a.position.x - Wr[o + 12], W[o + 13] - Wr[o + 13], W[o + 14] - Wr[o + 14]));
    const t = S.tailWorld(sk, W, i), tr = S.tailWorld(sk, Wr, i);
    const u = [t[0] - W[o + 12], t[1] - W[o + 13], t[2] - W[o + 14]], v = [tr[0] - Wr[o + 12], tr[1] - Wr[o + 13], tr[2] - Wr[o + 14]];
    const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    if (!/^(eye|lid|tongue|jaw|ear|whisk)/.test(sk.names[i])) aMax = Math.max(aMax, Math.acos(Math.max(-1, Math.min(1, c))) * DEG);
  }
  return { cm: +dMax.toFixed(3), deg: +aMax.toFixed(2) };
}
function interruptRun(seed, by, at, hold, petOn = true) {
  const a = MK.Animator.create({ seed: 300 + seed }); a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); a.debug.lifeScale = 1;
  const R = a.debug.R, h0 = bone(a, 'head'), cx = lastCtx; let omegaBad = 0;
  const hand = (i) => crownHand(a, h0, 1.8 * Math.sin(2 * Math.PI * 1.2 * i * DT));
  const nAt = Math.round(at * 60);
  for (let i = 0; i < nAt; i++) { if (petOn) a.setPetting(0.8, hand(i)); a.update(DT); }
  if (!hold) a.setPetting(0);
  let pick = 0;
  if (by === 'wander') a.request('wander', { homeX: HOME, seed, duration: 10 });
  else { a.request('pickup'); pick = 1; }
  const steps = new Float32Array(60 * 25), lims = new Float32Array(60 * 25), inP = new Uint8Array(60 * 25);
  prevW.set(a.world); let px = a.position.x, py = a.position.y, js = 0, jsAt = '', jsFail = null, jsPet = 0, petEnd = -1, box = 0, nan = 0, f = 0, gx = 0, gy = 0;
  for (; f < 60 * 25; f++) {
    if (hold && petOn) a.setPetting(0.8, hand(nAt + f));
    if (pick) { if (f === 1) { gx = Number.isFinite(R.grabX) ? R.grabX : a.position.x; gy = Number.isFinite(R.grabY) ? R.grabY : 10; } if (f >= 1 && f <= 30) a.dragTo(gx, gy + 5 * f / 30); if (f === 30) a.request('drop', { vx: 0, vy: 0 }); }
    a.update(DT);
    const W = a.world, dx = a.position.x - px, dy = a.position.y - py; px = a.position.x; py = a.position.y;
    let s = 0; for (let b = 1; b < NB; b++) { const o = 16 * b; const v = Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13] - dy, W[o + 14] - prevW[o + 14]); if (v > s) s = v; }
    prevW.set(W);
    const st = a.state, lim = pick && f < 21 ? 0.5 : 0.35;
    if (petEnd < 0 && a.debug.pet.layer === 0) { petEnd = f; const P = cx.P; for (const k of ['hY', 'hR', 'tTip']) if (cx.omg[P[k]] !== cx.PDEF[P[k]][2]) omegaBad++; }
    const inPet = petEnd < 0 || f < petEnd + 30;   // the pet layer's reach: until it has fully faded + 0.5 s
    if (!R.air && !['walk', 'trot', 'turn'].includes(st)) { steps[f] = s; lims[f] = lim; inP[f] = inPet ? 1 : 0; if (s > js) { js = s; jsAt = `+${(f / 60).toFixed(2)}s ${st}`; } if (inPet && s > jsPet) jsPet = s; if (inPet && s > lim && !jsFail) jsFail = `${s.toFixed(3)} at +${(f / 60).toFixed(2)}s ${st}`; }
    for (const v of a.pose.rot) if (!Number.isFinite(v)) { nan++; break; }
    if (st !== 'carried' && st !== 'fall' && st !== 'land') { const ex = a.extents(); if (ex.minX < BOX.minX || ex.maxX > BOX.maxX || ex.minY < BOX.minY || ex.maxY > BOX.maxY) box++; }
    if (f > (pick ? 32 : 2) && !a.busy) break;
  }
  if (hold) a.setPetting(0);
  a.debug.lifeScale = 0; if (a.busy || a.posture !== 'sit') a.request('sit'); for (let i = 0; i < 300; i++) a.update(DT);
  const G = g4(a);
  const fl = []; if (jsFail) fl.push('jointStep ' + jsFail); if (G.cm > 0.041 || G.deg > 1.72) fl.push(`G4 ${G.cm}/${G.deg}`); if (box) fl.push('box ' + box); if (nan) fl.push('NaN ' + nan); if (f >= 60 * 25) fl.push('stuck'); if (omegaBad) fl.push('omega not restored after the pet layer faded');
  return { steps, lims, inP, seed, by, at, hold, jointStep: +jsPet.toFixed(3), jointStepRun: +js.toFixed(3), jsAt, petLayerS: +(petEnd / 60).toFixed(2), g4cm: G.cm, g4deg: G.deg, box, nan, fails: fl };
}
if (want('interrupt')) {
  const rows = [], ctrl = {};
  for (const seed of SEEDS) for (const by of ['wander', 'pickupDrop']) {
    // hold (the hand keeps petting through the interrupter) only for the pickup: a click that starts a wander ends the
    // session at once (brief §3.7 detector), while a scripted level may still arrive during a carry
    for (const at of [0.1, 0.2, 0.3, 0.4, 1.0, 1.4, 2.0, 4.5, 6.0]) for (const hold of by === 'wander' ? [false] : [false, true]) {
      // paired control: the same seed, interrupter and time with no petting at all
      const c = ctrl[by + seed + '@' + at] || (ctrl[by + seed + '@' + at] = interruptRun(seed, by, at, false, false));
      const r = interruptRun(seed, by, at, hold);
      rows.push(r);
    }
  }
  for (const seed of SEEDS) for (const by of ['wander', 'pickupDrop']) {
    // inherited = the no-pet controls of this interrupter show the same failure, within their own spread (G4: worst
    // control of any seed + 0.015 cm / 0.3 deg - the M2 end-sit placement varies run to run and the pet layer has
    // long faded by then; step: worst control of this seed + 0.03 cm, steps counted only while the pet layer acts)
    const cs = Object.entries(ctrl).filter(([k]) => k.startsWith(by + seed + '@')).map(([, c]) => c);
    const pool = Object.entries(ctrl).filter(([k]) => k.startsWith(by)).map(([, c]) => c);   // G4: the end sit is the core's (all seeds)
    const cG = Math.max(...pool.map((c) => c.g4cm)), cD = Math.max(...pool.map((c) => c.g4deg)), cJ = Math.max(...cs.map((c) => c.jointStep));
    for (const r of rows) if (r.by === by && r.seed === seed && !r.own) r.own = r.fails.filter((x) => { const k = x.split(' ')[0];
      if (k === 'G4') return !(cs.some((c) => c.fails.some((y) => y.startsWith('G4'))) && r.g4cm <= cG + 0.015 && r.g4deg <= cD + 0.3);
      // jointStep: the run's worst step while the pet layer acts, against the worst step of this seed's no-pet controls of
      // the same interrupter over the same frame window plus 0.25 s (the petted
      // pose shifts the core's own beats by a few frames) (+0.03 cm). A control's own pet window ends at once, so comparing
      // against the control's windowed max wrongly blamed the pet for core / carry pops (the land tail spike) that the
      // control shows in the same frames.
      if (k === 'jointStep') { let win = 0; for (let f = 0; f < r.inP.length; f++) if (r.inP[f]) win = f;
        let cw = 0; for (const c of cs) for (let f = 0; f <= Math.min(win + 15, c.steps.length - 1); f++) if (c.steps[f] > cw) cw = c.steps[f];
        r.ownStepExcess = +(r.jointStep - cw).toFixed(3); r.ownStepAt = win; return r.jointStep > cw + 0.03; }
      return !cs.some((c) => c.fails.some((y) => y.startsWith(k))); });
  }
  for (const r of rows) r.own = r.own.map((x) => x.startsWith('jointStep') ? `jointStep +${r.ownStepExcess} over the no-pet controls in the same window (to +${(r.ownStepAt / 60).toFixed(2)}s; ${x.slice(10)})` : x);
  const own = rows.filter((r) => r.own.length);
  if (ARGS.dump) for (const r of rows) console.log(r.by, r.seed, r.at, r.hold ? "hold" : "    ", "step", r.jointStep, "run", r.jointStepRun, r.jsAt, "layer", r.petLayerS, "ctl", ctrl[r.by + r.seed + "@" + r.at].jointStep, "G4", r.g4cm, r.g4deg, "ctl", ctrl[r.by + r.seed + "@" + r.at].g4cm, ctrl[r.by + r.seed + "@" + r.at].g4deg, "excess", r.ownStepExcess, "@f", r.ownStepAt, r.own.join(";"));
  check('interrupt', own.length === 0, { runs: rows.length, clean: rows.filter((r) => !r.fails.length).length, inherited: rows.filter((r) => r.fails.length && !r.own.length).length, own: own.slice(0, 8).map((r) => `${r.by} s${r.seed} @${r.at}${r.hold ? ' hold' : ''}: ${r.own.join('; ')}`), worstStep: Math.max(...rows.map((r) => r.jointStep)), controlsFailing: Object.entries(ctrl).filter(([, c]) => c.fails.length).length + '/' + Object.keys(ctrl).length, controlFailTypes: [...new Set(Object.values(ctrl).flatMap((c) => c.fails.map((f) => f.split(' ')[0])))] });
}

// ---------------------------------------------------------------- fuzz: random requests + random petting (incl. junk hands)
if (want('fuzz')) {
  const KINDS = ['sit', 'stand', 'loaf', 'sleep', 'wake', 'wander', 'pickup', 'drop', 'yawn', 'meow', 'lookAbout', 'perk', 'sniff', ...MK.Animator.HOVER_KINDS, 'bogus'];
  const JUNK = [null, undefined, {}, { part: 'tail', x: NaN, y: 'a' }, { part: 'head', x: 1e9, y: -1e9, z: Infinity }, 5, 'x'];
  const fr = [];
  for (const seed of SEEDS) {
    const a = mk(seed), r = MK.math.rng(9000 + seed); let nan = 0, box = 0, req = 0, settled = 0, carried = false, petOn = false, lvl = 0, hand = null, maxBreath = 0;
    const h0 = bone(a, 'head');
    for (let f = 0; f < 60 * 120; f++) {
      if (r() < 0.012) {
        const k = KINDS[Math.floor(r() * KINDS.length)];
        if (k === 'pickup') { carried = true; } else if (k === 'drop') carried = false;
        if (k === 'drop' && !carried) { /* drop without a carry */ }
        req++; a.request(k, k === 'wander' ? { homeX: HOME, seed, duration: 4 + 6 * r() } : k === 'drop' ? { vx: (r() - 0.5) * 300, vy: r() * 200 } : { look: [HOME + 5, 12, 18], seed }).then(() => settled++, () => settled++);
      }
      if (carried) a.dragTo(HOME + (r() - 0.5) * 30, 12 + 6 * r());
      if (r() < 0.01) { petOn = !petOn; lvl = r() < 0.1 ? [NaN, -1, 7, 'a'][Math.floor(r() * 4)] : 0.2 + 0.8 * r(); }
      if (petOn) { if (r() < 0.05) hand = r() < 0.2 ? JUNK[Math.floor(r() * JUNK.length)] : { part: ['head', 'back', 'body'][Math.floor(r() * 3)], x: h0[0] + (r() - 0.5) * 8, y: h0[1] + (r() - 0.3) * 4, z: h0[2] + (r() - 0.5) * 6 }; a.setPetting(lvl, hand); } else a.setPetting(0);
      a.update(r() < 0.02 ? 0.1 * r() : DT);
      for (const v of a.pose.rot) if (!Number.isFinite(v)) { nan++; break; }
      const st = a.state; if (st !== 'carried' && st !== 'fall' && st !== 'land') { const ex = a.extents(); if (ex.minX < BOX.minX || ex.maxX > BOX.maxX || ex.minY < BOX.minY || ex.maxY > BOX.maxY) box++; }
    }
    a.setPetting(0); let fin = null; if (carried) a.request('drop', { vx: 0, vy: 0 }); for (let i = 0; i < 120; i++) a.update(DT);
    a.request('sit').then((v) => { fin = v; }); for (let i = 0; i < 60 * 12 && fin === null; i++) a.update(DT);
    await new Promise((res) => setTimeout(res, 0));
    for (let i = 0; i < 600; i++) a.update(DT);
    fr.push({ seed, requests: req, settled, nan, box, final: fin, layer: a.debug.pet.layer, eng: a.debug.pet.eng });
  }
  check('fuzz', fr.every((x) => x.nan === 0 && x.box === 0 && x.final === 'done' && x.layer === 0), { runs: fr, note: '120 s each; box excludes carried/fall/land (as motion-fuzz)' });
}

// ---------------------------------------------------------------- cpu (update p99 while petting, sitting + standing + asleep)
if (want('cpu')) {
  const times = []; let heap0 = 0, heap1 = 0;
  for (const o of [{}, { stand: true }]) {
    const a = mk(3, o); const h0 = bone(a, 'head');
    for (let i = 0; i < 600; i++) { a.setPetting(0.8, crownHand(a, h0, Math.sin(i * 0.1))); a.update(DT); }
    if (globalThis.gc) { globalThis.gc(); heap0 = process.memoryUsage().heapUsed; }
    for (let i = 0; i < 3000; i++) { a.setPetting(0.8, { part: o.stand ? 'back' : 'head', x: h0[0] + Math.sin(i * 0.1), y: h0[1] + 1.4, z: h0[2] + 0.8 }); const t0 = performance.now(); a.update(DT); times.push(performance.now() - t0); }
    if (globalThis.gc) { globalThis.gc(); heap1 += process.memoryUsage().heapUsed - heap0; }
  }
  times.sort((x, y) => x - y);
  const p99 = times[Math.floor(times.length * 0.99)], p50 = times[Math.floor(times.length * 0.5)];
  check('cpu', p99 <= 0.25, { p50ms: +p50.toFixed(4), p99ms: +p99.toFixed(4), heapDeltaKB: globalThis.gc ? Math.round(heap1 / 1024) : 'run with --expose-gc', note: 'whole update() incl. core; shared machine' });
}

const summary = { pass: fails === 0, fails, restPack: restIn, checks: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.pass])) };
if (ARGS.out) fs.writeFileSync(String(ARGS.out), JSON.stringify({ summary, results }, null, 1));
console.log(JSON.stringify(summary));
process.exit(fails ? 1 : 0);
