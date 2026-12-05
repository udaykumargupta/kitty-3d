#!/usr/bin/env node
// tools/build-mesh.mjs — [model] offline generator of extension/kitten/mesh-data.js (Node >= 22, node: built-ins only).
//
// The kitten's skin is sculpted as a signed distance field (SDF) of ellipsoids and round cones, each tied to a
// bone of the FROZEN skeleton (extension/kitten/skeleton.js) and blended with smooth-min. Then:
//   1. surface nets mesh the SDF; vertices are projected back onto the zero set and tangentially relaxed;
//   2. skin weights come from the primitives themselves (soft-min influence x per-primitive bone or chain
//      weights with smooth joint transitions), are smoothed over the mesh, cut to the top 4 and normalised;
//      the jaw gets an explicit weight field plus a real topological mouth cut along the lip line;
//   3. the mouth pocket (palate + floor), the ears (thin cupped solids) and the eyelids (spherical shells
//      around the eyeballs on the orbit profile, margin on the cornea, stretching from the lid bone to the head bone)
//      are generated parametrically and appended; the face skin is carved to the lid profile (sdOrbit);
//   4. per vertex we bake fur length, comb direction, fluff (how much the fur stands up), strand density,
//      ray-marched ambient occlusion, white-spotting potential, siamese "point" potential, a part code and a
//      bare-skin mask;
//   5. everything is quantised and base64'd into MK.MeshData (see the header of the generated file).
//
// Usage: node tools/build-mesh.mjs [--res=0.25] [--quick] [--out=extension/kitten/mesh-data.js]
import vm from 'node:vm';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));
const RES = Number(ARGS.res || 0.2);
const QUICK = !!ARGS.quick;
const OUT = path.resolve(ROOT, ARGS.out || 'extension/kitten/mesh-data.js');
const T0 = Date.now();
const log = (...a) => console.log(`[build-mesh ${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);

// ------------------------------------------------------------------ frozen skeleton
const ctx = vm.createContext({ console });
ctx.globalThis = ctx;
for (const f of ['extension/engine/math.js', 'extension/kitten/skeleton.js']) {
  vm.runInContext(readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
}
const MK = ctx.MochiKitten;
const SK = MK.Skeleton.get();
const BI = (name) => {
  const i = SK.index[name];
  if (i === undefined) throw new Error(`unknown bone ${name}`);
  return i;
};
const HEAD = (n) => Array.from(SK.restHead(BI(n)));
const TAIL = (n) => Array.from(SK.restTail(BI(n)));
const RADIUS = (n) => SK.radius[BI(n)];
// [push-r3 anatomy] round-3 body map (skeleton landmarks.pattern.r3): B3 = round 2 -> round 3 (torso literals below are
// round-2 points), R3inv = round 3 -> round 2 (body thresholds of the attribute bake; first stage of patP)
const R3P = SK.landmarks.pattern.r3;
const B3 = (p) => [p[0],
  p[1] >= R3P.legTop ? p[1] - R3P.drop : (p[1] > 0.5 ? 0.5 + (p[1] - 0.5) * (R3P.legTop - R3P.drop - 0.5) / (R3P.legTop - 0.5) : p[1]),
  R3P.zc + (p[2] - R3P.zc) * R3P.zs];
const R3inv = (p) => [p[0],
  p[1] >= R3P.legTop - R3P.drop ? p[1] + R3P.drop : (p[1] > 0.5 ? 0.5 + (p[1] - 0.5) * (R3P.legTop - 0.5) / (R3P.legTop - R3P.drop - 0.5) : p[1]),
  p[2] < R3P.tailZ ? R3P.tailZ2 + (p[2] - R3P.tailZ) * R3P.tailS : R3P.zc + (p[2] - R3P.zc) / R3P.zs];

// ------------------------------------------------------------------ small math
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mx = (a) => [-a[0], a[1], a[2]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const tangentProject = (v, n) => sub(v, mul(n, dot(v, n)));
/** Orthonormal frame whose first axis is `a`, second as close as possible to `hint`. */
function frame(a, hint = [0, 0, 1]) {
  const x = norm(a);
  let y = tangentProject(hint, x);
  if (len(y) < 1e-6) y = tangentProject([1, 0, 0], x);
  y = norm(y);
  return [x, y, cross(x, y)];
}

// ------------------------------------------------------------------ SDF primitives
function sdEllipsoid(c, r, axes) {
  const [ax, ay, az] = axes || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const [rx, ry, rz] = r;
  return (x, y, z) => {
    const px = x - c[0], py = y - c[1], pz = z - c[2];
    const lx = (px * ax[0] + py * ax[1] + pz * ax[2]) / rx;
    const ly = (px * ay[0] + py * ay[1] + pz * ay[2]) / ry;
    const lz = (px * az[0] + py * az[1] + pz * az[2]) / rz;
    const k0 = Math.sqrt(lx * lx + ly * ly + lz * lz);
    const k1 = Math.sqrt((lx / rx) * (lx / rx) + (ly / ry) * (ly / ry) + (lz / rz) * (lz / rz));
    if (k1 < 1e-9) return -Math.min(rx, ry, rz);
    return (k0 * (k0 - 1)) / k1;
  };
}
// iq's exact round cone (capsule with different end radii)
function sdRoundCone(a, b, r1, r2) {
  const ba = sub(b, a);
  const l2 = dot(ba, ba);
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  return (x, y, z) => {
    const pax = x - a[0], pay = y - a[1], paz = z - a[2];
    const yy = pax * ba[0] + pay * ba[1] + paz * ba[2];
    const zz = yy - l2;
    const qx = pax * l2 - ba[0] * yy, qy = pay * l2 - ba[1] * yy, qz = paz * l2 - ba[2] * yy;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = yy * yy * l2;
    const z2 = zz * zz * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1;
  };
}
const sdSphere = (c, r) => (x, y, z) => Math.hypot(x - c[0], y - c[1], z - c[2]) - r;
function smin(a, b, k) {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
const smax = (a, b, k) => -smin(-a, -b, k);

// ------------------------------------------------------------------ chains (smooth weights along bone chains)
const CHAINS = {};
function defChain(id, segs, hw) {
  // segs: [bone, a, b, hwStart?] — hwStart overrides the transition half-width at this segment's start joint
  CHAINS[id] = { id, hw, segs: segs.map(([bone, a, b, hwS]) => ({ bone: BI(bone), a, b, len: dist(a, b), hw: hwS })) };
}
function mirrorChain(id, newId) {
  const c = CHAINS[id];
  CHAINS[newId] = {
    id: newId, hw: c.hw,
    segs: c.segs.map((s) => ({ bone: SK.mirror[s.bone], a: mx(s.a), b: mx(s.b), len: s.len, hw: s.hw })),
  };
}
defChain('spine', [
  ['pelvis', B3([0, 6, -6.4]), HEAD('spine1')],
  ['spine1', HEAD('spine1'), HEAD('spine2')],
  ['spine2', HEAD('spine2'), HEAD('chest')],
  ['chest', HEAD('chest'), HEAD('neck')],
  ['neck', HEAD('neck'), HEAD('head')],
  ['head', HEAD('head'), TAIL('head')],
], 1.1);
defChain('frontL', [
  ['scapulaL', HEAD('scapulaL'), HEAD('upperArmL')],
  ['upperArmL', HEAD('upperArmL'), HEAD('forearmL')],
  ['forearmL', HEAD('forearmL'), HEAD('handL')],
  ['handL', HEAD('handL'), HEAD('fingersL')],
  ['fingersL', HEAD('fingersL'), TAIL('fingersL')],
], 0.45);
defChain('hindL', [
  ['pelvis', B3([1.35, 6.55, -6.0]), HEAD('thighL')],
  ['thighL', HEAD('thighL'), HEAD('shinL'), 1.2],
  ['shinL', HEAD('shinL'), HEAD('footL')],
  ['footL', HEAD('footL'), HEAD('toesL')],
  ['toesL', HEAD('toesL'), TAIL('toesL')],
], 0.45);
mirrorChain('frontL', 'frontR');
mirrorChain('hindL', 'hindR');
{
  const segs = [['pelvis', B3([0, 6.15, -5.0]), HEAD('tail1')]];
  for (let i = 1; i <= SK.TAIL_SEGMENTS; i++) segs.push([`tail${i}`, HEAD(`tail${i}`), TAIL(`tail${i}`)]);
  defChain('tail', segs, 0.6);
}

/** Smooth weights along a chain: soft-min over segments, half-width `hw` cm transitions at the joints. */
function chainWeights(ch, p, out, scale) {
  const n = ch.segs.length;
  const ds = new Array(n);
  const ts = new Array(n);
  let dmin = Infinity;
  for (let k = 0; k < n; k++) {
    const s = ch.segs[k];
    const ab = sub(s.b, s.a);
    const t = clamp(dot(sub(p, s.a), ab) / dot(ab, ab), 0, 1);
    const d = dist(p, lerp3(s.a, s.b, t));
    ds[k] = d; ts[k] = t;
    if (d < dmin) dmin = d;
  }
  let tot = 0;
  const segW = ds.map((d) => { const w = Math.exp(-(d - dmin) / 0.3); tot += w; return w; });
  const share = (delta, hw) => 0.5 * (1 - smoothstep(0, hw, delta));
  for (let k = 0; k < n; k++) {
    const sw = (segW[k] / tot) * scale;
    if (sw < 1e-4) continue;
    const s = ch.segs[k];
    const wPrev = k > 0 ? share(ts[k] * s.len, s.hw ?? ch.hw) : 0;
    const wNext = k < n - 1 ? share((1 - ts[k]) * s.len, ch.segs[k + 1].hw ?? ch.hw) : 0;
    const wSelf = Math.max(0, 1 - wPrev - wNext);
    if (wPrev) out[ch.segs[k - 1].bone] = (out[ch.segs[k - 1].bone] || 0) + sw * wPrev;
    if (wNext) out[ch.segs[k + 1].bone] = (out[ch.segs[k + 1].bone] || 0) + sw * wNext;
    out[s.bone] = (out[s.bone] || 0) + sw * wSelf;
  }
}

// ------------------------------------------------------------------ the sculpt
// Each primitive: { name, sd, k (smooth-min radius when unioned), w: {bone}|{chain}, side }
const PRIMS = [];
const SUBS = [];
function prim(p) {
  PRIMS.push(p);
  if (p.side === 'L') PRIMS.push(p.mirror());
}
function ell(name, c, r, k, w, opts = {}) {
  const make = (cc, axes, ww, nm) => ({
    name: nm, kind: 'ell', c: cc, r, axes, k, w: ww, sd: sdEllipsoid(cc, r, axes), side: opts.side || null,
    bound: Math.max(...r),
  });
  const p = make(c, opts.axes || null, w, name);
  if (opts.side === 'L') {
    p.mirror = () => {
      const m = make(mx(c), opts.axes ? opts.axes.map(mx) : null, mirrorW(w), name.replace(/L$/, 'R'));
      m.side = 'R';
      return m;
    };
  }
  prim(p);
}
function cone(name, a, b, ra, rb, k, w, opts = {}) {
  const make = (aa, bb, ww, nm) => ({
    name: nm, kind: 'cone', a: aa, b: bb, ra, rb, k, w: ww, sd: sdRoundCone(aa, bb, ra, rb), side: opts.side || null,
  });
  const p = make(a, b, w, name);
  if (opts.side === 'L') {
    p.mirror = () => {
      const m = make(mx(a), mx(b), mirrorW(w), name.replace(/L$/, 'R'));
      m.side = 'R';
      return m;
    };
  }
  prim(p);
}
function mirrorW(w) {
  if (w.bone) return { bone: MK.Skeleton.mirrorName(w.bone) };
  if (w.chain) return { chain: w.chain.replace(/L$/, 'R') };
  return w;
}

// Proportions: a ~7 week kitten (REALISM.md section 3, artifacts/anatomy/measurements.md). Body primitives hang off
// the skeleton's joints; the head is sculpted in HEAD-LOCAL coordinates around LM.HO (midpoint of the eye centres).
const LM = SK.landmarks;
const HO = Array.from(LM.HO);
// [push-r2 anatomy] head-local cm are scaled by the skeleton's headScale (head x1.15 in round 2): use hp() for
// positions and hs() for radii / blend widths of every head primitive
const HSC = LM.headScale || 1;
const hp = (x, y, z) => [HO[0] + HSC * x, HO[1] + HSC * y, HO[2] + HSC * z];
const hs = (r) => (Array.isArray(r) ? r.map((v) => v * HSC) : r * HSC);
// v1 head constants (mouth pocket, teeth, attribute masks) were authored around the v1 eye line at 1.33x this size;
// OH maps such a point into the new head (uniform scale about the eye line).
const OLD_HO = [0, 15.85, 12.75], HS = 0.75 * HSC;
// the lower face (below the eye line) is 15% longer than v1's: a lower nose and mouth, like the references
const OHy = (y) => HO[1] + (y - OLD_HO[1]) * (y < OLD_HO[1] ? HS * 1.15 : HS);
const OH = (p) => [HO[0] + (p[0] - OLD_HO[0]) * HS, OHy(p[1]), HO[2] + (p[2] - OLD_HO[2]) * HS];
const OHz = (z) => HO[2] + (z - OLD_HO[2]) * HS;
// [push-r5 anatomy] JS twin of engine/shaders.js faceUnwarp(): round-5 lower face -> its round-4 place (skeleton
// landmarks.pattern.face). Every round-4 mask (coat masks via patP, and the OH-based bake masks below) reads unwarped points.
function faceUnwarp(p0) {
  const F = LM.pattern.face, S = LM.headScale;
  const q = [(p0[0] - HO[0]) / S, (p0[1] - HO[1]) / S, (p0[2] - HO[2]) / S];
  if (q[1] > F.yNew[0] || q[1] < F.yNew[5]) return p0;
  const w = (1 - smoothstep(F.x0, F.x1, Math.abs(q[0]))) * smoothstep(F.z0, F.z1, q[2]);
  if (w <= 0) return p0;
  let yo = q[1];
  for (let i = 0; i < 5; i++) if (q[1] <= F.yNew[i] && q[1] >= F.yNew[i + 1]) yo = mix(F.yOld[i], F.yOld[i + 1], (q[1] - F.yNew[i]) / (F.yNew[i + 1] - F.yNew[i]));
  const dz = w * F.dz * smoothstep(F.dzY0, F.dzY1, q[1]) * (1 - F.dzK * smoothstep(F.dzY1, F.dzY2, q[1]));
  return [p0[0], HO[1] + S * mix(q[1], yo, w), p0[2] + S * dz];
}
// [push-r2 anatomy] JS twin of engine/shaders.js patP(): current bind point -> round-1 "pattern space" of the coat masks
function patP(pIn) {
  const p0 = faceUnwarp(pIn);
  const P = LM.pattern;
  const p = R3inv(p0);
  let by = p[1], bz;
  const tz = p[2] - P.tailZ;
  if (tz < 0) {
    const s = -tz;
    bz = P.tailZOld + tz * P.tailS;
    by += 0.1316 * s + 0.0303 * s * s - 0.1304 * P.tailS * s;
  } else bz = P.zc + (p[2] - P.zc) / P.zs;
  by = by >= P.legTop ? by + P.drop : (by > 0.5 ? 0.5 + (by - 0.5) * (P.legTop + P.drop - 0.5) / (P.legTop - 0.5) : by);
  const S = P.headScale;
  const hq = [(p0[0] - HO[0]) / (S * 2.5), (p0[1] - HO[1] + 0.1 * S) / (S * 2.3), (p0[2] - HO[2] + 0.85 * S) / (S * 2.4)];
  const wH = 1 - smoothstep(0.85, 1.1, len(hq));
  const hpp = [P.hoOld[0] + (p0[0] - HO[0]) / S, P.hoOld[1] + (p0[1] - HO[1]) / S, P.hoOld[2] + (p0[2] - HO[2]) / S];
  return [mix(p[0], hpp[0], wH), mix(by, hpp[1], wH), mix(bz, hpp[2], wH)];
}
const EYE_L = HEAD('eyeL');
const EYE_R = HEAD('eyeR');
const EYE_RADIUS = RADIUS('eyeL');
const NOSE_TIP = Array.from(LM.noseTip);

// --- torso: deep round rib cage, pot belly, round rump, nearly level back, short thick neck under the ruff
// [push-r2 anatomy] body 0.55 cm lower (shorter legs) and the torso 6% shorter in z than round 1
// a deeper, rounder barrel with a soft pot belly; the rump rounds off into the tail (round 2)
ell('ribcage', B3([0, 4.72, 0.5]), [1.95, 2.08, 2.2], 0, { chain: 'spine' });
ell('abdomen', B3([0, 4.5, -2.15]), [2.12, 2.2, 2.05], 1.1, { chain: 'spine' });
ell('rump', B3([0, 4.72, -4.15]), [1.98, 1.92, 1.8], 1.1, { chain: 'spine' });
cone('backline', B3([0, 5.72, -4.95]), B3([0, 5.95, 1.23]), 0.8, 0.75, 1.0, { chain: 'spine' });
ell('brisket', B3([0, 4.0, 1.88]), [1.4, 1.45, 1.1], 1.0, { chain: 'spine' });
cone('neck', B3([0, 5.3, 1.79]), hp(0, -0.6, -1.85), 1.5725, 1.4875 * HSC, 1.1, { chain: 'spine' });
ell('nape', B3([0, 6.5, 1.72]), [1.55, 1.2, 1.3], 0.9, { chain: 'spine' });
ell('throat', B3([0, 5.4, 2.82]), [1.55, 1.3, 1.15], 1.3, { chain: 'spine' });
// --- head: domed cranium with a broad forehead, brow ridges over the eyes, temples and full cheeks, a very short
// muzzle of two round whisker pads, a short bridge with a slight stop, small nose, small receding chin
ell('cranium', hp(0, 0.6, -1.05), hs([2.2800000000000002, 2.2199999999999998, 2.0]), hs(0.75), { bone: 'head' });   // [push-r9 face] taller, slightly narrower: an egg dome, not a box
ell('forehead', hp(0, 0.6000000000000001, -0.45), hs([1.75, 1.1, 1.0]), hs(0.7), { bone: 'head' });
ell('crown', hp(0, 1.0999999999999999, -0.85), hs([1.75, 1.0999999999999999, 1.25]), hs(0.7), { bone: 'head' });   // [push-r8 repair] back to the r6 dome (the r8 lift drew a flat boxy plateau between the ears)
//   // [push-r8 face] (r7 port f) the dome rises above the cranium between the ears (broad: no hard lump at page size)   // [push-r6 repair] domed skull top between the ears (the flat cranium + filled temples read as a rounded box)
const RND = 1.0;
const REF = 0.3;   // [face-sample] flatter face, fluffier round head, smaller ears   // [face-sample] rounder face (fuller cheeks and jaw)
ell('face', hp(0, -0.25, -0.38), hs([1.95 + 0.12 * RND, 1.2 + 0.06 * RND, 1.02 + 0.12 * REF]), hs(0.6), { bone: 'head' });
// [push-r6 anatomy] temples raised and set back (was hp(1.55,-0.25,-0.58) r .92/.85/1 blend .5): fills the side of the cranium
// between brow and ear base (no pinch above the eyes) and no longer swells past the far eye in 3/4
ell('templeL', hp(1.32, -0.15, -0.95), hs([0.85, 0.8, 0.95]), hs(0.6), { bone: 'head' }, { side: 'L' });   // [push-r10 face] x 1.42 -> 1.32, y -0.02 -> -0.15 (cranium x 1.86 -> 1.78, y +0.06): the upper-outer corners subtracted, one dome from ear base to ear base   // [push-r9 face] down and in: no square upper corner
// [push-r2 anatomy] zygomatic arch behind/below the outer eye corner: the far eye stays inside the face in 3/4
ell('zygomaL', hp(1.8, -0.45, -0.42), hs([0.8, 0.5, 0.62]), hs(0.55), { bone: 'head' }, { side: 'L' });   // [push-r5 anatomy] larger, cheekbone at eye level; [push-r6 anatomy] back 0.22, x r -10 %, softer (3/4 pouch, ridge behind the eye)
// [push-r2 face] lateral orbital rim beside the outer eye corner: with the wider-open lids the far eye stays inside the 3/4 outline
// [push-r4 repair] follows the round-4 eyeball (r 0.6 -> 0.7 head units reaches x ~1.75): the rim moves out and grows so the
// far eye and its lateral lid skin stay inside the 3/4 outline (they bulged past it as a bald pale bump)
ell('orbitL', hp(1.72, -0.25, -0.16), hs([0.35, 0.58, 0.5]), hs(0.38), { bone: 'head' }, { side: 'L' });   // [push-r9 repair] back to the r6 orbit: r9's wider/forward orbit raised a pale lump + notch at the outer canthus (front view). Was [push-r9 face] r [.42,.62,.56], 0.06 forward: lid skin + short fur cover the far eye's outer edge in 3/4   // [push-r6 anatomy] back 0.1, slimmer (far outline hugs the far eye)
// [push-r5 anatomy] a gentle brow shelf over the middle and outer eye (front ~ level with the upper lid), inner end high
// and open (an inner-brow mass reads as a frown)
ell('browL', hp(1.12, 0.44999999999999996, -0.02), hs([0.6, 0.3, 0.68]), hs(0.3), { bone: 'head' }, { side: 'L' });   // [push-r12 face] 0.06 forward, 0.04 out, 0.02 down: the brow hoods the upper lid (eye sits in the face, not on it)
// [push-r5 anatomy] apple cheeks at eye level (baby fat) instead of low jowls: the head is a soft wedge
// [push-r6 anatomy] smaller, further in and lower, crisper blend (0.9 inflated a hamster pouch past the far eye in 3/4)
ell('cheekL', hp(1.18 + 0.1 * RND, -0.66 - 0.05 * RND, -0.95 + 0.05 * RND + 0.22 * REF), hs([0.84 + 0.16 * RND, 0.72 + 0.12 * RND, 1.0 + 0.2 * REF]), hs(0.6), { bone: 'head' }, { side: 'L' });
ell('muzzle', hp(0, -1.34, 0.52), hs([0.72, 0.45, 0.66]), hs(0.42), { bone: 'head' });   // [push-r5 anatomy] shorter (y r 0.55 -> 0.45): no tall pillow under the nose
ell('padL', Array.from(LM.padL), Array.from(LM.padR), hs(0.22), { bone: 'head' }, { side: 'L' });
// [push-r1 face] the bridge stands further forward between the eyes (a wedge face; hides part of the far eye in 3/4)
// [push-r2 anatomy] narrower and set back at the eyes (a stop), running forward-down to a nose that projects more
// [push-r4 anatomy] narrower between the eyes (0.42 -> 0.3): the bigger eyes keep a clean, pointed inner corner
// [push-r5 anatomy] the nose comes down 0.18 (no extra projection); the bridge starts lower (a shallow stop, crisper blend)
// and is two slim cones side by side, so it has a flat top plane and two side planes that narrow into the leather
cone('bridgeL', hp(0.09, -0.05, 0.6), hp(0.07, -0.92, 1.28), hs(0.25), hs(0.18), hs(0.3), { bone: 'head' }, { side: 'L' });
// the sides of the lowered nose slope smoothly into the cheeks (no valley between the bridge and the face)
ell('snout', hp(0, -0.95, 0.72), hs([0.48, 0.34, 0.55]), hs(0.22), { bone: 'head' });
// nose: leather pad + two alae (nostril wings); a faint philtrum groove runs from the nose to the lip (SUBS below)
ell('nose', hp(0, -1.0125, 1.33), hs([0.3875, 0.2375, 0.1687]), hs(0.2750), { bone: 'head' });   // [push-r6 face] z r 0.18 -> 0.15, back 0.03, softer seat: the leather sat on the snout as a separate bead
ell('alaL', hp(0.1625, -1.0875, 1.34), hs([0.0300, 0.0250, 0.0300]), hs(0.1000), { bone: 'head' }, { side: 'L' });
// [push-r1 face] smaller chin, set back and up under the pads (was LM.chin, r 0.4/0.3/0.42): kittens have a tiny receding chin
ell('chin', hp(0, -1.85, 0.04), hs([0.21749999999999997, 0.14250000000000002, 0.23249999999999998]), hs(0.4), { bone: 'head' });   // [push-r8 repair] blend .24 -> .4: the chin tapers into the throat (no hard lower rim / slab)
//   // [push-r8 face] (r7 port) back 0.08: tucked under the pads (no lip ledge / pout)   // [push-r5 anatomy] up 0.13, smaller; [push-r5 face] back 0.08 under the pads
// [push-r5 anatomy] lower lip tucked right behind and under the pads (no cavity under the raised pads)
ell('lowerLip', hp(0, -1.74, 0.2), hs([0.36, 0.17, 0.36]), hs(0.4), { bone: 'head' });   // [push-r9 face] narrower, rounder, softer (no wide flat-bottomed lip slab)
// [push-r9 face] submandibular ramp: the underside of the jaw slopes from the chin back/down into the throat (no flat bottom edge)
cone('submandible', hp(0, -1.95, -0.05), hp(0, -2.35, -1.5), hs(0.3), hs(0.75), hs(0.6), { bone: 'head' });   // [push-r8 repair] blend .2 -> .32: no flat shelf under the pads
//   // [push-r8 face] (r7 port) back 0.13, slimmer: tucked behind/under the pads   // [push-r5 face] narrower and further back (0.74/0.42 drew a wide lip ledge under the pads: 'duck bill')
// [push-r5 anatomy] the side of the lower jaw under the raised cheeks (masseter / lip corner): no open hollow beside the mouth
ell('jowlL', hp(0.78 + 0.12 * RND, -1.52, -0.28), hs([0.58 + 0.14 * RND, 0.42 + 0.08 * RND, 0.82]), hs(0.5), { bone: 'head' }, { side: 'L' });   // [push-r6 anatomy] kept: a smaller jowl opened the mouth corners (dark slit beside the pads)
cone('mandibleL', hp(0.8, -1.82, -1.54), hp(0.25, -1.88, -0.22), hs(0.38), hs(0.24), hs(0.38), { bone: 'head' }, { side: 'L' });   // [push-r5 anatomy] follows the higher chin
ell('earBaseL', hp(1.45, 1.12, -1.4), hs([0.66, 0.46, 0.62]), hs(0.6), { bone: 'head' }, { side: 'L' });   // [push-r9 face] narrower, 0.08 in: the crown curves into the ear base
const PAW_F = [HEAD('fingersL')[0], 0.4, 0.5 * (HEAD('fingersL')[2] + TAIL('fingersL')[2])];
const PAW_H = [HEAD('toesL')[0], 0.4, 0.5 * (HEAD('toesL')[2] + TAIL('toesL')[2])];
// --- front legs: short soft columns, a visible wrist, round plump paws with four toes
function toes(name, chain, c, side, sc = 1) {
  // four toe pads fanned across the front of the paw (outer toes set back), small blends keep the creases
  const offs = [-0.4, -0.135, 0.135, 0.4].map((o) => o * sc);   // [push-r3 body] paws ~8% smaller; [push-r4 anatomy] sc
  offs.forEach((o, k) => {
    const back = Math.abs(o) > 0.3 * sc ? 0.17 * sc : 0;
    ell(`${name}${k}L`, [c[0] + o, 0.23 * sc, c[2] + (0.37 - back) * sc], [0.19, 0.23, 0.23].map((r) => r * sc), 0.12 * sc, { chain }, { side });
  });
}
{
  const sA = HEAD('scapulaL'), sB = HEAD('upperArmL');
  ell('shoulderL', lerp3(sA, sB, 0.45), [1.35, 1.0, 0.72], 0.7, { chain: 'frontL' },
    { side: 'L', axes: frame(sub(sA, sB), [0, 0, 1]) });
  cone('upperArmL', HEAD('upperArmL'), HEAD('forearmL'), 1.05, 0.8, 0.65, { chain: 'frontL' }, { side: 'L' });
  cone('forearmL', HEAD('forearmL'), HEAD('handL'), 0.82, 0.62, 0.25,   /* [push-r4 anatomy] +8% */   /* [push-r2 anatomy] chunkier ([push-r3 body] +5%; +10% made 2 extra non-manifold edges) */ { chain: 'frontL' }, { side: 'L' });
  ell('elbowL', add(HEAD('forearmL'), [0, -0.04, -0.22]), [0.52, 0.55, 0.52], 0.25, { chain: 'frontL' }, { side: 'L' });
  cone('wristL', HEAD('handL'), HEAD('fingersL'), 0.45, 0.5, 0.18, { chain: 'frontL' }, { side: 'L' });
  const pc = PAW_F;
  ell('pawL', [pc[0], pc[1] * 0.92, pc[2]], [0.6, 0.37, 0.62], 0.2, { chain: 'frontL' }, { side: 'L' });   // [push-r3 body] ~8% smaller (no bulb paws); [push-r4 anatomy] x0.91
  toes('toeF', 'frontL', pc, 'L', 0.91);
}
// --- hind legs: full round thigh, high hock, plump paw
{
  const tA = HEAD('thighL'), tB = HEAD('shinL');
  ell('haunchL', add(lerp3(tA, tB, 0.42), [0.04, 0.04, -0.35]), [1.95, 1.6, 1.1], 0.7, { chain: 'hindL' },
    { side: 'L', axes: frame(sub(tB, tA), [0, 0, 1]) });
  cone('shinL', HEAD('shinL'), HEAD('footL'), 0.84, 0.5, 0.35, { chain: 'hindL' }, { side: 'L' });
  ell('calfL', add(lerp3(HEAD('shinL'), HEAD('footL'), 0.32), [0, 0, -0.25]), [0.88, 0.5, 0.58], 0.3, { chain: 'hindL' },
    { side: 'L', axes: frame(sub(HEAD('footL'), HEAD('shinL')), [0, 0, -1]) });
  cone('hockL', HEAD('footL'), HEAD('toesL'), 0.4, 0.45, 0.18, { chain: 'hindL' }, { side: 'L' });
  ell('heelL', add(HEAD('footL'), [0, 0.04, -0.13]), [0.36, 0.37, 0.36], 0.14, { chain: 'hindL' }, { side: 'L' });
  const pc = PAW_H;
  ell('hindPawL', [pc[0], pc[1] * 0.92, pc[2]], [0.58, 0.37, 0.61], 0.2, { chain: 'hindL' }, { side: 'L' });   // [push-r3 body] ~8% smaller; [push-r4 anatomy] x0.92
  toes('toeH', 'hindL', pc, 'L', 0.92);
}
// --- tail (~55% of the body), thick at the root, tapering to a rounded tip
{
  // [push-r2 anatomy] shorter (6.1 cm) and thinner, carried low
  cone('tailRoot', B3([0, 5.45, -5.17]), HEAD('tail2'), 0.7, 0.5, 0.5, { chain: 'tail' });
  const n = SK.TAIL_SEGMENTS;
  const rOf = (i) => mix(0.5, 0.26, Math.pow(i / n, 1.1));
  for (let i = 1; i <= n; i++) {
    cone(`tail${i}`, HEAD(`tail${i}`), TAIL(`tail${i}`), rOf(i - 1), rOf(i), 0.12, { chain: 'tail' });
  }
}
// --- eye sockets: an almond-shaped opening (matching the eyelid edges) into a spherical cavity
// [push-r13 face] the eye sits EYE_SET radii back along its own axis (skeleton untouched); must match extension/kitten/model.js eyeFrame EYE_SET
const EYE_SET = 0.06;   // [push-r13 repair] 0.12 -> 0.06: the deeper set-back narrowed the opening ~6% and read wary on tabbies
const SOCKET_R = EYE_RADIUS + 0.11;   // eyeball (0.97R + 0.055 cornea) < lids (R+0.045..R+0.085) < socket
// [push-r1 face] upper 0.5 -> 0.44: the upper lid overlaps the top of the iris at rest (almond, not a round marble)
// [push-r2 face] wide-eyed kitten: upper 0.44 -> 0.68 (lid rests on the iris top), lower 0.44 -> 0.56, tilt 0.11 -> 0.05
// [push-r4 anatomy] wider almond: lateral lamMax 0.92 -> 1.1 (expLat 0.62: a pointed outer corner), medial lamMed 0.8 (the inner corner closes where the face
// still lies on the eye, so it is a pointed canthus, not a skin wall),  corner exponent 0.55 -> 0.4 (keeps its width into the corners), tilt 0.05 -> 0.08,
// no medial notch (it showed the eyeball beside the lids). exp/notch are read by engine/shaders.js EYE_VS via MeshData.eye.lid.
// [push-r5 anatomy] round coin -> round almond (h/w ~0.82): a little less height, corners formed by the lids meeting (higher
// exponents), a slight outer lift and a small medial dip; the upper lid stays a high arch over the pupil
const LID = { lamMax: 1.2, lamMed: 0.8, upper: 0.6, lower: 0.52, tilt: 0.1, exp: 0.45, expLat: 0.85, notch: 0, rOut: EYE_RADIUS + 0.085, rIn: EYE_RADIUS + 0.055 };   // [push-r1 face] thinner rolled rim (0.03 cm)
function eyeFrameB(side) {
  const L = side > 0 ? 'L' : 'R';
  const C0 = HEAD(`eye${L}`);
  const F = norm(sub(TAIL(`eye${L}`), C0));
  const C = sub(C0, mul(F, EYE_SET * EYE_RADIUS));   // [push-r13 face] eyeball, cornea, lids and orbit carve seated back along the eye axis
  const U = norm(tangentProject([0, 1, 0], F));
  let S = norm(cross(U, F));
  if (dot(S, [side, 0, 0]) < 0) S = mul(S, -1);   // lateral
  return { C, F, U, S };
}
// [push-r3 face] orbit: the face skin is carved down to a surface that follows the eyelids (margin on the cornea, rising
// smoothly to the uncarved face), so there is no cavity, no ragged prism wall and no step: fur meets the eye.
// Lid profile P(lam, x): x = angular distance (rad) beyond the lid edge on the eye sphere; the lids are built on P and
// the skin sits 0.035 below P near the margin (hidden by the lid) and 0.02 above it further out (covers the lid).
const CORNEA = { bulge: 0.12, thetaC: 1.06 };   // [push-r4 anatomy] 0.95 -> 1.06: the iris fills the wider opening (corners clip it: almond over a round iris)   // must match extension/kitten/model.js eyes()
function sdfNoSub(x, y, z) {
  let d = 1e9;
  for (let i = 0; i < PRIMS.length; i++) d = smin(d, PRIMS[i].sd(x, y, z), PRIMS[i].k);
  return d;
}
const ORB = {};
const ORBIT_CAP = EYE_RADIUS + 0.6;   // the orbit carve never reaches further than this from the eye centre
// [push-r4 anatomy] medially (toward the bridge) the bigger eye sits deeper under the face: a larger cap there, and the
// carve fades out by angle (not by depth), so the inner corner is one smooth fold instead of carved/uncarved islands
const capOf = (lam) => ORBIT_CAP;
const medFade = (lam) => 1 - smoothstep(LID.lamMed - 0.1, LID.lamMed + 0.03, -lam);
function orbitOf(side) {
  if (ORB[side]) return ORB[side];
  const { C, F, U, S } = eyeFrameB(side);
  const dir = (lam, beta) => add(add(mul(F, Math.cos(beta) * Math.cos(lam)), mul(S, Math.cos(beta) * Math.sin(lam))), mul(U, Math.sin(beta)));
  const corneaR = (d) => { const th = Math.acos(clamp(dot(d, F), -1, 1)); return EYE_RADIUS * 0.97 + (th < CORNEA.thetaC ? CORNEA.bulge * Math.pow(1 - th / CORNEA.thetaC, 1.4) : 0); };
  const rayR = (d) => {
    let r0 = 0.5;
    for (let r = 0.5; r < 2.6; r += 0.02) { const q = add(C, mul(d, r)); if (sdfNoSub(q[0], q[1], q[2]) > 0) { let lo = r0, hi = r; for (let k = 0; k < 7; k++) { const m = 0.5 * (lo + hi); const qm = add(C, mul(d, m)); if (sdfNoSub(qm[0], qm[1], qm[2]) > 0) hi = m; else lo = m; } return hi; } r0 = r; }
    return 2.6;
  };
  const L0 = -2.0, L1 = 2.0, B0 = -1.6, B1 = 1.6, NLm = 201, NBm = 161;   // [push-r5 anatomy] 2x finer: fewer thin interpolation voids under steep skin (holes at the inner canthus)
  const tab = new Float32Array(NLm * NBm);
  for (let i = 0; i < NLm; i++) for (let j = 0; j < NBm; j++) tab[i * NBm + j] = rayR(dir(L0 + (L1 - L0) * i / (NLm - 1), B0 + (B1 - B0) * j / (NBm - 1)));
  const skinR = (lam, beta) => {
    const u = clamp((lam - L0) / (L1 - L0) * (NLm - 1), 0, NLm - 1.001), v = clamp((beta - B0) / (B1 - B0) * (NBm - 1), 0, NBm - 1.001);
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const t00 = tab[i * NBm + j], t10 = tab[(i + 1) * NBm + j], t01 = tab[i * NBm + j + 1], t11 = tab[(i + 1) * NBm + j + 1];
    return mix(mix(t00, t10, fu), mix(t01, t11, fu), fv);
  };
  const edgeOf = (lam, upper) => { const lamC = clamp(lam, -LID.lamMed, LID.lamMax); let e = lidEdge(lamC, upper); if (lamC !== lam) e += LID.tilt * (lam - lamC); return e; };   // [push-r13 repair] back to the r12 edge line (the flat lateral edge left an open 'beak' with a bald wedge)   // [push-r13 face] lateral: flat past the outer corner (the carve no longer runs up and out along the tilted lid line)
  const rEdge = (lam, upper) => corneaR(dir(lam, edgeOf(lam, upper))) + 0.006;
  // lid outer profile at x rad beyond the edge
  const P = (lam, upper, x) => {
    const e = edgeOf(lam, upper), sg = upper ? 1 : -1;
    const crest = rEdge(lam, upper) + 0.03;
    const sk = Math.min(skinR(lam, e + sg * x), capOf(lam) + 0.05) - 0.022;   // deeply buried directions (under the bridge/brow) stop at the cap
    return Math.max(crest, mix(crest, sk, smoothstep(0.03, 0.34, x)));
  };
  // skin carve surface T(dir) (radius); returns the radius the skin may reach in that direction
  const T = (lam, beta) => {
    const eu = edgeOf(lam, true), el = edgeOf(lam, false);
    const sk = skinR(lam, beta);
    let core;
    if (beta >= eu || beta <= el) {
      const upper = beta >= eu, x = upper ? beta - eu : el - beta;
      const p = P(lam, upper, x);
      core = p + mix(-0.035, 0.02, smoothstep(0.1, 0.2, x));
    } else {
      // inside the opening: under the eyeball sphere, rising under the lid margins
      const x = Math.min(eu - beta, beta - el);   // > 0
      const upper = eu - beta < beta - el;
      core = mix(rEdge(lam, upper) - 0.03, EYE_RADIUS * 0.97 - 0.03, smoothstep(0.0, 0.06, x));
    }
    // no carve where the face is far from the eye (under the bridge/brow): those directions keep the uncarved face
    const w = W(lam, sk);
    return Math.min(sk, mix(sk, core, w));
  };
  // [push-r12 face] lateral fade 1.28-1.7 -> 1.18-1.38: past the outer canthus the carve followed the (tilted) lid edge line
  // and cut a groove running up and out from the corner (a dark 'eyeliner wing' at page size)
  // [push-r13 face] with the seated eye (EYE_SET) a wide fade carved a dark wing past the outer corner (page 2x); the flat lateral
  // edgeOf keeps this short fade from following the tilted lid line, and the red bare lump of r12 stays under fur
  const W = (lam, sk) => (1 - smoothstep(LID.lamMax - 0.02, LID.lamMax + 0.18, Math.abs(lam))) * medFade(lam) * (1 - smoothstep(capOf(lam) - 0.14, capOf(lam) + 0.02, sk));
  const toLB = (p) => {
    const d = sub(p, C), r = len(d) || 1e-6;
    const lam = Math.atan2(dot(d, S), dot(d, F)), beta = Math.asin(clamp(dot(d, U) / r, -1, 1));
    return { r, lam, beta };
  };
  ORB[side] = { C, F, U, S, dir, corneaR, skinR, edgeOf, rEdge, P, T, W, toLB };
  return ORB[side];
}
function sdOrbit(side) {
  return (x, y, z) => {
    const o = orbitOf(side);
    const dx = x - o.C[0], dy = y - o.C[1], dz = z - o.C[2];
    const r = Math.hypot(dx, dy, dz);
    if (r > 2.7) return r - 2.6;
    const { lam, beta } = o.toLB([x, y, z]);
    if (Math.abs(lam) > 1.95 || Math.abs(beta) > 1.55) return 1.0;
    // removed: T < r < first skin exit + 0.12 (rays from the eye centre may re-enter the face, e.g. the muzzle)
    const sk = o.skinR(lam, beta);
    if (o.W(lam, sk) < 0.02) return 1.0;   // no carve where the face is far from the eye (and skinR may be discontinuous)
    // radial fields T - r and r - sk are not distances where T or sk vary fast with direction: divide by the gradient
    // magnitude so surface nets + projection see a well-behaved field (no shards)
    const h = 0.01, cb = Math.max(Math.cos(beta), 0.2);
    const t0 = o.T(lam, beta), tl = (o.T(lam + h, beta) - o.T(lam - h, beta)) / (2 * h), tb = (o.T(lam, beta + h) - o.T(lam, beta - h)) / (2 * h);
    const sl = (o.skinR(lam + h, beta) - o.skinR(lam - h, beta)) / (2 * h), sb = (o.skinR(lam, beta + h) - o.skinR(lam, beta - h)) / (2 * h);
    const gT = Math.sqrt(1 + (tl / (r * cb)) ** 2 + (tb / r) ** 2), gS = Math.sqrt(1 + (sl / (r * cb)) ** 2 + (sb / r) ** 2);
    return Math.max((t0 - r) / gT, (r - sk - 0.12) / gS);
  };
}
// [push-r3 face] is this body vertex beneath an eyelid or the eyeball (no hair may grow there)?
function underLid(p) {
  for (const side of [1, -1]) {
    const o = orbitOf(side);
    const { r, lam, beta } = o.toLB(p);
    if (r > 2.0 || Math.abs(lam) > LID.lamMax + 0.5) continue;
    const eu = o.edgeOf(lam, true), el = o.edgeOf(lam, false);
    if (beta < eu && beta > el) { if (r < o.rEdge(lam, true) + 0.1) return 1; continue; }
    const upper = beta >= eu, x = upper ? beta - eu : el - beta;
    if (x < 0.22 && r < o.P(lam, upper, x) + 0.01) return 1 - smoothstep(0.14, 0.22, x);
  }
  return 0;
}
for (const side of [1, -1]) SUBS.push({ sd: sdOrbit(side), k: 0.05 });
// [push-r5 anatomy] soft taper under the cheekbones toward the mandible (no jowls)
// [push-r5 repair] taper removed: its upper edge drew a hard horizontal crease ('eye bags') across the cheek under the eye
// for (const sx of [1, -1]) SUBS.push({ sd: sdEllipsoid(hp(sx * 1.55, -1.55, -0.6), hs([0.6, 0.45, 0.8]), null), k: hs(0.3) });
// [push-r5 anatomy] faint philtrum groove from the nose bottom to the lip
SUBS.push({ sd: sdEllipsoid(hp(0, -1.45, 1.34), hs([0.035, 0.13, 0.08]), null), k: hs(0.03) });


function sdf(x, y, z) {
  let d = 1e9;
  for (let i = 0; i < PRIMS.length; i++) {
    const p = PRIMS[i];
    d = smin(d, p.sd(x, y, z), p.k);
  }
  for (let i = 0; i < SUBS.length; i++) d = smax(d, -SUBS[i].sd(x, y, z), SUBS[i].k);
  return d;
}
function sdfGrad(p, e = 0.01) {
  const [x, y, z] = p;
  return norm([
    sdf(x + e, y, z) - sdf(x - e, y, z),
    sdf(x, y + e, z) - sdf(x, y - e, z),
    sdf(x, y, z + e) - sdf(x, y, z - e),
  ]);
}
// dev: --probe=<js> evaluates an expression with the sculpt in scope (sdf, sdfNoSub, hp, hs, HSC, HO, LM ...) and exits
if (ARGS.probe) { console.log(JSON.stringify(eval(ARGS.probe))); process.exit(0); }
function project(p, iters = 4) {
  let q = p;
  for (let i = 0; i < iters; i++) {
    const d = sdf(q[0], q[1], q[2]);
    if (Math.abs(d) < 1e-5) break;
    const g = sdfGrad(q);
    q = sub(q, mul(g, d));
  }
  return q;
}

// ------------------------------------------------------------------ surface nets
function surfaceNets(res) {
  const lo = [-3.4, -0.4, -12.8];
  const hi = [3.4, 12.6, 9.6];
  const nx = Math.ceil((hi[0] - lo[0]) / res) + 1;
  const ny = Math.ceil((hi[1] - lo[1]) / res) + 1;
  const nz = Math.ceil((hi[2] - lo[2]) / res) + 1;
  const field = new Float32Array(nx * ny * nz);
  const id = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) {
    const z = lo[2] + k * res;
    for (let j = 0; j < ny; j++) {
      const y = lo[1] + j * res;
      for (let i = 0; i < nx; i++) field[id(i, j, k)] = sdf(lo[0] + i * res, y, z);
    }
  }
  log(`grid ${nx}x${ny}x${nz} sampled`);
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cid = (i, j, k) => i + (nx - 1) * (j + (ny - 1) * k);
  const verts = [];
  const CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float64Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) {
      const [a, b, d] = CORNERS[c];
      v[c] = field[id(i + a, j + b, k + d)];
      if (v[c] < 0) mask |= 1 << c;
    }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [e0, e1] of EDGES) {
      const a = v[e0], b = v[e1];
      if ((a < 0) === (b < 0)) continue;
      const t = a / (a - b);
      const c0 = CORNERS[e0], c1 = CORNERS[e1];
      sx += c0[0] + (c1[0] - c0[0]) * t;
      sy += c0[1] + (c1[1] - c0[1]) * t;
      sz += c0[2] + (c1[2] - c0[2]) * t;
      cnt++;
    }
    cellVert[cid(i, j, k)] = verts.length;
    verts.push([lo[0] + (i + sx / cnt) * res, lo[1] + (j + sy / cnt) * res, lo[2] + (k + sz / cnt) * res]);
  }
  const quads = [];
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const f0 = field[id(i, j, k)];
    // x edge
    if (i < nx - 1) {
      const f1 = field[id(i + 1, j, k)];
      if ((f0 < 0) !== (f1 < 0)) quads.push([cid(i, j - 1, k - 1), cid(i, j, k - 1), cid(i, j, k), cid(i, j - 1, k), f0 < 0, 0]);
    }
    if (j < ny - 1) {
      const f1 = field[id(i, j + 1, k)];
      if ((f0 < 0) !== (f1 < 0)) quads.push([cid(i - 1, j, k - 1), cid(i, j, k - 1), cid(i, j, k), cid(i - 1, j, k), f0 < 0, 1]);
    }
    if (k < nz - 1) {
      const f1 = field[id(i, j, k + 1)];
      if ((f0 < 0) !== (f1 < 0)) quads.push([cid(i - 1, j - 1, k), cid(i, j - 1, k), cid(i, j, k), cid(i - 1, j, k), f0 < 0, 2]);
    }
  }
  const tris = [];
  for (const [a, b, c, d, inside, axis] of quads) {
    const q = [cellVert[a], cellVert[b], cellVert[c], cellVert[d]];
    if (q.some((x) => x < 0)) continue;
    // desired normal direction: +axis if inside at the lower end
    const want = [0, 0, 0];
    want[axis] = inside ? 1 : -1;
    const P = q.map((x) => verts[x]);
    const nrm = cross(sub(P[1], P[0]), sub(P[2], P[0]));
    let order = q;
    if (dot(nrm, want) < 0) order = [q[0], q[3], q[2], q[1]];
    const O = order.map((x) => verts[x]);
    if (dist(O[0], O[2]) <= dist(O[1], O[3])) {
      tris.push([order[0], order[1], order[2]], [order[0], order[2], order[3]]);
    } else {
      tris.push([order[0], order[1], order[3]], [order[1], order[2], order[3]]);
    }
  }
  return { verts, tris };
}

// ------------------------------------------------------------------ mesh utilities
function buildAdjacency(nv, tris) {
  const nbr = Array.from({ length: nv }, () => new Set());
  const vt = Array.from({ length: nv }, () => []);
  tris.forEach((t, ti) => {
    for (let e = 0; e < 3; e++) {
      nbr[t[e]].add(t[(e + 1) % 3]);
      nbr[t[e]].add(t[(e + 2) % 3]);
      vt[t[e]].push(ti);
    }
  });
  return { nbr: nbr.map((s) => [...s]), vt };
}
function edgeStats(tris) {
  const m = new Map();
  for (const t of tris) for (let e = 0; e < 3; e++) {
    const a = t[e], b = t[(e + 1) % 3];
    const key = a < b ? a * 1e6 + b : b * 1e6 + a;
    m.set(key, (m.get(key) || 0) + 1);
  }
  let boundary = 0, nonManifold = 0;
  for (const c of m.values()) { if (c === 1) boundary++; else if (c > 2) nonManifold++; }
  return { edges: m.size, boundary, nonManifold };
}
function removeDegenerate(verts, tris) {
  return tris.filter((t) => t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]
    && len(cross(sub(verts[t[1]], verts[t[0]]), sub(verts[t[2]], verts[t[0]]))) > 1e-7);
}

// ------------------------------------------------------------------ 1. mesh the body
log(`${PRIMS.length} primitives + ${SUBS.length} subtractions, res ${RES} cm`);
let { verts, tris } = surfaceNets(RES);
log(`surface nets: ${verts.length} verts, ${tris.length} tris`, edgeStats(tris));
{
  // compact (drop unused vertices)
  const used = new Int32Array(verts.length).fill(-1);
  const nv = [];
  for (const t of tris) for (let e = 0; e < 3; e++) if (used[t[e]] < 0) { used[t[e]] = nv.length; nv.push(verts[t[e]]); }
  tris = tris.map((t) => t.map((x) => used[x]));
  verts = nv;
}
// project + tangential relaxation
{
  verts = verts.map((p) => project(p));
  const { nbr, vt } = buildAdjacency(verts.length, tris);
  // a triangle is folded when its geometric normal disagrees with the SDF gradient at its centroid
  const triOk = (ti, P) => {
    const t = tris[ti];
    const a = P(t[0]), b = P(t[1]), c = P(t[2]);
    const n = cross(sub(b, a), sub(c, a));
    const g = sdfGrad(mul(add(add(a, b), c), 1 / 3));
    return dot(n, g) > 0;
  };
  let reverted = 0;
  for (let it = 0; it < (QUICK ? 3 : 5); it++) {
    for (let i = 0; i < verts.length; i++) {
      const p = verts[i];
      const nb = nbr[i];
      let c = [0, 0, 0];
      for (const j of nb) c = add(c, verts[j]);
      c = mul(c, 1 / nb.length);
      const n = sdfGrad(p);
      const d = tangentProject(sub(c, p), n);
      const q = project(add(p, mul(d, 0.5)), 3);
      const P = (k) => (k === i ? q : verts[k]);
      if (vt[i].every((ti) => triOk(ti, P))) verts[i] = q;
      else reverted++;
    }
  }
  tris = removeDegenerate(verts, tris);
  let flippedBody = 0;
  tris = tris.map((t, ti) => {
    const a = verts[t[0]], b = verts[t[1]], c = verts[t[2]];
    const g = sdfGrad(mul(add(add(a, b), c), 1 / 3));
    if (dot(cross(sub(b, a), sub(c, a)), g) < 0) { flippedBody++; return [t[0], t[2], t[1]]; }
    return t;
  });
  // [push-r4 anatomy] the SDF gradient is unreliable inside the orbit carve (a re-oriented fold can end up back-facing):
  // a triangle whose winding disagrees with 2+ of its edge neighbours is flipped to match them
  let consensus = 0;
  for (let pass = 0; pass < 3; pass++) {
    const edge = new Map();
    tris.forEach((t, ti) => { for (let k = 0; k < 3; k++) edge.set(t[k] * 1e6 + t[(k + 1) % 3], ti); });
    let n = 0;
    tris = tris.map((t) => {
      let bad = 0;
      for (let k = 0; k < 3; k++) if (edge.has(t[k] * 1e6 + t[(k + 1) % 3]) && edge.get(t[k] * 1e6 + t[(k + 1) % 3]) !== undefined && edge.has(t[(k + 1) % 3] * 1e6 + t[k]) === false) bad++;
      if (bad >= 2) { n++; return [t[0], t[2], t[1]]; }
      return t;
    });
    consensus += n;
    if (!n) break;
  }
  log(`relaxation: ${reverted} moves reverted, ${flippedBody} folded triangles re-oriented, ${consensus} flipped to match neighbours`);
  log('projected + relaxed', edgeStats(tris));
}
// [push-r5 repair] the bridge sides below the inner eye corners: the round-5 bridge cones / snout / orbit carve meet in a
// tight concave SDF crease there; surface nets left pinched folds whose dark shading and AO showed through the fur as
// specks beside the nose. Local umbrella smoothing (no re-projection, kept clear of the lid rim), normals from a wider
// gradient stencil in the same zone.
const bridgeZone = (p) => {
  const q = [(p[0] - HO[0]) / HSC, (p[1] - HO[1]) / HSC, (p[2] - HO[2]) / HSC], ax = Math.abs(q[0]);
  return smoothstep(0.05, 0.2, ax) * (1 - smoothstep(0.85, 1.05, ax)) * smoothstep(-1.3, -1.1, q[1]) * (1 - smoothstep(-0.05, 0.15, q[1]))
    * smoothstep(0.3, 0.55, q[2]) * smoothstep(EYE_RADIUS + 0.08, EYE_RADIUS + 0.25, Math.min(dist(p, EYE_L), dist(p, EYE_R)));
};
{
  const { nbr } = buildAdjacency(verts.length, tris);
  const zw = verts.map(bridgeZone);
  let moved = 0;
  for (let it = 0; it < 6; it++) {
    verts = verts.map((p, i) => {
      if (zw[i] <= 0 || !nbr[i].length) return p;
      let c = [0, 0, 0];
      for (const j of nbr[i]) c = add(c, verts[j]);
      c = mul(c, 1 / nbr[i].length);
      if (it === 0) moved++;
      return add(p, mul(sub(c, p), 0.5 * zw[i]));
    });
  }
  log(`bridge-side smoothing: ${moved} verts`);
}
const BODY_N = verts.length;
let normals = verts.map((p) => { const z = bridgeZone(p); return z > 0 ? norm(add(mul(sdfGrad(p, 0.015), 1 - z), mul(sdfGrad(p, 0.09), z))) : sdfGrad(p, 0.015); });

// ------------------------------------------------------------------ 2. mouth cut along the lip line
// The lip line: from the left mouth corner, under the whisker pads, to the right corner.
const MOUTH = {
  cornerL: Array.from(LM.mouthCornerL),
  lipY: (x, z) => LM.lipY0 - LM.lipCurve * (x * x),
  hinge: HEAD('jaw'),
};
MOUTH.cornerR = mx(MOUTH.cornerL);
function lipSide(p) { return p[1] - MOUTH.lipY(p[0], p[2]); }
const cut = (() => {
  const { nbr, vt } = buildAdjacency(verts.length, tris);
  const nearest = (q) => {
    let best = -1, bd = Infinity;
    verts.forEach((p, i) => { const d = dist(p, q); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  const start = nearest(MOUTH.cornerL);
  const goal = nearest(MOUTH.cornerR);
  // Dijkstra along edges, cost penalises distance from the lip surface and leaving the front of the muzzle
  const N = verts.length;
  const distA = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  distA[start] = 0;
  const heap = [[0, start]];
  const push = (item) => { heap.push(item); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const manifold = (v) => {
    const nx = new Map();
    for (const ti of vt[v]) {
      const t = tris[ti];
      const e = t.indexOf(v);
      const a = t[(e + 1) % 3];
      if (nx.has(a)) return false;
      nx.set(a, t[(e + 2) % 3]);
    }
    const first = nx.keys().next().value;
    let cur = first, n = 0;
    do { cur = nx.get(cur); n++; if (cur === undefined) return false; } while (cur !== first && n <= nx.size);
    return cur === first && n === nx.size;
  };
  const allowed = (p, v) => p[2] > OHz(12.0) && Math.abs(p[0]) < 1.25 * HS && p[1] > OHy(13.0) && p[1] < OHy(14.3) && manifold(v);
  while (heap.length) {
    const [d, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === goal) break;
    for (const w of nbr[u]) {
      if (!allowed(verts[w], w) && w !== goal) continue;
      const mid = lerp3(verts[u], verts[w], 0.5);
      const cost = dist(verts[u], verts[w]) * (1 + 40 * Math.abs(lipSide(mid)) + 10 * Math.abs(lipSide(verts[w])));
      if (d + cost < distA[w]) { distA[w] = d + cost; prev[w] = u; push([d + cost, w]); }
    }
  }
  if (prev[goal] < 0) throw new Error('mouth cut: no path between the corners');
  const pathV = [];
  for (let u = goal; u >= 0; u = prev[u]) pathV.push(u);
  pathV.reverse();
  // split each interior path vertex: the fan between the two path edges on the lower side gets a duplicate
  const lower = [pathV[0]];
  const triSide = (ti) => {
    const t = tris[ti];
    const c = mul(add(add(verts[t[0]], verts[t[1]]), verts[t[2]]), 1 / 3);
    return lipSide(c);
  };
  for (let k = 1; k < pathV.length - 1; k++) {
    const v = pathV[k], a = pathV[k - 1], b = pathV[k + 1];
    // walk the fan from edge (v,a) to edge (v,b) following triangle orientation
    const next = new Map();
    for (const ti of vt[v]) {
      const t = tris[ti];
      const e = t.indexOf(v);
      next.set(t[(e + 1) % 3], { to: t[(e + 2) % 3], ti });
    }
    const sideA = [];
    let cur = a, guard = 0, ok = true;
    while (cur !== b && guard++ < 64) {
      const step = next.get(cur);
      if (!step) { ok = false; break; }
      sideA.push(step.ti);
      cur = step.to;
    }
    let lowerTris;
    if (ok && cur === b) {
      const setA = new Set(sideA);
      const sideB = vt[v].filter((ti) => !setA.has(ti));
      const avg = (arr) => arr.reduce((s, ti) => s + triSide(ti), 0) / Math.max(1, arr.length);
      lowerTris = avg(sideA) < avg(sideB) ? sideA : sideB;
    } else {
      lowerTris = vt[v].filter((ti) => triSide(ti) < 0);
      console.warn('mouth cut: fan walk failed at path vertex', k);
    }
    const dup = verts.length;
    verts.push(verts[v].slice());
    normals.push(normals[v].slice());
    for (const ti of lowerTris) tris[ti] = tris[ti].map((x) => (x === v ? dup : x));
    lower.push(dup);
  }
  lower.push(pathV[pathV.length - 1]);
  for (let k = 1; k < pathV.length - 1; k++) {
    let p = verts[pathV[k]];
    for (let it = 0; it < 6; it++) p = project([p[0], p[1] - lipSide(p) * 0.8, p[2]], 3);
    verts[pathV[k]] = p;
    verts[lower[k]] = p.slice();
    normals[pathV[k]] = sdfGrad(p, 0.015);
    normals[lower[k]] = normals[pathV[k]].slice();
  }
  log(`mouth cut: ${pathV.length} path vertices`);
  return { upper: pathV, lower };
})();
const CUT_UPPER = new Set(cut.upper.slice(1, -1));
const CUT_LOWER = new Set(cut.lower.slice(1, -1));
const CUT_CORNERS = new Set([cut.upper[0], cut.upper[cut.upper.length - 1]]);

// ------------------------------------------------------------------ 3. skin weights for the body
const NB = SK.count;
const BONE = (n) => BI(n);
function primWeights(p) {
  const ds = PRIMS.map((q) => q.sd(p[0], p[1], p[2]));
  let dmin = Infinity;
  for (const d of ds) if (d < dmin) dmin = d;
  const out = {};
  let tot = 0;
  PRIMS.forEach((q, i) => {
    const tau = Math.max(0.22, 0.42 * q.k);
    const inf = Math.exp(-(ds[i] - dmin) / tau);
    if (inf < 0.01) return;
    tot += inf;
    if (q.w.bone) out[BONE(q.w.bone)] = (out[BONE(q.w.bone)] || 0) + inf;
    else chainWeights(CHAINS[q.w.chain], p, out, inf);
  });
  for (const k in out) out[k] /= tot;
  return out;
}
/** Explicit jaw field: 1 on the chin / lower lip below the cut, fading toward the throat and the hinge. */
function jawField(p, isLowerCut, isUpperCut) {
  if (isUpperCut) return 0;
  if (isLowerCut) return 1;
  const s = lipSide(p);
  const front = smoothstep(OHz(10.9), OHz(12.3), p[2]);             // in front of the hinge area
  const below = smoothstep(0.09, -0.09, s);               // under the lip plane
  const throat = smoothstep(OHy(12.25), OHy(12.85), p[1]);          // not the throat skin (that belongs to the neck)
  const narrow = smoothstep(1.75 * HS, 1.1 * HS, Math.abs(p[0]));   // inside the mandible width
  let w = front * below * throat * narrow;
  // cheeks just behind the corners stretch a little with the jaw
  return clamp(w, 0, 1);
}
log('computing weights...');
let W = verts.map((p) => primWeights(p));
// Laplacian smoothing (body only; the cut separates the lips topologically)
{
  const { nbr } = buildAdjacency(verts.length, tris);
  for (let it = 0; it < 6; it++) {
    W = W.map((w, i) => {
      const out = {};
      for (const k in w) out[k] = 0.5 * w[k];
      const nb = nbr[i];
      const f = 0.5 / nb.length;
      for (const j of nb) for (const k in W[j]) out[k] = (out[k] || 0) + f * W[j][k];
      return out;
    });
  }
}
const JAW = BONE('jaw');
W = W.map((w, i) => {
  const jf = jawField(verts[i], CUT_LOWER.has(i), CUT_UPPER.has(i) || CUT_CORNERS.has(i) ? false : false);
  let j = CUT_UPPER.has(i) ? 0 : CUT_CORNERS.has(i) ? 0.5 : jf;
  if (CUT_UPPER.has(i)) j = 0;
  const out = {};
  for (const k in w) out[k] = w[k] * (1 - j);
  out[JAW] = (out[JAW] || 0) + j;
  return out;
});

// ------------------------------------------------------------------ 4. appended parts: mouth pocket, ears, lids
// Per-vertex record for appended parts: pos, normal, weights{}, part code, extra attributes.
const PART = { body: 0, ear: 1, lid: 2, mouth: 3 };
const vPart = new Array(verts.length).fill(PART.body);
const vExtra = new Array(verts.length).fill(null); // { fur, fluff, density, skin, comb, ao }
function addVert(p, n, w, part, extra) {
  verts.push(p); normals.push(norm(n)); W.push(w); vPart.push(part); vExtra.push(extra);
  return verts.length - 1;
}
const RANGES = { body: [0, 0], ears: [0, 0], lids: [0, 0], mouth: [0, 0] };
let REMAP = null;
RANGES.body = [0, tris.length * 3];

// --- mouth pocket: palate from the upper lip path, floor from the lower lip path, joined at the throat
{
  const start = tris.length;
  const ROWS = 5;
  const throatZ = OHz(11.15);
  const mkSheet = (pathIdx, isFloor) => {
    const cols = pathIdx.length;
    const grid = [];
    for (let r = 0; r <= ROWS; r++) {
      const t = r / ROWS;
      const row = [];
      for (let c = 0; c < cols; c++) {
        const lip = verts[pathIdx[c]];
        const u = (c / (cols - 1)) * 2 - 1;
        const throat = [lip[0] * 0.55, (isFloor ? OHy(13.52) : OHy(13.62)) + 0.23 * HSC, throatZ + 0.25 * HS * (1 - u * u)];   // [push-r5 anatomy] follows the raised lip
        let p = lerp3(lip, throat, t);
        const bulge = Math.sin(Math.PI * t) * (1 - 0.6 * u * u);
        p = add(p, [0, (isFloor ? -0.2 : 0.22) * HS * bulge, -0.05 * HS * bulge]);   // [push-r5 anatomy] 0.34/0.32 -> 0.2/0.22: stays inside the smaller, higher chin
        // inward from the lip a touch so the pocket never pokes through the skin
        if (r > 0) p = add(p, [0, 0, -0.05]);
        const wLip = W[pathIdx[c]];
        let w;
        if (r === 0) w = { ...wLip };
        else {
          const tw = smoothstep(0.35, 1.0, t);
          w = {};
          for (const k in wLip) w[k] = wLip[k] * (1 - tw);
          const th = { [BONE('head')]: 0.55, [JAW]: 0.45 };
          for (const k in th) w[k] = (w[k] || 0) + th[k] * tw;
        }
        row.push({ p, w, t });
      }
      grid.push(row);
    }
    return grid;
  };
  const pal = mkSheet(cut.upper, false);
  const flo = mkSheet(cut.lower, true);
  // the last rows must coincide: average them
  const cols = pal[0].length;
  for (let c = 0; c < cols; c++) {
    const a = pal[ROWS][c], b = flo[ROWS][c];
    const p = lerp3(a.p, b.p, 0.5);
    a.p = p; b.p = p.slice();
    a.w = b.w = { [BONE('head')]: 0.55, [JAW]: 0.45 };
  }
  // corners: rows collapse onto the corner vertex at column ends? keep them as their own vertices (same position)
  const center = OH([0, 13.6, 12.4]);
  const emit = (grid, isFloor) => {
    const idx = grid.map((row) => row.map((v) => addVert(v.p, [0, isFloor ? 1 : -1, 0], v.w, PART.mouth,
      { fur: 0, fluff: 0, density: 0, skin: 1, comb: [0, 0, -1], ao: mix(0.9, 0.15, v.t) })));
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < cols - 1; c++) {
      const a = idx[r][c], b = idx[r][c + 1], cc = idx[r + 1][c + 1], d = idx[r + 1][c];
      for (const t of [[a, b, cc], [a, cc, d]]) {
        const P = t.map((x) => verts[x]);
        const nrm = cross(sub(P[1], P[0]), sub(P[2], P[0]));
        const cen = mul(add(add(P[0], P[1]), P[2]), 1 / 3);
        // visible side faces the pocket interior: palate normal down, floor normal up
        const want = isFloor ? [0, 1, 0] : [0, -1, 0];
        tris.push(dot(nrm, want) >= 0 ? t : [t[0], t[2], t[1]]);
        void cen; void center;
      }
    }
    // smooth normals for the pocket
    for (let r = 0; r <= ROWS; r++) for (let c = 0; c < cols; c++) {
      const i = idx[r][c];
      const up = idx[Math.max(0, r - 1)][c], dn = idx[Math.min(ROWS, r + 1)][c];
      const lf = idx[r][Math.max(0, c - 1)], rt = idx[r][Math.min(cols - 1, c + 1)];
      let n = cross(sub(verts[rt], verts[lf]), sub(verts[dn], verts[up]));
      if (dot(n, isFloor ? [0, 1, 0] : [0, -1, 0]) < 0) n = mul(n, -1);
      normals[i] = norm(add(n, isFloor ? [0, 0.5, 0] : [0, -0.5, 0]));
    }
    return idx;
  };
  const palIdx = emit(pal, false);
  const floIdx = emit(flo, true);
  // cheek walls: close the pocket at both corners between the palate and floor corner columns
  for (const c of [0, cols - 1]) {
    const inward = c === 0 ? 1 : -1;   // column 0 is at the left corner (+x): its visible side faces -x
    const sideX = Math.sign(verts[palIdx[0][c]][0]) || 1;
    for (let r = 0; r < ROWS; r++) {
      const a = palIdx[r][c], b = palIdx[r + 1][c], cc = floIdx[r + 1][c], d = floIdx[r][c];
      for (const t of [[a, b, cc], [a, cc, d]]) {
        const P = t.map((x) => verts[x]);
        const nrm = cross(sub(P[1], P[0]), sub(P[2], P[0]));
        if (len(nrm) < 1e-9) continue;
        tris.push(dot(nrm, [-sideX, 0, 0]) >= 0 ? t : [t[0], t[2], t[1]]);
      }
    }
    void inward;
  }
  RANGES.mouth = [start * 3, (tris.length - start) * 3];
  log(`mouth pocket: ${(tris.length - start)} tris`);
}

// --- ears: thin cupped solids, inner (front) surface + outer (back) surface + rolled rim
const EAR_HC = hp(0, 0.5, -1.05);   // [push-r4 repair] cranium centre (ear-base sink direction)
const EAR_SC = 0.86;
const EAR = { W: 2.8499999999999996 * EAR_SC * HSC, cupDepth: 1.04 * HSC,   /* [push-r5 anatomy] base 2.75 -> 3.0 (broad, open bowl), cup 0.86 -> 0.8 */   /* [push-r3 anatomy] 0.72 -> 0.86 */ vMin: -0.34, NV: 17, NW: 13 };   // [push-r2 anatomy] deeper cone
function buildEar(side) {
  const L = side > 0 ? 'L' : 'R';
  const base = HEAD(`ear${L}`), tip = TAIL(`ear${L}`);
  const H = EAR_SC * dist(base, tip);   // [push-r13 body] x0.9 ear (the critic: ~15 % too large for the head); skeleton untouched
  const u = norm(sub(tip, base));
  const f = norm(tangentProject(norm([0.8 * side, 0.08, 1]), u));     // opening faces forward-outward ([push-r3 anatomy] 0.42 -> 0.8: the cup shows in profile)
  const s = norm(cross(u, f)).map((x) => x * side);                     // across the ear, toward the outside
  const sOut = mul(s, side > 0 ? 1 : 1);
  const earBone = BONE(`ear${L}`);
  const headBone = BONE('head');
  const hw = (v) => {
    const t = clamp(v, 0, 1);
    const g = Math.sqrt(Math.max(0, (1 - t) * (1 - t + 1.5))) / Math.sqrt(2.5);   // broad, rounded tip ([push-r5 anatomy] 0.45 -> 0.75: rounder; [push-r6 anatomy] 0.75 -> 1.5: tip curvature radius +40 %)
    return (EAR.W / 2) * (v < 0 ? 1 - 0.75 * -v : g);       // below the base point the pinna tapers into the skull
  };
  const cup = (v, w) => EAR.cupDepth * Math.pow(clamp(1 - v, 0, 1.3), 1.35) * (1 - w * w);   // [push-r5 anatomy] 1.15 -> 1.7: deep at the base, opening into a broad, flatter bowl; [push-r6 anatomy] 1.7 -> 1.35: real cup depth up the middle of the pinna (profile)
  // [push-r6 anatomy] + a rolled margin (helix) ~1.2 mm thick round the edge and the tip: the rim reads as a soft edge, not a card
  const thick = (v, w) => 0.06 + 0.1 * clamp(1 - v, 0, 1.3) * (1 - 0.5 * w * w) + 0.03 * (1 - w * w) + 0.08 * Math.max(smoothstep(0.7, 1, Math.abs(w)), smoothstep(0.78, 1, v)) * smoothstep(-0.05, 0.2, v);   // [push-r13 repair] .11 -> .08: the 2 mm tube read as piping   [push-r13 body] rolled helix 0.06 -> 0.11 (~2 mm): a thick soft rim, not a card edge   // [push-r3 anatomy] ~0.6 mm at the margin   // [push-r2 anatomy] ~1.1-2 mm rim   // [push-r1 face] thicker toward the base
  // the outer edge (w = +1 side, away from the head) curls slightly forward like a real pinna
  const curl = (v, w) => 0.15 * HSC * smoothstep(0.3, 1, w) * Math.sin(Math.PI * clamp(v, 0, 1));
  const surf = (v, w, back) => {
    if (back) {
      // [push-r2 anatomy] the back sheet sits along the front sheet's local normal (offsetting along -f let the back
      // sheet poke through the steep walls of the deeper cup near the edges)
      const e = 0.01, p0 = surf(v, w, false);
      const dv = sub(surf(v + e, w, false), surf(v - e, w, false)), dw = sub(surf(v, w + e, false), surf(v, w - e, false));
      let n = norm(cross(dw, dv));
      if (dot(n, f) < 0) n = mul(n, -1);
      // [push-r5 anatomy] rounded conch volume on the back of the lower pinna (a muscular cone, not a flat card)
      const conch = 0.22 * HSC * Math.pow(clamp(1 - v, 0, 1), 1.6) * (1 - w * w) * (1 - smoothstep(0.3, 0.75, v));   // [push-r6 anatomy] reaches higher up the pinna (convex back in profile)
      return add(p0, mul(n, -thick(v, w) - conch));
    }
    let p = add(base, mul(u, v * H));
    // [push-r5 anatomy] small marginal (Henry's) pouch: the outer edge pulls in a little low on the pinna
    const pouch = w > 0 ? 0.1 * smoothstep(0.6, 1.0, w) * smoothstep(0.12, 0.22, v) * (1 - smoothstep(0.28, 0.38, v)) : 0;
    p = add(p, mul(sOut, w * hw(v) * (1 - pouch)));
    p = add(p, mul(f, -cup(v, w) + curl(v, w)));
    // a little backward lean toward the tip
    p = add(p, mul(f, -0.2 * HSC * v * v));
    // the outer base follows the skull curve down (the pinna wraps around the side of the head)
    p = add(p, mul(u, -0.35 * HSC * smoothstep(0.15, 1, w) * (1 - smoothstep(-0.1, 0.45, v))));
    // [push-r4 repair] the part below the base sinks into the skull (under the head coat): its rim showed as a hard dark
    // strip running from the back of the ear down the side of the head to the jaw
    const sink = 0.55 * HSC * (1 - smoothstep(-0.1, 0.3, v)) * (0.5 + 0.5 * smoothstep(-0.2, 0.9, w));
    if (sink > 0) p = add(p, mul(norm(sub(p, EAR_HC)), -sink));
    return p;
  };
  const weightOf = (v) => {
    const e = smoothstep(-0.18, 0.2, v);
    return e >= 0.999 ? { [earBone]: 1 } : { [earBone]: e, [headBone]: 1 - e };
  };
  const NV = EAR.NV, NWc = EAR.NW;
  const vs = Array.from({ length: NV }, (_, i) => EAR.vMin + (1 - EAR.vMin) * Math.pow(i / (NV - 1), 0.95));
  const ws = Array.from({ length: NWc }, (_, j) => -1 + (2 * j) / (NWc - 1));
  const start = tris.length;
  const grids = {};
  for (const back of [false, true]) {
    const g = [];
    for (let i = 0; i < NV; i++) {
      const row = [];
      for (let j = 0; j < NWc; j++) {
        const v = vs[i], w = ws[j];
        const p = surf(v, w, back);
        // fur / skin attributes
        const rim = smoothstep(0.55, 0.95, Math.abs(w)) + smoothstep(0.78, 0.97, v);
        let extra;
        if (!back) {
          // inner pinna: bare pink skin in the middle, pale furnishings near the rim and at the base
          const baseTuft = smoothstep(0.34, 0.02, v) * (0.55 + 0.45 * smoothstep(0.1, 0.6, Math.abs(w))) * 0.9;
          const furn = clamp(Math.max(smoothstep(0.144, 0.9, Math.abs(w)) * smoothstep(1.0, 0.72, v), baseTuft), 0, 1);   // [push-r2 face] wider furnishing band; [push-r10 face] up to v ~0.85 (the upper cup and tip were bald)
          const towardCenter = mul(sOut, -Math.sign(w || 1));
          // [push-r6 body] the outermost band of the inner margin combs OUT over the edge and up (it combed into the cup and left
          // the margin a bare tan strip: the 'card edge'), a little longer -> a pale fringe on the rim
          const mOut = smoothstep(0.72, 0.96, Math.abs(w)) * smoothstep(0.02, 0.25, v);
          const combIn = norm(add(mul(towardCenter, 0.7), mul(u, 0.75)));
          const combOut = norm(add(mul(sOut, Math.sign(w || 1) * 0.8), mul(u, 0.9)));
          extra = {
            fur: (mix(0.05, 1.0120000000000002, furn) * smoothstep(0.99, 0.85, v) + 0.03 + 0.14 * smoothstep(0.86, 0.97, v)) * (1 + 0.3 * mOut),   // [push-r10 face] + a short coat-coloured tip tuft
            fluff: mix(0.35, 0.3, mOut), density: mix(0.3, 0.85, furn), skin: clamp(1 - furn * 1.2, 0, 1) * smoothstep(-0.2, 0.05, v) * mix(0.5, 1.0, smoothstep(0.85, 0.35, v)) * smoothstep(0.98, 0.82, v),   /* [push-r10 face] no bald pink tip */   // [push-r2 face] pink skin only low in the cone; coat tone toward the tip
            comb: norm(lerp3(combIn, combOut, mOut)), innerEar: 1,
          };
        } else {
          // back of the pinna: short velvet fur that thickens near the base and blends into the head coat
          const nearBase = 1 - smoothstep(-0.05, 0.4, v);
          // [push-r6 body] a short fringe of rim hairs: near the margin the back-of-ear hair is ~1.5x longer, stands off the skin
          // and is combed out past the edge (side margins outward, tip upward), so the pinna has a soft furred outline, not a
          // bald card edge
          const rimB = clamp(smoothstep(0.62, 0.95, Math.abs(w)) + smoothstep(0.8, 0.97, v), 0, 1) * smoothstep(0.05, 0.3, v);
          const outward = norm(add(mul(sOut, Math.sign(w || 1) * smoothstep(0.62, 0.95, Math.abs(w))), mul(u, 0.35 + smoothstep(0.8, 0.97, v))));
          extra = { fur: mix(0.2 + 0.1 * clamp(1 - v, 0, 1), 0.62, nearBase) * (1 + 1.6 * rimB), fluff: mix(mix(0.72, 0.4, nearBase), 0.42, rimB), density: 1, skin: 0,
            comb: norm(lerp3(u, outward, 0.85 * rimB)), innerEar: 0, earBase: nearBase };
        }
        void rim;
        row.push(addVert(p, [0, 0, 1], weightOf(vs[i]), PART.ear, extra));
      }
      g.push(row);
    }
    grids[back ? 'back' : 'front'] = g;
  }
  // triangles of the two sheets
  const sheetTris = (g, flip) => {
    for (let i = 0; i < NV - 1; i++) for (let j = 0; j < NWc - 1; j++) {
      const a = g[i][j], b = g[i][j + 1], c = g[i + 1][j + 1], d = g[i + 1][j];
      const t1 = [a, b, c], t2 = [a, c, d];
      tris.push(flip ? [t1[0], t1[2], t1[1]] : t1, flip ? [t2[0], t2[2], t2[1]] : t2);
    }
  };
  // orientation: front sheet normal must face +f (out of the cup), back sheet -f
  const testFront = () => {
    const g = grids.front;
    const a = verts[g[4][4]], b = verts[g[4][5]], c = verts[g[5][5]];
    return dot(cross(sub(b, a), sub(c, a)), f) > 0;
  };
  const frontOk = testFront();
  sheetTris(grids.front, !frontOk);
  sheetTris(grids.back, frontOk);
  // rim strips: along j=0 edge, j=NW-1 edge (all v) and the tip row i=NV-1
  const rimLoop = [];
  for (let i = 0; i < NV; i++) rimLoop.push([i, 0]);
  for (let j = 1; j < NWc; j++) rimLoop.push([NV - 1, j]);
  for (let i = NV - 2; i >= 0; i--) rimLoop.push([i, NWc - 1]);
  const rimMid = rimLoop.map(([i, j]) => {
    const a = verts[grids.front[i][j]], b = verts[grids.back[i][j]];
    const m = lerp3(a, b, 0.5);
    // push the rim outward (away from the ear centre line) by a bit for a rounded edge
    const v = vs[i];
    const centre = add(add(base, mul(u, v * H)), mul(f, -cup(v, 0)));
    const out = norm(tangentProject(sub(m, centre), norm(sub(a, b))));
    const p = add(m, mul(out, 0.035));
    return addVert(p, out, weightOf(v), PART.ear, { fur: 0.13 + 0.2 * smoothstep(0.0, 0.3, v), fluff: mix(0.75, 0.3, smoothstep(0.0, 0.3, v)), density: 1, skin: 0, comb: u, innerEar: 0, earRim: true }   /* [push-r1 face] soft furred rim; [push-r6 body] a fringe: 0.13 -> 0.33 long, standing out of the margin (lean .75 -> .3) above the base */);
  });
  for (let k = 0; k < rimLoop.length - 1; k++) {
    const [i0, j0] = rimLoop[k], [i1, j1] = rimLoop[k + 1];
    const F0 = grids.front[i0][j0], F1 = grids.front[i1][j1];
    const B0 = grids.back[i0][j0], B1 = grids.back[i1][j1];
    const M0 = rimMid[k], M1 = rimMid[k + 1];
    for (const q of [[F0, F1, M1, M0], [M0, M1, B1, B0]]) {
      const [a, b, c, d] = q;
      // [push-r2 anatomy] winding decided per triangle against the rim's outward normal (the thicker, more curled
      // rim made whole-quad decisions flip every other triangle)
      const outward = add(normals[M0], normals[M1]);
      for (const t of [[a, b, c], [a, c, d]]) {
        const nrm = cross(sub(verts[t[1]], verts[t[0]]), sub(verts[t[2]], verts[t[0]]));
        tris.push(dot(nrm, outward) >= 0 ? t : [t[0], t[2], t[1]]);
      }
    }
  }
  // normals for the sheets from the grid
  for (const back of [false, true]) {
    const g = grids[back ? 'back' : 'front'];
    for (let i = 0; i < NV; i++) for (let j = 0; j < NWc; j++) {
      const pu = verts[g[Math.min(NV - 1, i + 1)][j]], pd = verts[g[Math.max(0, i - 1)][j]];
      const pr = verts[g[i][Math.min(NWc - 1, j + 1)]], pl = verts[g[i][Math.max(0, j - 1)]];
      let n = norm(cross(sub(pr, pl), sub(pu, pd)));
      const want = back ? mul(f, -1) : f;
      if (dot(n, want) < 0) n = mul(n, -1);
      normals[g[i][j]] = n;
    }
  }
  return tris.length - start;
}
{
  const start = tris.length;
  buildEar(1);
  buildEar(-1);
  RANGES.ears = [start * 3, (tris.length - start) * 3];
  log(`ears: ${tris.length - start} tris`);
}

// --- eyelids: spherical shells concentric with the eyeballs, rotating about the lid bones (eye centre)
function lidEdge(lam, upper) {
  const t = clamp(Math.abs(lam) / (lam < 0 ? LID.lamMed : LID.lamMax), 0, 1);
  const c = Math.pow(Math.max(0, 1 - t * t), lam < 0 ? LID.exp : LID.expLat);   // [push-r4 anatomy] pointed outer corner  // [push-r2 face] 0.8 -> 0.55; [push-r4 anatomy] -> LID.exp
  // [push-r1 face] medial canthus: both lid edges dip toward the nose (lam < 0 is medial); [push-r4 anatomy] LID.notch 0
  const notch = LID.notch * smoothstep(-0.45, -0.88, lam);
  return (upper ? LID.upper * c : -LID.lower * c) + LID.tilt * lam - notch;
}
function buildLid(side, upper) {
  // [push-r3 face] lids welded to the face: the margin rides on the cornea (no gap), the outer rows follow the orbit profile P
  // up to just under the skin (no cavity), so open lids read as fur meeting the eye and closed lids as furred skin
  const L = side > 0 ? 'L' : 'R';
  const o = orbitOf(side);
  const { C, U, S } = o;
  const bone = BONE(`lid${upper ? 'Upper' : 'Lower'}${L}`);
  const NL = 29, NBt = 13;
  const lamLo = -(LID.lamMed + 0.35), lamHi = LID.lamMax + 0.5;   // [push-r4 anatomy] asymmetric opening
  const sgn = upper ? 1 : -1;
  const sweep = upper ? 1.5 : 1.3;
  const grid = [];
  for (let r = 0; r < NBt + 2; r++) {
    const row = [];
    for (let c = 0; c < NL; c++) {
      const lam = lamLo + ((lamHi - lamLo) * c) / (NL - 1);
      const edge = o.edgeOf(lam, upper);
      const rE = o.rEdge(lam, upper);
      let x, rad;
      if (r === 0) { x = -0.012; rad = rE - 0.004; }
      else if (r === 1) { x = 0; rad = rE + 0.018; }
      else { x = 0.035 + Math.pow((r - 2) / (NBt - 1), 1.3) * Math.min(sweep, 1.5 - Math.abs(edge) - 0.035); rad = o.P(lam, upper, x); }
      row.push({ p: add(C, mul(o.dir(lam, edge + sgn * x), rad)), x });
    }
    grid.push(row);
  }
  const rows = [];
  for (let r = 0; r < grid.length; r++) {
    const row = [];
    for (let c = 0; c < NL; c++) {
      const g = grid[r][c];
      const pu = grid[Math.min(r + 1, grid.length - 1)][c].p, pd = grid[Math.max(r - 1, 0)][c].p;
      const pr = grid[r][Math.min(c + 1, NL - 1)].p, pl = grid[r][Math.max(c - 1, 0)].p;
      let n = norm(cross(sub(pr, pl), sub(pu, pd)));
      if (dot(n, sub(g.p, C)) < 0) n = mul(n, -1);
      if (r <= 1) n = norm(add(norm(sub(g.p, C)), mul(U, -sgn * (r === 0 ? 1.4 : 0.6))));
      // [push-r4 anatomy] past the corners (closed seam) the margin fades into furred face: no dark slit / bare wedge beyond the canthi
      const lamV = lamLo + ((lamHi - lamLo) * c) / (NL - 1);
      const beyond = lamV < 0 ? smoothstep(LID.lamMed - 0.02, LID.lamMed + 0.14, -lamV) : smoothstep(LID.lamMax - 0.02, LID.lamMax + 0.14, lamV);
      const rimMask = (r === 0 ? 1 : r === 1 ? 0.9 : 1 - smoothstep(0.02, 0.07, g.x)) * (1 - 0.9 * beyond);   // dark margin only on the rolled edge
      // fur like the neighbouring face (short near the eye), none at the margin so nothing crosses the cornea
      const dE = len(sub(g.p, C));
      const faceFur = 0.31 * mix(0.16, 1.0, smoothstep(EYE_RADIUS + 0.12, EYE_RADIUS + 0.6, dE));
      const fur = mix(r <= 1 ? 0 : Math.max(0.08, faceFur) * mix(0.55, 1.0, smoothstep(0.03, 0.12, g.x)), Math.max(0.08, faceFur) * 0.8, beyond);   // short hair right from the margin, combed away from the eye
      const extra = { fur, fluff: 0.6, density: 1 - smoothstep(0.45, 0.65, g.x), skin: rimMask, comb: norm(add(mul(U, sgn * 0.55), mul(S, 0.8))), lidRim: rimMask };
      // the lid stretches as it closes: the margin follows the lid bone, the rows tucked under the face skin stay with the head
      const wl = 1 - smoothstep(0.0, 0.5, g.x);
      row.push(addVert(g.p, n, wl > 0.999 ? { [bone]: 1 } : wl < 0.001 ? { [BONE('head')]: 1 } : { [bone]: wl, [BONE('head')]: 1 - wl }, PART.lid, extra));
    }
    rows.push(row);
  }
  for (let r = 0; r < rows.length - 1; r++) for (let c = 0; c < NL - 1; c++) {
    const a = rows[r][c], b = rows[r][c + 1], cc = rows[r + 1][c + 1], d = rows[r + 1][c];
    for (const t of [[a, b, cc], [a, cc, d]]) {
      const P = t.map((x) => verts[x]);
      const nrm = cross(sub(P[1], P[0]), sub(P[2], P[0]));
      const cen = mul(add(add(P[0], P[1]), P[2]), 1 / 3);
      tris.push(dot(nrm, sub(cen, C)) >= 0 ? t : [t[0], t[2], t[1]]);
    }
  }
}
{
  const start = tris.length;
  for (const side of [1, -1]) { buildLid(side, true); buildLid(side, false); }
  RANGES.lids = [start * 3, (tris.length - start) * 3];
  log(`lids: ${tris.length - start} tris`);
}

// generic orientation check for the appended parts (geometric normal must agree with the vertex normals)
{
  let fixed = 0;
  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    if (vPart[t[0]] === PART.body) continue;
    const a = verts[t[0]], b = verts[t[1]], c = verts[t[2]];
    const n = cross(sub(b, a), sub(c, a));
    const vn = add(add(normals[t[0]], normals[t[1]]), normals[t[2]]);
    if (dot(n, vn) < 0) { tris[ti] = [t[0], t[2], t[1]]; fixed++; }
  }
  log(`parts orientation: ${fixed} triangles re-oriented`);
}

// ------------------------------------------------------------------ 5. per-vertex attributes
const N = verts.length;
log(`total ${N} verts, ${tris.length} tris; baking attributes...`);
const boneName = (i) => SK.names[i];
const groupOf = (bi) => {
  const n = boneName(bi);
  if (/^tail/.test(n)) return 'tail';
  if (/^(head|eye|lid)/.test(n)) return 'head';
  if (n === 'jaw' || n === 'tongue') return 'jaw';
  if (/^ear/.test(n)) return 'ear';
  if (n === 'neck') return 'neck';
  if (/^(pelvis|spine1|spine2|chest)$/.test(n)) return 'torso';
  if (/^scapula/.test(n)) return 'shoulder';
  if (/^upperArm/.test(n)) return 'upperArm';
  if (/^forearm/.test(n)) return 'forearm';
  if (/^(hand|fingers|toes)/.test(n)) return 'paw';
  if (/^foot/.test(n)) return 'hock';
  if (/^thigh/.test(n)) return 'thigh';
  if (/^shin/.test(n)) return 'shin';
  return 'torso';
};
const FUR_LEN = { torso: 1.0, neck: 1.35, head: 0.5, jaw: 0.48, shoulder: 0.95, upperArm: 1.0, forearm: 0.8, paw: 0.36, hock: 0.56, thigh: 1.2, shin: 0.78, tail: 1.2, ear: 0.22 };   // [push-r1 body] chunkier legs   // [push-r8 repair] jaw 0.3 -> 0.48: the chin under the pads was a bare short-fur slab with a hard rim against the long throat fur
const FLUFF = { torso: 0.42, neck: 0.26, head: 0.85, jaw: 0.8, shoulder: 0.45, upperArm: 0.5, forearm: 0.56, paw: 0.6, hock: 0.56, thigh: 0.4, shin: 0.5, tail: 0.36, ear: 0.6 };
function flowOf(group, bi, p, n) {
  switch (group) {
    case 'torso': {
      const side = 1 - Math.abs(n[1]);
      return norm([0, -0.25 - 0.55 * side - (n[2] > 0.3 ? 1.2 * n[2] : 0), -1]);
    }
    case 'neck': return n[1] < -0.1 || n[2] > 0.3 ? [0, -1, -0.25] : [0, -0.35, -1];
    case 'head': {
      // [push-r5 anatomy] radial from a point IN FRONT of the face (nose + 2.5 cm), so the hair flows back from the nose
      // everywhere (the old origin inside the head left a whorl ring on the temple, where p - c ran along the normal);
      // the sides and back of the head blend into a back-and-down flow toward the ear bases and the neck
      const c = add(NOSE_TIP, [0, 0.3, 2.5]);
      let d = norm(sub(p, c));
      d = norm(lerp3(d, norm([0, -0.25, -1]), smoothstep(0.2, 0.8, -n[2])));
      const t = tangentProject(d, n);
      return len(t) < 0.35 ? tangentProject([0, -0.3, -1], n) : t;
    }
    case 'jaw': return norm([0, -0.45, -0.9]);   // [push-r9 face] combed back/down along the jaw into the throat
    case 'thigh': return norm([0, -1, -0.55]);
    case 'tail': return norm(sub(TAIL(boneName(bi)), HEAD(boneName(bi))));
    // [push-r5 anatomy] head skin weighted to an ear bone (round the ear base) follows the head flow: the ear's 'up' flow
    // blended with the head's 'back' flow swirled into a whorl ring on the temple (the pinna sheets set their own comb)
    case 'ear': return flowOf('head', bi, p, n);
    case 'paw': {
      const d = norm(sub(TAIL(boneName(bi)), HEAD(boneName(bi))));
      return norm(add(d, [0, -0.3, 0.4]));
    }
    default: return norm(sub(TAIL(boneName(bi)), HEAD(boneName(bi))));
  }
}
// face helpers (bind space)
const distToEye = (p) => Math.min(dist(p, EYE_L), dist(p, EYE_R));

const A = {
  fur: new Float32Array(N), fluff: new Float32Array(N), density: new Float32Array(N), ao: new Float32Array(N),
  spot: new Float32Array(N), point: new Float32Array(N), skin: new Float32Array(N), part: new Uint8Array(N),
  comb: new Array(N),
};
for (let i = 0; i < N; i++) {
  const p = verts[i], n = normals[i], w = W[i];
  const pb = R3inv(p);   // [push-r3 anatomy] round-2 coordinates for the body thresholds below (they were tuned there)
  const pu = faceUnwarp(p);   // [push-r5 anatomy] round-4 place of a lower-face point (the OH masks below were tuned there)
  const part = vPart[i];
  A.part[i] = part;
  // group weights
  const gw = {};
  for (const k in w) { const g = groupOf(+k); gw[g] = (gw[g] || 0) + w[k]; }
  const g = (name) => gw[name] || 0;
  // ---- white spotting potential (piebald spreads from the ventral midline and the extremities)
  const ventralTorso = (g('torso') + g('shoulder') * 0.6 + g('thigh') * 0.3) * smoothstep(4.8, 3.3, pb[1]) * (1 - 0.25 * smoothstep(1.0, 1.8, Math.abs(p[0])));
  const bib = (g('torso') + g('neck')) * smoothstep(0.05, 0.6, n[2]) * smoothstep(6.3, 4.2, pb[1]) * smoothstep(0.68, 2.38, pb[2]) * 0.96;
  const throat = g('neck') * smoothstep(0.25, -0.6, n[1]) * 0.92 + g('neck') * smoothstep(0.2, 0.8, n[2]) * smoothstep(6.8, 5.4, pb[1]) * 0.9;
  const chin = g('jaw') * 0.9 + g('head') * smoothstep(OHy(13.9), OHy(13.2), pu[1]) * smoothstep(OHz(11.6), OHz(12.6), p[2]) * 0.85;
  const muzzle = g('head') * smoothstep(OHz(13.2), OHz(13.9), p[2]) * smoothstep(OHy(15.0), OHy(14.25), pu[1]) * smoothstep(1.35 * HS, 0.7 * HS, Math.abs(p[0])) * 0.9;
  const blaze = g('head') * smoothstep(OHz(12.6), OHz(13.9), p[2]) * smoothstep(0.75 * HS, 0.15 * HS, Math.abs(p[0])) * smoothstep(OHy(17.2), OHy(15.4), pu[1]) * 0.56;
  const paws = (g('paw') * 0.74 + g('hock') * 0.6 + g('forearm') * smoothstep(1.95, 0.94, pb[1]) * 0.64);
  const legs = (g('forearm') * 0.6 + g('upperArm') * 0.52 + g('shin') * 0.55 + g('thigh') * 0.38) * (1 + 0.25 * clamp(-n[0] * Math.sign(p[0] || 1), 0, 1));
  let spot = Math.max(ventralTorso, bib, throat, chin, muzzle, blaze, paws, Math.min(legs, 0.52));
  spot += g('tail') * 0.0;
  // ---- siamese point potential (cool extremities are darker)
  const faceMask = (g('head') + g('jaw')) * (1 - smoothstep(0.5 * HS, 2.3 * HS, dist(pu, OH([0, 14.75, 13.6])))) * 0.92;
  const headBack = (g('head') + g('jaw')) * 0.18;
  const legPoint = g('paw') + g('hock') * 0.95 + g('forearm') * smoothstep(3.45, 0.94, pb[1]) * 0.95 + g('shin') * smoothstep(3.95, 1.95, pb[1]) * 0.85 + g('upperArm') * 0.25 + g('thigh') * 0.12;
  const tailPoint = g('tail') * smoothstep(-5.55, -7.9, pb[2]) * 0.6 + g('tail') * smoothstep(-7.5, -11.4, pb[2]) * 0.4;
  let point = Math.max(faceMask, headBack, legPoint, tailPoint);
  // ---- fur length / fluff / comb
  let fur = 0, fluff = 0;
  let flow = [0, 0, 0];
  for (const k in w) {
    const grp = groupOf(+k);
    fur += w[k] * (FUR_LEN[grp] ?? 0.8);
    fluff += w[k] * (FLUFF[grp] ?? 0.55);
    flow = add(flow, mul(flowOf(grp, +k, p, n), w[k]));
  }
  // regional modifiers
  const headish = g('head') + g('jaw');
  fur *= 1 + 0.6 * ventralTorso;                                        // belly fluff ([push-r1 body] 0.36 -> 0.6: rounder, lower belly line)
  fur *= 1 + 0.1 * Math.max(bib, throat * 0.9);                        // chest ruff
  if (headish > 0.2) {
    const face = smoothstep(OHz(12.7), OHz(13.7), p[2]) * headish;
    fur = mix(fur, fur * (0.62 + 0.25 * REF), face);                                   // short facial fur
    // [push-r5 anatomy] lay the face fur down (fluff = LEAN in the strand/shell shaders: high = lies flat): front face
    // lean 0.92; a short tuft only on the lower-back cheek edge (below the zygoma); a shorter crown
    fluff = mix(fluff, 0.92, face);
    const cheek = headish * smoothstep(1.5 * HSC, 2.0 * HSC, Math.abs(p[0])) * smoothstep(OHy(15.6), OHy(14.4), p[1]) * smoothstep(OHz(9.8), OHz(11.0), p[2]);
    fur = mix(fur, 0.65 + 0.1 * REF, cheek);                                        // cheek edge (was 1.05: lion-mane bell)
    fluff = mix(fluff, 0.7 - 0.15 * REF, cheek);
    const crown = headish * smoothstep(OHy(16.6), OHy(17.6), p[1]);
    // [push-r8 face] (r7 port f) the crown midline keeps a little more, softly standing fur (the dome reads in silhouette)
    const crownMid = 1 - smoothstep(0.55 * HSC, 1.1 * HSC, Math.abs(p[0]));
    fur = mix(fur, mix(0.55, 0.72, crownMid) * 2.0, crown);
    fluff = mix(fluff, mix(fluff, 0.62, crownMid), crown);
    // round the eye: short hair lying flat, combed radially away from the eye
    const de = distToEye(p) - EYE_RADIUS;
    const rim = headish * (1 - smoothstep(0.25, 0.6, de));
    if (rim > 0) {
      fluff = mix(fluff, 0.95, rim);
      const eC = dist(p, EYE_L) < dist(p, EYE_R) ? EYE_L : EYE_R;
      const rad = tangentProject(norm(sub(p, eC)), n);
      if (len(rad) > 1e-3) flow = lerp3(flow, mul(norm(rad), len(flow) || 1), 0.7 * rim);
    }
    // fluffier fur around the ear bases so the pinnae grow out of the coat
    const earBase = headish * Math.max(0, 1 - Math.min(dist(p, HEAD('earL')), dist(p, HEAD('earR'))) / 1.4);
    const behindEar = smoothstep(0.0, 0.6, earBase) * smoothstep(OHz(10.6), OHz(9.4), p[2]);   // only behind the pinna
    // [push-r5 anatomy] a softer, wider blend (the old 0.32-lean disc stood up round the ear base and read as a whorl ring on
    // the temple in profile, more so once the face fur was laid down)
    const bE = smoothstep(0.0, 1.0, behindEar) * smoothstep(0.9 * HSC, 1.5 * HSC, Math.abs(p[0]));   // [push-r8 face] (r7 port f) lateral/back only
    fur = mix(fur, 0.72, bE);
    fluff = mix(fluff, 0.6, bE);
    {
    // [push-r9 face] lateral to the eye (outer canthus side) the coat fur comes back sooner, so in 3/4 a strip of short
    // fur lies outside the far eye instead of a bald rim
    const lat = smoothstep(EYE_L[0] + 0.1 * HSC, EYE_L[0] + 0.55 * HSC, Math.abs(p[0])) * smoothstep(EYE_L[2] + 0.05 * HSC, EYE_L[2] - 0.45 * HSC, p[2]);   // behind the outer canthus only (not over it)
    const d0 = mix(EYE_RADIUS + 0.12, EYE_RADIUS + 0.07, lat), d1 = mix(EYE_RADIUS + 0.6, EYE_RADIUS + 0.38, lat);
    fur *= mix(0.16, 1.0, smoothstep(d0, d1, distToEye(p)));   // [push-r2 face] .32 -> .16: socket-rim hair no longer fans over the opened eye
  }   // [push-r2 face] .32 -> .16: socket-rim hair no longer fans over the opened eye
    fur *= mix(0.12, 1.0, smoothstep(0.32, 0.72, dist(p, NOSE_TIP)));   // short fur around the nose leather
    const lip = Math.abs(lipSide(p));
    const nearMouth = smoothstep(1.4 * HS, 0.9 * HS, Math.abs(p[0])) * smoothstep(OHz(11.8), OHz(12.6), p[2]);
    // [push-r8 repair] under the lip line the chin fur comes back within ~0.12 (was 0.28 both sides): the bare short band
    // under the pads rendered as a flat grey slab with a hard lower rim (pout)
    const lipS = lipSide(p);
    fur *= mix(1, smoothstep(0.02, lipS < 0 ? 0.12 : 0.28, lip), nearMouth);
  }
  if (headish > 0.2) {
    // [push-r9 face] jaw underside: fur length ramps smoothly from the chin back to the throat length (no per-bone step
    // that drew a hard line under the lip); the comb runs back/down along the jaw
    const CZ = hp(0, -1.85, 0.04)[2];
    const under = headish * smoothstep(-0.15, -0.6, n[1]) * smoothstep(CZ - 0.1 * HSC, CZ - 1.4 * HSC, p[2]) * smoothstep(1.3 * HSC, 0.5 * HSC, Math.abs(p[0]));
    fur = mix(fur, Math.max(fur, 1.0), under);
    if (under > 0.05) flow = lerp3(flow, mul(norm([0, -0.45, -0.9]), len(flow) || 1), 0.6 * under);
  }
  fur *= 1 + 0.18 * g('thigh') * smoothstep(0.0, -0.6, n[2]);          // "pants" behind the thighs
  if (part === PART.body && headish > 0.2) { const ul = underLid(p); if (ul > 0) { fur *= 1 - ul; } }   // [push-r3 face] nothing grows through the lids or the eye
  fur = Math.min(fur, 1.5);                                              // kitten fluff: chest/belly/tail ~1.3 cm max
  // paw soles: bare pads
  const sole = (g('paw') + g('hock') * 0.5) * smoothstep(-0.45, -0.8, n[1]) * smoothstep(0.55, 0.25, pb[1]);
  fur *= 1 - 0.92 * sole;
  let skin = sole;
  let density = 1;
  let comb = flow;
  if (vExtra[i]) {
    const e = vExtra[i];
    fur = e.fur; fluff = e.fluff; density = e.density; skin = e.skin; comb = e.comb;
    if (part === PART.ear) { point = 1; spot = 0.05; }
    if (part === PART.lid) { /* lids share the face colour */ }
    if (part === PART.mouth) { point = 0; spot = 0; }
  }
  comb = tangentProject(comb, n);
  if (len(comb) < 1e-4) comb = tangentProject([0, -1, 0], n);
  if (len(comb) < 1e-4) comb = tangentProject([0, 0, -1], n);
  A.fur[i] = Math.max(0, fur);
  A.fluff[i] = clamp(fluff, 0, 1);
  A.density[i] = clamp(density, 0, 1);
  A.spot[i] = clamp(spot, 0, 1);
  A.point[i] = clamp(point, 0, 1);
  A.skin[i] = clamp(skin, 0, 1);
  A.comb[i] = norm(comb);
}
// smooth the comb field over the mesh (body only) so the flow is coherent
{
  const { nbr } = buildAdjacency(N, tris);
  for (let it = 0; it < 4; it++) {
    const next = A.comb.map((c, i) => {
      if (vPart[i] !== PART.body) return c;
      let s = mul(c, 1);
      for (const j of nbr[i]) if (vPart[j] === PART.body) s = add(s, A.comb[j]);
      const t = tangentProject(s, normals[i]);
      return len(t) > 1e-5 ? norm(t) : c;
    });
    A.comb = next;
  }
  // light smoothing of fur length too
  for (let it = 0; it < 2; it++) {
    const f2 = Float32Array.from(A.fur);
    for (let i = 0; i < N; i++) {
      if (vPart[i] !== PART.body) continue;
      let s = A.fur[i], c = 1;
      for (const j of nbr[i]) if (vPart[j] === PART.body) { s += A.fur[j]; c++; }
      f2[i] = mix(A.fur[i], s / c, 0.5);
    }
    A.fur = f2;
  }
}
// ambient occlusion: cosine-weighted rays marched through the SDF
{
  const DIRS = [];
  const ND = QUICK ? 24 : 64;
  for (let k = 0; k < ND; k++) {
    const y = 1 - (2 * (k + 0.5)) / ND;
    const r = Math.sqrt(1 - y * y);
    const phi = k * Math.PI * (3 - Math.sqrt(5));
    DIRS.push([Math.cos(phi) * r, y, Math.sin(phi) * r]);
  }
  const MAXT = 2.4;
  const march = (o, d) => {
    let t = 0.06;
    for (let s = 0; s < 40 && t < MAXT; s++) {
      const q = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
      const h = sdf(q[0], q[1], q[2]);
      if (h < 0.004) return t;
      t += Math.max(h * 0.9, 0.03);
    }
    // the ground plane occludes too
    if (d[1] < -1e-3) { const tg = (o[1] + 0.02) / -d[1]; if (tg < MAXT) return tg; }
    return -1;
  };
  for (let i = 0; i < N; i++) {
    if (vPart[i] === PART.mouth) { A.ao[i] = vExtra[i].ao; continue; }
    const n = normals[i];
    const o = add(verts[i], mul(n, 0.05));
    let occ = 0, tot = 0;
    for (const d of DIRS) {
      const c = dot(d, n);
      if (c <= 0.05) continue;
      tot += c;
      const t = march(o, d);
      if (t >= 0) occ += c * Math.pow(1 - t / MAXT, 0.7);
    }
    let ao = 1 - occ / Math.max(1e-6, tot);
    if (vPart[i] === PART.lid) ao = Math.min(ao, 0.92);   // [push-r3 face] 0.75 -> 0.92: lids are face skin now (no dark socket ring)
    if (vExtra[i] && vExtra[i].earRim) ao = Math.max(ao, 0.85);   // [push-r3 face] the thin pinna edge is lit through, never a dark outline (was ao x0.6)
    if (vExtra[i] && vExtra[i].earBase) ao = mix(ao, Math.max(ao, 0.8), vExtra[i].earBase);
    A.ao[i] = clamp(ao, 0, 1);
  }
  log('ambient occlusion baked');
}

// ------------------------------------------------------------------ 6. quantise + encode
// Renumber vertices in first-use order of the index list: index deltas become tiny (cheap varints) and the
// vertex cache is used better. Every per-vertex array and both index lists are remapped.
const morton = (() => {
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of verts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  const spread = (x) => { let r = 0; for (let b = 0; b < 10; b++) r += ((x >> b) & 1) * 2 ** (3 * b); return r; };
  return (p) => {
    const q = [0, 1, 2].map((k) => Math.max(0, Math.min(1023, Math.floor(((p[k] - lo[k]) / (hi[k] - lo[k] + 1e-9)) * 1024))));
    return spread(q[0]) + 2 * spread(q[1]) + 4 * spread(q[2]);
  };
})();
const sortTrisMorton = (list) => list
  .map((t) => ({ t, k: morton(mul(add(add(verts[t[0]], verts[t[1]]), verts[t[2]]), 1 / 3)) }))
  .sort((a, b) => a.k - b.k).map((e) => e.t);
// sort each part's triangles along a Morton curve (spatial locality), keeping the part ranges contiguous
for (const name of ['body', 'mouth', 'ears', 'lids']) {
  const [s0, c0] = RANGES[name];
  const sorted = sortTrisMorton(tris.slice(s0 / 3, (s0 + c0) / 3));
  for (let i = 0; i < sorted.length; i++) tris[s0 / 3 + i] = sorted[i];
}
{
  const order = new Int32Array(verts.length).fill(-1);
  let next = 0;
  for (const t of tris) for (const v of t) if (order[v] < 0) order[v] = next++;
  for (let v = 0; v < verts.length; v++) if (order[v] < 0) order[v] = next++;
  const perm = (arr) => { const out = new Array(arr.length); for (let v = 0; v < arr.length; v++) out[order[v]] = arr[v]; return out; };
  verts = perm(verts); normals = perm(normals); W = perm(W);
  for (const k of ['fur', 'fluff', 'density', 'ao', 'spot', 'point', 'skin']) A[k] = Float32Array.from(perm(Array.from(A[k])));
  A.part = Uint8Array.from(perm(Array.from(A.part)));
  A.comb = perm(A.comb);
  tris = tris.map((t) => t.map((v) => order[v]));
  REMAP = order;
}
function topWeights(w) {
  const arr = Object.entries(w).map(([k, v]) => [+k, v]).filter((e) => e[1] > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
  let s = arr.reduce((t, e) => t + e[1], 0) || 1;
  const q = arr.map((e) => [e[0], Math.round((e[1] / s) * 255)]);
  // fix rounding so the sum is exactly 255
  const diff = 255 - q.reduce((t, e) => t + e[1], 0);
  if (q.length) q[0][1] += diff;
  while (q.length < 4) q.push([q.length ? q[0][0] : 0, 0]);
  return q;
}
const octEncode = (v) => {
  let [x, y, z] = v;
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  x /= l1; y /= l1; z /= l1;
  if (z < 0) { const ox = x; x = (1 - Math.abs(y)) * Math.sign(ox || 1); y = (1 - Math.abs(ox)) * Math.sign(y || 1); }
  return [Math.round(clamp(x, -1, 1) * 127), Math.round(clamp(y, -1, 1) * 127)];
};
let bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];
for (const p of verts) for (let k = 0; k < 3; k++) { bmin[k] = Math.min(bmin[k], p[k]); bmax[k] = Math.max(bmax[k], p[k]); }
bmin = bmin.map((x) => Math.floor(x * 100 - 1) / 100);
bmax = bmax.map((x) => Math.ceil(x * 100 + 1) / 100);
const pos = new Uint16Array(N * 3);
const nrmQ = new Int8Array(N * 2);
const combQ = new Int8Array(N * 2);
const bones = new Uint8Array(N * 4);
const weights = new Uint8Array(N * 3);
const furQ = new Uint8Array(N * 4);
const coatQ = new Uint8Array(N * 4);
const FUR_SCALE = 2.0; // cm at 255
const FUR_K = 0.75;
for (let i = 0; i < N; i++) {
  for (let k = 0; k < 3; k++) pos[3 * i + k] = Math.round(((verts[i][k] - bmin[k]) / (bmax[k] - bmin[k])) * 65535);
  const on = octEncode(normals[i]); nrmQ[2 * i] = on[0]; nrmQ[2 * i + 1] = on[1];
  const oc = octEncode(A.comb[i]); combQ[2 * i] = oc[0]; combQ[2 * i + 1] = oc[1];
  const tw = topWeights(W[i]);
  for (let k = 0; k < 4; k++) { bones[4 * i + k] = tw[k][0]; if (k < 3) weights[3 * i + k] = tw[k][1]; }
  furQ[4 * i] = Math.round(clamp(A.fur[i] * FUR_K / FUR_SCALE, 0, 1) * 255);   // [face] FUR_K: overall fur length
  furQ[4 * i + 1] = Math.round(A.ao[i] * 255);
  furQ[4 * i + 2] = Math.round(A.density[i] * 255);
  furQ[4 * i + 3] = Math.round(A.fluff[i] * 255);
  coatQ[4 * i] = Math.round(A.spot[i] * 255);
  coatQ[4 * i + 1] = Math.round(A.point[i] * 255);
  coatQ[4 * i + 2] = A.part[i];
  coatQ[4 * i + 3] = Math.round(A.skin[i] * 255);
}
// ------------------------------------------------------------------ shell LOD: QEM half-edge collapse of the body
// Fur shells are geometry-bound (one full mesh per shell), so they draw a decimated copy of the body. Half-edge
// collapses keep original vertices, so the LOD is only a second index list over the same vertex data.
function decimateBody(targetTris, maxEdge) {
  const nT = RANGES.body[1] / 3;
  const T = tris.slice(0, nT).map((t) => t.slice());
  const alive = new Uint8Array(nT).fill(1);
  const vtri = new Map();
  for (let i = 0; i < nT; i++) for (const v of T[i]) { if (!vtri.has(v)) vtri.set(v, new Set()); vtri.get(v).add(i); }
  const ek = (a, b) => (a < b ? a * 100000 + b : b * 100000 + a);
  const ec = new Map();
  for (const t of T) for (let e = 0; e < 3; e++) { const k = ek(t[e], t[(e + 1) % 3]); ec.set(k, (ec.get(k) || 0) + 1); }
  const locked = new Set();
  for (const [k, c] of ec) if (c !== 2) { locked.add(Math.floor(k / 100000)); locked.add(k % 100000); }
  const Q = new Map();
  for (const v of vtri.keys()) Q.set(v, new Float64Array(10));
  for (let i = 0; i < nT; i++) {
    const [a, b, c] = T[i];
    const n = cross(sub(verts[b], verts[a]), sub(verts[c], verts[a]));
    const l = len(n);
    if (l < 1e-12) continue;
    const [x, y, z] = mul(n, 1 / l);
    const d = -(x * verts[a][0] + y * verts[a][1] + z * verts[a][2]);
    const w = l / 2;
    for (const v of T[i]) {
      const q = Q.get(v);
      q[0] += w * x * x; q[1] += w * x * y; q[2] += w * x * z; q[3] += w * x * d; q[4] += w * y * y;
      q[5] += w * y * z; q[6] += w * y * d; q[7] += w * z * z; q[8] += w * z * d; q[9] += w * d * d;
    }
  }
  const qErr = (q, p) => {
    const [x, y, z] = p;
    return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
  };
  const wDiff = (a, b) => { let s = 0; const keys = new Set([...Object.keys(W[a]), ...Object.keys(W[b])]); for (const k of keys) s += Math.abs((W[a][k] || 0) - (W[b][k] || 0)); return s; };
  const importance = (v) => { const p = verts[v]; return 1 + 4 * smoothstep(OHz(11.8), OHz(13.2), p[2]) * smoothstep(OHy(12.6), OHy(13.6), p[1]); };
  const neighbors = (v) => { const s = new Set(); for (const ti of vtri.get(v)) for (const x of T[ti]) if (x !== v) s.add(x); return s; };
  const valid = (u, v) => {
    const nu = neighbors(u), nv = neighbors(v);
    let shared = 0;
    for (const x of nu) if (nv.has(x)) shared++;
    let edgeTris = 0;
    for (const ti of vtri.get(u)) if (T[ti].includes(v)) edgeTris++;
    if (edgeTris !== 2 || shared !== 2) return false;
    for (const ti of vtri.get(u)) {
      const t = T[ti];
      if (t.includes(v)) continue;
      const P = t.map((x) => verts[x]);
      const P2 = t.map((x) => (x === u ? verts[v] : verts[x]));
      const n0 = cross(sub(P[1], P[0]), sub(P[2], P[0]));
      const n1 = cross(sub(P2[1], P2[0]), sub(P2[2], P2[0]));
      const l1 = len(n1);
      if (l1 < 1e-9 || dot(n0, n1) / (len(n0) * l1 + 1e-12) < 0.55) return false;
      for (let e = 0; e < 3; e++) if (dist(P2[e], P2[(e + 1) % 3]) > maxEdge) return false;
      // reject slivers
      const per = dist(P2[0], P2[1]) + dist(P2[1], P2[2]) + dist(P2[2], P2[0]);
      if (l1 / (per * per) < 0.03) return false;
    }
    return true;
  };
  const cost = (u, v) => {
    const qu = Q.get(u), qv = Q.get(v);
    const q = new Float64Array(10);
    for (let i = 0; i < 10; i++) q[i] = qu[i] + qv[i];
    const l = dist(verts[u], verts[v]);
    return (Math.max(0, qErr(q, verts[v])) + 0.0015 * l * l * l * l + 0.004 * wDiff(u, v) * l * l) * importance(u);
  };
  const heap = [];
  const hpush = (it) => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const hpop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const stamp = new Map();
  const pushBest = (u) => {
    if (locked.has(u) || !vtri.has(u)) return;
    const st = (stamp.get(u) || 0) + 1;
    stamp.set(u, st);
    let best = null;
    for (const v of neighbors(u)) {
      if (!valid(u, v)) continue;
      const c = cost(u, v);
      if (!best || c < best[0]) best = [c, v];
    }
    if (best) hpush([best[0], u, best[1], st]);
  };
  for (const v of vtri.keys()) pushBest(v);
  let count = nT;
  while (count > targetTris && heap.length) {
    const [, u, v, st] = hpop();
    if (stamp.get(u) !== st || !vtri.has(u) || !vtri.has(v)) continue;
    if (!valid(u, v)) { pushBest(u); continue; }
    for (const ti of [...vtri.get(u)]) {
      const t = T[ti];
      if (t.includes(v)) {
        alive[ti] = 0; count--;
        for (const x of t) if (x !== u && vtri.has(x)) vtri.get(x).delete(ti);
      } else {
        T[ti] = t.map((x) => (x === u ? v : x));
        vtri.get(v).add(ti);
      }
    }
    vtri.delete(u);
    const qu = Q.get(u), qv = Q.get(v);
    for (let i = 0; i < 10; i++) qv[i] += qu[i];
    pushBest(v);
    for (const x of neighbors(v)) pushBest(x);
  }
  return T.filter((_, i) => alive[i]);
}
const LOD_TARGET = Number(ARGS.lod || 7600);
const lodTris = sortTrisMorton(decimateBody(LOD_TARGET, 1.0));
log(`shell LOD: body ${RANGES.body[1] / 3} → ${lodTris.length} tris`, edgeStats(lodTris));
const encodeIdx = (list) => {
  const out = [];
  let prev = 0;
  for (const v of list) {
    const d = v - prev;
    prev = v;
    let z = d >= 0 ? d * 2 : -d * 2 - 1;
    do { let b = z & 127; z >>>= 7; if (z) b |= 128; out.push(b); } while (z);
  }
  return Buffer.from(Uint8Array.from(out)).toString('base64');
};

// indices: zigzag delta + LEB128 varint
const flat = tris.flat();
const idxBytes = [];
let prevI = 0;
for (const v of flat) {
  const d = v - prevI;
  prevI = v;
  let z = d >= 0 ? d * 2 : -d * 2 - 1;
  do { let b = z & 127; z >>>= 7; if (z) b |= 128; idxBytes.push(b); } while (z);
}
const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
const stats = {
  vertices: N, triangles: tris.length, bodyVertices: BODY_N, res: RES, ...edgeStats(tris), lodBodyTriangles: lodTris.length,
  furMax: Math.max(...A.fur), buildSeconds: (Date.now() - T0) / 1000,
};
const header = `// kitten/mesh-data.js — GENERATED by tools/build-mesh.mjs (owner: [model]). Do not edit by hand.
// ${N} vertices, ${tris.length} triangles. Bind pose = the frozen skeleton's rest pose (cm, +Y up, faces +Z).
// Encoding (all base64, little-endian):
//   position u16x3 quantised over [min,max]; normal & comb int8x2 octahedral; bones u8x4; weights u8x3
//   (the 4th = 255 - sum);
//   fur u8x4 = (length/${FUR_SCALE}cm, baked AO, strand density, fluff); coat u8x4 = (white-spotting potential,
//   siamese point potential, part code 0 body|1 ear|2 lid|3 mouth, bare-skin mask);
//   index = zigzag-delta LEB128 varints. ranges = [firstIndex, indexCount] per part.
//   lodIndex = decimated body triangles (QEM half-edge collapse, same vertices) used by the fur shells.
`;
const data = {
  version: 1, vertexCount: N, indexCount: flat.length, triangleCount: tris.length,
  min: bmin, max: bmax, furScale: FUR_SCALE,
  ranges: RANGES,
  eye: { radius: EYE_RADIUS, lid: LID },
  // bind-space landmarks used by the procedural masks in engine/shaders.js (injected as #defines)
  // [push-r2 anatomy] given in PATTERN space (patP below / engine/shaders.js patP), like every mask they feed
  landmarks: { eyeL: patP(EYE_L), eyeR: patP(EYE_R), eyeRadius: EYE_RADIUS / HSC, noseTip: patP(NOSE_TIP),
    noseBottomY: patP([0, LM.noseBottomY, LM.noseFrontZ])[1], noseFrontZ: patP([0, LM.noseBottomY, LM.noseFrontZ])[2],
    pawFront: [patP(PAW_F)[0], patP(PAW_F)[2]], pawHind: [patP(PAW_H)[0], patP(PAW_H)[2]] },
  mouth: { cornerL: MOUTH.cornerL, cornerR: MOUTH.cornerR },
  position: b64(pos), normal: b64(nrmQ), comb: b64(combQ), bones: b64(bones), weights: b64(weights),
  fur: b64(furQ), coat: b64(coatQ), index: Buffer.from(Uint8Array.from(idxBytes)).toString('base64'),
  // decimated body (same vertices) for the fur shells
  lodIndexCount: lodTris.length * 3, lodIndex: encodeIdx(lodTris.flat()),
};
const js = `${header}(function (MK) {
  'use strict';
  MK.MeshData = ${JSON.stringify(data)};
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
`;
writeFileSync(OUT, js);
stats.fileBytes = Buffer.byteLength(js);
mkdirSync(path.join(ROOT, 'artifacts/model'), { recursive: true });
writeFileSync(path.join(ROOT, 'artifacts/model/mesh-stats.json'), JSON.stringify(stats, null, 2));
log('wrote', path.relative(ROOT, OUT), stats);
