// tools/motion-diag.mjs — [motion M2] dev diagnostics: one wander run (the motion-wander config) printing frames with a
// reach-guard need, a body drop increase or a joint step > --js (default 0.95 cm).
// usage: node tools/motion-diag.mjs <seed> <vw> [--js=0.95] [--tune={...}]
import { loadMK } from './motion-load.mjs';
const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const POS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const seed = +(POS[0] || 1), vw = +(POS[1] || 700), JS = +(ARGS.js || 0.95);
const MK = loadMK(); if (ARGS.tune) Object.assign(MK.Animator.TUNE, JSON.parse(ARGS.tune));
const sk = MK.Skeleton.get(), NB = sk.count;
const PX = 9.6, Ek = 12, minX = Ek + 1, maxX = vw / PX - Ek - 1, homeX = minX + (maxX - minX) * [0.5, 0.15, 0.85, 0.3, 0.7][seed % 5];
const a = MK.Animator.create({ seed: 100 + seed }); a.setBounds(minX, maxX); a.setPosition(homeX, 0); a.request('sit');
a.debug.lifeScale = 0; for (let i = 0; i < 240; i++) a.update(1 / 60); a.debug.lifeScale = 1;
a.debug.resetDrop();
a.request('wander', { homeX, seed, duration: 10, lookAt: [homeX + 6, 14, 18] });
const W = a.world, prevW = new Float32Array(W); let prevX = a.position.x, dm = 0;
for (let f = 0; f < 60 * 13; f++) {
  a.debug.needLeg.fill(0); a.update(1 / 60);
  const dx = a.position.x - prevX; prevX = a.position.x;
  let js = 0, jb = 0; for (let b = 1; b < NB; b++) { const o = 16 * b; const q = Math.hypot(W[o + 12] - prevW[o + 12] - dx, W[o + 13] - prevW[o + 13], W[o + 14] - prevW[o + 14]); if (q > js) { js = q; jb = b; } }
  prevW.set(W);
  const n = a.debug.needLeg, nm = Math.max(...n);
  if (nm > 0.02 || js > JS || a.debug.dropMax > dm + 0.01) console.log((f / 60).toFixed(2), a.state, 'v', a.debug.R.speed.toFixed(1), 'yr', a.debug.R.yawRate.toFixed(2), 'pl', a.gait.legs.map((l) => (l.planted ? 1 : 0)).join(''), 'err', a.gait.legs.map((l) => l.err.toFixed(1)).join(','), 'need', n.map((v) => v.toFixed(2)).join(','), 'js', js.toFixed(2), sk.names[jb], 'drop', a.debug.dropMax.toFixed(2));
  dm = a.debug.dropMax;
}
