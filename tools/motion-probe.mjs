// tools/motion-probe.mjs — [motion] quick numeric probe of the animator.
import { loadMK } from './motion-load.mjs';
const MK = loadMK();
const sk = MK.Skeleton.get(), I = sk.index;
const a = MK.Animator.create({ seed: 3 });
a.setBounds(-100, 100); a.setPosition(0, 0);
const dt = 1 / 60;
const paws = ['fingersL', 'fingersR', 'toesL', 'toesR'];
function run(sec, cb) { for (let i = 0; i < Math.round(sec / dt); i++) { a.update(dt); cb && cb(); } }
function nanCheck() { for (const v of a.pose.rot) if (!Number.isFinite(v)) return true; for (const v of a.pose.pos) if (!Number.isFinite(v)) return true; return false; }
function report(tag) {
  const W = a.world;
  const p = paws.map((n) => { const o = 16 * I[n]; return `${n}:(${W[o + 12].toFixed(1)},${W[o + 13].toFixed(2)},${W[o + 14].toFixed(1)})`; }).join(' ');
  const e = a.extents();
  console.log(tag, a.state, 'nan', nanCheck(), 'hipY', a.debug.cur[a.debug.P.hipY].toFixed(2), p, 'ext', [e.minX, e.maxX, e.minY, e.maxY].map((v) => v.toFixed(1)).join(','));
}
run(1); report('stand');
let p = a.request('sit'); run(2); report('sit'); p.then((r) => console.log('sit ->', r));
// reach check: shoulder to wrist distance
const W = a.world; const d = (x, y) => Math.hypot(W[16*I[x]+12]-W[16*I[y]+12], W[16*I[x]+13]-W[16*I[y]+13], W[16*I[x]+14]-W[16*I[y]+14]);
console.log('FL shoulder-wrist', d('upperArmL', 'handL').toFixed(2), 'max', (sk.length[I.upperArmL] + sk.length[I.forearmL]).toFixed(2), 'HL hip-hock', d('thighL', 'footL').toFixed(2), 'max', (sk.length[I.thighL] + sk.length[I.shinL]).toFixed(2));
a.request('stand'); run(1.5); report('stand2');
// walk with slip measurement
let maxSlip = 0; const anchor = [null, null, null, null];
a.request('walkTo', { x: 60 }).then((r) => console.log('walkTo ->', r));
let tWalk = 0; const states = new Set();
run(4.5, () => {
  tWalk += dt; states.add(a.state);
  for (let i = 0; i < 4; i++) {
    const L = a.gait.legs[i]; const o = 16 * I[paws[i]];
    const pos = [W[o + 12], W[o + 13], W[o + 14]];
    if (L.planted && !a.debug.R.air) { if (!anchor[i]) anchor[i] = pos; else maxSlip = Math.max(maxSlip, Math.hypot(pos[0] - anchor[i][0], pos[1] - anchor[i][1], pos[2] - anchor[i][2])); }
    else anchor[i] = null;
  }
});
report('walked'); console.log('x', a.position.x.toFixed(1), 'facing', a.facing.toFixed(2), 'maxSlip', maxSlip.toFixed(3), 'states', [...states].join(','), 'freq', a.gait.freq.toFixed(2));
await new Promise((r) => setTimeout(r, 10));
