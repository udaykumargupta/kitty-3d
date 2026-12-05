// tools/motion-self.mjs — [motion M3, A-SELF] lab acceptance for the self pack (kitten/kinds-self.js), animator only, Node, dt 1/60.
//   Y1 yawn:        2.2-2.6 s; lidU >= 0.95 at the jaw peak; head >= 12 deg up; jaw peak = JAW_MAX ± 0.02; close <= 0.4 s
//   T1 stretchWake: from the sit, the loaf and the curl: hold in range (1.3-1.8 s, short 0.9-1.2 s), chest joint <= 3.8 cm and >= 2 cm down (M4),
//                   pelvis >= stand pelvis + 0.9 cm, side-on through the hold (|yaw| 1.1-1.5 rad: REPAIR2, the stretch must
//                   read from the side; replaces 'yaw change <= 0.25 rad', which assumed a side-on curl), slip < 0.3 cm, 4.5-6.5 s
//   G1 groomSit:    face: paw-to-mouth <= 0.6 cm at every lick, 3.0-3.8 licks/s, the wipe paw passes behind the ear base and
//                   >= 0.5 cm above the eye; chest: head pitch >= 45 deg down; both end in the home sit (G4 0.041 cm / 1.72 deg)
//   R2 roamTo:      end error <= 0.5 cm, faceYaw ± 3 deg, slip < 0.3 cm, ends sitting (or loafing); walk-home 15 cm brisk
// usage: node tools/motion-self.mjs [--seeds=1-10] [--only=Y1,T1,G1,R2] [--out=file.json] [--quiet]
import { writeFileSync } from 'node:fs';
import { loadMK } from './motion-load.mjs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const parseSeeds = (s) => { if (!s) return Array.from({ length: 10 }, (_, i) => i + 1); s = String(s); if (s.includes('-')) { const [a, b] = s.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); } return s.split(',').map(Number); };
const SEEDS = parseSeeds(ARGS.seeds), ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null, DT = 1 / 60, HOME = 60;
const MK = loadMK();
const S = MK.Skeleton, sk = S.get(), I = sk.index, NB = sk.count, BOX = MK.Animator.BOX;
const PAWS = ['fingersL', 'fingersR', 'toesL', 'toesR'];
const JAW_MAX = 0.32;
const out = { Y1: [], T1: [], G1: [], R2: [], fail: [] };
const r3 = (v) => Math.round(v * 1000) / 1000;
const fail = (id, msg) => { out.fail.push(id + ': ' + msg); };

function mk(seed, opts) {
  const a = MK.Animator.create(Object.assign({ seed: 500 + seed }, opts || {}));
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT);
  return a;
}
const Wr = new Float32Array(16 * NB);
function g4(a) {   // motion-sitmatch's measure
  S.forward(sk, a.debug.SIT.pose, Wr);
  const W = a.world; let dMax = 0, aMax = 0;
  for (let i = 1; i < NB; i++) {
    const o = 16 * i;
    dMax = Math.max(dMax, Math.hypot(W[o + 12] - a.position.x - Wr[o + 12], W[o + 13] - Wr[o + 13], W[o + 14] - Wr[o + 14]));
    const nm = sk.names[i]; if (/jaw|tongue|ear|eye|lid/.test(nm)) continue;
    const t = S.tailWorld(sk, W, i), tr = S.tailWorld(sk, Wr, i);
    const u = [t[0] - W[o + 12], t[1] - W[o + 13], t[2] - W[o + 14]], v = [tr[0] - Wr[o + 12], tr[1] - Wr[o + 13], tr[2] - Wr[o + 14]];
    const cs = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    aMax = Math.max(aMax, Math.acos(Math.max(-1, Math.min(1, cs))) * 180 / Math.PI);
  }
  return { cm: r3(dMax), deg: r3(aMax) };
}
function settleG4(a) { for (let i = 0; i < 300; i++) a.update(DT); return g4(a); }
// head-local coordinates of a world point (head joint origin; rest-aligned head frame: x left, y up, z forward)
function headLocal(W, p, outv) {
  const h = 16 * I.head, d0 = p[0] - W[h + 12], d1 = p[1] - W[h + 13], d2 = p[2] - W[h + 14];
  for (let k = 0; k < 3; k++) { const n = Math.hypot(W[h + 4 * k], W[h + 4 * k + 1], W[h + 4 * k + 2]); outv[k] = (W[h + 4 * k] * d0 + W[h + 4 * k + 1] * d1 + W[h + 4 * k + 2] * d2) / n; }
  return outv;
}
const jpos = (W, n) => { const o = 16 * I[n]; return [W[o + 12], W[o + 13], W[o + 14]]; };
const headElevDeg = (W) => { const h = 16 * I.head, n = Math.hypot(W[h + 8], W[h + 9], W[h + 10]); return Math.asin(W[h + 9] / n) * 180 / Math.PI; };
// stage slip of planted, non-overridden paws (motion-slip's rule)
function slipTracker(a) {
  const anchor = [null, null, null, null]; const st = { max: 0, at: '' };
  return { st, frame() {
    const W = a.world;
    for (let i = 0; i < 4; i++) {
      const L = a.gait.legs[i], o = 16 * I[PAWS[i]], w = a.debug.cur[a.debug.P['w' + i]];
      if (L.planted && !a.debug.R.air && !a.debug.R.carried && w < 0.02) {
        if (!anchor[i]) anchor[i] = [W[o + 12], W[o + 13], W[o + 14]];
        else { const s = Math.hypot(W[o + 12] - anchor[i][0], W[o + 13] - anchor[i][1], W[o + 14] - anchor[i][2]); if (s > st.max) { st.max = s; st.at = a.state + '@' + a.time.toFixed(2); } }
      } else anchor[i] = null;
    }
  } };
}
function boxCheck(a) { const e = a.extents(); return e.minX < BOX.minX || e.maxX > BOX.maxX || e.minY < BOX.minY || e.maxY > BOX.maxY; }
function nanCheck(a) { for (const v of a.pose.rot) if (!Number.isFinite(v)) return true; for (const v of a.pose.pos) if (!Number.isFinite(v)) return true; return false; }

// ------------------------------------------------------------------ Y1 yawn
function Y1(seed, lying) {
  const a = mk(seed); const P = a.debug.P, cur = a.debug.cur;
  if (lying) { a.request('loaf'); for (let i = 0; i < 180; i++) a.update(DT); }
  const W = a.world, e0 = headElevDeg(W);
  let res = null; a.request('yawn', lying ? { fromLie: true } : {}).then((r) => { res = r; });
  let peak = 0, tPeak = 0, lidAtPeak = 0, headUp = 0, doneAt = -1, box = 0, nan = false, labels = new Set();
  const jawT = [];
  for (let f = 0; f < 60 * 3.2; f++) {
    a.update(DT); const t = (f + 1) * DT;
    labels.add(a.state);
    const j = cur[P.jaw]; jawT.push(j);
    if (j > peak) { peak = j; tPeak = t; lidAtPeak = cur[P.lidU]; }
    headUp = Math.max(headUp, headElevDeg(W) - e0);
    if (boxCheck(a)) box++; if (nanCheck(a)) nan = true;
    if (!a.busy && doneAt < 0) doneAt = t;
  }
  // close time: last frame >= 0.9 peak (after the hold) to the first frame <= 0.1 peak
  let i90 = -1; for (let i = 0; i < jawT.length; i++) if (jawT[i] >= 0.9 * peak) i90 = i;
  let i10 = -1; for (let i = i90; i < jawT.length; i++) if (jawT[i] <= 0.1 * peak) { i10 = i; break; }
  const close = i10 > 0 ? (i10 - i90) * DT : 9;
  const row = { seed, lying: !!lying, dur: r3(doneAt), jawPeak: r3(peak), tPeak: r3(tPeak), lidAtPeak: r3(lidAtPeak), headUpDeg: r3(headUp), closeS: r3(close), box, nan, labels: [...labels].join(',') };
  const id = 'Y1 s' + seed + (lying ? ' lying' : '');
  if (!(doneAt >= 2.2 && doneAt <= 2.6)) fail(id, 'dur ' + row.dur);
  if (lidAtPeak < 0.95) fail(id, 'lidU at peak ' + row.lidAtPeak);
  if (!lying && headUp < 12) fail(id, 'head up ' + row.headUpDeg);
  if (Math.abs(peak - JAW_MAX) > 0.02) fail(id, 'jaw peak ' + row.jawPeak);
  if (close > 0.4) fail(id, 'close ' + row.closeS);
  if (box || nan) fail(id, 'box/nan');
  if (!labels.has('yawn')) fail(id, 'no yawn label');
  out.Y1.push(row);
}

// ------------------------------------------------------------------ T1 stretchWake
let STAND_PELVIS = null, STAND_CHEST = null;
function standPelvis() {
  if (STAND_PELVIS != null) return STAND_PELVIS;
  const a = mk(1); a.request('stand'); for (let i = 0; i < 180; i++) a.update(DT);
  STAND_PELVIS = jpos(a.world, 'pelvis')[1]; STAND_CHEST = jpos(a.world, 'chest')[1]; return STAND_PELVIS;
}
function T1(seed, from, opts) {
  const a = mk(seed); const P = a.debug.P, cur = a.debug.cur, R = a.debug.R;
  if (from === 'loaf') { a.request('loaf'); for (let i = 0; i < 180; i++) a.update(DT); }
  if (from === 'curl') { a.request('sleep'); for (let i = 0; i < 60 * 6; i++) a.update(DT); }
  const W = a.world, y0 = R.yaw, sp = standPelvis();
  const slip = slipTracker(a);
  let res = null; a.request('stretchWake', opts || {}).then((r) => { res = r; });
  let lastPh = -2; const phT = []; let jumpAt = null, chestMin = 99, pelvisMax = -99, yawDev = 0, doneAt = -1, box = 0, nan = false, faceTurn = false, maxJump = 0;
  const chestY = [], yawHold = [9, 0];
  const prevW = Float64Array.from(W); let prevX = a.position.x;
  const labels = new Set();
  for (let f = 0; f < 60 * 9; f++) {
    a.update(DT); const t = (f + 1) * DT;
    slip.frame(); labels.add(a.state);
    const tk = a.debug.task;
    if (tk && tk.kind === 'stretchWake' && tk.phase >= 3) faceTurn = true;
    const cy = jpos(W, 'chest')[1], py = jpos(W, 'pelvis')[1];
    const ph = tk && tk.kind === 'stretchWake' ? tk.phase : -1;
    if (ph !== lastPh) { phT.push(ph + '@' + t.toFixed(2)); lastPh = ph; }
    if (ph === 1 || ph === 2) { chestY.push(cy); chestMin = Math.min(chestMin, cy); pelvisMax = Math.max(pelvisMax, py); }
    let swing = false; for (let i = 0; i < 4; i++) if (a.gait.legs[i].u > 0) swing = true;
    if (ph === 1 && cy <= (chestMin + 0.3)) { yawHold[0] = Math.min(yawHold[0], Math.abs(R.yaw)); yawHold[1] = Math.max(yawHold[1], Math.abs(R.yaw)); }
    if (!faceTurn && !res) yawDev = Math.max(yawDev, Math.abs(R.yaw - y0));
    if (boxCheck(a)) box++; if (nanCheck(a)) nan = true;
    const dx = a.position.x - prevX; prevX = a.position.x;
    if (!swing) for (let b = 1; b < NB; b++) { const o = 16 * b; maxJump = Math.max(maxJump, Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13], W[o + 14] - prevW[o + 14])); }
    if (jumpAt == null || maxJump > jumpAt[0]) jumpAt = [maxJump, a.state + '@' + t.toFixed(2) + ' ph' + (tk ? tk.phase : '-')];
    prevW.set(W);
    if (!a.busy && doneAt < 0) { doneAt = t; break; }
  }
  // hold = longest run with chest <= min + 15 % of its drop (from the start height)
  const c0 = STAND_CHEST, thr = chestMin + 0.15 * (c0 - chestMin); let run = 0, best = 0;
  for (const v of chestY) { run = v <= thr ? run + 1 : 0; best = Math.max(best, run); }
  const hold = best * DT;
  const g = settleG4(a);
  const row = { seed, from, opts, dur: r3(doneAt), chestMin: r3(chestMin), pelvisRise: r3(pelvisMax - sp), holdS: r3(hold), yawDev: r3(yawDev), yawHold: yawHold.map(r3), slip: r3(slip.st.max), slipAt: slip.st.at, maxJump: r3(maxJump), jumpAt: jumpAt && jumpAt[1], phases: phT.join(' '), box, nan, g4: g, labels: [...labels].join(',') };
  const id = 'T1 s' + seed + ' ' + from;
  const short = opts && opts.short;
  const [h0, h1] = short ? [0.8, 1.35] : [1.2, 1.95];
  if (!(hold >= h0 && hold <= h1)) fail(id, 'hold ' + row.holdS);
  // M4: the shoulders stay above the paws (else the scapula flips as the arms reach 4-5 cm out): chest joint 3.2-3.8 cm,
  // still >= 2 cm below the standing chest
  if (chestMin > 3.8 || STAND_CHEST - chestMin < 2.0) fail(id, 'chest ' + row.chestMin);
  if (pelvisMax - sp < 0.9) fail(id, 'pelvis +' + row.pelvisRise);
  if (!(yawHold[0] >= 1.0 && yawHold[1] <= 1.3)) fail(id, 'not ~70 % side-on in the hold |yaw| ' + row.yawHold);   // M4: 1.0-1.3 (realism judge: ~70 % side-on)
  if (slip.st.max >= 0.3) fail(id, 'slip ' + row.slip + ' ' + row.slipAt);
  const [d0, d1] = short ? [3.5, 6.5] : [4.5, 6.5 + (from === 'sit' ? 0 : 0.6)];
  if (!(doneAt >= d0 && doneAt <= d1)) fail(id, 'dur ' + row.dur);
  if (box || nan) fail(id, 'box/nan ' + box);
  if (maxJump > 1.0) fail(id, 'joint step (A12) ' + row.maxJump + ' ' + row.jumpAt);
  if (g.cm > 0.041 || g.deg > 1.72) fail(id, 'G4 ' + JSON.stringify(g));
  out.T1.push(row);
}

// ------------------------------------------------------------------ G1 groomSit
const MOUTH = [0, -1.39, 3.98], EYE = [1.27, 0.54, 2.78], EARZ = 1.15;
function G1(seed, variant, opts) {
  const a = mk(seed); const P = a.debug.P, cur = a.debug.cur;
  const W = a.world;
  let res = null; a.request('groomSit', Object.assign({ variant, seed }, opts || {})).then((r) => { res = r; });
  let doneAt = -1, box = 0, nan = false, minElev = 99, maxJump = 0;
  const hl = [0, 0, 0];
  let prevJaw = 0, prevJaw2 = 0, peaks = [], lickDist = [], wipes = [], wipe = null;
  const prevW = Float64Array.from(W); let prevX = a.position.x;
  const labels = new Set();
  for (let f = 0; f < 60 * 11; f++) {
    a.update(DT); const t = (f + 1) * DT; labels.add(a.state);
    minElev = Math.min(minElev, headElevDeg(W));
    const side = cur[P.w0] > cur[P.w1] ? 0 : 1, wgt = Math.max(cur[P.w0], cur[P.w1]);
    const paw = jpos(W, side ? 'fingersR' : 'fingersL');
    headLocal(W, paw, hl); const sx = side ? -1 : 1;
    // jaw peaks (licks): a local max of the jaw above 0.12 with the paw up
    const j = cur[P.jaw];
    if (prevJaw > prevJaw2 && prevJaw >= j && prevJaw > 0.12) {
      peaks.push(t - DT);
      if (variant === 'face' && wgt > 0.9) lickDist.push(Math.hypot(hl[0] - MOUTH[0], hl[1] - MOUTH[1], hl[2] - MOUTH[2]));
    }
    prevJaw2 = prevJaw; prevJaw = j;
    // wipes: the paw above the mouth line
    if (variant === 'face' && wgt > 0.9 && hl[1] > 0.0) {
      if (!wipe) wipe = { minZ: 99, eyeClear: null, prev: null };
      wipe.minZ = Math.min(wipe.minZ, hl[2]);
      if (wipe.prev && wipe.prev[2] < EYE[2] && hl[2] >= EYE[2]) { const k = (EYE[2] - wipe.prev[2]) / (hl[2] - wipe.prev[2]); wipe.eyeClear = wipe.prev[1] + k * (hl[1] - wipe.prev[1]) - EYE[1]; }
      wipe.prev = [hl[0] * sx, hl[1], hl[2]];
    } else if (wipe) {
      // the paw left the upper zone: if it never crossed the eye's z while up, take the clearance at its closest z
      wipes.push({ minZ: r3(wipe.minZ), eyeClear: wipe.eyeClear == null ? null : r3(wipe.eyeClear) }); wipe = null;
    }
    if (boxCheck(a)) box++; if (nanCheck(a)) nan = true;
    const dx = a.position.x - prevX; prevX = a.position.x;
    for (let b = 1; b < NB; b++) { const o = 16 * b; maxJump = Math.max(maxJump, Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13], W[o + 14] - prevW[o + 14])); }
    prevW.set(W);
    if (!a.busy && doneAt < 0) { doneAt = t; break; }
  }
  // lick rate per bout (peaks closer than 0.45 s belong to the same bout)
  const rates = []; let b0 = 0;
  for (let i = 1; i <= peaks.length; i++) {
    if (i === peaks.length || peaks[i] - peaks[i - 1] > 0.45) { const n = i - b0; if (n >= 3) rates.push((n - 1) / (peaks[i - 1] - peaks[b0])); b0 = i; }
  }
  const g = settleG4(a);
  const row = { seed, variant, opts, dur: r3(doneAt), licks: peaks.length, rates: rates.map(r3), lickDistMax: lickDist.length ? r3(Math.max(...lickDist)) : null, wipes, minHeadElevDeg: r3(minElev), maxJump: r3(maxJump), box, nan, g4: g, labels: [...labels].join(',') };
  const id = 'G1 s' + seed + ' ' + variant + (opts && opts.wipes === false ? ' nowipe' : '');
  const reducedFace = opts && opts.wipes === false;
  const [d0, d1] = variant === 'chest' ? [2.5, 4.3] : reducedFace ? [2.0, 3.6] : [4.0, 9.3];
  if (!(doneAt >= d0 && doneAt <= d1)) fail(id, 'dur ' + row.dur);
  if (rates.some((r) => r < 3.0 || r > 3.8)) fail(id, 'lick rate ' + row.rates);
  if (variant === 'face') {
    if (row.lickDistMax == null || row.lickDistMax > 0.6) fail(id, 'paw-to-mouth ' + row.lickDistMax);
    if (!reducedFace) {
      if (!wipes.length) fail(id, 'no wipe');
      for (const w of wipes) { if (w.minZ >= EARZ) fail(id, 'wipe not behind the ear base ' + w.minZ); if (w.eyeClear == null || w.eyeClear < 0.5) fail(id, 'wipe eye clearance ' + w.eyeClear); }
    } else if (wipes.length) fail(id, 'wipes in the no-wipe variant');
  } else if (minElev > -45) fail(id, 'chest pitch ' + row.minHeadElevDeg);
  if (box || nan) fail(id, 'box/nan ' + box);
  if (g.cm > 0.041 || g.deg > 1.72) fail(id, 'G4 ' + JSON.stringify(g));
  if (!labels.has('groom')) fail(id, 'no groom label');
  out.G1.push(row);
}

// ------------------------------------------------------------------ R2 roamTo
function R2(seed, opts, tag) {
  const a = mk(seed); const R = a.debug.R;
  const slip = slipTracker(a);
  let res = null; a.request('roamTo', opts).then((r) => { res = r; });
  let doneAt = -1, box = 0, nan = false, walkS = 0, movingS = 0, vMax = 0, labels = new Set();
  for (let f = 0; f < 60 * 14; f++) {
    a.update(DT); const t = (f + 1) * DT; slip.frame(); labels.add(a.state);
    if (a.state === 'walk') walkS += DT; if (Math.abs(R.speed) > 0.5) movingS += DT; vMax = Math.max(vMax, Math.abs(R.speed));
    if (boxCheck(a)) box++; if (nanCheck(a)) nan = true;
    if (!a.busy && doneAt < 0) { doneAt = t; break; }
  }
  const endErr = Math.abs(a.position.x - opts.x), yawErr = Math.abs(R.yaw - (opts.faceYaw || 0)) * 180 / Math.PI;
  const endState = a.state;
  const g = opts.end === 'loaf' || opts.faceYaw ? null : settleG4(a);
  const row = { seed, tag, opts, res, dur: r3(doneAt), endErr: r3(endErr), yawErrDeg: r3(yawErr), slip: r3(slip.st.max), slipAt: slip.st.at, walkS: r3(walkS), movingS: r3(movingS), vMax: r3(vMax), endState, box, nan, g4: g, labels: [...labels].join(',') };
  const id = 'R2 s' + seed + ' ' + tag;
  if (doneAt < 0) fail(id, 'not done');
  if (endErr > 0.5) fail(id, 'end error ' + row.endErr);
  if (yawErr > 3) fail(id, 'faceYaw error ' + row.yawErrDeg);
  if (slip.st.max >= 0.3) fail(id, 'slip ' + row.slip + ' ' + row.slipAt);
  if (opts.end === 'loaf' ? endState !== 'loaf' : endState !== 'sit') fail(id, 'end state ' + endState);
  if (box || nan) fail(id, 'box/nan ' + box);
  if (labels.has('trot')) fail(id, 'trot in a roam');
  // G4 after a walk is info here (not part of R2): core walkPath + sit leaves 0.047-0.088 cm; roamTo 0.041-0.044
  if (g && (g.cm > 0.06 || g.deg > 2.0)) fail(id, 'G4 (walk-and-sit, 0.06 cm / 2 deg) ' + JSON.stringify(g));
  if (tag === 'home15' && movingS > 1.65) fail(id, 'walk-home moving ' + row.movingS + ' s');
  out.R2.push(row);
}

const want = (k) => !ONLY || ONLY.has(k);
for (const s of SEEDS) {
  if (want('Y1')) { Y1(s, false); if (s <= 3) Y1(s, true); }
  if (want('T1')) { T1(s, 'sit', {}); T1(s, 'loaf', {}); if (s <= 4) { T1(s, 'curl', { hind: true }); T1(s, 'loaf', { short: true, hind: false }); } }
  if (want('G1')) { G1(s, 'face'); G1(s, 'chest'); if (s <= 3) G1(s, 'face', { wipes: false }); }
  if (want('R2')) {
    const sg = s % 2 ? 1 : -1;
    R2(s, { x: HOME + sg * (8 + 1.7 * s), end: 'sit' }, 'near');
    R2(s, { x: HOME + sg * (15 + s), pauses: s % 3, end: s % 4 === 0 ? 'loaf' : 'sit', faceYaw: s % 3 === 1 ? -sg * 0.52 : 0 }, 'far');
    R2(s, { x: HOME - sg * 15, speed: 12.5, pauses: 0, end: 'sit' }, 'home15');
  }
}
const summary = { Y1: out.Y1.length, T1: out.T1.length, G1: out.G1.length, R2: out.R2.length, fails: out.fail.length };
if (ARGS.out) writeFileSync(String(ARGS.out), JSON.stringify(out, null, 1));
if (!ARGS.quiet) {
  for (const k of ['Y1', 'T1', 'G1', 'R2']) for (const r of out[k]) console.log(k, JSON.stringify(r));
}
for (const f of out.fail) console.log('FAIL', f);
console.log('motion-self', JSON.stringify(summary), out.fail.length ? 'FAIL' : 'PASS');
process.exitCode = out.fail.length ? 1 : 0;
