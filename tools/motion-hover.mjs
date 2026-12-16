// tools/motion-hover.mjs — [motion] hover-action acceptance on the animator alone (fixed dt 1/60).
// usage: node tools/motion-hover.mjs [--seeds=1..5] [--reduced] [--interrupt] [--wrap] [--out=file.json] [--quiet]
//   [hover2] --wrap: every kind x cut at 0.3 s and 25/50/75/95 % → anim.hoverWrap() (the brain's leave signal); a kind whose
//   descriptor hover block has "wrapFast": true must accept it and be back in its start sit (x ± 0.5 cm, yaw ≤ 3°, state
//   sit) ≤ 0.9 s after it (wrapDoneS), per-frame joint step ≤ 1 cm after the signal (2 cm while a hop lands); a kind
//   without the flag only reports (accepted false is not a fail).
//   B2: every P0 kind supported, 1.2-4.5 s, ends in the home sit at the start x ± 0.5 cm, yaw 0 ± 3°, sit = start sit
//   B4: dance hops (count, airborne time per hop, apex, lateral travel along stage x, arch of the mid spine)
//   A12/A14 during actions (stage box, per-frame joint step ≤ 1 cm, ≤ 2 cm during hops/swipes), planted z ≤ 1 cm
//   --interrupt: every kind × click (wander) at 0.1 s, 0.4 s, 25/50/75/95 % and mid-air → homeT, home error, pose jumps
//   [hover tricks] the pack kinds of tools/kinds/*.json entries with a "hover" block ({ dur: [lo, hi], swipe?, checks:
//   [{ metric, min?, max? }] }) join the default list once supports() is true; they get the same generic checks with their
//   own duration range (± 0.05 s) plus their "checks" (metrics below, stage cm / deg / s, computed here). --dev sets
//   MK.__tricksDev (kinds-tricks-*.js register and report every kind ready: run a kind before it ships). [hover2] --metrics:
//   the metrics below for every kind (core ones too; output only, no checks). --hoverFace: anim.setHoverFace(true) (in-loop look).
//   Metrics: foreLiftCm / hindLiftCm (max paw height above the rest paw height, fore / hind), foreReachCm (max fore-paw
//   travel toward the viewer, +z), bothForeUpS (longest run with both fore paws > 2 cm up, the hinds down, not airborne),
//   headRiseCm / headRangeCm (head joint height: max rise vs the start / max - min), headRollDeg (head lateral axis vs the
//   horizontal, max |Δ| vs the start), airS (longest airborne run), apexCm (max root height), hops (hop events),
//   yawTravelDeg (summed |Δ facing|), bodyRollDeg (|roll of the thigh-joint line|, max), hipDropCm (pelvis joint drop vs
//   the start, max), tailWrapMax (max tWrap param).
//   [hover2] face: grumpyS (s with lidU >= 0.3 and lidL < 0.5 lidU: a flat half lid, not the happy squint), lidRatioMin
//   (min lidL/lidU over frames with lidU >= 0.3; 1 if none), earBackMax / earOutMax (max earBack / earOut params: flat /
//   airplane ears), lookDownDeg (max head-pitch-down of the eyes' line of sight below the horizontal, deg);
//   body: upCurveDeg (frames with chest elevation > 55 deg: max spread of the eP..eN elevations, deg) and upBowCm (same
//   frames: max distance of the spine2 / chest joints from the pelvis→neck joint line), bellyUpDeg (max elevation of
//   spine2's ventral axis) and bellyUpS (longest run with it > 35 deg), bellyCamDeg (max elevation of that axis toward the
//   home camera, pitch 10 deg: > 0 = the belly faces the viewer), chestFwdCm (max chest joint z gain: a lean), lieS (s with the chest joint < 4.5 cm) and
//   lieFwdMaxCm (those frames: max fore-paw z ahead of the shoulder joints: a sphinx > 3, a tucked loaf < 1),
//   lieHipCm / lieChestCm (min pelvis / chest joint height); paws: pawTopFwdCm / pawTopOutCm / pawTopUpCm (the highest-lifted fore paw at its
//   peak: z ahead of its start, |x| out from the body midline, height above the eyes), pawFaceMinCm (min distance of a
//   lifted fore paw, > 2 cm up, to the head joint), hindFaceMinCm (min distance of a hind paw to the head joint);
//   tail / spin: tailTipFwdCm (max tail-tip z ahead of the fore paws' mean z: >= -1.5 = over the paws), noseTailMinCm
//   (min head joint → tail tip distance), spinRateMaxDps (max |yaw rate| over 0.2 s windows, deg/s), turn360S (shortest
//   time for 360 deg of yaw travel; 99 if none), archCm (max spine2 joint height above the spine1-chest joint midpoint),
//   earsOffS (s with earBack > 0.25 or earOut > 0.3). Swipe kinds (swipe: true) judge frames with a leg override (w > 0.3)
//   against the 2 cm hop/swipe joint-step limit, as bat.
import { loadMK } from './motion-load.mjs';
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const range = (s) => { const [a, b] = String(s).split('..').map(Number); return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : String(s).split(',').map(Number); };
const SEEDS = range(ARGS.seeds || '1..5'), REDUCED = !!ARGS.reduced, DT = 1 / 60;
const MK = loadMK();
if (ARGS.dev) MK.__tricksDev = true;
// [hover tricks] per-kind specs from the descriptors (the pack builders own them)
const HSPEC = {};
{ const dir = new URL('./kinds/', import.meta.url).pathname;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    let arr; try { arr = JSON.parse(readFileSync(dir + f, 'utf8')); } catch (e) { console.log('FAIL descriptor ' + f + ': ' + e.message); continue; }
    if (Array.isArray(arr)) for (const e of arr) if (e && typeof e.kind === 'string' && e.hover && typeof e.hover === 'object') HSPEC[e.kind] = e.hover;
  } }
const sk = MK.Skeleton.get(), NB = sk.count, I = sk.index, BOX = MK.Animator.BOX;
const P0 = ['dance', 'pawLifts', 'headTilt', 'bat', 'groom', 'stretch', 'knead', 'slowBlink'];
const HOME = 60;
// M2: P0 + every extra kind the animator supports (pounceInPlace/wiggle/roll), or --kinds=a,b
const KLIST = ARGS.kinds ? String(ARGS.kinds).split(',') : (() => {
  const a0 = MK.Animator.create({ seed: 1 }), l = P0.concat(['pounceInPlace', 'wiggle', 'roll'].filter((k) => a0.supports(k)));
  for (const k of MK.Animator.HOVER_KINDS) if (HSPEC[k] && l.indexOf(k) < 0 && a0.supports(k)) l.push(k);   // [hover tricks] once ready
  return l;
})();
const HOPPY = { dance: 1, pounceInPlace: 1 };
const LOCO_H = new Set(['walk', 'trot', 'turn']), swingH = new Uint8Array(4);
const LEGB_H = (() => { const g = MK.IK.legIndex(sk), m = new Int8Array(NB).fill(-1); g.forEach((x, i) => { for (const b of [x.upper, x.lower, x.meta, x.digit]) m[b] = i; }); return m; })();
for (const k of Object.keys(HSPEC)) if ((HSPEC[k].checks || []).some((c) => c.metric === 'airS' || c.metric === 'hops')) HOPPY[k] = 1;

function mk(seed) {
  const a = MK.Animator.create({ seed: 200 + seed, reducedMotion: REDUCED });
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  if (ARGS.hoverFace && a.setHoverFace) a.setHoverFace(true);   // [hover2] the loop's face rule (anim.setHoverFace)
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); a.debug.lifeScale = 1;
  return a;
}
function sitDiff(a, W0) {
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); a.debug.lifeScale = 1;
  const W = a.world; let d = 0;
  for (let b = 1; b < NB; b++) { const o = 16 * b; d = Math.max(d, Math.hypot(W[o + 12] - a.position.x - (W0[o + 12] - HOME), W[o + 13] - W0[o + 13], W[o + 14] - W0[o + 14])); }
  return d;
}

function runAction(kind, seed, interruptAt, wrapAt) {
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
  const spec = HSPEC[kind] || null, cur = a.debug.cur, PP = a.debug.P, py = a.debug.RS.pawY;
  const LWH = [PP.w0, PP.w1, PP.w2, PP.w3];
  const sx = (spec || ARGS.metrics) ? { foreLiftCm: 0, hindLiftCm: 0, foreReachCm: 0, bothForeUpS: 0, headRiseCm: 0, headRangeCm: 0, headRollDeg: 0, airS: 0, apexCm: 0, hops: 0, yawTravelDeg: 0, bodyRollDeg: 0, hipDropCm: 0, tailWrapMax: 0,
    grumpyS: 0, lidRatioMin: 1, earBackMax: -9, earOutMax: -9, lookDownDeg: -90, upCurveDeg: 0, upBowCm: 0, bellyUpDeg: -90, bellyUpS: 0, bellyCamDeg: -90, chestFwdCm: 0, lieChestCm: 99, lieS: 0, lieFwdMaxCm: -9, lieHipCm: 99,
    pawTopFwdCm: 0, pawTopOutCm: 0, pawTopUpCm: -99, pawFaceMinCm: 99, hindFaceMinCm: 99, tailTipFwdCm: -99, noseTailMinCm: 99, spinRateMaxDps: 0, turn360S: 99, archCm: -9, earsOffS: 0 } : null;
  const yawLog = [];
  const tv = new Float64Array(3), yawHist = new Float64Array(12); let yawN = 0, bellyRun = 0, pawTop = -1, yawUn = a.facing, yawPrev2 = a.facing;
  const hroll = () => { const o = 16 * I.head; return Math.atan2(W[o + 1], Math.hypot(W[o], W[o + 2])) * 57.2958; };
  const cz0 = W[16 * I.chest + 14];
  const fz0 = [C[0].z, C[1].z], hy0 = W[16 * I.head + 13], hr0 = hroll(), py0 = W[16 * I.pelvis + 13];
  let hyMin = hy0, hyMax = hy0, upRun = 0, airRun = 0, yawPrev = a.facing;
  const maxF = spec && spec.dur ? Math.max(9, Math.ceil(spec.dur[1] + 3)) : 9;
  for (let f = 0; f < 60 * (interruptAt != null ? 24 : maxF); f++) {
    const t = a.time - t0;
    if (wrapAt != null && !m.wrap && t >= wrapAt) {   // [hover2] the brain's leave signal
      m.wrap = { at: +t.toFixed(2), accepted: !!(a.hoverWrap && a.hoverWrap()), t0: a.time, jump: 0, doneS: -1 };
    }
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
    // [hover2 integ] after an --interrupt cut, gait frames (walk/trot/turn) skip the bones of legs in their gait swing (not
    // planted, no kind override: cur[LEGW] < 0.3), as motion-interrupt does (its jsLoco is info; the wander walk is core code)
    const locoCut = !!interrupted && LOCO_H.has(a.state);
    if (locoCut) { const GL = a.debug.gait.legs; for (let i = 0; i < 4; i++) swingH[i] = !GL[i].planted && !(cur[LWH[i]] >= 0.3) ? 1 : 0; }
    let js = 0; for (let b = 1; b < NB; b++) { if (locoCut && LEGB_H[b] >= 0 && swingH[LEGB_H[b]]) continue; const o = 16 * b; js = Math.max(js, Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13], W[o + 14] - prevW[o + 14])); }
    prevW.set(W);
    const hopFrame = R.air || hop || m.wasHop; m.wasHop = R.air || !!hop;
    const swipeFrame = !!(spec && spec.swipe) && (cur[PP.w0] > 0.3 || cur[PP.w1] > 0.3 || cur[PP.w2] > 0.3 || cur[PP.w3] > 0.3);
    if (sx && !interrupted) {
      const lf = Math.max(C[0].y, C[1].y) - py, lh = Math.max(C[2].y, C[3].y) - py;
      sx.foreLiftCm = Math.max(sx.foreLiftCm, lf); sx.hindLiftCm = Math.max(sx.hindLiftCm, lh);
      sx.foreReachCm = Math.max(sx.foreReachCm, C[0].z - fz0[0], C[1].z - fz0[1]);
      upRun = C[0].y - py > 2 && C[1].y - py > 2 && C[2].y - py < 0.9 && C[3].y - py < 0.9 && !R.air ? upRun + DT : 0; sx.bothForeUpS = Math.max(sx.bothForeUpS, upRun);
      const hy = W[16 * I.head + 13]; hyMin = Math.min(hyMin, hy); hyMax = Math.max(hyMax, hy);
      sx.headRiseCm = Math.max(sx.headRiseCm, hy - hy0); sx.headRangeCm = hyMax - hyMin; sx.headRollDeg = Math.max(sx.headRollDeg, Math.abs(hroll() - hr0));
      airRun = R.air ? airRun + DT : 0; sx.airS = Math.max(sx.airS, airRun); sx.apexCm = Math.max(sx.apexCm, a.position.y);
      let dy = a.facing - yawPrev; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); yawPrev = a.facing; sx.yawTravelDeg += Math.abs(dy) * 57.2958;
      const oL = 16 * I.thighL, oR = 16 * I.thighR;
      sx.bodyRollDeg = Math.max(sx.bodyRollDeg, Math.abs(Math.atan2(W[oL + 13] - W[oR + 13], Math.hypot(W[oL + 12] - W[oR + 12], W[oL + 14] - W[oR + 14]))) * 57.2958);
      sx.hipDropCm = Math.max(sx.hipDropCm, py0 - W[16 * I.pelvis + 13]); sx.tailWrapMax = Math.max(sx.tailWrapMax, cur[PP.tWrap]);
      // [hover2] face / body / paw / tail metrics (see the header)
      const lu = cur[PP.lidU], ll = cur[PP.lidL];
      if (lu >= 0.3) { sx.lidRatioMin = Math.min(sx.lidRatioMin, ll / lu); if (ll < 0.5 * lu) sx.grumpyS += DT; }
      sx.earBackMax = Math.max(sx.earBackMax, cur[PP.earBack]); sx.earOutMax = Math.max(sx.earOutMax, cur[PP.earOut]);
      { const oh = 16 * I.head; sx.lookDownDeg = Math.max(sx.lookDownDeg, -Math.atan2(W[oh + 9], Math.hypot(W[oh + 8], W[oh + 10])) * 57.2958); }
      const jx = (n, k) => W[16 * I[n] + 12 + k];
      if (cur[PP.eC] > 55 / 57.2958) {
        const el = [cur[PP.eP], cur[PP.e1], cur[PP.e2], cur[PP.eC], cur[PP.eN]];
        sx.upCurveDeg = Math.max(sx.upCurveDeg, (Math.max(...el) - Math.min(...el)) * 57.2958);
        const ax = jx('pelvis', 0), ay = jx('pelvis', 1), az = jx('pelvis', 2), bx = jx('neck', 0) - ax, by = jx('neck', 1) - ay, bz = jx('neck', 2) - az, bl = Math.hypot(bx, by, bz) || 1;
        for (const n of ['spine2', 'chest']) {
          const px = jx(n, 0) - ax, py2 = jx(n, 1) - ay, pz = jx(n, 2) - az, d = (px * bx + py2 * by + pz * bz) / bl;
          sx.upBowCm = Math.max(sx.upBowCm, Math.sqrt(Math.max(0, px * px + py2 * py2 + pz * pz - d * d)));
        }
      }
      { const o = 16 * I.spine2, vy = -W[o + 5]; sx.bellyUpDeg = Math.max(sx.bellyUpDeg, Math.asin(Math.max(-1, Math.min(1, vy))) * 57.2958); bellyRun = vy > 0.5736 ? bellyRun + DT : 0; sx.bellyUpS = Math.max(sx.bellyUpS, bellyRun);
        sx.bellyCamDeg = Math.max(sx.bellyCamDeg, Math.asin(Math.max(-1, Math.min(1, -(W[o + 4] * 0 + W[o + 5] * 0.1736 + W[o + 6] * 0.9848)))) * 57.2958); }
      sx.chestFwdCm = Math.max(sx.chestFwdCm, jx('chest', 2) - cz0);
      if (jx('chest', 1) < 4.5) {
        sx.lieS += DT;
        sx.lieFwdMaxCm = Math.max(sx.lieFwdMaxCm, (C[0].z + C[1].z) / 2 - (jx('upperArmL', 2) + jx('upperArmR', 2)) / 2);
        sx.lieHipCm = Math.min(sx.lieHipCm, jx('pelvis', 1)); sx.lieChestCm = Math.min(sx.lieChestCm, jx('chest', 1));
      }
      { const k = C[0].y >= C[1].y ? 0 : 1, lift = C[k].y - py;
        if (lift > 2 && lift > pawTop) { pawTop = lift; sx.pawTopFwdCm = C[k].z - fz0[k]; sx.pawTopOutCm = Math.abs(C[k].x - a.position.x); sx.pawTopUpCm = C[k].y - (W[16 * I.eyeL + 13] + W[16 * I.eyeR + 13]) / 2; }
        const hx = jx('head', 0), hy2 = jx('head', 1), hz = jx('head', 2);
        for (let i = 0; i < 2; i++) if (C[i].y - py > 2) sx.pawFaceMinCm = Math.min(sx.pawFaceMinCm, Math.hypot(C[i].x - hx, C[i].y - hy2, C[i].z - hz));
        for (let i = 2; i < 4; i++) sx.hindFaceMinCm = Math.min(sx.hindFaceMinCm, Math.hypot(C[i].x - hx, C[i].y - hy2, C[i].z - hz));
        MK.Skeleton.tailWorld(sk, W, I.tail1 + 7, tv);
        sx.tailTipFwdCm = Math.max(sx.tailTipFwdCm, tv[2] - (C[0].z + C[1].z) / 2);
        sx.noseTailMinCm = Math.min(sx.noseTailMinCm, Math.hypot(tv[0] - hx, tv[1] - hy2, tv[2] - hz)); }
      { let dyw = a.facing - yawPrev2; dyw = Math.atan2(Math.sin(dyw), Math.cos(dyw)); yawPrev2 = a.facing; yawUn += dyw;
        const back = yawHist[yawN % 12]; yawHist[yawN % 12] = yawUn; yawN++;
        if (yawN > 12) sx.spinRateMaxDps = Math.max(sx.spinRateMaxDps, Math.abs(yawUn - back) / (12 * DT) * 57.2958);
        yawLog.push(yawUn);
        for (let q = yawLog.length - 2; q >= 0 && (yawLog.length - 1 - q) * DT < sx.turn360S; q--) if (Math.abs(yawUn - yawLog[q]) >= 2 * Math.PI) { sx.turn360S = (yawLog.length - 1 - q) * DT; break; } }
      sx.archCm = Math.max(sx.archCm, jx('spine2', 1) - (jx('spine1', 1) + jx('chest', 1)) / 2);
      if (cur[PP.earBack] > 0.25 || cur[PP.earOut] > 0.3) sx.earsOffS += DT;
    }
    if (hopFrame || a.state === 'bat' || swipeFrame) m.jumpHop = Math.max(m.jumpHop, js); else if (js > m.jump) { m.jump = js; m.jumpAt = (a.time - t0).toFixed(2) + ' ' + a.state; }
    if (m.wrap && !hopFrame) m.wrap.jump = Math.max(m.wrap.jump, js);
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
    } else if (!a.busy) { done = tt; if (m.wrap) m.wrap.doneS = a.time - m.wrap.t0; break; }
  }
  return Promise.resolve().then(() => {
    const out = { kind, seed, sup: a.supports(kind), states: [...m.states].join('/'), box: m.box, jump: +m.jump.toFixed(2), jumpAt: m.jumpAt, jumpHop: +m.jumpHop.toFixed(2), plantZ: +m.plantZ.toFixed(2) };
    if (interrupted) {
      Object.assign(out, { interruptAt: interruptAt, at: interrupted.at, fromState: interrupted.state, air: interrupted.air, result: interrupted.result || null, homeT: interrupted.homeT, doneT: interrupted.doneT,
        homeErr: +Math.abs(a.position.x - HOME).toFixed(3), yawDeg: +(Math.abs(a.facing) * 57.2958).toFixed(2) });
    } else {
      Object.assign(out, { dur: +done.toFixed(2), endX: +(a.position.x - HOME).toFixed(3), yawDeg: +(Math.abs(a.facing) * 57.2958).toFixed(2), state: a.state, sitDiff: +sitDiff(a, W0).toFixed(3) });
      if (m.wrap) out.wrap = { at: m.wrap.at, accepted: m.wrap.accepted, doneS: +m.wrap.doneS.toFixed(2), jump: +m.wrap.jump.toFixed(2) };
      if (sx) { sx.hops = m.hops.length; for (const k of Object.keys(sx)) sx[k] = +sx[k].toFixed(3); out.spec = sx; }
      if (kind === 'dance') Object.assign(out, { hops: m.hops.map((h) => ({ air: +h.air.toFixed(3), apex: +h.apex.toFixed(2), dx: +h.dx.toFixed(2) })), archCm: +m.arch.toFixed(2), onlyHindS: +m.onlyHind.toFixed(2) });
    }
    return out;
  });
}

const rows = [], fails = [];
if (ARGS.wrap) {   // [hover2] leave signal sweep
  for (const kind of KLIST) {
    const want = !!(HSPEC[kind] && HSPEC[kind].wrapFast);
    // [hover2 integ] cut points from each seed's own duration (a dry run per seed); a cut that lands after the kind ended is n/a
    for (const seed of SEEDS.slice(0, 2)) { const L = (await runAction(kind, seed)).dur; for (const at of [0.3, 0.25 * L, 0.5 * L, 0.75 * L, 0.95 * L]) {
      const r = await runAction(kind, seed, null, at);
      const f = [], w = r.wrap || { accepted: false, doneS: -1, jump: 0 };
      if (!r.wrap) r.na = 'ended before the cut';
      if (want && r.wrap) {
        if (!w.accepted) f.push('W not accepted');
        else if (!(w.doneS >= 0 && w.doneS <= 0.9)) f.push('W doneS ' + w.doneS);
        if (w.jump > 1.0) f.push('W jump ' + w.jump);
        if (Math.abs(r.endX) > 0.5) f.push('W endX ' + r.endX);
        if (r.yawDeg > 3) f.push('W yaw ' + r.yawDeg);
        if (r.state !== 'sit') f.push('W end state ' + r.state);
        if (r.box) f.push('A12 box ' + r.box);
      }
      r.fails = f; rows.push(r); if (f.length) fails.push(`${kind} seed${seed}@${at.toFixed(2)}: ${f.join(', ')}`);
    } }
  }
} else if (!ARGS.interrupt) {
  for (const kind of KLIST) for (const seed of SEEDS) {
    const r = await runAction(kind, seed);
    const f = [];
    if (!r.sup) f.push('unsupported');
    const sp = HSPEC[kind];
    if (sp && sp.dur && !REDUCED) { if (!(r.dur >= sp.dur[0] - 0.05 && r.dur <= sp.dur[1] + 0.05)) f.push('B2 dur ' + r.dur + ' not in ' + sp.dur); }
    else if (!(r.dur >= 1.2 && r.dur <= 4.5)) f.push('B2 dur ' + r.dur);
    if (sp && r.spec && !REDUCED) for (const c of sp.checks || []) { const v = r.spec[c.metric]; if (v === undefined) f.push('S ' + c.metric + ' not measured'); else if ((c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max)) f.push('S ' + c.metric + ' ' + v); }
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
const summary = { mode: ARGS.wrap ? 'wrap' : ARGS.interrupt ? 'interrupt' : 'actions', reduced: REDUCED, n: rows.length, fails: fails.length,
  supported: MK.Animator.HOVER_KINDS.filter((k) => mk(1).supports(k)) };
console.log('SUMMARY', JSON.stringify(summary));
for (const f of fails) console.log('FAIL', f);
if (ARGS.out) writeFileSync(ARGS.out, JSON.stringify({ summary, rows }, null, 1));
process.exit(fails.length ? 1 : 0);
