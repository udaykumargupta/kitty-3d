// kitten/skeleton.js — the kitten's skeleton in its rest pose, plus pose/forward-kinematics helpers.
//
// Rest pose: standing on all four paws, head level, tail straight back, facing +Z.
// Units: centimetres. +Y up, ground at y = 0. The kitten's LEFT is +X (bones ending in "L"), RIGHT is -X ("R").
// Proportions: a ~7 week old kitten (huge round head, big ears, short legs, ~8.5 cm at the shoulder with fur).
//
// Every bone's rest frame is aligned with the world axes (no rest rotation), so:
//   * a pose is just a local rotation (quaternion) + local translation offset per bone,
//   * world_i   = world_parent * T(restLocal_i + pose.pos_i) * R(pose.rot_i)
//   * skin_i    = world_i * T(-restHead_i)            (what the vertex shader multiplies bind-pose vertices by)
//
// Rotation sign conventions (right-hand rule, local axes = world axes at rest):
//   +X rotation : nose/forward-pointing bones pitch DOWN; downward-pointing limbs swing BACKWARD (toward -Z);
//                 backward-pointing tail bones lift UP.
//   +Y rotation : forward-pointing bones turn toward the kitten's LEFT (+X).
//   +Z rotation : roll so the kitten's LEFT side (+X) goes up.
// Euler helpers use order q = qY * qX * qZ (yaw, then pitch, then roll).
//
// The root bone is the kitten's placement: pose.pos[root] = stage position (cm), pose.rot[root] = facing (yaw).
// The skeleton is FROZEN for the build: other modules read positions/lengths from here, never hard-code them.
(function (MK) {
  'use strict';

  // Proportions: a ~7-week kitten (REALISM.md section 3; measured ratios in artifacts/anatomy/measurements.md and
  // artifacts/push-r2/anatomy/NOTES.md). Round 2 (push-r2): head x1.15, legs ~13% shorter (body 0.55 cm lower),
  // torso 6% shorter, tail 6.1 cm and carried low. Round 3 (push-r3, artifacts/push-r3/anatomy/NOTES.md): head x1.21,
  // legs ~10% shorter, torso 5% shorter, tail 0.72 cm segments, eyes closer, longer muzzle, taller ears. Skin-surface
  // numbers (the fur adds ~0.3-1.5 cm on top): nose tip -> rump 13.1 cm, withers 6.3 cm, belly 1.9 cm, head 6.0 cm
  // wide, ears 3.2 cm, tail 5.8 cm (8 x 0.72).
  //
  // The head is laid out in HEAD-LOCAL coordinates around HO, the midpoint between the two eye centres, scaled by
  // HEAD_S, so the head can be moved/resized as one piece. LANDMARKS (below) uses the same frame and is shared with
  // the mesh generator and model.js (nose, mouth, whisker pads, brows ...).
  // [push-r3 anatomy] round 3: legs ~11% shorter (body 0.4 cm lower, legs compressed below R3.legTop) and the torso
  // 5% shorter (z about R3.zc). b3() maps a round-2 bind point to round 3; body literals below are written in
  // round-2 coordinates through it (patP in engine/shaders.js undoes it before the round-2 -> round-1 map).
  const R3 = { drop: 0.4, legTop: 4.0, zc: -1.5, zs: 0.95 };
  const b3 = (p) => [p[0],
    p[1] >= R3.legTop ? p[1] - R3.drop : (p[1] > 0.5 ? 0.5 + (p[1] - 0.5) * (R3.legTop - R3.drop - 0.5) / (R3.legTop - 0.5) : p[1]),
    R3.zc + (p[2] - R3.zc) * R3.zs];
  // the head keeps its place in front of the shoulders (not pulled back with the shorter torso): z + 0.17
  const HO = ((q) => [q[0], q[1], q[2] + 0.17])(b3([0, 7.92, 5.25]));
  const HEAD_S = 1.21;                      // head-local unit (cm) -> bind cm ([push-r3 anatomy] 1.15 -> 1.21)
  const h = (x, y, z) => [HO[0] + HEAD_S * x, HO[1] + HEAD_S * y, HO[2] + HEAD_S * z];
  const EYE_X = 0.9;                       // head-local; [push-r3 anatomy] 1.12 -> 1.05: eye spacing / head width 0.43 like the photos
  const EYE_R = 0.74 * HEAD_S;               // eyeball radius ([push-r4 anatomy] 0.6 -> 0.7: bigger, sweeter kitten eyes)
  const EYE_SPLAY = 7 * Math.PI / 180;      // optical axes splay outward (round 2: 10 -> 7 deg, a more frontal face)
  const eyeTail = (s) => h(s * (EYE_X + 0.74 * Math.sin(EYE_SPLAY)), -0.15, 0.74 * Math.cos(EYE_SPLAY));

  // name, parent, head [x,y,z], tail [x,y,z], radius (approx flesh radius around the bone, cm), deform (skinned by body mesh)
  const L = [
    ['root', null, [0, 0, 0], [0, 0, 2], 0, false],

    // spine: a short, nearly level back; the neck rises steeply and is hidden in the ruff
    ['pelvis', 'root', b3([0, 5.3, -4.98]), b3([0, 5.7, -3.19]), 2.0, true],
    ['spine1', 'pelvis', b3([0, 5.7, -3.19]), b3([0, 5.9, -1.22]), 2.1, true],
    ['spine2', 'spine1', b3([0, 5.9, -1.22]), b3([0, 5.85, 0.94]), 2.2, true],
    ['chest', 'spine2', b3([0, 5.85, 0.94]), b3([0, 6.0, 2.26]), 2.1, true],
    ['neck', 'chest', b3([0, 6.0, 2.26]), h(0, -0.45, -2.3), 1.5, true],

    // head (atlas joint -> nose tip), jaw hinge -> chin, ears base -> tip, eyes centre -> along the optical axis
    ['head', 'neck', h(0, -0.45, -2.3), h(0, -0.92, 1.58), 2.0 * HEAD_S, true],
    ['jaw', 'head', h(0, -1.84, -1.9), h(0, -2.28, 0.4), 0.75 * HEAD_S, true],
    ['tongue', 'jaw', h(0, -1.82, -1.16), h(0, -1.84, 0.1), 0.33 * HEAD_S, false],   // [push-r5 anatomy] follows the raised mouth (inside the smaller chin)
    ['earL', 'head', h(1.85, 1.15, -1.3), h(3.6, 3.35, -1.4), 0.75 * HEAD_S, true],   // [push-r3 anatomy] taller, rising well above the crown; [push-r5 anatomy] tilted ~5 deg further out (same length)
    ['earR', 'head', h(-1.85, 1.15, -1.3), h(-3.6, 3.35, -1.4), 0.75 * HEAD_S, true],
    ['eyeL', 'head', h(EYE_X, -0.15, 0), eyeTail(1), EYE_R, false],
    ['eyeR', 'head', h(-EYE_X, -0.15, 0), eyeTail(-1), EYE_R, false],
    ['lidUpperL', 'head', h(EYE_X, -0.15, 0), h(1 * EYE_X - 0.2040, 0.4777, 0.11), 0.66 * HEAD_S, false],
    ['lidLowerL', 'head', h(EYE_X, -0.15, 0), h(1 * EYE_X - -0.2040, -0.7777, 0.11), 0.66 * HEAD_S, false],
    ['lidUpperR', 'head', h(-EYE_X, -0.15, 0), h(-1 * EYE_X - -0.2040, 0.4777, 0.11), 0.66 * HEAD_S, false],
    ['lidLowerR', 'head', h(-EYE_X, -0.15, 0), h(-1 * EYE_X - 0.2040, -0.7777, 0.11), 0.66 * HEAD_S, false],

    // front legs (scapula -> humerus -> radius/ulna -> metacarpus -> digits): short, elbow just under the chest
    ['scapulaL', 'chest', b3([1.1, 5.95, 1.18]), b3([1.45, 4.05, 2.17]), 1.1, true],
    ['upperArmL', 'scapulaL', b3([1.45, 4.05, 2.17]), b3([1.5, 2.45, 1.56]), 0.85, true],
    ['forearmL', 'upperArmL', b3([1.5, 2.45, 1.56]), b3([1.45, 0.93, 1.98]), 0.58, true],
    ['handL', 'forearmL', b3([1.45, 0.93, 1.98]), b3([1.45, 0.5, 2.35]), 0.5, true],
    ['fingersL', 'handL', b3([1.45, 0.5, 2.35]), b3([1.45, 0.38, 3.12]), 0.55, true],
    ['scapulaR', 'chest', b3([-1.1, 5.95, 1.18]), b3([-1.45, 4.05, 2.17]), 1.1, true],
    ['upperArmR', 'scapulaR', b3([-1.45, 4.05, 2.17]), b3([-1.5, 2.45, 1.56]), 0.85, true],
    ['forearmR', 'upperArmR', b3([-1.5, 2.45, 1.56]), b3([-1.45, 0.93, 1.98]), 0.58, true],
    ['handR', 'forearmR', b3([-1.45, 0.93, 1.98]), b3([-1.45, 0.5, 2.35]), 0.5, true],
    ['fingersR', 'handR', b3([-1.45, 0.5, 2.35]), b3([-1.45, 0.38, 3.12]), 0.55, true],

    // hind legs (femur -> tibia -> metatarsus -> digits); digitigrade: the hock is the raised "heel"
    ['thighL', 'pelvis', b3([1.4, 4.85, -4.7]), b3([1.62, 2.85, -3.33]), 1.5, true],
    ['shinL', 'thighL', b3([1.62, 2.85, -3.33]), b3([1.5, 1.83, -5.5]), 0.78, true],
    ['footL', 'shinL', b3([1.5, 1.83, -5.5]), b3([1.45, 0.5, -4.74]), 0.5, true],
    ['toesL', 'footL', b3([1.45, 0.5, -4.74]), b3([1.45, 0.38, -4.04]), 0.55, true],
    ['thighR', 'pelvis', b3([-1.4, 4.85, -4.7]), b3([-1.62, 2.85, -3.33]), 1.5, true],
    ['shinR', 'thighR', b3([-1.62, 2.85, -3.33]), b3([-1.5, 1.83, -5.5]), 0.78, true],
    ['footR', 'shinR', b3([-1.5, 1.83, -5.5]), b3([-1.45, 0.5, -4.74]), 0.5, true],
    ['toesR', 'footR', b3([-1.45, 0.5, -4.74]), b3([-1.45, 0.38, -4.04]), 0.55, true],
  ];

  // tail: 8 segments (6.1 cm of skin, ~7 cm with the fluffy tip), leaving the rump and curving gently down (a
  // kitten carries its short tail low); each segment drops a little more than the one before
  const TAIL_SEGMENTS = 8;
  const TAIL_SEG_LEN = 0.72;                // [push-r3 anatomy] 0.76 -> 0.72 (5.8 cm of skin)
  const tailDrop = (i) => 0.1 + 0.035 * i;
  const TAIL0 = b3([0, 5.55, -5.69]);
  for (let i = 0, y0 = TAIL0[1], z0 = TAIL0[2]; i < TAIL_SEGMENTS; i++) {
    const dy = tailDrop(i), dz = Math.sqrt(TAIL_SEG_LEN * TAIL_SEG_LEN - dy * dy);
    L.push([
      `tail${i + 1}`,
      i === 0 ? 'pelvis' : `tail${i}`,
      [0, y0, z0],
      [0, y0 - dy, z0 - dz],
      0.62 - i * 0.04,
      true,
    ]);
    y0 -= dy; z0 -= dz;
  }

  // Face/body landmarks in bind space (cm), shared by tools/build-mesh.mjs (sculpt, mouth cut, attributes) and
  // kitten/model.js (teeth, whiskers). Head landmarks follow the head bone; `HO` is the head-local origin.
  const LANDMARKS = {
    HO,
    headScale: HEAD_S,                    // head-local cm -> bind cm (every head landmark below is already scaled)
    eyeRadius: EYE_R,
    noseTip: h(0, -1.10, 1.54),            // [push-r5 anatomy] lower nose (eye -> nose bottom ~0.63 interocular, like the photos), no extra projection
               // front of the nose leather (round 2: the muzzle projects 1.2 mm more)
    noseBottomY: HO[1] - 1.33 * HEAD_S,    // lower edge of the nose leather ([push-r5 anatomy] 1.15 -> 1.33)
    noseFrontZ: HO[2] + 1.28 * HEAD_S,     // where the bridge fur ends and the leather starts
    padL: h(0.36, -1.43, 1.0),            // whisker-pad (mystacial pad) centre, left ([push-r5 anatomy] up: the pad tops meet the nose bottom; [push-r6 anatomy] two round lobes under the nose: down 0.12, forward 0.02)
    padR: [0.328 * HEAD_S, 0.257 * HEAD_S, 0.343 * HEAD_S],   // whisker-pad radii ([push-r5 anatomy] flatter ovals, no white pillow; [push-r6 anatomy] rounder, deeper lobes, still lower than round 4's pillow)
    mouthCornerL: h(0.44, -1.68, 0.70),   // left mouth corner (commissure) ([push-r5 anatomy] raised under the pads, -1.86 -> -1.64; [push-r6 anatomy] tucked under/behind the pads, narrower)
    lipY0: HO[1] - 1.66 * HEAD_S,         // lip-line height at the midline ([push-r5 anatomy] -1.89 -> -1.66: short philtrum)
    lipCurve: 0.08 / HEAD_S,              // the lip line falls by lipCurve * x^2 toward the corners
    chin: h(0, -1.90, 0.12),              // chin centre ([push-r5 anatomy] smaller, receding)
    browL: h(0.73, 0.6699999999999999, 0.12),           // eyebrow-whisker roots, left
    cheekL: h(2.05, -0.6, -1.05),        // genal (cheek) whisker roots, left ([push-r5 anatomy] follow the higher cheeks)
    skullTop: h(0, 2.05, -1.05),          // top of the cranium (skin)
    withers: b3([0, 6.7, 1.23]),               // top of the shoulder blades (skin)
    sternum: b3([0, 3.9, 3.1]),               // front of the chest (skin)
    tailBase: b3([0, 5.6, -6.02]),             // where the tail leaves the rump (skin, top)
    // PATTERN SPACE: the coat masks in engine/shaders.js (muzzle, bib, M lines, stripes, nose, pads ...) are authored
    // in the round-1 bind space. patP() (shaders.js; tools/build-mesh.mjs for the landmark defines) maps a current
    // bind point there: the head by the inverse head similarity, the body by undoing the leg drop, the torso
    // z-shortening and the shorter tail. Retune these numbers whenever the proportions above change.
    pattern: {
      hoOld: [0, 8.35, 5.3], headScale: HEAD_S,           // head: pOld = hoOld + (p - HO) / headScale
      drop: 0.55, legTop: 4.0,                            // body: y above legTop was lowered by drop, legs compressed below it
      zc: -1.5, zs: 0.94,                                 // torso z scaled by zs about zc
      tailZ: -5.69, tailZOld: -5.95, tailS: 0.92 / 0.76,  // tail z beyond tailZ scaled by tailS (old/new)
      // [push-r3 anatomy] round 3 -> round 2 (applied first, body only; the head uses HO/headScale directly):
      // y above legTop - drop rises by drop, legs stretch back; torso z unscaled about zc; tail z beyond tailZ
      // (round-3 tail start) scaled by tailS onto the round-2 tail starting at tailZ2
      r3: { drop: R3.drop, legTop: R3.legTop, zc: R3.zc, zs: R3.zs, tailZ: TAIL0[2], tailZ2: -5.69, tailS: 0.76 / TAIL_SEG_LEN },
      // [push-r5 anatomy] round 5 -> round 4 lower face (applied first, head-local units): the nose came down, the pads,
      // mouth and chin went up. Head-local y yNew[i] maps to yOld[i] (piecewise linear) on the front of the lower face,
      // fading out laterally (|x| x0..x1) and backward (z z1..z0), so every round-4 coat mask follows the moved features.
      face: { yNew: [-0.75, -1.10, -1.33, -1.66, -1.90, -2.80], yOld: [-0.75, -0.92, -1.15, -1.89, -2.05, -2.80], x0: 0.9, x1: 1.6, z0: -1.5, z1: -0.6,
        // below the lip the round-5 lower lip / chin stand further forward than the round-4 chin: shift them back by dz
        // (most at the lip line, ~0.2 at the chin): dz * smoothstep(dzY0, dzY1, y) * (1 - dzK * smoothstep(dzY1, dzY2, y))
        dz: -0.6, dzY0: -1.62, dzY1: -1.72, dzY2: -1.98, dzK: 0.65 },
    },
  };

  const GROUPS = {
    spine: ['pelvis', 'spine1', 'spine2', 'chest'],
    neckHead: ['neck', 'head'],
    face: ['jaw', 'tongue', 'eyeL', 'eyeR', 'lidUpperL', 'lidLowerL', 'lidUpperR', 'lidLowerR', 'earL', 'earR'],
    legFL: ['scapulaL', 'upperArmL', 'forearmL', 'handL', 'fingersL'],
    legFR: ['scapulaR', 'upperArmR', 'forearmR', 'handR', 'fingersR'],
    legBL: ['thighL', 'shinL', 'footL', 'toesL'],
    legBR: ['thighR', 'shinR', 'footR', 'toesR'],
    tail: Array.from({ length: TAIL_SEGMENTS }, (_, i) => `tail${i + 1}`),
  };

  function mirrorName(name) {
    if (/L$/.test(name) && !/^tail/.test(name)) return name.slice(0, -1) + 'R';
    if (/R$/.test(name) && !/^tail/.test(name)) return name.slice(0, -1) + 'L';
    return name;
  }

  let cached = null;

  /** Build (once) and return the immutable skeleton description. */
  function get() {
    if (cached) return cached;
    const n = L.length;
    const names = L.map((b) => b[0]);
    const index = Object.create(null);
    names.forEach((nm, i) => { index[nm] = i; });
    const parent = new Int16Array(n);
    const head = new Float32Array(3 * n);
    const tail = new Float32Array(3 * n);
    const length = new Float32Array(n);
    const radius = new Float32Array(n);
    const restLocal = new Float32Array(3 * n);
    const deform = new Uint8Array(n);
    const side = new Int8Array(n);
    const mirror = new Int16Array(n);
    const children = names.map(() => []);
    L.forEach(([nm, par, h, t, r, d], i) => {
      const p = par === null ? -1 : index[par];
      if (par !== null && p === undefined) throw new Error(`skeleton: unknown parent ${par} for ${nm}`);
      if (p >= i) throw new Error(`skeleton: parent ${par} must precede ${nm}`);
      parent[i] = p;
      head.set(h, 3 * i);
      tail.set(t, 3 * i);
      length[i] = Math.hypot(t[0] - h[0], t[1] - h[1], t[2] - h[2]);
      radius[i] = r;
      deform[i] = d ? 1 : 0;
      side[i] = h[0] > 0.01 ? 1 : h[0] < -0.01 ? -1 : 0;
      for (let k = 0; k < 3; k++) restLocal[3 * i + k] = p < 0 ? h[k] : h[k] - L[p][2][k];
      if (p >= 0) children[p].push(i);
    });
    names.forEach((nm, i) => { mirror[i] = index[mirrorName(nm)]; });
    const groups = {};
    for (const g in GROUPS) groups[g] = GROUPS[g].map((nm) => index[nm]);
    cached = Object.freeze({
      names, index, count: n, parent, head, tail, length, radius, restLocal, deform, side, mirror, children, groups,
      TAIL_SEGMENTS,
      landmarks: LANDMARKS,
      /** Rest-pose world position of a bone's head (joint). */
      restHead(i) { return [head[3 * i], head[3 * i + 1], head[3 * i + 2]]; },
      restTail(i) { return [tail[3 * i], tail[3 * i + 1], tail[3 * i + 2]]; },
    });
    return cached;
  }

  /**
   * A pose: per-bone local rotation (quaternion, identity = rest) and local translation OFFSET (added to the rest
   * offset; normally 0 except root/pelvis), plus a few non-bone parameters the renderer understands.
   */
  function createPose(skel = get()) {
    const rot = new Float32Array(4 * skel.count);
    for (let i = 0; i < skel.count; i++) rot[4 * i + 3] = 1;
    return {
      rot,
      pos: new Float32Array(3 * skel.count),
      pupil: 0.55,   // 0 = narrow slit, ~0.55 = relaxed, 1 = fully round / dilated
      furPuff: 0,    // 0..1 fur fluffed up (startled / cold)
      whiskers: 0,   // -1 swept back (relaxed, sleepy) .. 0 neutral .. 1 fanned forward (curious, hunting)
    };
  }

  function resetPose(pose) {
    pose.rot.fill(0);
    for (let i = 3; i < pose.rot.length; i += 4) pose.rot[i] = 1;
    pose.pos.fill(0);
    pose.pupil = 0.55;
    pose.furPuff = 0;
    pose.whiskers = 0;
    return pose;
  }

  function copyPose(out, src) {
    out.rot.set(src.rot);
    out.pos.set(src.pos);
    out.pupil = src.pupil;
    out.furPuff = src.furPuff;
    out.whiskers = src.whiskers;
    return out;
  }

  /** out = blend(a, b, t): slerp rotations, lerp translations and scalar params. out may alias a or b. */
  function blendPose(out, a, b, t) {
    const n = a.rot.length / 4;
    for (let i = 0; i < n; i++) {
      const o = 4 * i;
      let bx = b.rot[o], by = b.rot[o + 1], bz = b.rot[o + 2], bw = b.rot[o + 3];
      const ax = a.rot[o], ay = a.rot[o + 1], az = a.rot[o + 2], aw = a.rot[o + 3];
      let cos = ax * bx + ay * by + az * bz + aw * bw;
      if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
      let s0 = 1 - t, s1 = t;
      if (1 - cos > 1e-5) {
        const om = Math.acos(Math.min(1, cos));
        const sn = Math.sin(om);
        s0 = Math.sin((1 - t) * om) / sn;
        s1 = Math.sin(t * om) / sn;
      }
      let x = s0 * ax + s1 * bx, y = s0 * ay + s1 * by, z = s0 * az + s1 * bz, w = s0 * aw + s1 * bw;
      const l = Math.hypot(x, y, z, w) || 1;
      out.rot[o] = x / l; out.rot[o + 1] = y / l; out.rot[o + 2] = z / l; out.rot[o + 3] = w / l;
    }
    for (let i = 0; i < a.pos.length; i++) out.pos[i] = a.pos[i] + (b.pos[i] - a.pos[i]) * t;
    out.pupil = a.pupil + (b.pupil - a.pupil) * t;
    out.furPuff = a.furPuff + (b.furPuff - a.furPuff) * t;
    out.whiskers = a.whiskers + (b.whiskers - a.whiskers) * t;
    return out;
  }

  /** Set bone i's local rotation from Euler angles (radians), order q = qY * qX * qZ. */
  function setEuler(pose, i, x, y, z) {
    const q = MK.math.quat.fromEuler([0, 0, 0, 1], x, y, z);
    pose.rot.set(q, 4 * i);
    return pose;
  }

  /** Pre-multiply bone i's local rotation by q (q applied in the parent frame, after the existing rotation). */
  function rotateBone(pose, i, q) {
    const cur = pose.rot.subarray(4 * i, 4 * i + 4);
    const r = MK.math.quat.multiply([0, 0, 0, 1], q, cur);
    pose.rot.set(r, 4 * i);
    return pose;
  }

  /** Forward kinematics: writes one column-major mat4 per bone into outWorld (Float32Array(16 * count)). */
  function forward(skel, pose, outWorld) {
    const n = skel.count;
    const rot = pose.rot;
    const pos = pose.pos;
    const rl = skel.restLocal;
    const par = skel.parent;
    for (let i = 0; i < n; i++) {
      const qx = rot[4 * i], qy = rot[4 * i + 1], qz = rot[4 * i + 2], qw = rot[4 * i + 3];
      const tx = rl[3 * i] + pos[3 * i], ty = rl[3 * i + 1] + pos[3 * i + 1], tz = rl[3 * i + 2] + pos[3 * i + 2];
      // local = T * R
      const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
      const xx = qx * x2, xy = qx * y2, xz = qx * z2, yy = qy * y2, yz = qy * z2, zz = qz * z2;
      const wx = qw * x2, wy = qw * y2, wz = qw * z2;
      const l00 = 1 - (yy + zz), l01 = xy - wz, l02 = xz + wy;
      const l10 = xy + wz, l11 = 1 - (xx + zz), l12 = yz - wx;
      const l20 = xz - wy, l21 = yz + wx, l22 = 1 - (xx + yy);
      const o = 16 * i;
      const p = par[i];
      if (p < 0) {
        outWorld[o] = l00; outWorld[o + 1] = l10; outWorld[o + 2] = l20; outWorld[o + 3] = 0;
        outWorld[o + 4] = l01; outWorld[o + 5] = l11; outWorld[o + 6] = l21; outWorld[o + 7] = 0;
        outWorld[o + 8] = l02; outWorld[o + 9] = l12; outWorld[o + 10] = l22; outWorld[o + 11] = 0;
        outWorld[o + 12] = tx; outWorld[o + 13] = ty; outWorld[o + 14] = tz; outWorld[o + 15] = 1;
      } else {
        const po = 16 * p;
        const a00 = outWorld[po], a01 = outWorld[po + 1], a02 = outWorld[po + 2];
        const a10 = outWorld[po + 4], a11 = outWorld[po + 5], a12 = outWorld[po + 6];
        const a20 = outWorld[po + 8], a21 = outWorld[po + 9], a22 = outWorld[po + 10];
        const a30 = outWorld[po + 12], a31 = outWorld[po + 13], a32 = outWorld[po + 14];
        // column 0 = A * (l00, l10, l20, 0)
        outWorld[o] = a00 * l00 + a10 * l10 + a20 * l20;
        outWorld[o + 1] = a01 * l00 + a11 * l10 + a21 * l20;
        outWorld[o + 2] = a02 * l00 + a12 * l10 + a22 * l20;
        outWorld[o + 3] = 0;
        outWorld[o + 4] = a00 * l01 + a10 * l11 + a20 * l21;
        outWorld[o + 5] = a01 * l01 + a11 * l11 + a21 * l21;
        outWorld[o + 6] = a02 * l01 + a12 * l11 + a22 * l21;
        outWorld[o + 7] = 0;
        outWorld[o + 8] = a00 * l02 + a10 * l12 + a20 * l22;
        outWorld[o + 9] = a01 * l02 + a11 * l12 + a21 * l22;
        outWorld[o + 10] = a02 * l02 + a12 * l12 + a22 * l22;
        outWorld[o + 11] = 0;
        outWorld[o + 12] = a00 * tx + a10 * ty + a20 * tz + a30;
        outWorld[o + 13] = a01 * tx + a11 * ty + a21 * tz + a31;
        outWorld[o + 14] = a02 * tx + a12 * ty + a22 * tz + a32;
        outWorld[o + 15] = 1;
      }
    }
    return outWorld;
  }

  /** Skinning palette: skin_i = world_i * T(-restHead_i). */
  function skinning(skel, world, outPalette) {
    const h = skel.head;
    for (let i = 0; i < skel.count; i++) {
      const o = 16 * i;
      const x = -h[3 * i], y = -h[3 * i + 1], z = -h[3 * i + 2];
      for (let k = 0; k < 12; k++) outPalette[o + k] = world[o + k];
      outPalette[o + 12] = world[o] * x + world[o + 4] * y + world[o + 8] * z + world[o + 12];
      outPalette[o + 13] = world[o + 1] * x + world[o + 5] * y + world[o + 9] * z + world[o + 13];
      outPalette[o + 14] = world[o + 2] * x + world[o + 6] * y + world[o + 10] * z + world[o + 14];
      outPalette[o + 15] = 1;
    }
    return outPalette;
  }

  /** World position of bone i's joint (head) from FK output. */
  function jointWorld(world, i, out = [0, 0, 0]) {
    out[0] = world[16 * i + 12]; out[1] = world[16 * i + 13]; out[2] = world[16 * i + 14];
    return out;
  }

  /** World position of bone i's tail end (rest tail carried by the bone's posed frame). */
  function tailWorld(skel, world, i, out = [0, 0, 0]) {
    const o = 16 * i;
    const x = skel.tail[3 * i] - skel.head[3 * i];
    const y = skel.tail[3 * i + 1] - skel.head[3 * i + 1];
    const z = skel.tail[3 * i + 2] - skel.head[3 * i + 2];
    out[0] = world[o] * x + world[o + 4] * y + world[o + 8] * z + world[o + 12];
    out[1] = world[o + 1] * x + world[o + 5] * y + world[o + 9] * z + world[o + 13];
    out[2] = world[o + 2] * x + world[o + 6] * y + world[o + 10] * z + world[o + 14];
    return out;
  }

  MK.Skeleton = {
    get, createPose, resetPose, copyPose, blendPose, setEuler, rotateBone,
    forward, skinning, jointWorld, tailWorld, mirrorName,
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
