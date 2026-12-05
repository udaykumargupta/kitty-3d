// engine/math.js — small linear-algebra kit shared by every Mochi module. Zero dependencies.
//
// Conventions (gl-matrix style): functions take `out` first, write into it and return it.
//   vec3 = [x, y, z] (Array or Float32Array)      quat = [x, y, z, w] (unit, w last)
//   mat4 = Float32Array(16), column-major (same layout WebGL expects)
// Coordinate system used by the kitten: right-handed, +Y up, the kitten faces +Z in its rest pose,
// so the kitten's LEFT side is +X. Units are centimetres. Angles are radians.
(function (MK) {
  'use strict';

  const EPS = 1e-6;

  // ------------------------------------------------------------------ scalars
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const invLerp = (a, b, x) => (b === a ? 0 : (x - a) / (b - a));
  const remap = (x, a, b, c, d) => lerp(c, d, clamp(invLerp(a, b, x), 0, 1));
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const smootherstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  };
  /** Wrap an angle to (-PI, PI]. */
  const wrapAngle = (a) => {
    a = (a + Math.PI) % (2 * Math.PI);
    if (a < 0) a += 2 * Math.PI;
    return a - Math.PI;
  };
  /** Frame-rate independent exponential smoothing toward `target` (lambda ~ 1/time-constant). */
  const damp = (current, target, lambda, dt) => lerp(current, target, 1 - Math.exp(-lambda * dt));
  const dampAngle = (current, target, lambda, dt) => current + wrapAngle(target - current) * (1 - Math.exp(-lambda * dt));

  /**
   * Critically damped spring, unconditionally stable (implicit Euler).
   * state = { x, v } is updated in place; returns the new x. omega ~ 2*PI*frequency.
   */
  function spring(state, target, omega, dt) {
    const f = 1 + 2 * dt * omega;
    const oo = omega * omega;
    const hoo = dt * oo;
    const hhoo = dt * hoo;
    const detInv = 1 / (f + hhoo);
    const x = (f * state.x + dt * state.v + hhoo * target) * detInv;
    const v = (state.v + hoo * (target - state.x)) * detInv;
    state.x = x;
    state.v = v;
    return x;
  }

  /** Damped (possibly under-damped) spring: zeta < 1 overshoots/wobbles, zeta = 1 critical. Semi-implicit Euler, sub-stepped. */
  function springZeta(state, target, omega, zeta, dt) {
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = -2 * zeta * omega * state.v - omega * omega * (state.x - target);
      state.v += a * h;
      state.x += state.v * h;
    }
    return state.x;
  }

  /** Seeded PRNG (mulberry32). Returns () => float in [0, 1). */
  function rng(seed) {
    let a = seed >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Integer hash -> [0,1). */
  function hash1(n) {
    let x = (n | 0) ^ 0x9e3779b9;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
  }

  /** Smooth 1D value noise in [-1, 1]; use for organic idle motion (e.g. noise1(t * 0.7, 3)). */
  function noise1(x, seed = 0) {
    const i = Math.floor(x);
    const f = x - i;
    const s = (seed | 0) * 7919;
    const a = hash1(i + s) * 2 - 1;
    const b = hash1(i + 1 + s) * 2 - 1;
    const u = f * f * (3 - 2 * f);
    return a + (b - a) * u;
  }

  /** Fractal 1D noise (2-3 octaves) in roughly [-1, 1]. */
  function fbm1(x, seed = 0, octaves = 3) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let freq = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise1(x * freq, seed + o * 101);
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return sum / norm;
  }

  // ------------------------------------------------------------------ vec3
  const vec3 = {
    create(x = 0, y = 0, z = 0) { return [x, y, z]; },
    clone(a) { return [a[0], a[1], a[2]]; },
    set(out, x, y, z) { out[0] = x; out[1] = y; out[2] = z; return out; },
    copy(out, a) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; return out; },
    add(out, a, b) { out[0] = a[0] + b[0]; out[1] = a[1] + b[1]; out[2] = a[2] + b[2]; return out; },
    sub(out, a, b) { out[0] = a[0] - b[0]; out[1] = a[1] - b[1]; out[2] = a[2] - b[2]; return out; },
    mul(out, a, b) { out[0] = a[0] * b[0]; out[1] = a[1] * b[1]; out[2] = a[2] * b[2]; return out; },
    scale(out, a, s) { out[0] = a[0] * s; out[1] = a[1] * s; out[2] = a[2] * s; return out; },
    scaleAndAdd(out, a, b, s) { out[0] = a[0] + b[0] * s; out[1] = a[1] + b[1] * s; out[2] = a[2] + b[2] * s; return out; },
    negate(out, a) { out[0] = -a[0]; out[1] = -a[1]; out[2] = -a[2]; return out; },
    dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; },
    cross(out, a, b) {
      const ax = a[0], ay = a[1], az = a[2], bx = b[0], by = b[1], bz = b[2];
      out[0] = ay * bz - az * by; out[1] = az * bx - ax * bz; out[2] = ax * by - ay * bx;
      return out;
    },
    length(a) { return Math.hypot(a[0], a[1], a[2]); },
    lengthSq(a) { return a[0] * a[0] + a[1] * a[1] + a[2] * a[2]; },
    distance(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); },
    normalize(out, a) {
      const l = Math.hypot(a[0], a[1], a[2]);
      const s = l > EPS ? 1 / l : 0;
      out[0] = a[0] * s; out[1] = a[1] * s; out[2] = a[2] * s;
      return out;
    },
    lerp(out, a, b, t) {
      out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t;
      return out;
    },
    /** Point transform (w = 1) by a column-major mat4 (affine or projective; divides by w). */
    transformMat4(out, a, m) {
      const x = a[0], y = a[1], z = a[2];
      let w = m[3] * x + m[7] * y + m[11] * z + m[15];
      w = w || 1;
      out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
      out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
      return out;
    },
    /** Direction transform (w = 0) by the upper 3x3 of a mat4. */
    transformDirMat4(out, a, m) {
      const x = a[0], y = a[1], z = a[2];
      out[0] = m[0] * x + m[4] * y + m[8] * z;
      out[1] = m[1] * x + m[5] * y + m[9] * z;
      out[2] = m[2] * x + m[6] * y + m[10] * z;
      return out;
    },
    transformQuat(out, a, q) {
      const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
      const x = a[0], y = a[1], z = a[2];
      // t = 2 * cross(q.xyz, v); v' = v + w*t + cross(q.xyz, t)
      const tx = 2 * (qy * z - qz * y);
      const ty = 2 * (qz * x - qx * z);
      const tz = 2 * (qx * y - qy * x);
      out[0] = x + qw * tx + (qy * tz - qz * ty);
      out[1] = y + qw * ty + (qz * tx - qx * tz);
      out[2] = z + qw * tz + (qx * ty - qy * tx);
      return out;
    },
  };

  // ------------------------------------------------------------------ quat
  const quat = {
    create() { return [0, 0, 0, 1]; },
    clone(a) { return [a[0], a[1], a[2], a[3]]; },
    identity(out) { out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1; return out; },
    set(out, x, y, z, w) { out[0] = x; out[1] = y; out[2] = z; out[3] = w; return out; },
    copy(out, a) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; out[3] = a[3]; return out; },
    /** out = a * b  (apply b first, then a). */
    multiply(out, a, b) {
      const ax = a[0], ay = a[1], az = a[2], aw = a[3];
      const bx = b[0], by = b[1], bz = b[2], bw = b[3];
      out[0] = ax * bw + aw * bx + ay * bz - az * by;
      out[1] = ay * bw + aw * by + az * bx - ax * bz;
      out[2] = az * bw + aw * bz + ax * by - ay * bx;
      out[3] = aw * bw - ax * bx - ay * by - az * bz;
      return out;
    },
    setAxisAngle(out, axis, rad) {
      const h = rad * 0.5;
      const s = Math.sin(h);
      out[0] = s * axis[0]; out[1] = s * axis[1]; out[2] = s * axis[2]; out[3] = Math.cos(h);
      return out;
    },
    /**
     * From Euler angles (radians) applied in order Y (yaw), then X (pitch), then Z (roll),
     * i.e. q = qY * qX * qZ. This is the convention every Mochi module uses for joint angles.
     */
    fromEuler(out, x, y, z) {
      const cx = Math.cos(x * 0.5), sx = Math.sin(x * 0.5);
      const cy = Math.cos(y * 0.5), sy = Math.sin(y * 0.5);
      const cz = Math.cos(z * 0.5), sz = Math.sin(z * 0.5);
      // qY * qX
      const yx_x = cy * sx, yx_y = sy * cx, yx_z = -sy * sx, yx_w = cy * cx;
      // (qY*qX) * qZ
      out[0] = yx_x * cz + yx_y * sz;
      out[1] = yx_y * cz - yx_x * sz;
      out[2] = yx_w * sz + yx_z * cz;
      out[3] = yx_w * cz - yx_z * sz;
      return out;
    },
    rotateX(out, a, rad) { return quat.multiply(out, a, quat.setAxisAngle(_qt, X_AXIS, rad)); },
    rotateY(out, a, rad) { return quat.multiply(out, a, quat.setAxisAngle(_qt, Y_AXIS, rad)); },
    rotateZ(out, a, rad) { return quat.multiply(out, a, quat.setAxisAngle(_qt, Z_AXIS, rad)); },
    /** Inverse of a unit quaternion (conjugate). */
    conjugate(out, a) { out[0] = -a[0]; out[1] = -a[1]; out[2] = -a[2]; out[3] = a[3]; return out; },
    invert(out, a) {
      const d = a[0] * a[0] + a[1] * a[1] + a[2] * a[2] + a[3] * a[3];
      const s = d > EPS ? 1 / d : 0;
      out[0] = -a[0] * s; out[1] = -a[1] * s; out[2] = -a[2] * s; out[3] = a[3] * s;
      return out;
    },
    normalize(out, a) {
      const l = Math.hypot(a[0], a[1], a[2], a[3]);
      const s = l > EPS ? 1 / l : 0;
      out[0] = a[0] * s; out[1] = a[1] * s; out[2] = a[2] * s; out[3] = a[3] * s;
      return out;
    },
    dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; },
    slerp(out, a, b, t) {
      let bx = b[0], by = b[1], bz = b[2], bw = b[3];
      let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
      if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
      let s0, s1;
      if (1 - cos > 1e-5) {
        const omega = Math.acos(cos);
        const sin = Math.sin(omega);
        s0 = Math.sin((1 - t) * omega) / sin;
        s1 = Math.sin(t * omega) / sin;
      } else {
        s0 = 1 - t;
        s1 = t;
      }
      out[0] = s0 * a[0] + s1 * bx; out[1] = s0 * a[1] + s1 * by;
      out[2] = s0 * a[2] + s1 * bz; out[3] = s0 * a[3] + s1 * bw;
      return quat.normalize(out, out);
    },
    /** Shortest-arc rotation taking unit vector a onto unit vector b. */
    fromTo(out, a, b) {
      const d = vec3.dot(a, b);
      if (d < -0.999999) {
        vec3.cross(_v0, X_AXIS, a);
        if (vec3.length(_v0) < 1e-6) vec3.cross(_v0, Y_AXIS, a);
        vec3.normalize(_v0, _v0);
        return quat.setAxisAngle(out, _v0, Math.PI);
      }
      if (d > 0.999999) return quat.identity(out);
      vec3.cross(_v0, a, b);
      out[0] = _v0[0]; out[1] = _v0[1]; out[2] = _v0[2]; out[3] = 1 + d;
      return quat.normalize(out, out);
    },
    /** Rotation whose +Z axis points along `forward` and whose +Y is as close as possible to `up`. */
    lookRotation(out, forward, up = Y_AXIS) {
      const f = vec3.normalize(_v0, forward);
      const r = vec3.normalize(_v1, vec3.cross(_v1, up, f));
      if (vec3.lengthSq(r) < 1e-10) return quat.fromTo(out, Z_AXIS, f);
      const u = vec3.cross(_v2, f, r);
      // rotation matrix columns r, u, f -> quaternion
      const m00 = r[0], m01 = u[0], m02 = f[0];
      const m10 = r[1], m11 = u[1], m12 = f[1];
      const m20 = r[2], m21 = u[2], m22 = f[2];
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
      return quat.normalize(out, out);
    },
    /** Rotation angle (radians, 0..PI) of a unit quaternion. */
    angle(a) { return 2 * Math.acos(clamp(Math.abs(a[3]), 0, 1)); },
  };

  // ------------------------------------------------------------------ mat4 (column-major)
  const mat4 = {
    create() { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
    identity(out) { out.fill(0); out[0] = out[5] = out[10] = out[15] = 1; return out; },
    copy(out, a) { for (let i = 0; i < 16; i++) out[i] = a[i]; return out; },
    /** out = a * b (apply b first). */
    multiply(out, a, b) {
      const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
      const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
      const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
      const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
      for (let c = 0; c < 4; c++) {
        const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
        out[c * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
        out[c * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
        out[c * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
        out[c * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
      }
      return out;
    },
    fromTranslation(out, v) { mat4.identity(out); out[12] = v[0]; out[13] = v[1]; out[14] = v[2]; return out; },
    fromQuat(out, q) { return mat4.fromRotationTranslationScale(out, q, ZERO3, ONE3); },
    fromRotationTranslation(out, q, v) { return mat4.fromRotationTranslationScale(out, q, v, ONE3); },
    fromRotationTranslationScale(out, q, v, s) {
      const x = q[0], y = q[1], z = q[2], w = q[3];
      const x2 = x + x, y2 = y + y, z2 = z + z;
      const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
      const wx = w * x2, wy = w * y2, wz = w * z2;
      const sx = s[0], sy = s[1], sz = s[2];
      out[0] = (1 - (yy + zz)) * sx; out[1] = (xy + wz) * sx; out[2] = (xz - wy) * sx; out[3] = 0;
      out[4] = (xy - wz) * sy; out[5] = (1 - (xx + zz)) * sy; out[6] = (yz + wx) * sy; out[7] = 0;
      out[8] = (xz + wy) * sz; out[9] = (yz - wx) * sz; out[10] = (1 - (xx + yy)) * sz; out[11] = 0;
      out[12] = v[0]; out[13] = v[1]; out[14] = v[2]; out[15] = 1;
      return out;
    },
    translate(out, a, v) {
      const x = v[0], y = v[1], z = v[2];
      if (out !== a) for (let i = 0; i < 12; i++) out[i] = a[i];
      out[12] = a[0] * x + a[4] * y + a[8] * z + a[12];
      out[13] = a[1] * x + a[5] * y + a[9] * z + a[13];
      out[14] = a[2] * x + a[6] * y + a[10] * z + a[14];
      out[15] = a[3] * x + a[7] * y + a[11] * z + a[15];
      return out;
    },
    getTranslation(out, m) { out[0] = m[12]; out[1] = m[13]; out[2] = m[14]; return out; },
    /** Rotation part as a quaternion (assumes no shear; normalises out scale). */
    getRotation(out, m) {
      const sx = Math.hypot(m[0], m[1], m[2]) || 1;
      const sy = Math.hypot(m[4], m[5], m[6]) || 1;
      const sz = Math.hypot(m[8], m[9], m[10]) || 1;
      const m00 = m[0] / sx, m01 = m[4] / sy, m02 = m[8] / sz;
      const m10 = m[1] / sx, m11 = m[5] / sy, m12 = m[9] / sz;
      const m20 = m[2] / sx, m21 = m[6] / sy, m22 = m[10] / sz;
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
      return quat.normalize(out, out);
    },
    invert(out, a) {
      const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
      const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
      const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
      const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
      const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
      const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
      const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
      const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
      let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
      if (!det) return null;
      det = 1 / det;
      out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
      out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
      out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
      out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
      out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
      out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
      out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
      out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
      out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
      out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
      out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
      out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
      out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
      out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
      out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
      out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
      return out;
    },
    /** Perspective projection (WebGL clip space, z in [-1, 1]). fovY in radians. */
    perspective(out, fovY, aspect, near, far) {
      const f = 1 / Math.tan(fovY / 2);
      out.fill(0);
      out[0] = f / aspect;
      out[5] = f;
      out[10] = (far + near) / (near - far);
      out[11] = -1;
      out[14] = (2 * far * near) / (near - far);
      return out;
    },
    /** View matrix looking from `eye` at `center`. */
    lookAt(out, eye, center, up = Y_AXIS) {
      let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
      let l = Math.hypot(zx, zy, zz) || 1;
      zx /= l; zy /= l; zz /= l;
      let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
      l = Math.hypot(xx, xy, xz) || 1;
      xx /= l; xy /= l; xz /= l;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
      out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
      out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
      out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
      out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
      out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
      out[15] = 1;
      return out;
    },
  };

  // ------------------------------------------------------------------ rays & simple intersection (hit-testing)
  const ray = {
    /** Ray through NDC point (x,y in [-1,1]) given inverse(view*proj). Returns { origin, dir }. */
    fromNdc(invViewProj, nx, ny) {
      const o = vec3.transformMat4([0, 0, 0], [nx, ny, -1], invViewProj);
      const t = vec3.transformMat4([0, 0, 0], [nx, ny, 1], invViewProj);
      const d = vec3.normalize([0, 0, 0], vec3.sub([0, 0, 0], t, o));
      return { origin: o, dir: d };
    },
    /** Distance along the ray to a sphere, or -1. */
    sphere(origin, dir, center, radius) {
      const ox = origin[0] - center[0], oy = origin[1] - center[1], oz = origin[2] - center[2];
      const b = ox * dir[0] + oy * dir[1] + oz * dir[2];
      const c = ox * ox + oy * oy + oz * oz - radius * radius;
      const h = b * b - c;
      if (h < 0) return -1;
      const t = -b - Math.sqrt(h);
      return t >= 0 ? t : (-b + Math.sqrt(h) >= 0 ? 0 : -1);
    },
    /** Distance along the ray to a capsule (segment a-b, radius r), or -1. */
    capsule(origin, dir, a, b, r) {
      const ba = vec3.sub(_v0, b, a);
      const oa = vec3.sub(_v1, origin, a);
      const baba = vec3.dot(ba, ba), bard = vec3.dot(ba, dir), baoa = vec3.dot(ba, oa);
      const rdoa = vec3.dot(dir, oa), oaoa = vec3.dot(oa, oa);
      const A = baba - bard * bard;
      let B = baba * rdoa - baoa * bard;
      let C = baba * oaoa - baoa * baoa - r * r * baba;
      let h = B * B - A * C;
      if (h >= 0 && A > EPS) {
        const t = (-B - Math.sqrt(h)) / A;
        const y = baoa + t * bard;
        if (y > 0 && y < baba && t >= 0) return t;
        // caps
        const oc = y <= 0 ? oa : vec3.sub(_v2, origin, b);
        B = vec3.dot(dir, oc);
        C = vec3.dot(oc, oc) - r * r;
        h = B * B - C;
        if (h > 0) { const tc = -B - Math.sqrt(h); if (tc >= 0) return tc; }
        return -1;
      }
      // degenerate (ray parallel to axis) – test both end spheres
      const t1 = ray.sphere(origin, dir, a, r);
      const t2 = ray.sphere(origin, dir, b, r);
      if (t1 < 0) return t2;
      if (t2 < 0) return t1;
      return Math.min(t1, t2);
    },
  };

  const X_AXIS = Object.freeze([1, 0, 0]);
  const Y_AXIS = Object.freeze([0, 1, 0]);
  const Z_AXIS = Object.freeze([0, 0, 1]);
  const ZERO3 = Object.freeze([0, 0, 0]);
  const ONE3 = Object.freeze([1, 1, 1]);
  const _v0 = [0, 0, 0];
  const _v1 = [0, 0, 0];
  const _v2 = [0, 0, 0];
  const _qt = [0, 0, 0, 1];

  MK.math = {
    EPS, clamp, lerp, invLerp, remap, smoothstep, smootherstep, wrapAngle, damp, dampAngle,
    spring, springZeta, rng, hash1, noise1, fbm1,
    vec3, quat, mat4, ray,
    X_AXIS, Y_AXIS, Z_AXIS, ZERO3, ONE3,
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
