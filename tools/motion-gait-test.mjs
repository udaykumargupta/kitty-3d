// tools/motion-gait-test.mjs — [motion] planner-only sanity check (no IK).
import { loadMK } from './motion-load.mjs';
const MK = loadMK(['engine/math.js', 'kitten/skeleton.js', 'kitten/ik.js', 'kitten/gait.js']);
const g = MK.Gait.create({ pawY: 0.5 });
// motion-m1: kitten-scale neutral (rest knuckles, walking track) and speeds (walk 12.5 cm/s, trot 25 cm/s)
const neutral = new Float64Array([1.2, 0.5, 2.0, -1.2, 0.5, 2.0, 1.2, 0.5, -4.4, -1.2, 0.5, -4.4]);
for (const [gait, v] of [['walk', 12.5], ['trot', 25]]) {
  const body = { x: 0, z: 0, yaw: Math.PI / 2, vx: 0, vz: 0, yawRate: 0, speed: 0, gait, allowStep: true };
  g.reset(body, body.yaw, neutral);
  const seq = []; g.onStep = (i) => seq.push(i);
  let maxOff = 0; const dt = 1 / 60;
  for (let f = 0; f < 600; f++) {
    const t = f * dt; const sp = t < 0.5 ? v * t / 0.5 : t > 7 ? Math.max(0, v * (1 - (t - 7) / 0.5)) : v;
    body.speed = sp; body.vx = sp; body.x += sp * dt;
    g.update(dt, body, neutral);
    if (t > 1 && t < 7) for (let i = 0; i < 4; i++) { const n = [0,0,0]; const c = Math.cos(body.yaw), s = Math.sin(body.yaw); n[0] = body.x + c*neutral[3*i] + s*neutral[3*i+2]; maxOff = Math.max(maxOff, Math.abs(g.legs[i].pos[0] - n[0])); }
  }
  // lateral sequence check (walk): HL → FL → HR → FR  = legs 2 0 3 1
  if (gait === 'walk') { const o = seq.slice(4, 16).join(''); console.log('walk order', /^(2031)+|^(0312)+|^(3120)+|^(1203)+/.test(o) ? 'lateral-sequence OK' : 'UNEXPECTED ' + o); }
  console.log(gait, 'freq', g.freq.toFixed(2), 'steps', g.steps, 'order', seq.slice(4, 16).join(''), 'max paw offset from neutral(x)', maxOff.toFixed(2), 'active', g.active, 'final err', g.legs.map(l=>l.err.toFixed(2)).join(','));
  g.steps = 0;
}
