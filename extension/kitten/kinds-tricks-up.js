// kitten/kinds-tricks-up.js — MK.AnimPacks.tricksUp: hover-trick animation pack (up on the hind legs and jumps). Contract: SPEC §3.3 "Animation packs" and
// the ctx / hook table at the top of kitten/animator.js; design: artifacts/hover/HOVER-DESIGN.md (+ design/packs.json).
// Assigns only at load; the factory runs once per Animator.create(c) and must allocate its scratch there, never per frame.
// Kinds (each: from the sit at its start spot, facing the viewer → the gesture → back in that sit, facing the viewer):
//   standUp    lively, family up, 2.2-3.4 s: weight back onto the haunches, rise to a meerkat stand on the planted hind
//              paws (spine near vertical, fore paws tucked against the chest), hold 0.8-1.2 s swaying and looking up at
//              the cursor (tail on the floor as a prop), fore paws reach down, soft landing, sit
//   boxing     lively, family up, 2.6-3.8 s: quicker rise into a slightly forward-leaning stand, boxer guard (paws below
//              the chin), 3-5 alternating swats out past the face toward the cursor side, torso twisting into each; down, sit
//   jumpCatch  lively, family hop, 2-3.2 s: crouch, paws swept up (routed out to the sides), straight-up leap (apex
//              4.25-4.75 cm, 0.18 s air) with the paws clapping over the head, land holding them, bring them to the
//              chest, peek in, open, paws down, sit
//   pronk      lively, family hop, 2-3.2 s: up into a tall arched stand (tail up, ears up), 2-3 stiff-legged bounces in
//              place (apex 2.4-2.8 cm, all four paws together), deeper last landing, sit
// Every kind: from another pose (a stand on the page, turned away) it first faces the viewer and sits (preSit). The life
// hook brings a kitten cut while up on its hind legs back into the sit before the next task may step.
// Registration rule (keeps 2.1.1 byte-identical): only READY kinds are handed to the animator, so a not-ready name stays
// unknown to request() (resolves 'interrupted' at once, never cuts the running task). Lab/dev (MK.__tricksDev or
// MK.__playDev set before Animator.create): every kind is registered and reported ready, so the tools can run it.
// anim.debug.tricksUp → { kind, phase, t } (the running kind of this pack; one object, updated in place)
(function (MK) {
  'use strict';
  (MK.AnimPacks || (MK.AnimPacks = {})).tricksUp = function (c) {
    const R = c.R, P = c.P, D = c.D, PI = c.PI, W = c.W, I = c.I, omg = c.omg, cur = c.cur, RS = c.RS;
    const LEGW = c.LEGW, LEGX = c.LEGX, LEGY = c.LEGY, LEGZ = c.LEGZ, LEGM = c.LEGM, LEGD = c.LEGD;
    const sstep = c.sstep, env = c.env, clamp = c.clamp;
    const v2 = new Float64Array(3);
    const SWAT = ['swat0', 'swat1', 'swat2', 'swat3', 'swat4', 'swat5'], BOING = ['boing0', 'boing1', 'boing2', 'boing3'];   // (no per-frame strings)
    const dbg = { kind: '', phase: '', t: 0, apex: 0 };
    c.debug('tricksUp', () => dbg);
    const TUNE = { eP: 64, e1: 74, e2: 80, eC: 82, eN: 84, hipY: -0.5, hipZ: 0.35, tuckY: -2.3, tuckZ: 2.3, tuckX: 0.8 };
    if (MK.__upTune) for (const k of Object.keys(MK.__upTune)) if (k in TUNE) TUNE[k] = +MK.__upTune[k];

    // Cut while up on the hind legs (a click / wander / pet request mid-stand): the next task's stand would release the
    // tucked hind paws and step while the pelvis is still near vertical (hind-knee IK flips, 3-4 cm/frame shin pops in
    // motion-hover --interrupt). The life hook first brings the body down into the sit (≤ ~0.5 s, no steps), then lets go.
    const SITC = c.SIT;
    let upT = -9, upK = 0, rec = 0;
    function markUp(k) { upT = c.time; upK = k; }
    function lifeHook(dt, T) {
      const since = c.time - upT;
      if (since <= 1e-9) { rec = upK > 0.04 ? 1 : 0; return; }   // our kind ran this frame
      if (!rec) return;
      // [hover2] picked up while a fore paw is raised (boxing's guard): the raised paws let go slowly under the carry
      // (their override dropped at the default rate snapped the forearm 1.1-2.4 cm into the dangle)
      if (R.carried && since < 0.5 && (cur[LEGW[0]] > 0.05 || cur[LEGW[1]] > 0.05)) { omg[LEGW[0]] = omg[LEGW[1]] = 4; return; }
      if (R.carried || R.air || since > 1.2) { rec = 0; c.restoreOmega(); return; }
      const low = cur[P.eP] < SITC.elev[0] + 3 * D && cur[P.eC] < SITC.elev[3] + 4 * D && cur[P.hipY] < SITC.rootY + 0.15 && Math.abs(cur[P.hipZ]) < 0.1 && Math.abs(c.vel[P.hipY]) < 0.4 && Math.abs(c.vel[P.eP]) < 0.15 && cur[LEGW[0]] < 0.08 && cur[LEGW[1]] < 0.08;
      if (low) { rec = 0; c.restoreOmega(); return; }
      c.sitTargets(T);
      // fore paws: carried down onto their floor spots under the override; let go only once the chest is nearly down
      // (a paw released mid-air swings its shoulder blade to the floor spot in one frame: a 2.3 cm upper-arm pop)
      const down = cur[P.eC] < SITC.elev[3] + 14 * D && cur[P.hipY] < SITC.rootY + 0.6;
      let hiA = 0;
      for (let i = 0; i < 2; i++) if (cur[LEGW[i]] > 0.01) {
        tuckPaw(T, i, down && cur[LEGY[i]] < 4.5 ? 0 : Math.max(0.35, Math.min(1, cur[LEGW[i]] + 0.1)), 1);   // [hover2] (and the paw itself low: let go up high, its blend into the floor spot flips the elbow)
        // [hover2] a paw cut while held over the head (jumpCatch) comes down forward and slower: dropped straight
        // down in front of the shoulder the elbow flips (a 1.2 cm forearm pop)
        const hi = sstep(7.5, 9.5, cur[LEGY[i]]) * (1 - sstep(2.2, 3.2, Math.abs(cur[LEGX[i]])));   // [hover2] (over the head, not a swat out wide)
        if (hi > 0) { T[LEGZ[i]] += 4.5 * hi; T[LEGX[i]] += (i === 0 ? 1 : -1) * hi; omg[LEGX[i]] = omg[LEGZ[i]] = 12 - 4 * hi; omg[LEGY[i]] = 5; if (hi > hiA) hiA = hi; }   // (forward + a little out, the height let go slowly: no elbow flip)
        steerPaw(T, i, 10);
      }
      omg[P.eP] = omg[P.e1] = omg[P.e2] = omg[P.eC] = 10 - 4 * hiA; omg[P.hipY] = 9 - 3 * hiA; omg[LEGW[0]] = omg[LEGW[1]] = 12;
      c.noStep = true; R.yawRate = 0; R.speed = 0;
    }

    // [hover2] a paw's way down must not pass through its shoulder (a folded arm flips its elbow: 2-2.9 cm forearm pops when
    // a far-forward guard paw is dropped to the floor): when the straight path from the paw to its target comes within the
    // paw's own distance (3-3.8 cm) of the upperArm, the target becomes the waypoint beside the shoulder at that distance
    function steerPaw(T, i, om) {
      const os = 16 * (i === 0 ? I.upperArmL : I.upperArmR); c.toBody(v2, W[os + 12], W[os + 14]);
      const sx = v2[0], sy = W[os + 13] - R.y, sz = v2[2], px = cur[LEGX[i]], py = cur[LEGY[i]], pz = cur[LEGZ[i]];
      let ux = T[LEGX[i]] - px, uy = T[LEGY[i]] - py, uz = T[LEGZ[i]] - pz; const L = Math.hypot(ux, uy, uz);
      if (L > 1e-6) {
        ux /= L; uy /= L; uz /= L;
        const ax = sx - px, ay = sy - py, az = sz - pz, s0 = ax * ux + ay * uy + az * uz;   // the shoulder along the path
        if (s0 > 0 && s0 < L) {
          let nx = -ax + s0 * ux, ny = -ay + s0 * uy, nz = -az + s0 * uz; let nd = Math.hypot(nx, ny, nz);   // closest approach: shoulder -> path
          const rad = Math.min(3.8, Math.max(3.0, Math.hypot(ax, ay, az)));   // (kept at the paw's own distance, 3-3.8 cm: never forced out to a locked arm)
          if (nd < rad) { if (nd < 0.3) { nx = 0; ny = 0; nz = 1; nd = 1; } const k = rad / nd;
            T[LEGX[i]] = sx + nx * k; T[LEGY[i]] = Math.max(RS.pawY, sy + ny * k); T[LEGZ[i]] = sz + nz * k;
            if (omg[LEGX[i]] > om) omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = om; }   // (at the steering rate, not a swat's)
        }
      }
    }

    function begin(t, name) {
      c.hoverInit(t); dbg.kind = name; dbg.phase = 'lead'; dbg.t = 0;
      // requested off the home sit (a stand on the page, a turn, a loaf): face the viewer and sit first, then play
      t.pre = !R.air && !R.carried && (c.posture !== 'sit' || cur[P.sitW] < 0.9 || Math.abs(c.wrapA(R.yaw)) >= 0.05) ? 1 : 0;
      t.preF = null;
    }
    // the pre-sit (as the core hover kinds' repair2 pre-sit): stand and step round for a big angle, then the fast sit; the
    // gesture clock restarts once it sits facing the viewer (returns true while busy)
    function preSit(t, dt, T) {
      if (!t.pre) return false;
      dbg.phase = 'preSit'; c.taskLookOn = false; R.speed = 0;
      if (!t.preF) t.preF = { ph: Math.abs(c.wrapA(R.yaw)) > 0.25 ? 'face' : 'sit', pt: 0 };
      const F = t.preF; F.pt += dt;
      if (F.ph === 'face') {
        c.posture = 'stand'; c.colSet = 1; c.gbody.quick = true;
        c.turnToward(0, dt, 3.2);
        if (Math.abs(c.wrapA(R.yaw)) < 0.25 && F.pt > 0.12) { F.ph = 'sit'; c.sub(t, 'sit', { fast: 1 }); }
        return true;
      }
      if (!t.sub) c.sub(t, 'sit', { fast: 1 });
      if (Math.abs(R.yaw) > 0.01) { c.turnLinear(0, dt, 2.5, 5); c.colSet = 1; c.gbody.quick = true; }
      const ok = c.subStep(t, dt, T);
      if (ok && cur[P.sitW] > 0.95 && Math.abs(c.wrapA(R.yaw)) < 0.05) { t.pre = 0; t.sub = null; t.t = 0; t.pt = 0; t.x0 = R.x; R.yawRate = 0; }
      return true;
    }
    // up on the hind legs (k 0..1) on top of the sit targets: spine toward vertical, pelvis up over the planted hind paws
    // a blend of two spine tables (f 0 = A, 1 = B; no allocation): standUp rises through the 2.2.0 straight stand and
    // curls into its S once up
    const RB = { eP: 0, e1: 0, e2: 0, eC: 0, eN: 0, hipY: 0, hipZ: 0 };
    function blendRise(A, B, f) {
      RB.eP = A.eP + (B.eP - A.eP) * f; RB.e1 = A.e1 + (B.e1 - A.e1) * f; RB.e2 = A.e2 + (B.e2 - A.e2) * f; RB.eC = A.eC + (B.eC - A.eC) * f;
      RB.eN = A.eN + (B.eN - A.eN) * f; RB.hipY = A.hipY + (B.hipY - A.hipY) * f; RB.hipZ = A.hipZ + (B.hipZ - A.hipZ) * f;
      return RB;
    }
    function riseTargets(T, k, U) {
      if (k <= 0) return;
      if (!U) U = TUNE;
      T[P.eP] += (U.eP * D - T[P.eP]) * k; T[P.e1] += (U.e1 * D - T[P.e1]) * k; T[P.e2] += (U.e2 * D - T[P.e2]) * k;
      T[P.eC] += (U.eC * D - T[P.eC]) * k; T[P.eN] += (U.eN * D - T[P.eN]) * k;
      T[P.hipY] += (U.hipY - T[P.hipY]) * k; T[P.hipZ] += U.hipZ * k;
    }
    // [hover2] standUp's own spine: a lumbar S-curve (pelvis tipped back, chest near vertical leaning ~6 deg toward the
    // viewer, neck forward over it), not the 2.2.0 plank (64 / 74 / 80 / 82 / 84)
    const SU = { eP: 42, e1: 58, e2: 86, eC: 85, eN: 72, hipY: 0.1, hipZ: 0.35 };
    // [hover2 fix] standUp vs jumpCatch stills (judges): droop y / z cm, wrist m rad; head scan amplitude rad, freq Hz
    const SUD = { on: 1, y: 1.1, z: 0.4, m: 0.35, scan: 0.16, sf: 0.55 };
    if (MK.__upTuneSUD) for (const k of Object.keys(MK.__upTuneSUD)) if (k in SUD) SUD[k] = +MK.__upTuneSUD[k];
    if (MK.__upTuneSU) for (const k of Object.keys(MK.__upTuneSU)) if (k in SU) SU[k] = +MK.__upTuneSU[k];
    // [hover2] boxing's own stance: lower and leaning in over the hips like a boxer (chest ~62 deg), not a second meerkat
    const BX = { eP: 38, e1: 46, e2: 54, eC: 58, eN: 68, hipY: -0.6, hipZ: 2.2 };
    if (MK.__upTuneBX) for (const k of Object.keys(MK.__upTuneBX)) if (k in BX) BX[k] = +MK.__upTuneBX[k];
    // [hover2] jumpCatch's reach: the back curves up into the leap (pelvis tipped, chest past vertical, neck forward
    // over it), not the 2.2.0 plank
    const JC = { eP: 50, e1: 64, e2: 90, eC: 98, eN: 86, hipY: -0.5, hipZ: 0.35, pawY: 6.4, scap: 5 };
    // [hover2 fix] the landing glance (was dip 0.26 rad, neck 6 deg, look into the paws from pk 0.3) and the catch spread
    const JCF = { dip: 0.1, eN: 3, look: 0.75, spread: 0.6, bv: 0, lz: 3.6, lzd: 0.9 };
    if (MK.__upTuneJCF) for (const k of Object.keys(MK.__upTuneJCF)) if (k in JCF) JCF[k] = +MK.__upTuneJCF[k];
    if (MK.__upTuneJC) for (const k of Object.keys(MK.__upTuneJC)) if (k in JC) JC[k] = +MK.__upTuneJC[k];
    // a fore paw tucked against the chest (wrist flexed, paw hanging), placed from the chest joint; r (0..1) carries it down
    // to its planted floor spot (the gait's paw position) for the landing, with the wrist opening to the stance angle
    function tuckPaw(T, i, w, r) {
      const o = 16 * I.chest, L = c.gait.legs[i];
      c.toBody(v2, W[o + 12], W[o + 14]);
      const sg = i === 0 ? 1 : -1;
      let x = v2[0] + sg * TUNE.tuckX, y = W[o + 13] - R.y + TUNE.tuckY, z = v2[2] + TUNE.tuckZ, m = -1.7;
      if (r > 0) {
        c.toBody(v2, L.out[0], L.out[2]);
        x += (v2[0] - x) * r; y += (RS.pawY - y) * r; z += (v2[2] - z) * r; m += (T[P.metaF] - m) * r;
      }
      T[LEGW[i]] = w; T[LEGX[i]] = x; T[LEGY[i]] = Math.max(RS.pawY, y); T[LEGZ[i]] = z; T[LEGM[i]] = m; T[LEGD[i]] = r > 0.5 ? 0 : 1;
    }
    function lookUp(t) { c.hoverLook(t); }

    // ------------------------------------------------------------------ standUp
    const standUp = {
      flags: { hover: true, label: 'standUp', reduced: 'headTilt', wrapFast: true },
      init(t) {
        begin(t, 'standUp');
        t.hold = 0.95 + 0.2 * t.r(); t.sw = 0.55 + 0.15 * t.r(); t.sd = t.r() < 0.5 ? 1 : -1;
        t.tDown = 1.15 + t.hold; t.wu = -1; t.tEnd = t.tDown + 0.85;
        // "did you hear that?": one quick head turn to a side during the hold, then back to the viewer
        t.ear = 1.3 + 0.25 * t.r(); t.es = t.r() < 0.5 ? 1 : -1;
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (preSit(t, dt, T)) return false;
        c.posture = 'sit'; c.noStep = true; R.yawRate = 0; markUp(cur[P.eP] > SITC.elev[0] + 6 * D || cur[LEGW[0]] > 0.1 ? 1 : 0);
        // [hover2] the pointer left (c.wrapUp): no new beat; come down now and sit (<= 0.85 s)
        if (c.wrapUp && t.wu < 0) {
          t.wu = t.t; if (t.t < 0.3) return c.hoverEnd(t, true);
          if (t.tDown > t.t) { t.tDown = t.t; t.tEnd = t.t < 0.62 ? t.t + 0.3 : t.t + 0.82; }   // not up yet: just settle back
        }
        if (c.hoverLead(t, T)) return false;
        const u = t.t, tD = t.tDown;
        dbg.phase = u < 0.55 ? 'settle' : u < 1.1 ? 'rise' : u < tD ? 'hold' : u < tD + 0.6 ? 'down' : 'sit';
        // weight back: the rump settles, the chest rocks back, fore paws unload
        const s0 = env(u, 0.3, 0.48, 0.55, 0.75) * (t.wu < 0 ? 1 : 1 - sstep(t.wu, t.wu + 0.2, u));
        T[P.hipY] -= 0.25 * s0; T[P.hipZ] -= 0.25 * s0; T[P.eC] += 6 * D * s0; T[P.e2] += 4 * D * s0;
        // rise (0.55 → 1.1), hold, come down (tD → tD + 0.5)
        const k = sstep(0.5, 1.1, u) * (1 - sstep(tD, tD + 0.55, u));
        const fast = u < tD + 0.8;
        if (fast) { omg[P.eP] = omg[P.e1] = omg[P.e2] = omg[P.eC] = 11; omg[P.eN] = 10; omg[P.hipY] = omg[P.hipZ] = 10; }
        riseTargets(T, k, blendRise(TUNE, SU, sstep(0.85, 1.3, u)));
        // hold: a slow balance sway (roll + chest roll + hips), a small fore-aft wobble, head up on the cursor
        const hk = env(u, 0.95, 1.3, tD - 0.1, tD + 0.2);
        const sw = Math.sin(2 * PI * t.sw * (u - 1.0)) * t.sd;
        T[P.roll] += 3 * D * sw * hk; T[P.chestRoll] -= 2 * D * sw * hk; T[P.hipX] += 0.2 * sw * hk;
        T[P.eC] += 2.5 * D * Math.sin(2 * PI * 0.9 * (u - 1.0)) * hk; T[P.e2] -= 1.5 * D * Math.sin(2 * PI * 0.9 * (u - 1.0)) * hk;
        // fore paws: leave the floor once the chest is rising, tucked limp against the chest; reach down before landing
        const pk = sstep(0.62, 0.85, u) * (1 - sstep(tD + 0.42, tD + 0.58, u));
        const reach = sstep(tD + 0.02, tD + 0.38, u);
        for (let i = 0; i < 2; i++) {
          tuckPaw(T, i, pk, reach); omg[LEGW[i]] = 14;
          // [hover2 fix] limp meerkat wrists: the paws hang lower and looser than jumpCatch's caught-paws-at-the-chest
          const dr = SUD.on * hk * (1 - reach);   // (over the hold only: from the rise it popped a paw 1.7 cm when standUp followed a cut leap)
          if (dr > 0) { T[LEGY[i]] = Math.max(RS.pawY, T[LEGY[i]] - SUD.y * dr); T[LEGZ[i]] += SUD.z * dr; T[LEGM[i]] -= SUD.m * dr; }
        }
        // tail on the floor as a prop, its tip sweeping against the sway (counterweight); ears forward, eyes wide
        T[P.tLift] = -0.25 * k + T[P.tLift] * (1 - k); T[P.tCurl] = 0.15 * k; T[P.tTip] -= 0.9 * sw * hk;
        T[P.earOut] -= 0.25 * k; T[P.earBack] = 0; T[P.whisk] = 0.6 * k; T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.25 * k);
        // soft landing pulse
        const land = env(u, tD + 0.4, tD + 0.47, tD + 0.5, tD + 0.65);
        T[P.hipY] -= 0.25 * land; T[P.eC] -= 4 * D * land;
        T[P.hP] += 0.1 * hk;   // the head pitched a little down toward the viewer over the leaning chest
        // [hover2 fix] a meerkat scan: the head sweeps slowly side to side over the hold (not jumpCatch's fixed upward stare)
        T[P.hY] += SUD.scan * SUD.on * Math.sin(2 * PI * SUD.sf * (u - 1.1)) * t.sd * hk;
        lookUp(t);
        // the sound: a quick glance to one side (head and eyes, ears follow), then back on the viewer
        const ek = t.wu < 0 ? env(u, t.ear, t.ear + 0.12, t.ear + 0.5, t.ear + 0.62) : 0;
        if (ek > 0.02) {
          c.taskLookOn = true; c.taskLookForce = true;
          c.taskLook[0] = R.x + t.es * 40; c.taskLook[1] = 16; c.taskLook[2] = R.z + 25;
          T[P.earOut] -= 0.1 * ek; T[P.hR] += 0.12 * t.es * ek;
        }
        if (u > tD + 0.8 && !t.rest) { t.rest = 1; c.restoreOmega(); for (let i = 0; i < 2; i++) T[LEGW[i]] = 0; }
        return c.hoverEnd(t, u > t.tEnd);
      },
    };

    function stubInit(t, name) { t.x0 = R.x; dbg.kind = name; dbg.phase = 'stub'; dbg.t = 0; }
    function stubStep(t) { dbg.t = t.t; dbg.phase = 'done'; return true; }
    // ------------------------------------------------------------------ boxing
    // a quicker rise into a slightly forward-leaning stand, then 3-5 alternating swats at the cursor: each paw winds up by
    // the cheek, strikes out toward the cursor (0.08-0.12 s, toes spread), recoils to the guard; the torso twists into
    // each swat while the head stays on the cursor; then down onto the fore paws (small bounce) and sit
    const BOX_T = { lean: -10, outZ: 1.4, outY: 4.0, outX: 4.4, cheekY: -0.3, cheekZ: 5.0, cheekX: 1.4, curX: 0.5, sd: 0.2 };   // [hover2] (out 4.4 / up 4.0 / fwd 1.4: the elbow keeps a bend at the strike's end, no locked-arm hand snap)
    if (MK.__upTuneBT) for (const k of Object.keys(MK.__upTuneBT)) if (k in BOX_T) BOX_T[k] = +MK.__upTuneBT[k];
    function swatPaw(T, i, w, s, pull, cs) {   // s: 0 guard (by the cheek) → 1 out past the head outline; pull: wind-up; cs: cursor side ±1
      const oc = 16 * I.chest;
      c.toBody(v2, W[oc + 12], W[oc + 14]);
      const cx = v2[0], cz = v2[2], cy = W[oc + 13] - R.y, sg = i === 0 ? 1 : -1;
      const gx = cx + sg * (BOX_T.cheekX + 0.3 * pull), gy = cy + BOX_T.cheekY + 0.25 * pull, gz = cz + BOX_T.cheekZ - 0.6 * pull;
      const ox = cx + sg * BOX_T.outX + cs * BOX_T.curX, oy = cy + BOX_T.outY, oz = cz + BOX_T.outZ;
      // [hover2] out first, then up (and down first, then in): the paw never passes forward-up in front of the shoulder,
      // where the root→wrist axis lines up with the elbow pole and the elbow flips in one frame (2.3-2.7 cm pops)
      const q = 1 - s, sx = 1 - q * q * q, sy = s * s;
      T[LEGW[i]] = w; T[LEGX[i]] = gx + (ox - gx) * sx; T[LEGY[i]] = Math.max(RS.pawY, gy + (oy - gy) * sy); T[LEGZ[i]] = gz + (oz - gz) * sy;
      T[LEGM[i]] = -1.4 + 1.8 * s; T[LEGD[i]] = 0;
    }
    const boxing = {
      flags: { hover: true, label: 'boxing', reduced: 'headTilt', wrapFast: true },
      init(t) {
        begin(t, 'boxing');
        const lx = t.o.look ? +t.o.look[0] || R.x : R.x + (t.r() < 0.5 ? 5 : -5);
        t.first = lx >= R.x ? 0 : 1; t.cs = t.first === 0 ? 1 : -1;   // facing the viewer the left fore paw (0) is on stage +x: lead with the cursor side
        t.n = t.r() < 0.5 ? 3 : 4; t.per = (1.25 + 0.08 * t.r()) / t.n; t.t0 = 0.95;   // [hover2] a steady ~1.3 s flurry of 3 or 4 swats
        t.tDown = t.t0 + t.n * t.per + 0.12; t.wu = -1;
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (preSit(t, dt, T)) return false;
        c.posture = 'sit'; c.noStep = true; R.yawRate = 0; markUp(cur[P.eP] > SITC.elev[0] + 6 * D || cur[LEGW[0]] > 0.1 || cur[LEGW[1]] > 0.1 ? 1 : 0);
        // [hover2] the pointer left (c.wrapUp): no new swat; the paw in the air comes back, down, sit (<= 0.85 s)
        if (c.wrapUp && t.wu < 0) {
          t.wu = t.t; if (t.t < 0.3) return c.hoverEnd(t, true);
          if (t.tDown > t.t) { t.tDown = t.t; t.n = Math.max(0, Math.min(t.n, Math.floor((t.t - t.t0) / t.per))); }
        }
        if (c.hoverLead(t, T)) return false;
        const u = t.t, tD = t.tDown;
        const sw0 = u - t.t0, j = Math.floor(sw0 / t.per), ph = sw0 / t.per - j, active = sw0 >= 0 && j < t.n;
        dbg.phase = u < 0.42 ? 'settle' : u < t.t0 ? 'rise' : active ? SWAT[Math.min(j, 5)] : u < tD + 0.6 ? 'down' : 'sit';
        const s0 = env(u, 0.3, 0.4, 0.42, 0.55);
        T[P.hipY] -= 0.22 * s0; T[P.hipZ] -= 0.2 * s0; T[P.eC] += 6 * D * s0;
        const k = sstep(0.4, 0.8, u) * (1 - sstep(tD, tD + 0.5, u));
        if (u < tD + 0.8) { omg[P.eP] = omg[P.e1] = omg[P.e2] = omg[P.eC] = 13; omg[P.eN] = 12; omg[P.hipY] = omg[P.hipZ] = 12; }
        riseTargets(T, k, BX);
        // (the lean is in BX)
        // swats: the active paw = alternating from the cursor side
        const act = active ? (t.first + j) % 2 : -1;
        const ps = 0.3, sd = BOX_T.sd, strike = active ? (ph < ps ? 0 : ph < ps + sd ? sstep(ps, ps + sd, ph) : 1 - sstep(0.72, 0.98, ph)) : 0;
        const pull = active ? c.bump(0.05, ps + 0.02, ph) : 0;
        const pk = sstep(0.5, 0.75, u) * (1 - sstep(tD + 0.3, tD + 0.46, u));
        const reach = sstep(tD + 0.0, tD + 0.3, u);
        for (let i = 0; i < 2; i++) {
          if (i === act && reach <= 0) {
            swatPaw(T, i, pk, strike, pull, t.cs);
            const om = strike > 0.02 && ph < ps + sd ? 24 : 22;
            omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = omg[LEGM[i]] = om;
          } else {
            if (reach > 0) tuckPaw(T, i, pk, reach); else swatPaw(T, i, pk, 0, 0, 0);
            omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = omg[LEGM[i]] = t.wu < 0 ? 20 : 14;
            if (reach > 0 && t.wu >= 0) {   // [hover2] wrapped mid-swat: the paw comes down round its shoulder, held until it is low
              omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = 18; steerPaw(T, i, 18); T[LEGW[i]] = Math.max(T[LEGW[i]], sstep(3.6, 5.4, cur[LEGY[i]]));
            }
          }
          omg[LEGW[i]] = 16;
        }
        T[P.spread] = 0.5 * pk + 0.5 * strike; T[P.scapLift] = -1.4 * pk + 3 * strike;   // the striking shoulder rides up
        // the torso twists into each swat; the head counter-turns to stay on the cursor
        const sg = act === 0 ? 1 : act === 1 ? -1 : 0, tw = sg * (strike - 0.3 * pull);
        T[P.chestRoll] += 0.2 * tw; T[P.bend] -= 0.12 * tw; T[P.hY] += 0.1 * tw; T[P.roll] += 0.06 * tw; T[P.hipX] -= 0.25 * tw;
        omg[P.chestRoll] = omg[P.bend] = 18;
        // playful face: ears forward-out, pupils wide, whiskers forward; the tail tip flicks
        T[P.earOut] += 0.15 * k; T[P.earBack] = 0; T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.33 * k); T[P.whisk] = 0.75 * k;
        T[P.lidU] = Math.min(T[P.lidU], 0.06 * (1 - k)); T[P.hP] -= 0.05 * k;   // [hover2] wide play eyes, chin up out of the hunch (a heavy lid read as sulky)
        T[P.tLift] = -0.2 * k + T[P.tLift] * (1 - k); T[P.tTip] += 0.7 * Math.sin(2 * PI * 3.2 * u) * k;
        const land = env(u, tD + 0.36, tD + 0.42, tD + 0.45, tD + 0.62);
        T[P.hipY] -= 0.3 * land; T[P.eC] -= 5 * D * land;
        c.hoverLook(t);
        if (u > tD + 0.75 && !t.rest) { t.rest = 1; c.restoreOmega(); for (let i = 0; i < 2; i++) T[LEGW[i]] = 0; }
        return c.hoverEnd(t, u > tD + 0.8);
      },
    };
    // ------------------------------------------------------------------ jumpCatch
    // eyes lock on, crouch (chest down, one rump wiggle), leap straight up (apex 4.2-4.8 cm, no travel) stretching tall with
    // both fore paws reaching up and clapping together over the head at the apex, land (hinds first, the paws still held
    // together at the chest), peek into the closed paws ("got it?"), open them, look up again, paws down, sit
    const evHop = { phase: 'up', impact: 0 };
    function leap(t, h, dx) {   // dx: stage-x travel of this hop (default: back onto the start spot)
      const vy0 = Math.sqrt(2 * 980 * h);
      t.inAir = true; t.landing = false; t.hx0 = R.x; t.hdx = dx == null ? t.x0 - R.x : dx; t.hvy = vy0; t.htf = 2 * vy0 / 980;
      R.air = true; R.airT = 0; R.vy = vy0; R.speed = 0; R.yawRate = 0;
      evHop.phase = 'up'; evHop.impact = 0; c.emit('hop', evHop);
    }
    // both fore paws at a chest-relative spot (sep = half the gap between them); m = wrist angle
    function bothPaws(T, w, sep, dy, dz, m) {
      const oc = 16 * I.chest;
      c.toBody(v2, W[oc + 12], W[oc + 14]);
      const cy = W[oc + 13] - R.y;
      for (let i = 0; i < 2; i++) {
        const sg = i === 0 ? 1 : -1;
        T[LEGW[i]] = w; T[LEGX[i]] = v2[0] + sg * sep; T[LEGY[i]] = Math.max(RS.pawY, cy + dy); T[LEGZ[i]] = v2[2] + dz; T[LEGM[i]] = m; T[LEGD[i]] = 0;
      }
    }
    const jumpCatch = {
      flags: { hover: true, label: 'jumpCatch', reduced: 'headTilt', wrapFast: true },
      init(t) {
        begin(t, 'jumpCatch');
        t.h = 4.25 + 0.5 * t.r(); t.crouch = 0.36 + 0.06 * t.r(); t.peek = 0.38 + 0.1 * t.r(); t.ph = 'lead'; t.wu = -1;
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (preSit(t, dt, T)) return false;
        c.posture = 'sit'; c.noStep = true; R.yawRate = 0;
        markUp(cur[P.eP] > SITC.elev[0] + 6 * D || cur[LEGW[0]] > 0.1 || cur[LEGW[1]] > 0.1 ? 1 : 0);
        // [hover2] the pointer left (c.wrapUp): no leap starts any more. Before the take-off: straight to the landing's
        // 'down' (paws back to the floor, sit); in the air: land, skip the peek, down, sit (<= 0.9 s incl. the air left)
        if (c.wrapUp && t.wu < 0) {
          t.wu = t.t;
          if (t.t < 0.3) return c.hoverEnd(t, true);
          if (t.ph === 'lead' || t.ph === 'crouch' || t.ph === 'push') { t.ph = 'land'; t.peek = -0.1; t.l0 = t.t - 0.12; t.om0 = 0; }
          else if (t.ph === 'air') t.peek = -0.1;
          else if (t.ph === 'land') { const v0 = t.t - t.l0; t.peek = Math.min(t.peek, Math.max(v0 + 0.05, 0.2) - 0.28); }
        }
        const u = t.t;
        if (u < 0.3) { c.perkTargets(T, u, t.o.look || t.o.lookAt); T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.3 * sstep(0, 0.25, u)); return false; }
        c.hoverLook(t);
        T[P.pupil] = Math.max(T[P.pupil], 0.92); T[P.earOut] -= 0.25; T[P.earBack] = 0; T[P.whisk] = 0.8;
        const tc0 = 0.3, tc1 = tc0 + t.crouch;
        if (t.ph === 'lead') { t.ph = 'crouch'; }
        if (t.ph === 'crouch') {   // chest drops ~1 cm, head low and level on the target, one small rump wiggle, tail tip twitch
          dbg.phase = 'crouch';
          const k = sstep(tc0, tc0 + 0.18, u);
          T[P.eC] -= 20 * D * k; T[P.e2] -= 10 * D * k; T[P.eN] -= 16 * D * k; T[P.hP] -= 0.12 * k; T[P.hipY] -= 0.3 * k; T[P.hipZ] -= 0.2 * k; T[P.scapLift] = 0.6 * k;
          const wg = c.bump(tc0 + 0.1, tc1 - 0.02, u);
          T[P.hipX] += 0.35 * Math.sin(2 * PI * (u - tc0 - 0.1) / (t.crouch - 0.12)) * wg; T[P.roll] += 0.05 * Math.sin(2 * PI * (u - tc0 - 0.1) / (t.crouch - 0.12)) * wg;
          T[P.tTip] += 0.8 * Math.sin(2 * PI * 5 * u) * k; omg[P.hipX] = omg[P.roll] = 20;
          if (u >= tc1) { t.ph = 'push'; t.p0 = u; }
          return false;
        }
        if (t.ph === 'push' || t.ph === 'air') {
          // take-off: the spine snaps up (the chest leads), fore paws sweep out and up past the face; airborne the body
          // stretches tall, the paws meet over the head at the apex, then come down together to the chest
          const v = u - t.p0;
          omg[P.eP] = omg[P.e1] = omg[P.e2] = omg[P.eC] = 15; omg[P.eN] = 14; omg[P.hipY] = omg[P.hipZ] = 14; omg[P.hP] = 12;
          riseTargets(T, 1, JC); T[P.hP] -= 0.25;   // chin up at the target
          // paws: up past the face on the ground (routed out to the sides: a paw passing straight up in front of the
          // shoulder crosses the elbow pole line and flips the elbow), together over the head at the apex
          const fu = t.ph === 'air' ? clamp(R.airT / t.htf, 0, 1) : 0;
          const clap = sstep(0.15, 0.5, fu);
          const up = sstep(0.02, 0.27, v), sep = (1.25 + 1.9 * c.bump(0.04, 0.44, v)) * (1 - clap) + 0.32 * clap;
          bothPaws(T, sstep(0, 0.06, v), sep, -0.4 + (JC.pawY - 0.8) * up + 0.8 * clap, 2.4 + 1.0 * clap, -0.6 + 0.8 * clap);   // clap above and in front of the brow
          T[P.scapLift] = JC.scap * up;   // the shoulder blades ride up with the reach
          for (let i = 0; i < 2; i++) { omg[LEGW[i]] = 24; omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = omg[LEGM[i]] = 25; }
          T[P.spread] = 0.8 * (1 - clap) + JCF.spread * clap; T[P.tLift] = 0.4; T[P.tCurl] = -0.1;   // [hover2 fix] toes spread at the catch
          if (t.ph === 'push') { dbg.phase = 'push'; if ((v >= 0.38 && cur[P.eC] > (TUNE.eC - 14) * D && cur[P.hipY] > TUNE.hipY - 0.35) || v > 0.5) { leap(t, t.h); t.ph = 'air'; dbg.apex = t.h; } return false; }
          dbg.phase = 'air';
          // [hover2] in the air the hind paws tuck up under the belly and the tail whips; they reach down again to land
          const tk = env(fu, 0.04, 0.3, 0.55, 0.86);
          for (let i = 2; i < 4; i++) {
            const L = c.gait.legs[i]; c.toBody(v2, L.out[0], L.out[2]);
            T[LEGW[i]] = tk; T[LEGX[i]] = v2[0] * (1 - 0.25 * tk); T[LEGY[i]] = RS.pawY + 3.2 * tk; T[LEGZ[i]] = v2[2] + 1.6 * tk; T[LEGD[i]] = 0;
            omg[LEGW[i]] = 30; omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = 30;
          }
          T[P.tTip] += 1.3 * Math.sin(2 * PI * 2.6 * R.airT + 0.4);
          if (t.landing) { t.ph = 'land'; t.l0 = u; }
          return false;
        }
        // land: hinds take it (the body settles back onto the haunches), paws held together at the chest; peek; open; down
        const v = u - t.l0;
        const pe = t.peek, tOpen = 0.28 + pe, tDown = tOpen + 0.22, tEnd = tDown + 0.38;
        dbg.phase = v < 0.18 ? 'land' : v < tOpen ? 'peek' : v < tDown ? 'open' : v < tEnd ? 'down' : 'sit';
        if (t.ph === 'land' && v > dt * 1.5 && !t.om0) { t.om0 = 1; c.restoreOmega(); }
        const k = 0.55 * (1 - sstep(tOpen, tDown + 0.2, v));
        riseTargets(T, k);
        const abs = t.peek < 0 && t.wu >= 0 && v < 0.13 ? 0 : env(v, 0, 0.04, 0.12, 0.24);   // [hover2] a squash held 0.12 s
        T[P.hipY] -= 0.6 * abs; T[P.eC] -= 7 * D * abs; T[P.puff] = Math.max(T[P.puff], 0.25 * abs);
        // peek: the head dips and the eyes look into the paws; then up at the cursor again
        const pk = env(v, 0.2, 0.32, tOpen - 0.05, tOpen + 0.12);
        T[P.hP] += JCF.dip * pk; T[P.eN] -= JCF.eN * D * pk;   // [hover2 fix] a glance into the paws, then eyes on the viewer (the deeper peek read as a scowl from the page camera)
        if (pk > JCF.look) { c.taskLookOn = true; const oc = 16 * I.chest; c.taskLook[0] = W[oc + 12]; c.taskLook[1] = W[oc + 13] + 1.4; c.taskLook[2] = W[oc + 14] + 3.6; }
        const op = sstep(tOpen - 0.02, tOpen + 0.16, v), reach = sstep(tDown - 0.06, tDown + 0.24, v);
        if (reach <= 0) {
          const dn = sstep(0.0, 0.2, v), lat = 2.0 * c.bump(0.0, 0.22, v);
          bothPaws(T, 1, 0.32 + lat + 1.0 * op, 4.8 - 5.1 * dn + 0.2 * op, JCF.lz + JCF.lzd * dn, (0.2 - 0.6 * dn) - 0.6 * op);
        }
        else for (let i = 0; i < 2; i++) tuckPaw(T, i, 1 - sstep(tDown + 0.2, tDown + 0.34, v), reach);
        for (let i = 0; i < 2; i++) { omg[LEGW[i]] = 16; if (reach <= 0 && v < JCF.bv) omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = omg[LEGM[i]] = 20; }   // [hover2 fix] brisk only while the catch comes down (v < JCF.bv), then 2.2.0 rates (with omega 20 a cut in the peek popped 1.37 cm, 2.2.0 1.14; now 1.04)
        // [hover2] got it: the eyes come up to the viewer with a happy squint-blink
        if (t.wu < 0) { const hb = env(v, tOpen + 0.04, tOpen + 0.2, tDown + 0.06, tDown + 0.3); c.happyFace(T, hb); T[P.hP] -= 0.1 * hb; }
        if (v > tEnd && !t.rest) { t.rest = 1; c.restoreOmega(); for (let i = 0; i < 2; i++) T[LEGW[i]] = 0; }
        return c.hoverEnd(t, v > tEnd + 0.05);
      },
    };
    // ------------------------------------------------------------------ pronk
    // up from the sit into a tall stand, back slightly arched, tail up and stiff, ears up; 2-3 stiff-legged boing bounces
    // in place (all four paws leave and land together, apex 2.3-2.7 cm, ~0.1 s on the ground with little knee flex); the
    // last landing absorbs deeper; sit on the start spot
    // [hover2] pronk: the stiff-legged "boing" of a playful kitten, big enough to read at home (apex ~3.8-4.2 cm, the floor
    // gap shows under the window edge): up into an arched stand (back humped, tail up with a hooked tip, fur puffed, ears
    // up, eyes wide); 3 bounces: a deep squash before each take-off, the legs snap straight in the air (stretch), a squash
    // on each landing; the middle one is the sideways "crab" hop (the body bent sideways, hopping out 1.3 cm), the last
    // hops back onto the start spot and lands deeper; sit
    const PK = { arch: 1.3, h: 3.9, side: 1.3, air: 0.9, om: 18 };
    if (MK.__upTunePK) for (const k of Object.keys(MK.__upTunePK)) if (k in PK) PK[k] = +MK.__upTunePK[k];
    function pronkPose(T, k, ak) {   // ak: arch amount (the full hump only in the air; a big hump on the ground under a cut walk pops the fore legs)
      const ka = k * (ak == null ? 0.5 : ak);
      T[P.eP] += 36 * D * ka * PK.arch; T[P.e1] += 32 * D * ka * PK.arch; T[P.e2] -= 12 * D * ka * PK.arch; T[P.eC] -= 20 * D * ka * PK.arch; T[P.eN] += 10 * D * k;   // humped back
      T[P.hipZ] -= 0.25 * k;   // (as the dance's arch: the blade slide gives the fore reach)
      T[P.hipY] += 0.35 * k; T[P.puff] = Math.max(T[P.puff], 0.35 * k);
      T[P.tLift] = T[P.tLift] * (1 - k) + 1.55 * k; T[P.tCurl] = T[P.tCurl] * (1 - k) - 0.25 * k;
      T[P.earOut] -= 0.25 * k; T[P.earBack] = 0; T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.3 * k); T[P.whisk] = 0.6 * k;
      T[P.lidU] = Math.min(T[P.lidU], 0.06 * (1 - k) + 0.02); T[P.hP] -= 0.16 * k; T[P.eN] += 6 * D * k;   // eyes wide, chin up out of the hump (no under-the-brow look)
    }
    const pronk = {
      flags: { hover: true, label: 'pronk', reduced: 'slowBlink', wrapFast: true },
      init(t) {
        begin(t, 'pronk');
        t.n = 3; t.k = 0; t.hh = PK.h + 0.3 * t.r(); t.gnd = 0.1 + 0.02 * t.r(); t.ph = 'rise'; t.sd = t.r() < 0.5 ? 1 : -1; t.wu = -1; t.cs = 0;
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (preSit(t, dt, T)) return false;
        // [hover2] the pointer left (c.wrapUp): no new bounce; a hop in the air lands, then sit (<= 0.9 s)
        if (c.wrapUp && t.wu < 0) {
          t.wu = t.t;
          if (t.t < 0.3) return c.hoverEnd(t, true);
          if (t.ph === 'rise' || (t.ph === 'boing' && !t.inAir && !t.landing)) { c.restoreOmega(); t.ph = 'sit'; c.sub(t, 'sit', { fast: 1 }); }
          else if (t.ph === 'boing') t.n = t.j + 1;   // this landing is the last
        }
        if (t.t < 0.3) { c.posture = 'sit'; c.noStep = true; c.perkTargets(T, t.t, t.o.look || t.o.lookAt); return false; }
        c.hoverLook(t);
        const GL = c.gait.legs, allPl = GL[0].planted && GL[1].planted && GL[2].planted && GL[3].planted && cur[LEGW[0]] < 0.05 && cur[LEGW[1]] < 0.05 && cur[LEGW[2]] < 0.05 && cur[LEGW[3]] < 0.05;
        if (t.ph === 'rise') {   // quick rise to the stand (no turn); the paws settle before the first bounce
          dbg.phase = 'rise';
          c.posture = 'stand'; R.yawRate = 0; R.speed = 0;
          const k = sstep(0.3, 0.6, t.t); pronkPose(T, k); omg[P.hipY] = omg[P.sitW] = 11;
          if (t.t > 0.55 && cur[P.hipY] > -0.4 && cur[P.sitW] < 0.05 && allPl && GL[0].err < 0.8 && GL[1].err < 0.8) { t.ph = 'boing'; t.pt = 0; t.j = 0; }
          return false;
        }
        if (t.ph === 'boing') {   // squash (0.12 s), snap up (legs straight), ballistic, squash on landing, again
          dbg.phase = BOING[Math.min(t.j, 3)];
          c.posture = 'stand'; c.noStep = true; R.yawRate = 0; R.speed = 0;
          pronkPose(T, 1, t.inAir ? 0.5 + PK.air * c.bump(0, 0.75, clamp(R.airT / t.htf, 0, 1)) : 0.5);
          if (t.inAir) { omg[P.eP] = omg[P.e1] = omg[P.e2] = omg[P.eC] = PK.om; }
          const last = t.j >= t.n - 1, crab = t.j === 1 && t.n === 3;
          const pre = t.inAir || t.landing ? 0 : env(t.pt, 0, 0.06, t.gnd - 0.02, t.gnd + 0.03);
          T[P.hipY] -= 0.75 * pre + (last ? 1.1 : 0.7) * c.landPulse(t); omg[P.hipY] = 22;
          T[P.eC] -= 6 * D * pre;
          if (t.inAir) {   // stretch: legs snap straight and a little apart, tail up, ears up
            const fu = clamp(R.airT / t.htf, 0, 1), st = fu < 0.5 ? c.bump(0, 1, fu) : 1;   // [hover2 integ] legs stay long into the touch-down (re-tucking them before it landed the paws 1.3 cm high: a 0.17 cm settle after planting = page slip)
            T[P.hipY] += 0.4 * st; T[P.tLift] += 0.2; T[P.earOut] -= 0.1; T[P.spread] = 0.6 * st;
            if (t.crab) { const sb = c.bump(0, 0.64, fu); T[P.bend] += 0.28 * t.cs * sb; T[P.roll] += 0.1 * t.cs * st; T[P.hY] -= 0.2 * t.cs * st; T[P.tTip] += 0.8 * t.cs * st; omg[P.bend] = 20; omg[P.roll] = 16; }   // (the side bend is gone by the touch-down: a cut lands straight)
          }
          if (!allPl && !t.inAir && !t.landing) t.pt = Math.min(t.pt, 0.03);
          if (!t.inAir && !t.landing && t.pt >= t.gnd && allPl && t.wu < 0) {
            t.crab = crab; t.cs = crab ? t.sd : 0;
            const dx = crab ? t.sd * PK.side : t.x0 - R.x;
            leap(t, t.hh * (t.j === 0 ? 0.94 : 1), dx); dbg.apex = t.hh;
          }
          if (t.landing && t.pt > (last ? 0.2 : 0.06)) {
            t.landing = false; t.pt = 0; t.crab = false;
            if (last) { c.restoreOmega(); t.ph = 'sit'; c.sub(t, 'sit', { fast: 1 }); } else t.j++;
          }
          return false;
        }
        dbg.phase = 'sit';
        if (Math.abs(R.yaw) > 0.01) { c.turnLinear(0, dt, 2.5, 5); c.colSet = 1; c.gbody.quick = true; }
        return c.subStep(t, dt, T) && c.hoverEnd(t, true);
      },
    };

    // ship switch: set a kind true only once it passes its acceptance (HOVER-DESIGN.md §6)
    const READY = { standUp: true, boxing: true, jumpCatch: true, pronk: true };
    const DEV = !!(MK.__tricksDev || MK.__playDev);
    const ALL = { standUp, boxing, jumpCatch, pronk };
    const kinds = {}, ready = {};
    for (const k of Object.keys(ALL)) if (READY[k] || DEV) { kinds[k] = ALL[k]; ready[k] = true; }
    return { kinds, hooks: { life: lifeHook }, ready };
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
