// tools/motion-sethome.mjs — [motion M2, AN7] mid-wander setHome/setBounds (App window resize): 90 runs (3 seeds x 5 resize
// times x 2 call orders x 3 shrink ratios). Each must end 'done' within 0.5 cm of the NEW home, yaw 0 +- 5 deg, with root
// steps <= 0.3 cm/frame (no teleport). usage: node tools/motion-sethome.mjs
import { loadMK } from './motion-load.mjs';
const MK = loadMK(); const DT = 1 / 60;
const rows = [];
for (const seed of [1, 2, 3]) for (const tR of [1.5, 3, 4.5, 6.5, 8.5]) for (const order of ['bh', 'hb']) for (const k of [0.45, 0.6, 0.8]) {
  const a = MK.Animator.create({ seed }); a.setBounds(13, 120.33); a.setPosition(66.67, 0); a.request('sit'); for (let i = 0; i < 200; i++) a.update(DT);
  let res = null; const t0 = a.time; a.request('wander', { homeX: 66.67, seed: (seed * 2654435761) >>> 0, duration: 10, lookAt: [66, 14, 18] }).then((r) => { res = r; });
  const maxX2 = 13 + (120.33 - 13) * k, home2 = 13 + (maxX2 - 13) * 0.5;
  let done = false, step = 0, px = a.position.x;
  for (let f = 0; f < 1500 && !res; f++) {
    a.update(DT); await null; const t = a.time - t0;
    step = Math.max(step, Math.abs(a.position.x - px)); px = a.position.x;
    if (!done && t >= tR) { done = true; if (order === 'bh') { a.setBounds(13, maxX2); a.setHome(home2); } else { a.setHome(home2); a.setBounds(13, maxX2); } }
  }
  rows.push({ seed, tR, order, k, res, err: +Math.abs(a.position.x - home2).toFixed(3), yaw: +(Math.abs(a.facing) * 57.3).toFixed(1), step: +step.toFixed(3), t: +(a.time - t0).toFixed(2) });
}
const bad = rows.filter((r) => r.res !== 'done' || r.err > 0.5 || r.yaw > 5 || r.step > 0.3);
console.log(JSON.stringify({ n: rows.length, bad: bad.length, errMax: Math.max(...rows.map((r) => r.err)), stepMax: Math.max(...rows.map((r) => r.step)), tMax: Math.max(...rows.map((r) => r.t)) }));
for (const r of bad.sort((p, q) => q.err - p.err).slice(0, 12)) console.log('BAD', JSON.stringify(r));
console.log('farEnds', rows.filter((r) => r.err > 0.5).length, 'notDone', rows.filter((r) => r.res !== 'done').length, 'fastSteps', rows.filter((r) => r.step > 0.3).length);
