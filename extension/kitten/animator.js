// kitten/animator.js — MK.Animator: the kitten's whole body animation (owned by [motion]). Contract: SPEC §3.3.
//
// Architecture (all procedural, deterministic, allocation-free per frame):
//   1. Root:      stage x, height y, facing yaw; locomotion controller (walkTo/enter/exit), ballistic air
//                 physics (pounce, drop/fall), carried pendulum (dragTo).
//   2. Params:    ~60 named body parameters (hip position, world elevations of every spine segment, head
//                 orientation, tail shape, face, per-leg overrides). Every frame the posture writes TARGETS,
//                 the running action overlays its targets, then every param follows a critically damped
//                 spring toward its target. Because nothing is ever set directly, any action can interrupt any
//                 other and the body always moves continuously (no pops).
//   3. Legs:      MK.Gait plants paws in stage space (zero slip); per-leg override targets (tucked paws,
//                 groom paw at the mouth, kneading, batting, reaching in the air, dangling) blend in with a
//                 lift arc; MK.IK solves every leg each frame.
//   4. Life:      breathing, blinks, saccades, head micro-motion, ear swivels/flicks, whisker twitches, tail
//                 physics with a flicking tip, weight shifts, pupils, eyes-lead-head-follows look-at, petting.
// Frames: root-local "body frame" = kitten faces +Z, its left is +X, +Y up (skeleton rest frame).
//
// ---------------------------------------------------------------- animation packs (M3 seam; SPEC §3.3, frozen)
// Pack files (kitten/kinds-{rest,self,pet,carry,play}.js) only assign a factory at load:
//   (MK.AnimPacks || (MK.AnimPacks = {})).rest = function (c) { return { kinds: {}, hooks: {}, ready: {} }; };
// create() calls the factories in PACK_ORDER (then any other names, sorted), each once per animator, inside try/catch
// (a throwing pack is skipped; console.warn only under MK.debug; its kinds report supports() false).
// Merge: a pack may add new names; it may replace a core kind only if the name is in OVERRIDABLE AND the entry has
// flags.override === true AND ready[name] === true (until then the core kind keeps running). Any other collision is
// refused; between packs the first one wins. supports(k) = core kind not in NOT_YET, or the pack's ready[k] === true.
// Kind entry: { flags, init(t), pre(t), step(t, dt, T) → done }. t = { kind, o, t, pt, phase, a, b, c, n, k, sub }.
// flags: loco (owns root speed + yaw), turns (owns the yaw rate), label (string | (t) → string; also used while
//   airborne), reduced (kind name it maps to under reduced motion), inAirOk (may begin while airborne), hover (M4),
//   override (replaces a core kind, see above).
// hooks (each optional; called in pack order; no allocation per frame):
//   pet(dt, T, level, hand, purring, tk)   lifeStep, after the built-in pet block   hooks.petReplace: true skips it
//   carried(dt, T)                          end of carriedStep                         hooks.carriedReplace: true skips
//                                                                                       the built-in pendulum
//   fall(dt, T, fallT, tFall)               airStep falling branch (not pounce/hop)   hooks.fallReplace: true skips the
//                                           fallT = s airborne, tFall = predicted        built-in righting legs
//                                           total fall time (s)
//   land(impact) → impact                   airStep touchdown, before emit('land')
//   life(dt, T, tk, asleep)                 end of lifeStep (asleep = the core life layer's posture-based flag)
//   label(st, tk) → st                      end of the state label
// ctx c (frozen shape; one per animator, passed to every factory):
//   constants  P, DEF, PDEF, RS, SIT, I, sk, BOX, PI, D, reduced, LEGW, LEGX, LEGY, LEGZ, LEGM, LEGD, TUNE
//   live       R, cur, vel, tgt, omg, gait, gbody, life, taskLook (Float64Array 3), W (bone world matrices)
//   get/set    posture
//   get        time, homeX, minX, maxX, petLevel (smoothed level), petTime, petHand ({part,x,y,z} | null), purring,
//              lifeScale, asleep (state 'sleep' or 'stir'), state, pivot ({x,y,vx,vy,ax,ay}, carried only; read-only),
//              hangLow, carryT (s since pickup)
//   set        colSet, noStep, noCollect, taskLookOn, tailAbsWrap (bool, default false), boundsOverride
//              ([minX, maxX] | null: walk paths and the walking root clamp use it instead of the bounds),
//              breathRate (breaths/min | null = built-in 34 awake / 30 purring / 25 asleep), breathAmp (default 1),
//              breathDepth (default 1; core breath amplitude × breathAmp × breathDepth), purrOffDelay (s, default 1.0)
//   helpers    rand, sstep, bump, env, clamp, wrapA, nz, emit, turnLinear, turnToward, locomote, startPath, pathStep,
//              beginWalk, perkTargets, sniffTargets, lookAroundTargets, yawnTargets, kneadTargets, legTuck, collect,
//              collectK, sitTargets, postureTargets, setNeutralStand, hoverInit, hoverLead, hoverLook, hoverEnd,
//              startHop, hopAir, landPulse, startDrop, plantAll, gaitReset, teleport, restoreOmega, headPointBody,
//              toBody, toWorldPoint, kind(name) (the merged entry), sub(t, name, o) (starts t.sub), subStep(t, dt, T)
//              (advances + steps t.sub → done), contacts(out), extents(out), setHangLow(cm), debug(name, getterFn)
//              (registers anim.debug[name]), mouthOpen(kind, u)
(function (MK) {
  'use strict';
  const M = MK.math, S = MK.Skeleton;
  const PI = Math.PI, D = PI / 180;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const wrapA = (a) => { a = (a + PI) % (2 * PI); if (a < 0) a += 2 * PI; return a - PI; }; // local wrapAngle (inlines)
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const bump = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return Math.sin(PI * t); }; // 0→1→0 over [a,b]
  const env = (t, a, b, c, d) => sstep(a, b, t) * (1 - sstep(c, d, t)); // rise a..b, fall c..d

  // ------------------------------------------------------------------ parameters
  // [name, default (stand), omega]   omega ≈ spring stiffness (critically damped): ~4.7/omega s to settle.
  const PDEF = [
    // hipX/Y/Z: pelvis offset from its REST position (cm); eP..eN: world elevations of the spine segments
    // (defaults = the rest skeleton's, filled per instance from restFacts()); metaF/H, nf*/nh*: from the rest legs
    ['hipX', 0, 6], ['hipY', 0, 7], ['hipZ', 0, 7],
    ['eP', 0, 7], ['e1', 0, 7], ['e2', 0, 7], ['eC', 0, 7], ['eN', 0, 7], ['sitW', 0, 7],
    ['bend', 0, 5], ['roll', 0, 6], ['chestRoll', 0, 6],
    ['hP', 0, 9], ['hY', 0, 9], ['hR', 0, 7],
    ['tLift', 0.35, 4], ['tCurl', 0.08, 4], ['tSide', 0, 3.5], ['tWrap', 0, 3], ['tTip', 0, 6], ['tLimp', 0, 5],
    ['lidU', 0.06, 16], ['lidL', 0.0, 16], ['jaw', 0, 20], ['tongue', 0, 20], ['tongueOut', 0, 20],
    ['earBack', 0, 10], ['earOut', 0, 10], ['pupil', 0.55, 4], ['whisk', 0, 6], ['puff', 0, 3],
    ['nfx', 2.1, 5], ['nfz', 5.75, 5], ['nhx', 2.2, 5], ['nhz', -6.9, 5], ['metaF', 0.6, 8], ['metaH', 0.57, 8],
    ['hang', 0, 8], ['scapLift', 0, 8], ['spread', 0, 10],
    // M2 AN1: shoulder-blade carriage (stand/walk): scapP = extra pitch toward vertical (rad), scapS = slide along the
    // ribcage (cm, chest-local y; < 0 = down: cats have no clavicle, the blade glides on the thorax)
    ['scapP', 0, 8], ['scapS', 0, 8],
  ];
  for (let i = 0; i < 4; i++) {
    PDEF.push([`w${i}`, 0, 7], [`x${i}`, 0, 9], [`y${i}`, 0.75, 9], [`z${i}`, 0, 9], [`m${i}`, i < 2 ? 0.6 : 0.57, 9], [`d${i}`, 0, 9]);
  }
  const P = Object.create(null);
  PDEF.forEach((d, i) => { P[d[0]] = i; });
  const NP = PDEF.length;
  const LEGW = [P.w0, P.w1, P.w2, P.w3], LEGX = [P.x0, P.x1, P.x2, P.x3], LEGY = [P.y0, P.y1, P.y2, P.y3];
  const LEGZ = [P.z0, P.z1, P.z2, P.z3], LEGM = [P.m0, P.m1, P.m2, P.m3], LEGD = [P.d0, P.d1, P.d2, P.d3];

  // stage box (SPEC §3.3), relative to the root's ground point
  const BOX = { minX: -20, maxX: 20, minY: -4, maxY: 21 };
  const HOVER_KINDS = ['dance', 'pawLifts', 'headTilt', 'bat', 'groom', 'stretch', 'knead', 'slowBlink', 'pounceInPlace', 'wiggle', 'roll'];

  // ------------------------------------------------------------------ rest skeleton facts (read once per skeleton)
  // Everything proportional (heights, paw positions, metapodial angles, the home sit) is derived from the frozen
  // skeleton's landmarks here, so a later proportion change by the look team carries over automatically.
  let RESTC = null, RESTSK = null;
  function restFacts(sk) {
    if (RESTC && RESTSK === sk) return RESTC;
    const I = sk.index;
    const dir = (n) => { const h = sk.restHead(I[n]), t = sk.restTail(I[n]); return [t[0] - h[0], t[1] - h[1], t[2] - h[2]]; };
    const elev = (n) => { const d = dir(n); return Math.atan2(d[1], Math.hypot(d[0], d[2])); };
    const pitch = (n) => { const d = dir(n); return Math.atan2(d[2], -d[1]); };
    const hd = (n) => sk.restHead(I[n]);
    const R = {
      eP: elev('pelvis'), e1: elev('spine1'), e2: elev('spine2'), eC: elev('chest'), eN: elev('neck'), eH: elev('head'),
      pelvisY: hd('pelvis')[1], fk: hd('fingersL'), hk: hd('toesL'), shoulder: hd('upperArmL'), hip: hd('thighL'),
      metaF: pitch('handL'), metaH: pitch('footL'), pawY: hd('fingersL')[1],
      foreLen: sk.length[I.upperArmL] + sk.length[I.forearmL], bodyLen: hd('head')[2] - hd('tail1')[2],
    };
    R.sit = sitReference(sk, R);
    RESTC = R; RESTSK = sk;
    return R;
  }
  // The home sit = the look team's model-poses sit (demo/model-poses.js POSES.sit, ported numbers: world aims of
  // every bone, root lowered so the rump rests on the floor). Built once on a scratch pose; the animator then
  // drives its posture params to reproduce it (spine elevations, paw targets, metapodial angles, scapulae, tail).
  function sitReference(sk, R) {
    const I = sk.index, pose = S.createPose(sk), Wt = new Float32Array(16 * sk.count);
    const fromAngle = (a) => [0, Math.sin(a * D), Math.cos(a * D)];
    function aim(name, d) {
      const i = I[name], p = sk.parent[i];
      S.forward(sk, pose, Wt);
      const pr = p >= 0 ? M.mat4.getRotation([0, 0, 0, 1], Wt.subarray(16 * p, 16 * p + 16)) : [0, 0, 0, 1];
      const rest = M.vec3.normalize([0, 0, 0], M.vec3.sub([0, 0, 0], sk.restTail(i), sk.restHead(i)));
      const local = M.vec3.transformQuat([0, 0, 0], M.vec3.normalize([0, 0, 0], d), M.quat.conjugate([0, 0, 0, 1], pr));
      pose.rot.set(M.quat.fromTo([0, 0, 0, 1], rest, local), 4 * i);
    }
    const EL = [22, 31, 39, 48, 74, 0];
    ['pelvis', 'spine1', 'spine2', 'chest', 'neck', 'head'].forEach((n, k) => aim(n, fromAngle(EL[k])));
    const LEGS = [['scapula', [0.12, -1, 0.22]], ['upperArm', [0.02, -1, -0.16]], ['forearm', [-0.01, -1, 0.08]],
      ['hand', [0, -0.72, 0.7]], ['fingers', [0, -0.1, 1]],
      ['thigh', [0.2, 0.16, 1]], ['shin', [0.06, -0.82, -1]], ['foot', [0.03, -0.06, 1]], ['toes', [0, -0.1, 1]]];
    for (const s of ['L', 'R']) { const sg = s === 'L' ? 1 : -1; for (const [b, d] of LEGS) aim(b + s, [d[0] * sg, d[1], d[2]]); }
    const TAIL = [[0, -0.8, -1], [0.35, -0.35, -1], [0.85, -0.12, -0.55], [1, -0.05, 0.05], [0.75, 0, 0.66], [0.4, 0, 1], [0.15, 0, 1], [0, 0, 1]];
    TAIL.forEach((d, k) => aim('tail' + (k + 1), d));
    const rootY = -2.12 * R.pelvisY / 4.90;      // model-poses ground(): rump on the floor (scaled with the rest height)
    pose.pos[1] = rootY;
    S.forward(sk, pose, Wt);
    const j = (n) => [Wt[16 * I[n] + 12], Wt[16 * I[n] + 13], Wt[16 * I[n] + 14]];
    const wpitch = (a, b) => { const p = j(a), q = j(b); return Math.atan2(q[2] - p[2], -(q[1] - p[1])); };
    // tail: local (x, y) Euler pairs for setLocalEuler (q = qY·qX) that reproduce each segment's local direction
    const tailE = new Float64Array(16);
    for (let k = 0; k < 8; k++) {
      const i = I['tail' + (k + 1)];
      const r = M.vec3.normalize([0, 0, 0], M.vec3.sub([0, 0, 0], sk.restTail(i), sk.restHead(i)));
      const t = M.vec3.transformQuat([0, 0, 0], r, pose.rot.subarray(4 * i, 4 * i + 4));
      const A = Math.hypot(r[1], r[2]), ph = Math.atan2(r[2], r[1]), ac = Math.acos(clamp(t[1] / A, -1, 1));
      const xa = wrapA(ac - ph), xb = wrapA(-ac - ph), x = Math.abs(xa) < Math.abs(xb) ? xa : xb;
      const zp = r[1] * Math.sin(x) + r[2] * Math.cos(x);
      tailE[2 * k] = x; tailE[2 * k + 1] = wrapA(Math.atan2(t[0], t[2]) - Math.atan2(r[0], zp));
    }
    return {
      rootY, pose, elev: EL.map((a) => a * D),
      fk: j('fingersL'), hk: j('toesL'), hock: j('footL'),
      // bend direction of each leg in the body frame (mid joint relative to the chain root→end line) → IK pole
      poles: ['L', 'R'].flatMap((s) => [s]).length && [['upperArmL', 'forearmL', 'handL'], ['upperArmR', 'forearmR', 'handR'], ['thighL', 'shinL', 'footL'], ['thighR', 'shinR', 'footR']].map(([a, b, c]) => {
        const r = j(a), m = j(b), e = j(c), d = M.vec3.normalize([0, 0, 0], M.vec3.sub([0, 0, 0], e, r));
        const v = M.vec3.sub([0, 0, 0], m, r), k = M.vec3.dot(v, d);
        return M.vec3.normalize([0, 0, 0], [v[0] - d[0] * k, v[1] - d[1] * k, v[2] - d[2] * k]);
      }),
      metaF: wpitch('handL', 'fingersL'), metaH: wpitch('footL', 'toesL'),
      scapL: Float64Array.from(pose.rot.subarray(4 * I.scapulaL, 4 * I.scapulaL + 4)),
      scapR: Float64Array.from(pose.rot.subarray(4 * I.scapulaR, 4 * I.scapulaR + 4)),
      tailE, tailQ: Float64Array.from(pose.rot.subarray(4 * I.tail1, 4 * I.tail1 + 32)),
    };
  }
  let WALK_HIPY = -0.1;   // walking ride height vs the rest stand (cm); was -0.22 (review: low, munchkin read)
  // M2 tunables (exported read/write for the motion tools; the defaults are the shipped values)
  const TUNE = { walkHipY: 0.6, standHipY: 0.5, scapP: 0.4, scapS: -0.8, walkScapP: 0.5, walkScapS: -1.0, metaFUp: 0, walkMetaFUp: 0, scapGain: 0.62, walkScapGain: 1.2, walkEC: -2.5, walkE2: -1.5, walkEN: -6, walkEP: 0, standEP: 0 };
  const STATES_POSTURE = { stand: 1, sit: 1, loaf: 1, sleep: 1 };
  const LOCO = { walkTo: 1, enter: 1, exit: 1, wander: 1, walkPath: 1 };   // tasks that own root speed + yaw
  const TURNS = { pounce: 1, lookAbout: 1, dance: 1, pounceInPlace: 1, bat: 1, stretch: 1, roll: 1, wiggle: 1 };   // own the yaw rate only
  const STATE_SELF = { perk: 1, sniff: 1, lookAround: 1, lookAbout: 1, dance: 1, pawLifts: 1, headTilt: 1, pounceInPlace: 1, wiggle: 1, roll: 1 };
  const NOT_YET = { wiggle: 1, roll: 1 };   // P1/P2 hover kinds: not built yet → supports() false
  const REDUCED_MAP = { dance: 'headTilt', pawLifts: 'headTilt', stretch: 'slowBlink', wiggle: 'headTilt', pounceInPlace: 'headTilt', roll: 'slowBlink', pounce: 'crouchThenStand' };   // request kinds that exist but are not ready (supports() → false)
  // M3 seam: the static tables above only seed the core kinds' flags; pack kinds bring their own flags
  const OVERRIDABLE = { loaf: 1, sleep: 1, wake: 1, yawn: 1, meow: 1, crouch: 1, pounce: 1, pickup: 1, drop: 1, enter: 1, exit: 1, pounceInPlace: 1, wiggle: 1, roll: 1 };
  const PACK_ORDER = ['rest', 'self', 'pet', 'carry', 'play'];
  const GRAB_K = 60 * Math.LN2;   // M2 grab-velocity filter as a rate: 0.5 per 1/60 s
  const HOOK_NAMES = ['pet', 'carried', 'fall', 'land', 'life', 'label'];
  // mouth curves shared by request('meow') and anim.vocalize() (jaw opening over u = t / dur)
  const MOUTH_DUR = { mew: 0.38, trill: 0.46, meow: 0.72 };
  function mouthOpen(k, u) {
    if (k === 'trill') return 0.16 * bump(0, 1, u) * (0.7 + 0.3 * Math.sin(u * PI * 8));
    if (k === 'mew') return 0.3 * bump(0, 1, u);
    return 0.26 * sstep(0, 0.35, u) * (1 - sstep(0.55, 1, u)) + 0.06 * bump(0, 0.35, u);
  }
  const VOC_LEAD = 0.08;   // s: vocalize targets the mouth curve this far ahead (the jaw spring's lag) so the jaw peaks at peakAt
  const VOC_GAIN = 1.1;    // the jaw spring flattens the short peak by ~10 %: the rendered jaw then reaches the authored peak (cap 0.32)
  const MOUTH_PEAK = {};   // s from the start to the widest jaw (sampled once at load)
  for (const k of ['mew', 'trill', 'meow']) { let best = 0, bu = 0; for (let i = 0; i <= 400; i++) { const v = mouthOpen(k, i / 400); if (v > best) { best = v; bu = i / 400; } } MOUTH_PEAK[k] = Math.round(bu * MOUTH_DUR[k] * 1000) / 1000; }

  // ------------------------------------------------------------------ wander planner (pure; DESIGN §1.3 + review)
  // Time costs (s) of the non-walking beats, measured on this animator (tools/motion-wander.mjs re-measures them).
  const WT = { legOver: 0.22, perk: 0.3, rise: 0.62, turnOut: 0.55, uturn: 1.2, slack: 0.45, vCruise: 12.5, eff: 0.92 };
  function planWander(o) {
    o = o || {};
    const homeX = Number.isFinite(o.homeX) ? o.homeX : 0, dur = Number.isFinite(o.duration) ? o.duration : 10;
    const minX = Number.isFinite(o.minX) ? o.minX : homeX - 60, maxX = Number.isFinite(o.maxX) ? o.maxX : homeX + 60;
    const r = M.rng((Math.imul((o.seed >>> 0) || 1, 2654435761) >>> 0) || 1);
    const Lr = Math.max(0, homeX - minX - 2.5), Rr = Math.max(0, maxX - homeX - 2.5);   // U-turns overshoot ~2 cm
    const out = { template: 'A', side: 1, points: [], acts: [], pauses: [], spd: [], vCruise: WT.vCruise, budget: dur, D: 0,
      phases: [r(), r(), r(), r()], narrow: false };
    if (maxX - minX < 24) { out.template = 'lookAbout'; out.narrow = true; return out; }
    const room = (sd) => (sd > 0 ? Rr : Lr);
    const Tw = (nTurn, pause) => dur - WT.perk - WT.rise - WT.turnOut - pause - nTurn * (WT.uturn + 0.4 * WT.legOver) - WT.slack;
    // this outing's mood: cruise speed, 0-2 pauses of random kind and length
    const v0 = WT.vCruise * (0.78 + 0.42 * r());   // M2: wider mood range (A6 variety with the closed-loop arrival)
    const uP = r(), nP = uP < 0.22 ? 0 : uP < 0.86 ? 1 : 2;
    const pz = [];
    for (let k = 0; k < nP; k++) { const sn = r() < 0.5; pz.push({ kind: sn ? 'sniff' : 'lookAround', dur: sn ? 0.55 + 0.4 * r() : 0.45 + 0.3 * r(), f: r(), atTurn: r() < 0.35 }); }   // M2: <= 1.05 s (D1: no still stretch > 1.2 s)
    const pSum = pz.reduce((s, p) => s + p.dur, 0);
    // candidate shapes (excursions relative to home), tried in a weighted random order
    //  A out-and-back · B overshoot past home · W out, half-back, out again · Z zig both sides
    const TPL = { A: [1, 1.0], B: [2, 1.0], W: [3, 0.55], Z: [3, 0.45] };
    const cands = [];
    for (const k in TPL) for (const sd of [1, -1]) {
      const bias = room(sd) >= room(-sd) ? 1 : 0.6;
      cands.push({ k, sd, n: TPL[k][0], key: Math.pow(r(), 1 / (TPL[k][1] * bias)) });
    }
    cands.sort((p, q) => q.key - p.key);
    const fr = () => 0.8 + 0.4 * r();
    let best = null;
    for (const c of cands) {
      const tw = Tw(c.n, pSum);
      if (tw < 2.5) continue;
      const H = WT.eff * v0 * tw / 2;           // half the path length
      const Rs = room(c.sd), Ro = room(-c.sd);
      let ex = null;
      if (c.k === 'A') { ex = [Math.min(Rs, H * (0.7 + 0.45 * r()))]; }
      else if (c.k === 'B') {
        let b = Math.min(Ro, H * (0.2 + 0.25 * r())), a = Math.min(Rs, H - b);
        b = Math.min(Ro, Math.max(b, H - a));
        if (a >= 10 && b >= 5) ex = [a, -b];
      } else if (c.k === 'W') {
        // home → a → m (still on the same side) → c → home: length 2a + 2c − 2m (a + c − m = H)
        const a = Math.min(Rs, H * (0.62 + 0.18 * r())), m = a * (0.35 + 0.2 * r()), cc = Math.min(Rs, H - a + m);
        if (cc - m >= 5 && m >= 4) ex = [a, m, cc];
      } else {
        const a = Math.min(Rs, H * (0.45 + 0.2 * r())), b = Math.min(Ro, (H - a) * (0.55 + 0.2 * r())), cc = Math.min(Rs, H - a - b);
        if (a >= 6 && b >= 6 && cc >= 4) ex = [a, -b, cc];
      }
      if (!ex) continue;
      // it must really go somewhere: the furthest point ≥ 18 cm from home whenever the floor allows it (A5)
      const reach = Math.max(...ex.map(Math.abs)), roomMax = Math.max(Lr, Rr);
      if (reach < Math.min(c.n === 1 ? 20 : 15, roomMax - 1)) continue;
      let len = 0, x = 0;
      for (const e of ex) { len += Math.abs(e - x); x = e; }
      len += Math.abs(x);
      const v = len / (WT.eff * tw);
      if (v < 8.2 || v > 15.5) continue;
      best = { c, ex, len, v };
      break;
    }
    const pts = [], acts = [], spd = [];
    if (best) {
      const legs = best.ex.map((e) => homeX + best.c.sd * e); legs.push(homeX);
      // a scamper (short trot burst) or a slow stalk on one long leg, now and then
      const uS = r(), legS = Math.floor(r() * legs.length);
      // pauses: never on the last leg; at a turn point or part-way along a leg
      const pAt = pz.map((p) => ({ leg: Math.min(legs.length - 2, Math.floor(p.f * (legs.length - 1))), f: 0.3 + 0.4 * r(), turn: p.atTurn, p }));
      let prev = homeX;
      for (let li = 0; li < legs.length; li++) {
        const tx = legs[li], L = Math.abs(tx - prev);
        let sf = 1;
        if (li === legS && L >= 14) sf = uS < 0.3 ? 1.25 : uS < 0.55 ? 0.78 : 1;   // brisk leg / slow stalk
        const mids = pAt.filter((q) => q.leg === li && !(q.turn && li < legs.length - 1)).sort((p, q) => p.f - q.f);
        for (const q of mids) { pts.push(prev + (tx - prev) * q.f); acts.push('pause'); spd.push(sf); out.pauses.push({ at: pts.length - 1, kind: q.p.kind, dur: q.p.dur }); }
        pts.push(tx); spd.push(sf);
        if (li === legs.length - 1) acts.push('end');
        else {
          const tq = pAt.find((q) => q.leg === li && q.turn && !q.used);
          if (tq) { tq.used = 1; acts.push('pauseTurn'); out.pauses.push({ at: pts.length - 1, kind: tq.p.kind, dur: tq.p.dur }); }
          else acts.push('turn');
        }
        prev = tx;
      }
      out.template = best.c.k; out.side = best.c.sd; out.D = best.len; out.vCruise = clamp(best.v, 8.2, 15.5);
    } else {
      // floor too short for a walking loop at a believable pace: one out-and-back with two pauses and a slow creep
      const side = Rr >= Lr ? 1 : -1;
      out.pauses.push({ at: 0, kind: 'sniff', dur: 0.8 + 0.25 * r() }, { at: 1, kind: 'lookAround', dur: 0.55 + 0.2 * r() });
      const pt = out.pauses[0].dur + out.pauses[1].dur;
      const far = Math.max(4, Math.min(room(side), WT.eff * 11 * Tw(1, pt) / 2));
      pts.push(homeX + side * far * 0.5); acts.push('pause'); spd.push(1);
      pts.push(homeX + side * far); acts.push('pauseTurn'); spd.push(1);
      pts.push(homeX); acts.push('end'); spd.push(1);
      out.D = 2 * far; out.template = 'C'; out.side = side;
      out.vCruise = clamp(out.D / (WT.eff * Tw(1, pt)), 5, 12.5);
    }
    out.acts = acts; out.spd = spd;
    for (const x of pts) out.points.push([clamp(x, minX, maxX), 0]);
    return out;
  }
  function create(opts) {
    opts = opts || {};
    const seed = (opts.seed == null ? 1 : opts.seed) >>> 0;
    const reduced = !!opts.reducedMotion;
    const rand = M.rng(seed || 1);
    const sk = S.get();
    const I = sk.index;
    const pose = S.createPose(sk);
    const W = new Float32Array(16 * sk.count);
    const RS = restFacts(sk), SIT = RS.sit;
    const gait = MK.Gait.create({ pawY: RS.pawY, seed: seed * 31 + 7 });

    // per-instance defaults: the rest skeleton (stand = rest)
    const DEF = new Float64Array(NP);
    for (let i = 0; i < NP; i++) DEF[i] = PDEF[i][1];
    DEF[P.eP] = RS.eP; DEF[P.e1] = RS.e1; DEF[P.e2] = RS.e2; DEF[P.eC] = RS.eC; DEF[P.eN] = RS.eN;
    DEF[P.nfx] = Math.abs(RS.fk[0]); DEF[P.nfz] = RS.fk[2]; DEF[P.nhx] = Math.abs(RS.hk[0]); DEF[P.nhz] = RS.hk[2];
    DEF[P.metaF] = RS.metaF; DEF[P.metaH] = RS.metaH;
    for (let i = 0; i < 4; i++) { DEF[LEGY[i]] = RS.pawY; DEF[LEGM[i]] = i < 2 ? RS.metaF : RS.metaH; }
    const cur = new Float64Array(NP), vel = new Float64Array(NP), tgt = new Float64Array(NP), omg = new Float64Array(NP);
    const relOn = new Uint8Array(4), relLand = new Uint8Array(4), relW0 = new Float64Array(4);
    const kneeLast = new Float64Array(12), kneeOk = new Uint8Array(4);
    const relHold = new Uint8Array(4);   // repair2 core: interrupted overrides release by weight only (interruptCurrent)   // repair2 core (CARRY 4): knee/elbow side hysteresis while carried   // M2 repair: releasing leg overrides
    for (let i = 0; i < NP; i++) { cur[i] = tgt[i] = DEF[i]; omg[i] = PDEF[i][2] * (reduced ? 0.8 : 1); }

    // ---------------------------------------------------------------- scratch (no per-frame allocation)
    const f3 = () => new Float64Array(3);
    const f4 = () => { const q = new Float64Array(4); q[3] = 1; return q; };
    const q0 = f4(), q1 = f4(), qRoot = f4(), qTmp = f4();
    const v0 = f3(), v1 = f3(), v2 = f3(), v3 = f3(), fwdW = f3(), upW = f3();
    const pawW = f3(), digW = f3();
    const neutral = new Float64Array(12);
    const gbody = { x: 0, z: 0, yaw: 0, vx: 0, vz: 0, yawRate: 0, speed: 0, gait: 'walk', allowStep: true, quick: false, precise: false, smoothLand: false };
    const tailX = new Float64Array(8), tailY = new Float64Array(8), tailVX = new Float64Array(8), tailVY = new Float64Array(8);
    const springS = { x: 0, v: 0 };

    // ---------------------------------------------------------------- root / locomotion state
    const R = {
      x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, yawRate: 0, speed: 0, // speed = signed along facing
      air: false, airT: 0, carried: false, grabX: 0, grabY: 20, grabVX: 0, grabVY: 0, swing: 0, swingV: 0,
      pendX: 0, pendY: 0, ground: 0, dragX: 0, dragY: 20, dragT: 0,
    };
    let minX = -1e6, maxX = 1e6;
    let lookTarget = null; const look = new Float64Array(3);
    let taskLookOn = false, taskLookForce = false; const taskLook = new Float64Array(3);   // force: a pack glance beats the cursor look this frame (M4 fix pass)   // a running task's own gaze target (path ahead, viewer, cursor glance)
    let homeX = 0;
    let petting = 0, petSmooth = 0, petTime = 0, purring = false, purrOffT = 0;
    let time = 0;
    let noCollect = false;
    let colUse = 0, colSet = 0, noStep = false;  // a task asks for the collected stance (latched: applied from the next frame)
    let lifeScale = 1;       // debug: 0 freezes random life (blinks, saccades, idle looks, ear/whisker/tail flicks, breathing)   // an action that manages its own stance (dance) sets this
    let posture = 'stand';
    let packTouch = false;   // repair2 core: a pack kind ran since the last settled home sit (see reachGuard)
    let state = 'stand';
    let task = null;           // running action
    let pendingQueue = null;   // action deferred until grounded
    const listeners = Object.create(null);
    // M3 seam state (packs, hooks, ctx setters; defaults keep the M2 behaviour bit-identical)
    const HOOKS = { pet: [], carried: [], fall: [], land: [], life: [], label: [] };
    let petReplace = false, carriedReplace = false, fallReplace = false;
    let tailAbsWrap = false, boundsOverride = null, breathRate = null, breathAmp = 1, breathDepth = 1, purrOffDelay = 1.0;
    let hangLow = 15, carryT = 0, breathHalf = -1;
    let dangleOff = false, hangYaw = 0;   // M3 core sync (A-CARRY): pack-driven dangle legs + extra hanging yaw
    const petHand = { part: 'body', x: 0, y: 0, z: 0 }; let petHandOn = false;
    const pivot = { x: 0, y: 0, vx: 0, vy: 0, ax: 0, ay: 0 };
    const voc = { on: false, kind: 'mew', t: 0, dur: 0, last: -1e9 };
    const reqRing = []; let reqN = 0;   // anim.debug.requests: the last 200 { t, kind, opts }
    const kindInfo = Object.create(null);   // name → { pack, ready }
    const readyOf = Object.create(null);    // pack kind name → ready (snapshot at create)

    // life-layer state
    const life = {
      breath: 0, blinkT: 1.5 + rand() * 3, blink: 0, blinkDur: 0.16, slowBlink: 0,
      sacT: 0.6, sacY: 0, sacP: 0, gazeY: 0, gazeP: 0, eyeY: 0, eyeP: 0,
      earT: [2, 3.1], earFlick: [0, 0], earFlickDir: [1, -1],
      whiskT: 2, whiskTw: 0, tipT: 2, tipFlick: 0, tipDir: 1,
      shiftT: 4, shiftX: 0, shiftRoll: 0, tiltT: 5, tilt: 0, tiltTarget: 0,
      idleLookT: 2, idleY: 0, idleP: 0, noiseSeed: seed % 997,
    };
    const ev = { footstep: { leg: '', x: 0, z: 0 }, land: { impact: 0 }, mouth: { kind: 'meow', dur: 0.72, peakAt: MOUTH_PEAK.meow, level: 1 }, purr: { on: false }, state: { from: '', to: '' }, breath: { phase: 'in', dur: 0, rate: 0 } };
    const LEGNAMES = ['FL', 'FR', 'HL', 'HR'];

    // smooth 1D value noise in [-1, 1] (local copy of MK.math.noise1 so it inlines; no boxed doubles)
    function nz(x, seedN) {
      const i = Math.floor(x), f = x - i, sd = seedN * 7919;
      let h = (i + sd) ^ 0x9e3779b9; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h ^= h >>> 16;
      let g = (i + 1 + sd) ^ 0x9e3779b9; g = Math.imul(g ^ (g >>> 16), 0x85ebca6b); g = Math.imul(g ^ (g >>> 13), 0xc2b2ae35); g ^= g >>> 16;
      const a = (h >>> 0) / 2147483648 - 1, b = (g >>> 0) / 2147483648 - 1, u = f * f * (3 - 2 * f);
      return a + (b - a) * u;
    }
    function emit(name, payload) {
      const ls = listeners[name];
      if (!ls) return;
      for (let i = 0; i < ls.length; i++) { try { ls[i](payload); } catch (e) { if (typeof console !== 'undefined') console.error('[Mochi] animator listener', e); } }
    }
    gait.onStep = (leg) => { const L = gait.legs[leg]; ev.footstep.leg = LEGNAMES[leg]; ev.footstep.x = L.pos[0]; ev.footstep.z = L.pos[2]; emit('footstep', ev.footstep); };

    function setState(s) {
      if (s === state) return;
      ev.state.from = state; ev.state.to = s; state = s;
      emit('state', ev.state);
    }

    // ---------------------------------------------------------------- posture targets
    function setNeutralStand(T, walking) {
      T[P.nfx] = DEF[P.nfx]; T[P.nfz] = DEF[P.nfz]; T[P.nhx] = DEF[P.nhx]; T[P.nhz] = DEF[P.nhz];
      T[P.metaF] = DEF[P.metaF]; T[P.metaH] = DEF[P.metaH];
      if (walking) {
        // walking: the track narrows, the withers drop 0.2-0.3 cm (elbows flex), neck reaches forward, tail up
        T[P.nfx] -= 0.25; T[P.nhx] -= 0.25; T[P.nfz] -= 0.15; T[P.nhz] += 0.2;
        T[P.hipY] = TUNE.walkHipY; T[P.eC] = DEF[P.eC] + TUNE.walkEC * D; T[P.e2] = DEF[P.e2] + TUNE.walkE2 * D; T[P.eN] = DEF[P.eN] + TUNE.walkEN * D; T[P.hP] = 0.1;
        T[P.eP] = DEF[P.eP] + TUNE.walkEP * D; T[P.scapP] = TUNE.walkScapP; T[P.scapS] = TUNE.walkScapS; T[P.metaF] = DEF[P.metaF] + TUNE.walkMetaFUp;
        T[P.tLift] = 1.0; T[P.tCurl] = 0.28;
      }
    }
    // collected stance while the body faces the viewer (U-turns, the arrival pivot, the dance): the fore paws stay
    // within 1 cm of the root in stage z, so they never project below the viewport bottom (review: A9b)
    // The body shifts back over the hind legs (hipZ) so the shoulders stay above the bunched fore paws: the turn then
    // pivots near the fore paws (fore paws barely displaced, the hind end steps around), which also keeps the short,
    // almost straight fore legs within reach while the root yaws.
    function collect(T, k) {
      if (k <= 0) return;
      const sh = 1.15 * k;
      T[P.hipZ] -= sh; T[P.nfz] -= 1.2 * k; T[P.nhz] -= sh - 0.5 * k; T[P.hipY] -= 0.12 * k; T[P.nhx] += 0.1 * k;
    }
    function collectK() { return 1 - sstep(45 * D, 70 * D, Math.abs(wrapA(R.yaw))); }
    function legTuck(T, i, w, x, y, z, m, d) {
      T[LEGW[i]] = w; T[LEGX[i]] = x; T[LEGY[i]] = y; T[LEGZ[i]] = z; T[LEGM[i]] = m; T[LEGD[i]] = d;
    }
    function sitTargets(T) {
      T[P.sitW] = 1; T[P.hipY] = SIT.rootY; T[P.hipZ] = 0;
      T[P.eP] = SIT.elev[0]; T[P.e1] = SIT.elev[1]; T[P.e2] = SIT.elev[2]; T[P.eC] = SIT.elev[3];
      T[P.hP] = RS.eH - SIT.elev[5]; T[P.eN] = SIT.elev[4] + T[P.hP] * 0.35;
      T[P.nfx] = Math.abs(SIT.fk[0]); T[P.nfz] = SIT.fk[2]; T[P.metaF] = SIT.metaF;
      T[P.nhx] = Math.abs(SIT.hk[0]); T[P.nhz] = SIT.hk[2]; T[P.metaH] = SIT.metaH;
      legTuck(T, 2, 1, Math.abs(SIT.hk[0]), SIT.hk[1], SIT.hk[2], SIT.metaH, 0);
      legTuck(T, 3, 1, -Math.abs(SIT.hk[0]), SIT.hk[1], SIT.hk[2], SIT.metaH, 0);
      T[P.tLift] = 0; T[P.tCurl] = 0; T[P.tWrap] = 0; T[P.pupil] = 0.62;
    }
    function baseTargets(T) {
      postureTargets(T, posture === 'walk' ? 'stand' : posture);
      if (!R.carried && !R.air && posture === 'stand') {
        const moving = Math.abs(R.speed) > 1;
        if (moving) setNeutralStand(T, true);
        if (!noCollect) collect(T, Math.max(collectK(), colUse));
      }
    }
    function postureTargets(T, name) {
      for (let i = 0; i < NP; i++) T[i] = DEF[i];
      setNeutralStand(T, false);
      T[P.hP] = 0.04;
      if (name === 'stand') {
        T[P.hipY] = TUNE.standHipY; T[P.tLift] = 0.7; T[P.tCurl] = 0.12;
        T[P.eP] = DEF[P.eP] + TUNE.standEP * D; T[P.scapP] = TUNE.scapP; T[P.scapS] = TUNE.scapS; T[P.metaF] = DEF[P.metaF] + TUNE.metaFUp;
      } else if (name === 'sit') {
        sitTargets(T);
      } else if (name === 'loaf') {
        // belly down, front paws tucked under the chest, hind legs folded, head up
        T[P.hipY] = -2.55; T[P.hipZ] = -0.2;
        T[P.eP] = 4 * D; T[P.e1] = 2 * D; T[P.e2] = 0; T[P.eC] = 3 * D; T[P.eN] = RS.eN - 12 * D; T[P.hP] = -0.05;
        legTuck(T, 0, 1, 1.1, 0.7, 1.4, -2.4, 1); legTuck(T, 1, 1, -1.1, 0.7, 1.4, -2.4, 1);
        legTuck(T, 2, 1, 2.1, 0.75, -2.7, 1.45, 0); legTuck(T, 3, 1, -2.1, 0.75, -2.7, 1.45, 0);
        T[P.tLift] = -0.45; T[P.tCurl] = 0; T[P.tWrap] = 1; T[P.lidU] = 0.18; T[P.whisk] = -0.2;
      } else if (name === 'sleep') {
        // curled crescent: lower, spine flexed sideways, head resting low and turned, tail over the paws
        T[P.hipY] = -2.85; T[P.hipZ] = -0.1; T[P.hipX] = -0.4;
        T[P.eP] = 2 * D; T[P.e1] = 0; T[P.e2] = -2 * D; T[P.eC] = -1 * D; T[P.eN] = RS.eN - 40 * D;
        T[P.bend] = 0.45; T[P.roll] = 0.06;
        legTuck(T, 0, 1, 1.2, 0.7, 1.6, -2.5, 1); legTuck(T, 1, 1, -0.9, 0.7, 1.6, -2.5, 1);
        legTuck(T, 2, 1, 2.2, 0.75, -2.8, 1.45, 0); legTuck(T, 3, 1, -1.8, 0.75, -2.4, 1.45, 0);
        T[P.hP] = 0.3; T[P.hY] = 0.3; T[P.hR] = 0.1;
        T[P.tLift] = -0.5; T[P.tWrap] = 1.25; T[P.tCurl] = 0;
        T[P.lidU] = 0.78; T[P.lidL] = 0.6; T[P.earBack] = 0.25; T[P.earOut] = 0.25; T[P.whisk] = -0.6; T[P.pupil] = 0.3;
      } else if (name === 'crouch') {
        // hunting crouch: belly ~1 cm off the floor, shoulder blades up, head low and forward, eyes locked, tail low
        T[P.hipY] = -1.6; T[P.hipZ] = -0.2;
        T[P.eP] = DEF[P.eP] - 6 * D; T[P.e1] = DEF[P.e1] - 5 * D; T[P.e2] = DEF[P.e2] - 6 * D; T[P.eC] = DEF[P.eC] - 12 * D; T[P.eN] = RS.eN - 30 * D;
        T[P.hP] = -0.1; T[P.scapLift] = 1;
        T[P.nfx] = DEF[P.nfx] + 0.1; T[P.nfz] = DEF[P.nfz] + 0.7; T[P.nhx] = DEF[P.nhx] + 0.3; T[P.nhz] = DEF[P.nhz] + 0.3;
        T[P.metaF] = DEF[P.metaF] + 0.25; T[P.metaH] = DEF[P.metaH] + 0.35;
        T[P.tLift] = -0.12; T[P.tCurl] = 0.05; T[P.pupil] = 0.95; T[P.whisk] = 0.85; T[P.earOut] = -0.1;
      }
    }

    // ---------------------------------------------------------------- tasks (actions)
    function finish(t, result) {
      if (!t || t.settled) return;
      t.settled = true;
      if (task === t) { task = null; taskLookOn = false; noCollect = false; }
      if (t.wd) dbgW.active = false;
      t.resolve(result);
    }
    function interruptCurrent() {
      restoreOmega();
      // repair2 core: a kind cut while it holds a paw on an override (groom, bat, knead, a pack's tuck) lets that paw go
      // by its weight only: the override's x/y/z/metapodial/digit targets hold where they are until the weight is ~0 or
      // the next kind takes the leg, so the paw blends straight to its gait spot instead of springing through the
      // defaults first (0.5-1 cm/frame forearm swings at the cut)
      if (task && task.kind !== 'sit') for (let i = 0; i < 4; i++) if (cur[LEGW[i]] > 0.05) relHold[i] = 1;
      if (task) finish(task, 'interrupted');
      if (pendingQueue) { const p = pendingQueue; pendingQueue = null; finish(p, 'interrupted'); }
    }
    function num(v, d) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }
    function logRequest(kind, o) {   // (per request, not per frame)
      const e = reqN < 200 ? (reqRing[reqN] = { t: 0, kind: '', opts: null }) : reqRing[reqN % 200];
      e.t = time; e.kind = kind; e.opts = o; reqN++;
    }
    // walking bounds: c.boundsOverride (M4 enter/exit off-screen) or the stage bounds
    function wMin() { return boundsOverride ? boundsOverride[0] : minX; }
    function wMax() { return boundsOverride ? boundsOverride[1] : maxX; }

    function request(action, o) {
      o = o || {};
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      const t = { kind: String(action), o, t: 0, phase: 0, pt: 0, resolve, settled: false, a: 0, b: 0, c: 0, n: 0, k: 0 };
      if (!KINDS[t.kind]) { resolve('interrupted'); return promise; }
      logRequest(t.kind, o);
      if (reduced) { const rk = KINDS[t.kind].flags.reduced; if (rk && KINDS[rk]) t.kind = rk; }
      // M2 AN5: a request while a hover hop is in the air lets the hop land first (≤ 0.35 s), then takes over
      if (task && task.inAir && R.air && t.kind !== 'pickup' && t.kind !== 'drop') {
        if (pendingQueue) finish(pendingQueue, 'interrupted');
        task.cut = true; pendingQueue = t; return promise;
      }
      if (task && KINDS[t.kind] !== CORE[t.kind]) cutSmoothT = CUT_SMOOTH;   // INTEG M4: a kind cut mid-way by a PACK kind: its
      // first swings' landing spots move smoothly (M2 core kinds keep their M2 behaviour, cut or not)
      interruptCurrent();
      if (R.carried && t.kind !== 'pickup' && t.kind !== 'drop') {
        // a request while carried: let go first, then run the action once landed
        startDrop();
        pendingQueue = t; return promise;
      }
      if (R.air && !KINDS[t.kind].flags.inAirOk) { pendingQueue = t; return promise; }
      begin(t);
      return promise;
    }
    // INTEG M4: after a request cuts a running kind, swing landing spots move ≤ 0.35 cm/frame for CUT_SMOOTH s (gait.js
    // body.smoothLand): the new kind's yaw rate otherwise jumps the extrapolated spot and a late-swing paw teleports
    const CUT_SMOOTH = 0.5; let cutSmoothT = 0;
    function begin(t) {
      task = t;
      if (KINDS[t.kind] !== CORE[t.kind]) packTouch = true;
      else if (posture === 'sit' && cur[P.sitW] > 0.95 && drop === 0 && !R.air && !R.carried) packTouch = false;
      t.t = 0; t.phase = 0; t.pt = 0;
      const init = KINDS[t.kind].init;
      if (init) init(t);
      // repair2 core: an M2 hover kind (it assumes the home sit) requested from a loaf, a curl, a stretch, a stand or
      // off the home facing first turns back and sits (planted steps), then plays from the sit: no 2-3 cm limb pops.
      // An M2 run always starts it from the settled home sit, so it never takes this path (bit-identical).
      if (CORE_HOVER[t.kind] && !R.air && !R.carried && (posture !== 'sit' || cur[P.sitW] < 0.9 || Math.abs(wrapA(R.yaw)) >= 0.05)) {
        t.preSit = { ph: Math.abs(wrapA(R.yaw)) > 0.25 ? 'face' : 'sit', pt: 0, sub: null };
      }
    }

    // walking controller shared by walkTo / enter / exit
    function locomote(t, dt, tx, gname, faceAfter) {
      // phases: 0 turn toward target, 1 walk, 2 stop + settle, 3 turn to face the viewer, 4 done
      const dx = tx - R.x;
      const dir = dx >= 0 ? 1 : -1;
      const wantYaw = dir * PI / 2;
      const vMax = num(t.o.speed, gname === 'trot' ? 25 : 12.5);
      if (t.phase === 0) {
        if (Math.abs(dx) < 0.3) { t.phase = 2; t.pt = 0; }
        else if (Math.abs(dx) < 1.2) { t.phase = 1; t.pt = 0; }   // tiny correction: shuffle sideways, no turn
        else {
          turnToward(wantYaw, dt, 3.0);
          // start moving once roughly aligned
          if (Math.abs(wrapA(wantYaw - R.yaw)) < 0.6) { t.phase = 1; t.pt = 0; }
        }
      }
      if (t.phase === 1) {
        const dist = Math.abs(dx);
        const small = dist < 1.2 && Math.abs(wrapA(wantYaw - R.yaw)) > 0.6;
        if (!small) turnToward(wantYaw, dt, 2.1);
        const decel = gname === 'trot' ? 45 : 30, acc = gname === 'trot' ? 45 : 30;
        // stopping curve to the exact target, with a final creep (≤ 3 cm/s) so the arrival error stays ≤ 0.3 cm
        const vStop = Math.max(Math.min(3, dist * 4), Math.sqrt(2 * decel * 0.8 * Math.max(0, dist - 0.1)));
        const along = small ? 1 : Math.max(0, Math.cos(wrapA(wantYaw - R.yaw)));
        const want = Math.min(vMax, vStop) * along;
        const sp = Math.abs(R.speed);
        const ns = want > sp ? Math.min(want, sp + acc * dt) : Math.max(want, sp - decel * 1.5 * dt);
        R.speed = ns;
        if (small) { R.speed = 0; R.x += clamp(dx, -3 * dt, 3 * dt); }
        if (dist < 0.06 || (dx * dir < 0 && !small)) { R.speed = 0; t.phase = 2; t.pt = 0; }
        gbody.gait = gname;
      }
      if (t.phase === 2) {
        R.speed = 0;
        if (faceAfter) { colSet = 1; gbody.quick = true; }   // gather the paws under the body before pivoting
        if (t.pt > 0.15 && !gait.active) {
          if (faceAfter) { t.phase = 3; t.pt = 0; } else { t.phase = 4; }
        }
      }
      if (t.phase === 3) {
        colSet = 1; gbody.quick = true;
        turnToward(0, dt, 2.5);
        if (Math.abs(wrapA(R.yaw)) < 0.03 && !gait.active && t.pt > 0.2) t.phase = 4;
      }
      return t.phase === 4;
    }
    // turn through the shorter arc that never wraps (yaw targets in [-π/2, π/2] → always via facing the viewer)
    function turnLinear(yaw, dt, maxRate, gain) {
      const d = yaw - R.yaw;
      const want = clamp(d * (gain || 5), -maxRate, maxRate);
      R.yawRate += (want - R.yawRate) * Math.min(1, dt * 10);
    }
    function turnToward(yaw, dt, maxRate) {
      const d = wrapA(yaw - R.yaw);
      // ease in/out: rate proportional to remaining angle, capped
      const want = clamp(d * 5, -maxRate, maxRate);
      R.yawRate += (want - R.yawRate) * Math.min(1, dt * 10);
    }

    // ---------------------------------------------------------------- path walking (walkPath / wander)
    // t.wd: { pts:[x], acts:['turn'|'pause'|'pauseTurn'|'end'], pauses:{index→{kind,dur}}, seg, ph, pt, dir, vC, ... }
    const evW = { phase: '', t: 0 };
    const dbgW = { active: false, phase: '', t: 0, homeX: 0, points: [], homeT: -1, eta: 0, template: '' };
    function wPhase(t, w, ph) {
      if (w.ph === ph) return;
      w.ph = ph; w.pt = 0; w.ut = 0; w.np = 1;
      if (t.kind === 'wander') { const ep = ph === 'walk' ? (w.ret ? 'return' : 'out') : ph === 'uturn' ? 'turn' : ph; evW.phase = ep; evW.t = t.t; dbgW.phase = ep; emit('wander', evW); }
    }
    function remainingPath(w) {
      let d = 0, x = R.x, turns = 0, pause = 0;
      for (let i = w.seg; i < w.pts.length; i++) {
        d += Math.abs(w.pts[i] - x) / (w.sf ? w.sf[i] || 1 : 1); x = w.pts[i];
        if (w.acts[i] === 'turn' || w.acts[i] === 'pauseTurn') turns++;
        if (w.pz[i] && !w.pzDone[i]) pause += w.pz[i].dur;
      }
      return { d, turns, pause };
    }
    // closed-loop speed: what cruise speed brings the kitten home at the budget, given what is left
    function retime(t, w) {
      if (!w.loop) return;
      const rem = remainingPath(w);
      const tLeft = w.budget - 0.08 - t.t;   // (aim a touch early: the arrival creep-in adds ~0.1 s)
      let avail = tLeft - rem.turns * (WT.uturn + WT.legOver) - rem.pause - WT.slack * 0.6;
      if (avail < 0.5) avail = 0.5;
      let v = rem.d / (WT.eff * avail);
      if (v > 11 && rem.pause > 0) {   // M2: running late -> shorten the pending pause(s) first (keep >= 0.35 s)
        let need = rem.d / (WT.eff * 11) - avail;
        for (let i = w.seg; i < w.pts.length && need > 0; i++) { const pz = w.pz[i]; if (pz && !w.pzDone[i] && pz.dur > 0.35) { const cut = Math.min(need, pz.dur - 0.35); pz.dur -= cut; need -= cut; avail += cut; } }
        v = rem.d / (WT.eff * avail);
      }
      if (v > 16 && rem.pause > 0) {   // late: drop the pending pause
        for (let i = w.seg; i < w.pts.length; i++) if (w.pz[i] && !w.pzDone[i]) { w.pzDone[i] = 1; if (w.acts[i] === 'pause') w.acts[i] = 'pass'; else if (w.acts[i] === 'pauseTurn') w.acts[i] = 'turn'; }
        avail += rem.pause; v = rem.d / (WT.eff * avail);
      }
      const last = w.seg >= w.pts.length - 1;
      const late = last && rem.d / 16 > tLeft + 0.8;
      const vMin = w.plan && w.plan.template === 'C' ? 5 : 6;   // M2: early -> walk slower rather than stand longer
      // early: lengthen the pending pause(s) (≤ 2.2 s each) or add a sniff at the next waypoint — never in the last 2.5 s
      let early = avail - rem.d / (WT.eff * vMin);
      if (early > 0.3 && tLeft > 2.5 + rem.d / (WT.eff * vMin)) {
        for (let i = w.seg; i < w.pts.length && early > 0.05; i++) {
          const pz = w.pz[i];
          if (pz && !w.pzDone[i] && pz.dur < 1.0) { const add = Math.min(early, (pz.kind === 'sniff' ? 1.1 : 0.75) - pz.dur); if (add > 0) { pz.dur += add; early -= add; } }
        }
        if (early > 0.6 && !last && !w.pz[w.seg] && (w.acts[w.seg] === 'turn' || w.acts[w.seg] === 'pass')) {
          w.pz[w.seg] = { kind: 'sniff', dur: Math.min(1.1, early) }; w.acts[w.seg] = w.acts[w.seg] === 'turn' ? 'pauseTurn' : 'pause';
        }
        v = vMin;
      }
      w.late = late && !w.rehome; w.vC = clamp(v, vMin, w.late ? 25 : 16);
      dbgW.eta = t.t + rem.d / Math.max(1, w.vC * WT.eff) + rem.turns * WT.uturn + rem.pause;
    }
    // insert a U-turn waypoint before the current segment (re-plan after setHome/setBounds)
    function insertTurn(w, x) {
      const k = w.seg;
      w.pts.splice(k, 0, clamp(x, wMin(), wMax())); w.acts.splice(k, 0, 'turn'); w.pz.splice(k, 0, undefined);
      const pd = new Uint8Array(w.pts.length + 1); for (let i = 0; i < w.pzDone.length && i < pd.length; i++) pd[i < k ? i : i + 1] = w.pzDone[i]; w.pzDone = pd;
      if (w.sf) w.sf.splice(k, 0, w.sf[k] || 1);
      w.ret = false; w.rehome = true;
    }
    function pathStep(t, w, dt, T) {
      posture = 'stand';
      const tgtX = w.pts[w.seg], act = w.acts[w.seg];
      if (w.ph === 'walk') {
        w.tw += dt;
        const dx = tgtX - R.x, dist = dx * w.dir;
        const wob = 0.035 * Math.sin(2 * PI * (w.tw / 2.7 + w.phs[2]));     // tiny heading wobble (±2°)
        turnLinear(w.dir * (PI / 2) + wob, dt, 2.1, 4);
        const ph = w.phs;
        // speed rhythm ±20-30 % around the cruise; a walk never pushes past ~16.5 cm/s (the walk→trot change is only for a late catch-up)
        let vn = Math.min(w.late ? 26 : 16.5, w.vC * (w.sf ? w.sf[w.seg] || 1 : 1) * (1 + 0.2 * Math.sin(2 * PI * (w.tw / 2.2 + ph[0])) + 0.09 * Math.sin(2 * PI * (w.tw / 1.3 + ph[1]))));
        if (w.loop && act === 'end' && dist > 1.5) {
          // M2 AN7: closed-loop arrival — the last leg's speed is set every frame so the paws stop at the budget
          // (deceleration ≈ v/2a + the creep-in; a gentle rhythm stays on top)
          const tLeft = w.budget - t.t - 0.33, vNeed = (dist - 0.4) / Math.max(0.25, tLeft) / WT.eff;
          const vLoop = clamp(vNeed, 4.5, 26) * (1 + 0.08 * Math.sin(2 * PI * (w.tw / 1.7 + ph[0])));
          w.vL = w.vL == null ? vLoop : w.vL + (vLoop - w.vL) * Math.min(1, dt * 3);
          vn = Math.min(vNeed > 16.5 && !w.rehome ? 26 : 16.5, w.vL); w.late = vNeed > 16.5 && !w.rehome;
        }
        const turnNext = act === 'turn' || act === 'pauseTurn' && w.pzDone[w.seg];
        const vEnd = turnNext ? 3.5 : act === 'pass' ? vn : 0;
        const aDec = 22;
        const vStop = act === 'end'
          ? Math.max(Math.min(3, Math.max(0, dist) * 5), Math.sqrt(2 * aDec * 0.8 * Math.max(0, dist - 0.1)))
          : Math.max(act === 'pause' || act === 'pauseTurn' ? Math.min(2.5, Math.max(0, dist) * 5) : 0, Math.sqrt(vEnd * vEnd + 2 * aDec * Math.max(0, dist - (turnNext ? 1.0 : 0.1))));
        const along = Math.max(0.3, Math.cos(w.dir * (PI / 2) - R.yaw));
        let want = Math.min(vn, vStop) * along;
        // starting from a standstill (after a pause): first lift a paw, then let the body move off
        const GLs = gait.legs, allPl = GLs[0].planted && GLs[1].planted && GLs[2].planted && GLs[3].planted;
        w.np = allPl ? (w.np || 0) + dt : 0;
        if (w.np > 0.2 && R.speed < 2) want = Math.min(want, 0.7);   // (M2: > the gait's 0.5 cm/s "moving" threshold, else the restart stalled ~0.8 s)
        const sp = R.speed;
        R.speed = want > sp ? Math.min(want, sp + 30 * dt) : Math.max(want, sp - 40 * dt);
        // walk ↔ trot with hysteresis (19 / 16 cm/s)
        if (R.speed > 19) w.trot = true; else if (R.speed < 16) w.trot = false;
        gbody.gait = w.trot && !reduced ? 'trot' : 'walk';
        if ((act === 'end' && dist < 4) || (turnNext && dist < 4)) colSet = 1;   // paws come together under the body before turns/arrival
        // gaze leads the path (a point on the floor ~25 cm ahead), now and then a glance at the viewer
        taskLookOn = true; taskLook[0] = R.x + w.dir * 25; taskLook[1] = 1.5; taskLook[2] = 0;
        if (w.glance > 0) { w.glance -= dt; taskLook[0] = R.x + w.dir * 6; taskLook[1] = 8; taskLook[2] = 60; }
        else if (w.ret && !w.glanced && w.tw > 0.8 && dist > 12) { w.glanced = true; w.glance = 0.7; }
        if (turnNext && dist < 1.0) { w.ndir = -w.dir; wPhase(t, w, 'uturn'); }
        else if (act === 'pass' && dist < 0.3) { w.seg++; retime(t, w); }
        else if ((act === 'pause' || act === 'pauseTurn') && !w.pzDone[w.seg] && ((dist < 0.15 && R.speed < 0.7) || dist < -0.2)) { wPhase(t, w, 'pause'); }
        else if (act === 'pause' && w.pzDone[w.seg] && dist < 0.3) { w.seg++; retime(t, w); }
        else if (act === 'end' && dist < -0.6 && w.loop) {
          // M2 AN7: the home moved behind the kitten (setHome during the walk home, window resize): stop, U-turn, walk back
          insertTurn(w, R.x + w.dir * 0.6);
        }
        else if (act === 'end' && ((dist < 0.06 && R.speed < 0.8) || (dist < 0.3 && R.speed < 0.3) || dist < -0.1)) {
          R.speed = 0;
          if (w.homeT < 0) { w.homeT = t.t; dbgW.homeT = t.t; }
          return true;
        }
      } else if (w.ph === 'uturn') {
        // slow, eyes → head → chest swing through facing the viewer, hips follow (stepping; collected stance)
        const goal = w.ndir * (PI / 2);
        w.ut = (w.ut || 0) + dt;
        const vT = R.speed > 1 || w.ut > 0.3 ? 3.5 : 3.5 * sstep(0.08, 0.3, w.ut);   // from a standstill: first lift a paw, then move
        R.speed += (vT - R.speed) * Math.min(1, dt * 6);
        colSet = 1; gbody.quick = true;
        turnLinear(goal, dt, 3.3, 5.0);
        taskLookOn = true;
        const prog = 1 - Math.abs(goal - R.yaw) / PI;
        taskLook[0] = R.x + w.ndir * 12 * sstep(0.45, 0.9, prog); taskLook[1] = 7; taskLook[2] = 40 * (1 - sstep(0.55, 0.95, prog)) + 2;
        if (Math.abs(goal - R.yaw) < 0.12) {
          w.dir = w.ndir; w.seg++; w.ret = w.seg >= w.pts.length - 1 || w.ret; w.tw = 0; w.glanced = true;
          wPhase(t, w, 'walk'); retime(t, w);
        }
      } else if (w.ph === 'pause') {
        const pz = w.pz[w.seg];
        // M2 (D1): a sniff creeps on slowly (nose down, ~1.6 cm/s) instead of standing still; a look-around stands
        const room = w.dir > 0 ? wMax() - R.x : R.x - wMin();
        const vCreep = pz.kind === 'sniff' && room > 3 ? 1.6 * sstep(0.1, 0.35, w.pt) * (1 - sstep(pz.dur - 0.25, pz.dur, w.pt)) : 0;
        R.speed = R.speed > vCreep ? Math.max(vCreep, R.speed - 30 * dt) : Math.min(vCreep, R.speed + 8 * dt);
        if (pz.kind === 'sniff') sniffTargets(T, w.pt, pz.dur);
        else lookAroundTargets(T, w.pt, pz.dur, w.dir);
        if (w.pt >= pz.dur) {
          w.pzDone[w.seg] = 1;
          if (w.acts[w.seg] === 'pauseTurn') { w.ndir = -w.dir; wPhase(t, w, 'uturn'); }
          else { w.seg++; w.tw = 0; wPhase(t, w, 'walk'); retime(t, w); }
        }
      }
      return false;
    }
    function sniffTargets(T, u, dur) {
      // head down until the nose is ~1 cm above the floor, whiskers forward, tail lowered; a short sniffing nod
      const e = env(u, 0, 0.3, dur - 0.3, dur);
      T[P.eN] -= 38 * D * e; T[P.hP] += 0.55 * e + 0.05 * Math.sin(u * 2 * PI * 4.5) * e; T[P.eC] -= 6 * D * e;
      T[P.whisk] = 0.9 * e; T[P.tLift] = 1.0 - 0.6 * e; T[P.earOut] = -0.15 * e; T[P.hipY] -= 0.1 * e;
      taskLookOn = false;
    }
    function lookAroundTargets(T, u, dur, dir) {
      // two head turns (~45°), one of them toward the viewer, with holds
      const a1 = env(u, 0.05, 0.35, dur * 0.45, dur * 0.45 + 0.3), a2 = env(u, dur * 0.5, dur * 0.5 + 0.3, dur - 0.3, dur);
      const toViewer = -dir * 0.95;   // body yaw ±90°: the viewer is on the kitten's right/left
      T[P.hY] += 0.7 * dir * a1 + toViewer * a2; T[P.hP] -= 0.12 * (a1 + a2); T[P.earOut] -= 0.1 * (a1 + a2);
      taskLookOn = false;
    }
    function startPath(t, pts, acts, pz, opts) {
      const w = {
        pts: pts.slice(), acts: acts.slice(), pz: pz, pzDone: new Uint8Array(pts.length + 1), seg: 0, ph: '', pt: 0, tw: 0,
        dir: 1, ndir: 1, vC: opts.v, loop: !!opts.loop, budget: opts.budget || 1e9, homeT: -1, ret: false, glance: 0, glanced: false,
        trot: false, phs: opts.phs || [0.1, 0.6, 0.3, 0.8], plan: opts.plan || null, sf: opts.spd && opts.spd.length ? opts.spd.slice() : null,
      };
      t.wd = w;
      return w;
    }
    function beginWalk(t, w) {
      w.dir = w.pts[w.seg] >= R.x ? 1 : -1; w.tw = 0;
      wPhase(t, w, 'walk'); retime(t, w);
    }

    function startDrop() {
      if (!R.carried) return;
      R.carried = false; R.air = true; R.airT = 0;
      R.vx = R.grabVX * 0.5; R.vy = Math.max(-50, Math.min(80, R.grabVY * 0.5));
      setState('fall');
    }

    // Each kind: init(t), step(t, dt, T) → true when finished.  T = target param array (already posture-filled).
    const KINDS = {
      sit: {
        init(t) { t.phase = posture !== 'sit' && posture !== 'loaf' && posture !== 'sleep' && !R.air && cur[P.sitW] < 0.5 ? 0 : 1; },
        step(t, dt, T) {
          if (t.phase === 0) {
            // fore paws gather under the chest and the hind paws step forward (planted stepping, no slide) before
            // the haunches drop; the weight goes back a touch
            posture = 'stand';
            // (the hind paws come forward with the sit itself: the haunch override places them with a small arc)
            T[P.nfx] = Math.abs(SIT.fk[0]); T[P.nfz] = SIT.fk[2];
            // the neutral is only where the next steps land (not a visible pose param): set it outright so the
            // gathering steps go straight to the sit's paw spots
            cur[P.nfx] = T[P.nfx]; cur[P.nfz] = T[P.nfz]; vel[P.nfx] = vel[P.nfz] = 0;
            T[P.hipZ] -= 0.3; T[P.eP] += 4 * D;
            gbody.quick = true; gbody.precise = t.t < 0.7; colSet = 1;   // precise placement only for the first gathering steps (A2 time)
            const GL = gait.legs;
            let fe = 0;
            for (let i = 0; i < 2; i++) { toBody(v3, GL[i].out[0], GL[i].out[2]); fe = Math.max(fe, Math.hypot(v3[0] - (i ? -1 : 1) * Math.abs(SIT.fk[0]), v3[2] - SIT.fk[2])); }
            if ((t.t > 0.12 && GL[0].planted && GL[1].planted && fe < 0.07 && Math.abs(cur[P.nfz] - SIT.fk[2]) < 0.05 && GL[2].planted && GL[3].planted) || (t.t > (t.o.fast ? 0.5 : 0.95) && GL[0].planted && GL[1].planted) || t.t > (t.o.fast ? 0.85 : 1.3)) { t.phase = 1; t.pt = 0; }
            return false;
          }
          posture = 'sit';
          // haunches drop a little quicker than the generic posture springs (0.5-0.8 s sit-down), then settle
          // G4: a planted paw left <= 0.06 cm off its sit spot by the gather creeps onto it at 0.1 cm/s while the
          // weight goes onto the haunches (<= 0.016 css px per frame at the page framing: invisible)
          if (cur[P.sitW] > 0.3) {
            // ... and a facing left within 2 deg of the viewer by the closing turn eases onto it at 1 deg/s
            if (Math.abs(R.yaw) < 0.035 && Math.abs(R.yawRate) < 0.05) R.yaw -= Math.sign(R.yaw) * Math.min(Math.abs(R.yaw), dt * 0.0175);
            const c = Math.cos(R.yaw), s = Math.sin(R.yaw);
            for (let i = 0; i < 4; i++) {
              const L = gait.legs[i]; if (!L.planted) continue;
              const K = i < 2 ? SIT.fk : SIT.hk, bx = (i % 2 ? -1 : 1) * Math.abs(K[0]), bz = K[2];
              const ex = R.x + c * bx + s * bz - L.pos[0], ez = R.z - s * bx + c * bz - L.pos[2], e = Math.hypot(ex, ez);
              if (e > 1e-4 && e < (packTouch ? 0.25 : 0.06)) {   // repair2 core: after a pack kind up to 0.25 cm (2.5 s)
                 const k = Math.min(1, dt * 0.1 / e); L.pos[0] += ex * k; L.pos[2] += ez * k; L.out[0] = L.pos[0]; L.out[2] = L.pos[2]; }
            }
          }
          omg[P.hipY] = omg[P.sitW] = omg[P.eP] = omg[P.e1] = 9.3;
          const ok = (t.pt > 0.5 && Math.abs(cur[P.hipY] - SIT.rootY) < 0.1 && Math.abs(cur[P.sitW] - 1) < 0.05) || t.pt > 1.6;
          if (ok) restoreOmega();
          return ok;
        },
      },
      stand: { step(t) { posture = 'stand'; return t.t > 0.85 && !gait.active; } },
      loaf: { step(t) { posture = 'loaf'; return t.t > 1.5; } },
      sleep: {
        step(t, dt, T) {
          if (t.phase === 0) { posture = 'loaf'; if (t.t > (cur[P.hipY] < -2.0 ? 0.6 : 1.6)) { t.phase = 1; t.pt = 0; } }
          if (t.phase === 1) {
            posture = 'loaf';
            T[P.lidU] = 0.3 + 0.35 * sstep(0, 2, t.pt); // eyes get heavy
            T[P.hP] = 0.15 * sstep(0, 2, t.pt); if (t.pt > 2.0) { t.phase = 2; t.pt = 0; }
          }
          if (t.phase === 2) { posture = 'sleep'; return t.pt > 1.4; }
          return false;
        },
      },
      wake: {
        init(t) { t.a = posture === 'sleep' ? 1 : 0; },
        step(t, dt, T) {
          if (posture === 'sleep') posture = 'loaf';
          T[P.lidU] = t.t < 0.5 ? 0.6 : 0.06; // eyes open, a long blink, then clear
          if (t.t > 0.65 && t.t < 0.8) T[P.lidU] = 0.76;
          T[P.earOut] = -0.1; T[P.hP] = -0.05;
          return t.t > 1.2;
        },
      },
      // ------------------------------------------------------------ hover actions (DESIGN §2.3): each starts with
      // the 0.3 s perk lead-in (a click during it simply continues as the wander's perk), starts and ends in the
      // home sit at the start x (± 0.5 cm), yaw 0, and stays inside the stage box.
      slowBlink: {
        init(t) { hoverInit(t); },
        step(t, dt, T) {
          if (hoverLead(t, T)) return false;
          const u = t.t - 0.3;
          life.slowBlink = Math.max(life.slowBlink, env(u, 0, 0.5, 0.9, 1.45));
          const lean = env(u, -0.1, 0.45, 1.0, 1.5);
          T[P.earOut] -= 0.1; T[P.hP] += 0.5 * lean; T[P.eN] -= 32 * D * lean; T[P.hipZ] += 0.4 * lean; T[P.eC] += 5 * D * lean; T[P.hR] += 0.12 * lean * (t.sd || (t.sd = t.r() < 0.5 ? 1 : -1));   // M2: chin dips ~0.7 cm
          return hoverEnd(t, u > 1.5);
        },
      },
      headTilt: {
        init(t) { hoverInit(t); t.a = t.r() < 0.5 ? 1 : -1; t.b = 0.55 + 0.35 * t.r(); t.c = t.r() < 0.4 ? 1 : 0; t.n = 0.52 + 0.12 * t.r(); },
        step(t, dt, T) {
          if (hoverLead(t, T)) return false;
          const u = t.t - 0.3, hold = t.b, k1 = env(u, 0, 0.3, 0.3 + hold, 0.65 + hold);
          const k2 = t.c ? env(u, 0.6 + hold, 0.85 + hold, 1.2 + hold, 1.5 + hold) : 0;
          const end = t.c ? 1.5 + hold : 0.65 + hold;
          T[P.hR] += t.a * t.n * k1 - t.a * t.n * 0.9 * k2; T[P.hP] -= 0.06 * (k1 + k2);
          const lean = Math.max(k1, k2);   // curious lean toward the pointer: chest forward, neck up
          T[P.hipZ] += 0.45 * lean; T[P.eN] += 8 * D * lean; T[P.eC] += 4 * D * lean; T[P.hY] += t.a * 0.12 * k1 - t.a * 0.1 * k2;
          T[P.earOut] -= 0.25 * (k1 + k2); T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.18 * Math.max(k1, k2)); T[P.whisk] = 0.4 * Math.max(k1, k2);
          hoverLook(t);
          life.slowBlink = Math.max(life.slowBlink, env(u, end, end + 0.4, end + 0.6, end + 1.0));
          return hoverEnd(t, u > end + 0.85);
        },
      },
      pawLifts: {
        // happy bouncy alternating fore-paw lifts from the sit (wrist folded), chest bob, head bob lagging, tail quiver
        init(t) { hoverInit(t); t.n = 4 + Math.floor(t.r() * 2); t.a = 2.6 + 0.5 * t.r(); t.b = t.r() < 0.5 ? 0 : 0.5; },
        step(t, dt, T) {
          if (hoverLead(t, T)) return false;
          const u = t.t - 0.3, dur = t.n / t.a, on = env(u, 0, 0.12, dur, dur + 0.2);
          for (let i = 0; i < 2; i++) {
            const ph = u * t.a * 0.5 + i * 0.5 + t.b;
            const s = Math.sin(2 * PI * ph), lift = Math.pow(Math.max(0, s), 1.3) * (1.75 + 0.2 * Math.sin(ph * 2.3)) * on;
            omg[LEGY[i]] = omg[LEGX[i]] = omg[LEGZ[i]] = 16;   // follow the bounce (restored by the closing sit)
            // M2: the lifted paw goes up AND out to the side (clears the chest outline at page size)
            T[LEGW[i]] = on; T[LEGX[i]] = (i ? -1 : 1) * (Math.abs(SIT.fk[0]) + 0.35 * lift); T[LEGY[i]] = RS.pawY + lift; T[LEGZ[i]] = SIT.fk[2] + 0.1 * lift;
            T[LEGM[i]] = SIT.metaF - 1.1 * lift; T[LEGD[i]] = 0;
          }
          const bob = Math.abs(Math.sin(2 * PI * u * t.a * 0.5)) * on;
          T[P.hipY] -= 0.3 * bob; T[P.eC] += 3 * D * bob; T[P.roll] += 0.05 * Math.sin(2 * PI * u * t.a * 0.5) * on; T[P.hP] += 0.04 * Math.sin(2 * PI * (u * t.a * 0.5 - 0.08)) * on;
          T[P.tTip] += 0.6 * Math.sin(u * 2 * PI * 6) * on; T[P.earOut] -= 0.15 * on; T[P.pupil] = Math.max(T[P.pupil], 0.75 * on);
          hoverLook(t);
          return hoverEnd(t, u > dur + 0.35);
        },
      },
      knead: {
        init(t) { hoverInit(t); t.a = 1.25 + 0.2 * t.r(); t.b = 1.9 + 0.7 * t.r(); },
        step(t, dt, T) {
          if (posture === 'sleep' || posture === 'stand') posture = 'sit';
          if (hoverLead(t, T)) return false;
          const u = t.t - 0.3, on = env(u, 0, 0.25, t.b, t.b + 0.3);
          kneadTargets(T, u * t.a / 1.7, on); omg[LEGY[0]] = omg[LEGY[1]] = omg[LEGZ[0]] = omg[LEGZ[1]] = 18; omg[P.hipX] = omg[P.roll] = 14;
          T[P.lidU] = Math.max(T[P.lidU], 0.45 * on); T[P.earOut] += 0.15 * on; T[P.roll] += 0.09 * Math.sin(2 * PI * u * t.a) * on;
          T[P.hipX] += 0.5 * Math.sin(2 * PI * u * t.a) * on; T[P.hipY] += 0.35 * on;   // M2: rises a little off the haunches, rocks onto each press
          return hoverEnd(t, u > t.b + 0.35);
        },
      },
      bat: {
        // weight onto three legs, one fore paw swipes toward the cursor 2-4 times (toes spread), then back to the sit
        init(t) {
          hoverInit(t);
          const lx = t.o.look ? num(t.o.look[0], R.x) : num(t.o.x, R.x + 5), ly = t.o.look ? num(t.o.look[1], 10) : num(t.o.y, 10);
          t.a = lx >= R.x ? 0 : 1;   // facing the viewer the kitten's left paw (FL) is on stage +x
          t.b = clamp((ly - 6) / 10, -0.3, 1); t.n = reduced ? 1 : 2 + Math.floor(t.r() * 2); t.c = 0.3 + 0.04 * t.r();
        },
        step(t, dt, T) {
          if (hoverLead(t, T)) return false;
          // M2 AN4: lock-on, then up onto the haunches leaning toward the cursor side; the paw cocks by the cheek and
          // strikes OUT and UP past the head outline (fast, ~0.1 s), recoils; 2-3 irregular strikes; back down
          const u = t.t - 0.3, leg = t.a, sg = leg === 0 ? 1 : -1, per = t.c * (reduced ? 1.6 : 1), dur = 0.5 + t.n * per + 0.08;
          const up = env(u, 0, 0.3, dur - 0.1, dur + 0.25);
          const k = Math.max(0, u - 0.5), j = Math.min(t.n - 1, Math.floor(k / per)), ph = k / per - j, active = k < t.n * per ? 1 : 0;
          const ps = (j ? 0.3 : 0.16) + 0.08 * ((j * 0.618 + t.b) % 1);   // irregular strike onset inside each period
          const sw = active * (ph < ps ? 0 : ph < ps + 0.28 ? sstep(ps, ps + 0.28, ph) : 1 - sstep(ps + 0.36, 0.99, ph));
          const lockOn = env(u, -0.3, 0.05, 0.3, 0.45);   // the crouched lock-on before rising
          const bx = sg * 2.7, by = 4.6 + 0.3 * t.b, bz = 2.4;
          const sx = sg * (5.0 + 0.3 * t.b), sy = 8.9 + 0.5 * t.b, sz = 2.2;
          const om = sw > 0.02 && ph < ps + 0.2 ? 40 : 22;
          omg[LEGX[leg]] = omg[LEGY[leg]] = omg[LEGZ[leg]] = omg[LEGM[leg]] = om;   // a snappy strike (restored by hoverEnd's sit)
          const pull = active * bump(ps - 0.12, ps + 0.02, ph);   // anticipation: the paw draws in a touch before each strike
          T[LEGW[leg]] = up; T[LEGX[leg]] = bx + (sx - bx) * sw - sg * 0.6 * pull; T[LEGY[leg]] = by + (sy - by) * sw - 0.4 * pull; T[LEGZ[leg]] = bz + (sz - bz) * sw;
          T[LEGM[leg]] = -0.4 + 1.5 * sw; T[LEGD[leg]] = 0; T[P.spread] = up * (0.4 + 0.6 * sw);
          const rise = sstep(0.15, 0.4, u) * (1 - sstep(dur - 0.4, dur + 0.02, u));   // the body settles before the paws come down
          T[P.e1] += 26 * D * rise; T[P.e2] += 26 * D * rise; T[P.eC] += (12 * rise + 4 * sw) * D; T[P.hipY] += 1.7 * rise; T[P.hipX] += sg * 0.9 * rise;
          T[P.roll] -= sg * 0.1 * rise; T[P.chestRoll] += sg * 0.12 * rise;
          T[P.eC] -= 8 * D * lockOn; T[P.eN] -= 8 * D * lockOn; T[P.hipZ] -= 0.15 * lockOn;
          T[P.scapLift] = -1.4 * up;   // shoulder blade swings up so the paw can reach face height
          // up on the haunches the other fore paw leaves the floor too and tucks against the chest (a kitten rearing to bat)
          const o = 1 - leg, tk = Math.max(sstep(0, 0.25, rise), up * 0.999 * (u < 0.5 ? sstep(0.05, 0.3, u) : 0));
          T[LEGW[o]] = tk; T[LEGX[o]] = -sg * 1.15; T[LEGY[o]] = 3.6 + 0.4 * rise; T[LEGZ[o]] = 1.9; T[LEGM[o]] = -1.6; T[LEGD[o]] = 1;
          T[P.pupil] = Math.max(T[P.pupil], 0.9 * Math.max(up, lockOn)); T[P.earOut] -= 0.3 * Math.max(up, lockOn); T[P.whisk] = 0.8 * Math.max(up, lockOn);
          hoverLook(t);
          return hoverEnd(t, u > dur + 0.22);
        },
      },
      groom: {
        // paw to the mouth (target in the HEAD frame), 3-5 licks, 1-2 wipes over the cheek/ear, paw back down
        init(t) { hoverInit(t); t.n = 3 + Math.floor(t.r() * 2); t.a = t.r() < 0.5 ? 0 : 1; t.c = 1 + (t.r() < 0.3 && t.n === 3 ? 1 : 0); },
        step(t, dt, T) {
          posture = 'sit';
          if (hoverLead(t, T)) return false;
          const u = t.t - 0.3, leg = t.a, sgn = leg === 0 ? 1 : -1;
          // M2 AN4: the paw comes up BESIDE the muzzle (head turned toward it, so the page camera sees the paw next to
          // the cheek), 3-5 quick licks (~3.3/s: the head nods onto the paw), then 1-2 wipes from above the eye/ear down
          // over the cheek with the head bowing and rolling into the paw
          const lick = 0.29, tL0 = 0.45, tL1 = tL0 + t.n * lick, tW1 = tL1 + 0.55 * t.c, tEnd = tW1 + 0.42;
          const up = env(u, 0, 0.4, tW1, tEnd);
          T[P.hP] += 0.36 * up; T[P.eN] -= 12 * D * up; T[P.hY] += sgn * 0.45 * up; T[P.hR] += sgn * 0.16 * up; T[P.eC] += 7 * D * up; T[P.chestRoll] -= sgn * 0.05 * up;
          omg[LEGX[leg]] = omg[LEGY[leg]] = omg[LEGZ[leg]] = 24; omg[P.hP] = 16;   // (restored by the closing sit)
          let lx = sgn * 1.45, ly = -1.65, lz = 3.85;   // beside the mouth (mouth centre ~(0, -1.39, 3.98): between chin and nose tips)   // head-local (rest-aligned) offset of the paw from the head joint: beside the muzzle
          if (u >= tL0 && u < tL1) {
            const k = ((u - tL0) / lick) % 1, l = Math.sin(PI * k);
            // each lick: the head bobs down onto the paw and the paw presses into the mouth corner (toward the jaw tip)
            T[P.jaw] = 0.07 + 0.1 * l; T[P.tongueOut] = 0.5 * l; T[P.lidU] = Math.max(T[P.lidU], 0.55); T[P.hP] += 0.18 * l; T[P.hY] += sgn * 0.1 * l;
            lx -= sgn * 1.0 * l; ly += 0.2 * l; lz += 0.15 * l;
          } else if (u >= tL1 && u < tW1) {
            const w = (u - tL1) / (tW1 - tL1), k = (w * t.c) % 1, arc = Math.sin(PI * Math.min(1, k * 1.15));
            lx = sgn * (1.6 + 0.4 * arc); ly = -1.2 + 2.9 * arc; lz = 2.45 - 1.5 * arc;
            T[P.hR] += sgn * 0.42 * arc; T[P.hP] += 0.25 * arc; T[P.lidU] = Math.max(T[P.lidU], 0.7); T[P.earOut] += 0.35 * arc; T[P.earBack] = 0.3 * arc;
          }
          headPointBody(v2, lx, ly, lz);
          T[LEGW[leg]] = up; T[LEGX[leg]] = v2[0]; T[LEGY[leg]] = Math.max(RS.pawY, v2[1]); T[LEGZ[leg]] = v2[2]; T[LEGM[leg]] = -2.2; T[LEGD[leg]] = 2;
          T[P.whisk] = -0.2;
          return hoverEnd(t, u > tEnd + 0.25);
        },
      },
      stretch: {
        // side-on (review: the forward reach runs along stage x): rise, turn 90°, paws walk forward, chest down, rump
        // up, toes spread, a capped yawn, back up, turn to the viewer, sit
        init(t) { hoverInit(t); t.a = t.r() < 0.5 ? 1 : -1; t.b = 0.84 + 0.08 * t.r(); },   // M2: hold >= 0.8 s
        step(t, dt, T) {
          if (hoverLead(t, T)) return false;
          const u = t.t - 0.3;
          if (t.phase === 0) { posture = 'stand'; turnLinear(t.a * 1.15, dt, 4.2, 7); if (Math.abs(R.yaw - t.a * 1.15) < 0.3) { t.phase = 1; t.pt = 0; } return false; }
          if (t.phase === 1) {
            posture = 'stand'; R.yawRate *= 0.8;
            const s = env(t.pt, 0.0, 0.35, 0.35 + t.b, 0.65 + t.b);
            for (let i = 0; i < 2; i++) { T[LEGW[i]] = sstep(0, 0.25, t.pt) * (1 - sstep(0.45 + t.b, 0.7 + t.b, t.pt)); T[LEGX[i]] = (i ? -1 : 1) * 1.15; T[LEGY[i]] = RS.pawY; T[LEGZ[i]] = DEF[P.nfz] + 3.3; T[LEGM[i]] = 1.45; T[LEGD[i]] = 0; }
            T[P.eP] = DEF[P.eP] - 34 * D * s; T[P.e1] = DEF[P.e1] - 40 * D * s; T[P.e2] = DEF[P.e2] - 42 * D * s; T[P.eC] = DEF[P.eC] - 40 * D * s;
            T[P.eN] = DEF[P.eN] - 45 * D * s; T[P.hP] += -0.2 * s; T[P.hipY] += 0.95 * s; T[P.hipZ] += 1.1 * s; T[P.nhz] -= 0.7 * s; T[P.metaH] += 0.3 * s;   // M2: hind legs straight, rump highest
            T[P.spread] = s; T[P.tLift] = 0.7 + 0.6 * s; T[P.lidU] = Math.max(T[P.lidU], 0.45 * s); T[P.earBack] = 0.2 * s;
            if (t.pt > 0.35 && t.pt < 0.35 + t.b + 0.3) yawnTargets(T, (t.pt - 0.35) / (t.b + 0.3), t);
            if (t.pt > 0.55 + t.b) { t.phase = 2; t.pt = 0; }
            return false;
          }
          if (t.phase === 2) { posture = 'stand'; colSet = 1; gbody.quick = true; turnLinear(0, dt, 4.0, 6); if (Math.abs(R.yaw) < 0.6 && t.pt > 0.1) { t.phase = 3; t.pt = 0; t.sub = { o: { fast: 1 }, t: 0, pt: 0, phase: 0 }; KINDS.sit.init(t.sub); } return false; }
          t.sub.t += dt; t.sub.pt += dt; if (Math.abs(R.yaw) > 0.01) { turnLinear(0, dt, 2.5, 5); colSet = 1; gbody.quick = true; }
          return KINDS.sit.step(t.sub, dt, T) && hoverEnd(t, true);
        },
      },
      dance: {
        // kitten "crab dance": up to a 3/4 stance, arched back, fur puffed, tail up; 2-3 stiff-legged side-hops along
        // stage x, 1-2 back (sum 0), happy feet with a rump wiggle, one pronk, then face the viewer and sit.
        init(t) {
          hoverInit(t);
          const r = t.r;
          t.a = r() < 0.5 ? 1 : -1;                       // body yaw side: nearly side-on, so the arch reads
          t.yaw = t.a * (62 + 12 * r()) * D;   // M2: side-on enough that the arch and stilt legs read in silhouette
          // 2 crab hops out, 1 back (sum 0, ≤ 5 cm per hop) → ends on its spot without a slide; out toward the roomier side
          const room = (sd) => (sd > 0 ? maxX - R.x : R.x - minX);
          let dir = r() < 0.5 ? 1 : -1;
          if (room(dir) < 6 && room(-dir) > room(dir)) dir = -dir;
          const hops = [];
          // M2: crab hops of 3.1-4.1 cm: out and back (2 hops; a third out the other way when there is time), sum 0
          const d1 = dir * Math.min(3.8, Math.max(0, room(dir) - 0.5)) * (0.92 + 0.16 * r());
          const d2 = -dir * Math.min(3.8, Math.max(0, room(-dir) - 0.5)) * (0.92 + 0.16 * r());
          hops.push(d1, -d1); if (r() < 0.35) hops.push(d2, -d2);
          t.hops = hops; t.hh = t.hops.map(() => 2.0 + 0.4 * r());
          // finale: either happy feet (alternating fore-paw lifts with a rump wiggle) or one stiff-legged pronk
          t.fin = r() < 0.5 ? 'feet' : 'pronk';
          t.feet = 2; t.k = 0; t.x0 = R.x;
          if (reduced) { t.kind = 'headTilt'; KINDS.headTilt.init(t); }
        },
        step(t, dt, T) {
          if (hoverLead(t, T)) return false;
          // arched, puffed, tail-up stance for the whole dance (relative to the stand)
          const arch = t.phase >= 1 && t.phase <= 3 ? 1 : 0;
          posture = t.phase >= 6 ? posture : 'stand';
          if (arch || t.phase === 5) {
            // Halloween-cat arch: rump up, mid back convex, chest and head lowered, legs stiff, fur and tail bottle-brushed
            T[P.eP] = DEF[P.eP] + 40 * D; T[P.e1] = DEF[P.e1] + 38 * D; T[P.e2] = DEF[P.e2] - 16 * D; T[P.eC] = DEF[P.eC] - 22 * D;
            T[P.eN] = DEF[P.eN] - 4 * D; T[P.hipZ] -= 0.25; T[P.hipY] = 0.55; T[P.scapS] = 0; T[P.scapP] = 0.1;   // (M2: M1 ride for the arch; the blade slide gives the fore reach)
            T[P.puff] = 0.9; T[P.tLift] = 1.75; T[P.tCurl] = -0.4; T[P.earOut] -= 0.15; T[P.pupil] = Math.max(T[P.pupil], 0.88);
            taskLookOn = true; taskLook[0] = R.x; taskLook[1] = 8; taskLook[2] = 60;   // head turned to the viewer
          }
          if (t.phase === 0) {   // rise into the 3/4 stance
            posture = 'stand';
            turnLinear(t.yaw, dt, 4.2, 8);   // M2: pivots while rising (was: rise first, then turn)
            const GL = gait.legs;
            if (Math.abs(R.yaw - t.yaw) < 0.15 && cur[P.hipY] > -0.7 && GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted && GL[0].err < 0.8 && GL[1].err < 0.8) { t.phase = 1; t.pt = 0; }
            return false;
          }
          if (t.phase === 1) {   // hops: 0.08 s crouch → push → ~0.09 s airborne → land absorb
            R.yawRate *= 0.5; noStep = true;   // M2: no settling steps before the first hop (they cost ~1 s)
            const hp = t.pt;
            T[P.hipY] -= 0.6 * env(hp, 0, 0.06, 0.08, 0.1) - 0.2 * bump(0.08, 0.12, hp);
            T[P.hipY] -= 0.5 * landPulse(t);
            const GL = gait.legs, allPl = GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted;
            if (!allPl) t.pt = Math.min(t.pt, 0.05);   // wait (crouched) until no paw is mid-step
            if (!t.inAir && hp >= 0.09 && allPl && t.k < t.hops.length && !t.landing) startHop(t, t.hops[t.k], t.hh[t.k]);
            if (t.landing && t.pt > 0.095) { t.landing = false; t.k++; t.pt = 0; if (t.k >= t.hops.length) { t.phase = t.fin === 'feet' ? 2 : 3; t.pt = 0; } }
            omg[P.hipY] = 16;
            return false;
          }
          if (t.phase === 2) {   // happy feet: alternating fore-paw lifts + rump wiggle + tail-tip quiver
            restoreOmega(); noStep = true;
            const per = 0.2, dur = t.feet * per;
            const on = env(t.pt, 0, 0.06, dur, dur + 0.08);
            const slot = Math.floor(t.pt / per), fr = t.pt / per - slot, lifting = slot < t.feet ? (slot + (t.a > 0 ? 0 : 1)) % 2 : -1;
            for (let i = 0; i < 2; i++) {
              omg[LEGW[i]] = 30;
              if (i !== lifting) continue;
              const lift = Math.sin(PI * fr) * on;
              const L = gait.legs[i];
              T[LEGW[i]] = sstep(0, 0.25, fr) * (1 - sstep(0.75, 1, fr)); toBody(v2, L.out[0], L.out[2]);
              T[LEGX[i]] = v2[0]; T[LEGY[i]] = RS.pawY + 0.65 * lift; T[LEGZ[i]] = v2[2] + 0.2 * lift; T[LEGM[i]] = DEF[P.metaF] - 1.3 * lift; T[LEGD[i]] = 0;
            }
            T[P.hipX] += 0.3 * Math.sin(2 * PI * t.pt * 4.2) * on; T[P.tTip] += 0.7 * Math.sin(t.pt * 2 * PI * 7) * on;
            if (t.pt > dur + 0.12) { t.phase = Math.abs(R.x - t.x0) > 0.3 ? 3 : 4; t.pt = 0; t.landing = false; for (let i = 0; i < 2; i++) omg[LEGW[i]] = PDEF[LEGW[i]][2]; }
            return false;
          }
          if (t.phase === 3) {   // one pronk straight up (fixes any residual x)
            const hp = t.pt; noStep = true;
            if (t.pt > 0.25) for (let i = 0; i < 2; i++) omg[LEGW[i]] = PDEF[LEGW[i]][2];
            T[P.hipY] -= 0.5 * env(hp, 0, 0.06, 0.08, 0.1) + 0.4 * landPulse(t); omg[P.hipY] = 16;
            const GL = gait.legs, allPl = GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted && cur[LEGW[0]] < 0.05 && cur[LEGW[1]] < 0.05;
            if (!allPl) t.pt = Math.min(t.pt, 0.05);
            if (!t.inAir && !t.landing && hp >= 0.09 && allPl) startHop(t, t.x0 - R.x, 1.7);
            if (t.landing && t.pt > 0.14) { t.phase = 4; t.pt = 0; t.landing = false; restoreOmega(); }
            return false;
          }
          if (t.phase === 4) { // face the viewer (stepping, collected)
            posture = 'stand'; colSet = 1; gbody.quick = true; taskLookOn = false;
            turnLinear(0, dt, 3.2, 5);
            if (Math.abs(R.yaw) < 0.55 && t.pt > 0.1) { t.phase = 6; t.pt = 0; t.sub = { o: { fast: 1 }, t: 0, pt: 0, phase: 0 }; KINDS.sit.init(t.sub); }
            return false;
          }
          t.sub.t += dt; t.sub.pt += dt; if (Math.abs(R.yaw) > 0.01) { turnLinear(0, dt, 2.5, 5); colSet = 1; gbody.quick = true; }
          T[P.tTip] += 0.8 * env(t.pt, 0.2, 0.3, 0.5, 0.7) * Math.sin(t.pt * 2 * PI * 5);   // closing tail flick
          return KINDS.sit.step(t.sub, dt, T) && hoverEnd(t, true);
        },
      },
      pounceInPlace: {
        // M2 AN6: hunting crouch turned toward the cursor side (belly low, ears/whiskers forward, tail-tip twitch) →
        // butt wiggle 0.6-1.0 s with the hind paws treading → pounce 3.5-4.5 cm, all paws airborne, fore paws reach
        // and land together → a little hop back onto the spot → face the viewer → sit
        init(t) {
          hoverInit(t);
          const lx = t.o.look ? num(t.o.look[0], R.x + 5) : R.x + (t.r() < 0.5 ? 5 : -5);
          let sd = lx >= R.x ? 1 : -1;
          const room = (q) => (q > 0 ? maxX - R.x : R.x - minX);
          if (room(sd) < 6 && room(-sd) > room(sd)) sd = -sd;
          t.a = sd; t.yaw = sd * (64 + 10 * t.r()) * D; t.b = 0.4 + 0.15 * t.r(); t.c = Math.min(4.5, Math.max(1, room(sd) - 1)) * (0.85 + 0.15 * t.r());
          if (reduced) { t.kind = 'headTilt'; KINDS.headTilt.init(t); }
        },
        step(t, dt, T) {
          if (t.t < 0.3) perkTargets(T, t.t, t.o.look || t.o.lookAt);   // the perk overlaps getting up (no separate lead)
          const GL = gait.legs, allPl = GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted;
          if (t.phase === 0) {   // up, turn toward the target, sink into the crouch
            const aligned = Math.abs(R.yaw - t.yaw) < 0.3;
            if (!t.al && aligned && allPl) { t.al = 1; t.pt = 0; }   // never freeze the stepping mid-swing (A14)
            posture = t.al ? 'crouch' : 'stand'; if (!t.al) turnLinear(t.yaw, dt, 6, 10); else { noStep = true; R.yawRate = 0; }
            T[P.eN] -= 6 * D; T[P.earOut] -= 0.25; T[P.whisk] = 0.9; T[P.pupil] = 0.95;
            if (t.al && t.pt > 0.12 && allPl) { t.phase = 1; t.pt = 0; }
            return false;
          }
          if (t.phase === 1) {   // butt wiggle: rump sways, hind paws tread, tail tip twitches; eyes locked
            posture = 'crouch'; noStep = true; R.yawRate = 0;
            const k = env(t.pt, 0, 0.15, t.b - 0.1, t.b), w = Math.sin(2 * PI * 3.4 * t.pt);   // M2 repair: slower, wider sways (read at 10 fps)
            T[P.hipX] += 0.8 * w * k; T[P.roll] += 0.08 * w * k; T[P.hipY] += 0.35 * k; T[P.tTip] += 1.1 * Math.sin(2 * PI * 5 * t.pt) * k; T[P.tSide] += 0.25 * w * k;
            omg[P.hipX] = omg[P.roll] = 18;
            for (let i = 2; i < 4; i++) {   // treading: tiny alternating hind lifts in place
              const L = gait.legs[i], lift = Math.max(0, Math.sin(2 * PI * 3.4 * t.pt + (i === 2 ? 0 : PI))) * k;
              toBody(v2, L.out[0], L.out[2]);
              T[LEGW[i]] = Math.min(1, 3 * lift); T[LEGX[i]] = v2[0]; T[LEGY[i]] = RS.pawY + 0.35 * lift; T[LEGZ[i]] = v2[2]; T[LEGM[i]] = DEF[P.metaH] + 0.3; T[LEGD[i]] = 0;
            }
            T[P.eN] -= 6 * D; T[P.earOut] -= 0.25; T[P.whisk] = 0.9; T[P.pupil] = 0.95;
            if (t.pt >= t.b) { restoreOmega(); t.phase = 2; t.pt = 0; }
            return false;
          }
          if (t.phase === 2) {   // pounce: a quick crouch-push, ballistic, fore paws reaching forward
            posture = 'stand'; noStep = true; R.yawRate = 0;
            const hp = t.pt;
            T[P.hipY] -= 0.9 * env(hp, 0, 0.05, 0.08, 0.1) + 0.7 * landPulse(t); omg[P.hipY] = 16;
            T[P.eC] -= 8 * D; T[P.tLift] = 0.4;
            if (!t.inAir && !t.landing && hp >= 0.09 && allPl) startHop(t, t.a * t.c, 3.6);   // M2 repair: higher arc, ~0.17 s of air (was 2.6 cm, 0.13 s)
            if (t.inAir) for (let i = 0; i < 2; i++) { T[LEGW[i]] = 0.95; T[LEGX[i]] = (i ? -1 : 1) * 0.9; T[LEGY[i]] = 2.3; T[LEGZ[i]] = DEF[P.nfz] + 3.5; T[LEGM[i]] = 1.0; T[LEGD[i]] = 0; omg[LEGW[i]] = 30; }
            else for (let i = 0; i < 2; i++) omg[LEGW[i]] = 30;
            if (t.landing && t.pt > 0.18) { t.landing = false; restoreOmega(); t.phase = 3; t.pt = 0; }
            return false;
          }
          if (t.phase === 3) {   // a small hop back onto the spot
            posture = 'stand'; noStep = true;
            T[P.hipY] -= 0.4 * env(t.pt, 0, 0.05, 0.08, 0.1) + 0.4 * landPulse(t); omg[P.hipY] = 16;
            if (!t.inAir && !t.landing && t.pt >= 0.09 && allPl) startHop(t, t.x0 - R.x, 1.3);
            if (t.landing && t.pt > 0.1) { t.landing = false; restoreOmega(); t.phase = 4; t.pt = 0; }
            return false;
          }
          if (t.phase === 4) {   // face the viewer (stepping, collected)
            posture = 'stand'; colSet = 1; gbody.quick = true; taskLookOn = false;
            turnLinear(0, dt, 5.5, 9);
            if (Math.abs(R.yaw) < 0.85 && t.pt > 0.06 && GL[0].planted && GL[1].planted) { t.phase = 6; t.pt = 0; t.sub = { o: { fast: 1 }, t: 0, pt: 0, phase: 0 }; KINDS.sit.init(t.sub); }
            return false;
          }
          t.sub.t += dt; t.sub.pt += dt; if (Math.abs(R.yaw) > 0.01) { turnLinear(0, dt, 2.5, 5); colSet = 1; gbody.quick = true; }
          return KINDS.sit.step(t.sub, dt, T) && hoverEnd(t, true);
        },
      },
      yawn: {
        step(t, dt, T) {
          yawnTargets(T, t.t / 1.6, t);
          return t.t > 1.7;
        },
      },
      meow: {
        init(t) {
          const k = t.o.kind === 'mew' || t.o.kind === 'trill' ? t.o.kind : 'meow';
          t.o = { kind: k }; t.a = k === 'mew' ? 0.38 : k === 'trill' ? 0.46 : 0.72;
          ev.mouth.kind = k; ev.mouth.dur = t.a; ev.mouth.peakAt = MOUTH_PEAK[k]; ev.mouth.level = 1; emit('mouth', ev.mouth);
        },
        step(t, dt, T) {
          const u = t.t / t.a;
          const k = t.o.kind;
          let open;
          if (k === 'trill') open = 0.16 * bump(0, 1, u) * (0.7 + 0.3 * Math.sin(u * PI * 8));
          else if (k === 'mew') open = 0.3 * bump(0, 1, u);
          else open = 0.26 * sstep(0, 0.35, u) * (1 - sstep(0.55, 1, u)) + 0.06 * bump(0, 0.35, u);
          T[P.jaw] = open; T[P.hP] -= 0.16 * bump(-0.1, 1.1, u); T[P.earOut] = -0.15; T[P.whisk] = 0.5;
          T[P.lidU] = 0.03 + 0.25 * open;
          return t.t > t.a + 0.15;
        },
      },
      shake: {
        step(t, dt, T) {
          const s = env(t.t, 0, 0.08, 0.5, 0.65);
          const osc = Math.sin(t.t * PI * 2 * 7.5) * s;
          T[P.hY] += 0.55 * osc; T[P.hR] += 0.35 * osc; T[P.earOut] += 0.4 * Math.abs(osc); T[P.lidU] = 0.4 * s;
          T[P.puff] = 0.6 * s; T[P.roll] += 0.05 * osc;
          return t.t > 0.75;
        },
      },
      crouch: { step(t) { posture = 'crouch'; return t.t > 0.6; } },
      crouchThenStand: { step(t) { posture = t.t < 1.2 ? 'crouch' : 'stand'; return t.t > 2.0; } },
      pounce: {
        init(t) { t.a = 0.6 + rand() * 0.6; t.b = num(t.o.x, R.x + 25); },
        step(t, dt, T) {
          if (t.phase === 0) { // crouch + face the target
            posture = 'crouch';
            const dir = t.b >= R.x ? 1 : -1;
            turnToward(dir * PI / 2, dt, 3);
            if (t.t > 0.45 && Math.abs(wrapA(dir * PI / 2 - R.yaw)) < 0.12) { t.phase = 1; t.pt = 0; }
          } else if (t.phase === 1) { // rear wiggle with shuffling hind feet, tail tip twitching
            posture = 'crouch';
            const w = Math.sin(t.pt * PI * 2 * 3.2) * sstep(0, 0.2, t.pt);
            T[P.hipX] = 0.55 * w; T[P.roll] = 0.06 * w; T[P.hipY] -= 0.4; T[P.tTip] = Math.sin(t.pt * 21) * 0.8;
            T[LEGW[2]] = 0; T[LEGW[3]] = 0;
            T[P.nhz] = -6.2 + 0.6 * Math.sin(t.pt * 13);
            if (t.pt > t.a) {
              // launch: ballistic arc 20-40 cm
              const dir = Math.abs(wrapA(R.yaw - PI / 2)) < PI / 2 ? 1 : -1;
              let dist = clamp(Math.abs(t.b - R.x), 20, 40);
              const lx = clamp(R.x + dir * dist, minX, maxX); dist = Math.abs(lx - R.x);
              const apex = 5 + dist * 0.17;              // cm above the floor at the top of the arc
              const tf = Math.sqrt(8 * apex / 980);        // flight time for that apex
              R.air = true; R.airT = 0; R.vx = (lx - R.x) / tf; R.vy = 0.5 * 980 * tf; R.speed = 0; R.airTf = tf;
              t.phase = 2; t.pt = 0; setState('pounce');
            }
          } else if (t.phase === 2) { // airborne: forelegs reach forward on the way down
            posture = 'stand';
            // ascent: body stretched, hind legs extended back; descent: nose-down, forelegs reach for the floor,
            // hind legs swing forward under the body
            const tf = R.airTf || 0.3;
            const desc = sstep(0.35, 0.75, R.airT / tf);
            T[P.eP] = (18 - 14 * desc) * D; T[P.e1] = (8 - 14 * desc) * D; T[P.e2] = (-2 - 12 * desc) * D; T[P.eC] = (4 - 16 * desc) * D;
            T[P.eN] = (40 - 8 * desc) * D; T[P.hP] = 0.05 + 0.2 * desc;
            // (kitten scale) fore paws reach forward, hind legs extend back, then swing under for the landing
            for (let i = 0; i < 2; i++) { T[LEGW[i]] = 1; T[LEGX[i]] = i ? -1.2 : 1.2; T[LEGY[i]] = 2.4 - 1.8 * desc; T[LEGZ[i]] = 4.8 - 0.8 * desc; T[LEGM[i]] = 0.95 - 0.35 * desc; T[LEGD[i]] = 0; }
            for (let i = 2; i < 4; i++) { T[LEGW[i]] = 1; T[LEGX[i]] = i === 2 ? 1.4 : -1.4; T[LEGY[i]] = 2.0 - 0.8 * desc; T[LEGZ[i]] = -6.6 + 2.2 * desc; T[LEGM[i]] = 0.1 + 0.4 * desc; T[LEGD[i]] = 0; }
            omg[P.eP] = omg[P.e1] = omg[P.e2] = omg[P.eC] = 14;
            for (let i = 0; i < 4; i++) { omg[LEGY[i]] = omg[LEGZ[i]] = omg[LEGM[i]] = 22; }
            if (R.airT < 0.12) for (let i = 2; i < 4; i++) omg[LEGW[i]] = 65;   // M2 (A12): the hind paws leave the floor with the body
            T[P.tLift] = 0.25; T[P.pupil] = 1; T[P.whisk] = 1;
            if (!R.air) { t.phase = 3; t.pt = 0; }
          } else { // landing absorb then stand
            if (t.pt < dt * 1.5) restoreOmega();
            posture = t.pt < 0.45 ? 'crouch' : 'stand';
            T[P.hipY] -= 1.2 * env(t.pt, 0, 0.06, 0.15, 0.5);
            return t.pt > 0.9 && !gait.active;
          }
          return false;
        },
      },
      pickup: {
        init() {
          R.carried = true; R.air = false; R.speed = 0; R.yawRate = 0;
          R.grabX = R.x; R.grabY = Math.max(R.y + 9, 10); R.swing = 0; R.swingV = 0; R.pendX = R.grabX; R.pendY = R.grabY;
          R.dragX = R.grabX; R.dragY = R.grabY; R.dragT = time; carryT = 0;
          pivot.x = R.grabX; pivot.y = R.grabY; pivot.vx = pivot.vy = pivot.ax = pivot.ay = 0;
          setState('carried');   // M3: 'carried' from the first pickup frame
        },
        step(t) { return t.t > 0.35; },
      },
      drop: {
        init(t) { if (!R.carried && !R.air && R.y <= 0) { t.phase = 2; } else startDrop(); },
        step(t) {
          if (t.phase === 0 && !R.air) { t.phase = 1; t.pt = 0; }
          if (t.phase === 1) { posture = t.pt < 0.35 ? 'crouch' : 'sit'; return t.pt > 1.4; }
          if (t.phase === 2) { posture = 'sit'; return t.t > 1.0; }
          return false;
        },
      },
      perk: {
        step(t, dt, T) { perkTargets(T, t.t, t.o.lookAt); return t.t > 0.6; },
      },
      sniff: {
        init(t) { t.a = clamp(num(t.o.dur, 1.0), 0.4, 3); },
        step(t, dt, T) { if (posture !== 'stand') posture = 'stand'; if (cur[P.hipY] < -1) return false; sniffTargets(T, t.pt, t.a); return t.pt > t.a; },
      },
      lookAround: {
        init(t) { t.a = clamp(num(t.o.dur, 1.0), 0.6, 3); },
        step(t, dt, T) { lookAroundTargets(T, t.t, t.a, Math.abs(R.yaw) > 0.5 ? Math.sign(R.yaw) : 1); return t.t > t.a; },
      },
      lookAbout: {
        // reduced-motion wander: in place, ≤ 3 s, no root motion; perk, look at the cursor, head left/right, settle
        init(t) { t.a = rand() < 0.5 ? 1 : -1; t.b = rand() < 0.4 ? 1 : 0; if (posture !== 'sit' && posture !== 'loaf') t.c = 1; },
        step(t, dt, T) {
          if (t.c && t.t < 0.05) posture = 'sit';
          perkTargets(T, t.t, t.o.lookAt);
          const u = t.t;
          const h1 = env(u, 0.6, 0.9, 1.2, 1.5), h2 = env(u, 1.4, 1.7, 2.0, 2.3);
          T[P.hY] += t.a * 0.5 * h1 - t.a * 0.45 * h2; T[P.hipX] += 0.25 * t.a * (h1 - h2);
          if (u > 0.55 && u < 2.4) taskLookOn = false;
          if (t.b && u > 2.3) life.slowBlink = Math.max(life.slowBlink, env(u, 2.3, 2.6, 2.7, 2.95));
          if (u > 2.95) { taskLookOn = false; return Math.abs(wrapA(R.yaw)) < 0.06; }
          if (Math.abs(wrapA(R.yaw)) > 0.05) turnToward(0, dt, 1.5);
          return false;
        },
      },
      walkPath: {
        init(t) {
          const pts = [], acts = [], pz = [];
          const src = Array.isArray(t.o.points) ? t.o.points : [];
          for (const p of src) { const x = Array.isArray(p) ? p[0] : p; if (Number.isFinite(x)) pts.push(clamp(x, wMin(), wMax())); }
          if (!pts.length) pts.push(R.x);
          let x = R.x;
          for (let i = 0; i < pts.length; i++) {
            const nx = i + 1 < pts.length ? pts[i + 1] : null;
            acts.push(nx === null ? 'end' : Math.sign(nx - pts[i]) !== Math.sign(pts[i] - x) ? 'turn' : 'pass');
            x = pts[i];
          }
          for (const pp of Array.isArray(t.o.pauses) ? t.o.pauses : []) {
            const i = pp && Number.isInteger(pp.at) ? pp.at : -1;
            if (i >= 0 && i < pts.length) { pz[i] = { kind: pp.kind === 'lookAround' ? 'lookAround' : 'sniff', dur: clamp(num(pp.dur, 1), 0.3, 3) }; acts[i] = acts[i] === 'turn' ? 'pauseTurn' : acts[i] === 'end' ? 'end' : 'pause'; }
          }
          const w = startPath(t, pts, acts, pz, { v: clamp(num(t.o.speed, 12.5), 3, 28) });
          w.endSit = t.o.end === 'sit'; w.face = t.o.face !== false || w.endSit;
          t.phase = posture === 'stand' && cur[P.sitW] < 0.2 ? 1 : 0;
        },
        step(t, dt, T) {
          const w = t.wd;
          if (t.phase === 0) { posture = 'stand'; if (cur[P.hipY] > -0.9) { t.phase = 1; beginWalk(t, w); } return false; }
          if (t.phase === 1) { if (!w.ph) beginWalk(t, w); if (pathStep(t, w, dt, T)) { t.phase = w.face ? 2 : 3; t.pt = 0; } return false; }
          if (t.phase === 2) { posture = 'stand'; colSet = 1; gbody.quick = true; taskLookOn = false; turnLinear(0, dt, 2.6, 4); if (Math.abs(R.yaw) < 0.03 && t.pt > 0.2 && !gait.active) { t.phase = 3; t.pt = 0; } return false; }
          if (t.phase === 3) {
            taskLookOn = false;
            if (!w.endSit) { posture = 'stand'; return !gait.active && t.pt > 0.15; }
            if (!t.sub) t.sub = { o: {}, t: 0, pt: 0, phase: 0 }, KINDS.sit.init(t.sub);
            t.sub.t += dt; t.sub.pt += dt;
            return KINDS.sit.step(t.sub, dt, T);
          }
          return false;
        },
      },
      wander: {
        init(t) {
          const hx = clamp(num(t.o.homeX, R.x), minX, maxX);
          homeX = hx;
          const dur = clamp(num(t.o.duration, 10), 3, 60);
          // starting from the middle of another action (stretch, dance, bat …): getting going takes longer, so the
          // path is planned for a little less time (the closed loop still aims at the full budget)
          const offPose = (cur[P.sitW] < 0.8 ? 0.35 : 0) + Math.min(0.5, Math.abs(wrapA(R.yaw)) * 0.45);
          const plan = planWander({ homeX: hx, minX, maxX, seed: t.o.seed == null ? Math.floor(rand() * 1e9) : t.o.seed, duration: dur - offPose });
          plan.budget = dur;
          t.plan = plan;
          if (reduced || plan.narrow) { t.kind = 'lookAbout'; KINDS.lookAbout.init(t); t.wanderAlias = 1; return; }
          const pz = [];
          for (const p of plan.pauses) pz[p.at] = { kind: p.kind, dur: p.dur };
          const w = startPath(t, plan.points.map((p) => p[0]), plan.acts, pz, { v: plan.vCruise, loop: true, budget: dur, phs: plan.phases, plan, spd: plan.spd });
          w.ph = 'perk';
          dbgW.active = true; dbgW.phase = 'perk'; dbgW.t = 0; dbgW.homeX = hx; dbgW.points = plan.points; dbgW.homeT = -1; dbgW.template = plan.template; dbgW.eta = dur;
          evW.phase = 'perk'; evW.t = 0; emit('wander', evW);
          t.from = posture;
          // repair2 core (brief 2.1): a curled kitten uncurls (bend < 0.1, <= 0.8 s) before it perks and stands
          w.uc = 0; if (Math.abs(cur[P.bend]) >= 0.1 && !R.air && !R.carried) w.ph = 'uncurl';
        },
        step(t, dt, T) {
          const w = t.wd;
          w.pt += dt; dbgW.t = t.t;
          if (w.ph === 'uncurl') {
            if (posture === 'sleep') posture = 'loaf';   // (the next frame's base targets drop the curl bend)
            T[P.bend] = 0; omg[P.bend] = 5.5; perkTargets(T, 0.06, t.o.lookAt);
            // the paws stay where the curl left them while the spine straightens (no swap to the loaf's tuck spots)
            for (let i = 0; i < 4; i++) { T[LEGW[i]] = cur[LEGW[i]]; T[LEGX[i]] = cur[LEGX[i]]; T[LEGY[i]] = cur[LEGY[i]]; T[LEGZ[i]] = cur[LEGZ[i]]; T[LEGM[i]] = cur[LEGM[i]]; T[LEGD[i]] = cur[LEGD[i]]; }
            if (Math.abs(cur[P.bend]) < 0.08 || t.t > 0.85) { w.ph = 'perk'; w.uc = t.t; restoreOmega(); }
            return false;
          }
          if (w.ph === 'perk') {
            perkTargets(T, t.t - w.uc, t.o.lookAt);
            if (t.t - w.uc >= 0.25) wPhase(t, w, 'rise');
            return false;
          }
          if (w.ph === 'rise') {
            posture = 'stand'; perkTargets(T, t.t, t.o.lookAt);
            if (cur[P.hipY] > -1.0 || cur[P.sitW] < 0.35) { w.seg = 0; beginWalk(t, w); }
            return false;
          }
          if (w.ph === 'walk' || w.ph === 'uturn' || w.ph === 'pause') {
            if (pathStep(t, w, dt, T)) { wPhase(t, w, 'arrive'); wPhase(t, w, 'face'); }
            return false;
          }
          if (w.ph === 'face') {
            posture = 'stand'; colSet = 1; gbody.quick = true; taskLookOn = false; R.speed = 0;
            const dx = homeX - R.x; if (Math.abs(dx) > 0.02) R.x += clamp(dx, -0.6 * dt, 0.6 * dt) * (gait.active ? 1 : 0);   // tiny correction, only while stepping
            turnLinear(0, dt, 3.2, 5);
            if (Math.abs(R.yaw) < 0.5 && w.pt > 0.12) { wPhase(t, w, 'sit'); t.sub = { o: { fast: 1 }, t: 0, pt: 0, phase: 0 }; KINDS.sit.init(t.sub); t.blink = rand() < 0.25 ? 1 : 0; }
            return false;
          }
          if (w.ph === 'sit') {
            t.sub.t += dt; t.sub.pt += dt;
            if (Math.abs(R.yaw) > 0.01) { turnLinear(0, dt, 2.5, 5); colSet = 1; gbody.quick = true; }
            const ok = KINDS.sit.step(t.sub, dt, T);
            if (t.blink && t.sub.phase === 1) life.slowBlink = Math.max(life.slowBlink, env(t.sub.pt, 0.5, 0.9, 1.0, 1.4));
            if (ok && Math.abs(wrapA(R.yaw)) < 0.05) { wPhase(t, w, 'done'); dbgW.active = false; return true; }
            return false;
          }
          return false;
        },
      },
      walkTo: {
        init(t) { t.a = clamp(num(t.o.x, R.x), minX, maxX); t.c = t.o.face === false ? 0 : 1; },
        step(t, dt) {
          posture = 'stand';
          return locomote(t, dt, t.a, t.o.gait === 'trot' && !reduced ? 'trot' : 'walk', !!t.c);
        },
      },
      enter: {
        init(t) {
          const fx = num(t.o.fromX, R.x), tx = num(t.o.toX, 0);
          teleport(fx, 0); R.yaw = tx >= fx ? PI / 2 : -PI / 2; R.speed = 22;
          postureTargets(cur, 'stand'); vel.fill(0); gaitReset(); t.a = tx;
          t.phase = 1; posture = 'stand';
        },
        step(t, dt) {
          if (t.phase < 4) { posture = 'stand'; if (locomote(t, dt, t.a, 'walk', true)) { t.phase = 5; t.pt = 0; } return false; }
          posture = 'sit'; return t.pt > 1.15;
        },
      },
      exit: {
        init(t) { t.a = num(t.o.toX, R.x + 60); },
        step(t, dt, T) {
          posture = 'stand';
          if (t.phase === 0 && t.t < 0.35) { T[P.hY] = 0; return false; } // glance at the user
          const far = Math.abs(t.a - R.x) > 45 && !reduced;
          return locomote(t, dt, t.a, far ? 'trot' : 'walk', false);
        },
      },
    };
    const CORE_HOVER = {};   // the M2 hover kinds defined above (not pack kinds): they play from the home sit
    for (let i = 0; i < HOVER_KINDS.length; i++) if (KINDS[HOVER_KINDS[i]]) CORE_HOVER[HOVER_KINDS[i]] = true;

    // attention: ears snap forward/up, head lifts, pupils widen, eyes then head go to the cursor
    function perkTargets(T, u, lookAt) {
      const e = sstep(0, 0.12, u);
      T[P.earOut] -= 0.25 * e; T[P.earBack] = 0; T[P.hP] -= 0.08 * e * (1 - sstep(0.5, 1.0, u)); T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.1 * e);
      if (lookAt && lookAt.length >= 2 && u < 0.9) { taskLookOn = true; taskLook[0] = num(lookAt[0], R.x); taskLook[1] = num(lookAt[1], 10); taskLook[2] = num(lookAt[2], 18); }
      else if (u >= 0.9) taskLookOn = false;
    }
    // ---------------------------------------------------------------- hover-action helpers
    function hoverInit(t) {
      t.r = M.rng(((t.o.seed == null ? Math.floor(rand() * 1e9) : t.o.seed) >>> 0) * 747796405 + 2891336453 >>> 0 || 7);
      t.x0 = R.x; t.inAir = false; t.landing = false;
    }
    function hoverLead(t, T) {
      if (t.t >= 0.3) return false;
      perkTargets(T, t.t, t.o.look || t.o.lookAt);
      return true;
    }
    function hoverLook(t) {
      const lk = t.o.look;
      if (lk && lk.length >= 2) { taskLookOn = true; taskLook[0] = num(lk[0], R.x); taskLook[1] = num(lk[1], 10); taskLook[2] = num(lk[2], 18); }
    }
    function hoverEnd(t, cond) {
      if (!cond) return false;
      // M3 (repair2 core): a hover kind that started off the home facing (after a stretch, a roam, a wake …) used to wait
      // for yaw 0 forever (stuck busy). If the facing is still off 1 s after the kind's own end, the kitten turns back
      // to the viewer with planted steps (standing for a big angle, as the wander's 'face'), then sits. Not reached
      // by an M2 run (they start and end at yaw 0), so the M2 kinds stay bit-identical.
      t.endT = (t.endT || 0) + 1 / 60;
      if (t.faceFix || (t.endT > 1.0 && Math.abs(wrapA(R.yaw)) >= 0.05)) return hoverFace(t);
      if (posture !== 'sit') { if (!t.endSit) { t.endSit = { o: {}, t: 0, pt: 0, phase: 0 }; KINDS.sit.init(t.endSit); } }
      if (t.endSit) { t.endSit.t += 1 / 60; t.endSit.pt += 1 / 60; if (!KINDS.sit.step(t.endSit, 1 / 60, tgt)) return false; }
      return cur[P.sitW] > 0.95 && Math.abs(wrapA(R.yaw)) < 0.05;
    }
    function hoverFace(t) {
      return faceSitStep(t.faceFix || (t.faceFix = { ph: Math.abs(wrapA(R.yaw)) > 0.25 ? 'face' : 'sit', pt: 0, sub: null }), 1 / 60);
    }
    // turn back to the viewer (standing with planted steps for a big angle, as the wander's 'face') and sit at the
    // home-sit pose: used by hoverFace and by a hover kind's pre-sit (repair2 core)
    function faceSitStep(F, dt) {
      if (Math.abs(R.yaw) > PI) R.yaw = wrapA(R.yaw);
      F.pt += dt; taskLookOn = false; R.speed = 0;
      // from lying (loaf, curl, sleep: hips low) the kitten sits up where it lies and turns on its haunches (the
      // sit's own gather): standing up from a curl and stepping round dropped the body 2 cm and flipped the elbows
      if (F.lie === undefined) { F.lie = F.ph === 'face' && cur[P.hipY] < -1.0; if (F.lie) F.ph = 'sit'; }
      // ... sat up but still turned well away (the haunch turn is limited by the planted paws): stand and step round
      if (F.lie && F.ph === 'sit' && F.sub && F.sub.pt > 0.6 && cur[P.sitW] > 0.8 && Math.abs(wrapA(R.yaw)) > 0.2) { F.lie = false; F.ph = 'face'; F.pt = 0; F.sub = null; }
      if (F.ph === 'face') {
        posture = 'stand'; colSet = 1; gbody.quick = true;
        turnToward(0, dt, 3.2);
        if (Math.abs(R.yaw) < 0.25 && F.pt > 0.12) F.ph = 'sit';
        else return false;
      }
      if (!F.sub) { F.sub = { o: { fast: 1 }, t: 0, pt: 0, phase: 0 }; KINDS.sit.init(F.sub); }
      F.sub.t += dt; F.sub.pt += dt;
      if (Math.abs(R.yaw) > 0.01) { turnLinear(0, dt, 2.5, 5); colSet = 1; gbody.quick = true; }
      const ok = KINDS.sit.step(F.sub, dt, tgt);
      return ok && cur[P.sitW] > 0.95 && Math.abs(wrapA(R.yaw)) < 0.05;
    }
    // a point given in the head bone's (rest-aligned) frame, relative to the head joint → body frame
    function headPointBody(out, lx, ly, lz) {
      const o = 16 * I.head;
      const wx = W[o] * lx + W[o + 4] * ly + W[o + 8] * lz + W[o + 12];
      const wy = W[o + 1] * lx + W[o + 5] * ly + W[o + 9] * lz + W[o + 13];
      const wz = W[o + 2] * lx + W[o + 6] * ly + W[o + 10] * lz + W[o + 14];
      toBody(out, wx, wz); out[1] = wy - R.y;
      return out;
    }
    function toBody(out, sx, sz) {
      const dx = sx - R.x, dz = sz - R.z, c = Math.cos(R.yaw), s = Math.sin(R.yaw);
      out[0] = c * dx - s * dz; out[2] = s * dx + c * dz; out[1] = 0;
      return out;
    }
    const evHop = { phase: 'up', impact: 0 };
    // ballistic in-place hop (dance / pronk): exact landing x, all four paws leave and land together
    function startHop(t, dx, h) {
      const vy0 = Math.sqrt(2 * 980 * clamp(h, 0.3, 2.8));
      t.inAir = true; t.hx0 = R.x; t.hdx = clamp(dx, -5, 5); t.hvy = vy0; t.htf = 2 * vy0 / 980;
      R.air = true; R.airT = 0; R.vy = vy0; R.speed = 0; R.yawRate = 0;
      evHop.phase = 'up'; evHop.impact = 0; emit('hop', evHop);
    }
    function hopAir(t, dt) {
      R.airT += dt;
      const u = Math.min(1, R.airT / t.htf);
      const nx = t.hx0 + t.hdx * u, ny = u >= 1 ? 0 : Math.max(0, t.hvy * R.airT - 490 * R.airT * R.airT);
      const ddx = nx - R.x;
      for (let i = 0; i < 4; i++) { const L = gait.legs[i]; L.pos[0] += ddx; L.out[0] = L.pos[0]; L.pos[1] = L.out[1] = RS.pawY + ny; }
      R.x = nx; R.y = ny; R.yawRate = 0; R.vx = t.hdx / t.htf;
      if (u >= 1) {
        R.y = 0; R.vy = 0; R.air = false; R.vx = 0;
        for (let i = 0; i < 4; i++) { const L = gait.legs[i]; L.pos[1] = L.out[1] = RS.pawY; L.planted = true; L.u = 0; }
        t.inAir = false; t.landing = true; t.pt = 0;
        evHop.phase = 'land'; evHop.impact = clamp(t.hvy / 300, 0, 1); emit('hop', evHop);
      }
    }
    function landPulse(t) { return t.landing ? env(t.pt, 0, 0.035, 0.06, 0.16) : 0; }
    function restoreOmega() { for (let i = 0; i < NP; i++) omg[i] = PDEF[i][2] * (reduced ? 0.8 : 1); }
    function yawnTargets(T, u, t) {
      // head lifts, jaw opens wide (slowly), tongue curls, eyes squeeze, ears rotate back; then snaps shut
      const o = sstep(0.05, 0.45, u) * (1 - sstep(0.72, 0.92, u));
      T[P.jaw] = 0.28 * o; T[P.tongue] = 0.2 * o;   // jaw capped (≤ 0.3) until the look team widens the mouth
      T[P.hP] -= 0.32 * o; T[P.eN] += 8 * D * o;
      T[P.lidU] = Math.max(T[P.lidU], 0.65 * o); T[P.lidL] = 0.35 * o; T[P.earBack] = 0.35 * o; T[P.earOut] = 0.3 * o; T[P.whisk] = 0.6 * o;
      if (!t.k && u > 0.05) { t.k = 1; }
    }
    function kneadTargets(T, tt, amt) {
      // alternating fore-paw presses (~2 pushes/s), toes spreading on the push, from the sit's paw positions
      for (let i = 0; i < 2; i++) {
        const ph = tt * 1.7 * 2 * PI + i * PI;
        const lift = Math.max(0, Math.sin(ph));
        T[LEGW[i]] = amt; T[LEGX[i]] = (i ? -1 : 1) * (Math.abs(SIT.fk[0]) + 0.15 * lift); T[LEGY[i]] = RS.pawY + 1.75 * lift; T[LEGZ[i]] = SIT.fk[2] + 0.35 + 0.15 * lift;
        T[LEGM[i]] = SIT.metaF - 1.2 * lift; T[LEGD[i]] = 0;
      }
      // the chest rocks onto the pressing paw; toes spread on each push
      T[P.chestRoll] += 0.06 * Math.sin(tt * 1.7 * 2 * PI) * amt; T[P.eC] += 3 * D * amt;
      T[P.spread] = 0.5 * amt + 0.4 * amt * Math.max(0, -Math.cos(tt * 1.7 * 4 * PI));
    }

    // ---------------------------------------------------------------- per-frame helpers
    function teleport(x, y) {
      R.x = x; R.y = Math.max(0, y); R.vx = 0; R.vy = 0; R.speed = 0; R.yawRate = 0; R.air = R.y > 0;
    }
    function gaitReset() {
      neutralFromParams();
      gbody.x = R.x; gbody.z = R.z;
      gait.reset(gbody, R.yaw, neutral);
    }
    function neutralFromParams() {
      const fx = cur[P.nfx], fz = cur[P.nfz], hx = cur[P.nhx], hz = cur[P.nhz];
      neutral[0] = fx; neutral[2] = fz; neutral[3] = -fx; neutral[5] = fz;
      neutral[6] = hx; neutral[8] = hz; neutral[9] = -hx; neutral[11] = hz;
      neutral[1] = neutral[4] = neutral[7] = neutral[10] = RS.pawY;
    }

    // body frame → world (stage) using the root quaternion
    function toWorldDir(out, x, y, z) { out[0] = x; out[1] = y; out[2] = z; return M.vec3.transformQuat(out, out, qRoot); }
    function toWorldPoint(out, x, y, z) { toWorldDir(out, x, y, z); out[0] += pose.pos[0]; out[1] += pose.pos[1]; out[2] += pose.pos[2]; return out; }

    const AS = new Float64Array(3); // elevation, yaw, roll for aimSpine (scratch: no boxed double args)
    function aimSpine(bone) {
      const elev = AS[0], yawA = AS[1], rollA = AS[2];
      const ce = Math.cos(elev);
      toWorldDir(v0, Math.sin(yawA) * ce, Math.sin(elev), Math.cos(yawA) * ce);
      toWorldDir(v1, Math.cos(rollA) * Math.cos(yawA), Math.sin(rollA), -Math.cos(rollA) * Math.sin(yawA));
      MK.IK.aimDir(sk, pose, W, bone, v0, v1);
    }

    // ---------------------------------------------------------------- main step
    function step(dt) {
      if (task && task.cut && !R.air) { restoreOmega(); finish(task, 'interrupted'); }   // (the queued request begins below)
      time += dt;
      const T = tgt;
      colUse = colSet; colSet = 0; gbody.quick = false; gbody.precise = false; gbody.smoothLand = cutSmoothT > 0; if (cutSmoothT > 0) cutSmoothT -= dt;
      // 1) task logic + posture targets
      if (task) { task.t += dt; task.pt += dt; }
      if (task && task.preSit) { task.t -= dt; task.pt -= dt; }
      const tk = task;
      // posture is decided by the task (or remains); fill posture targets first, then the task overlays
      if (tk && KINDS[tk.kind].pre) KINDS[tk.kind].pre(tk);
      baseTargets(T);
      let done = false;
      if (tk) {
        const p0 = posture;
        if (tk.preSit) {
          if (faceSitStep(tk.preSit, dt)) tk.preSit = null;
          if (posture !== p0) baseTargets(T), tk.preSit && tk.preSit.sub && KINDS.sit.step(tk.preSit.sub, 0, T);
        } else {
          done = KINDS[tk.kind].step(tk, dt, T);
          if (posture !== p0) baseTargets(T), KINDS[tk.kind].step(tk, 0, T);
        }
      }

      // 2) root motion
      if (R.carried) carriedStep(dt, T);
      else if (R.air) airStep(dt, T);
      else {
        const tkF = tk ? KINDS[tk.kind].flags : null;
        R.yawRate *= tkF && (tkF.loco || tkF.turns) ? 1 : Math.max(0, 1 - dt * 8);
        if (!(tkF && tkF.loco)) R.speed *= Math.max(0, 1 - dt * 8);
        // the torso cannot rotate past a planted fore paw's reach: slow the yaw while a fore paw waits to step
        if (Math.abs(R.yawRate) > 0.2) {
          const g = MK.IK.legIndex(sk);
          let f = 1;
          for (let i = 0; i < 4; i++) {
            const L = gait.legs[i]; if (!L.planted || cur[LEGW[i]] > 0.3) continue;
            const o = 16 * g[i].upper, h = Math.hypot(L.out[0] - W[o + 12], L.out[2] - W[o + 14]);
            const h0 = i < 2 ? 1.5 : 3.0, span = i < 2 ? 0.5 : 0.8;   // the hind legs reach further, but not forever
            if (h > h0) f = Math.min(f, clamp(1 - (h - h0) / span, 0.2, 1));
          }
          // and it never twists more than a few degrees while all four paws are on the floor (A14)
          const GL = gait.legs;
          if (GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted) { if (allPlYaw > 3 * D) f = Math.min(f, clamp(1 - (allPlYaw - 3 * D) / (3 * D), 0.02, 1)); }
          R.yawRate *= f;
        }
        { const GL = gait.legs; if (GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted) allPlYaw += Math.abs(R.yawRate * dt); else allPlYaw = 0; }
        R.yaw = wrapA(R.yaw + R.yawRate * dt);
        R.vx = Math.sin(R.yaw) * R.speed;
        const nx = R.x + R.vx * dt;
        // the root never leaves [minX, maxX] while walking (a bound is a wall; outside it may only move inward)
        const lo = wMin(), hi = wMax();
        R.x = tk && KINDS[tk.kind].flags.loco ? (nx > hi ? Math.min(Math.max(R.x, hi), nx > R.x ? R.x : nx) : nx < lo ? Math.max(Math.min(R.x, lo), nx < R.x ? R.x : nx) : nx) : nx;
      }

      // 3) life layer + petting (adds onto targets)
      lifeStep(dt, T, tk);
      for (let i = 0; i < 4; i++) {
        if (!relHold[i]) continue;
        if (T[LEGW[i]] >= 0.05 || cur[LEGW[i]] < 0.01 || R.carried || R.air) { relHold[i] = 0; continue; }
        T[LEGX[i]] = cur[LEGX[i]]; T[LEGY[i]] = cur[LEGY[i]]; T[LEGZ[i]] = cur[LEGZ[i]]; T[LEGM[i]] = cur[LEGM[i]]; T[LEGD[i]] = cur[LEGD[i]];
      }

      // 4) springs toward targets
      for (let i = 0; i < NP; i++) {
        // critically damped spring, implicit Euler (MK.math.spring inlined to keep doubles unboxed)
        const om = omg[i], x0 = cur[i], v0s = vel[i], tg = T[i];
        const f = 1 + 2 * dt * om, hoo = dt * om * om, hhoo = dt * hoo, det = 1 / (f + hhoo);
        cur[i] = (f * x0 + dt * v0s + hhoo * tg) * det;
        vel[i] = (v0s + hoo * (tg - x0)) * det;
      }
      // per-leg override weights move with a softer start so paws lift before travelling
      // 5) gait
      neutralFromParams();
      gbody.x = R.x; gbody.z = R.z; gbody.yaw = R.yaw; gbody.vx = R.vx; gbody.vz = 0; gbody.yawRate = R.yawRate; gbody.speed = R.speed;
      const legsBusy = cur[P.w0] + cur[P.w1] > 0.5 || (cur[P.w2] + cur[P.w3] > 0.5 && cur[P.sitW] < 0.05);
      gbody.allowStep = !R.carried && !R.air && !legsBusy && !noStep && cur[P.hipY] > -1.2 && posture !== 'loaf' && posture !== 'sleep';
      noStep = false;
      if (!(tk && KINDS[tk.kind].flags.loco)) gbody.gait = 'walk';
      if (!R.carried && !R.air) gait.update(dt, gbody, neutral);

      // 6) task completion
      if (tk && done && task === tk) finish(tk, 'done');

      // 7) reported state (M3: a drop's touchdown frame reports 'land', never a one-frame 'sit')
      let st;
      const ent = task ? KINDS[task.kind] : null;
      if (R.carried) st = 'carried';
      else if (R.air) st = ent && ent.pack ? (ent.flags.label ? labelOf(ent, task) : 'fall') : task && (task.kind === 'pounce' || STATE_SELF[task.kind]) ? task.kind : 'fall';
      else if (ent && ent.pack) st = (ent.flags.label ? labelOf(ent, task) : '') || posture;
      else if (task) {
        const k = task.kind;
        const w = task.wd;
        if (w && (k === 'wander' || k === 'walkPath')) {
          const ph = w.ph;
          st = k === 'wander' && ph === 'perk' ? 'perk' : ph === 'uncurl' ? (posture === 'stand' ? 'crouch' : posture) : ph === 'walk' ? (gbody.gait === 'trot' ? 'trot' : Math.abs(R.speed) > 0.5 ? 'walk' : 'stand')
            : ph === 'uturn' || ph === 'face' || (k === 'walkPath' && task.phase === 2) ? 'turn' : ph === 'pause' ? w.pz[w.seg].kind
              : ph === 'sit' || (k === 'walkPath' && task.phase === 3 && w.endSit) ? (posture === 'sit' ? 'sit' : 'stand') : 'stand';
        } else if (STATE_SELF[k]) st = k;
        else st = k === 'walkTo' || k === 'enter' || k === 'exit'
          ? ((task.phase === 0 || task.phase === 3) && Math.abs(R.yawRate) > 0.25 ? (k === 'walkTo' ? 'turn' : k) : task.phase >= 2 && k === 'walkTo' ? 'stand' : (k === 'walkTo' ? (gbody.gait === 'trot' ? 'trot' : 'walk') : k))
          : k === 'slowBlink' || k === 'shake' || k === 'bat' || k === 'meow' || k === 'knead' || k === 'groom' || k === 'stretch' || k === 'yawn' || k === 'pounce' || k === 'crouch'
            ? k
            : k === 'drop' ? (task.phase === 0 || (task.phase === 1 && task.pt < 0.45) ? 'land' : 'sit') : k === 'wake' ? 'wake' : k === 'pickup' ? 'carried'
              : k === 'crouchThenStand' ? 'crouch' : posture;
      } else st = purring ? 'purr' : posture === 'crouch' ? 'crouch' : posture;
      if ((st === 'stand' || st === 'sit') && gait.active && Math.abs(R.yawRate) > 0.25) st = 'turn';
      if (task && task.wanderAlias) st = task.kind;
      for (let i = 0; i < HOOKS.label.length; i++) { const r = HOOKS.label[i](st, task); if (typeof r === 'string' && r) st = r; }
      setState(st);
    }
    function labelOf(ent, t) { const l = ent.flags.label; return typeof l === 'function' ? l(t) : l; }

    function airStep(dt, T) {
      if (task && task.inAir) { hopAir(task, dt); return; }
      R.airT += dt;
      R.vy -= 980 * dt;
      R.x += R.vx * dt; R.y += R.vy * dt;
      if (R.x < minX - 40) R.x = minX - 40; if (R.x > maxX + 40) R.x = maxX + 40;
      R.yawRate = 0;
      if (!task || task.kind !== 'pounce') {
        // falling: righting, legs reaching down
        if (!fallReplace) {
          for (let i = 0; i < 4; i++) {
            T[LEGW[i]] = 0.85; T[LEGX[i]] = (i % 2 ? -1 : 1) * (i < 2 ? 1.4 : 1.5); T[LEGY[i]] = i < 2 ? 0.4 : 0.8;
            T[LEGZ[i]] = i < 2 ? 2.6 : -4.4; T[LEGM[i]] = i < 2 ? 0.6 : 0.5; T[LEGD[i]] = 0;
          }
          T[P.eN] = 52 * D; T[P.hP] = 0.3; T[P.tLift] = 0.5; T[P.earBack] = 0.3; T[P.pupil] = 0.9; T[P.puff] = 0.3;
        }
        if (HOOKS.fall.length) {
          const tFall = R.airT + (R.y > 0 ? (R.vy + Math.sqrt(R.vy * R.vy + 1960 * R.y)) / 980 : 0);
          for (let i = 0; i < HOOKS.fall.length; i++) HOOKS.fall[i](dt, T, R.airT, tFall);
        }
      }
      if (R.y <= 0) {
        let impact = clamp(-R.vy / 300, 0, 1.5);
        for (let i = 0; i < HOOKS.land.length; i++) { const r = HOOKS.land[i](impact); if (typeof r === 'number' && r === r) impact = clamp(r, 0, 1.5); }
        R.y = 0; R.vy = 0; R.air = false; R.vx = 0; R.speed = 0;
        // re-plant paws where they are (front first: they reached down further)
        for (let i = 0; i < 4; i++) { cur[LEGW[i]] = Math.min(cur[LEGW[i]], 0.85); }
        landAbsorb = impact; landT = 0;
        ev.land.impact = impact; emit('land', ev.land);
        gaitReset();
        if (pendingQueue) { const p = pendingQueue; pendingQueue = null; if (task && task.kind !== 'drop') finish(task, 'interrupted'); if (task && task.kind === 'drop') finish(task, 'interrupted'); begin(p); }
      }
    }
    let landAbsorb = 0, landT = 9;

    function plantAll() {
      // place the gait paws under the body where the legs actually are now
      MK.Skeleton.forward(sk, pose, W);
      const g = MK.IK.legIndex(sk);
      for (let i = 0; i < 4; i++) {
        const o = 16 * g[i].digit;
        gait.replant(i, W[o + 12], W[o + 14]);
      }
    }

    function carriedStep(dt, T) {
      carryT += dt;
      // M3 B0: dragTo() only stores the target; the grab point moves here and its velocity derives from the update dt,
      // so the swing no longer depends on the pointer-event rate. grabVX/VY = the M2 velocity filter as an EMA
      // (a = 0.5 per 1/60 s, τ = 1/(60 ln 2) s): bit-for-bit the M2 swing at 60 Hz with one dragTo per frame.
      const gdx = R.dragX - R.grabX, gdy = R.dragY - R.grabY;
      R.grabX = R.dragX; R.grabY = R.dragY;
      if (dt > 0) {
        const ea = Math.exp(-dt * GRAB_K), vxr = gdx / dt, vyr = gdy / dt;
        R.grabVX = R.grabVX * ea + (1 - ea) * vxr; R.grabVY = R.grabVY * ea + (1 - ea) * vyr;
        // c.pivot (read-only, for the carry pack): τ 35 ms smoothing, |ax| ≤ 1500 cm/s², -600 ≤ ay ≤ 1500
        const pa = Math.exp(-dt / 0.035);
        const nvx = pivot.vx * pa + (1 - pa) * vxr, nvy = pivot.vy * pa + (1 - pa) * vyr;
        pivot.ax = clamp((nvx - pivot.vx) / dt, -1500, 1500); pivot.ay = clamp((nvy - pivot.vy) / dt, -600, 1500);
        pivot.vx = nvx; pivot.vy = nvy;
      }
      pivot.x = R.grabX; pivot.y = R.grabY;
      // pendulum: the body hangs from the scruff; swing driven by the grab point's horizontal acceleration
      const ax = R.grabVX - R.pendVXPrev; R.pendVXPrev = R.grabVX;
      const Lp = 6;
      const g = 980;
      const accX = dt > 0 ? ax / dt : 0;
      if (!carriedReplace) {
        const a = -(g / Lp) * Math.sin(R.swing) - (accX / Lp) * Math.cos(R.swing) - 2.2 * R.swingV;
        R.swingV += clamp(a, -400, 400) * dt;
        R.swing = clamp(R.swing + R.swingV * dt, -1.0, 1.0);
        if (Math.abs(R.swing) >= 1.0) R.swingV *= 0.5;
      }
      R.grabVX *= Math.max(0, 1 - dt * 10); R.grabVY *= Math.max(0, 1 - dt * 10);
      R.yawRate = 0; R.speed = 0;
      // limp dangling pose
      T[P.hang] = 1; T[P.tLimp] = 1;
      T[P.hipZ] = 7.0; T[P.hipY] = 0; // body shifted along the (vertical) hanging axis so the stage box holds (kitten scale)
      T[P.eP] = 4 * D; T[P.e1] = 10 * D; T[P.e2] = 6 * D; T[P.eC] = 12 * D; T[P.eN] = 30 * D;
      T[P.hP] = 1.0; // head pitched down relative to the hanging body, so the face looks out at the viewer
      T[P.earBack] = 0.35; T[P.earOut] = 0.3; T[P.whisk] = -0.3; T[P.pupil] = 0.8; T[P.lidU] = 0.12;
      for (let i = 0; i < 4; i++) T[LEGW[i]] = 0; // legs handled by dangle IK
      for (let i = 0; i < HOOKS.carried.length; i++) HOOKS.carried[i](dt, T);
    }

    // ---------------------------------------------------------------- life layer
    function lifeStep(dt, T, tk) {
      const L = life;
      const asleep = posture === 'sleep' && cur[P.lidU] > 0.6;
      // petting (continuous)
      petSmooth += (petting - petSmooth) * Math.min(1, dt * 4);
      if (petting > 0.12) { petTime += dt; purrOffT = 0; } else { purrOffT += dt; if (purrOffT > purrOffDelay) petTime = 0; }
      const wantPurr = petTime > 0.35 && !R.carried && !R.air;
      if (wantPurr !== purring && (wantPurr || purrOffT > purrOffDelay)) { purring = wantPurr; ev.purr.on = purring; emit('purr', ev.purr); }
      const pet = purring ? Math.max(petSmooth, 0.5) : 0;
      if (!petReplace && pet > 0 && !R.carried) {
        T[P.lidU] = Math.max(T[P.lidU], 0.5 * pet); T[P.earBack] += 0.15 * pet; T[P.earOut] += 0.25 * pet;
        T[P.hP] -= 0.15 * pet; T[P.hR] += 0.18 * pet * Math.sin(time * 0.9); T[P.roll] += 0.06 * pet * Math.sin(time * 0.9);
        T[P.eN] += 6 * D * pet; T[P.tLift] = Math.max(T[P.tLift], posture === 'stand' ? 1.25 : T[P.tLift]);
        T[P.tTip] += 0.25 * Math.sin(time * 31) * pet; T[P.whisk] = -0.2; T[P.pupil] = 0.42;
        if (!tk && petTime > 4 && (posture === 'sit' || posture === 'loaf')) kneadTargets(T, petTime, 1);
      }
      for (let i = 0; i < HOOKS.pet.length; i++) HOOKS.pet[i](dt, T, petSmooth, petHandOn ? petHand : null, purring, tk);
      // breathing (awake ~33/min, asleep ~25/min, deeper)
      const rate = breathRate !== null ? breathRate / 60 : asleep ? 25 / 60 : purring ? 30 / 60 : 34 / 60;
      L.breath += dt * rate * 2 * PI;
      {   // M3: 'breath' { phase, dur, rate } at every breath-phase start (in = the rising half)
        const hb = Math.floor(L.breath / PI);
        if (hb !== breathHalf) { breathHalf = hb; ev.breath.phase = hb & 1 ? 'out' : 'in'; ev.breath.dur = rate > 0 ? 0.5 / rate : 0; ev.breath.rate = rate * 60; emit('breath', ev.breath); }
      }
      const ls = lifeScale;
      const br = Math.sin(L.breath) * ls * (breathAmp * breathDepth);
      T[P.eC] += (asleep ? 2.4 : 1.2) * D * br; T[P.e1] -= (asleep ? 1.4 : 0.6) * D * br; T[P.hipY] += 0.05 * br;
      // blinks
      L.blinkT -= dt;
      if (L.blinkT <= 0 && ls > 0) { L.blink = 1e-4; L.blinkT = 2 + rand() * 4; L.blinkDur = 0.13 + rand() * 0.06; if (rand() < 0.15) L.blinkT = 0.3; }
      let bl = 0;
      if (L.blink > 0) { L.blink += dt / L.blinkDur; bl = L.blink < 0.4 ? sstep(0, 0.4, L.blink) : 1 - sstep(0.4, 1, L.blink); if (L.blink >= 1) L.blink = 0; }
      const sb = L.slowBlink; if (!tk || tk.kind !== 'slowBlink') L.slowBlink *= Math.max(0, 1 - dt * 6);
      if (!asleep) {
        T[P.lidU] = Math.max(T[P.lidU], 0.78 * bl, 0.9 * sb);   // M2: a real slow blink nearly closes the eyes
        T[P.lidL] = Math.max(T[P.lidL], 0.5 * bl, 0.5 * sb);
      }
      // saccades + idle looking
      L.sacT -= dt;
      if (L.sacT <= 0) { L.sacT = 0.35 + rand() * 2.0; L.sacY = (rand() - 0.5) * 0.18; L.sacP = (rand() - 0.5) * 0.1; }
      L.idleLookT -= dt;
      if (L.idleLookT <= 0) { L.idleLookT = 1.5 + rand() * 4; L.idleY = (rand() - 0.5) * 1.2; L.idleP = (rand() - 0.3) * 0.25; }
      // curious head tilts (kitten flavour)
      L.tiltT -= dt;
      if (L.tiltT <= 0) { L.tiltT = 4 + rand() * 7; L.tiltTarget = rand() < 0.45 ? (rand() < 0.5 ? -1 : 1) * (10 + rand() * 10) * D : 0; }
      L.tilt += (L.tiltTarget - L.tilt) * Math.min(1, dt * 4);
      // look-at: desired gaze in the body frame
      let gy = L.idleY * ls, gp = L.idleP * ls;
      const wandering = tk && (tk.kind === 'wander' || tk.kind === 'walkPath');
      const lk = (taskLookForce && taskLookOn) ? taskLook : lookTarget ? look : taskLookOn ? taskLook : null;
      taskLookForce = false;
      if (lk && !asleep) {
        // target relative to the head position in the body frame
        const hx = W[16 * I.head + 12], hy = W[16 * I.head + 13], hz = W[16 * I.head + 14];
        const dx = lk[0] - hx, dy = lk[1] - hy, dz = lk[2] - hz;
        const c = Math.cos(R.yaw), s = Math.sin(R.yaw);
        const lx = c * dx - s * dz, lz = s * dx + c * dz; // world → body (inverse yaw)
        gy = Math.atan2(lx, lz); gp = -Math.atan2(dy, Math.hypot(lx, lz));
      }
      if (asleep || (tk && (tk.kind === 'groom' || tk.kind === 'stretch'))) { gy = 0; gp = 0; }
      // eyes lead (fast), head follows (slow, limited); the rest of the turn stays in the eyes (limited)
      const headYLim = R.carried ? 0.5 : wandering && lk === look ? 0.52 : 1.25, headPLim = 0.5;
      const hyT = clamp(gy * 0.85, -headYLim, headYLim), hpT = clamp(gp * 0.7, -headPLim, headPLim);
      const busyHead = tk && (tk.kind === 'groom' || tk.kind === 'shake');
      L.gazeY += (hyT - L.gazeY) * Math.min(1, dt * 3.2); L.gazeP += (hpT - L.gazeP) * Math.min(1, dt * 3.2);
      if (!busyHead && !asleep) {
        T[P.hY] += L.gazeY; T[P.hP] += L.gazeP;
        T[P.hY] += 0.03 * ls * nz(time * 0.7, L.noiseSeed); T[P.hP] += 0.02 * ls * nz(time * 0.9, L.noiseSeed + 3);
        T[P.hR] += L.tilt * ls * (lk ? 1 : 0.6) * (wandering ? 0.3 : 1);
      }
      const eyT = clamp(gy - cur[P.hY], -0.4, 0.4) + L.sacY * ls, epT = clamp(gp - cur[P.hP], -0.3, 0.3) + L.sacP * ls;
      L.eyeY += (eyT - L.eyeY) * Math.min(1, dt * 22); L.eyeP += (epT - L.eyeP) * Math.min(1, dt * 22);
      // ears: swivel toward the look target with independent timing, plus occasional flicks
      for (let e = 0; e < 2; e++) {
        L.earT[e] -= dt;
        if (L.earT[e] <= 0) { L.earT[e] = 1.5 + rand() * 6; L.earFlick[e] = ls; L.earFlickDir[e] = rand() < 0.5 ? -1 : 1; }
        L.earFlick[e] = Math.max(0, L.earFlick[e] - dt * 6);
      }
      // whiskers & tail tip
      L.whiskT -= dt; if (L.whiskT <= 0) { L.whiskT = 2 + rand() * 5; L.whiskTw = 1; }
      L.whiskTw = Math.max(0, L.whiskTw - dt * 5);
      T[P.whisk] += 0.25 * ls * Math.sin(L.whiskTw * PI);
      L.tipT -= dt; if (L.tipT <= 0) { L.tipT = 1.2 + rand() * 4; L.tipFlick = 1; L.tipDir = rand() < 0.5 ? -1 : 1; }
      L.tipFlick = Math.max(0, L.tipFlick - dt * 2.2);
      T[P.tTip] += 0.9 * ls * L.tipDir * Math.sin(L.tipFlick * PI * 2) * L.tipFlick;
      // weight shifts while standing/sitting
      L.shiftT -= dt;
      if (L.shiftT <= 0) { L.shiftT = 4 + rand() * 6; L.shiftX = (rand() - 0.5) * 0.7; L.shiftRoll = (rand() - 0.5) * 0.05; }
      if (!tk && (posture === 'stand' || posture === 'sit')) { T[P.hipX] += L.shiftX * ls; T[P.roll] += L.shiftRoll * ls; }
      // pupils
      if (tk && (tk.kind === 'crouch' || tk.kind === 'pounce' || tk.kind === 'bat')) T[P.pupil] = Math.max(T[P.pupil], 0.95);
      if (lk && !asleep && !purring) T[P.pupil] = Math.max(T[P.pupil], 0.6 + 0.15 * nz(time * 0.3, 7));
      // landing absorb (after a fall / drop)
      if (landT < 1) {
        landT += dt;
        const a = env(landT, 0, 0.05, 0.12, 0.6) * Math.min(1, landAbsorb + 0.3);
        T[P.hipY] -= 2.0 * a; T[P.eC] -= 6 * D * a; T[P.eN] -= 10 * D * a;
      }
      for (let i = 0; i < HOOKS.life.length; i++) HOOKS.life[i](dt, T, tk, asleep);
      // M3: anim.vocalize() overlay (mouth, head, ears, whiskers, eyes) on top of any task; never touches the root
      if (voc.on) {
        voc.t += dt;
        if (voc.t > voc.dur + 0.15) voc.on = false;
        else {
          const u = voc.t / voc.dur, ul = (voc.t + VOC_LEAD) / voc.dur, open = ul < 1 ? Math.min(0.32, VOC_GAIN * mouthOpen(voc.kind, ul)) : 0, e = env(voc.t, 0, 0.06, voc.dur, voc.dur + 0.15);
          T[P.jaw] = Math.max(T[P.jaw], open); T[P.hP] -= 0.16 * bump(-0.1, 1.1, u);
          T[P.earOut] += (-0.15 - T[P.earOut]) * e; T[P.whisk] += (0.5 - T[P.whisk]) * e;
          T[P.lidU] += (0.03 + 0.25 * open - T[P.lidU]) * e;
        }
      }
    }

    // ---------------------------------------------------------------- pose construction
    function buildPose(dt) {
      S.resetPose(pose);
      const c = cur;
      // root
      const hang = clamp(c[P.hang], 0, 1);
      if (R.carried || hang > 0.01) {
        // root rotation: swing (stage Z) * facing yaw * pitch (body hanging nose-up)
        M.quat.setAxisAngle(q0, M.Z_AXIS, -R.swing * hang);
        M.quat.setAxisAngle(q1, M.Y_AXIS, R.yaw * (1 - hang) + (0.3 + hangYaw) * hang);
        M.quat.multiply(qRoot, q0, q1);
        M.quat.setAxisAngle(q1, M.X_AXIS, -1.32 * hang);
        M.quat.multiply(qRoot, qRoot, q1);
      } else {
        M.quat.setAxisAngle(qRoot, M.Y_AXIS, R.yaw);
      }
      pose.rot[0] = qRoot[0]; pose.rot[1] = qRoot[1]; pose.rot[2] = qRoot[2]; pose.rot[3] = qRoot[3];
      pose.pos[0] = R.x; pose.pos[1] = R.y; pose.pos[2] = R.z;
      // gait-driven body motion: bob twice per cycle, roll/yaw following the legs, spine flex when turning
      const gw = gait.weight;
      const ph = gait.phase * 2 * PI;
      const trot = gait.gaitName === 'trot';
      const spdK = Math.min(1, gait.speed / 8 + 0.2);
      const bob = gw * (trot ? 0.25 : 0.14) * Math.cos(2 * ph) * spdK;
      const rollG = gw * (trot ? 0.04 : 0.065) * Math.sin(ph) * spdK;
      const yawG = gw * 0.065 * Math.sin(ph + 0.6) * Math.min(1, gait.speed / 12);
      // head/neck nod: the neck dips just after each fore paw lands (fore contacts at phase 0.27 / 0.77) and the
      // head counter-pitches part of it, so the eyes stay calmer than the neck (cats damp the bob, they don't lock it)
      const fc = 2 * ph - 2 * PI * 0.54;
      const nodK = gw * Math.min(1, gait.speed / 6) * (trot ? 0.7 : 1) * (1 - clamp(c[P.sitW], 0, 1));
      walkNod += (nodK * Math.cos(fc - 0.5) - walkNod) * Math.min(1, dt * 30);   // low-passed: a gait phase re-sync never pops the head
      walkSway += dt * gait.freq * PI * gw;   // half-stride-frequency sway clock (tail)
      if (walkSway > 2 * PI) walkSway -= 2 * PI;
      // M2 repair: glances at the floor ahead while walking (a kitten checks where it puts its paws every second or
      // two): smooth noise shaped into ~0.5-1 s looks down plus a small sideways look; fades out when slowing down
      const glK = gw * Math.min(1, gait.speed / 4) * (1 - clamp(c[P.sitW], 0, 1)) * (reduced ? 0.5 : 1);
      const gn = nz(time * 0.7, life.noiseSeed + 3);
      const gTarget = glK * sstep(0.05, 0.45, gn);
      walkGl += (gTarget - walkGl) * Math.min(1, dt * 7);
      const glY = glK * 0.16 * nz(time * 0.35, life.noiseSeed + 7);
      bendS += (clamp(R.yawRate * 0.1, -0.2, 0.2) - bendS) * Math.min(1, dt * 5);   // low-passed: the spine eases into turns
      const turnBend = bendS;
      const bend = c[P.bend] + turnBend;
      const roll = c[P.roll];
      // pelvis placement (body frame offset from rest)
      pose.pos[3 * I.pelvis] = c[P.hipX]; pose.pos[3 * I.pelvis + 1] = c[P.hipY] + bob - (trot ? 0.25 : 0.08) * gw; pose.pos[3 * I.pelvis + 2] = c[P.hipZ];
      applyDrop();
      S.forward(sk, pose, W);
      // spine: aim each segment by its world elevation; bend distributed; roll counter-rotates front/back
      AS[0] = c[P.eP], AS[1] = bend * 0.15 - yawG, AS[2] = roll + rollG, aimSpine(I.pelvis);
      MK.IK.fkBone(sk, pose, W, I.spine1);
      AS[0] = c[P.e1], AS[1] = bend * 0.42 - yawG * 0.3, AS[2] = roll * 0.8, aimSpine(I.spine1);
      MK.IK.fkBone(sk, pose, W, I.spine2);
      AS[0] = c[P.e2], AS[1] = bend * 0.72 + yawG * 0.3, AS[2] = roll * 0.6 + c[P.chestRoll] * 0.5, aimSpine(I.spine2);
      MK.IK.fkBone(sk, pose, W, I.chest);
      AS[0] = c[P.eC] - (trot ? 2 * D : 0) * gw, AS[1] = bend * 1.0 + yawG, AS[2] = roll * 0.4 + c[P.chestRoll] - rollG * 0.8, aimSpine(I.chest);
      MK.IK.fkBone(sk, pose, W, I.neck);
      // neck: world elevation, carries part of the head yaw
      AS[0] = c[P.eN] - c[P.hP] * 0.35 - 0.16 * walkNod - 0.12 * walkGl, AS[1] = bend * 1.15 + c[P.hY] * 0.4 + yawG * 0.6 + glY * 0.4, AS[2] = c[P.hR] * 0.3, aimSpine(I.neck);
      MK.IK.fkBone(sk, pose, W, I.head);
      // head: absolute orientation in the body frame (stabilised: independent of the bob/pitch of the body)
      const hp = c[P.hP] + 0.26 * walkGl, hy = bend * 1.25 + c[P.hY] + glY, hr = c[P.hR];
      // head forward = rest head direction rotated by pitch/yaw
      const e = RS.eH - hp - 0.075 * walkNod;   // M2 repair: a visible nod (was 0.03: the head looked locked)
      AS[0] = e, AS[1] = hy, AS[2] = hr + 0.5 * rollG, aimSpine(I.head);
      S.forward(sk, pose, W);
      reachGuard(dt, hang);
      // face
      earDt = dt; faceBones(c);
      // legs
      legs(dt, c, hang);
      // tail
      tail(dt, c, hang);
      walkProbe();
      pose.pupil = clamp(c[P.pupil], 0, 1);
      pose.whiskers = clamp(c[P.whisk], -1, 1);
      pose.furPuff = clamp(c[P.puff], 0, 1);
      // carried: put the scruff exactly at the grab point
      if (R.carried || hang > 0.01) placeCarried(hang);
      S.forward(sk, pose, W);
    }

    // Keep every ground paw reachable: if a planted paw is beyond comfortable reach (front legs are almost
    // straight when standing), lower the whole body just enough. Rises back slowly when no longer needed.
    let drop = 0; const needLeg = [0, 0, 0, 0], slideX = [0, 0];
    function reachGuard(dt, hang) {
      if (hang > 0.01 || R.air || R.carried) { drop = Math.max(0, drop - dt * 4); slideX[0] = Math.max(0, slideX[0] - dt * 2); slideX[1] = Math.max(0, slideX[1] - dt * 2); return; }
      const g = MK.IK.legIndex(sk);
      let need = 0;
      fwdW[0] = Math.sin(R.yaw); fwdW[1] = 0; fwdW[2] = Math.cos(R.yaw);
      for (let i = 0; i < 4; i++) {
        if (cur[LEGW[i]] > 0.3) continue;
        const L = gait.legs[i];
        if (i < 2) scapula(i, L.out[0], L.out[2]);   // the shoulder blade swings toward the paw first
        else MK.IK.fkBone(sk, pose, W, g[i].upper);
        const o = 16 * g[i].upper;
        const dx = L.out[0] - W[o + 12], dy = W[o + 13] - L.out[1], dz = L.out[2] - W[o + 14];
        const h2 = dx * dx + dz * dz;
        // what solveLeg can reach: the 2-bone chain plus the metapodial rotating onto the line near full reach
        const maxEff = 0.975 * (g[i].l1 + g[i].l2) + 0.9 * g[i].l3;
        const v = Math.sqrt(Math.max(0, maxEff * maxEff - h2));
        let nd = dy - v;
        if (i < 2) {
          // M2 AN1: a fore paw at the edge of its reach first slides its shoulder blade further down the ribcage
          // (up to 0.6 cm, eases back at 2 cm/s); only what is left lowers the whole body
          // the settled sit holds the reference blade (G4): a slide left from the stand/walk eases out there
          if (cur[P.sitW] > 0.9 && nd <= 0.0005) slideX[i] = Math.max(0, slideX[i] - dt * 2);
          for (let it = 0; it < 3 && nd > 0.0005 && slideX[i] < 0.6; it++) { slideX[i] = Math.min(0.6, slideX[i] + nd * 1.3); scapula(i, L.out[0], L.out[2]); const dy2 = W[o + 13] - L.out[1], dx2 = L.out[0] - W[o + 12], dz2 = L.out[2] - W[o + 14]; nd = dy2 - Math.sqrt(Math.max(0, maxEff * maxEff - dx2 * dx2 - dz2 * dz2)); }
          if (nd <= 0.0005 && nd > -0.02) nd = 0;
          if (nd < -0.02 && drop <= 0) slideX[i] = Math.max(0, slideX[i] - Math.min(dt * 2, -nd - 0.02));   // never trade the slide back for a body drop (ratchet)
        }
        if (nd > 0) { need = Math.max(need, nd); if (nd > needLeg[i]) needLeg[i] = nd; }
      }
      const prev = drop;
      // repair2 core: after a pack kind (until the next settled home sit) the body lowers at most 0.2 cm per frame
      // (12 cm/s); a paw left far out by a pack pose (curl, loaf, landing) used to drop the whole kitten up to 2 cm in
      // ONE frame. The paw then reaches over a few frames. M2 runs never set packTouch (bit-identical).
      if (need > 0.0005) drop = prev + (packTouch ? Math.min(need, 12 * dt) : need); else drop = Math.max(0, prev - dt * 1.5);
      drop = Math.min(drop, 2);
      if (drop > dropMax) { dropMax = drop; dropAt = state + '@' + time.toFixed(2); }
      if (drop !== prev) { pose.pos[3 * I.pelvis + 1] -= drop - prev; S.forward(sk, pose, W); }
    }
    // debug.walk (M2 I3): last cruise-walk values, published once per gait cycle while walking steadily
    const dbgWalk = { ride: { pelvis: 0, shoulder: 0 }, drop: 0, foreExt: [0, 0], stride: 0, freq: 0, liftF: 0, liftH: 0, speed: 0, n: 0 };
    const wk = { ph: 0, liftF: 0, liftH: 0, pel: 0, sh: 0, drop: 0, fe0: 0, fe1: 0, n: 0 };
    function walkProbe() {
      if (posture !== 'stand' || R.air || R.carried || gait.weight < 0.9 || gait.gaitName !== 'walk' || Math.abs(R.speed) < 3) { wk.n = 0; wk.liftF = wk.liftH = 0; return; }
      const g = MK.IK.legIndex(sk);
      for (let i = 0; i < 4; i++) { const h = W[16 * g[i].digit + 13] - RS.pawY; if (i < 2) { if (h > wk.liftF) wk.liftF = h; } else if (h > wk.liftH) wk.liftH = h; }
      wk.pel += W[16 * I.pelvis + 13]; wk.sh += 0.5 * (W[16 * I.scapulaL + 13] + W[16 * I.scapulaR + 13]) - cur[P.scapS] * W[16 * I.chest + 5]; wk.drop = Math.max(wk.drop, drop);   // withers = blade top minus its slide
      for (let i = 0; i < 2; i++) {
        const a = 16 * g[i].upper, b = 16 * g[i].lower2 || 0;
        const hb = 16 * (i === 0 ? I.handL : I.handR);
        const e = Math.hypot(W[a + 12] - W[hb + 12], W[a + 13] - W[hb + 13], W[a + 14] - W[hb + 14]) / (g[i].l1 + g[i].l2);
        // mid-stance only: phase within the middle third of the stance
        const p = gait.legPhase(i);
        if (gait.legs[i].planted && p > gait.duty * 0.33 && p < gait.duty * 0.67) { if (i === 0) wk.fe0 = Math.max(wk.fe0, e); else wk.fe1 = Math.max(wk.fe1, e); }
        void b;
      }
      wk.n++;
      if (gait.phase < wk.ph && wk.n > 5) {
        dbgWalk.ride.pelvis = wk.pel / wk.n; dbgWalk.ride.shoulder = wk.sh / wk.n; dbgWalk.drop = wk.drop;
        dbgWalk.foreExt[0] = wk.fe0; dbgWalk.foreExt[1] = wk.fe1; dbgWalk.freq = gait.freq; dbgWalk.speed = Math.abs(R.speed);
        dbgWalk.stride = Math.abs(R.speed) / gait.freq; dbgWalk.liftF = wk.liftF; dbgWalk.liftH = wk.liftH; dbgWalk.n++;
        wk.n = 0; wk.pel = wk.sh = wk.drop = wk.fe0 = wk.fe1 = wk.liftF = wk.liftH = 0;
      }
      wk.ph = gait.phase;
    }
    let dropMax = 0, dropAt = '', allPlYaw = 0, bendS = 0, walkNod = 0, walkGl = 0, walkSway = 0, earSwS = [0, 0];
    // scapula pitch for fore leg i from the paw's stage position (also used by legs())
    function scapula(i, px, pz) {
      const g = MK.IK.legIndex(sk)[i], so = 16 * g.upper, sgn = i === 0 ? 1 : -1;
      MK.IK.fkBone(sk, pose, W, g.top); MK.IK.fkBone(sk, pose, W, g.upper);
      const dz = (px - W[so + 12]) * fwdW[0] + (pz - W[so + 14]) * fwdW[2];
      const sx = -(TUNE.scapGain + (TUNE.walkScapGain - TUNE.scapGain) * gait.weight) * Math.atan2(dz, 3.5) - 0.25 * cur[P.scapLift] + cur[P.scapP];
      (EU[0] = sx, EU[1] = 0, EU[2] = sgn * 0.05 * cur[P.scapLift], setLocalEuler(g.top));
      pose.pos[3 * g.top + 1] = cur[P.scapS] * (1 - clamp(cur[P.sitW], 0, 1)) - slideX[i];
      // the sit holds the reference shoulder blade, except for a paw raised high (bat, groom): then it swings free
      const raise = clamp(cur[LEGW[i]], 0, 1) * sstep(1.5, 3.5, cur[LEGY[i]] - RS.pawY);
      const sw = clamp(cur[P.sitW], 0, 1) * (1 - raise);
      if (sw > 0.001) nlerpRot(g.top, i === 0 ? SIT.scapL : SIT.scapR, sw);
      MK.IK.fkBone(sk, pose, W, g.top); MK.IK.fkBone(sk, pose, W, g.upper);
    }
    function applyDrop() { if (drop > 0) pose.pos[3 * I.pelvis + 1] -= drop; }

    // q = qY * qX * qZ (same convention as MK.math.quat.fromEuler / Skeleton.setEuler), written straight
    // into the pose. Angles come through the scratch EU[] so no doubles are boxed on the call.
    const EU = new Float64Array(3);
    function setLocalEuler(i) {
      const x = EU[0], y = EU[1], z = EU[2];
      const cx = Math.cos(x * 0.5), sx = Math.sin(x * 0.5), cy = Math.cos(y * 0.5), sy = Math.sin(y * 0.5);
      const cz = Math.cos(z * 0.5), sz = Math.sin(z * 0.5);
      const ax = cy * sx, ay = sy * cx, az = -sy * sx, aw = cy * cx;
      const r = pose.rot, o = 4 * i;
      r[o] = ax * cz + ay * sz; r[o + 1] = ay * cz - ax * sz; r[o + 2] = aw * sz + az * cz; r[o + 3] = aw * cz - az * sz;
    }

    // pose.rot[i] ← nlerp(pose.rot[i], q, t) (shortest arc)
    function nlerpRot(i, q, t) {
      const r = pose.rot, o = 4 * i;
      const d = r[o] * q[0] + r[o + 1] * q[1] + r[o + 2] * q[2] + r[o + 3] * q[3], sg = d < 0 ? -1 : 1;
      let x = r[o] + (sg * q[0] - r[o]) * t, y = r[o + 1] + (sg * q[1] - r[o + 1]) * t, z = r[o + 2] + (sg * q[2] - r[o + 2]) * t, w = r[o + 3] + (sg * q[3] - r[o + 3]) * t;
      const l = 1 / (Math.sqrt(x * x + y * y + z * z + w * w) || 1);
      r[o] = x * l; r[o + 1] = y * l; r[o + 2] = z * l; r[o + 3] = w * l;
    }
    let earDt = 1 / 60;
    function faceBones(c) {
      const L = life;
      (EU[0] = clamp(c[P.jaw], 0, 0.7), EU[1] = 0, EU[2] = 0, setLocalEuler(I.jaw));
      // tongue: rides on the jaw; licking pushes it forward and curls the tip up
      const to = clamp(c[P.tongueOut], 0, 1);
      (EU[0] = clamp(c[P.tongue], -0.3, 0.6) - 0.25 * to, EU[1] = 0, EU[2] = 0, setLocalEuler(I.tongue));
      pose.pos[3 * I.tongue + 2] = 1.1 * to; pose.pos[3 * I.tongue + 1] = 0.1 * to;
      (EU[0] = L.eyeP, EU[1] = L.eyeY, EU[2] = 0, setLocalEuler(I.eyeL)); (EU[0] = L.eyeP, EU[1] = L.eyeY, EU[2] = 0, setLocalEuler(I.eyeR));
      const lu = clamp(c[P.lidU], 0, 1) * 0.78, ll = clamp(c[P.lidL], 0, 1) * 0.62;
      // upper lid follows the gaze a little (realistic lid–eye coupling)
      (EU[0] = lu + L.eyeP * 0.4, EU[1] = 0, EU[2] = 0, setLocalEuler(I.lidUpperL)); (EU[0] = lu + L.eyeP * 0.4, EU[1] = 0, EU[2] = 0, setLocalEuler(I.lidUpperR));
      (EU[0] = -ll, EU[1] = 0, EU[2] = 0, setLocalEuler(I.lidLowerL)); (EU[0] = -ll, EU[1] = 0, EU[2] = 0, setLocalEuler(I.lidLowerR));
      // ears: swivel toward where the kitten looks (each ear its own lag), flatten back, flick
      const back = clamp(c[P.earBack], 0, 1), out = clamp(c[P.earOut], -0.4, 1);
      for (let e = 0; e < 2; e++) {
        const sgn = e === 0 ? 1 : -1;
        const swT = clamp(L.gazeY * (e === 0 ? 0.55 : 0.45), -0.32, 0.32) + 0.12 * lifeScale * nz(time * 0.5 + e * 17, L.noiseSeed + 11 + e);
        earSwS[e] += (swT - earSwS[e]) * Math.min(1, earDt * (e === 0 ? 7 : 5.5));   // each ear lags the gaze a little
        const sw = earSwS[e];
        const fl = L.earFlick[e] * L.earFlickDir[e] * 0.35 * Math.sin(L.earFlick[e] * PI * 3);
        const bounce = 0.07 * walkNod * (e === 0 ? 1 : 0.85);   // pinnae bounce with the head nod
        (EU[0] = -0.9 * back - 0.08 * Math.abs(fl) + bounce, EU[1] = sgn * (-0.45 * out) + sw + fl + sgn * 0.04 * walkNod, EU[2] = sgn * (-0.35 * back - 0.15 * out), setLocalEuler(e === 0 ? I.earL : I.earR));
      }
    }

    const swingDigit = new Float64Array(3);
    const LO = MK.IK.legOpts;
    const sitDig = new Float64Array(3);
    const META = new Float64Array(1);
    function legs(dt, c, hang) {
      // body forward/up in world for the legs' metapodial plane (heading of the root, ignoring body pitch)
      if (hang > 0.01) {
        toWorldDir(fwdW, 0, 0, 1); toWorldDir(upW, 0, 1, 0);
      } else {
        fwdW[0] = Math.sin(R.yaw); fwdW[1] = 0; fwdW[2] = Math.cos(R.yaw); upW[0] = 0; upW[1] = 1; upW[2] = 0;
      }
      const g = MK.IK.legIndex(sk);
      for (let i = 0; i < 4; i++) {
        const front = i < 2;
        const sgn = i % 2 === 0 ? 1 : -1;
        const L = gait.legs[i];
        // ground target from the planner (stage space)
        pawW[0] = L.out[0]; pawW[1] = L.out[1]; pawW[2] = L.out[2];
        let meta = front ? c[P.metaF] : c[P.metaH];
        let dig = null;
        const u = L.u;
        if (u > 0) {
          // swing shaping: front paw curls back (pads up) then the wrist extends before touchdown;
          // hind: hock flexes and the foot comes forward under the body
          const curl = Math.pow(Math.sin(PI * Math.min(1, u / 0.82)), 1.2);
          if (front) {
            meta = meta + (-1.05 - meta) * curl + 0.3 * bump(0.72, 1, u);
            swingDigit[0] = fwdW[0] * (-0.6 * curl + (1 - curl)) - upW[0] * (0.2 + 0.6 * curl);
            swingDigit[1] = fwdW[1] * (-0.6 * curl + (1 - curl)) - upW[1] * (0.2 + 0.6 * curl);
            swingDigit[2] = fwdW[2] * (-0.6 * curl + (1 - curl)) - upW[2] * (0.2 + 0.6 * curl);
          } else {
            meta = meta + (-0.15 - meta) * curl;
            swingDigit[0] = fwdW[0] * (1 - 0.7 * curl) - upW[0] * (0.2 + 0.8 * curl);
            swingDigit[1] = fwdW[1] * (1 - 0.7 * curl) - upW[1] * (0.2 + 0.8 * curl);
            swingDigit[2] = fwdW[2] * (1 - 0.7 * curl) - upW[2] * (0.2 + 0.8 * curl);
          }
          dig = swingDigit;
        }
        // M2 repair: a releasing override (target weight 0, e.g. the sit tuck while getting up) is faded out over the
        // leg's next swing so the paw lands exactly on its gait spot; after that touchdown the leftover weight is
        // dropped (it used to decay exponentially through the stance and slide the planted paw up to 0.45 cm)
        if (tgt[LEGW[i]] < 0.005 && c[LEGW[i]] > 0 && hang <= 0.01 && !R.air && !R.carried && task && KINDS[task.kind].flags.loco) {
          if (L.u > 0) {
            if (!relOn[i]) { relOn[i] = 1; relW0[i] = c[LEGW[i]]; }
            // smooth to 0 at touchdown, but never faster than 4/s (A14: the paw's extra travel stays small per frame)
            const cap = Math.max(relW0[i] * (1 - sstep(0, 1, L.u)), c[LEGW[i]] - 2.5 * dt);
            if (c[LEGW[i]] > cap) { c[LEGW[i]] = cap; vel[LEGW[i]] = 0; }
          } else if (relOn[i] && L.planted) { relLand[i] = c[LEGW[i]] > 0.001 ? 1 : 0; if (!relLand[i]) { c[LEGW[i]] = 0; vel[LEGW[i]] = 0; } }
        } else if (tgt[LEGW[i]] >= 0.005) relOn[i] = 0;
        // override (body-frame) target
        const w = clamp(c[LEGW[i]], 0, 1);
        if (w > 0.001 || hang > 0.01 || R.air) {
          let ox = c[LEGX[i]], oy = c[LEGY[i]], oz = c[LEGZ[i]], om = c[LEGM[i]];
          let ww = w;
          if (hang > 0.01 && !dangleOff) {
            // dangling: paws hang below the shoulders/hips (in the world), relaxed, slightly swinging
            const top = front ? g[i].upper : g[i].upper;
            const o = 16 * top;
            // scruff reflex: front legs hang loosely, hind legs tuck up toward the belly
            const reach = front ? 3.3 : 2.9;
            const sw = R.swing * 0.5;
            v2[0] = W[o + 12] + Math.sin(sw) * reach * 0.5 + (front ? 0.4 : 0.6) * sgn; v2[1] = W[o + 13] - reach * Math.cos(sw * 0.5); v2[2] = W[o + 14] + (front ? 1.2 : 3.2);
            for (let k = 0; k < 3; k++) pawW[k] = pawW[k] + (v2[k] - pawW[k]) * hang;
            meta = meta + ((front ? 0.15 : 0.3) - meta) * hang;
            dig = null; ww = 0;
          }
          if (ww > 0.001) {
            toWorldPoint(v3, ox, oy, oz);
            // lift arc while the paw travels between ground and override target
            const arc = 4 * ww * (1 - ww) * 0.8;
            v3[1] += arc * (R.air ? 0 : 1);
            // (a released override fades its height first, so the paw sets down on the floor: no pop at touchdown)
            const wy = !relOn[i] ? ww : L.u > 0 ? ww * (1 - sstep(0, 0.5, L.u)) : relLand[i] ? 0 : ww;
            for (let k = 0; k < 3; k++) pawW[k] = pawW[k] + (v3[k] - pawW[k]) * (k === 1 ? wy : ww);
            meta = meta + (om - meta) * ww;
            const dm = c[LEGD[i]];
            if (dm > 0.01) {
              // tucked / curled digits: point back under (1) or up toward the face (2)
              const a = clamp(dm, 0, 2);
              digW[0] = fwdW[0] * (1 - a) - upW[0] * (a > 1 ? -0.6 : 0.4);
              digW[1] = fwdW[1] * (1 - a) - upW[1] * (a > 1 ? -0.6 : 0.4);
              digW[2] = fwdW[2] * (1 - a) - upW[2] * (a > 1 ? -0.6 : 0.4);
              dig = digW;
            }
          }
        }
        // M2 repair: a released override still weighing on a paw that just landed: plant the paw where it is (the
        // blended spot, x/z) and drop the weight - no slide through the stance, no jump this frame
        if (relLand[i]) { relLand[i] = 0; gait.replant(i, pawW[0], pawW[2]); c[LEGW[i]] = 0; vel[LEGW[i]] = 0; }
        // scapula: rotates with the leg (shoulder-blade roll visible at the withers); lifted in a crouch
        if (front) scapula(i, pawW[0], pawW[2]);
        META[0] = meta;
        // sit hold: the reference pose's wrist/hock angles and elbow/knee planes (G4)
        const swl = clamp(c[P.sitW], 0, 1) * (1 - (L.u > 0 ? 1 : 0)) * (i >= 2 ? 1 : 1 - sstep(0, 0.5, clamp(c[LEGW[i]], 0, 1)));
        LO.adapt[i] = 1 - swl; LO.poleW[i] = swl;
        // G4 (M2 AN3): the reference sit's fore knuckles rest 0.05 cm above the walking paw height
        if (front && swl > 0 && L.planted) pawW[1] += (SIT.fk[1] - RS.pawY) * swl;
        // ... and its digits point as the reference's (fingers/toes [0, -0.1, 1] in the body frame)
        if (swl > 0.001 && !dig) { const k = 0.0995037, c = 0.995037; toWorldDir(sitDig, 0, -k * swl, c); dig = sitDig; }
        if (swl > 0) { const pv = SIT.poles[i]; toWorldDir(v2, pv[0], pv[1], pv[2]); LO.pole[3 * i] = v2[0]; LO.pole[3 * i + 1] = v2[1]; LO.pole[3 * i + 2] = v2[2]; }
        // repair2 core (CARRY 4): while carried (or airborne after a pack kind) the knee / elbow keeps its side: the
        // default pole (knee forward, elbow back) gets last frame's knee direction added, so a folded leg whose paw passes
        // near the hip (root->wrist axis along the pole: degenerate) no longer flips the knee in one frame. In a steady
        // pose last frame's knee lies along the default pole's projection, so the solved knee is unchanged.
        const kh = R.carried || (R.air && packTouch);
        if (kh && kneeOk[i]) {
          const sg = front ? -1 : 1, pu = front ? -0.5 : 0.05;
          for (let k = 0; k < 3; k++) { const d = fwdW[k] * sg + upW[k] * pu; v2[k] = swl > 0 ? d + (LO.pole[3 * i + k] - d) * swl : d; }
          const n = Math.hypot(v2[0], v2[1], v2[2]);
          for (let k = 0; k < 3; k++) LO.pole[3 * i + k] = v2[k] + n * kneeLast[3 * i + k];
          LO.poleW[i] = 1;
        }
        MK.IK.solveLeg(sk, pose, W, i, pawW, fwdW, upW, META, dig);
        if (kh) {
          const ko = 16 * g[i].lower, ro = 16 * g[i].upper;
          const kx = W[ko + 12] - W[ro + 12], ky = W[ko + 13] - W[ro + 13], kz = W[ko + 14] - W[ro + 14], kn = Math.hypot(kx, ky, kz);
          if (kn > 1e-6) { kneeLast[3 * i] = kx / kn; kneeLast[3 * i + 1] = ky / kn; kneeLast[3 * i + 2] = kz / kn; kneeOk[i] = 1; }
        } else kneeOk[i] = 0;
        // toe spread (stretch, bat, knead): digits roll outward a little
        if (c[P.spread] > 0.02) {
          M.quat.setAxisAngle(q1, M.Z_AXIS, -sgn * 0.25 * c[P.spread]);
          const di = g[i].digit;
          qTmp[0] = pose.rot[4 * di]; qTmp[1] = pose.rot[4 * di + 1]; qTmp[2] = pose.rot[4 * di + 2]; qTmp[3] = pose.rot[4 * di + 3];
          M.quat.multiply(qTmp, qTmp, q1);
          pose.rot[4 * di] = qTmp[0]; pose.rot[4 * di + 1] = qTmp[1]; pose.rot[4 * di + 2] = qTmp[2]; pose.rot[4 * di + 3] = qTmp[3];
          MK.IK.fkBone(sk, pose, W, di);
        }
      }
    }

    function tail(dt, c, hang) {
      // targets per segment (local pitch X, yaw Y). Base compensates the pelvis so tLift is relative to horizontal.
      const pelvisElev = c[P.eP] - RS.eP;
      const lift = c[P.tLift], curl = c[P.tCurl], side = c[P.tSide], wrap = c[P.tWrap], tip = c[P.tTip], limp = clamp(c[P.tLimp], 0, 1);
      const yr = R.yawRate, spd = R.speed;
      const ti0 = I.tail1;
      for (let k = 0; k < 8; k++) {
        const f = k / 7;
        // S-curve when up: base lifts, middle eases back, tip curls forward (content)
        // base sets the angle; segments 1-4 bend slightly (S), the tip hooks forward (content "question mark")
        const up = clamp((lift - 0.2) / 0.6, 0, 1);
        let px = k === 0 ? lift + pelvisElev : k < 4 ? curl * (0.35 - 0.9 * up) : k < 6 ? curl * 0.6 : curl * (0.6 + 1.6 * up);
        // wrap: the tail lies on the floor and sweeps around the body (sit/loaf/sleep)
        if (k > 0) px -= 0.32 * clamp(tailAbsWrap ? Math.abs(wrap) : wrap, 0, 1); // droop (c.tailAbsWrap: |wrap|, M3 rest): the floor contact below keeps it lying on the floor
        let py = (k === 0 ? side : 0) + wrap * (k === 0 ? 0.35 : 0.33 + 0.05 * f);
        if (k >= 5) py += tip * (0.3 + 0.4 * (k - 5));
        if (k >= 5) px += Math.abs(tip) * 0.15;
        // home sit: the look team's curled tail (model-poses), blended in with the sit
        const sw = clamp(c[P.sitW], 0, 1);
        if (sw > 0.001) { px += (SIT.tailE[2 * k] - px) * sw; py += (SIT.tailE[2 * k + 1] - py) * sw; if (k >= 5) py += tip * (0.3 + 0.4 * (k - 5)) * sw; }
        // inertia: lags opposite to turning and to the direction of travel
        py += -yr * 0.05 * f;
        px += -Math.abs(spd) * 0.002 * f;
        if (walkNod !== 0 || gait.weight > 0.01) {
          const gwT = gait.weight * Math.min(1, gait.speed / 6) * (1 - clamp(c[P.sitW], 0, 1)) * (1 - limp);
          // M2 repair: a livelier walking tail - wider sway travelling down the chain, a slowly changing tip curl and
          // a carriage that drifts between proud-up and relaxed (it read as a frozen question mark)
          py += gwT * (k === 0 ? 0.15 : 0.07) * Math.sin(walkSway - 0.6 * k);
          px += gwT * 0.04 * Math.sin(2 * walkSway - 0.7 * k);
          if (k === 0) px -= gwT * 0.14 * (0.5 + 0.5 * nz(time * 0.22, life.noiseSeed + 11));
          if (k >= 5) { const tc = nz(time * 0.5, life.noiseSeed + 13); px += gwT * 0.3 * tc; py += gwT * 0.18 * tc; }
        }
        // limp (carried): hangs down and tucks forward between the hind legs
        if (limp > 0.01) {
          px = px + ((k === 0 ? -1.05 : k < 3 ? 0.42 : 0.3) - px) * limp; // tail hangs, then curls forward under the belly
          py = py + (0.06 - py) * limp;
        }
        // spring-damper per segment (under-damped: overlap/follow-through)
        const om = 14 - 6 * f, ze = 0.55;
        tailVX[k] += (-2 * ze * om * tailVX[k] - om * om * (tailX[k] - px)) * dt; tailX[k] += tailVX[k] * dt;
        tailVY[k] += (-2 * ze * om * tailVY[k] - om * om * (tailY[k] - py)) * dt; tailY[k] += tailVY[k] * dt;
        tailX[k] = clamp(tailX[k], -2.2, 2.2); tailY[k] = clamp(tailY[k], -1.6, 1.6);
        (EU[0] = tailX[k], EU[1] = tailY[k], EU[2] = 0, setLocalEuler(ti0 + k));
        if (sw > 0.001) {
          // exact model-poses rotation (incl. its twist) with the spring's deviation from it applied on top
          const o = 4 * (ti0 + k);
          qTmp[0] = pose.rot[o]; qTmp[1] = pose.rot[o + 1]; qTmp[2] = pose.rot[o + 2]; qTmp[3] = pose.rot[o + 3];
          (EU[0] = tailX[k] - SIT.tailE[2 * k], EU[1] = tailY[k] - SIT.tailE[2 * k + 1], EU[2] = 0, setLocalEuler(ti0 + k));
          q1[0] = pose.rot[o]; q1[1] = pose.rot[o + 1]; q1[2] = pose.rot[o + 2]; q1[3] = pose.rot[o + 3];
          q0[0] = SIT.tailQ[4 * k]; q0[1] = SIT.tailQ[4 * k + 1]; q0[2] = SIT.tailQ[4 * k + 2]; q0[3] = SIT.tailQ[4 * k + 3];
          M.quat.multiply(q1, q0, q1);
          pose.rot[o] = qTmp[0]; pose.rot[o + 1] = qTmp[1]; pose.rot[o + 2] = qTmp[2]; pose.rot[o + 3] = qTmp[3];
          nlerpRot(ti0 + k, q1, sw);
        }
        MK.IK.fkBone(sk, pose, W, ti0 + k);
        // floor contact: keep the segment end above the floor (pitch it up)
        // (repair2 core, CARRY request 1: after a carry, while the body still un-hangs (hang > 0.01, not carried), the
        // contact acts at any hang, rate-limited to 0.05 rad per segment per frame, so the tail no longer sits under the
        // floor until hang crosses 0.5 and then jumps 1-3 cm in one frame. With no hang it is the M2 contact, unchanged.)
        const lowHang = hang <= 0.01;
        if (hang < 0.5 || !R.carried) {
          MK.Skeleton.tailWorld(sk, W, ti0 + k, v0);
          const floorY = R.y * 0 + 0.55 + (pose.pos[1] > 0 ? -pose.pos[1] * 0 : 0);
          if (v0[1] - pose.pos[1] < floorY) {
            const lenK = sk.length[ti0 + k];
            const dy = floorY - (v0[1] - pose.pos[1]);
            const add = Math.min(lowHang ? 1.2 : 0.05, dy / lenK);
            tailX[k] += add; if (tailVX[k] < 0) tailVX[k] = 0;
            (EU[0] = tailX[k], EU[1] = tailY[k], EU[2] = 0, setLocalEuler(ti0 + k));
            MK.IK.fkBone(sk, pose, W, ti0 + k);
          }
        }
      }
    }

    function placeCarried(hang) {
      // translate the root so the scruff (dorsal neck, just behind the head) sits at the grab point
      S.forward(sk, pose, W);
      const o = 16 * I.neck;
      // scruff = neck tail end, 1.6 cm dorsal (local +Y)
      const lx = 0, ly = 1.6, lz = 0;
      const hx = sk.tail[3 * I.neck] - sk.head[3 * I.neck], hy = sk.tail[3 * I.neck + 1] - sk.head[3 * I.neck + 1], hz = sk.tail[3 * I.neck + 2] - sk.head[3 * I.neck + 2];
      const px = hx * 0.75 + lx, py = hy * 0.75 + ly, pz = hz * 0.75 + lz;
      const sx = W[o] * px + W[o + 4] * py + W[o + 8] * pz + W[o + 12];
      const sy = W[o + 1] * px + W[o + 5] * py + W[o + 9] * pz + W[o + 13];
      const sz = W[o + 2] * px + W[o + 6] * py + W[o + 10] * pz + W[o + 14];
      if (R.carried) {
        const tx = R.grabX - (sx - pose.pos[0]), ty = R.grabY - (sy - pose.pos[1]);
        R.x = tx; R.y = Math.max(0, ty); R.z = 0;
        pose.pos[0] = R.x; pose.pos[1] = R.y; pose.pos[2] = -(sz - pose.pos[2]) * 0;
      }
    }

    // ---------------------------------------------------------------- public object
    const api = {
      pose,
      world: W,
      skeleton: sk,
      get state() { return state; },
      get position() { posOut.x = R.x; posOut.y = R.y; posOut.z = R.z; return posOut; },
      get facing() { return R.yaw; },
      get busy() { return !!task || !!pendingQueue; },
      get posture() { return posture; },
      get time() { return time; },
      gait,
      update(dt) {
        dt = num(dt, 0);
        if (dt < 0) dt = 0;
        if (dt > 0.05) dt = 0.05;
        // sub-step for stable springs / physics (≤ 1/60 s)
        const n = Math.max(1, Math.ceil(dt / (1 / 60) - 1e-9));
        const h = dt / n;
        for (let i = 0; i < n; i++) { step(h); if (i < n - 1) buildPose(h); }
        buildPose(h);
        if (pendingQueue && !R.air && !R.carried && !task) { const p = pendingQueue; pendingQueue = null; begin(p); }
        return pose;
      },
      setBounds(a, b) {
        a = num(a, -1e6); b = num(b, 1e6);
        if (b < a) { const t = a; a = b; b = t; }
        minX = a; maxX = b;
        // re-clamp an active walkPath / wander (the closed loop absorbs the change; no teleport)
        if (task && task.wd) { const w = task.wd; for (let i = w.seg; i < w.pts.length; i++) w.pts[i] = clamp(w.pts[i], wMin(), wMax()); if (task.kind === 'wander') { homeX = clamp(homeX, minX, maxX); w.pts[w.pts.length - 1] = homeX; } }
      },
      /** Re-targets the return of an active wander (stage cm); otherwise just remembered. */
      setHome(x) {
        if (!Number.isFinite(x)) return;
        homeX = clamp(x, minX, maxX);
        if (task && task.kind === 'wander' && task.wd) { task.wd.pts[task.wd.pts.length - 1] = homeX; task.wd.rehome = true; dbgW.homeX = homeX; }   // (re-homed: exempt from A1, walks — no catch-up trot)
      },
      /** true iff request(kind) is implemented (reduced-motion remaps count). */
      supports(kind) {
        if (typeof kind !== 'string' || !KINDS[kind] || kind === 'crouchThenStand') return false;
        return KINDS[kind].pack ? readyOf[kind] === true : !NOT_YET[kind];
      },
      /** Test hook: the four paw contacts in stage cm (planted = on the floor and not overridden). */
      contacts(out) {
        out = out || contactsOut;
        const g = MK.IK.legIndex(sk);
        for (let i = 0; i < 4; i++) {
          const o = 16 * g[i].digit, L = gait.legs[i], c = out[i] || (out[i] = { leg: LEGNAMES[i], planted: true, x: 0, y: 0, z: 0 });
          c.leg = LEGNAMES[i]; c.x = W[o + 12]; c.y = W[o + 13]; c.z = W[o + 14];
          c.planted = L.planted && !R.air && !R.carried && cur[LEGW[i]] < 0.02 && W[o + 13] < RS.pawY + 0.15;
        }
        return out;
      },
      setPosition(x, y) {
        teleport(clamp(num(x, 0), -1e5, 1e5), clamp(num(y, 0), 0, 1e4));
        R.carried = false;
        gaitReset();
      },
      setLookTarget(p) {
        if (p && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
          lookTarget = look; look[0] = p[0]; look[1] = p[1]; look[2] = Number.isFinite(p[2]) ? p[2] : 0;
        } else lookTarget = null;
      },
      /** level 0..1; hand = { part: 'head'|'back'|'body', x, y, z } stage cm, or null (M3; optional). */
      setPetting(level, hand) {
        petting = clamp(num(level, 0), 0, 1);
        if (hand && typeof hand === 'object') {
          petHandOn = true; petHand.part = hand.part === 'head' || hand.part === 'back' ? hand.part : 'body';
          petHand.x = num(hand.x, R.x); petHand.y = num(hand.y, 0); petHand.z = num(hand.z, 0);
        } else petHandOn = false;
      },
      /** M3: a mew/meow/trill overlay on any task (never interrupts); false while asleep (state sleep/stir), airborne,
       *  in the first 0.35 s of a carry or < 0.6 s after the last one. Emits mouth { kind, dur, peakAt, level }. */
      vocalize(kind, o) {
        const k = kind === 'mew' || kind === 'meow' || kind === 'trill' ? kind : null;
        if (!k || state === 'sleep' || state === 'stir' || R.air || (R.carried && carryT < 0.35) || time - voc.last < 0.6) return false;
        voc.on = true; voc.kind = k; voc.t = 0; voc.dur = MOUTH_DUR[k]; voc.last = time;
        ev.mouth.kind = k; ev.mouth.dur = voc.dur; ev.mouth.peakAt = MOUTH_PEAK[k]; ev.mouth.level = clamp(num(o && o.level, 1), 0, 1);
        emit('mouth', ev.mouth);
        return true;
      },
      get hangLow() { return hangLow; },
      request,
      dragTo(x, y) {
        if (!R.carried) return;
        x = clamp(num(x, R.dragX), -1e5, 1e5); y = num(y, R.dragY);
        y = clamp(y, Math.max(9, hangLow + BOX.minY + 1), 400);   // M3 B0: the lowest hanging point stays inside the box with 1 cm for the swing (hangLow 15 → 12)
        // M3 B0: store the target + sim time only; carriedStep moves the grab point and derives velocity per dt
        R.dragX = x; R.dragY = y; R.dragT = time;
      },
      on(name, cb) {
        if (typeof cb !== 'function') return () => {};
        (listeners[name] || (listeners[name] = [])).push(cb);
        return () => { const l = listeners[name]; const k = l ? l.indexOf(cb) : -1; if (k >= 0) l.splice(k, 1); };
      },
      /** Dev/test: stage-space extents of the posed skeleton relative to the root ground point (incl. flesh radius). */
      extents(out) {
        out = out || { minX: 0, maxX: 0, minY: 0, maxY: 0 };
        let a = 1e9, b = -1e9, cmin = 1e9, d = -1e9;
        for (let i = 1; i < sk.count; i++) {
          const r = sk.radius[i] * 1.3 + 0.3;
          S.tailWorld(sk, W, i, v0);
          const x0 = W[16 * i + 12] - R.x, y0 = W[16 * i + 13] - R.y, x1 = v0[0] - R.x, y1 = v0[1] - R.y;
          a = Math.min(a, x0 - r, x1 - r); b = Math.max(b, x0 + r, x1 + r);
          cmin = Math.min(cmin, y0 - r, y1 - r); d = Math.max(d, y0 + r, y1 + r);
        }
        out.minX = a; out.maxX = b; out.minY = cmin; out.maxY = d;
        return out;
      },
      BOX,
      debug: { walk: dbgWalk, needLeg, cur, tgt, P, R, life, gait, SIT, RS, wander: dbgW, get task() { return task ? { kind: task.kind, phase: task.phase, t: task.t, pt: task.pt } : null; }, get homeX() { return homeX; }, get lifeScale() { return lifeScale; }, set lifeScale(v) { lifeScale = clamp(num(v, 1), 0, 1); }, get dropMax() { return dropMax; }, get dropAt() { return dropAt; }, resetDrop() { dropMax = 0; } },
    };
    R.pendVXPrev = 0;

    // ---------------------------------------------------------------- M3 seam: core flags, ctx, pack loader
    const CORE = Object.create(null);
    for (const k of Object.keys(KINDS)) {
      const e = KINDS[k];
      CORE[k] = e;
      e.flags = { loco: !!LOCO[k], turns: !!TURNS[k], label: STATE_SELF[k] ? k : undefined, reduced: REDUCED_MAP[k], inAirOk: k === 'pickup', hover: HOVER_KINDS.indexOf(k) >= 0 };
      kindInfo[k] = { pack: 'core', ready: !NOT_YET[k] && k !== 'crouchThenStand' };
    }
    function subTask(t, name, o) {
      const s = { kind: String(name), o: o || {}, t: 0, phase: 0, pt: 0, a: 0, b: 0, c: 0, n: 0, k: 0, settled: false, resolve() {} };
      t.sub = s;
      const e = KINDS[s.kind];
      if (e && e.init) e.init(s);
      return s;
    }
    function subStep(t, dt, T) {
      const s = t.sub; if (!s) return true;
      s.t += dt; s.pt += dt;
      const e = KINDS[s.kind];
      return e ? !!e.step(s, dt, T) : true;
    }
    const debugOwned = Object.create(null);
    const ctx = Object.freeze({
      P, DEF, PDEF, RS, SIT, I, sk, BOX, PI, D, reduced, LEGW, LEGX, LEGY, LEGZ, LEGM, LEGD, TUNE,
      R, cur, vel, tgt, omg, gait, gbody, life, taskLook, W, pivot,
      get posture() { return posture; }, set posture(v) { if (typeof v === 'string') posture = v; },
      get time() { return time; }, get homeX() { return homeX; }, get minX() { return minX; }, get maxX() { return maxX; },
      get petLevel() { return petSmooth; }, get petTime() { return petTime; }, get petHand() { return petHandOn ? petHand : null; },
      get purring() { return purring; }, get lifeScale() { return lifeScale; }, get state() { return state; },
      get asleep() { return state === 'sleep' || state === 'stir'; }, get hangLow() { return hangLow; }, get carryT() { return carryT; },
      get dangleOff() { return dangleOff; }, set dangleOff(v) { dangleOff = !!v; },
      get hangYaw() { return hangYaw; }, set hangYaw(v) { hangYaw = clamp(num(v, 0), -0.6, 0.6); },
      set colSet(v) { colSet = v; }, set noStep(v) { noStep = !!v; }, set noCollect(v) { noCollect = !!v; }, set taskLookOn(v) { taskLookOn = !!v; }, set taskLookForce(v) { taskLookForce = !!v; },
      get tailAbsWrap() { return tailAbsWrap; }, set tailAbsWrap(v) { tailAbsWrap = !!v; },
      get boundsOverride() { return boundsOverride; },
      set boundsOverride(v) { boundsOverride = v && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]) ? [Math.min(v[0], v[1]), Math.max(v[0], v[1])] : null; },
      get breathRate() { return breathRate; }, set breathRate(v) { breathRate = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null; },
      get breathAmp() { return breathAmp; }, set breathAmp(v) { breathAmp = num(v, 1); },
      get breathDepth() { return breathDepth; }, set breathDepth(v) { breathDepth = num(v, 1); },
      get purrOffDelay() { return purrOffDelay; }, set purrOffDelay(v) { purrOffDelay = clamp(num(v, 1.0), 0, 10); },
      rand, sstep, bump, env, clamp, wrapA, nz, emit, turnLinear, turnToward, locomote, startPath, pathStep, beginWalk,
      perkTargets, sniffTargets, lookAroundTargets, yawnTargets, kneadTargets, legTuck, collect, collectK, sitTargets,
      postureTargets, setNeutralStand, hoverInit, hoverLead, hoverLook, hoverEnd, startHop, hopAir, landPulse, startDrop,
      plantAll, gaitReset, teleport, restoreOmega, headPointBody, toBody, toWorldPoint, mouthOpen,
      kind(name) { return KINDS[name] || null; },
      sub: subTask, subStep,
      contacts: (out) => api.contacts(out), extents: (out) => api.extents(out),
      setHangLow(cm) { hangLow = clamp(num(cm, 15), 0, 60); },
      debug(name, fn) {
        if (typeof name !== 'string' || typeof fn !== 'function' || (name in api.debug && !debugOwned[name])) return false;
        debugOwned[name] = 1;
        Object.defineProperty(api.debug, name, { get: fn, enumerable: true, configurable: true });
        return true;
      },
    });
    function packWarn(name, msg, err) { if (MK.debug && typeof console !== 'undefined') console.warn('[Mochi] pack', name, msg, err || ''); }
    (function loadPacks() {
      const AP = MK.AnimPacks;
      if (!AP || typeof AP !== 'object') return;
      const fns = Object.keys(AP).filter((n) => typeof AP[n] === 'function');
      const names = PACK_ORDER.filter((n) => fns.indexOf(n) >= 0).concat(fns.filter((n) => PACK_ORDER.indexOf(n) < 0).sort());
      for (const name of names) {
        // collect first, commit after: a pack that throws anywhere leaves no trace
        const add = [], hk = [];
        let rep = { pet: false, carried: false, fall: false };
        try {
          const pk = AP[name](ctx);
          if (!pk || typeof pk !== 'object') continue;
          const kinds = pk.kinds && typeof pk.kinds === 'object' ? pk.kinds : {};
          const ready = pk.ready && typeof pk.ready === 'object' ? pk.ready : {};
          const hooks = pk.hooks && typeof pk.hooks === 'object' ? pk.hooks : {};
          for (const k of Object.keys(kinds)) {
            const e = kinds[k];
            if (!e || typeof e !== 'object' || typeof e.step !== 'function' || k.charAt(0) === '_') { packWarn(name, 'bad kind ' + k); continue; }
            const f = e.flags && typeof e.flags === 'object' ? e.flags : {};
            if (CORE[k] && (!OVERRIDABLE[k] || f.override !== true)) { packWarn(name, 'refused core kind ' + k); continue; }
            add.push([k, e, f, ready[k] === true]);
          }
          for (const h of HOOK_NAMES) if (typeof hooks[h] === 'function') hk.push([h, hooks[h]]);
          rep = { pet: hooks.petReplace === true, carried: hooks.carriedReplace === true, fall: hooks.fallReplace === true };
        } catch (err) { packWarn(name, 'skipped', err); continue; }
        for (const [k, e, f, rdy] of add) {
          if (kindInfo[k] && kindInfo[k].pack !== 'core') { packWarn(name, 'kind taken by ' + kindInfo[k].pack + ': ' + k); continue; }
          if (kindInfo[k] && kindInfo[k].claim) { packWarn(name, 'override taken by ' + kindInfo[k].claim + ': ' + k); continue; }
          e.flags = { loco: !!f.loco, turns: !!f.turns, label: f.label, reduced: typeof f.reduced === 'string' ? f.reduced : undefined, inAirOk: !!f.inAirOk, hover: !!f.hover, override: !!f.override };
          if (CORE[k]) {
            kindInfo[k].claim = name;
            if (!rdy) continue;   // an override replaces the core kind only once it is ready
          }
          e.pack = name; KINDS[k] = e; readyOf[k] = rdy;
          kindInfo[k] = { pack: name, ready: rdy };
        }
        for (const [h, fn] of hk) HOOKS[h].push(fn);
        if (rep.pet) petReplace = true; if (rep.carried) carriedReplace = true; if (rep.fall) fallReplace = true;
      }
    })();
    Object.defineProperty(api.debug, 'kinds', { enumerable: true, get() {
      return Object.keys(kindInfo).filter((k) => k !== 'crouchThenStand').map((k) => ({ name: k, pack: kindInfo[k].pack, ready: kindInfo[k].ready, hover: !!KINDS[k].flags.hover, override: kindInfo[k].claim || undefined }));
    } });
    Object.defineProperty(api.debug, 'requests', { enumerable: true, get() {
      const n = Math.min(reqN, 200), out = [];
      for (let i = reqN - n; i < reqN; i++) { const e = reqRing[i % 200]; out.push({ t: e.t, kind: e.kind, opts: e.opts }); }
      return out;
    } });
    const posOut = { x: 0, y: 0, z: 0 };
    const contactsOut = [0, 1, 2, 3].map((i) => ({ leg: LEGNAMES[i], planted: true, x: 0, y: 0, z: 0 }));
    gaitReset();
    buildPose(0);
    gaitReset();
    return api;
  }

  MK.Animator = { create, PARAMS: PDEF.map((d) => d[0]), planWander, HOVER_KINDS, BOX, WT, TUNE };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
