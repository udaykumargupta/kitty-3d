// tools/motion-ik-test.mjs — [motion] IK sanity checks.
import { loadMK } from './motion-load.mjs';
const MK = loadMK(['engine/math.js', 'kitten/skeleton.js', 'kitten/ik.js']);
const sk = MK.Skeleton.get(), pose = MK.Skeleton.createPose(), W = new Float32Array(16 * sk.count);
MK.Skeleton.forward(sk, pose, W);
const ix = sk.index, fwd = [0, 0, 1], up = [0, 1, 0];
let fail = 0;
const legs = [['fingersL', 0], ['fingersR', 1], ['toesL', 2], ['toesR', 3]];
function check(name, a, b, tol = 0.02) { const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); if (d > tol) { fail++; console.log('FAIL', name, d.toFixed(3), a.map(v=>v.toFixed(2)), b.map(v=>v.toFixed(2))); } else console.log('ok  ', name, d.toFixed(4)); }
for (const [bone, leg] of legs) {
  const rest = sk.restHead(ix[bone]);
  // motion-m1: kitten-scale offsets (the fore limb is ~94 % extended at rest: ±1.2 cm fore, ±3 cm hind)
  const offs = leg < 2 ? [[0, 0, 0], [0, 0, 1.2], [0, 0, -1.2], [0, 1.0, 0.6], [0.3, 0.6, -0.8]] : [[0, 0, 0], [0, 0, 3], [0, 0, -3], [0, 2, 1], [0.5, 1, -2]];
  for (const off of offs) {
    MK.Skeleton.resetPose(pose); MK.Skeleton.forward(sk, pose, W);
    const tgt = [rest[0] + off[0], rest[1] + off[1], rest[2] + off[2]];
    const meta = leg < 2 ? 0.74 : 0.55;
    const r = MK.IK.solveLeg(sk, pose, W, leg, tgt, fwd, up, meta, null).reachRatio;
    MK.Skeleton.forward(sk, pose, W); // full FK must agree with incremental
    check(`${bone} off=${off} reach=${r.toFixed(2)}`, MK.Skeleton.jointWorld(W, ix[bone]), tgt);
  }
}
// yawed body: rotate root 90deg and check
MK.Skeleton.resetPose(pose); MK.Skeleton.setEuler(pose, 0, 0, Math.PI / 2, 0); pose.pos[0] = 10; MK.Skeleton.forward(sk, pose, W);
const t2 = [10 + 2.16, 0.5, -1.45]; MK.IK.solveLeg(sk, pose, W, 0, t2, [1, 0, 0], up, 0.74, null); MK.Skeleton.forward(sk, pose, W);
check('yawed FL', MK.Skeleton.jointWorld(W, ix.fingersL), t2);
for (let i = 0; i < pose.rot.length; i++) if (!Number.isFinite(pose.rot[i])) { fail++; console.log('NaN'); break; }
console.log(fail ? `${fail} FAILURES` : 'ALL OK');
process.exit(fail ? 1 : 0);
