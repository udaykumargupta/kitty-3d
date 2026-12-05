// tools/motion-sitmatch.mjs — [motion] G4: the settled animator home sit (life frozen) vs the look team's model-poses sit
// (ported reference built by the animator from the frozen skeleton). Reports the worst joint distance (cm) and the
// worst bone direction difference (deg), and the pupil. usage: node tools/motion-sitmatch.mjs [--reduced]
import { loadMK } from './motion-load.mjs';
const MK = loadMK(); const S = MK.Skeleton, sk = S.get();
const reduced = process.argv.includes('--reduced');
const rows = [];
for (const from of ['stand', 'wander', 'dance']) {
  const a = MK.Animator.create({ seed: 3, reducedMotion: reduced }); a.setBounds(13, 120); a.setPosition(60, 0); a.request('sit');
  for (let i = 0; i < 240; i++) a.update(1 / 60);
  if (from === 'wander') { a.request('wander', { homeX: 60, seed: 4 }); for (let i = 0; i < 60 * 14 && a.busy; i++) a.update(1 / 60); }
  if (from === 'dance') { a.request('dance', { seed: 2 }); for (let i = 0; i < 60 * 8 && a.busy; i++) a.update(1 / 60); }
  a.debug.lifeScale = 0; a.request('sit'); for (let i = 0; i < 300; i++) a.update(1 / 60);
  const Wr = new Float32Array(16 * sk.count); S.forward(sk, a.debug.SIT.pose, Wr);
  const W = a.world; let dMax = 0, dB = '', aMax = 0, aB = '';
  for (let i = 1; i < sk.count; i++) {
    const o = 16 * i;
    const d = Math.hypot(W[o + 12] - a.position.x - Wr[o + 12], W[o + 13] - Wr[o + 13], W[o + 14] - Wr[o + 14]);
    if (d > dMax) { dMax = d; dB = sk.names[i]; }
    const t = S.tailWorld(sk, W, i), tr = S.tailWorld(sk, Wr, i);
    const u = [t[0] - W[o + 12], t[1] - W[o + 13], t[2] - W[o + 14]], v = [tr[0] - Wr[o + 12], tr[1] - Wr[o + 13], tr[2] - Wr[o + 14]];
    const c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    const ang = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
    if (ang > aMax && !/^(eye|lid|tongue|jaw|ear|whisk)/.test(sk.names[i])) { aMax = ang; aB = sk.names[i]; }
  }
  rows.push({ from, reduced, maxJointCm: +dMax.toFixed(3), worstJoint: dB, maxBoneDeg: +aMax.toFixed(2), worstBone: aB, pupil: +a.pose.pupil.toFixed(3), x: +(a.position.x - 60).toFixed(3), yawDeg: +(a.facing * 57.2958).toFixed(2) });
}
for (const r of rows) console.log(JSON.stringify(r));
const fail = rows.some((r) => r.maxJointCm > 0.2 || r.maxBoneDeg > 2);
console.log(fail ? 'G4 FAIL' : 'G4 OK');
process.exit(fail ? 1 : 0);
