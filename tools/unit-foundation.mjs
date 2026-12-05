import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const ctx = vm.createContext({ console });
ctx.globalThis = ctx;
for (const f of ['extension/engine/math.js', 'extension/kitten/skeleton.js']) vm.runInContext(readFileSync(f, 'utf8'), ctx, { filename: f });
const MK = ctx.MochiKitten; const { quat, mat4, vec3, ray } = MK.math;
const close = (a, b, e = 1e-4) => a.every((x, i) => Math.abs(x - b[i]) < e);
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
// euler convention
const [x, y, z] = [0.3, -0.7, 0.2];
const qy = quat.setAxisAngle([0,0,0,1], [0,1,0], y), qx = quat.setAxisAngle([0,0,0,1], [1,0,0], x), qz = quat.setAxisAngle([0,0,0,1], [0,0,1], z);
const ref = quat.multiply([0,0,0,1], quat.multiply([0,0,0,1], qy, qx), qz);
ok(close(quat.fromEuler([0,0,0,1], x, y, z), ref), 'fromEuler == qY*qX*qZ');
// quat rotate vs mat4
const v = [0.2, 1.3, -0.4];
const m = mat4.fromQuat(mat4.create(), ref);
ok(close(vec3.transformQuat([0,0,0], v, ref), vec3.transformMat4([0,0,0], v, m)), 'transformQuat == mat4');
// invert
const tr = mat4.fromRotationTranslationScale(mat4.create(), ref, [1, 2, 3], [1, 1, 1]);
const inv = mat4.invert(mat4.create(), tr); const id = mat4.multiply(mat4.create(), tr, inv);
ok(close(Array.from(id), Array.from(mat4.create())), 'invert');
// getRotation roundtrip
const qr = mat4.getRotation([0,0,0,1], tr); ok(close(qr, ref) || close(qr, ref.map(c => -c)), 'getRotation');
// lookRotation: +Z maps onto forward
const fwd = vec3.normalize([0,0,0], [1, 0.5, 0.2]); const lq = quat.lookRotation([0,0,0,1], fwd);
ok(close(vec3.transformQuat([0,0,0], [0,0,1], lq), fwd), 'lookRotation');
// fromTo
const a = vec3.normalize([0,0,0], [0.3, -1, 0.1]), b = vec3.normalize([0,0,0], [-0.5, 0.2, 1]);
ok(close(vec3.transformQuat([0,0,0], a, quat.fromTo([0,0,0,1], a, b)), b), 'fromTo');
// perspective/lookAt projection of target to centre
const view = mat4.lookAt(mat4.create(), [0, 10, 60], [0, 8, 0]); const proj = mat4.perspective(mat4.create(), 0.4, 1.5, 1, 500);
const vp = mat4.multiply(mat4.create(), proj, view); const c = vec3.transformMat4([0,0,0], [0, 8, 0], vp);
ok(Math.abs(c[0]) < 1e-5 && Math.abs(c[1]) < 1e-5, 'lookAt target projects to centre');
// ray fromNdc hits sphere at target
const r = ray.fromNdc(mat4.invert(mat4.create(), vp), 0, 0);
ok(ray.sphere(r.origin, r.dir, [0, 8, 0], 1) > 0, 'ray hits sphere'); ok(ray.capsule(r.origin, r.dir, [-3, 8, 0], [3, 8, 0], 0.5) > 0, 'ray hits capsule');
ok(ray.capsule(r.origin, r.dir, [-3, 20, 0], [3, 20, 0], 0.5) < 0, 'ray misses capsule');
// skeleton
const S = MK.Skeleton; const sk = S.get(); const pose = S.createPose(sk);
console.log('bones:', sk.count, sk.names.join(' '));
const world = new Float32Array(16 * sk.count); S.forward(sk, pose, world);
let restOk = true; for (let i = 0; i < sk.count; i++) if (!close(S.jointWorld(world, i), sk.restHead(i))) restOk = false;
ok(restOk, 'identity pose FK = rest heads');
let tailOk = true; for (let i = 0; i < sk.count; i++) if (!close(S.tailWorld(sk, world, i), sk.restTail(i))) tailOk = false;
ok(tailOk, 'identity pose tails = rest tails');
const pal = new Float32Array(16 * sk.count); S.skinning(sk, world, pal);
let palOk = true; for (let i = 0; i < sk.count; i++) if (!close(Array.from(pal.subarray(16*i, 16*i+16)), Array.from(mat4.create()))) palOk = false;
ok(palOk, 'identity pose skin palette = identity');
// convention: +X on upperArmL swings forearm joint backward
S.setEuler(pose, sk.index.upperArmL, 0.6, 0, 0); S.forward(sk, pose, world);
const el = S.jointWorld(world, sk.index.forearmL); ok(el[2] < sk.restHead(sk.index.forearmL)[2], '+X swings limb backward (z ' + el[2].toFixed(2) + ')');
S.resetPose(pose); S.setEuler(pose, sk.index.head, 0.5, 0, 0); S.forward(sk, pose, world);
const nose = S.tailWorld(sk, world, sk.index.head); ok(nose[1] < sk.restTail(sk.index.head)[1], '+X pitches head down');
S.resetPose(pose); S.setEuler(pose, sk.index.head, 0, 0.5, 0); S.forward(sk, pose, world);
ok(S.tailWorld(sk, world, sk.index.head)[0] > 0, '+Y turns head to kitten-left (+X)');
S.resetPose(pose); S.setEuler(pose, sk.index.tail1, 0.5, 0, 0); S.forward(sk, pose, world);
ok(S.jointWorld(world, sk.index.tail3)[1] > sk.restHead(sk.index.tail3)[1], '+X lifts tail');
// skinned vertex check: a point on forearm moves like the bone
S.resetPose(pose); S.setEuler(pose, sk.index.upperArmL, 0.6, 0.1, -0.2); S.forward(sk, pose, world); S.skinning(sk, world, pal);
const fi = sk.index.forearmL; const pt = sk.restTail(fi);
const skinned = vec3.transformMat4([0,0,0], pt, pal.subarray(16*fi, 16*fi+16)); ok(close(skinned, S.tailWorld(sk, world, fi)), 'skin palette moves bind-pose point with bone');
// mirror
ok(sk.names[sk.mirror[sk.index.thighL]] === 'thighR' && sk.names[sk.mirror[sk.index.tail3]] === 'tail3', 'mirror map');
// blend
const p1 = S.createPose(sk), p2 = S.createPose(sk); S.setEuler(p2, 5, 1.0, 0, 0); const out = S.createPose(sk); S.blendPose(out, p1, p2, 0.5);
ok(Math.abs(MK.math.quat.angle(Array.from(out.rot.subarray(20, 24))) - 0.5) < 1e-4, 'blendPose slerp halfway');
console.log(fails ? `${fails} FAILURES` : 'ALL OK');
process.exit(fails ? 1 : 0);
