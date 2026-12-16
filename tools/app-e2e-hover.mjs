#!/usr/bin/env node
// tools/app-e2e-hover.mjs — continuous hover loop e2e scenarios (HOVER-DESIGN §3-5, lead decisions 2-5) in the real App
// on the App's manual clock (MK.debug.clock) with the synthetic pointer (MK.debug.hover / leave / click / press /
// release / stroke: the same input code paths as real pointers).
//
//   node tools/app-e2e-hover.mjs [--only=hover-loop,hover-page-play] [--seed=7] [--list]
//        standalone: demo/playground.html (file://, main world), one headless Chrome for Testing, a fresh page per
//        scenario; prints PASS/FAIL lines and writes artifacts/hover/loop/e2e-hover.json. Exit 1 on any FAIL.
//   node tools/e2e.mjs --mode=full --only=hover-loop,...
//        the same bodies registered into tools/e2e.mjs by registerHover() (full mode: the real extension on the e2e
//        test page, deterministic mount: MK.testHooks { manualClock, seed }).
//
// Scenarios: hover-loop (rest 3 min at home: gestures keep coming, no gap > 2.5 s, the bag rules hold),
// hover-loop-leave, hover-loop-pet, hover-loop-click, hover-loop-drag, hover-loop-reduced, hover-page-play (a roaming
// kitten: stops, faces the viewer, loops in place, walks on after the leave), hover-parked (it walks under a still
// pointer: no stop, no loop).
// [hover2] (POLISH-DESIGN §C5/§C6/§D4): hover-page-hello (pointer onto the walking kitten → it stops at once, first trick
// ≤ 2.0 s after the arrival; 3 arrivals), hover-page-cross (a pointer crossing the walking kitten: stop < 0.6 s, walks on,
// no sit, no loop), hover-loop-leave-fast (roll / loafPurr forced by hoverOrder, home and page: loop over ≤ 1.2 s after
// the pointer moved off, no trick after it). The bag audit checks recency per energy pool (lead decision 5).
// Standalone output: artifacts/hover2/loop/e2e-hover*.json.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// In-page kernel (globalThis.__hv), both worlds: the playground's main world and the extension's isolated world.
// run(sec, until) steps the clock frame by frame (render 'none'), yields to the microtask queue after every frame (the
// brain's promise continuations) and keeps a log: gestures [kind, start t, end t, root x, root z, yaw deg], beats,
// labels, behaviours, the loop flag, the root speed; until(H) stops it early.
export const HOVER_KERNEL = `(() => {
  const MK = MochiKitten, D = MK.debug, a = D.anim || D.animator;
  const H = globalThis.__hv = {};
  H.meta = MK.Brain.HOVER_META;
  H.reset = () => { H.g = []; H.pk = []; H.labels = []; H.behs = []; H.loopOff = []; H.maxIdle = 0; H.idle = -1; H.frames = 0; H.speed = []; H.phases = []; H.cam = [1e9, -1e9]; H.wsp = false; };
  H.reset();
  H.t = () => D.clock.t;
  H.R = () => (a.debug && a.debug.R) || { x: a.position.x, z: a.position.z || 0, yaw: 0, speed: 0 };
  H.hv = () => D.brain.info().hover;
  H.canvas = () => ({ x: D.overlay.left, y: D.overlay.top });
  H.bone = (n) => { const c = H.canvas(), q = D.view.project(D.view.boneWorld(n)); return { x: c.x + q[0], y: c.y + q[1] }; };
  H.chest = () => H.bone('chest');
  H.head = () => H.bone('head');
  H.pg = () => { try { return typeof D.page === 'function' ? D.page() : null; } catch (e) { return null; } };
  H.rest = () => { const c = H.chest(); D.hover(c.x, c.y); H.restAt = D.clock.t; return [c.x, c.y]; };
  H.off = () => { const c = H.chest(), vw = document.documentElement.clientWidth; const x = c.x > vw / 2 ? c.x - 420 : c.x + 420; D.hover(x, Math.max(40, c.y - 160)); H.offAt = D.clock.t; return [x, c.y - 160]; };
  H.frame = () => {
    D.clock.step(1 / 60, { render: 'none' });
    H.frames++;
    const t = D.clock.t, h = H.hv(), R = H.R(), lb = D.brain.label, bh = D.brain.behaviour;
    if (!H.labels.length || H.labels[H.labels.length - 1][0] !== lb) H.labels.push([lb, +t.toFixed(3)]);
    if (!H.behs.length || H.behs[H.behs.length - 1][0] !== bh) H.behs.push([bh, +t.toFixed(3)]);
    const last = H.g[H.g.length - 1];
    const act = h.loop && h.phase === 'gesture' ? h.action : null;
    if (act && (!last || last[2] !== null || last[0] !== act || h.n !== last[6])) {
      if (last && last[2] === null) last[2] = +t.toFixed(3);
      H.g.push([act, +t.toFixed(3), null, +R.x.toFixed(2), +(R.z || 0).toFixed(2), +((R.yaw || 0) * 57.2958).toFixed(1), h.n]);
      H.pk.push({ k: act, relax: h.pick ? h.pick.relax : null, pool: h.pick ? h.pick.pool : null, calm: !!h.calm });   // [hover2]
    } else if (!act && last && last[2] === null) last[2] = +t.toFixed(3);
    if (h.loop && !act) { if (H.idle < 0) H.idle = t; H.maxIdle = Math.max(H.maxIdle, t - H.idle); } else H.idle = -1;
    if (H.wsp) H.speed.push([+t.toFixed(3), +(Math.abs(R.speed || 0)).toFixed(2), +((R.yaw || 0) * 57.2958).toFixed(1)]);
    const P = H.pg();
    if (P) { const ph = P.phase == null ? '-' : String(P.phase); if (!H.phases.length || H.phases[H.phases.length - 1][0] !== ph) H.phases.push([ph, +t.toFixed(3)]); if (ph === 'play' && Number.isFinite(P.t)) { H.cam[0] = Math.min(H.cam[0], P.t); H.cam[1] = Math.max(H.cam[1], P.t); } }
  };
  H.run = async (sec, until) => {
    const n = Math.round(sec * 60);
    for (let i = 0; i < n; i++) { H.frame(); await null; await null; if (until && until(H)) return { hit: true, t: D.clock.t }; }
    return { hit: !until, t: D.clock.t };
  };
  H.home = () => H.run(25, () => D.brain.behaviour === 'home' && !a.busy && a.state === 'sit');
  H.sum = () => ({ t: +D.clock.t.toFixed(3), beh: D.brain.behaviour, label: D.brain.label, st: a.state, x: +H.R().x.toFixed(2), z: +(H.R().z || 0).toFixed(2),
    yaw: +((H.R().yaw || 0) * 57.2958).toFixed(1), loop: H.hv().loop, phase: H.hv().phase, n: H.hv().n, over: D.input.over, restX: D.brain.restX, page: H.pg() && H.pg().phase });
  H.supported = () => (MK.Animator.HOVER_KINDS || []).filter((k) => a.supports(k));
  return true;
})()`;

/** [hover2] recency per energy pool (lead decision 5): each pick vs the last w = clamp(ceil(0.6 m), 1, m - 2) picks of the
 *  pool it was drawn from (info().hover.pick.pool); bad = the brain said the rule held (relax < 2) but it did not */
export function poolAudit(picks, meta, sup) {
  let bad = 0, relaxed = 0, n = 0; const hist = [];
  for (const p of picks) {
    if (p.pool === 'calm' || p.pool === 'all') {
      const pool = p.pool === 'calm' ? sup.filter((k) => meta[k] && meta[k][0] === 'C') : sup;
      const m = pool.length, w = m >= 3 ? Math.max(1, Math.min(Math.ceil(0.6 * m), m - 2)) : Math.max(0, m - 1);
      const recent = []; for (let i = hist.length - 1; i >= 0 && recent.length < w; i--) if (pool.includes(hist[i])) recent.push(hist[i]);
      n++; if (recent.includes(p.k)) { if (p.relax >= 2) relaxed++; else bad++; }
    }
    hist.push(p.k);
  }
  return { n, bad, relaxed };
}
/** [hover2] visual families (lead decision 3): a paw-at-the-face trick never after one; ≥ 2 other tricks between up tricks */
export function visAudit(seq, meta) {
  let pawFace = 0, up = 0;
  const v = (k) => (meta[k] && meta[k][5]) | 0;
  for (let i = 1; i < seq.length; i++) {
    if ((v(seq[i]) & 1) && (v(seq[i - 1]) & 1)) pawFace++;
    if ((v(seq[i]) & 2) && ((v(seq[i - 1]) | (i >= 2 ? v(seq[i - 2]) : 0)) & 2)) up++;
  }
  return { pawFace, up };
}
/** rule audit of the gestures of one visit (meta: HOVER_META; n: supported kinds in the draw) */
export function audit(seq, meta, n) {
  const win = Math.min(Math.ceil(0.6 * n), n - 1);
  let rep = 0, fam = 0, three = 0, recent = 0;
  for (let i = 1; i < seq.length; i++) {
    const m = meta[seq[i]] || ['C', seq[i]], p = meta[seq[i - 1]] || ['C', seq[i - 1]];
    if (seq[i] === seq[i - 1]) rep++;
    if (m[1] === p[1]) fam++;
    if (i >= 2 && [seq[i], seq[i - 1], seq[i - 2]].every((k) => meta[k] && meta[k][0] === 'L')) three++;
    if (seq.slice(Math.max(0, i - win), i).includes(seq[i])) recent++;
  }
  return { rep, fam, three, recent, win };
}

// ------------------------------------------------------------------ scenario bodies: (E) with E.ev / E.check / E.note
const HV = 'globalThis.__hv';
const runE = (E, sec, until) => E.ev(`${HV}.run(${sec}, ${until ? `(H) => (${until})` : 'null'})`);
const gest = (E) => E.ev(`${HV}.g`);
const sum = (E) => E.ev(`${HV}.sum()`);

async function setup(E) {
  await E.ev(HOVER_KERNEL);
  const r = await E.ev(`${HV}.home()`);
  E.check(r.hit, 'the kitten sits at home (manual clock)', await sum(E));
  const meta = await E.ev(`${HV}.meta`);
  const sup = await E.ev(`${HV}.supported()`);
  E.note('supported', sup);
  return { meta, sup };
}

export const SCENARIOS = {
  'hover-loop': {
    title: 'Pointer rests 3 min on the kitten at home: gestures keep coming (no gap > 2.5 s), shuffle-bag / family / energy rules, calmer after 2 min',
    async run(E) {
      const { meta, sup } = await setup(E);
      const s0 = await sum(E);
      await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
      await runE(E, 180);
      const g = await gest(E), s1 = await sum(E), maxIdle = await E.ev(`${HV}.maxIdle`), behs = await E.ev(`${HV}.behs`), labels = await E.ev(`${HV}.labels`);
      const seq = g.map((x) => x[0]);
      E.note('gestures', seq.length); E.note('seq', seq.join(','));
      const t0 = await E.ev(`${HV}.restAt`);
      E.check(g.length && g[0][1] - t0 <= 0.6, 'the first gesture starts ≤ 0.6 s after the pointer comes to rest', g[0] && +(g[0][1] - t0).toFixed(3));
      E.check(seq.length >= 30 && s1.loop && s1.over, `gestures keep coming for 3 min (${seq.length} ≥ 30) and the loop still lives`, s1);
      E.check(maxIdle <= 2.5, `no gap over 2.5 s between gestures (longest ${maxIdle.toFixed(2)} s)`);
      E.check(behs.length === 1 || behs.slice(1).every((b) => b[0] === 'hover'), 'behaviour hover the whole time (no loaf, sleep, roam)', behs);
      E.check(labels.filter((l) => l[1] > t0 + 0.6).every((l) => /^hover-/.test(l[0])), 'labels hover-<kind> / hover-beat only', labels.filter((l) => !/^hover-/.test(l[0])).slice(0, 5));
      const A = audit(seq, meta, sup.length), PA = poolAudit(await E.ev(`${HV}.pk`), meta, sup), VA = visAudit(seq, meta);
      E.note('audit', { A, PA, VA });
      // [hover2] lead decision 5: recency per energy pool (was one window over all kinds); decision 3: visual families
      E.check(A.rep === 0 && A.fam === 0 && A.three === 0 && PA.bad === 0 && PA.relaxed === 0, 'bag rules: no immediate repeat, no family twice in a row, never 3 lively, a kind returns only after most of its pool', { A, PA });
      E.check(VA.pawFace === 0 && VA.up === 0, 'visual families: never two paw-at-the-face tricks in a row, ≥ 2 other tricks between up tricks', VA);
      // [hover2 fix] roll plays only on the page (at home its belly is below the viewport edge): the home pool is sup - roll
      const homeSup = sup.filter((k) => k !== 'roll'), distinct = new Set(seq).size;
      E.check(distinct === homeSup.length && !seq.includes('roll'), `every supported hover kind played (${distinct}/${homeSup.length}; roll page-only)`, homeSup.filter((k) => !seq.includes(k)));
      E.check(seq[0] === 'dance' || !sup.includes('dance'), 'the session\'s first gesture is the dance', seq[0]);
      const xs = g.map((x) => Math.abs(x[3] - s0.x));
      E.check(Math.max(...xs) <= 1.0, `every gesture starts at the home spot (max ${Math.max(...xs).toFixed(2)} cm off)`);
      const calmShare = (arr) => arr.filter((x) => meta[x[0]] && meta[x[0]][0] === 'C').length / Math.max(1, arr.length);
      const early = g.filter((x) => x[1] - t0 < 120), late = g.filter((x) => x[1] - t0 >= 120);
      E.note('calmShare', { early: +calmShare(early).toFixed(2), late: +calmShare(late).toFixed(2), nLate: late.length });
      E.check(late.length >= 5 && calmShare(late) >= calmShare(early) && (await E.ev(`${HV}.hv().calm`)), 'calmer phase after 2 min (calm share up, beats longer)');
    },
  },
  'hover-loop-leave': {
    title: 'Pointer leaves mid-gesture: no new gesture, the running one is wrapped up, sitting at home ≤ 2 s',
    async run(E) {
      await setup(E);
      const s0 = await sum(E);
      await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
      const r = await runE(E, 30, "H.hv().n >= 3 && H.hv().phase === 'gesture'");
      await runE(E, 0.4);
      const k = (await sum(E));
      E.note('atLeave', { action: (await E.ev(`${HV}.hv().action`)), yaw: k.yaw, st: k.st });
      await E.ev(`${HV}.off(); true`);
      const tl = await E.ev(`${HV}.offAt`);
      const nAt = (await gest(E)).length;
      const r2 = await runE(E, 4, "H.hv().loop === false && D.brain.behaviour === 'home'".replace('D.brain', 'MochiKitten.debug.brain'));
      const tHome = (await sum(E)).t - tl;
      E.check(r2.hit && tHome <= 1.2, `[hover2] the loop is over ${tHome.toFixed(2)} s after the pointer moved off (≤ 1.2 s incl. the 0.15 s leave grace)`, await E.ev(`${HV}.hv().wrapHow`));
      await runE(E, 4);
      const g = await gest(E), s1 = await sum(E);
      E.check(r.hit, 'a third gesture is running', k);
      const lim = Math.abs(k.yaw) <= 6 ? 1.3 : 2.8;   // facing: a quick sit (+0.15 s leave grace); turned away: its way back
      E.check(r2.hit && tHome <= lim, `home ${tHome.toFixed(2)} s after the pointer moved off (≤ ${lim} s incl. the 0.15 s leave grace; yaw ${k.yaw}°)`);
      E.check(g.length === nAt, 'no new gesture after the leave', g.slice(nAt));
      E.check(s1.st === 'sit' && Math.abs(s1.x - s0.x) <= 1.0 && Math.abs(s1.yaw) <= 3, 'sitting at the home spot, facing the viewer', s1);
      // a turned-away gesture (the stretch, sideways) left mid-way: it comes back to face the viewer at the home spot
      await runE(E, 3);
      await E.ev(`MochiKitten.debug.brain.request('hoverOrder', { kinds: ['stretch'] }); ${HV}.reset(); ${HV}.rest(); true`);
      const rs = await runE(E, 3, "H.hv().action === 'stretch'");
      await runE(E, 1.4);
      const ys = await sum(E);
      await E.ev(`${HV}.off(); true`);
      const tl2 = await E.ev(`${HV}.offAt`);
      const rh = await runE(E, 5, "!H.hv().loop && MochiKitten.debug.brain.behaviour === 'home'");
      const tH2 = (await sum(E)).t - tl2;
      await runE(E, 4);
      const s2 = await sum(E);
      E.note('stretchLeave', { yawAtLeave: ys.yaw, home: +tH2.toFixed(2), end: s2 });
      E.check(rs.hit && rh.hit && tH2 <= 1.2 && s2.st === 'sit' && Math.abs(s2.x - s0.x) <= 1.0 && Math.abs(s2.yaw) <= 3 && (await gest(E)).length === 1,
        `leave mid-stretch (yaw ${ys.yaw}°): loop over ${tH2.toFixed(2)} s later ([hover2] ≤ 1.2 s, was 2.8), then sitting at home facing the viewer, no new gesture`, s2);
    },
  },
  'hover-loop-pet': {
    title: 'Stroking mid-loop: pet wins at once; the pointer stays on the kitten → the loop resumes with a calm gesture',
    async run(E) {
      const { meta } = await setup(E);
      await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
      await runE(E, 30, "H.hv().n >= 2 && H.hv().phase === 'gesture'");
      await runE(E, 0.3);
      const nAt = (await gest(E)).length;
      const tS = (await sum(E)).t;
      await E.ev(`(() => { const h = ${HV}.head(); MochiKitten.debug.stroke({ x: h.x, y: h.y, amp: 22, period: 0.75, dur: 3 }); return true; })()`);
      const r = await runE(E, 3, "MochiKitten.debug.brain.behaviour === 'pet'");
      const tPet = (await sum(E)).t - tS;
      await runE(E, 3, "MochiKitten.debug.brain.behaviour !== 'pet'");
      const nPet = (await gest(E)).length;
      const tEnd = (await sum(E)).t;
      const r2 = await runE(E, 8, `${HV}.g.length > ${nPet}`);
      await runE(E, 15);
      const g = await gest(E), s1 = await sum(E);
      E.check(r.hit && tPet <= 1.5, `pet within ${tPet.toFixed(2)} s of the stroke start`);
      E.check(nPet <= nAt, 'no new gesture while petted', g.slice(nAt, nPet));
      const first = g[nPet];
      E.check(r2.hit && first && meta[first[0]][0] === 'C' && first[1] - tEnd >= 1.4, 'the loop resumes after the pet with a calm gesture (≥ 1.5 s beat)', first && { k: first[0], dt: +(first[1] - tEnd).toFixed(2) });
      E.check(g.length - nPet >= 3 && s1.loop, `and goes on (${g.length - nPet} gestures in 15 s)`, s1);
    },
  },
  'hover-loop-click': {
    title: 'Click mid-loop: the click wander starts at once, the loop ends, no gesture afterwards',
    async run(E) {
      await setup(E);
      await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
      await runE(E, 30, "H.hv().n >= 2 && H.hv().phase === 'gesture'");
      const nAt = (await gest(E)).length;
      const tc = (await sum(E)).t;
      await E.ev(`(() => { const c = ${HV}.chest(); MochiKitten.debug.click(c.x, c.y); return true; })()`);
      const r = await runE(E, 0.4, "MochiKitten.debug.brain.behaviour === 'wander'");
      const tw = (await sum(E)).t - tc;
      await runE(E, 14);
      const g = await gest(E), s1 = await sum(E);
      E.check(r.hit, `wander ${tw.toFixed(2)} s after the click (≤ 0.4 s)`);
      E.check(g.length === nAt && !s1.loop, 'the loop ended, no gesture afterwards (still pointer = disarmed)', { s1, more: g.slice(nAt) });
    },
  },
  'hover-loop-drag': {
    title: 'Drag mid-loop: carried at once, the loop ends; after the drop no gesture',
    async run(E) {
      await setup(E);
      await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
      await runE(E, 30, "H.hv().n >= 2 && H.hv().phase === 'beat'");
      const nAt = (await gest(E)).length;
      await E.ev(`(async () => { const D = MochiKitten.debug, c = ${HV}.chest(); D.press(c.x, c.y);
        for (let k = 1; k <= 24; k++) { D.hover(c.x - 4 * k, c.y - 6 * k); ${HV}.frame(); await null; await null; } return true; })()`);
      const mid = await sum(E);
      await E.ev(`(() => { const c = ${HV}.chest(); MochiKitten.debug.release(c.x, c.y); MochiKitten.debug.leave(); return true; })()`);
      const r = await runE(E, 15, "MochiKitten.debug.brain.behaviour === 'home' && MochiKitten.debug.anim.state === 'sit' && !MochiKitten.debug.anim.busy");
      await runE(E, 5);
      const g = await gest(E), s1 = await sum(E);
      E.check(mid.beh === 'carry' && !mid.loop, 'carried at once, the loop ended', mid);
      E.check(r.hit && g.length === nAt && !s1.loop, 'landed and home; no gesture after the drop', { s1, more: g.slice(nAt) });
    },
  },
  'hover-loop-reduced': {
    title: 'prefers-reduced-motion: the loop plays calm, reduced-ok gestures only, and goes on',
    reduced: true,
    async run(E) {
      const { meta, sup } = await setup(E);
      await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
      await runE(E, 60);
      const g = await gest(E), s1 = await sum(E);
      const seq = g.map((x) => x[0]);
      E.note('seq', seq.join(','));
      const okK = sup.filter((k) => meta[k] && meta[k][0] === 'C' && meta[k][3] === 1);
      E.check(seq.length >= 10 && s1.loop, `the loop goes on (${seq.length} gestures in 60 s)`);
      E.check(seq.every((k) => meta[k] && meta[k][0] === 'C' && meta[k][3] === 1), 'calm, reduced-ok kinds only', [...new Set(seq)]);
      const A = audit(seq, meta, okK.length);
      E.check(A.rep === 0 && A.fam === 0, 'no immediate repeat, no family twice in a row', A);
    },
  },
  'hover-page-play': {
    title: 'Roaming kitten + resting pointer: stops ≤ 0.5 s, faces the viewer, loops in place under the page camera; leave → walks on 1.5 s later',
    page: true,
    async run(E) {
      await setup(E);
      const ok = await E.ev("MochiKitten.debug.brain.request('page', { mode: 'start' })");
      const rw = await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && H.pg().t >= 0.999");
      E.check(ok && rw.hit, 'roaming (debug start), phase walk at camera t = 1', await sum(E));
      await runE(E, 3);
      await E.ev(`${HV}.reset(); ${HV}.wsp = true; ${HV}.rest(); true`);
      const t0 = await E.ev(`${HV}.restAt`);
      const rp = await runE(E, 1.5, "H.pg() && H.pg().phase === 'play'");
      const tPlay = (await sum(E)).t - t0;
      await runE(E, 30);
      const g = await gest(E), sp = await E.ev(`${HV}.speed`), cam = await E.ev(`${HV}.cam`), s1 = await sum(E);
      const stopT = sp.find((x) => x[0] >= t0 + 0.4 && x[1] < 0.3);
      E.check(rp.hit && tPlay <= 0.5, `phase 'play' ${tPlay.toFixed(2)} s after the pointer came to rest (dwell 0.45 s)`);
      E.check(stopT && stopT[0] - (t0 + 0.45) <= 0.55, `stopped ${stopT ? (stopT[0] - t0 - 0.45).toFixed(2) : '?'} s after the hover-rest (≤ 0.5 s)`);
      E.check(g.length >= 4 && g.every((x) => Math.abs(x[5]) <= 5), `${g.length} gestures in place facing the viewer (yaw at start ≤ 5°)`, g.map((x) => [x[0], x[5]]));
      const x0 = g.length ? g[0][3] : 0, z0 = g.length ? g[0][4] : 0;
      E.check(g.every((x) => Math.abs(x[3] - x0) <= 1 && Math.abs(x[4] - z0) <= 1) && z0 < -5, 'every gesture starts at the same page spot (x, z within 1 cm; mid-page)', g.map((x) => [x[3], x[4]]));
      E.check(cam[0] >= 0.999, `page camera unchanged while it plays (t min ${cam[0]})`);
      E.check(s1.label === 'page-play' && s1.loop, 'label page-play, the loop lives', s1);
      const atL = await E.ev(`(() => { const h = ${HV}.hv(), R = ${HV}.R(); return { phase: h.phase, action: h.action, n: h.n, t: MochiKitten.debug.clock.t, yaw: +((R.yaw || 0) * 57.2958).toFixed(1), g: ${HV}.g[${HV}.g.length - 1] }; })()`);
      E.note('atLeave', atL);
      await E.ev(`${HV}.off(); true`);
      const tl = await E.ev(`${HV}.offAt`), nAt = g.length;
      const re = await runE(E, 6, "!H.hv().loop");
      const tEnd = (await sum(E)).t;
      const rw2 = await runE(E, 4, "H.pg() && H.pg().phase === 'walk'");
      const tWalk = (await sum(E)).t;
      await runE(E, 3);
      const g2 = await gest(E), s2 = await sum(E);
      const lim = Math.abs(atL.yaw) <= 6 ? 1.2 : 2.7;   // facing: a quick sit; turned away: its own way back (≤ 2.5 s)
      E.check(re.hit && tEnd - tl <= lim, `the loop wraps up ${(tEnd - tl).toFixed(2)} s after the leave (≤ ${lim} s; yaw ${atL.yaw}°)`);
      E.check(rw2.hit && Math.abs(tWalk - tEnd - 1.5) <= 0.1, `walks on ${(tWalk - tEnd).toFixed(2)} s after it (1.5 s)`);
      E.check(g2.length === nAt && s2.page === 'walk', 'no gesture after the leave, roaming again', s2);
    },
  },
  'hover-parked': {
    title: 'A roaming kitten walks under a still pointer: no stop, no loop (a hover needs a real move onto it)',
    page: true,
    async run(E) {
      await setup(E);
      await E.ev("MochiKitten.debug.brain.request('page', { mode: 'start' })");
      await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && H.pg().t >= 0.999");
      let under = 0, tries = 0, overSeen = false;
      await E.ev(`${HV}.reset(); true`);
      for (; tries < 8 && under < 20; tries++) {
        // park the pointer ~0.8 s ahead on the kitten's path (off its body now), then let it walk
        const r = await E.ev(`(async () => { const D = MochiKitten.debug, H = ${HV};
          const a0 = H.chest(); for (let i = 0; i < 6; i++) { H.frame(); await null; await null; }
          const a1 = H.chest(), vx = (a1.x - a0.x) / 6, vy = (a1.y - a0.y) / 6;
          if (Math.hypot(vx, vy) < 0.05) return { under: 0, skip: true };
          const px = a1.x + vx * 110, py = a1.y + vy * 110;
          D.hover(px, py); H.frame(); await null; await null;
          if (D.input.over || D.input.hitNow()) { D.leave(); return { under: 0, onIt: true }; }   // landed on it: not a parked pointer
          let under = 0; for (let i = 0; i < 200; i++) { H.frame(); await null; await null; if (D.input.hitNow()) under++; }
          const over = D.input.over;
          D.leave(); for (let i = 0; i < 12; i++) { H.frame(); await null; await null; }
          return { under, over }; })()`);
        if (r.over) overSeen = true;
        under += r.under || 0;
      }
      await runE(E, 4);
      const ph = await E.ev(`${HV}.phases`), g = await gest(E), s1 = await sum(E);
      E.note('tries', tries); E.note('underFrames', under);
      E.check(under > 0, `the kitten passed under the still pointer (${under} frames under it)`);
      E.check(!overSeen && !ph.some((x) => x[0] === 'play') && g.length === 0 && !s1.loop, 'never armed (over false), no stop to play, no loop', { ph, s1 });
    },
  },
  // ---------------------------------------------------------------- [hover2] quicker hellos and goodbyes (decision 6)
  'hover-page-hello': {
    title: '[hover2] Pointer onto the walking kitten (3 arrivals): it stops at once (notice), faces you and sits, first trick ≤ 2.0 s after the arrival',
    page: true,
    async run(E) {
      await setup(E);
      const ok = await E.ev("MochiKitten.debug.brain.request('page', { mode: 'start' })");
      const rw = await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && H.pg().t >= 0.999");
      E.check(ok && rw.hit, 'roaming (debug start), phase walk', await sum(E));
      const res = [];
      for (let i = 0; i < 3; i++) {
        await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && MochiKitten.debug.anim.state === 'walk'");
        await runE(E, 1.5);
        await E.ev(`${HV}.reset(); ${HV}.wsp = true; ${HV}.rest(); true`);
        const t0 = await E.ev(`${HV}.restAt`);
        const r = await runE(E, 4, "H.g.length > 0");
        const ph = await E.ev(`${HV}.phases`), sp = await E.ev(`${HV}.speed`), g = await gest(E), h = await E.ev(`${HV}.hv()`);
        const notice = ph.find((x) => x[0] === 'notice'), stop = sp.find((x) => x[0] > t0 && x[1] < 0.3);
        res.push({ first: g.length ? +(g[0][1] - t0).toFixed(3) : null, k: g.length ? g[0][0] : null, notice: notice ? +(notice[1] - t0).toFixed(3) : null,
          stop: stop ? +(stop[0] - t0).toFixed(3) : null, helloS: h.helloS, yaw: g.length ? g[0][5] : null, hit: r.hit });
        await runE(E, 2);
        await E.ev(`${HV}.off(); true`);
        await runE(E, 6, "!H.hv().loop");
        await runE(E, 4, "H.pg() && H.pg().phase === 'walk'");
      }
      E.note('arrivals', res);
      E.check(res.every((r) => r.notice !== null && r.notice <= 0.2), 'phase notice ≤ 0.2 s after the pointer arrived (it stops to look at you)', res.map((r) => r.notice));
      E.check(res.every((r) => r.stop !== null && r.stop <= 0.6), 'stopped ≤ 0.6 s after the arrival', res.map((r) => r.stop));
      E.check(res.every((r) => r.hit && r.first !== null && r.first <= 2.0), 'first trick ≤ 2.0 s after the arrival (3/3)', res.map((r) => r.first));
      E.check(res.every((r) => r.first === null || Math.abs(r.helloS - r.first) <= 0.05), 'info().hover.helloS = arrival → first trick', res.map((r) => r.helloS));
      E.check(res.every((r) => r.yaw !== null && Math.abs(r.yaw) <= 5), 'facing the viewer when the first trick starts (≤ 5°)', res.map((r) => r.yaw));
    },
  },
  'hover-page-cross': {
    title: '[hover2] A pointer crossing the walking kitten (0.3 s on it): it stops < 0.6 s, walks on, no sit, no loop',
    page: true,
    async run(E) {
      await setup(E);
      await E.ev("MochiKitten.debug.brain.request('page', { mode: 'start' })");
      await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && H.pg().t >= 0.999");
      await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && MochiKitten.debug.anim.state === 'walk'");
      await runE(E, 1);
      await E.ev(`${HV}.reset(); ${HV}.wsp = true; ${HV}.rest(); true`);
      const t0 = await E.ev(`${HV}.restAt`);
      await runE(E, 0.3);
      await E.ev(`${HV}.off(); true`);
      await runE(E, 3);
      const ph = await E.ev(`${HV}.phases`), sp = await E.ev(`${HV}.speed`), s1 = await sum(E), labels = await E.ev(`${HV}.labels`), g = await gest(E);
      const slow = sp.filter((x) => x[1] < 0.3).map((x) => x[0] - t0);
      const stopLen = slow.length ? slow[slow.length - 1] - slow[0] + 1 / 60 : 0;
      const again = sp.find((x) => x[0] - t0 > (slow.length ? slow[slow.length - 1] : 0) && x[1] > 2);
      E.note('cross', { phases: ph, stopLen: +stopLen.toFixed(3), labels });
      // the stop = the brain's notice phase (stop request → walk-on request); the animator's own restart (a new roam leg may
      // begin with an in-place turn) is noted as standStill (speed < 0.3 cm/s), not checked
      const ni = ph.findIndex((x) => x[0] === 'notice'), nLen = ni >= 0 && ph[ni + 1] ? ph[ni + 1][1] - ph[ni][1] : Infinity;
      E.note('standStill', +stopLen.toFixed(3));
      E.check(ni >= 0 && nLen < 0.6, `stopped (notice) ${nLen.toFixed(2)} s (< 0.6 s), then walks on`, ph);
      E.check(!ph.some((x) => x[0] === 'play') && g.length === 0 && !s1.loop && !labels.some((l) => /^page-play|sit$/.test(l[0])), 'no sit, no play, no loop', { ph, labels });
      E.check(again && s1.page === 'walk', 'walking on again', s1);
    },
  },
  'hover-loop-leave-fast': {
    title: '[hover2] Leave mid-roll / mid-loafPurr (home) and mid-roll (page): the loop is over ≤ 1.2 s after the pointer moved off, no trick after it',
    page: true,
    async run(E) {
      const { sup } = await setup(E);
      const kinds = ['roll', 'loafPurr'].filter((k) => sup.includes(k));
      E.note('kinds', kinds);
      const one = async (k) => {
        await E.ev(`MochiKitten.debug.brain.request('hoverOrder', { kinds: ['${k}'] }); ${HV}.reset(); ${HV}.rest(); true`);
        const r = await runE(E, 6, `H.hv().action === '${k}'`);
        await runE(E, 1.6);
        const at = await E.ev(`${HV}.hv().action`);
        await E.ev(`${HV}.off(); true`);
        const tl = await E.ev(`${HV}.offAt`), nAt = (await gest(E)).length;
        const r2 = await runE(E, 4, '!H.hv().loop');
        const over = (await sum(E)).t - tl;
        await runE(E, 3);
        const h = await E.ev(`${HV}.hv()`), g = await gest(E), s = await sum(E);
        return { k, started: r.hit, at, over: +over.toFixed(3), how: h.wrapHow, wrapS: h.wrapS, after: g.length - nAt, end: s };
      };
      const res = [];
      for (const k of kinds) { res.push(await one(k)); await runE(E, 3); }
      const ok = await E.ev("MochiKitten.debug.brain.request('page', { mode: 'start' })");
      await runE(E, 15, "H.pg() && H.pg().phase === 'walk' && H.pg().t >= 0.999");
      if (ok && kinds.includes('roll')) {
        await E.ev(`MochiKitten.debug.brain.request('hoverOrder', { kinds: ['roll'] }); true`);
        await E.ev(`${HV}.reset(); ${HV}.rest(); true`);
        const r = await runE(E, 8, "H.hv().action === 'roll'");
        await runE(E, 1.6);
        await E.ev(`${HV}.off(); true`);
        const tl = await E.ev(`${HV}.offAt`), nAt = (await gest(E)).length;
        await runE(E, 4, '!H.hv().loop');
        const over = (await sum(E)).t - tl;
        await runE(E, 3);
        const h = await E.ev(`${HV}.hv()`);
        res.push({ k: 'roll@page', started: r.hit, over: +over.toFixed(3), how: h.wrapHow, wrapS: h.wrapS, after: (await gest(E)).length - nAt });
      }
      E.note('leaves', res);
      E.check(kinds.length >= 1 && res.every((r) => r.started), 'the lying tricks ran (hoverOrder)', res.map((r) => [r.k, r.started]));
      E.check(res.every((r) => r.over <= 1.2), 'loop over ≤ 1.2 s after the pointer moved off (incl. the 0.15 s leave grace)', res.map((r) => [r.k, r.over, r.how]));
      E.check(res.every((r) => r.after === 0), 'no trick after the leave', res.map((r) => [r.k, r.after]));
      E.check(res.filter((r) => r.end).every((r) => r.end.st === 'sit' && Math.abs(r.end.yaw) <= 3), 'sitting, facing the viewer 3 s later (home)', res.map((r) => r.end && [r.end.st, r.end.yaw]));
    },
  },
};

// ------------------------------------------------------------------ e2e.mjs registration (full mode)
export function registerHover({ scenario }) {
  for (const [id, S] of Object.entries(SCENARIOS)) {
    scenario(id, `[hover] ${S.title}`, ['full'], async (t) => {
      const b = await t.browser();
      await t.save(b, { enabled: false, roam: false, sound: false, effects: true, pageWalk: !!S.page });
      await b.extEval('chrome.storage.local.set({kittenPos:{x:0.6,facing:0}})');
      const p = await t.page(b, 'about:blank', { width: 1280, height: 800 });
      if (S.reduced) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await p.goto(`${t.run.server.url}/page`);
      await t.until(async () => (await t.boot(p)) !== null, { timeout: 6000, what: 'content boot' });
      await t.ext(p, 'MochiKitten.testHooks = { manualClock: true, seed: 7 }; true');
      await t.save(b, { enabled: true });
      await t.mounted(p, 8000);
      await t.ext(p, 'MochiKitten.debug.clock.manual(true); true');
      const E = { ev: (expr) => t.ext(p, expr, { timeout: 300000 }), check: (ok, msg, d) => t.check(ok, msg, d), note: (k, v) => t.note(k, v) };
      await S.run(E);
    }, { page: !!S.page, timeoutMs: 600000 });
  }
}

// ------------------------------------------------------------------ standalone (playground)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const A = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
  if (A.list) { for (const [id, S] of Object.entries(SCENARIOS)) console.log(`${id.padEnd(20)} ${S.title}`); process.exit(0); }
  const only = typeof A.only === 'string' ? A.only.split(',') : Object.keys(SCENARIOS);
  const seed = +(A.seed || 7);
  const out = { seed, scenarios: {} };
  let fails = 0;
  const b = await launch({});
  try {
    for (const id of only) {
      const S = SCENARIOS[id];
      if (!S) { console.log(`FAIL  ${id}: unknown scenario`); fails++; continue; }
      const res = { checks: [], notes: {} };
      out.scenarios[id] = res;
      const url = `${fileUrl(path.join(ROOT, 'demo/playground.html'))}?panel=0&footer=0&freeze=1&seed=${seed}&x=0.6&size=medium&quality=medium&pagewalk=${S.page ? 1 : 0}`;
      const p = await b.newPage('about:blank', { width: 1280, height: 800, dpr: 1 });
      try {
        if (S.reduced) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await p.goto(url);
        await p.waitFor('window.PG && window.PG.handle', { timeout: 20000 });
        const E = {
          ev: (expr) => p.eval(expr, { timeout: 600000 }),
          check: (ok, msg, d) => { res.checks.push({ ok: !!ok, msg, d }); if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}: ${msg}${!ok && d !== undefined ? `  — ${JSON.stringify(d).slice(0, 600)}` : ''}`); },
          note: (k, v) => { res.notes[k] = v; },
        };
        const t0 = Date.now();
        await S.run(E);
        res.ms = Date.now() - t0;
        console.log(`      ${id}: ${JSON.stringify(res.notes).slice(0, 900)}  (${(res.ms / 1000).toFixed(1)} s)`);
      } catch (e) {
        fails++; res.error = String(e && e.stack || e); console.log(`FAIL  ${id}: threw ${res.error.slice(0, 400)}`);
      } finally { try { await p.close(); } catch (_) { /* ignore */ } }
    }
  } finally { await b.close(); }
  const dir = path.join(ROOT, 'artifacts/hover2/loop');   // [hover2] (2.2.0 wrote artifacts/hover/loop)
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `e2e-hover${A.only ? '-' + only.join('+').slice(0, 60) : ''}.json`), JSON.stringify(out, null, 1));
  console.log(`\n${fails ? `${fails} check(s) FAILED` : 'all checks passed'} (${only.length} scenario(s))`);
  process.exit(fails ? 1 : 0);
}
