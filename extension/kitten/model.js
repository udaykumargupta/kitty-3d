// kitten/model.js — CPU-side geometry and texture data for the kitten (owner: [model]).
//
// MK.KittenModel (everything cached; the renderer uploads it and keeps it for context-restore):
//   body()     decoded MK.MeshData: the furry skin (body + mouth pocket + ears + eyelids) with bones/weights and
//              baked fur attributes (see tools/build-mesh.mjs)
//   eyes()     two eyeballs with a corneal bulge, rigid on eyeL/eyeR; aLocal = eye-frame coordinates / radius
//   parts()    tongue (on `tongue`), upper canines/incisors (on `head`) and lower canines (on `jaw`)
//   whiskers() mystacial (12 per side, 3 rows), brow (2 per side) and cheek (2 per side) whiskers as ribbons
//   strands()  256x256 RGBA8 tileable strand texture (R guard-hair cones, G undercoat cones, B strand id, A clump)
//              plus the coverage curve used for minified fur
//   noise()    32^3 RGBA8 tileable value noise (four octaves in the four channels)
// Pure data: no GL calls, no DOM, deterministic (seeded with MK.math.rng).
(function (MK) {
  'use strict';

  const cache = {};

  // ------------------------------------------------------------------ helpers
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const rot = (v, axis, ang) => { // Rodrigues
    const c = Math.cos(ang), s = Math.sin(ang);
    const k = norm(axis);
    return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
  };

  class Builder {
    constructor() { this.p = []; this.n = []; this.b = []; this.m = []; this.l = []; this.i = []; }
    v(p, n, bone, mat = 0, local = [0, 0, 0]) {
      this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.b.push(bone); this.m.push(mat);
      this.l.push(local[0], local[1], local[2]);
      return this.p.length / 3 - 1;
    }
    tri(a, b, c) { this.i.push(a, b, c); }
    out() {
      return {
        count: this.p.length / 3,
        positions: new Float32Array(this.p), normals: new Float32Array(this.n),
        bones: new Uint8Array(this.b), materials: new Uint8Array(this.m), local: new Float32Array(this.l),
        indices: new Uint16Array(this.i),
      };
    }
  }

  // ------------------------------------------------------------------ body (decode MK.MeshData)
  function octDecode(x, y) {
    let fx = x / 127, fy = y / 127;
    const fz = 1 - Math.abs(fx) - Math.abs(fy);
    if (fz < 0) { const ox = fx; fx = (1 - Math.abs(fy)) * (ox >= 0 ? 1 : -1); fy = (1 - Math.abs(ox)) * (fy >= 0 ? 1 : -1); }
    const l = Math.hypot(fx, fy, fz) || 1;
    return [fx / l, fy / l, fz / l];
  }

  function body() {
    if (cache.body) return cache.body;
    const D = MK.MeshData;
    if (!D || !D.position) throw new Error('[Mochi] MK.MeshData is missing (kitten/mesh-data.js not loaded)');
    const dec = MK.GL.base64ToBytes;
    const N = D.vertexCount;
    const posQ = new Uint16Array(dec(D.position).buffer);
    const nrmQ = new Int8Array(dec(D.normal).buffer);
    const combQ = new Int8Array(dec(D.comb).buffer);
    const positions = new Float32Array(3 * N);
    const normals = new Float32Array(3 * N);
    const combs = new Float32Array(3 * N);
    for (let i = 0; i < N; i++) {
      for (let k = 0; k < 3; k++) positions[3 * i + k] = D.min[k] + (posQ[3 * i + k] / 65535) * (D.max[k] - D.min[k]);
      const n = octDecode(nrmQ[2 * i], nrmQ[2 * i + 1]);
      const c = octDecode(combQ[2 * i], combQ[2 * i + 1]);
      normals.set(n, 3 * i);
      combs.set(c, 3 * i);
    }
    const decodeIdx = (b64, count) => {
      const raw = dec(b64);
      const idx = N > 65535 ? new Uint32Array(count) : new Uint16Array(count);
      let prev = 0, j = 0, i = 0;
      while (i < raw.length && j < count) {
        let z = 0, sh = 0, b;
        do { b = raw[i++]; z += (b & 127) * Math.pow(2, sh); sh += 7; } while (b & 128);
        prev += z % 2 ? -(z + 1) / 2 : z / 2;
        idx[j++] = prev;
      }
      return idx;
    };
    const idx = decodeIdx(D.index, D.indexCount);
    // weights are stored as 3 bytes per vertex; the 4th is 255 - sum
    const w3 = dec(D.weights);
    const weights = new Uint8Array(4 * N);
    for (let v = 0; v < N; v++) {
      const a = w3[3 * v], b = w3[3 * v + 1], c = w3[3 * v + 2];
      weights[4 * v] = a; weights[4 * v + 1] = b; weights[4 * v + 2] = c; weights[4 * v + 3] = Math.max(0, 255 - a - b - c);
    }
    // fur-shell index list: decimated body + ears + lids (the mouth pocket has no fur)
    const lod = D.lodIndex ? decodeIdx(D.lodIndex, D.lodIndexCount) : idx.subarray(D.ranges.body[0], D.ranges.body[0] + D.ranges.body[1]);
    const ears = idx.subarray(D.ranges.ears[0], D.ranges.ears[0] + D.ranges.ears[1]);
    const lids = idx.subarray(D.ranges.lids[0], D.ranges.lids[0] + D.ranges.lids[1]);
    const shellIdx = new idx.constructor(lod.length + ears.length + lids.length);
    shellIdx.set(lod, 0); shellIdx.set(ears, lod.length); shellIdx.set(lids, lod.length + ears.length);
    const fullShell = new idx.constructor(D.ranges.body[1] + ears.length + lids.length);
    fullShell.set(idx.subarray(D.ranges.body[0], D.ranges.body[0] + D.ranges.body[1]), 0);
    fullShell.set(ears, D.ranges.body[1]); fullShell.set(lids, D.ranges.body[1] + ears.length);
    cache.body = {
      count: N, triangles: D.triangleCount, positions, normals, combs, shellIndices: shellIdx, shellIndicesFull: fullShell,
      bones: dec(D.bones), weights, fur: dec(D.fur), coat: dec(D.coat), indices: idx,
      ranges: D.ranges, furScale: D.furScale, eye: D.eye, min: D.min, max: D.max, landmarks: D.landmarks,
    };
    return cache.body;
  }

  // ------------------------------------------------------------------ eyes
  const EYE_SET = 0.06;   // [push-r13 repair] 0.12 -> 0.06 [push-r13 face] eye set-back in eye radii; must match tools/build-mesh.mjs EYE_SET
  function eyeFrame(skel, side) {
    const L = side > 0 ? 'L' : 'R';
    const i = skel.index[`eye${L}`];
    const C0 = Array.from(skel.restHead(i));
    const F = norm(sub(skel.restTail(i), C0));
    const C = sub(C0, mul(F, EYE_SET * skel.radius[i]));   // [push-r13 face] seated back along its own axis (tools/build-mesh.mjs EYE_SET)
    const U = norm(sub([0, 1, 0], mul(F, F[1])));
    let S = norm(cross(U, F));
    if (dot(S, [side, 0, 0]) < 0) S = mul(S, -1);     // S points lateral (away from the nose)
    return { C, F, U, S, bone: i, R: skel.radius[i] };
  }

  function eyes() {
    if (cache.eyes) return cache.eyes;
    const skel = MK.Skeleton.get();
    const b = new Builder();
    const NT = 28, NP = 64;   // [push-r4 anatomy] 36 -> 64: no faceted limbus silhouette
    const THETA_C = 1.06;      // corneal limbus (rad from the optic axis)  [push-r3 face] 0.92 -> 0.95; [push-r4 anatomy] -> 1.06 (tools/build-mesh.mjs CORNEA)
    const BULGE = 0.12;        // cornea apex height above the sphere (cm)  [push-r3 face] 0.055 -> 0.12: the dome stands proud in profile (tools/build-mesh.mjs CORNEA)
    for (const side of [1, -1]) {
      const { C, F, U, S, bone, R } = eyeFrame(skel, side);
      const base = b.p.length / 3;
      for (let it = 0; it <= NT; it++) {
        // denser sampling on the front cap
        const u = it / NT;
        const th = Math.PI * Math.pow(u, 1.35);
        const cornea = th < THETA_C ? Math.pow(1 - th / THETA_C, 1.4) : 0;
        const r = R * 0.97 + BULGE * cornea;
        for (let ip = 0; ip <= NP; ip++) {
          const ph = (2 * Math.PI * ip) / NP;
          const dl = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)]; // (lat, up, fwd)
          const local = mul(dl, r);
          const p = add(C, add(add(mul(S, local[0]), mul(U, local[1])), mul(F, local[2])));
          // normal: sphere normal tilted by the cornea slope
          // [push-r8 face] (r7 port) the slope is not 0 at the apex: a cone-tip normal swirled the refracted iris into a whorl and
          // pinched the catchlight into a comet tail; the tilt ramps up from 0 at the apex (a round cap)
          const slope = th < THETA_C ? (BULGE * 1.4 * Math.pow(1 - th / THETA_C, 0.4)) / (THETA_C * R) * Math.min(1, th / 0.3) : 0;
          const tdir = [Math.cos(th) * Math.cos(ph), Math.cos(th) * Math.sin(ph), -Math.sin(th)];
          const nl = norm(add(dl, mul(tdir, slope)));
          const n = norm(add(add(mul(S, nl[0]), mul(U, nl[1])), mul(F, nl[2])));
          b.v(p, n, bone, side > 0 ? 0 : 1, mul(local, 1 / R));
        }
      }
      for (let it = 0; it < NT; it++) for (let ip = 0; ip < NP; ip++) {
        const a = base + it * (NP + 1) + ip, c = a + NP + 1;
        // outward-facing CCW
        b.tri(a, c, a + 1);
        b.tri(a + 1, c, c + 1);
      }
    }
    const out = b.out();
    // fix winding against the normal
    for (let t = 0; t < out.indices.length; t += 3) {
      const [i0, i1, i2] = [out.indices[t], out.indices[t + 1], out.indices[t + 2]];
      const P = (i) => [out.positions[3 * i], out.positions[3 * i + 1], out.positions[3 * i + 2]];
      const nrm = cross(sub(P(i1), P(i0)), sub(P(i2), P(i0)));
      const nv = [out.normals[3 * i0], out.normals[3 * i0 + 1], out.normals[3 * i0 + 2]];
      if (dot(nrm, nv) < 0) { out.indices[t + 1] = i2; out.indices[t + 2] = i1; }
    }
    out.thetaC = THETA_C;
    cache.eyes = out;
    return out;
  }

  // ------------------------------------------------------------------ tongue + teeth
  function parts() {
    if (cache.parts) return cache.parts;
    const skel = MK.Skeleton.get();
    const b = new Builder();
    const ti = skel.index.tongue;
    const th = Array.from(skel.restHead(ti)), tt = Array.from(skel.restTail(ti));
    // tongue: flattened rounded slab lying on the mouth floor, slight central groove, rounded tip
    {
      const fwd = norm(sub(tt, th));
      const up = norm(sub([0, 1, 0], mul(fwd, fwd[1])));
      const lat = norm(cross(up, fwd));
      const L = Math.hypot(...sub(tt, th)) * 0.98;
      const k = L / 1.77;                                 // size relative to the v1 tongue the profile was tuned on
      const centre = add(add(th, mul(fwd, L * 0.5 - 0.05 * k)), mul(up, -0.16 * k));
      const NU = 22, NV = 18;
      const base = b.p.length / 3;
      for (let iu = 0; iu <= NU; iu++) {
        const u = -1 + (2 * iu) / NU;                      // back .. tip
        const halfLen = L * 0.5;
        const wid = 0.42 * k * Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, u), 3.2))) * (0.88 + 0.12 * (1 - Math.abs(u)));
        for (let iv = 0; iv <= NV; iv++) {
          const ang = (2 * Math.PI * iv) / NV;
          const cx = Math.cos(ang), sy = Math.sin(ang);
          let x = wid * cx;
          let y = 0.13 * k * sy * Math.sqrt(Math.max(0.02, 1 - Math.pow(Math.max(0, u), 4)));
          if (sy > 0) y -= 0.035 * k * Math.exp(-(x * x) / (0.012 * k * k));   // median groove on top
          const z = halfLen * u + (u > 0 ? 0 : 0);
          const p = add(add(add(centre, mul(lat, x)), mul(up, y)), mul(fwd, z));
          const n = norm(add(add(mul(lat, cx / Math.max(0.2 * k, wid)), mul(up, sy / (0.13 * k))), mul(fwd, Math.max(0, u) * 2.0)));
          b.v(p, n, ti, 2, [u, cx, sy]);
        }
      }
      for (let iu = 0; iu < NU; iu++) for (let iv = 0; iv < NV; iv++) {
        const a = base + iu * (NV + 1) + iv, c = a + NV + 1;
        b.tri(a, a + 1, c); b.tri(a + 1, c + 1, c);
      }
    }
    // teeth: small cones (upper on head, lower on jaw)
    const cone = (root, dir, length, r0, bone) => {
      const d = norm(dir);
      const s = norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const t = cross(d, s);
      const NS = 10;
      const base = b.p.length / 3;
      const tip = add(root, mul(d, length));
      for (let k = 0; k <= NS; k++) {
        const a = (2 * Math.PI * k) / NS;
        const rv = add(mul(s, Math.cos(a)), mul(t, Math.sin(a)));
        b.v(add(root, mul(rv, r0)), norm(add(rv, mul(d, 0.25))), bone, 3, [0, 0, 0]);
        b.v(add(add(root, mul(d, length * 0.55)), mul(rv, r0 * 0.62)), norm(add(rv, mul(d, 0.35))), bone, 3, [0.55, 0, 0]);
      }
      const tipI = b.v(tip, d, bone, 3, [1, 0, 0]);
      for (let k = 0; k < NS; k++) {
        const a0 = base + 2 * k, a1 = a0 + 1, b0 = a0 + 2, b1 = a0 + 3;
        b.tri(a0, b0, a1); b.tri(a1, b0, b1); b.tri(a1, b1, tipI);
      }
    };
    const head = skel.index.head, jaw = skel.index.jaw;
    // head-local positions (origin = skeleton landmark HO between the eyes), just inside the lip line
    // [push-r2 anatomy] head-local cm are scaled by the skeleton's headScale
    const HO = skel.landmarks.HO, HS = skel.landmarks.headScale || 1;
    const hl = (x, y, z) => [HO[0] + HS * x, HO[1] + HS * y, HO[2] + HS * z];
    const lip = (skel.landmarks.lipY0 - HO[1]) / HS;
    for (const s of [1, -1]) {
      // [push-r5 anatomy] teeth 0.2 / 0.1 further forward: the round-5 lip sits higher, under the front of the pads
      cone(hl(0.36 * s, lip + 0.24, 0.56), [0.08 * s, -1, 0.05], 0.19 * HS, 0.045 * HS, head);   // upper canine
      cone(hl(0.3 * s, lip - 0.22, 0.3), [0.05 * s, 1, 0.12], 0.13 * HS, 0.038 * HS, jaw);    // lower canine
      for (const x of [0.09, 0.2]) cone(hl(x * s, lip + 0.14, 0.66 - x * 0.25), [0, -1, 0.08], 0.07 * HS, 0.024 * HS, head);
    }
    const out = b.out();
    for (let t = 0; t < out.indices.length; t += 3) {
      const [i0, i1, i2] = [out.indices[t], out.indices[t + 1], out.indices[t + 2]];
      const P = (i) => [out.positions[3 * i], out.positions[3 * i + 1], out.positions[3 * i + 2]];
      const nrm = cross(sub(P(i1), P(i0)), sub(P(i2), P(i0)));
      const nv = [out.normals[3 * i0] + out.normals[3 * i1] + out.normals[3 * i2],
        out.normals[3 * i0 + 1] + out.normals[3 * i1 + 1] + out.normals[3 * i2 + 1],
        out.normals[3 * i0 + 2] + out.normals[3 * i1 + 2] + out.normals[3 * i2 + 2]];
      if (dot(nrm, nv) < 0) { out.indices[t + 1] = i2; out.indices[t + 2] = i1; }
    }
    cache.parts = out;
    return out;
  }

  // ------------------------------------------------------------------ whiskers
  // Each whisker is a ribbon of SEG segments: 2 vertices per point. Attributes per vertex:
  //   aPos (bind point on the curve), aTan (bind tangent), aRoot (bind root), aInfo = (t 0..1, side -1|1, kind, seed)
  //   kind 0 = mystacial (fans with pose.whiskers), 1 = brow, 2 = cheek. All rigid on `head`.
  function whiskers() {
    if (cache.whiskers) return cache.whiskers;
    const rnd = MK.math.rng(4242);
    const SEG = 14;
    const P = [], T = [], RT = [], INFO = [], IDX = [];
    const LMK = MK.Skeleton.get().landmarks;
    const WLEN = 0.6, WCHEEK = 0.0;   // [face-sample] whisker length scale (mystacial, cheek)
    const make = (root, dir, length, curlAxis, curl, kind, sideSign) => {
      const seed = rnd();
      const base = P.length / 3;
      let p = root.slice();
      let d = norm(dir);
      const step = length / SEG;
      for (let k = 0; k <= SEG; k++) {
        const t = k / SEG;
        for (const s of [-1, 1]) {
          P.push(p[0], p[1], p[2]); T.push(d[0], d[1], d[2]); RT.push(root[0], root[1], root[2]);
          INFO.push(t, s, kind, seed);
        }
        // gentle curl, increasing toward the tip
        d = norm(rot(d, curlAxis, curl * step * (0.6 + 0.8 * t)));
        p = add(p, mul(d, step));
      }
      for (let k = 0; k < SEG; k++) {
        const a = base + 2 * k;
        IDX.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      void sideSign;
    };
    for (const side of [1, -1]) {
      // mystacial: 3 rows x 4 on the whisker pad (skeleton landmarks padL = centre, padR = radii)
      const pc = LMK.padL, pr = LMK.padR, HS = LMK.headScale || 1;   // [push-r2 anatomy] whiskers scale with the head
      // [push-r10 face] 4/4/3 per row; tilt spread doubled, length 0.6-1.25x, ~20 % curl upward, and one whisker in the
      // top row droops while one in the bottom row rises, so they cross (an even fan of parallel bright lines read as a harp)
      const rows = [{ dy: 0.16 * HS, n: 4, len: 4.6 * HS, tilt: 0.16 }, { dy: 0, n: 4, len: 4.9 * HS, tilt: -0.02 }, { dy: -0.16 * HS, n: 3, len: 4.1 * HS, tilt: -0.18 }];
      const cross0 = Math.floor(rnd() * 4), cross2 = Math.floor(rnd() * 3);
      rows.forEach((row, ri) => {
        const sc = Math.sqrt(Math.max(0, 1 - (row.dy / pr[1]) ** 2)) * 0.95;
        for (let c = 0; c < row.n; c++) {
          const a = 0.35 + (c / (row.n - 1)) * 0.95 + (rnd() - 0.5) * 0.18;     // around the pad, front -> lateral, uneven spacing
          // [push-r9 face] irregular fan: per-whisker root height/depth stagger and a wider tilt/length spread (the even 3-row
          // layout drew a harp / comb, and a ladder at the roots)
          const dyJ = (rnd() - 0.5) * 0.08 * HS, dzJ = (rnd() - 0.5) * 0.06 * HS;
          const root = [side * (pc[0] + pr[0] * sc * Math.sin(a)), pc[1] + row.dy + 0.015 * HS * c + dyJ, pc[2] + pr[2] * sc * Math.cos(a) + dzJ];
          let jitter = (rnd() - 0.5) * 0.48;
          if (ri === 0 && c === cross0) jitter = -0.3 - 0.1 * rnd();   // droops across the middle row
          if (ri === 2 && c === cross2) jitter = 0.32 + 0.1 * rnd();    // rises across the middle row
          const dir = norm([side * (0.92 + 0.1 * c), row.tilt + jitter + 0.02 * (ri - 1), 0.62 - 0.12 * c + (rnd() - 0.5) * 0.2]);
          const length = row.len * 0.88 * (0.6 + 0.65 * rnd()) * (1 - 0.06 * c) * WLEN;   // [look-B] ~1.1x furred head width
          // curl: the whisker bends backward (toward -z) and slightly down; ~20 % arch upward instead
          const up = rnd() < 0.2;
          const curlAxis = norm(cross(dir, [0, up ? 0.45 : -0.35, -1].map((x, i) => (i === 0 ? 0 : x))));
          make(root, dir, length, curlAxis, (0.07 + 0.1 * rnd()) * (up ? 0.8 : 1), 0, side);
        }
      });
      // brow (superciliary) whiskers above the eye
      // [push-r8 face] 3 -> 2 per side, longer and arched (curl 0.12 -> 0.3), faded at root and tip in WHISKER_VS (straight short
      // white dashes across the forehead read as scratches)
      for (let c = 0; c < 2; c++) {
        const root = [side * (LMK.browL[0] + 0.22 * HS * c), LMK.browL[1] + 0.04 * HS * c, LMK.browL[2] - 0.15 * HS * c];
        // [push-r5 repair] shorter (2.1-2.5 -> 1.3-1.55 HS) and splayed outward / forward: the round-5 ears are bigger and the
        // long upright brow whiskers ran as bright straight lines across the inner ear
        const dir = norm([side * (0.72 + 0.15 * c), 0.62, 0.6 - 0.1 * c]);
        make(root, dir, (1.6 + 0.25 * rnd()) * HS, norm([side * 0.2, 0, -1]), 0.3, 1, side);
      }
      // genal (cheek) whiskers ([face] skipped when WCHEEK is ~0: a stub ribbon drew a small disc on the cheek)
      for (let c = 0; c < (WCHEEK > 0.05 ? 2 : 0); c++) {
        const root = [side * (LMK.cheekL[0] + 0.04 * HS * c), LMK.cheekL[1] - 0.26 * HS * c, LMK.cheekL[2] - 0.19 * HS * c];
        // [push-r8 face] 2.4-2.9 -> 1.5-1.7 HS, aimed out, a little up and forward (z -0.35 -> +0.1): in profile they lay back
        // along the neck as two long detached white lines
        const dir = norm([side * 1, 0.3 - 0.2 * c, 0.1]);
        make(root, dir, (1.5 + 0.2 * rnd()) * HS * WCHEEK, [0, 1, 0], 0.08 * side, 2, side);
      }
    }
    cache.whiskers = {
      count: P.length / 3,
      positions: new Float32Array(P), tangents: new Float32Array(T), roots: new Float32Array(RT),
      info: new Float32Array(INFO), indices: new Uint16Array(IDX),
    };
    return cache.whiskers;
  }

  // ------------------------------------------------------------------ strand texture (procedural, tileable)
  function strands() {
    if (cache.strands) return cache.strands;
    // R: guard-hair cones (sparser, longer), G: undercoat cones (dense, shorter),
    // B/A: offset toward the nearest clump centre (0.5 = none), in units of CLUMP_R texels — the shell shader
    // pulls higher shells toward clump centres so strands gather into soft tufts.
    const S = 256;
    const CLUMP_R = 30;
    const data = new Uint8Array(S * S * 4);
    const rnd = MK.math.rng(1337);
    const layer = (cells, radius, lmin, lmax, prof = 2) => {
      const pts = [];
      for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
        pts.push({ x: (i + 0.12 + 0.76 * rnd()) * (S / cells), y: (j + 0.12 + 0.76 * rnd()) * (S / cells), L: lmin + (lmax - lmin) * Math.pow(rnd(), 0.7) });
      }
      return { cells, radius, pts, prof };
    };
    // strand profiles: thick until near the tip, then tapering (height = L * (1 - (d/r)^prof))
    const guard = layer(28, 3.0, 0.62, 1.0, 2);
    const under = layer(58, 3.1, 0.34, 0.74, 3);
    const clumps = layer(5, CLUMP_R, 0, 1);
    const nearest = (lay, x, y) => {
      const cs = S / lay.cells;
      const ci = Math.floor(x / cs), cj = Math.floor(y / cs);
      let best = 0, bdx = 0, bdy = 0, bd = Infinity;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = (ci + di + lay.cells) % lay.cells, jj = (cj + dj + lay.cells) % lay.cells;
        const p = lay.pts[jj * lay.cells + ii];
        let dx = p.x - x, dy = p.y - y;
        if (dx > S / 2) dx -= S; else if (dx < -S / 2) dx += S;
        if (dy > S / 2) dy -= S; else if (dy < -S / 2) dy += S;
        const d = Math.hypot(dx, dy);
        const h = d < lay.radius ? p.L * (1 - Math.pow(d / lay.radius, lay.prof || 1)) : 0;
        if (h > best) best = h;
        if (d < bd) { bd = d; bdx = dx; bdy = dy; }
      }
      return { h: best, dx: bdx, dy: bdy };
    };
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const g = nearest(guard, x + 0.5, y + 0.5).h;
      const u = nearest(under, x + 0.5, y + 0.5).h;
      const c = nearest(clumps, x + 0.5, y + 0.5);
      const o = 4 * (y * S + x);
      data[o] = Math.round(g * 255);
      data[o + 1] = Math.round(u * 255);
      data[o + 2] = Math.round(Math.max(0, Math.min(1, 0.5 + 0.5 * c.dx / CLUMP_R)) * 255);
      data[o + 3] = Math.round(Math.max(0, Math.min(1, 0.5 + 0.5 * c.dy / CLUMP_R)) * 255);
    }
    // coverage curve for minified shells: fraction of the tile covered at height h (same rule as the shader)
    const COV_N = 32;
    const coverage = new Float32Array(COV_N);
    for (let k = 0; k < COV_N; k++) {
      const h = (k + 0.5) / COV_N;
      let c = 0;
      for (let i = 0; i < S * S; i++) {
        const g = data[4 * i] / 255, u = data[4 * i + 1] / 255;
        if (g > h || u > h) c++;
      }
      coverage[k] = c / (S * S);
    }
    // least-squares cubic fit of the coverage curve (the shader evaluates a polynomial instead of indexing an array)
    const M = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], r = [0, 0, 0, 0];
    for (let k = 0; k < COV_N; k++) {
      const h = (k + 0.5) / COV_N, pw = [1, h, h * h, h * h * h];
      for (let i = 0; i < 4; i++) { r[i] += pw[i] * coverage[k]; for (let j = 0; j < 4; j++) M[i][j] += pw[i] * pw[j]; }
    }
    for (let i = 0; i < 4; i++) {           // Gauss-Jordan
      let piv = i;
      for (let k = i + 1; k < 4; k++) if (Math.abs(M[k][i]) > Math.abs(M[piv][i])) piv = k;
      [M[i], M[piv]] = [M[piv], M[i]]; [r[i], r[piv]] = [r[piv], r[i]];
      for (let k = 0; k < 4; k++) {
        if (k === i) continue;
        const f = M[k][i] / M[i][i];
        for (let j = 0; j < 4; j++) M[k][j] -= f * M[i][j];
        r[k] -= f * r[i];
      }
    }
    const coverageFit = new Float32Array([r[0] / M[0][0], r[1] / M[1][1], r[2] / M[2][2], r[3] / M[3][3]]);
    cache.strands = { size: S, data, coverage, coverageFit, clumpRadius: CLUMP_R };
    return cache.strands;
  }

  // ------------------------------------------------------------------ 3D value noise (tileable, 4 octaves)
  function noise() {
    if (cache.noise) return cache.noise;
    const S = 32;
    const data = new Uint8Array(S * S * S * 4);
    const rnd = MK.math.rng(777);
    const lattice = (n) => { const a = new Float32Array(n * n * n); for (let i = 0; i < a.length; i++) a[i] = rnd(); return a; };
    const octs = [4, 8, 16, 8].map((n) => ({ n, v: lattice(n) }));
    const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
    for (let c = 0; c < 4; c++) {
      const { n, v } = octs[c];
      const f = n / S;
      const at = (i, j, k) => v[((k % n) * n + (j % n)) * n + (i % n)];
      for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const fx = x * f, fy = y * f, fz = z * f;
        const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
        const tx = fade(fx - ix), ty = fade(fy - iy), tz = fade(fz - iz);
        let acc = 0;
        for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz);
          acc += w * at(ix + dx, iy + dy, iz + dz);
        }
        data[4 * ((z * S + y) * S + x) + c] = Math.round(acc * 255);
      }
    }
    cache.noise = { size: S, data };
    return cache.noise;
  }

  // ------------------------------------------------------------------ explicit hair strands (look-dev variant B)
  // furStrands(n) → n strand roots scattered over the furry skin (area x density weighted), in a random order so any
  // prefix is a uniform subset (quality levels draw the first N). Per strand (bind space):
  //   root f32x3 | normal i8x4 (xyz, w = 0) | comb i8x4 | bones u8x4 | weights u8x4 (sum 255) | fur u8x4 (as the mesh)
  //   coat u8x4 (as the mesh) | clump i8x4 (offset to the clump guide's root / CLUMP_MAX, w = guide seed) |
  //   rnd u8x4 (x own seed, y second seed, z kind: 0 coat, 1 flyaway, 2 ear furnishing, 3 guard hair, w length jitter)
  // The first GUIDES strands are the clump guides (always the same, whatever n), children clump toward the nearest one.
  const STRAND_GUIDES = 9000;
  const CLUMP_MAX = 0.5;                // encoding range of the clump offsets (cm)
  const CLUMP_FINE = 0.32;              // short / face hair: small locks (all 9000 guides)
  // [push-r12 body] the longer body coat (torso, legs, tail; >= ~0.55 cm) gathers into fewer, larger locks (every other
  // guide, reach 0.5 cm), so the flanks / chest read as kitten fluff with partings instead of an even haze
  const BODY_GUIDES = 4000, CLUMP_BODY = 0.5;
  function furStrands(n) {
    cache.furStrands = cache.furStrands || {};
    const want = Math.max(n | 0, 1);
    for (const k of Object.keys(cache.furStrands)) if (Number(k) >= want) return slice(cache.furStrands[k], want);
    const B = body();
    const P = B.positions, Nn = B.normals, C = B.combs, F = B.fur, CO = B.coat, BO = B.bones, W = B.weights;
    // candidate triangles: skin (minus the mouth pocket), ears and lids
    const idx = B.indices, R = B.ranges;
    const tris = [];
    const pushRange = (r) => { for (let t = r[0]; t < r[0] + r[1]; t += 3) tris.push(t); };
    pushRange(R.body); pushRange(R.ears); pushRange(R.lids);
    const cdf = new Float64Array(tris.length);
    let acc = 0;
    for (let k = 0; k < tris.length; k++) {
      const t = tris[k], a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const e1 = [P[3 * b] - P[3 * a], P[3 * b + 1] - P[3 * a + 1], P[3 * b + 2] - P[3 * a + 2]];
      const e2 = [P[3 * c] - P[3 * a], P[3 * c + 1] - P[3 * a + 1], P[3 * c + 2] - P[3 * a + 2]];
      const area = 0.5 * Math.hypot(...cross(e1, e2));
      let wsum = 0;
      for (const v of [a, b, c]) {
        const len = F[4 * v] / 255 * 2, dens = F[4 * v + 2] / 255, bare = CO[4 * v + 3] / 255, part = CO[4 * v + 2];
        let w;
        if (part === 1 && bare > 0.5) w = 2.4;                 // inner pinna: dense pale furnishings [look-B 0.55 -> 2.2] [push-r3 face] -> 4.0 [push-r5 body] -> 2.4 (fewer, thicker tufts)
        else w = dens * (1 - bare) * (len > 0.02 ? 1 : 0);
        if (part === 1 && bare <= 0.5) w *= 1.8;                // [push-r6 body] denser ear back / margin fur (the thin pinna read as a bald card)
        if (part === 2) w *= 0.7;                               // eyelids: very short sparse fur
        wsum += w / 3;
      }
      acc += area * wsum;
      cdf[k] = acc;
    }
    const rnd = MK.math.rng(90210);
    const total = Math.max(want, STRAND_GUIDES);
    const root = new Float32Array(3 * total);
    const nrm = new Int8Array(4 * total), cmb = new Int8Array(4 * total), clump = new Int8Array(4 * total);
    const bones = new Uint8Array(4 * total), weights = new Uint8Array(4 * total);
    const fur = new Uint8Array(4 * total), coat = new Uint8Array(4 * total), rn = new Uint8Array(4 * total);
    const nf = new Float32Array(3 * total);
    const q8 = (x) => { const v = Math.round(x * 127); return v > 127 ? 127 : v < -127 ? -127 : v; };
    const infId = new Int32Array(12), infW = new Float64Array(12), pickId = new Int32Array(4), pickW = new Float64Array(4);
    for (let s = 0; s < total; s++) {
      const target = rnd() * acc;
      let lo = 0, hi = cdf.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < target) lo = mid + 1; else hi = mid; }
      const t = tris[lo];
      const vs = [idx[t], idx[t + 1], idx[t + 2]];
      let u = rnd(), v = rnd();
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const bw = [1 - u - v, u, v];
      const lerp3 = (A, o) => [0, 1, 2].map((k) => bw[0] * A[o * vs[0] + k] + bw[1] * A[o * vs[1] + k] + bw[2] * A[o * vs[2] + k]);
      const p = lerp3(P, 3);
      const nn = norm(lerp3(Nn, 3));
      let cc = lerp3(C, 3);
      cc = norm(sub(cc, mul(nn, dot(cc, nn))));
      root.set(p, 3 * s); nf.set(nn, 3 * s);
      nrm.set([q8(nn[0]), q8(nn[1]), q8(nn[2]), 0], 4 * s);
      cmb.set([q8(cc[0]), q8(cc[1]), q8(cc[2]), 0], 4 * s);
      // skinning: merge the three vertices' influences, keep the 4 strongest
      let ni = 0;
      for (let k = 0; k < 3; k++) for (let j = 0; j < 4; j++) {
        const wv = W[4 * vs[k] + j] * bw[k];
        if (wv <= 0) continue;
        const id = BO[4 * vs[k] + j];
        let f = 0;
        while (f < ni && infId[f] !== id) f++;
        if (f === ni) { infId[ni] = id; infW[ni] = 0; ni++; }
        infW[f] += wv;
      }
      let ws = 0;
      for (let j = 0; j < 4; j++) {
        let bi = -1;
        for (let f = 0; f < ni; f++) if (infW[f] > 0 && (bi < 0 || infW[f] > infW[bi])) bi = f;
        if (bi < 0) { pickId[j] = 0; pickW[j] = 0; continue; }
        pickId[j] = infId[bi]; pickW[j] = infW[bi]; ws += infW[bi]; infW[bi] = -1;
      }
      let left = 255;
      for (let j = 0; j < 4; j++) {
        bones[4 * s + j] = pickId[j];
        const q = j === 3 ? left : Math.min(left, Math.round((pickW[j] / (ws || 1)) * 255));
        weights[4 * s + j] = q; left -= q;
      }
      // nearest-vertex attributes (fur/coat bytes interpolate linearly; part is taken from the dominant vertex)
      const dom = vs[bw[0] >= bw[1] && bw[0] >= bw[2] ? 0 : bw[1] >= bw[2] ? 1 : 2];
      for (let j = 0; j < 4; j++) {
        fur[4 * s + j] = Math.round(bw[0] * F[4 * vs[0] + j] + bw[1] * F[4 * vs[1] + j] + bw[2] * F[4 * vs[2] + j]);
        coat[4 * s + j] = j === 2 ? CO[4 * dom + 2] : Math.round(bw[0] * CO[4 * vs[0] + j] + bw[1] * CO[4 * vs[1] + j] + bw[2] * CO[4 * vs[2] + j]);
      }
      const part = coat[4 * s + 2], bare = coat[4 * s + 3] / 255;
      let kind = 0;
      const r3 = rnd();
      if (part === 1 && bare > 0.5) kind = 2;
      else if (r3 < 0.035) kind = 1;
      else if (r3 < 0.16) kind = 3;
      rn.set([Math.floor(rnd() * 256), Math.floor(rnd() * 256), kind, Math.floor(rnd() * 256)], 4 * s);
    }
    // clump guides: the first STRAND_GUIDES strands; children find the nearest guide on the same side of the skin
    const G = Math.min(STRAND_GUIDES, total), GB = Math.min(BODY_GUIDES, G);
    const mkGrid = (n, cell) => {
      const grid = new Map();
      for (let g = 0; g < n; g++) {
        const k = key(Math.floor(root[3 * g] / cell), Math.floor(root[3 * g + 1] / cell), Math.floor(root[3 * g + 2] / cell));
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(g);
      }
      return { grid, cell };
    };
    const key = (x, y, z) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
    const fine = mkGrid(G, CLUMP_FINE), coarse = mkGrid(GB, CLUMP_BODY);
    for (let s = 0; s < total; s++) {
      const x = root[3 * s], y = root[3 * s + 1], z = root[3 * s + 2];
      const bodyLock = fur[4 * s] >= 70 && coat[4 * s + 2] === 0 && !(y > 6.2 && z > 1.8) && rn[4 * s + 2] !== 2;
      const { grid, cell } = bodyLock ? coarse : fine;
      const lim = bodyLock ? CLUMP_BODY : CLUMP_FINE;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      let best = -1, bd = 1e9;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const list = grid.get(key(cx + dx, cy + dy, cz + dz));
        if (!list) continue;
        for (const g of list) {
          if (g === s) { best = g; bd = 0; continue; }
          const d2 = (root[3 * g] - x) ** 2 + (root[3 * g + 1] - y) ** 2 + (root[3 * g + 2] - z) ** 2;
          const nd = nf[3 * g] * nf[3 * s] + nf[3 * g + 1] * nf[3 * s + 1] + nf[3 * g + 2] * nf[3 * s + 2];
          if (d2 < bd && nd > 0.55 && coat[4 * g + 2] === coat[4 * s + 2]) { bd = d2; best = g; }
        }
      }
      if (best < 0 || bd > lim * lim) { clump.set([0, 0, 0, 0], 4 * s); continue; }
      clump.set([q8((root[3 * best] - x) / CLUMP_MAX), q8((root[3 * best + 1] - y) / CLUMP_MAX), q8((root[3 * best + 2] - z) / CLUMP_MAX),
        q8(rn[4 * best] / 255 * 2 - 1)], 4 * s);
    }
    const out = { count: total, root, normal: nrm, comb: cmb, bones, weights, fur, coat, clump, rnd: rn, clumpMax: CLUMP_MAX };
    cache.furStrands[total] = out;
    return slice(out, want);
  }
  function slice(o, n) {
    if (n >= o.count) return o;
    const s4 = (a) => a.subarray(0, 4 * n);
    return { count: n, root: o.root.subarray(0, 3 * n), normal: s4(o.normal), comb: s4(o.comb), bones: s4(o.bones), weights: s4(o.weights),
      fur: s4(o.fur), coat: s4(o.coat), clump: s4(o.clump), rnd: s4(o.rnd), clumpMax: o.clumpMax };
  }

  MK.KittenModel = { body, eyes, parts, whiskers, strands, noise, eyeFrame, furStrands };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
