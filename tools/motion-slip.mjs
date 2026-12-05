// tools/motion-slip.mjs — [motion] foot-slip diagnostics: per leg, per state, worst instants.
import { loadMK } from './motion-load.mjs';
const MK = loadMK();
const sk = MK.Skeleton.get(), I = sk.index;
const paws = ['fingersL', 'fingersR', 'toesL', 'toesR'];
export function measure(a, sec, dt = 1 / 60, onFrame) {
  const W = a.world; const anchor = [null, null, null, null]; const out = { max: 0, byState: {}, worst: null };
  for (let f = 0; f < Math.round(sec / dt); f++) {
    a.update(dt); onFrame && onFrame(f * dt);
    for (let i = 0; i < 4; i++) {
      const L = a.gait.legs[i]; const o = 16 * I[paws[i]];
      const w = a.debug.cur[a.debug.P['w' + i]];
      if (L.planted && !a.debug.R.air && !a.debug.R.carried && w < 0.02) {
        if (!anchor[i]) anchor[i] = [W[o + 12], W[o + 13], W[o + 14]];
        else {
          const s = Math.hypot(W[o + 12] - anchor[i][0], W[o + 13] - anchor[i][1], W[o + 14] - anchor[i][2]);
          out.byState[a.state] = Math.max(out.byState[a.state] || 0, s);
          if (s > out.max) { out.max = s; out.worst = { t: (f * dt).toFixed(2), leg: paws[i], state: a.state, pawY: W[o + 13].toFixed(2), target: L.out.map((v) => v.toFixed(2)).join(',') }; }
        }
      } else anchor[i] = null;
    }
  }
  return out;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const a = MK.Animator.create({ seed: 3 }); a.setBounds(-200, 200); a.setPosition(0, 0);
  a.update(1 / 60);
  a.request('walkTo', { x: 60 });
  console.log('walk', JSON.stringify(measure(a, 4.5)));
  a.request('walkTo', { x: -60, gait: 'trot' });
  console.log('trot', JSON.stringify(measure(a, 3.5)));
}
