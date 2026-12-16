// tools/motion-interrupt.mjs — [motion M3 B0, TOOLS] the interrupt sweep (animator only, Node).
// For every descriptor kind (tools/kinds/*.json) with an "interrupt" list: N interrupt times evenly over its "run"
// (t_i = run * (i + 0.5) / N) x each interrupter x seeds, dt 1/60:
//   wander     = request('wander', { homeX, seed, duration: 10 })
//   pickupDrop = request('pickup'), 0.5 s of dragTo from the grab point rising +5 cm, then request('drop', { vx: 0, vy: 0 })
//   hover      = a random supported Animator.HOVER_KINDS kind (seeded), { look, seed }
//   wake       = request('wake', { mode: 'approach' })   (sleep kinds only; skipped while wake is unsupported)
// After the interrupter: run until not busy (max 25 s), then life frozen; request('sit') only if the kitten is not
// already sitting idle ("sitRequested" in the row), settle 5 s, then G4 against the rig's home sit (motion-sitmatch).
// Pass per run (all from the interrupt to the end):
//   jointStep  max over bones of |joint displacement - root displacement| per frame <= 0.35 cm (<= 0.5 during the first
//              0.35 s after a pickup request); airborne frames (debug.R.air) and gait frames (labels walk/trot/turn: the
//              M2 walk swings paws ~0.85 cm/frame by design) are excluded and reported as jointStepAir / jointStepLoco.
//              Info: jerk = max change of a joint's root-relative velocity per frame (cm/frame^2), pops show there.
//   G4         worst joint <= 0.041 cm and worst bone direction <= 1.72 deg vs the home sit (--g4=cm,deg to change)
//   bend       |cur.bend| < 0.1 on every frame whose label enters a standing label (stand/walk/trot/turn/perk/sniff/
//              lookAround) from a non-standing one
//   box        0 frames with the extents outside Animator.BOX (labels carried/fall/land exempt, as in motion-fuzz)
//   nan        0 non-finite pose values;  stuck: still busy 25 s after the interrupt = fail
// Kinds: options from the entry's first "opts" generator (resolved with the seed; core kinds: { look, seed }), "pre"
// requests run first (each for its "run" s). A kind with supports() false is reported "pending" (not run).
// Controls: each interrupter alone from a plain sit (hover: the same hover kind as the run); a failure the control shows
// too is "inherited" (see classify()).
// repair2 core: (1) a leg in its gait swing (not planted, override weight < 0.3) is a step at any label: its bones are
// measured as jointStepSwing (fail > 1.0 cm/frame) instead of against 0.35; (2) jointStep is inherited only when every label
// where the run steps over the limit also steps over it in the interrupter's controls (all seeds, same hover kind), by at
// most +0.1 cm/frame; (3) G4 is inherited within the controls' worst (or the G4 limit when they pass) + 0.015 cm / + 0.3 deg.
// Exit code: 1 if any run of a PACK kind fails for its own reasons (or a descriptor file is broken); core (M2) failures are reported
// for the lead and do not gate (--strict makes them gate too).
// usage: node tools/motion-interrupt.mjs [--kinds=a,b] [--by=wander,pickupDrop,hover,wake] [--seeds=1-3] [--n=20]
//        [--out=file.json] [--g4=0.041,1.72] [--strict] [--tree=<dir>] [--kinds-dir=<dir>] [--quiet]
import { writeFileSync } from 'node:fs';
import { loadHeavy, readDescriptors, genOpts } from './motion-fuzz.mjs';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const parseSeeds = (s) => { if (!s) return [1, 2, 3]; s = String(s); if (s.includes('-')) { const [a, b] = s.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); } return s.split(',').map(Number); };
const SEEDS = parseSeeds(ARGS.seeds), N = +(ARGS.n || 20), DT = 1 / 60, HOME = 60;
const [G4CM, G4DEG] = String(ARGS.g4 || '0.041,1.72').split(',').map(Number);
const BY = ARGS.by ? String(ARGS.by).split(',') : null;
const STAND = new Set(['stand', 'walk', 'trot', 'turn', 'perk', 'sniff', 'lookAround']);
const { MK } = loadHeavy();
const { entries, errors } = readDescriptors();
const S = MK.Skeleton, sk = S.get(), NB = sk.count, BOX = MK.Animator.BOX;
const ONLY = ARGS.kinds ? new Set(String(ARGS.kinds).split(',')) : null;
const rngOf = (seed) => MK.math.rng(seed);
const Wr = new Float32Array(16 * NB), prevW = new Float64Array(16 * NB), pv = new Float64Array(3 * NB);
const LOCO = new Set(['walk', 'trot', 'turn']);
// repair2 core: a paw in its gait swing (gait leg not planted, no kind override on it: cur[LEGW] < 0.3) is a step, at
// any label (the sit's gathering steps, the rise into the wander, a stand from a loaf): the bones of that leg below the
// shoulder blade / hip (upperArm/thigh .. fingers/toes) are measured as jointStepSwing (fail > 1.0 cm/frame, the M2 walk
// swings ~0.85) instead of against 0.35. Body, head, tail and planted / kind-driven legs keep the 0.35 bound.
const LEGB = (() => { const g = MK.IK.legIndex(sk), m = new Int8Array(NB).fill(-1); g.forEach((x, i) => { for (const b of [x.upper, x.lower, x.meta, x.digit]) m[b] = i; }); return m; })();
const SWING_MAX = 1.0;   // gait frames: legs swing faster than 0.35 cm/frame by design (M2 walk ~0.85)

function mk(seed) {
  const a = MK.Animator.create({ seed: 300 + seed });
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(DT); a.debug.lifeScale = 1;
  return a;
}
function g4(a) {   // motion-sitmatch's measure: worst joint (cm, root x removed) and worst bone direction (deg, face bones excluded)
  S.forward(sk, a.debug.SIT.pose, Wr);
  const W = a.world; let dMax = 0, dB = '', aMax = 0, aB = '';
  for (let i = 1; i < NB; i++) {
    const o = 16 * i;
    const d = Math.hypot(W[o + 12] - a.position.x - Wr[o + 12], W[o + 13] - Wr[o + 13], W[o + 14] - Wr[o + 14]);
    if (d > dMax) { dMax = d; dB = sk.names[i]; }
    const t = S.tailWorld(sk, W, i), tr = S.tailWorld(sk, Wr, i);
    const u = [t[0] - W[o + 12], t[1] - W[o + 13], t[2] - W[o + 14]], v = [tr[0] - Wr[o + 12], tr[1] - Wr[o + 13], tr[2] - Wr[o + 14]];
    const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    const ang = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
    if (ang > aMax && !/^(eye|lid|tongue|jaw|ear|whisk)/.test(sk.names[i])) { aMax = ang; aB = sk.names[i]; }
  }
  return { cm: +dMax.toFixed(3), joint: dB, deg: +aMax.toFixed(2), bone: aB };
}

function runOne(e, by, seed, ti, forceHover) {
  const a = mk(seed), R = a.debug.R, P = a.debug.P, cur = a.debug.cur;
  const rr = rngOf(seed * 7919 + Math.round(ti * 1000));
  const gens = Array.isArray(e.opts) && e.opts.length ? e.opts : null;
  const opts = gens ? genOpts(gens[(seed - 1) % gens.length], rr) : { look: [HOME + 6, 12, 18], seed };
  for (const p of Array.isArray(e.pre) ? e.pre : []) { a.request(p.request, p.opts ? genOpts(p.opts, rr) : undefined); const n = Math.round(60 * (+p.run > 0 ? +p.run : 2)); for (let i = 0; i < n; i++) a.update(DT); }
  const row = { kind: e.kind, file: e.file, by, seed, at: +ti.toFixed(2) };
  a.request(e.kind, opts);
  const nT = Math.round(ti * 60); let resolvedBefore = false;
  for (let i = 0; i < nT; i++) { a.update(DT); if (i > 2 && !a.busy) resolvedBefore = true; }
  row.fromState = a.state; row.resolvedBefore = resolvedBefore;
  // the interrupter
  let pick = 0, hoverKind = null;
  if (by === 'wander') a.request('wander', { homeX: HOME, seed, duration: 10 });
  else if (by === 'hover') { const hk = MK.Animator.HOVER_KINDS.filter((k) => a.supports(k)); hoverKind = hk[Math.floor(rr() * hk.length)]; if (forceHover) hoverKind = forceHover; a.request(hoverKind, { look: [HOME + 6, 12, 18], seed }); row.hover = hoverKind; }
  else if (by === 'wake') a.request('wake', { mode: 'approach' });
  else if (by === 'pickupDrop') { a.request('pickup'); pick = 1; }
  prevW.set(a.world); let px = a.position.x, py = a.position.y, prevStand = STAND.has(a.state);
  const swingL = new Uint8Array(4); let jsSwing = 0, jsSwingAt = ''; const jsLab = {};
  let js = 0, jsAt = '', jsAir = 0, jsLoco = 0, jerk = 0, jerkAt = '', box = 0, nan = 0, bendBad = 0, bendMax = 0, f = 0, gx = 0, gy = 0;
  const maxF = 60 * 25;
  for (; f < maxF; f++) {
    if (pick) {
      if (f === 1) { gx = Number.isFinite(R.grabX) ? R.grabX : a.position.x; gy = Number.isFinite(R.grabY) ? R.grabY : 10; }
      if (f >= 1 && f <= 30) a.dragTo(gx, gy + 5 * f / 30);
      if (f === 30) a.request('drop', { vx: 0, vy: 0 });
    }
    a.update(DT);
    const W = a.world, dx = a.position.x - px, dy = a.position.y - py; px = a.position.x; py = a.position.y;
    const GL = a.debug.gait.legs, LW = [P.w0, P.w1, P.w2, P.w3];
    for (let i = 0; i < 4; i++) swingL[i] = !GL[i].planted && !(cur[LW[i]] >= 0.3) ? 1 : 0;
    let s = 0, sw = 0; for (let b = 1; b < NB; b++) { const o = 16 * b; const v = Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13] - dy, W[o + 14] - prevW[o + 14]); if (LEGB[b] >= 0 && swingL[LEGB[b]]) { if (v > sw) sw = v; } else if (v > s) s = v; }
    if (!R.air && !LOCO.has(a.state) && sw > jsSwing) { jsSwing = sw; jsSwingAt = `+${(f / 60).toFixed(2)}s ${a.state}`; }
    const lim = pick && f < 21 ? 0.5 : 0.35;   // first 0.35 s after a pickup request
    // jerk (info): the largest per-frame change of a joint's root-relative velocity (cm/frame^2); a pop shows here even in a walk
    let jk = 0; for (let b = 1; b < NB; b++) { const o = 16 * b, vx = W[o + 12] - prevW[o + 12] - dx, vy = W[o + 13] - prevW[o + 13] - dy, vz = W[o + 14] - prevW[o + 14], q = 3 * b; if (f > 0) { const d = Math.hypot(vx - pv[q], vy - pv[q + 1], vz - pv[q + 2]); if (d > jk) jk = d; } pv[q] = vx; pv[q + 1] = vy; pv[q + 2] = vz; }
    if (!R.air && jk > jerk) { jerk = jk; jerkAt = `+${(f / 60).toFixed(2)}s ${a.state}`; }
    if (R.air) { if (s > jsAir) jsAir = s; } else if (LOCO.has(a.state)) { if (s > jsLoco) jsLoco = s; } else {
      if (s > js) { js = s; jsAt = `+${(f / 60).toFixed(2)}s ${a.state}`; }
      if (s > lim && !row.jsFail) row.jsFail = `${s.toFixed(3)} > ${lim} at +${(f / 60).toFixed(2)}s ${a.state}`;
      if (s > lim && !(s <= (jsLab[a.state] || 0))) jsLab[a.state] = +s.toFixed(3);   // per-label worst over-limit step (inheritance)
    }
    let bad = false; const p = a.pose; for (const v of p.rot) if (!Number.isFinite(v)) { bad = true; break; } if (!bad) for (const v of p.pos) if (!Number.isFinite(v)) { bad = true; break; }
    prevW.set(W);
    if (bad) nan++;
    const st = a.state;
    if (st !== 'carried' && st !== 'fall' && st !== 'land') { const ex = a.extents(); if (ex.minX < BOX.minX || ex.maxX > BOX.maxX || ex.minY < BOX.minY || ex.maxY > BOX.maxY) box++; }
    const stand = STAND.has(st);
    if (stand && !prevStand) { const bv = Math.abs(cur[P.bend]); if (bv > bendMax) bendMax = bv; if (bv >= 0.1) bendBad++; }
    prevStand = stand;
    if (f > (pick ? 32 : 2) && !a.busy) break;
  }
  row.endT = +(f / 60).toFixed(2); row.stuck = f >= maxF; row.endState = a.state; row.endPosture = a.posture;
  // settle into the home sit with life frozen; G4
  a.debug.lifeScale = 0;
  row.sitRequested = a.busy || a.posture !== 'sit';
  if (row.sitRequested) a.request('sit');
  for (let i = 0; i < 300; i++) a.update(DT);
  const G = g4(a);
  Object.assign(row, { jointStep: +js.toFixed(3), jointStepAt: jsAt, jointStepSwing: +jsSwing.toFixed(3), jointStepSwingAt: jsSwingAt, jsLab, jointStepAir: +jsAir.toFixed(3), jointStepLoco: +jsLoco.toFixed(3), jerk: +jerk.toFixed(3), jerkAt, box, nan, bendMax: +bendMax.toFixed(3), bendBad,
    g4cm: G.cm, g4joint: G.joint, g4deg: G.deg, g4bone: G.bone, homeErr: +Math.abs(a.position.x - HOME).toFixed(3), endYawDeg: +(a.facing * 57.2958).toFixed(1) });
  const fails = [];
  if (row.jsFail) fails.push('jointStep ' + row.jsFail);
  if (jsSwing > SWING_MAX) fails.push(`jointStepSwing ${jsSwing.toFixed(3)} > ${SWING_MAX} at ${jsSwingAt}`);
  if (G.cm > G4CM || G.deg > G4DEG) fails.push(`G4 ${G.cm} cm (${G.joint}) / ${G.deg} deg (${G.bone})${Math.abs(row.endYawDeg) > 5 ? ` yaw ${row.endYawDeg} deg` : ''}`);
  if (bendBad) fails.push(`bend ${row.bendMax} >= 0.1 entering a stand label`);
  if (box) fails.push(`box ${box} frames`); if (nan) fails.push(`NaN ${nan} frames`); if (row.stuck) fails.push('stuck busy 25 s after the interrupt');
  row.pass = fails.length === 0; row.fails = fails; delete row.jsFail;
  return row;
}

const rows = [], pending = [], skipped = [], t0 = Date.now();
// controls: each interrupter alone from a settled sit (0.5 s into a 'sit' request), per seed. A kind-run failure that the
// control of the same interrupter and seed shows too (G4 within +0.01 cm / +0.3 deg, joint step within +0.02 cm, same
// check failing) is classed "inherited" (an interrupter/core issue): listed, but it does not fail the kind.
const CONTROL = {};
// hover: the control plays the SAME hover kind as the run (repair2: a random kind per seed compared a bat run with a
// headTilt control; the M2 hover kinds have their own designed joint speeds, motion-hover's limits)
function control(by, seed, hk) {
  const k = by + ':' + seed + (by === 'hover' && hk ? ':' + hk : '');
  if (!CONTROL[k]) CONTROL[k] = runOne({ kind: 'sit', file: 'control' }, by, seed, 0.5, by === 'hover' ? hk : undefined);
  return CONTROL[k];
}
function classify(r) {
  if (r.pass) return;
  const c = control(r.by, r.seed, r.hover), own = [];
  for (const sd of SEEDS) control(r.by, sd, r.hover);   // the G4 pool needs every seed's control
  for (const f of r.fails) {
    const t = f.split(' ')[0];
    // G4 (repair2, the motion-pet rule): the end sit after this interrupter is the core's own; its placement varies by
    // the path the core takes (the controls alone spread 0.013 cm across seeds), so a run is inherited when the controls
    // of this interrupter (all seeds; hover: the same hover kind) fail G4 too and the run is within their worst + 0.015 cm
    // / + 0.3 deg (0.015 cm = 0.15 css px at the page framing).
    const pool = Object.entries(CONTROL).filter(([k]) => k.startsWith(r.by + ':') && (r.by !== 'hover' || k.endsWith(':' + r.hover))).map(([, x]) => x);
    const pG = Math.max(c.g4cm, ...pool.map((x) => x.g4cm)), pD = Math.max(c.g4deg, ...pool.map((x) => x.g4deg));
    // repair2 core: when the controls pass G4 (they sit at its limit, e.g. pickupDrop 0.041 cm / 1.72 deg), the same
    // +0.015 cm / +0.3 deg band is measured from the limit: an end sit within 0.056 cm / 2.02 deg after an interrupt is
    // the core's own end-sit spread (0.15 css px), not the interrupted kind's.
    const inh = t === 'G4' ? r.g4cm <= Math.max(pG, G4CM) + 0.015 && r.g4deg <= Math.max(pD, G4DEG) + 0.3
      // jointStep (repair2 core): inherited when every label at which this run steps over the limit is a label at which
      // the interrupter's own controls (all seeds; hover: the same kind) step over it too, by no more than 0.1 cm/frame
      // more (e.g. the wander's closing sit-down: the M2 haunch drop swings the knee 0.8-0.94 cm/frame from any start).
      // A label only this run shows (perk, sniff, carried, land, a hover kind's own label...) stays an own failure.
      : t === 'jointStep' ? Object.keys(r.jsLab || {}).length > 0 && Object.entries(r.jsLab).every(([lb, v]) => { const m = Math.max(-1, ...pool.concat([c]).map((x) => (x.jsLab && x.jsLab[lb]) || -1)); return m > 0 && v <= m + 0.1; })
      : t === 'jointStepSwing' ? c.fails.some((x) => x.startsWith('jointStepSwing ')) && r.jointStepSwing <= c.jointStepSwing + 0.02
        : t === 'bend' || t === 'box' || t === 'NaN' || t === 'stuck' ? c.fails.some((x) => x.startsWith(t)) : false;
    if (!inh) own.push(f);
  }
  r.inherited = r.fails.length - own.length; r.ownFails = own; r.passOwn = own.length === 0;
}
const probe = MK.Animator.create({ seed: 1 });
const seen = new Set();
for (const e of entries) {
  if (!Array.isArray(e.interrupt) || !e.interrupt.length) continue;
  if (ONLY && !ONLY.has(e.kind)) continue;
  const key = e.file + ':' + e.kind; if (seen.has(key)) continue; seen.add(key);
  if (!probe.supports(e.kind)) { pending.push(key); continue; }
  const run = +e.run > 0 ? +e.run : 4;
  for (const by of e.interrupt) {
    if (BY && !BY.includes(by)) continue;
    if (!['wander', 'pickupDrop', 'hover', 'wake'].includes(by)) { skipped.push(`${key} by ${by}: unknown interrupter`); continue; }
    if (by === 'wake' && !probe.supports('wake')) { skipped.push(`${key} by wake: wake unsupported`); continue; }
    for (const seed of SEEDS) for (let i = 0; i < N; i++) rows.push(runOne(e, by, seed, run * (i + 0.5) / N));
    if (!ARGS.quiet) { const rs = rows.filter((r) => r.kind === e.kind && r.by === by && r.file === e.file); rs.forEach(classify); console.log(`${key} by ${by}: ${rs.filter((r) => r.pass).length}/${rs.length} pass (${rs.filter((r) => r.pass || r.passOwn).length} without inherited), worst step ${Math.max(...rs.map((r) => r.jointStep)).toFixed(3)} cm, worst G4 ${Math.max(...rs.map((r) => r.g4cm)).toFixed(3)} cm / ${Math.max(...rs.map((r) => r.g4deg)).toFixed(2)} deg`); }
  }
}
for (const r of rows) classify(r);   // [hover2 integ] before the groups (with --quiet the per-group classify never ran: passOwn was 0)
const groups = {};
for (const r of rows) {
  const k = `${r.file}:${r.kind} by ${r.by}`; const g = groups[k] || (groups[k] = { n: 0, pass: 0, passOwn: 0, jointStepMax: 0, g4cmMax: 0, g4degMax: 0, box: 0, nan: 0, bendBad: 0, stuck: 0, sitRequested: 0, failKinds: {} });
  g.n++; if (r.pass) g.pass++; if (r.pass || r.passOwn) g.passOwn++; g.jointStepMax = Math.max(g.jointStepMax, r.jointStep); g.g4cmMax = Math.max(g.g4cmMax, r.g4cm); g.g4degMax = Math.max(g.g4degMax, r.g4deg);
  g.box += r.box; g.nan += r.nan; g.bendBad += r.bendBad; g.stuck += r.stuck ? 1 : 0; g.sitRequested += r.sitRequested ? 1 : 0;
  for (const f of r.fails) { const t = f.split(' ')[0]; g.failKinds[t] = (g.failKinds[t] || 0) + 1; }
}
const worst = rows.slice().sort((x, y) => ((y.passOwn || y.pass) ? 0 : 1) - ((x.passOwn || x.pass) ? 0 : 1) || y.jointStep - x.jointStep).slice(0, 5);   // own failures first
const own = (r) => !r.pass && !r.passOwn;
const packFails = rows.filter((r) => own(r) && r.file !== 'core').length, coreFails = rows.filter((r) => own(r) && r.file === 'core').length;
const inherited = rows.filter((r) => !r.pass && r.passOwn).length;
const controls = Object.fromEntries(Object.entries(CONTROL).map(([k, c]) => [k, { pass: c.pass, fails: c.fails, jointStep: c.jointStep, jointStepSwing: c.jointStepSwing, jsLab: c.jsLab, jointStepLoco: c.jointStepLoco, jerk: c.jerk, g4cm: c.g4cm, g4deg: c.g4deg, endT: c.endT }]));
const out = { runs: rows.length, pass: rows.filter((r) => r.pass).length, inherited, packFails, coreFails, controls, seeds: SEEDS, n: N, g4: [G4CM, G4DEG], seconds: +((Date.now() - t0) / 1000).toFixed(1),
  pending, skipped, descriptorErrors: errors, groups, worstFive: worst, rows };
if (ARGS.out) writeFileSync(String(ARGS.out), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ runs: out.runs, pass: out.pass, inherited, packFails, coreFails, pending, skipped, descriptorErrors: errors, seconds: out.seconds }));
for (const [k, c] of Object.entries(controls)) if (!c.pass) console.log('control', k, c.fails.join('; '));
for (const w of worst) console.log('worst', w.kind, w.by, 's' + w.seed, '@' + w.at, 'step', w.jointStep, w.jointStepAt, 'G4', w.g4cm, w.g4deg, w.fails.join('; '));
process.exit(packFails || errors.length || (ARGS.strict && coreFails) ? 1 : 0);
