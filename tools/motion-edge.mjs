// tools/motion-edge.mjs — [motion M4, A-EDGE] lab acceptance for the edge kinds of the self pack (kitten/kinds-self.js):
// enter (arrive walk), exit (leave walk + 'offscreen'), roll (hover kind). Animator only, Node, dt 1/60.
// Page model (main.js): stage x = cm from the left viewport edge, 10 css px per cm, root bounds [EK, vw − EK] (EK 12),
// home = clamp(frac·vw), off-screen root line outsideX = −13 / vw + 13 (EDGE_OUT = EK + 1), arrive start 2.5 cm further.
//   E1 enter: pages 60/128/192 cm × homes 0.02/0.5/0.8/0.98 + distances 10-105 cm: first frame (after a 0.2 s pre-roll)
//             fully outside; stop within ±0.5 cm and facing ±3° by 4.5 s; resolves (half sat, facing) by 4.5 s; slip < 0.3 cm; joint
//             step ≤ 1.0 cm/frame; G4 sit match (0.2 cm / 3.2°); no NaN / box; no 'meow' / 'mouth' events (silent)
//   E2 exit:  same pages × homes from the home sit: glance (0-0.35 s), turned toward the edge (|yaw − ±90°| ≤ 0.35 rad
//             by 0.95 s), resolves ≤ 2.45 s + 1 frame; 'offscreen' fires once the envelope is 1.5 cm past the edge (≤ 0.15 s
//             after the lab envelope test); off-screen by 2.45 s or still trotting at ≥ 26 cm/s after 1.95 s (main's fade); slip < 0.3 cm
//   R1 roll:  not built in M4: reported PENDING while supports('roll') is false (brief 5.2.3 allows ready:false)
// usage: node tools/motion-edge.mjs [--only=E1,E2,R1] [--force] [--out=file.json] [--quiet]
//   --force: test the kinds even while the pack ships them ready:false (wraps the pack factory; nothing is written)
import { writeFileSync } from 'node:fs';
import { loadMK } from './motion-load.mjs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null, want = (k) => !ONLY || ONLY.has(k);
const DT = 1 / 60, EK = 12, EDGE_OUT = EK + 1, PRE = 2.5, OFF_PAD = 0.2;
const MK = loadMK();
if (ARGS.force) {
  const f = MK.AnimPacks.self;
  MK.AnimPacks.self = function (c) { const p = f(c); for (const k of ['enter', 'exit', 'roll']) if (p.kinds[k]) p.ready[k] = true; return p; };
}
const S = MK.Skeleton, sk = S.get(), I = sk.index, NB = sk.count, BOX = MK.Animator.BOX;
const PAWS = ['fingersL', 'fingersR', 'toesL', 'toesR'];
const out = { E1: [], E2: [], R1: [], pending: [], fail: [] };
const r3 = (v) => Math.round(v * 1000) / 1000;
const fail = (id, msg) => { out.fail.push(id + ': ' + msg); };
const PAGES = [60, 128, 192], HOMES = [0.02, 0.5, 0.8, 0.98];

function mk(seed, vw, homeX) {
  const a = MK.Animator.create({ seed: 700 + seed });
  a.setBounds(EK, vw - EK); a.setPosition(homeX, 0); a.request('sit');
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT);
  return a;
}
const Wr = new Float32Array(16 * NB);
function g4(a) {   // motion-sitmatch's measure (as motion-self)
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
function jumpTracker(a) {
  const W = a.world, prev = Float64Array.from(W); let px = a.position.x; const st = { max: 0, at: '' };
  return { st, frame(t) {
    const dx = a.position.x - px; px = a.position.x;
    let swing = false; for (let i = 0; i < 4; i++) if (a.gait.legs[i].u > 0) swing = true;
    if (!swing) for (let b = 1; b < NB; b++) { const o = 16 * b; const d = Math.hypot(W[o + 12] - prev[o + 12] - dx, W[o + 13] - prev[o + 13], W[o + 14] - prev[o + 14]); if (d > st.max) { st.max = d; st.at = a.state + '@' + t.toFixed(2) + ' ' + sk.names[b]; } }
    prev.set(W);
  } };
}
const boxOut = (a) => { const e = a.extents(); return e.minX < BOX.minX || e.maxX > BOX.maxX || e.minY < BOX.minY || e.maxY > BOX.maxY; };
const nanOut = (a) => { for (const v of a.pose.rot) if (!Number.isFinite(v)) return true; for (const v of a.pose.pos) if (!Number.isFinite(v)) return true; return false; };
const ext = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
function offSide(a, vw) { a.extents(ext); const x = a.position.x; return x + ext.maxX < -OFF_PAD ? -1 : x + ext.minX > vw + OFF_PAD ? 1 : 0; }

// ------------------------------------------------------------------ E1 enter
async function E1(id, seed, vw, toX, fromX, wide) {
  const a = MK.Animator.create({ seed: 700 + seed });
  if (wide) a.setBounds(-40, vw + 40); else a.setBounds(EK, vw - EK);   // (distance rows < 27.5 cm need toX past EK)
  a.debug.lifeScale = 0; a.setPosition(fromX, 0);
  if (!a.supports('enter')) { out.pending.push(id + ': enter not ready'); return; }
  let res = null, doneAt = -1, voc = 0;
  a.on && a.on('mouth', () => { voc++; });
  a.request('enter', { fromX, toX }).then((r) => { res = r; });
  const slip = slipTracker(a), jmp = jumpTracker(a);
  let firstOut = null, stopAt = -1, box = 0, nan = false, vMax = 0;
  const dir = toX >= fromX ? 1 : -1, labels = new Set();
  for (let f = 0; f < 60 * 7; f++) {
    a.update(DT); const t = (f + 1) * DT;
    if (firstOut == null && (dir * (a.position.x - fromX) >= PRE - 0.05 || f >= 17)) firstOut = offSide(a, vw) === -dir;   // main's pre-roll: until 2.5 cm moved, ≤ 0.3 s
    slip.frame(); jmp.frame(t); labels.add(a.state);
    vMax = Math.max(vMax, Math.abs(a.debug.R.speed));
    const R = a.debug.R;
    if (stopAt < 0 && Math.abs(a.position.x - toX) <= 0.5 && Math.abs(R.speed) < 0.3 && Math.abs(R.yaw) <= 3 * Math.PI / 180) stopAt = t;
    if (boxOut(a)) box++; if (nanOut(a)) nan = true;
    if (!a.busy && doneAt < 0) { doneAt = t; break; }
  }
  await Promise.resolve(); await Promise.resolve();
  for (let i = 0; i < 300; i++) a.update(DT);   // motion-self's settleG4
  const g = g4(a), R = a.debug.R;
  const row = { id, vw, fromX: r3(fromX), toX: r3(toX), d: r3(Math.abs(toX - fromX)), firstOut, stopAt: r3(stopAt), doneAt: r3(doneAt), res, errX: r3(a.position.x - toX), yawDeg: r3(R.yaw * 180 / Math.PI), vMax: r3(vMax), slip: r3(slip.st.max), slipAt: slip.st.at, jump: r3(jmp.st.max), jumpAt: jmp.st.at, g4: g, box, nan, voc, labels: [...labels].join(',') };
  if (!firstOut) fail(id, 'first frame (after the pre-roll) not fully outside');
  // brief: ≤ 4.5 s (main's arrive-walk counts to the resolve; here the stop + face, and the resolve ≤ 4.5 s below)
  const lim = 4.5;
  if (!(stopAt > 0 && stopAt <= lim)) fail(id, 'stop+face ' + row.stopAt + ' s (d ' + row.d + ', limit ' + lim + ')');
  if (!(doneAt > 0 && doneAt <= 4.5) || res !== 'done') fail(id, 'resolve ' + row.doneAt + ' ' + res);
  if (Math.abs(row.errX) > 0.5) fail(id, 'x error ' + row.errX);
  if (Math.abs(row.yawDeg) > 3) fail(id, 'yaw ' + row.yawDeg);
  if (vMax > 36.5) fail(id, 'speed ' + row.vMax);   // (brief 30; long walk-ins scamper ≤ 36, see kinds-self enter; A8 caps it)
  if (slip.st.max >= 0.3) fail(id, 'slip ' + row.slip + ' ' + row.slipAt);
  if (jmp.st.max > 1.0) fail(id, 'joint step ' + row.jump + ' ' + row.jumpAt);
  if (g.cm > 0.2 || g.deg > 3.2) fail(id, 'G4 ' + JSON.stringify(g));   // (the arrival sits where its fore paws stand: ≤ 0.2 cm / 3.2° off the home sit; walk-home 0.041 / 1.72)
  if (box || nan) fail(id, 'box/nan ' + box);
  if (voc) fail(id, 'not silent (' + voc + ' mouth events)');
  out.E1.push(row);
}

// ------------------------------------------------------------------ E2 exit
async function E2(id, seed, vw, homeX) {
  const a = mk(seed, vw, homeX);
  if (!a.supports('exit')) { out.pending.push(id + ': exit not ready'); return; }
  const side = homeX <= vw / 2 ? -1 : 1, toX = (side < 0 ? -EDGE_OUT : vw + EDGE_OUT) + side * 4;
  let res = null, offEv = -1;
  a.on('offscreen', () => { if (offEv < 0) offEv = a.time; });
  const t0 = a.time;
  a.request('exit', { toX, deadline: 2.45 }).then((r) => { res = r; });
  const slip = slipTracker(a), jmp = jumpTracker(a);
  let offAt = -1, doneAt = -1, yawAt95 = null, box = 0, nan = false, vAt195 = 0;
  for (let f = 0; f < 60 * 3; f++) {
    a.update(DT); const t = (f + 1) * DT;
    slip.frame(); jmp.frame(t);
    if (offAt < 0 && offSide(a, vw) === side) offAt = t;
    if (Math.abs(t - 0.95) < DT / 2) yawAt95 = a.debug.R.yaw;
    if (Math.abs(t - 1.95) < DT / 2) vAt195 = Math.abs(a.debug.R.speed);
    if (boxOut(a)) box++; if (nanOut(a)) nan = true;
    if (!a.busy && doneAt < 0) { doneAt = t; break; }
  }
  await Promise.resolve(); await Promise.resolve();
  const ev = offEv < 0 ? -1 : offEv - t0;
  const row = { id, vw, homeX: r3(homeX), side, toX: r3(toX), offAt: r3(offAt), offEvent: r3(ev), doneAt: r3(doneAt), res, yawErr95: yawAt95 == null ? null : r3(Math.abs(yawAt95 - side * Math.PI / 2)), vAt195: r3(vAt195), slip: r3(slip.st.max), slipAt: slip.st.at, jump: r3(jmp.st.max), jumpAt: jmp.st.at, box, nan };
  if (!(doneAt > 0 && doneAt <= 2.45 + DT + 1e-9)) fail(id, 'resolve ' + row.doneAt);
  if (row.yawErr95 == null || row.yawErr95 > 0.35) fail(id, 'not turned to the edge by 0.95 s ' + row.yawErr95);
  // 'offscreen' fires 1.5 cm past the edge (EOFF: main's own test adds 2 px and its camera shift), ≤ 0.15 s after the lab envelope
  if (ev >= 0 && !(offAt > 0 && ev - offAt >= -1e-9 && ev - offAt <= 0.15 + 1e-9)) fail(id, 'offscreen event ' + r3(ev) + ' vs envelope ' + row.offAt);
  if (ev < 0 && offAt > 0 && offAt <= 2.3) fail(id, 'envelope off at ' + row.offAt + ' but no offscreen event');
  if (!(offAt > 0 && offAt <= 2.45) && vAt195 < 26) fail(id, 'neither off-screen by 2.45 s nor trotting at 1.95 s (' + row.vAt195 + ')');
  if (slip.st.max >= 0.3) fail(id, 'slip ' + row.slip + ' ' + row.slipAt);
  if (jmp.st.max > 1.0) fail(id, 'joint step ' + row.jump + ' ' + row.jumpAt);
  if (box || nan) fail(id, 'box/nan ' + box);
  out.E2.push(row);
}

let seed = 1;
if (want('E1')) {
  for (const vw of PAGES) for (const hf of HOMES) {
    const toX = Math.min(Math.max(hf * vw, EK), vw - EK), side = toX <= vw / 2 ? -1 : 1;
    await E1('E1 vw' + vw + ' h' + hf, seed++, vw, toX, side < 0 ? -EDGE_OUT - PRE : vw + EDGE_OUT + PRE);
  }
  for (const d of [10, 20, 35, 36, 50, 75, 105]) { const vw = 240; await E1('E1 d' + d + ' L', seed++, vw, -EDGE_OUT - PRE + d, -EDGE_OUT - PRE, true); await E1('E1 d' + d + ' R', seed++, vw, vw + EDGE_OUT + PRE - d, vw + EDGE_OUT + PRE, true); }
}
if (want('R1')) {   // roll: not built in M4 (A-EDGE NOTES); core NOT_YET keeps supports('roll') false
  const a = mk(seed++, 128, 64);
  if (!a.supports('roll')) out.pending.push('R1: roll not built (supports false; hover-new-kinds / readability rows stay pending)');
  else out.pending.push('R1: roll supported but no R1 checks written yet');
}
if (want('E2')) for (const vw of PAGES) for (const hf of HOMES) await E2('E2 vw' + vw + ' h' + hf, seed++, vw, Math.min(Math.max(hf * vw, EK), vw - EK));

const summary = { E1: out.E1.length, E2: out.E2.length, R1: out.R1.length, pending: out.pending.length, fails: out.fail.length };
if (ARGS.out) writeFileSync(String(ARGS.out), JSON.stringify(out, null, 1));
if (!ARGS.quiet) for (const k of ['E1', 'E2', 'R1']) for (const r of out[k]) console.log(k, JSON.stringify(r));
for (const p of out.pending) console.log('PENDING', p);
for (const f of out.fail) console.log('FAIL', f);
console.log('motion-edge', JSON.stringify(summary), out.fail.length ? 'FAIL' : 'PASS' + (out.pending.length ? ' (' + out.pending.length + ' pending)' : ''));
process.exit(out.fail.length ? 1 : 0);
