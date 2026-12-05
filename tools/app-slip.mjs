#!/usr/bin/env node
// tools/app-slip.mjs — M2 P2/P3: planted paws on the real PAGE (A8) and the canvas / kitten vs the viewport (A13).
// Real extension on a served page, MK.debug manual clock at 60 fps, dpr 2. Every frame, each planted contact's page
// position = canvas left + view.project(contact − root) (I2, with the actual snapped left and the image offset);
// per stance the max drift from touchdown, split into: total (what is on screen), unsnapped (perfect sub-pixel placement:
// parallax + pose) and pose (stage-space drift x px/cm). Also counts frames with the canvas outside the viewport and the
// kitten extents outside the viewport.
//   node tools/app-slip.mjs [--widths=600,1280,1600] [--fracs=0,0.02,0.5,0.95,1] [--seeds=4,8] [--hover=1] [--out=…json]
//   node tools/app-slip.mjs --preset=m1     (the M1 verifier's three runs: 1280 .5 s4, 1280 .15 s8, 600 .5 s9)
// [M3 APP-MAIN] + roam stances: per width and frac, roamTo legs (A-SELF's kind: +15 / −12 / +25 cm, end sit or loaf, and
// the carry walk-home at 12.5-18 cm/s with no pauses) under the same A8 measure; reported 'pending' while
// supports('roamTo') is false. --roam=0 skips them.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { openPage, closePage, KERNEL, ROOT, args, animHash } from './app-lib.mjs';

const A = args();
const OUT = path.resolve(ROOT, A.out || 'artifacts/motion-m2/app/slip.json');
let plan;
if (A.preset === 'm1') plan = [[1280, [[0.5, 4], [0.15, 8]]], [600, [[0.5, 9]]]];
else {
  const widths = String(A.widths || '600,1280,1600').split(',').map(Number);
  const fracs = String(A.fracs || '0,0.02,0.5,0.95,1').split(',').map(Number);
  const seeds = String(A.seeds || '4,8').split(',').map(Number);
  plan = widths.map((w) => [w, fracs.flatMap((f) => seeds.map((s) => [f, s]))]);
}
const doHover = A.hover !== undefined ? A.hover !== '0' : A.preset !== 'm1';
const ROAM_KIND = A.roamKind || 'roamTo';   // dev: --roamKind=walkTo exercises the path with the core walk
const doRoam = A.roam !== undefined ? A.roam !== '0' : A.preset !== 'm1';
let roamPending = null;
// roam legs: [dx cm from home, opts] (x is clamped into the bounds in the page)
const ROAM_LEGS = [[15, { end: 'sit' }], [-12, { end: 'loaf' }], [25, { end: 'sit', pauses: 1 }], [-18, { end: 'sit', speed: 15, pauses: 0 }]];
const pct = (a, q) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * q))] : 0);

const runs = [];
const hash = await animHash();
for (const [w, list] of plan) {
  const ctx = await openPage({ width: w, frac: list[0][0], dpr: 2 });
  try {
    await ctx.ext(KERNEL);
    await ctx.ext('MochiKitten.debug.clock.manual(true); true');
    for (const [frac, seed] of list) {
      // promise continuations (the brain's wander end) run between evals, so step in chunks of 20 frames
      await ctx.ext(`(() => { const D = MochiKitten.debug, S = globalThis.__ms;
        D.request('moveTo', { x: ${frac} }); D.seed(${seed}); D.clock.step(1.0, { render: 'none' });
        S.reset(); S.started = false; S.after = 0; S.n0 = D.info().wander.count;
        D.hover(); D.clock.step(1/60, { render: 'none' }); D.click(); return true; })()`);
      for (let k = 0; k < 60; k++) {
        const done = await ctx.ext(`(() => { const D = MochiKitten.debug, S = globalThis.__ms;
          for (let f = 0; f < 20; f++) {
            const i = D.clock.step(1/60, { render: 'none' });
            S.frame('wander');
            if (i.wander.active) S.started = true;
            if (S.started && !i.wander.active && !i.anim.busy && i.wander.count > S.n0) { if (++S.after > 30) return true; }
          }
          return false; })()`);
        if (done) break;
      }
      const r = await ctx.ext(`(() => { const S = globalThis.__ms, D = MochiKitten.debug; S.close(); const i = D.info();
        return { frames: S.frames, stances: S.stances, canvasOut: S.canvasOut, kittenOut: S.kittenOut, kittenOutPx: +S.kittenOutPx.toFixed(2), worst: S.worst,
          maxOffset: +S.maxOff.toFixed(2), last: i.wander.last, home: i.home, x: i.anim.x, beh: i.behaviour, started: S.started, eye: i.placement && i.placement.eye }; })()`);
      const st = r.stances.map((s) => s[0]).sort((a, b) => a - b);
      const row = { kind: 'wander', w, frac, seed, frames: r.frames, stances: st.length, maxPx: +(st[st.length - 1] || 0).toFixed(3), p50: +pct(st, 0.5).toFixed(3), p99: +pct(st, 0.99).toFixed(3),
        maxUnsnapped: +Math.max(0, ...r.stances.map((s) => s[1])).toFixed(3), maxPose: +Math.max(0, ...r.stances.map((s) => s[2])).toFixed(3),
        canvasOut: r.canvasOut, kittenOut: r.kittenOut, kittenOutPx: r.kittenOutPx, maxOffset: r.maxOffset, worst: r.worst, started: r.started,
        homeT: r.last && r.last.homeT, result: r.last && r.last.result, homeErrCm: +Math.abs(r.x - r.home.x).toFixed(3), eyeOffEndCm: Number.isFinite(r.eye) ? +Math.abs(r.x - r.eye).toFixed(3) : null, all: st.map((x) => +x.toFixed(3)) };
      runs.push(row);
      console.log(`wander w=${w} frac=${frac} seed=${seed}: stances ${row.stances} max ${row.maxPx} p50 ${row.p50} p99 ${row.p99} (unsnapped ${row.maxUnsnapped}, pose ${row.maxPose}) canvasOut ${row.canvasOut}/${row.frames} kittenOut ${row.kittenOut} maxOff ${row.maxOffset} homeErr ${row.homeErrCm}`);
    }
    if (doRoam) {
      const ok = await ctx.ext(`MochiKitten.debug.animator.supports(${JSON.stringify(ROAM_KIND)})`);
      if (!ok) roamPending = `supports("${ROAM_KIND}") false`;
      else for (const frac of [...new Set(list.map((x) => x[0]))]) {
        for (const [dx, o] of ROAM_LEGS) {
          const r = await ctx.ext(`(async () => { const D = MochiKitten.debug, S = globalThis.__ms;
            D.request('moveTo', { x: ${frac} }); D.clock.step(1.0, { render: 'none' });
            const i0 = D.info(), x = Math.max(i0.bounds.minX, Math.min(i0.bounds.maxX, i0.home.x + ${dx}));
            S.reset();
            D.request(${JSON.stringify(ROAM_KIND)}, Object.assign({ x }, ${JSON.stringify(o)}));
            let f = 0, started = false, after = 0;
            for (; f < 60 * 14; f++) { const i = D.clock.step(1/60, { render: 'none' }); S.frame('roam');
              if (f % 20 === 19) await Promise.resolve();
              if (i.anim.busy) started = true; if (started && !i.anim.busy) { if (++after > 30) break; } }
            S.close();
            const i1 = D.info();
            D.request('moveTo', { x: ${frac} }); D.request('sit'); D.clock.step(1.0, { render: 'none' });
            return { frames: S.frames, stances: S.stances, worst: S.worst, canvasOut: S.canvasOut, kittenOut: S.kittenOut, x, xEnd: i1.anim.x, state: i1.anim.state };
          })()`, { timeout: 120000 });
          const st = r.stances.map((s) => s[0]).sort((a, b) => a - b);
          const row = { kind: 'roam', w, frac, dx, opts: o, frames: r.frames, stances: st.length, maxPx: +(st[st.length - 1] || 0).toFixed(3), p50: +pct(st, 0.5).toFixed(3), p99: +pct(st, 0.99).toFixed(3),
            maxUnsnapped: +Math.max(0, ...r.stances.map((s) => s[1])).toFixed(3), maxPose: +Math.max(0, ...r.stances.map((s) => s[2])).toFixed(3), canvasOut: r.canvasOut, kittenOut: r.kittenOut,
            endErrCm: +Math.abs(r.xEnd - r.x).toFixed(3), endState: r.state, worst: r.worst, all: st.map((x) => +x.toFixed(3)) };
          runs.push(row);
          console.log(`roam w=${w} frac=${frac} dx=${dx} ${JSON.stringify(o)}: stances ${row.stances} max ${row.maxPx} p50 ${row.p50} p99 ${row.p99} canvasOut ${row.canvasOut} kittenOut ${row.kittenOut} endErr ${row.endErrCm} ${row.endState}`);
        }
      }
    }
    if (doHover) {
      const kinds = await ctx.ext('MochiKitten.Animator.HOVER_KINDS.filter((k) => MochiKitten.debug.animator.supports(k))');
      for (const kind of kinds) {
        const r = await ctx.ext(`(() => { const D = MochiKitten.debug, S = globalThis.__ms;
          D.clock.step(1.0, { render: 'none' }); S.reset();
          D.request('hover', { kind: ${JSON.stringify(kind)} });
          let f = 0, started = false, after = 0;
          for (; f < 60 * 12; f++) { const i = D.clock.step(1/60, { render: 'none' }); S.frame(${JSON.stringify(kind)});
            if (i.anim.busy) started = true; if (started && !i.anim.busy) { if (++after > 30) break; } }
          S.close();
          return { frames: S.frames, stances: S.stances, worst: S.worst, canvasOut: S.canvasOut, kittenOut: S.kittenOut };
        })()`, { timeout: 120000 });
        const st = r.stances.map((s) => s[0]).sort((a, b) => a - b);
        const row = { kind, w, frames: r.frames, stances: st.length, maxPx: +(st[st.length - 1] || 0).toFixed(3), p50: +pct(st, 0.5).toFixed(3), p99: +pct(st, 0.99).toFixed(3),
          maxUnsnapped: +Math.max(0, ...r.stances.map((s) => s[1])).toFixed(3), maxPose: +Math.max(0, ...r.stances.map((s) => s[2])).toFixed(3), canvasOut: r.canvasOut, kittenOut: r.kittenOut, worst: r.worst };
        runs.push(row);
        console.log(`hover ${kind} w=${w}: stances ${row.stances} max ${row.maxPx} p50 ${row.p50} (unsnapped ${row.maxUnsnapped}, pose ${row.maxPose}) canvasOut ${row.canvasOut}`);
      }
    }
  } finally { await closePage(ctx); }
}
const wand = runs.filter((r) => r.kind === 'wander');
const allSt = runs.flatMap((r) => r.all || []).sort((a, b) => a - b);
const hov = runs.filter((r) => r.kind !== 'wander' && r.kind !== 'roam');
const roams = runs.filter((r) => r.kind === 'roam');
const roamSt = roams.flatMap((r) => r.all || []).sort((a, b) => a - b);
const sum = {
  animatorHash: hash,
  wanders: wand.length,
  wanderStances: allSt.length,
  wanderMaxPx: +Math.max(0, ...wand.map((r) => r.maxPx)).toFixed(3), wanderP50: +pct(allSt, 0.5).toFixed(3), wanderP99: +pct(allSt, 0.99).toFixed(3),
  hoverMaxPx: +Math.max(0, ...hov.map((r) => r.maxPx)).toFixed(3),
  maxUnsnapped: +Math.max(0, ...runs.map((r) => r.maxUnsnapped)).toFixed(3), maxPose: +Math.max(0, ...runs.map((r) => r.maxPose)).toFixed(3),
  canvasOutFrames: runs.reduce((s, r) => s + r.canvasOut, 0), canvasOutRuns: runs.filter((r) => r.canvasOut).map((r) => `${r.kind} ${r.w} ${r.frac ?? ''} ${r.seed ?? ''}: ${r.canvasOut}`),
  kittenOutFrames: runs.reduce((s, r) => s + r.kittenOut, 0),
  notStarted: wand.filter((r) => !r.started).length,
  homeErrMaxCm: +Math.max(0, ...wand.map((r) => r.homeErrCm)).toFixed(3),
  eyeOffEndMaxCm: +Math.max(0, ...wand.map((r) => r.eyeOffEndCm || 0)).toFixed(3),
  roams: doRoam ? (roamPending ? 'pending: ' + roamPending : roams.length) : 'off',
  roamStances: roamSt.length, roamMaxPx: +Math.max(0, ...roams.map((r) => r.maxPx)).toFixed(3), roamP99: +pct(roamSt, 0.99).toFixed(3),
};
sum.A8 = sum.wanderMaxPx <= 1.0 && sum.hoverMaxPx <= 1.0 && sum.roamMaxPx <= 1.0 ? 'PASS' : 'FAIL';
console.log(JSON.stringify(sum, null, 1));
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ summary: sum, runs }, null, 1));
// repair2: A8 FAIL (max > 1.0 css px) or a p99 over 0.75 px (brief 6.1) fails the run; it used to exit 0.
sum.P99 = sum.wanderP99 <= 0.75 && (!(sum.roamStances > 0) || sum.roamP99 <= 0.75) ? 'PASS' : 'FAIL';
if (sum.A8 !== 'PASS' || sum.P99 !== 'PASS') { console.log(`GATE FAIL: A8 ${sum.A8} (wander ${sum.wanderMaxPx} / hover ${sum.hoverMaxPx} / roam ${sum.roamMaxPx} px), p99 ${sum.P99} (wander ${sum.wanderP99} / roam ${sum.roamP99})`); process.exitCode = 1; }
