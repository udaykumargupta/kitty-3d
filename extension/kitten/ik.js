// kitten/ik.js — inverse kinematics for the kitten (owned by [motion]).
//
// Everything here works on a pose + a world-matrix buffer produced by MK.Skeleton.forward().
// Rest frames are world-aligned (see skeleton.js), so a bone's WORLD rotation is simply "the rotation that
// takes its rest direction onto its posed direction". We aim bones by building an orthonormal frame
// (direction + a lateral "side" axis) for rest and target and taking R = Btarget * Brest^T. Using the body's
// lateral axis as the side axis keeps legs untwisted; the bend direction comes from the 2-bone solve.
//
// Legs:
//   front (scapula, upperArm, forearm, hand, fingers): scapula rotation is set by the caller; the wrist is
//     placed from the paw target and a chosen metacarpus pitch; upperArm+forearm is analytic 2-bone IK with
//     the elbow pole pointing BACK.
//   hind (thigh, shin, foot, toes): digitigrade. The metatarsus ("foot") pitch is chosen (≈32° forward of
//     vertical when standing, ≈90° = flat on the floor when sitting), which places the hock; thigh+shin is
//     2-bone IK with the knee pole pointing FORWARD. That is the analytic 3-bone solution with the extra
//     degree of freedom fixed by the metatarsus angle.
//   The paw target is the knuckle/ball joint (fingers / toes head). Digits get their own direction.
//
// All functions are allocation-free (module scratch vectors), so they can run every frame.
(function (MK) {
  'use strict';

  // scratch vectors are Float64Arrays: unboxed doubles, no element-kind transitions, no GC pressure
  const v3 = () => new Float64Array(3);
  const q4 = () => { const q = new Float64Array(4); q[3] = 1; return q; };
  const S = { a: v3(), b: v3(), c: v3(), d: v3(), e: v3(), f: v3(), g: v3(), h: v3(), q: q4(), q2: q4(), q3: q4(), side: v3() };
  const REST_SIDE = new Float64Array([1, 0, 0]);

  function len3(x, y, z) { return Math.sqrt(x * x + y * y + z * z); }
  function norm(out, a) {
    const l = len3(a[0], a[1], a[2]);
    if (l < 1e-9) { out[0] = 0; out[1] = 0; out[2] = 1; return out; }
    out[0] = a[0] / l; out[1] = a[1] / l; out[2] = a[2] / l; return out;
  }
  function cross(out, a, b) {
    const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
    out[0] = x; out[1] = y; out[2] = z; return out;
  }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  const OUT = { reach: 0, reachRatio: 0 }; // twoBone / solveLeg results (avoid returning boxed doubles)

  /** Quaternion of the rotation part of a column-major mat4 stored at m[o..o+15] (assumes no scale). */
  // 3x3 rotation passed through a scratch buffer (row-major) — passing 9 doubles as arguments to a
  // non-inlined function would box each of them on the heap every call.
  const M9 = new Float64Array(9);
  function quatFromMat(out, m, o) {
    M9[0] = m[o]; M9[1] = m[o + 4]; M9[2] = m[o + 8];
    M9[3] = m[o + 1]; M9[4] = m[o + 5]; M9[5] = m[o + 9];
    M9[6] = m[o + 2]; M9[7] = m[o + 6]; M9[8] = m[o + 10];
    return quatFromM9(out);
  }
  function quatFromBasis(out, m00, m01, m02, m10, m11, m12, m20, m21, m22) {
    M9[0] = m00; M9[1] = m01; M9[2] = m02; M9[3] = m10; M9[4] = m11; M9[5] = m12; M9[6] = m20; M9[7] = m21; M9[8] = m22;
    return quatFromM9(out);
  }
  function quatFromM9(out) {
    const m00 = M9[0], m01 = M9[1], m02 = M9[2], m10 = M9[3], m11 = M9[4], m12 = M9[5], m20 = M9[6], m21 = M9[7], m22 = M9[8];
    const tr = m00 + m11 + m22;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      out[3] = 0.25 * s; out[0] = (m21 - m12) / s; out[1] = (m02 - m20) / s; out[2] = (m10 - m01) / s;
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
      out[3] = (m21 - m12) / s; out[0] = 0.25 * s; out[1] = (m01 + m10) / s; out[2] = (m02 + m20) / s;
    } else if (m11 > m22) {
      const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
      out[3] = (m02 - m20) / s; out[0] = (m01 + m10) / s; out[1] = 0.25 * s; out[2] = (m12 + m21) / s;
    } else {
      const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
      out[3] = (m10 - m01) / s; out[0] = (m02 + m20) / s; out[1] = (m12 + m21) / s; out[2] = 0.25 * s;
    }
    const l = Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2] + out[3] * out[3]) || 1;
    out[0] /= l; out[1] /= l; out[2] /= l; out[3] /= l;
    return out;
  }

  /**
   * World rotation mapping (restDir, restSide) onto (dir, side). side need not be orthogonal to dir.
   * Falls back to a perpendicular when side is (nearly) parallel to dir.
   */
  function frameRot(out, restDir, restSide, dir, side) {
    const d0 = norm(S.a, restDir);
    let k = restSide[0] * d0[0] + restSide[1] * d0[1] + restSide[2] * d0[2];
    S.b[0] = restSide[0] - d0[0] * k; S.b[1] = restSide[1] - d0[1] * k; S.b[2] = restSide[2] - d0[2] * k;
    const s0 = norm(S.b, S.b);
    const u0 = cross(S.c, d0, s0);
    const d1 = norm(S.d, dir);
    k = side[0] * d1[0] + side[1] * d1[1] + side[2] * d1[2];
    S.e[0] = side[0] - d1[0] * k; S.e[1] = side[1] - d1[1] * k; S.e[2] = side[2] - d1[2] * k;
    if (len3(S.e[0], S.e[1], S.e[2]) < 1e-4) { // degenerate: pick anything perpendicular
      S.e[0] = d1[1]; S.e[1] = -d1[0]; S.e[2] = 0;
      if (len3(S.e[0], S.e[1], S.e[2]) < 1e-4) { S.e[0] = 0; S.e[1] = d1[2]; S.e[2] = -d1[1]; }
    }
    const s1 = norm(S.e, S.e);
    const u1 = cross(S.f, d1, s1);
    // R = [d1 s1 u1] * [d0 s0 u0]^T   (columns)
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) M9[3 * r + c] = d1[r] * d0[c] + s1[r] * s0[c] + u1[r] * u0[c];
    }
    return quatFromM9(out);
  }

  /** Recompute bone i's world matrix from its parent's (same math as Skeleton.forward for one bone). */
  function fkBone(skel, pose, W, i) {
    const rot = pose.rot, pos = pose.pos, rl = skel.restLocal;
    const qx = rot[4 * i], qy = rot[4 * i + 1], qz = rot[4 * i + 2], qw = rot[4 * i + 3];
    const tx = rl[3 * i] + pos[3 * i], ty = rl[3 * i + 1] + pos[3 * i + 1], tz = rl[3 * i + 2] + pos[3 * i + 2];
    const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
    const xx = qx * x2, xy = qx * y2, xz = qx * z2, yy = qy * y2, yz = qy * z2, zz = qz * z2;
    const wx = qw * x2, wy = qw * y2, wz = qw * z2;
    const l00 = 1 - (yy + zz), l01 = xy - wz, l02 = xz + wy;
    const l10 = xy + wz, l11 = 1 - (xx + zz), l12 = yz - wx;
    const l20 = xz - wy, l21 = yz + wx, l22 = 1 - (xx + yy);
    const o = 16 * i, p = skel.parent[i];
    if (p < 0) {
      W[o] = l00; W[o + 1] = l10; W[o + 2] = l20; W[o + 3] = 0;
      W[o + 4] = l01; W[o + 5] = l11; W[o + 6] = l21; W[o + 7] = 0;
      W[o + 8] = l02; W[o + 9] = l12; W[o + 10] = l22; W[o + 11] = 0;
      W[o + 12] = tx; W[o + 13] = ty; W[o + 14] = tz; W[o + 15] = 1;
      return;
    }
    const po = 16 * p;
    const a00 = W[po], a01 = W[po + 1], a02 = W[po + 2];
    const a10 = W[po + 4], a11 = W[po + 5], a12 = W[po + 6];
    const a20 = W[po + 8], a21 = W[po + 9], a22 = W[po + 10];
    W[o] = a00 * l00 + a10 * l10 + a20 * l20; W[o + 1] = a01 * l00 + a11 * l10 + a21 * l20; W[o + 2] = a02 * l00 + a12 * l10 + a22 * l20; W[o + 3] = 0;
    W[o + 4] = a00 * l01 + a10 * l11 + a20 * l21; W[o + 5] = a01 * l01 + a11 * l11 + a21 * l21; W[o + 6] = a02 * l01 + a12 * l11 + a22 * l21; W[o + 7] = 0;
    W[o + 8] = a00 * l02 + a10 * l12 + a20 * l22; W[o + 9] = a01 * l02 + a11 * l12 + a21 * l22; W[o + 10] = a02 * l02 + a12 * l12 + a22 * l22; W[o + 11] = 0;
    W[o + 12] = a00 * tx + a10 * ty + a20 * tz + W[po + 12];
    W[o + 13] = a01 * tx + a11 * ty + a21 * tz + W[po + 13];
    W[o + 14] = a02 * tx + a12 * ty + a22 * tz + W[po + 14];
    W[o + 15] = 1;
  }

  /** Recompute world matrices for bone i and all its descendants (bones are parent-before-child ordered). */
  function fkSubtree(skel, pose, W, i) {
    fkBone(skel, pose, W, i);
    const ch = skel.children[i];
    for (let k = 0; k < ch.length; k++) fkSubtree(skel, pose, W, ch[k]);
  }

  /** Give bone i the WORLD rotation qWorld (sets its local rotation relative to the parent's current world). */
  function setWorldRot(skel, pose, W, i, qWorld) {
    const p = skel.parent[i];
    let lx = qWorld[0], ly = qWorld[1], lz = qWorld[2], lw = qWorld[3];
    if (p >= 0) {
      const pq = quatFromMat(S.q3, W, 16 * p);
      // local = conj(pq) * qWorld
      const ax = -pq[0], ay = -pq[1], az = -pq[2], aw = pq[3];
      const bx = qWorld[0], by = qWorld[1], bz = qWorld[2], bw = qWorld[3];
      lx = aw * bx + ax * bw + ay * bz - az * by;
      ly = aw * by - ax * bz + ay * bw + az * bx;
      lz = aw * bz + ax * by - ay * bx + az * bw;
      lw = aw * bw - ax * bx - ay * by - az * bz;
    }
    pose.rot[4 * i] = lx; pose.rot[4 * i + 1] = ly; pose.rot[4 * i + 2] = lz; pose.rot[4 * i + 3] = lw;
    fkBone(skel, pose, W, i);
  }

  /** Aim bone i so its rest head->tail direction points along `dir` in world, keeping `side` as its lateral axis. */
  function aimDir(skel, pose, W, i, dir, side) {
    const h = skel.head, t = skel.tail;
    S.g[0] = t[3 * i] - h[3 * i]; S.g[1] = t[3 * i + 1] - h[3 * i + 1]; S.g[2] = t[3 * i + 2] - h[3 * i + 2];
    frameRot(S.q, S.g, REST_SIDE, dir, side);
    setWorldRot(skel, pose, W, i, S.q);
  }

  /** Aim bone i at a world point. */
  function aimAt(skel, pose, W, i, point, side) {
    const o = 16 * i;
    S.h[0] = point[0] - W[o + 12]; S.h[1] = point[1] - W[o + 13]; S.h[2] = point[2] - W[o + 14];
    aimDir(skel, pose, W, i, S.h, side);
  }

  /**
   * Analytic two-bone IK. root, target: world points; l1, l2: segment lengths; pole: world direction the
   * middle joint should bend toward. Writes the middle joint into outMid. Returns the target distance used
   * (clamped into the reachable range). Allocation-free.
   */
  
  const LEN2 = new Float64Array(2);
  function twoBone(root, target, l1, l2, pole, outMid) { LEN2[0] = l1; LEN2[1] = l2; return twoBoneL(root, target, pole, outMid); }
  function twoBoneL(root, target, pole, outMid) {
    const l1 = LEN2[0], l2 = LEN2[1];
    let dx = target[0] - root[0], dy = target[1] - root[1], dz = target[2] - root[2];
    let dist = len3(dx, dy, dz);
    const maxR = (l1 + l2) * 0.9995, minR = Math.abs(l1 - l2) + 1e-3;
    if (dist < 1e-6) { dx = 0; dy = -1; dz = 0; dist = 1e-6; }
    const ux = dx / dist, uy = dy / dist, uz = dz / dist;
    const r = Math.min(maxR, Math.max(minR, dist));
    // distance along the axis to the foot of the middle joint and the bend radius (law of cosines)
    const a = (l1 * l1 - l2 * l2 + r * r) / (2 * r);
    const hgt = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    // pole component perpendicular to the axis
    const pd = pole[0] * ux + pole[1] * uy + pole[2] * uz;
    let px = pole[0] - ux * pd, py = pole[1] - uy * pd, pz = pole[2] - uz * pd;
    let pl = len3(px, py, pz);
    if (pl < 1e-6) { px = 0; py = 0; pz = 1; pl = 1; }
    px /= pl; py /= pl; pz /= pl;
    outMid[0] = root[0] + ux * a + px * hgt;
    outMid[1] = root[1] + uy * a + py * hgt;
    outMid[2] = root[2] + uz * a + pz * hgt;
    OUT.reach = r;
    return outMid;
  }

  // ---------------------------------------------------------------- legs
  let LEG = null;
  function legIndex(skel) {
    if (LEG) return LEG;
    const ix = skel.index;
    const mk = (s, front) => front
      ? { front: true, top: ix['scapula' + s], upper: ix['upperArm' + s], lower: ix['forearm' + s], meta: ix['hand' + s], digit: ix['fingers' + s] }
      : { front: false, top: -1, upper: ix['thigh' + s], lower: ix['shin' + s], meta: ix['foot' + s], digit: ix['toes' + s] };
    LEG = [mk('L', true), mk('R', true), mk('L', false), mk('R', false)]; // FL, FR, HL, HR
    for (const g of LEG) {
      g.l1 = skel.length[g.upper]; g.l2 = skel.length[g.lower]; g.l3 = skel.length[g.meta]; g.l4 = skel.length[g.digit];
    }
    return LEG;
  }

  const L = { w: v3(), m: v3(), md: v3(), dd: v3(), pole: v3(), root: v3(), side: v3() };
  // Per-leg solver options the animator may set before solveLeg (no allocation):
  //   adapt[leg]  0..1 scales the near-full-reach metapodial rotation (0 = keep the requested metapodial angle,
  //               used for posed holds such as the sit, where the reference pose fixes the wrist/hock);
  //   pole[3·leg] world pole vector blended in with poleW[leg] (e.g. the sit reference's elbow/knee direction).
  const legOpts = { adapt: new Float64Array([1, 1, 1, 1]), pole: new Float64Array(12), poleW: new Float64Array(4) };
  /**
   * Solve one leg. leg: 0 FL, 1 FR, 2 HL, 3 HR. W must hold up-to-date world matrices for the parent chain.
   * paw: world target for the digit joint (fingers/toes head).
   * fwd: unit body-forward direction (world), up: unit body-up direction for the leg's metapodial plane.
   * metaPitch: metapodial angle from "straight down" toward fwd (rad): front ≈0.6, hind ≈0.57 standing, ≈1.5 flat.
   * digitDir: world direction of the digits (null = along fwd, slightly down).
   * Returns the reach ratio (dist / max reach) of the 2-bone part; > 0.999 means the target was out of reach.
   */
  function solveLeg(skel, pose, W, leg, paw, fwd, up, metaPitchIn, digitDir) {
    // metaPitch may be a number or a 1-element array (hot callers pass an array: no boxed double argument)
    let metaPitch = typeof metaPitchIn === 'number' ? metaPitchIn : metaPitchIn[0];
    const g = legIndex(skel)[leg];
    const sideBone = g.front ? g.top : skel.parent[g.upper];
    const so = 16 * sideBone;
    L.side[0] = W[so]; L.side[1] = W[so + 1]; L.side[2] = W[so + 2]; // parent's world X axis = lateral
    if (g.front) fkBone(skel, pose, W, g.top);
    fkBone(skel, pose, W, g.upper);
    const uo = 16 * g.upper;
    L.root[0] = W[uo + 12]; L.root[1] = W[uo + 13]; L.root[2] = W[uo + 14];
    // Near full reach the metapodial rotates toward the line root->paw (heel lift at the end of stance,
    // wrist extension when reaching forward), which is what a real paw does and keeps the paw on target.
    const ex = paw[0] - L.root[0], ey = paw[1] - L.root[1], ez = paw[2] - L.root[2];
    const el = len3(ex, ey, ez) || 1;
    const reach = (el - g.l3 * 0.6) / (g.l1 + g.l2);
    if (reach > 0.88 && legOpts.adapt[leg] > 0) {
      const ideal = Math.atan2((ex * fwd[0] + ey * fwd[1] + ez * fwd[2]) / el, -(ex * up[0] + ey * up[1] + ez * up[2]) / el);
      const t = Math.min(1, (reach - 0.88) / 0.14);
      metaPitch += (ideal - metaPitch) * t * t * (3 - 2 * t) * legOpts.adapt[leg];
    }
    const c = Math.cos(metaPitch), s = Math.sin(metaPitch);
    // metapodial direction: from wrist/hock down to the digit joint
    L.md[0] = fwd[0] * s - up[0] * c; L.md[1] = fwd[1] * s - up[1] * c; L.md[2] = fwd[2] * s - up[2] * c;
    L.w[0] = paw[0] - L.md[0] * g.l3; L.w[1] = paw[1] - L.md[1] * g.l3; L.w[2] = paw[2] - L.md[2] * g.l3;
    const sgn = g.front ? -1 : 1; // elbow back, knee forward
    // elbow back (and a little down, so a paw raised in front of the chest — groom, bat — never flips the elbow up);
    // knee forward
    // M2: a paw far BEHIND the shoulder (lift-off of a long stride) puts the root->wrist axis along that back-down pole
    // (degenerate: the elbow flipped sideways); there the pole tilts up a little instead
    let pu = g.front ? -0.5 : 0.05;
    if (g.front) { const zf = (ex * fwd[0] + ey * fwd[1] + ez * fwd[2]) / el; const k = Math.min(1, Math.max(0, (-zf - 0.15) / 0.4)); pu += 0.85 * k * k * (3 - 2 * k); }
    L.pole[0] = fwd[0] * sgn + up[0] * pu; L.pole[1] = fwd[1] * sgn + up[1] * pu; L.pole[2] = fwd[2] * sgn + up[2] * pu;
    const pw = legOpts.poleW[leg];
    if (pw > 0) for (let k = 0; k < 3; k++) L.pole[k] += (legOpts.pole[3 * leg + k] - L.pole[k]) * pw;
    LEN2[0] = g.l1; LEN2[1] = g.l2;
    twoBoneL(L.root, L.w, L.pole, L.m);
    const r = OUT.reach;
    aimAt(skel, pose, W, g.upper, L.m, L.side);
    fkBone(skel, pose, W, g.lower);
    aimAt(skel, pose, W, g.lower, L.w, L.side);
    fkBone(skel, pose, W, g.meta);
    aimAt(skel, pose, W, g.meta, paw, L.side);
    fkBone(skel, pose, W, g.digit);
    if (digitDir) aimDir(skel, pose, W, g.digit, digitDir, L.side);
    else {
      L.dd[0] = fwd[0] - up[0] * 0.17; L.dd[1] = fwd[1] - up[1] * 0.17; L.dd[2] = fwd[2] - up[2] * 0.17;
      aimDir(skel, pose, W, g.digit, L.dd, L.side);
    }
    OUT.reachRatio = r / (g.l1 + g.l2);
    return OUT;
  }

  MK.IK = { OUT, legOpts, quatFromMat, quatFromBasis, frameRot, fkBone, fkSubtree, setWorldRot, aimDir, aimAt, twoBone, solveLeg, legIndex };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
