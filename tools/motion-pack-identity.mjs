// tools/motion-pack-identity.mjs — [motion, SEAM B0] proves the M2 kinds are bit-identical across the pack seam.
// usage: node tools/motion-pack-identity.mjs --record [--out=file]   (writes the reference from the current code)
//        node tools/motion-pack-identity.mjs [--ref=file] [--quiet]   (compares; exit 1 on any strict mismatch)
// Pose hash = sha1 over `cur` (all params) + every bone world matrix, each value rounded to 1e-6, every 10th frame
// (dt 1/60). Cases: sit 5 s; wander × 3 seeds; every supported hover kind × 2 seeds; pet (setPetting on the sit,
// purr on/off with the default purrOffDelay). Label sequences are hashed separately (reported as `labels`).
// `carry` (pickup, dragTo at 60 Hz, drop) is informational: B0 rebuilds dragTo, so it reports the max |Δcur|.
import { loadMK } from './motion-load.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const HERE = path.dirname(new URL(import.meta.url).pathname);
const REF = ARGS.ref || ARGS.out || path.join(HERE, 'motion-pack-identity.ref.json');
const DT = 1 / 60, HOME = 60;
const MK = loadMK();
const HOVER = MK.Animator.HOVER_KINDS.filter((k) => MK.Animator.create({ seed: 1 }).supports(k));

function mk(seed) {
  const a = MK.Animator.create({ seed });
  a.setBounds(13, 120); a.setPosition(HOME, 0); a.request('sit');
  return a;
}
function runCase(a, frames, onFrame) {
  const h = createHash('sha1'), hl = createHash('sha1');
  const cur = a.debug.cur, W = a.world;
  let last = '', trace = [];
  for (let f = 0; f < frames; f++) {
    if (onFrame) onFrame(f, a);
    a.update(DT);
    if (a.state !== last) { last = a.state; hl.update(f + ':' + last + ';'); }
    if (f % 10 === 0) {
      let s = '';
      for (let i = 0; i < cur.length; i++) s += Math.round(cur[i] * 1e6) + ',';
      for (let i = 0; i < W.length; i++) s += Math.round(W[i] * 1e6) + ',';
      h.update(s);
      trace.push(Array.from(cur));
    }
  }
  return { hash: h.digest('hex'), labels: hl.digest('hex'), trace };
}

const cases = [];
cases.push(['sit', () => runCase(mk(7), 300)]);
for (const s of [1, 2, 3]) cases.push(['wander/' + s, () => { const a = mk(100 + s); for (let i = 0; i < 60; i++) a.update(DT); a.request('wander', { homeX: HOME, seed: s, duration: 10, lookAt: [HOME + 6, 14, 18] }); return runCase(a, 60 * 16); }]);
for (const k of HOVER) for (const s of [1, 2]) cases.push(['hover/' + k + '/' + s, () => { const a = mk(200 + s); for (let i = 0; i < 120; i++) a.update(DT); a.request(k, { look: [HOME + 6, 12, 18], seed: s }); return runCase(a, 60 * 7); }]);
cases.push(['pet', () => { const a = mk(31); for (let i = 0; i < 60; i++) a.update(DT); return runCase(a, 60 * 8, (f, b) => { if (f === 30) b.setPetting(0.8); if (f === 300) b.setPetting(0); }); }]);
const INFO = { carry: () => { const a = mk(41); for (let i = 0; i < 60; i++) a.update(DT); a.request('pickup'); let gx = HOME, gy = 20;
  return runCase(a, 60 * 4, (f, b) => { if (f < 120) { gx = HOME + (f < 6 ? f * (10 / 6) : 10); gy = 20 + Math.min(f, 30) * 0.2; b.dragTo(gx, gy); } else if (f === 120) b.request('drop', { vx: 0, vy: 0 }); }); } };

const out = { cases: {}, info: {} };
for (const [name, fn] of cases) { const r = fn(); out.cases[name] = { hash: r.hash, labels: r.labels }; }
const infoTraces = {};
for (const [name, fn] of Object.entries(INFO)) { const r = fn(); out.info[name] = { hash: r.hash, labels: r.labels }; infoTraces[name] = r.trace; }

if (ARGS.record) {
  out.recorded = new Date().toISOString(); out.hover = HOVER;
  out.infoTraces = infoTraces;
  writeFileSync(REF, JSON.stringify(out));
  console.log(`recorded ${Object.keys(out.cases).length} cases (+${Object.keys(out.info).length} info) → ${REF}`);
  process.exit(0);
}
if (!existsSync(REF)) { console.error('no reference: run with --record on the pre-seam code first'); process.exit(2); }
const ref = JSON.parse(readFileSync(REF, 'utf8'));
let fail = 0;
// INTEG M3: changes the lead accepted (brief §4.10/§6.1 "unless the lead accepts a listed change"). 'pet': A-PET's pack
// replaces the core pet block (petReplace), so its pose and labels are meant to differ; reported, never gating.
const ACCEPTED = new Set(['pet']);
// M4 (brief §3.13, a listed change): A-PLAY's pounceInPlace v2 replaces the M2 hover kind once the play pack claims
// it (pack 'play' in debug.kinds); with the core's M2 version still in charge the cases must stay identical
{ const k = (MK.Animator.create({ seed: 1 }).debug.kinds || []).find((q) => q.name === 'pounceInPlace');
  if (k && k.pack === 'play') for (const n of Object.keys(ref.cases)) if (n.startsWith('hover/pounceInPlace/')) ACCEPTED.add(n); }
for (const name of Object.keys(ref.cases)) {
  const a = ref.cases[name], b = out.cases[name];
  const ok = b && a.hash === b.hash, okL = b && a.labels === b.labels;
  if (ACCEPTED.has(name) && (!ok || !okL)) { console.log(`ACCEPTED-DIFF  ${name}${ok ? '' : '  pose'}${okL ? '' : '  labels'}`); continue; }
  if (!ok || !okL) fail++;
  if (!ARGS.quiet || !ok || !okL) console.log(`${ok && okL ? 'SAME' : 'DIFF'}  ${name}${ok ? '' : '  pose'}${okL ? '' : '  labels'}`);
}
for (const name of Object.keys(ref.info || {})) {
  const a = ref.infoTraces[name], b = infoTraces[name];
  let d = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) for (let j = 0; j < a[i].length; j++) d = Math.max(d, Math.abs(a[i][j] - b[i][j]));
  console.log(`info  ${name}: pose ${ref.info[name].hash === out.info[name].hash ? 'same' : 'differs'}, labels ${ref.info[name].labels === out.info[name].labels ? 'same' : 'differ'}, max |Δcur| ${d.toExponential(2)}`);
}
{ const acc = [...ACCEPTED].filter((n) => out.cases[n] && (ref.cases[n].hash !== out.cases[n].hash || ref.cases[n].labels !== out.cases[n].labels)).length;
  console.log(`${Object.keys(ref.cases).length - fail - acc}/${Object.keys(ref.cases).length} identical${acc ? ` (+${acc} accepted change)` : ''}${fail ? ' — FAIL' : ''}`); }
const seamFail = ARGS['no-seam'] ? 0 : seamChecks();
process.exit(fail || seamFail ? 1 : 0);

// ------------------------------------------------------------------ seam unit checks (SEAM B0 steps 2-6)
function seamChecks() {
  let bad = 0;
  const ok = (cond, msg) => { if (!cond) bad++; if (!ARGS.quiet || !cond) console.log(`${cond ? 'ok  ' : 'FAIL'}  seam: ${msg}`); };
  const fresh = () => loadMK();
  // loader: a throwing pack is skipped; refused / allowed overrides; first pack wins; ready gates supports(); hooks run
  {
    const M = fresh();
    const calls = { pet: 0, carried: 0, fall: 0, land: 0, life: 0, label: 0 };
    let ctxSeen = null;
    M.AnimPacks = {
      rest: () => { throw new Error('boom'); },
      self: (c) => { ctxSeen = c; return { kinds: { sit: { flags: { override: true }, step: () => true }, sleep: { flags: { override: true, label: 'zz' }, step: () => false }, probeA: { flags: { label: (t) => 'pa' + (t.t > 0.5 ? '2' : '1') }, step: (t) => t.t > 1 }, probeB: { step: () => false } }, ready: { sleep: true, probeA: true }, hooks: { life() { calls.life++; }, label(st) { calls.label++; return st; } } }; },
      pet: () => ({ kinds: { probeA: { flags: { label: 'other' }, step: () => true }, meow: { flags: { override: true }, step: () => true } }, ready: { probeA: true }, hooks: { pet() { calls.pet++; }, carried() { calls.carried++; }, fall() { calls.fall++; }, land(i) { calls.land++; return i; } } }),
    };
    const a = M.Animator.create({ seed: 3 }); a.setBounds(13, 120); a.setPosition(60, 0);
    const kinds = a.debug.kinds, by = Object.fromEntries(kinds.map((k) => [k.name, k]));
    ok(ctxSeen && Object.isFrozen(ctxSeen), 'ctx is frozen');
    ok(!by.boom && by.sit.pack === 'core', 'throwing pack skipped; sit override refused (not OVERRIDABLE)');
    ok(by.sleep.pack === 'self' && a.supports('sleep'), 'sleep override (ready) replaces core');
    ok(by.meow.pack === 'core' && by.meow.override === 'pet' && a.supports('meow'), 'meow override not ready → core kept');
    ok(by.probeA.pack === 'self' && a.supports('probeA'), 'first pack wins (probeA)');
    ok(by.probeB.pack === 'self' && !a.supports('probeB'), 'ready false → supports() false');
    ok(!a.supports('wiggle') && !a.supports('crouchThenStand') && a.supports('dance'), 'NOT_YET / internal kinds unsupported, core hover kinds supported');
    a.request('probeA'); a.update(1 / 60); const l1 = a.state; for (let i = 0; i < 40; i++) a.update(1 / 60);
    ok(l1 === 'pa1' && a.state === 'pa2', `function label (${l1}, ${a.state})`);
    a.request('sleep'); a.update(1 / 60);
    ok(a.state === 'zz', 'pack label on an override');
    a.setPetting(1, { part: 'head', x: 60, y: 8, z: 2 }); for (let i = 0; i < 60; i++) a.update(1 / 60); a.setPetting(0);
    a.request('pickup'); ok(a.state === 'carried', 'carried from the pickup request on'); for (let i = 0; i < 30; i++) { a.dragTo(60, 30); a.update(1 / 60); }
    a.request('drop', { vx: 0, vy: 0 }); for (let i = 0; i < 90; i++) a.update(1 / 60);
    ok(calls.life > 100 && calls.label > 100 && calls.pet > 50 && calls.carried > 20 && calls.fall > 3 && calls.land === 1, 'hooks called ' + JSON.stringify(calls));
    const reqs = a.debug.requests;
    ok(reqs.length === 4 && reqs[0].kind === 'probeA' && reqs[3].kind === 'drop', 'debug.requests ring');
    M.AnimPacks = {};
  }
  // replace flags + c setters + c.debug
  {
    const M = fresh();
    let C;
    M.AnimPacks = { carry: (c) => { C = c; c.debug('carry', () => ({ theta: 1 })); return { kinds: {}, hooks: { carriedReplace: true, petReplace: true } }; } };
    const a = M.Animator.create({ seed: 4 }); a.setBounds(13, 120); a.setPosition(60, 0); a.request('pickup');
    for (let i = 0; i < 6; i++) { a.dragTo(60 + (i + 1) * 10 / 6, 20); a.update(1 / 60); }
    ok(a.debug.R.swing === 0 && a.debug.carry.theta === 1, 'carriedReplace skips the built-in pendulum; c.debug registers anim.debug.carry');
    ok(C.debug('cur', () => 1) === false, 'c.debug cannot replace a core debug field');
    C.setHangLow(18); ok(a.hangLow === 18 && C.hangLow === 18, 'setHangLow / anim.hangLow');
    ok(C.pivot.vx > 80 && Math.abs(C.pivot.ax) <= 1500, `c.pivot derived (vx ${C.pivot.vx.toFixed(1)}, ax ${C.pivot.ax.toFixed(0)})`);
    C.boundsOverride = [-50, 200]; ok(C.boundsOverride[0] === -50, 'boundsOverride set'); C.boundsOverride = null;
  }
  // swing: 60 Hz vs 144 Hz peak (grab +10 cm in 0.1 s, dragTo once per frame)
  {
    const swingPeak = (hz) => {
      const a = fresh().Animator.create({ seed: 9 }); a.setBounds(13, 120); a.setPosition(60, 0); a.request('pickup');
      let pk = 0; const n = Math.round(hz * 1.5);
      for (let f = 0; f < n; f++) { const t = (f + 1) / hz; a.dragTo(60 + 10 * Math.min(1, t / 0.1), 20); a.update(1 / hz); pk = Math.max(pk, Math.abs(a.debug.R.swing)); }
      return pk;
    };
    const p60 = swingPeak(60), p144 = swingPeak(144), p30 = swingPeak(30);
    ok(Math.abs(p144 / p60 - 1) <= 0.1, `swing peak 144 Hz within 10 % of 60 Hz (${p60.toFixed(4)} vs ${p144.toFixed(4)} rad; 30 Hz ${p30.toFixed(4)})`);
  }
  // purr off delay (default 1.0, pet pack 0.65)
  {
    const offAfter = (delay) => {
      const M = fresh(); M.AnimPacks = delay != null ? { pet: (c) => { c.purrOffDelay = delay; return { kinds: {} }; } } : {};   // null = core default, no packs (INTEG M3: the real pet pack sets 0.65)
      const a = M.Animator.create({ seed: 5 }); a.setBounds(13, 120); a.setPosition(60, 0); a.request('sit');
      let tOff = -1; a.on('purr', (e) => { if (!e.on) tOff = a.time; });
      for (let i = 0; i < 60; i++) a.update(1 / 60); a.setPetting(1); for (let i = 0; i < 120; i++) a.update(1 / 60);
      const t0 = a.time; a.setPetting(0); for (let i = 0; i < 180; i++) a.update(1 / 60);
      return tOff - t0;
    };
    const d0 = offAfter(null), d1 = offAfter(0.65);
    ok(d0 >= 0.95 && d0 <= 1.05 && d1 >= 0.6 && d1 <= 0.7, `purr off after setPetting(0): default ${d0.toFixed(3)} s, 0.65 → ${d1.toFixed(3)} s`);
  }
  // vocalize: root path untouched during a wander, jaw ≥ 0.25 within 0.3 s, wake awake / sleep asleep, mouth payload
  {
    const wanderX = (voc) => {
      const a = mk(101); for (let i = 0; i < 60; i++) a.update(DT);
      a.request('wander', { homeX: HOME, seed: 2, duration: 10 });
      const xs = []; let jaw = 0, ev = null; a.on('mouth', (e) => { ev = { ...e }; });
      for (let f = 0; f < 600; f++) { if (voc && f === 120) a.vocalize('meow'); a.update(DT); xs.push(a.position.x); if (voc && f >= 120 && f < 138) jaw = Math.max(jaw, a.debug.cur[a.debug.P.jaw]); }
      return { xs, jaw, ev };
    };
    const A = wanderX(false), B = wanderX(true);
    let d = 0; for (let i = 0; i < A.xs.length; i++) d = Math.max(d, Math.abs(A.xs[i] - B.xs[i]));
    ok(d <= 1e-6, `vocalize during a wander leaves the root x trace (max Δ ${d.toExponential(1)})`);
    ok(B.jaw >= 0.25, `jaw ≥ 0.25 within 0.3 s (${B.jaw.toFixed(3)})`);
    ok(B.ev && B.ev.kind === 'meow' && B.ev.dur === 0.72 && B.ev.peakAt > 0 && B.ev.peakAt < 0.72, 'mouth { kind, dur, peakAt } ' + JSON.stringify(B.ev));
    for (const k of ['mew', 'trill']) { const a = mk(8); for (let i = 0; i < 60; i++) a.update(DT); let j = 0; a.vocalize(k); for (let i = 0; i < 18; i++) { a.update(DT); j = Math.max(j, a.debug.cur[a.debug.P.jaw]); } if (!ARGS.quiet) console.log(`      ${k}: jaw peak in 0.3 s ${j.toFixed(3)}`); }
    const M = fresh(); M.AnimPacks = { rest: () => ({ kinds: {}, hooks: { label: (st) => (forced || st) } }) }; let forced = '';
    const a = M.Animator.create({ seed: 6 }); a.setBounds(13, 120); a.setPosition(60, 0); a.request('sit'); for (let i = 0; i < 60; i++) a.update(DT);
    forced = 'sleep'; a.update(DT); const vS = a.vocalize('mew');
    forced = 'stir'; a.update(DT); const vT = a.vocalize('mew');
    forced = 'wake'; a.update(DT); const vW = a.vocalize('mew'); const vAgain = a.vocalize('mew');
    ok(!vS && !vT && vW && !vAgain, `vocalize false in sleep/stir, true in wake, false < 0.6 s after (${vS},${vT},${vW},${vAgain})`);
    const b = mk(12); b.request('pickup'); b.update(DT); const vC = b.vocalize('mew'); for (let i = 0; i < 30; i++) b.update(DT); const vC2 = b.vocalize('mew');
    ok(!vC && vC2, 'vocalize false in the first 0.35 s of a carry, true after');
  }
  // breath events: 32-36/min awake (sit), purring 30, hand stored
  {
    const a = mk(14); const ins = []; a.on('breath', (e) => { if (e.phase === 'in') ins.push([a.time, e.rate, e.dur]); });
    for (let i = 0; i < 60 * 30; i++) a.update(DT);
    const span = ins[ins.length - 1][0] - ins[1][0], perMin = (ins.length - 2) / span * 60;
    ok(perMin >= 32 && perMin <= 36 && Math.abs(ins[3][2] - 30 / 34) < 1e-9, `breath 'in' events ${perMin.toFixed(1)}/min awake (dur ${ins[3][2].toFixed(3)} s)`);
  }
  console.log(bad ? `seam: ${bad} FAIL` : 'seam: all ok');
  return bad;
}
