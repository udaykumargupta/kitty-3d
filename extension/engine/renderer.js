// engine/renderer.js — MK.KittenView: the realistic kitten renderer (owner: [model]). Contract: SPEC.md §3.2.
//
//   const view = MK.KittenView.create(canvas, { coat: 'ginger', quality: 'high' | 'medium' | 'low' });
//   view.resize(cssW, cssH, dpr)  view.setCoat(id)  view.setQuality(q)  view.setPose(pose)  view.setGround(yCm)
//   view.render()  view.project([x,y,z]) → [cssX, cssY, depthCm]  view.hitTest(cssX, cssY) → {part, bone, point}|null
//   view.boneWorld(name) → [x,y,z]  view.stats()  view.onContextLost(cb)  view.onContextRestored(cb)  view.dispose()
//   MK.KittenView.supported() → boolean
// create() throws Error with .code 'NO_WEBGL2' (no WebGL2) or 'INIT_FAILED' / 'CONTEXT_LOST' (GPU setup failed);
// in both cases nothing is left attached to the canvas.
// Extras (not in the contract, used by the demos/tools): view.setCamera({yaw, pitch, dist, target, fov} | null),
//   view.setDebug(0 normal | 1 clay | 2 fur-length/AO | 3 back faces), view.setFullShells(bool),
//   view.gpuTimer(true) + stats().gpuMs, view.liveObjects(), view.setShellOverride(n) (profiling only).
//
// Passes per frame: ground shadow → furry skin base (opaque) → eyes → tongue/teeth → fur shells (one instanced
// draw, premultiplied alpha, depth-test on / write off, inner → outer) → whiskers.
(function (MK) {
  'use strict';

  // shells: fur shell count; dprCap: drawing-buffer DPR cap; lod: shells use the decimated body mesh
  // strands: explicit hair strands drawn (a prefix of one shuffled set); seg: ribbon segments per strand;
  // ss: offscreen supersampling factor (box-filtered down in the composite pass); minPx: thinnest ribbon (px)
  // shells: optional thin undercoat shells under the strands (0 = the opaque base skin alone gives coverage)
  // sharp: [push-r5 body] contrast-adaptive sharpening strength in the composite (alpha-gated, <= 0.35)
  // [push-r13 body] high 105000 -> 94000 strands: pays for the r13 ear furnishing tufts / lock valleys (high ends below its r13 start)
  // [push-r12 body] high 115000 -> 105000 strands, 10 -> 8 shells: pays for the r12 ear-root bridge / body locks and wins back
  // ~0.3 ms (no visible change at the page canvas, step-4/ab-high.png)
  // [push-r11 body] high 120000 -> 115000 strands: pays for the r11 guard hairs / face marks (high sat at its ~6 ms budget)
  const QUALITY = Object.freeze({
    hero: Object.freeze({ strands: 300000, seg: 7, ss: 2, minPx: 0.9, shells: 14, dprCap: 2, lod: false, sharp: 0.25 }),
    high: Object.freeze({ strands: 94000, seg: 5, ss: 1, minPx: 1.0, shells: 8, dprCap: 2, lod: true, sharp: 0.25 }),
    medium: Object.freeze({ strands: 60000, seg: 3, ss: 1, minPx: 1.0, shells: 6, dprCap: 2, lod: true, sharp: 0.35 }),   // [face] crisper at page size
    low: Object.freeze({ strands: 25000, seg: 3, ss: 1, minPx: 1.0, shells: 4, dprCap: 1, lod: true, sharp: 0.35 }),
  });
  const STRAND_REF = 300000;        // strand count the root width is tuned for (fewer strands are drawn wider)
  const STRAND_W = 0.0105;          // root width (cm) at STRAND_REF
  const MAX_TARGET = 4096;          // largest offscreen target side (px)
  const DEG = Math.PI / 180;
  const FOV = 20 * DEG;
  const PITCH = 10 * DEG;
  // default framing: the canvas is FRAME.span cm tall at z = 0 and the ground line sits FRAME.ground cm below its top
  const FRAME = Object.freeze({ span: 25, ground: 21 });
  // [roam] page-roaming camera (view.setPageCamera(1)): steeper, longer lens, origin row higher (ROAM-DESIGN 2.1)
  const PAGE_CAMERA = Object.freeze({ pitch: 30, fov: 8, ground: 15 });   // fov 8: ROAM-DESIGN amendment (motion, drift gate)
  const UBO = { frame: 0, bones: 1, coat: 2 };
  const TEX = { strands: 0, noise: 1, composite: 2 };

  // Lighting (stage space: +X screen-right, +Y up, +Z toward the viewer). Key from the upper front-left.
  const LIGHT0 = {
    // [push-r1 body] soft window key from the side (fill side ~1-1.5 stops darker), cooler/weaker sky, warm floor bounce, back rim
    // [push-r3 body] ~1/4 less sky fill (deeper shade side and in-coat shadow), a touch more key, warm bounce kept, rim 2.5 -> 1.8
    key: norm3([-0.82, 0.58, 0.26]), keyCol: [1.0, 0.955, 0.9], keyI: 3.0,   // [push-r9 body] 2.9 -> 3.0, sky .19 -> .17: key/fill ratio up
    rim: norm3([0.62, 0.45, -0.64]), rimCol: [0.92, 0.96, 1.0], rimI: 1.8,
    sky: [0.17, 0.17, 0.195], ground: [0.28, 0.2, 0.135], exposure: 1.0,
    shadow: norm3([-0.22, 1, 0.16]),   // the planar shadow uses a near-overhead version of the key light
  };

  // [push-r3 body] occluder spheres for the in-coat volume occlusion: [slot, shadow capsule, t along it, radius scale]
  const OCC = [[0, 3, 0.35, 0.95], [1, 2, 0.0, 1.0], [2, 1, 0.0, 1.0], [3, 0, 0.0, 1.0]];

  // Capsules used for hit-testing: [bone, extra radius]. Radii come from the skeleton (+ fur).
  const HIT_BONES = [
    'pelvis', 'spine1', 'spine2', 'chest', 'neck', 'head', 'jaw', 'earL', 'earR',
    'scapulaL', 'upperArmL', 'forearmL', 'handL', 'fingersL', 'scapulaR', 'upperArmR', 'forearmR', 'handR', 'fingersR',
    'thighL', 'shinL', 'footL', 'toesL', 'thighR', 'shinR', 'footR', 'toesR',
    'tail1', 'tail2', 'tail3', 'tail4', 'tail5', 'tail6', 'tail7', 'tail8',
  ];
  const FUR_PAD = { head: 0.25, jaw: 0.3, neck: 0.6, earL: 0.15, earR: 0.15 };

  // Shadow capsules in bind space: [boneA, pointA, boneB, pointB, radiusA, radiusB]
  function shadowCapsules(skel) {
    const H = (n) => Array.from(skel.restHead(skel.index[n]));
    const T = (n) => Array.from(skel.restTail(skel.index[n]));
    // torso/head capsules from the skeleton's landmarks (head-local origin HO); limb/tail capsules follow the bones
    const HO = skel.landmarks.HO, HS = skel.landmarks.headScale || 1;
    const hl = (x, y, z) => [HO[0] + HS * x, HO[1] + HS * y, HO[2] + HS * z];
    // [push-r3 anatomy] torso literals are round-2 points mapped by the skeleton's round-3 body map (pattern.r3)
    const R3 = skel.landmarks.pattern.r3;
    const b3 = (p) => [p[0],
      p[1] >= R3.legTop ? p[1] - R3.drop : (p[1] > 0.5 ? 0.5 + (p[1] - 0.5) * (R3.legTop - R3.drop - 0.5) / (R3.legTop - 0.5) : p[1]),
      R3.zc + (p[2] - R3.zc) * R3.zs];
    const caps = [   // [push-r2 anatomy] torso 0.55 cm lower and 6% shorter, head x headScale
      ['pelvis', b3([0, 4.85, -4.4]), 'spine1', b3([0, 4.6, -2.25]), 2.0, 2.05],
      ['spine1', b3([0, 4.6, -2.25]), 'chest', b3([0, 4.7, 0.75]), 2.05, 2.0],
      ['chest', b3([0, 4.9, 1.6]), 'neck', b3([0, 6.4, 2.85]), 1.75, 1.6],
      ['head', hl(0, 0.3, -1.0), 'head', hl(0, -0.8, 0.8), 2.0 * HS, 1.55 * HS],
    ];
    for (const s of ['L', 'R']) {
      caps.push([`upperArm${s}`, H(`upperArm${s}`), `forearm${s}`, H(`forearm${s}`), 0.9, 0.7]);
      caps.push([`forearm${s}`, H(`forearm${s}`), `hand${s}`, H(`hand${s}`), 0.65, 0.52]);
      caps.push([`hand${s}`, H(`hand${s}`), `fingers${s}`, T(`fingers${s}`), 0.52, 0.52]);
      caps.push([`thigh${s}`, H(`thigh${s}`), `thigh${s}`, T(`thigh${s}`), 1.45, 1.0]);
      caps.push([`shin${s}`, H(`shin${s}`), `foot${s}`, H(`foot${s}`), 0.72, 0.5]);
      caps.push([`foot${s}`, H(`foot${s}`), `toes${s}`, T(`toes${s}`), 0.5, 0.52]);
    }
    for (let i = 1; i <= skel.TAIL_SEGMENTS; i += 2) {
      const a = `tail${i}`, b = `tail${Math.min(skel.TAIL_SEGMENTS, i + 1)}`;
      caps.push([a, H(a), b, T(b), 0.95 - i * 0.06, 0.9 - i * 0.065]);
    }
    return caps.map(([ba, pa, bb, pb, ra, rb]) => ({ ba: skel.index[ba], pa, bb: skel.index[bb], pb, ra, rb }));
  }

  function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

  let supportedCache = null;
  function supported() {
    if (supportedCache !== null) return supportedCache;
    try {
      if (typeof WebGL2RenderingContext === 'undefined') return (supportedCache = false);
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4) : document.createElement('canvas');
      const gl = c.getContext('webgl2');
      supportedCache = !!gl;
      if (gl) { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
    } catch (e) {
      supportedCache = false;
    }
    return supportedCache;
  }

  function create(canvas, opts = {}) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false,
        preserveDrawingBuffer: !!opts.preserveDrawingBuffer, powerPreference: 'default',
      });
    } catch (e) { gl = null; }
    if (!gl) {
      const err = new Error('[Mochi] WebGL2 is not available');
      err.code = 'NO_WEBGL2';
      throw err;
    }
    return new KittenView(canvas, gl, opts);
  }

  class KittenView {
    constructor(canvas, gl, opts) {
      this.canvas = canvas;
      this.gl = gl;
      this.skel = MK.Skeleton.get();
      const n = this.skel.count;
      this.coat = MK.Coats.get(opts.coat || MK.Coats.DEFAULT);
      this.quality = QUALITY[opts.quality] ? opts.quality : 'high';
      this.strandVao = null; this.strandBuilt = 0; this.target = null;
      this.world = new Float32Array(16 * n);
      this.palette = new Float32Array(16 * n);
      this.dq = new Float32Array(8 * n);
      this.frameData = new Float32Array(80);   // [push-r3 body] + uOcc[4]
      this.caps = shadowCapsules(this.skel);
      this.capData = new Float32Array(8 * this.caps.length);
      this.pupil = 0.55; this.furPuff = 0; this.whiskers = 0;
      this.lids = [0, 0, 0, 0];
      this.groundY = 0;
      this.time = 0;
      this.cam = null;
      this._imgOff = [0, 0];   // [M2 I1] post-projection image shift in css px (page placement: sub-pixel + edge clamp)
      this._pageT = 0;         // [roam] page camera blend (0 = the default framing, byte-identical)
      this.debug = 0;
      this.furScale = 1;
      this.look = { clump: 0.7, sigma: 2.0, flyaway: 0.5 };   // [push-r9 body] sigma 1.6 -> 2.0: deeper self-shadow inside the coat   // [look-B] calmer halo, a little more clumping
      this.css = { w: 0, h: 0, dpr: 1, eff: 1 };
      this.view = new Float32Array(16); this.proj = new Float32Array(16);
      this.viewProj = new Float32Array(16); this.invViewProj = new Float32Array(16);
      this.camPos = [0, 0, 0];
      this.lost = false;
      this.disposed = false;
      this.lostCbs = []; this.restoredCbs = [];
      this.timer = { enabled: false, ext: null, queries: [], last: null };
      this._drawCalls = 0;
      this._onLost = (e) => {
        e.preventDefault();
        this.lost = true;
        if (this.res) this.res.reset();
        this.target = null; this.strandVao = null; this.strandBuilt = 0;
        this.timer.queries = [];
        for (const cb of this.lostCbs.slice()) { try { cb(); } catch (err) { console.error('[Mochi] onContextLost callback failed', err); } }
      };
      this._onRestored = () => {
        if (this.disposed) return;
        this.lost = false;
        try { this._initGL(); } catch (err) { console.error('[Mochi] context restore failed', err); return; }
        for (const cb of this.restoredCbs.slice()) { try { cb(); } catch (err) { console.error('[Mochi] onContextRestored callback failed', err); } }
      };
      canvas.addEventListener('webglcontextlost', this._onLost, false);
      canvas.addEventListener('webglcontextrestored', this._onRestored, false);
      this.setPose(MK.Skeleton.createPose(this.skel));
      try {
        this._initGL();
      } catch (err) {
        // leave nothing behind (listeners, GL objects, the context) and report a typed error
        canvas.removeEventListener('webglcontextlost', this._onLost, false);
        canvas.removeEventListener('webglcontextrestored', this._onRestored, false);
        try { if (this.res) this.res.freeAll(); } catch (e) { /* context may be gone */ }
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext && !gl.isContextLost()) ext.loseContext();
        this.disposed = true;
        if (!err.code) err.code = gl.isContextLost() ? 'CONTEXT_LOST' : 'INIT_FAILED';
        throw err;
      }
      const cw = canvas.clientWidth || canvas.width || 384;
      const ch = canvas.clientHeight || canvas.height || 240;
      this.resize(cw, ch, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
    }

    // ---------------------------------------------------------------- GPU resources
    _initGL() {
      const gl = this.gl;
      const R = new MK.GL.Resources(gl);
      this.res = R;
      const S = MK.Shaders;
      const M = MK.KittenModel;
      const ubos = { Frame: UBO.frame, Bones: UBO.bones, Coat: UBO.coat };
      const samplers = { uStrands: TEX.strands, uNoise: TEX.noise };
      const body = M.body();
      const furScale = (body.furScale || 2).toFixed(4);
      const lm = body.landmarks;
      const f = (x) => Number(x).toFixed(4);
      const v3 = (a) => `vec3(${f(a[0])}, ${f(a[1])}, ${f(a[2])})`;
      const v2 = (a) => `vec2(${f(a[0])}, ${f(a[1])})`;
      // bind-space landmarks of the generated mesh (MK.MeshData.landmarks) for the procedural masks
      const LM = {
        FUR_SCALE: furScale, EYE_L: v3(lm.eyeL), EYE_R: v3(lm.eyeR), EYE_RADIUS: f(lm.eyeRadius),
        NOSE_Y0: f(lm.noseBottomY), NOSE_Z0: f(lm.noseFrontZ), PAW_FRONT: v2(lm.pawFront), PAW_HIND: v2(lm.pawHind),
      };
      // [push-r4 anatomy] eyelid opening shape (tools/build-mesh.mjs LID) for the eye shader's lid-contact flattening
      {
        const ld = (body.eye && body.eye.lid) || {};
        const g = (k, d) => f(typeof ld[k] === 'number' ? ld[k] : d);
        Object.assign(LM, { LID_LAM: g('lamMax', 0.92), LID_MED: g('lamMed', typeof ld.lamMax === 'number' ? ld.lamMax : 0.92), LID_UP: g('upper', 0.74), LID_LO: g('lower', 0.6), LID_TILT: g('tilt', 0.05),
          LID_EXP: g('exp', 0.55), LID_EXPL: g('expLat', typeof ld.exp === 'number' ? ld.exp : 0.55), LID_NOTCH: g('notch', 0.07) });
      }
      // pattern-space map (engine/shaders.js patP): current bind space -> the round-1 space the coat masks use
      {
        const sl = MK.Skeleton.get().landmarks, pm = sl.pattern;
        Object.assign(LM, {
          PM_HO: v3(sl.HO), PM_HOO: v3(pm.hoOld), PM_S: f(pm.headScale), PM_DROP: f(pm.drop), PM_LEGTOP: f(pm.legTop),
          PM_ZC: f(pm.zc), PM_ZS: f(pm.zs), PM_TAILZ: f(pm.tailZ), PM_TAILZO: f(pm.tailZOld), PM_TAILS: f(pm.tailS),
          // [push-r3 anatomy] round 3 -> round 2 body map
          PM3_DROP: f(pm.r3.drop), PM3_LEGTOP: f(pm.r3.legTop), PM3_ZC: f(pm.r3.zc), PM3_ZS: f(pm.r3.zs),
          PM3_TAILZ: f(pm.r3.tailZ), PM3_TAILZ2: f(pm.r3.tailZ2), PM3_TAILS: f(pm.r3.tailS),
          // [push-r5 anatomy] round 5 -> round 4 lower-face map (patP's faceUnwarp)
          PM5_YN: `float[6](${pm.face.yNew.map(f).join(', ')})`, PM5_YO: `float[6](${pm.face.yOld.map(f).join(', ')})`,
          PM5_W: `vec4(${f(pm.face.x0)}, ${f(pm.face.x1)}, ${f(pm.face.z0)}, ${f(pm.face.z1)})`,
          PM5_DZ: `vec3(${f(pm.face.dz)}, ${f(pm.face.dzY0)}, ${f(pm.face.dzY1)})`, PM5_DZ2: `vec2(${f(pm.face.dzY2)}, ${f(pm.face.dzK)})`,
        });
      }
      const mk = (src, label, defines = {}) => R.program(src.vs, src.fs, { label, ubos, samplers, defines: { ...LM, ...defines } });
      this.prog = {
        body: mk(S.body(), 'body'),
        shell: mk(S.shell(), 'shell', { SHELL: 1 }),
        eye: mk(S.eye(), 'eye'),
        parts: mk(S.parts(), 'parts'),
        whisker: mk(S.whisker(), 'whisker'),
        ground: mk(S.ground(), 'ground'),
        strand: mk(S.strand(), 'strand'),
        composite: R.program(S.composite().vs, S.composite().fs, { label: 'composite', samplers: { uSrc: TEX.composite } }),
      };
      this.strandVao = null; this.strandBuilt = 0;
      this.target = null;
      this.emptyVao = R.vao();
      this.maxSamples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0);
      // uniform buffers
      this.ubo = {
        frame: R.buffer(gl.UNIFORM_BUFFER, this.frameData.byteLength, gl.DYNAMIC_DRAW),
        bones: R.buffer(gl.UNIFORM_BUFFER, this.dq.byteLength, gl.DYNAMIC_DRAW),
        coat: R.buffer(gl.UNIFORM_BUFFER, this.coat.ubo, gl.DYNAMIC_DRAW),
      };
      gl.bindBufferBase(gl.UNIFORM_BUFFER, UBO.frame, this.ubo.frame);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, UBO.bones, this.ubo.bones);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, UBO.coat, this.ubo.coat);
      this._bonesDirty = true;
      this._coatDirty = true;
      // body (furry skin)
      const B = M.body();
      const f32 = gl.FLOAT, u8 = gl.UNSIGNED_BYTE;
      const bodyVao = R.vao();
      const bodyAttribs = [
        { loc: 0, buffer: R.buffer(gl.ARRAY_BUFFER, B.positions), size: 3, type: f32 },
        { loc: 1, buffer: R.buffer(gl.ARRAY_BUFFER, B.normals), size: 3, type: f32 },
        { loc: 2, buffer: R.buffer(gl.ARRAY_BUFFER, B.combs), size: 3, type: f32 },
        { loc: 3, buffer: R.buffer(gl.ARRAY_BUFFER, B.bones), size: 4, type: u8, integer: true },
        { loc: 4, buffer: R.buffer(gl.ARRAY_BUFFER, B.weights), size: 4, type: u8, normalized: true },
        { loc: 5, buffer: R.buffer(gl.ARRAY_BUFFER, B.fur), size: 4, type: u8, normalized: true },
        { loc: 6, buffer: R.buffer(gl.ARRAY_BUFFER, B.coat), size: 4, type: u8, normalized: true },
      ];
      MK.GL.setupVAO(gl, bodyVao, bodyAttribs, R.buffer(gl.ELEMENT_ARRAY_BUFFER, B.indices));
      const idxType = B.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      this.bodyMesh = { vao: bodyVao, count: B.indices.length, type: idxType, tris: B.indices.length / 3, mouth: B.ranges.mouth };
      // fur shells: same vertex buffers, decimated body + ears + lids (or the full body for close-ups)
      const shellVao = (list) => {
        const vao = R.vao();
        MK.GL.setupVAO(gl, vao, bodyAttribs, R.buffer(gl.ELEMENT_ARRAY_BUFFER, list));
        return { vao, count: list.length, type: idxType, tris: list.length / 3 };
      };
      this.shellMesh = shellVao(B.shellIndices);
      this.shellMeshFull = shellVao(B.shellIndicesFull);
      // rigid parts share one layout: pos, normal, bone, local, material
      const rigid = (P) => {
        const vao = R.vao();
        MK.GL.setupVAO(gl, vao, [
          { loc: 0, buffer: R.buffer(gl.ARRAY_BUFFER, P.positions), size: 3, type: f32 },
          { loc: 1, buffer: R.buffer(gl.ARRAY_BUFFER, P.normals), size: 3, type: f32 },
          { loc: 2, buffer: R.buffer(gl.ARRAY_BUFFER, P.bones), size: 1, type: u8 },
          { loc: 3, buffer: R.buffer(gl.ARRAY_BUFFER, P.local), size: 3, type: f32 },
          { loc: 4, buffer: R.buffer(gl.ARRAY_BUFFER, P.materials), size: 1, type: u8 },
        ], R.buffer(gl.ELEMENT_ARRAY_BUFFER, P.indices));
        return { vao, count: P.indices.length, tris: P.indices.length / 3 };
      };
      const E = M.eyes();
      this.eyeMesh = rigid(E);
      this.eyeMesh.thetaC = E.thetaC;
      this.partsMesh = rigid(M.parts());
      // eye frames for the iris shader
      const axes = new Float32Array(18);
      [1, -1].forEach((side, e) => {
        const fr = M.eyeFrame(this.skel, side);
        axes.set(fr.S, 9 * e); axes.set(fr.U, 9 * e + 3); axes.set(fr.F, 9 * e + 6);
      });
      gl.useProgram(this.prog.eye.program);
      gl.uniform3fv(this.prog.eye.uniforms.uEyeAxes, axes);
      gl.uniform1f(this.prog.eye.uniforms.uThetaC, E.thetaC);
      // whiskers
      const W = M.whiskers();
      const wVao = R.vao();
      MK.GL.setupVAO(gl, wVao, [
        { loc: 0, buffer: R.buffer(gl.ARRAY_BUFFER, W.positions), size: 3, type: f32 },
        { loc: 1, buffer: R.buffer(gl.ARRAY_BUFFER, W.tangents), size: 3, type: f32 },
        { loc: 2, buffer: R.buffer(gl.ARRAY_BUFFER, W.roots), size: 3, type: f32 },
        { loc: 3, buffer: R.buffer(gl.ARRAY_BUFFER, W.info), size: 4, type: f32 },
      ], R.buffer(gl.ELEMENT_ARRAY_BUFFER, W.indices));
      this.whiskerMesh = { vao: wVao, count: W.indices.length, tris: W.indices.length / 3 };
      gl.useProgram(this.prog.whisker.program);
      gl.uniform1i(this.prog.whisker.uniforms.uHeadBone, this.skel.index.head);
      // ground quad
      const gVao = R.vao();
      MK.GL.setupVAO(gl, gVao, [
        { loc: 0, buffer: R.buffer(gl.ARRAY_BUFFER, new Float32Array([-26, -34, 26, -34, 26, 22, -26, 22])), size: 2, type: f32 },
      ], R.buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 2, 1, 0, 3, 2])));
      this.groundMesh = { vao: gVao, count: 6 };
      // textures
      const st = M.strands();
      const tS = R.texture();
      gl.activeTexture(gl.TEXTURE0 + TEX.strands);
      gl.bindTexture(gl.TEXTURE_2D, tS);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, st.size, st.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, st.data);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 2);
      const nz = M.noise();
      const tN = R.texture();
      gl.activeTexture(gl.TEXTURE0 + TEX.noise);
      gl.bindTexture(gl.TEXTURE_3D, tN);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, nz.size, nz.size, nz.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, nz.data);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
      gl.activeTexture(gl.TEXTURE0);
      this.tex = { strands: tS, noise: tN };
      // coverage curve for minified shells
      gl.useProgram(this.prog.shell.program);
      gl.uniform4fv(this.prog.shell.uniforms.uCovFit, st.coverageFit);
      this._buildStrands();
      // timer
      this.timer.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      this.timer.queries = [];
      gl.useProgram(null);
      gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    }


    /** (Re)build the instanced strand buffers for the current quality's strand count. */
    _buildStrands() {
      const gl = this.gl, R = this.res;
      const want = QUALITY[this.quality].strands;
      if (this.strandVao && this.strandBuilt >= want) return;
      if (this.strandVao) { for (const o of this.strandObjs) R.free(o); }
      const D = MK.KittenModel.furStrands(want);
      const f32 = gl.FLOAT, u8 = gl.UNSIGNED_BYTE, i8 = gl.BYTE;
      const bufs = [
        R.buffer(gl.ARRAY_BUFFER, D.root), R.buffer(gl.ARRAY_BUFFER, D.normal), R.buffer(gl.ARRAY_BUFFER, D.comb),
        R.buffer(gl.ARRAY_BUFFER, D.bones), R.buffer(gl.ARRAY_BUFFER, D.weights), R.buffer(gl.ARRAY_BUFFER, D.fur),
        R.buffer(gl.ARRAY_BUFFER, D.coat), R.buffer(gl.ARRAY_BUFFER, D.clump), R.buffer(gl.ARRAY_BUFFER, D.rnd),
      ];
      const vao = R.vao();
      MK.GL.setupVAO(gl, vao, [
        { loc: 0, buffer: bufs[0], size: 3, type: f32, divisor: 1 },
        { loc: 1, buffer: bufs[1], size: 4, type: i8, normalized: true, divisor: 1 },
        { loc: 2, buffer: bufs[2], size: 4, type: i8, normalized: true, divisor: 1 },
        { loc: 3, buffer: bufs[3], size: 4, type: u8, integer: true, divisor: 1 },
        { loc: 4, buffer: bufs[4], size: 4, type: u8, normalized: true, divisor: 1 },
        { loc: 5, buffer: bufs[5], size: 4, type: u8, normalized: true, divisor: 1 },
        { loc: 6, buffer: bufs[6], size: 4, type: u8, normalized: true, divisor: 1 },
        { loc: 7, buffer: bufs[7], size: 4, type: i8, normalized: true, divisor: 1 },
        { loc: 8, buffer: bufs[8], size: 4, type: u8, normalized: true, divisor: 1 },
      ], null);
      this.strandVao = vao;
      this.strandObjs = [vao, ...bufs];
      this.strandBuilt = D.count;
      this.strandClumpMax = D.clumpMax;
    }

    /** Multisampled offscreen colour + coverage + depth, and a single-sample resolve texture, sized to the canvas x ss. */
    _ensureTarget() {
      const gl = this.gl, R = this.res;
      const q = QUALITY[this.quality];
      const cw = this.canvas.width, ch = this.canvas.height;
      const maxRb = Math.min(MAX_TARGET, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || MAX_TARGET);
      const ss = Math.max(1, Math.min(q.ss, maxRb / Math.max(cw, ch)));
      const w = Math.max(1, Math.round(cw * ss)), h = Math.max(1, Math.round(ch * ss));
      const t = this.target;
      if (t && t.w === w && t.h === h) return t;
      if (t) for (const o of t.objs) R.free(o);
      const samples = this.maxSamples;
      const rb = (fmt) => {
        const r = R.renderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, r);
        if (samples > 1) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h);
        else gl.renderbufferStorage(gl.RENDERBUFFER, fmt, w, h);
        return r;
      };
      const color = rb(gl.RGBA8), cover = rb(gl.RGBA8), depth = rb(gl.DEPTH_COMPONENT24);
      const main = R.framebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, main);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      const hair = R.framebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, hair);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, cover);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      const tex = R.texture();
      gl.activeTexture(gl.TEXTURE0 + TEX.composite);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.activeTexture(gl.TEXTURE0);
      const resolve = R.framebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, resolve);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      if (!ok) console.error('[Mochi] offscreen target incomplete');
      this.target = { w, h, ss: w / cw, main, hair, resolve, tex, objs: [main, hair, resolve, tex, color, cover, depth] };
      return this.target;
    }

    // ---------------------------------------------------------------- contract
    resize(cssWidth, cssHeight, dpr = 1) {
      const w = Math.max(1, Number(cssWidth) || 1);
      const h = Math.max(1, Number(cssHeight) || 1);
      const d = Math.max(0.25, Number(dpr) || 1);
      this.css = { w, h, dpr: d, eff: Math.min(d, QUALITY[this.quality].dprCap) };
      const bw = Math.max(1, Math.round(w * this.css.eff));
      const bh = Math.max(1, Math.round(h * this.css.eff));
      if (this.canvas.width !== bw) this.canvas.width = bw;
      if (this.canvas.height !== bh) this.canvas.height = bh;
      this._updateCamera();
    }

    setCoat(id) {
      this.coat = MK.Coats.get(id);
      this._coatDirty = true;
    }

    setQuality(q) {
      if (!QUALITY[q] || q === this.quality) return;
      this.quality = q;
      if (this.res && !this.lost) this._buildStrands();
      this.resize(this.css.w, this.css.h, this.css.dpr);
    }

    setPose(pose) {
      const S = MK.Skeleton;
      S.forward(this.skel, pose, this.world);
      S.skinning(this.skel, this.world, this.palette);
      const P = this.palette, dq = this.dq;
      for (let i = 0; i < this.skel.count; i++) {
        const o = 16 * i;
        // rotation (rigid) → quaternion
        const m00 = P[o], m10 = P[o + 1], m20 = P[o + 2], m01 = P[o + 4], m11 = P[o + 5], m21 = P[o + 6];
        const m02 = P[o + 8], m12 = P[o + 9], m22 = P[o + 10];
        let qx, qy, qz, qw;
        const tr = m00 + m11 + m22;
        if (tr > 0) {
          const s = Math.sqrt(tr + 1) * 2;
          qw = 0.25 * s; qx = (m21 - m12) / s; qy = (m02 - m20) / s; qz = (m10 - m01) / s;
        } else if (m00 > m11 && m00 > m22) {
          const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
          qw = (m21 - m12) / s; qx = 0.25 * s; qy = (m01 + m10) / s; qz = (m02 + m20) / s;
        } else if (m11 > m22) {
          const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
          qw = (m02 - m20) / s; qx = (m01 + m10) / s; qy = 0.25 * s; qz = (m12 + m21) / s;
        } else {
          const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
          qw = (m10 - m01) / s; qx = (m02 + m20) / s; qy = (m12 + m21) / s; qz = 0.25 * s;
        }
        const l = Math.hypot(qx, qy, qz, qw) || 1;
        qx /= l; qy /= l; qz /= l; qw /= l;
        if (qw < 0) { qx = -qx; qy = -qy; qz = -qz; qw = -qw; }
        const tx = P[o + 12], ty = P[o + 13], tz = P[o + 14];
        // dual part = 0.5 * (t, 0) * q
        const d = 8 * i;
        dq[d] = qx; dq[d + 1] = qy; dq[d + 2] = qz; dq[d + 3] = qw;
        dq[d + 4] = 0.5 * (tx * qw + ty * qz - tz * qy);
        dq[d + 5] = 0.5 * (-tx * qz + ty * qw + tz * qx);
        dq[d + 6] = 0.5 * (tx * qy - ty * qx + tz * qw);
        dq[d + 7] = -0.5 * (tx * qx + ty * qy + tz * qz);
      }
      this.pupil = Number.isFinite(pose.pupil) ? pose.pupil : 0.55;
      this.furPuff = Number.isFinite(pose.furPuff) ? pose.furPuff : 0;
      this.whiskers = Number.isFinite(pose.whiskers) ? pose.whiskers : 0;
      const ix = this.skel.index;
      const lidAngle = (name) => { const o = 4 * ix[name]; return 2 * Math.atan2(pose.rot[o], pose.rot[o + 3]); };
      this.lids[0] = lidAngle('lidUpperL'); this.lids[1] = lidAngle('lidLowerL');
      this.lids[2] = lidAngle('lidUpperR'); this.lids[3] = lidAngle('lidLowerR');
      this._bonesDirty = true;
      this._capsDirty = true;
    }

    setGround(yCm) { this.groundY = Number(yCm) || 0; }

    render() {
      if (this.disposed || this.lost) return;
      const gl = this.gl;
      if (gl.isContextLost()) return;
      const q0 = QUALITY[this.quality];
      const q = this.shellOverride ? { ...q0, shells: this.shellOverride } : q0;
      const W = this.canvas.width, H = this.canvas.height;
      const timer = this.timer;
      let query = null;
      if (timer.enabled && timer.ext) {
        this._pollTimer();
        if (timer.queries.length < 4) {
          query = this.res.query();
          gl.beginQuery(timer.ext.TIME_ELAPSED_EXT, query);
        }
      }
      const tg = this._ensureTarget();
      gl.bindFramebuffer(gl.FRAMEBUFFER, tg.main);
      gl.viewport(0, 0, tg.w, tg.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.depthMask(true);
      gl.colorMask(true, true, true, true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      this._uploadFrame(q.shells, tg);
      if (this._bonesDirty) {
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo.bones);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.dq);
        this._bonesDirty = false;
      }
      if (this._coatDirty) {
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo.coat);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.coat.ubo);
        this._coatDirty = false;
      }
      gl.bindBuffer(gl.UNIFORM_BUFFER, null);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, UBO.frame, this.ubo.frame);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, UBO.bones, this.ubo.bones);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, UBO.coat, this.ubo.coat);
      gl.activeTexture(gl.TEXTURE0 + TEX.strands);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.strands);
      gl.activeTexture(gl.TEXTURE0 + TEX.noise);
      gl.bindTexture(gl.TEXTURE_3D, this.tex.noise);
      let calls = 0;

      // 1. ground shadow (premultiplied black)
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (this.debug === 0) {
        this._updateCaps();
        const pg = this.prog.ground;
        gl.useProgram(pg.program);
        gl.uniform4fv(pg.uniforms.uCaps, this.capData);
        gl.uniform1i(pg.uniforms.uCapCount, this.caps.length);
        gl.uniform3fv(pg.uniforms.uShadowDir, LIGHT0.shadow);
        gl.bindVertexArray(this.groundMesh.vao);
        gl.drawElements(gl.TRIANGLES, this.groundMesh.count, gl.UNSIGNED_SHORT, 0);
        calls++;
      }

      // 2. opaque: furry skin base, eyes, tongue/teeth
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.frontFace(gl.CCW);
      if (this.debug === 3) gl.disable(gl.CULL_FACE);   // debug: show back faces (tinted red)
      gl.useProgram(this.prog.body.program);
      gl.bindVertexArray(this.bodyMesh.vao);
      // skin (culled) | mouth pocket (double-sided: it folds where head and jaw weights meet) | ears + lids (culled)
      const bm = this.bodyMesh;
      const isz = bm.type === gl.UNSIGNED_INT ? 4 : 2;
      gl.drawElements(gl.TRIANGLES, bm.mouth[0], bm.type, 0);
      gl.disable(gl.CULL_FACE);
      gl.drawElements(gl.TRIANGLES, bm.mouth[1], bm.type, bm.mouth[0] * isz);
      if (this.debug !== 3) gl.enable(gl.CULL_FACE);
      const rest = bm.mouth[0] + bm.mouth[1];
      gl.drawElements(gl.TRIANGLES, bm.count - rest, bm.type, rest * isz);
      calls += 3;
      gl.useProgram(this.prog.eye.program);
      gl.bindVertexArray(this.eyeMesh.vao);
      gl.drawElements(gl.TRIANGLES, this.eyeMesh.count, gl.UNSIGNED_SHORT, 0);
      calls++;
      gl.useProgram(this.prog.parts.program);
      gl.bindVertexArray(this.partsMesh.vao);
      gl.drawElements(gl.TRIANGLES, this.partsMesh.count, gl.UNSIGNED_SHORT, 0);
      calls++;

      // 3. hair strands: opaque + alpha-to-coverage into the MSAA target (order independent), depth write on
      if (this.debug !== 3) {
        if (q.shells > 0 && this.debug !== 1) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          gl.useProgram(this.prog.shell.program);
          const sm = q.lod && !this.fullShells ? this.shellMesh : this.shellMeshFull;
          gl.bindVertexArray(sm.vao);
          gl.drawElementsInstanced(gl.TRIANGLES, sm.count, sm.type, 0, q.shells);
          gl.disable(gl.BLEND);
          calls++;
        }
        const n = Math.min(this.strandBuilt, this.strandOverride || q.strands);
        if (n > 0 && this.debug !== 1) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, tg.hair);
          gl.disable(gl.CULL_FACE);
          gl.depthMask(true);
          if (this.maxSamples > 1) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
          const ps = this.prog.strand;
          gl.useProgram(ps.program);
          gl.uniform4f(ps.uniforms.uStrand, q.seg, STRAND_W, Math.sqrt(STRAND_REF / n), q.minPx * tg.ss);
          gl.uniform4f(ps.uniforms.uStrand2, this.look.clump, this.look.sigma, this.look.flyaway, this.strandClumpMax);
          gl.bindVertexArray(this.strandVao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (q.seg + 1), n);
          gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
          gl.bindFramebuffer(gl.FRAMEBUFFER, tg.main);
          calls++;
        }
        // 4. whiskers (blended)
        if (this.debug !== 1) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          gl.disable(gl.CULL_FACE);
          gl.useProgram(this.prog.whisker.program);
          gl.bindVertexArray(this.whiskerMesh.vao);
          gl.drawElements(gl.TRIANGLES, this.whiskerMesh.count, gl.UNSIGNED_SHORT, 0);
          calls++;
        }
      }
      // 5. resolve the MSAA target and composite it (premultiplied, box-filtered when supersampled) onto the canvas
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, tg.main);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, tg.resolve);
      gl.blitFramebuffer(0, 0, tg.w, tg.h, 0, 0, tg.w, tg.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      const pc = this.prog.composite;
      gl.useProgram(pc.program);
      gl.activeTexture(gl.TEXTURE0 + TEX.composite);
      gl.bindTexture(gl.TEXTURE_2D, tg.tex);
      gl.uniform2f(pc.uniforms.uSrcTexel, 1 / tg.w, 1 / tg.h);
      gl.uniform1f(pc.uniforms.uScale, tg.ss);
      gl.uniform1f(pc.uniforms.uSharp, QUALITY[this.quality].sharp ?? -1);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0);
      calls++;
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.useProgram(null);
      if (query) {
        gl.endQuery(timer.ext.TIME_ELAPSED_EXT);
        timer.queries.push(query);
      }
      this._drawCalls = calls;
    }

    project(p) {
      const m = this.viewProj;
      const x = p[0], y = p[1], z = p[2];
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      const w = cw || 1e-6;
      return [((cx / w + 1) / 2) * this.css.w, ((1 - cy / w) / 2) * this.css.h, cw];
    }

    hitTest(cssX, cssY) {
      const nx = (cssX / this.css.w) * 2 - 1;
      const ny = 1 - (cssY / this.css.h) * 2;
      const r = MK.math.ray.fromNdc(this.invViewProj, nx, ny);
      const S = MK.Skeleton;
      let best = null;
      for (const name of HIT_BONES) {
        const i = this.skel.index[name];
        const a = S.jointWorld(this.world, i, [0, 0, 0]);
        const b = S.tailWorld(this.skel, this.world, i, [0, 0, 0]);
        const rad = this.skel.radius[i] + (FUR_PAD[name] !== undefined ? FUR_PAD[name] : 0.55);
        const t = MK.math.ray.capsule(r.origin, r.dir, a, b, rad);
        if (t >= 0 && (!best || t < best.t)) best = { t, i, name, a, b };
      }
      // the torso hangs below the spine: also test the posed body capsules (the same ones that cast the shadow)
      this._updateCaps();
      for (let k = 0; k < 3; k++) {
        const c = this.capData, o = 8 * k;
        const a = [c[o], c[o + 1], c[o + 2]], b = [c[o + 4], c[o + 5], c[o + 6]];
        const t = MK.math.ray.capsule(r.origin, r.dir, a, b, Math.max(c[o + 3], c[o + 7]) + 0.6);
        if (t >= 0 && (!best || t < best.t - 0.01)) {
          const bi = this.caps[k].bb;
          best = { t, i: bi, name: this.skel.names[bi], a: MK.Skeleton.jointWorld(this.world, bi, [0, 0, 0]), b: MK.Skeleton.tailWorld(this.skel, this.world, bi, [0, 0, 0]) };
        }
      }
      if (!best) return null;
      const point = [r.origin[0] + r.dir[0] * best.t, r.origin[1] + r.dir[1] * best.t, r.origin[2] + r.dir[2] * best.t];
      const n = best.name;
      let part;
      if (/^(head|jaw|ear|neck)/.test(n)) part = 'head';
      else if (/^tail/.test(n)) part = 'tail';
      else if (/^(pelvis|spine1|spine2|chest)$/.test(n)) {
        // dorsal half of the torso capsule = 'back'
        const o = 16 * best.i;
        const up = [this.world[o + 4], this.world[o + 5], this.world[o + 6]];
        const ab = [best.b[0] - best.a[0], best.b[1] - best.a[1], best.b[2] - best.a[2]];
        const ap = [point[0] - best.a[0], point[1] - best.a[1], point[2] - best.a[2]];
        const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2])));
        const off = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
        const ol = Math.hypot(off[0], off[1], off[2]) || 1;
        part = (off[0] * up[0] + off[1] * up[1] + off[2] * up[2]) / ol > 0.3 ? 'back' : 'body';
      } else if (/^(scapula|thigh)/.test(n)) part = 'body';
      else part = 'leg';
      return { part, bone: n, point };
    }

    boneWorld(name) {
      const i = this.skel.index[name];
      if (i === undefined) return null;
      return MK.Skeleton.jointWorld(this.world, i, [0, 0, 0]);
    }

    stats() {
      const q = QUALITY[this.quality];
      const base = this.bodyMesh ? this.bodyMesh.tris : 0;
      const shell = this.shellMesh ? (q.lod && !this.fullShells ? this.shellMesh.tris : this.shellMeshFull.tris) : 0;
      const rigid = this.eyeMesh ? this.eyeMesh.tris + this.partsMesh.tris + this.whiskerMesh.tris + 2 : 0;
      return {
        triangles: base + shell * q.shells + rigid + Math.min(this.strandBuilt, q.strands) * q.seg * 2,
        baseTriangles: base + rigid,
        drawCalls: this._drawCalls || 6,
        shells: q.shells,
        strands: Math.min(this.strandBuilt, q.strands),
        strandTriangles: Math.min(this.strandBuilt, q.strands) * q.seg * 2,
        quality: this.quality,
        dpr: this.css.eff,
        gpuMs: this.timer.last,
      };
    }

    onContextLost(cb) { if (typeof cb === 'function') this.lostCbs.push(cb); }
    onContextRestored(cb) { if (typeof cb === 'function') this.restoredCbs.push(cb); }

    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      this.canvas.removeEventListener('webglcontextlost', this._onLost, false);
      this.canvas.removeEventListener('webglcontextrestored', this._onRestored, false);
      const gl = this.gl;
      if (!gl.isContextLost() && this.res) {
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindBuffer(gl.UNIFORM_BUFFER, null);
        for (let i = 0; i < 3; i++) gl.bindBufferBase(gl.UNIFORM_BUFFER, i, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindTexture(gl.TEXTURE_3D, null);
        gl.useProgram(null);
        this.res.freeAll();
      }
      this.res = null;
      this.lostCbs.length = 0;
      this.restoredCbs.length = 0;
      const ext = gl.getExtension('WEBGL_lose_context');
      if (ext && !gl.isContextLost()) ext.loseContext();
    }

    // ---------------------------------------------------------------- extras (demos/tools)
    setCamera(opts) {
      this.cam = opts ? { yaw: 0, pitch: 0.17, dist: 60, target: [0, 10, -3], fov: 20, ...opts } : null;
      this._updateCamera();
    }

    setDebug(mode) { this.debug = mode | 0; }

    /** [M2 I1] Shift the rendered image by (dx, dy) css px (fractions allowed) as an NDC lens shift: a pure 2D
     *  translation of the image (no change of view direction or shading). project()/hitTest() follow it. Used by the
     *  page App to keep the canvas snapped to device px and inside the viewport while the kitten keeps its true page x.
     *  Survives resize(); ignored while a setCamera() camera is active. (0, 0) leaves the output byte-identical. */
    setImageOffset(dx, dy) {
      const x = Number(dx) || 0, y = Number(dy) || 0;
      if (x === this._imgOff[0] && y === this._imgOff[1]) return;
      this._imgOff = [x, y];
      this._updateCamera();
    }

    get imageOffset() { return [this._imgOff[0], this._imgOff[1]]; }

    /** [roam] Blend the default framing toward the page-roaming camera (PAGE_CAMERA: pitch 30, fov 8, ground 15 cm),
     *  t in [0, 1] (linear in t; the App applies its own easing). t = 0 runs the default branch unchanged
     *  (byte-identical) and setting 0 when already 0 does not touch the camera. Ignored while setCamera() is active. */
    setPageCamera(t) {
      const v = Math.max(0, Math.min(1, Number(t) || 0));
      if (v === this._pageT) return;
      this._pageT = v;
      this._updateCamera();
    }

    get pageCamera() { return this._pageT; }

    /** true: fur shells use the full-resolution body instead of the decimated LOD (close-up stills). */
    setFullShells(on) { this.fullShells = !!on; }

    /** Dev/profiling only: force a shell count (null restores the quality's count). */
    setShellOverride(n) { this.shellOverride = n ? Math.max(1, Math.min(64, n | 0)) : null; }

    /** Dev/profiling only: draw fewer strands than the quality's count (null restores it). */
    setStrandOverride(n) { this.strandOverride = n ? Math.max(1, n | 0) : null; }

    /** Look-dev knobs: { clump 0..1, sigma (self-shadow density 1/cm), flyaway 0..2 }. */
    setLook(o) { Object.assign(this.look, o || {}); }

    setFurScale(s) { this.furScale = Math.max(0, Number(s) || 0); }

    gpuTimer(on) { this.timer.enabled = !!on; }

    liveObjects() { return this.res ? this.res.live() : {}; }

    _pollTimer() {
      const gl = this.gl, t = this.timer;
      if (!t.ext) return;
      while (t.queries.length) {
        const qy = t.queries[0];
        if (!gl.getQueryParameter(qy, gl.QUERY_RESULT_AVAILABLE)) break;
        const disjoint = gl.getParameter(t.ext.GPU_DISJOINT_EXT);
        const ns = gl.getQueryParameter(qy, gl.QUERY_RESULT);
        if (!disjoint) t.last = ns / 1e6;
        gl.deleteQuery(qy);
        this.res._forget(qy);
        t.queries.shift();
      }
    }

    _updateCamera() {
      const M4 = MK.math.mat4;
      const aspect = this.css.w / this.css.h;
      let eye, target, fov, near, far;
      if (!this.cam) {
        // default framing (SPEC §3.2): stage (0,0,0) → (w/2, h*21/25); 1 cm at z=0 ≈ h/25 px (9.6 px/cm at 240 css px);
        // pitch 10° down, fov 20°. [push-r1 body] was h*34/40 and h/40 (the kitten was only ~80 css px tall on a page)
        fov = FOV;
        const t = Math.tan(fov / 2);
        const ndcY0 = 1 - (2 * FRAME.ground) / FRAME.span;
        const k = 2 / FRAME.span;
        const zc = (Math.cos(PITCH) + Math.sin(PITCH) * ndcY0 * t) / (k * t);
        const yc = ndcY0 * t * zc;
        eye = [0, zc * Math.sin(PITCH) - yc * Math.cos(PITCH), zc * Math.cos(PITCH) + yc * Math.sin(PITCH)];
        target = [0, eye[1] - Math.sin(PITCH) * zc, eye[2] - Math.cos(PITCH) * zc];
        near = 20; far = 160;
        if (this._pageT > 0) {   // [roam] page camera: pitch/ground/half-fov lerp toward PAGE_CAMERA, same 1 cm scale
          const u = this._pageT, PC = PAGE_CAMERA;
          const pitch = (10 + (PC.pitch - 10) * u) * DEG, ground = FRAME.ground + (PC.ground - FRAME.ground) * u;
          const tanH = t + (Math.tan((PC.fov / 2) * DEG) - t) * u;
          const y0 = 1 - (2 * ground) / FRAME.span, delta = Math.atan(-y0 * tanH);
          const D0 = Math.hypot(eye[0], eye[1], eye[2]), D = (D0 * t) / tanH;
          eye = [0, D * Math.sin(pitch + delta), D * Math.cos(pitch + delta)];
          const dc = D * Math.cos(delta);
          target = [0, eye[1] - dc * Math.sin(pitch), eye[2] - dc * Math.cos(pitch)];
          fov = 2 * Math.atan(tanH); near = (20 * D) / D0; far = (160 * D) / D0;
        }
      } else {
        const c = this.cam;
        fov = c.fov * DEG;
        const cp = Math.cos(c.pitch);
        target = c.target;
        eye = [target[0] + c.dist * Math.sin(c.yaw) * cp, target[1] + c.dist * Math.sin(c.pitch), target[2] + c.dist * Math.cos(c.yaw) * cp];
        near = Math.max(1, c.dist - 45); far = c.dist + 60;
      }
      M4.lookAt(this.view, eye, target, [0, 1, 0]);
      M4.perspective(this.proj, fov, aspect, near, far);
      if (!this.cam && (this._imgOff[0] || this._imgOff[1])) {   // [M2 I1] lens shift; skipped at 0 (byte-identical)
        this.proj[8] -= (2 * this._imgOff[0]) / this.css.w;
        this.proj[9] += (2 * this._imgOff[1]) / this.css.h;
      }
      M4.multiply(this.viewProj, this.proj, this.view);
      M4.invert(this.invViewProj, this.viewProj);
      this.camPos = eye;
    }

    _uploadFrame(shells, tg) {
      const f = this.frameData;
      // look-dev: setLook({ light: { key: [...], keyI, sky, ground, ... } }) overrides the stage lighting (dev tools only)
      const LIGHT = this.look.light ? { ...LIGHT0, ...this.look.light, key: norm3(this.look.light.key || LIGHT0.key), rim: norm3(this.look.light.rim || LIGHT0.rim) } : LIGHT0;
      f.set(this.viewProj, 0);
      f.set([this.camPos[0], this.camPos[1], this.camPos[2], LIGHT.exposure], 16);
      f.set([LIGHT.key[0], LIGHT.key[1], LIGHT.key[2], LIGHT.keyI], 20);
      f.set([LIGHT.keyCol[0], LIGHT.keyCol[1], LIGHT.keyCol[2], 1], 24);
      f.set([LIGHT.rim[0], LIGHT.rim[1], LIGHT.rim[2], LIGHT.rimI], 28);
      f.set([LIGHT.rimCol[0], LIGHT.rimCol[1], LIGHT.rimCol[2], 1], 32);
      f.set([LIGHT.sky[0], LIGHT.sky[1], LIGHT.sky[2], 1], 36);
      f.set([LIGHT.ground[0], LIGHT.ground[1], LIGHT.ground[2], 1], 40);
      f.set([this.furPuff, shells, this.groundY, this.time], 44);
      f.set([this.pupil, this.whiskers, this.debug, this.furScale], 48);
      f.set([tg ? tg.w : this.canvas.width, tg ? tg.h : this.canvas.height, this.css.eff * (tg ? tg.ss : 1), this.proj[5]], 52);
      f.set(this.lids, 56);
      // [push-r3 body] occluder spheres from the world shadow capsules: head, chest, mid torso, pelvis
      this._updateCaps();
      const cd = this.capData;
      for (const [k, ci, t, rs] of OCC) {
        const o = 8 * ci, b = 60 + 4 * k;
        for (let j = 0; j < 3; j++) f[b + j] = cd[o + j] + (cd[o + 4 + j] - cd[o + j]) * t;
        f[b + 3] = (cd[o + 3] + (cd[o + 7] - cd[o + 3]) * t) * rs;
      }
      const gl = this.gl;
      gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo.frame);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, f);
    }

    _updateCaps() {
      if (!this._capsDirty) return;
      const P = this.palette, out = this.capData;
      const xf = (b, p, o) => {
        const m = 16 * b;
        out[o] = P[m] * p[0] + P[m + 4] * p[1] + P[m + 8] * p[2] + P[m + 12];
        out[o + 1] = P[m + 1] * p[0] + P[m + 5] * p[1] + P[m + 9] * p[2] + P[m + 13];
        out[o + 2] = P[m + 2] * p[0] + P[m + 6] * p[1] + P[m + 10] * p[2] + P[m + 14];
      };
      this.caps.forEach((c, k) => {
        xf(c.ba, c.pa, 8 * k); out[8 * k + 3] = c.ra;
        xf(c.bb, c.pb, 8 * k + 4); out[8 * k + 7] = c.rb;
      });
      this._capsDirty = false;
    }
  }

  MK.KittenView = { create, supported, QUALITY, PAGE_CAMERA };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
