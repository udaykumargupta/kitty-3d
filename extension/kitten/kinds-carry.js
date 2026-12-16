// kitten/kinds-carry.js — MK.AnimPacks.carry: animation pack (A-CARRY; pickup, drop, carried/fall/land hooks). Contract: SPEC §3.3 "Animation packs" and the
// ctx / hook table at the top of kitten/animator.js. Assigns only at load (SPEC §1.3); the factory runs once per
// Animator.create(c) and must allocate its scratch there, never per frame.
//
// M3 carry (brief §3.8, touch STUDY §3.2):
//   pickup (override)  C1 lift-off: hang 0 → 1 (ease in-out 0.30 s) about the scruff, front paws leave first, hinds
//                      0.12 s later, a small "oh!" (0-0.2 s), passive by 0.35-0.8 s. 'carried' from the first frame.
//   carried hook       (carriedReplace) scruff follow τ 35 ms; physical pendulum L 8 cm (ω0 11.1 rad/s), ζ 0.16,
//                      sub-steps 1/120 s, |a_x| ≤ 1500, a_y ≥ -600, soft limit 35°·tanh(θ/35°); velocity trail
//                      -5° per 50 cm/s (±12°, τ 0.15 s); lags: legs τ 70 ms (+10 % overshoot), tail base 30 ms → tip
//                      205 ms (1.3×), ears 50 ms. C2 dangle: curled spine, hind legs tucked, front legs relaxed, tail
//                      curled under, lids 0.5, breathing 30/min at 1.2×; "whee" above 120 cm/s; a slow blink after
//                      4 s still and one lazy hind-paw paddle at ~7 s.
//   drop (override)    { vx, vy, x } C3 release, C4 time-aware righting (fall hook, fallReplace), C5 front-first
//                      landing with an impact-scaled crouch (land hook), C6 recover: blink, optional shake, face, sit.
//   reduced motion     pendulum critically damped ±8°, no trail; drop = a 0.35 s eased descent to x, soft land.
// Core sync (requested, see artifacts/motion-m3/a-carry/SPEC-DELTA.md): c.dangleOff (pack-driven dangle legs) and
// c.hangYaw (yaw toward travel). Both are feature-detected: on a core without them the built-in dangle legs and the
// fixed 17° hanging yaw stay, and everything else here still runs.
(function (MK) {
  'use strict';
  (MK.AnimPacks || (MK.AnimPacks = {})).carry = function (c) {
    const P = c.P, R = c.R, cur = c.cur, vel = c.vel, omg = c.omg, W = c.W, I = c.I, sk = c.sk, D = c.D, PI = c.PI;
    const LEGW = c.LEGW, LEGX = c.LEGX, LEGY = c.LEGY, LEGZ = c.LEGZ, LEGM = c.LEGM, LEGD = c.LEGD;
    const clamp = c.clamp, sstep = c.sstep, env = c.env, bump = c.bump;
    const corePickup = c.kind('pickup'), coreDrop = c.kind('drop');   // the core entries (factories run before the merge)
    const HAS_DANGLE = 'dangleOff' in c, HAS_YAW = 'hangYaw' in c;
    const LEGD_B = MK.IK.legIndex(sk).map((g) => g.digit);   // the digit bone (fingers / toes) of each leg
    if (HAS_DANGLE) c.dangleOff = true;   // only acts while hanging (hang > 0.01): the pack places every paw then

    // ---------------------------------------------------------------- tuning (brief §3.8)
    const K = {
      L: 8, zeta: 0.3, g: 980, sub: 1 / 120, tauPiv: 0.035, axMax: 1500, ayMin: -600, ayMax: 1500,
      knee: 0.5, lim: 35 * D, floorM: 0.6, liftUp: 18, liftDown: 6, rLift1: 2.2, rLift2: 1.0, vRot1: 26, vRot2: 18, kLift: 8, trailPer: 4.2 * D / 50, trailMax: 12 * D, tauTrail: 0.15,
      redLim: 8 * D,
      reachF: 8.5, reachH: 4.0, fallYaw: 34 * D, liftOm: 6, liftOmT: 5, liftT: 0.30, foreW: [0.0, 0.85], hindW: [0.12, 1.0],
      sdTail: 0.3, sdTailW: 5, sdTR: 0.5, liftT2: 0.4, vLock: 15, vFree: 60, aLock: 200, aDec: 300, lifeV: 2.0, lifeA: 20, plantT: 0.1, pawV: 14, pawVH: 12, hindRmin: 2.1, wRamp: 0.12, wRampH: 0.3, wMin: 0, foreSlack: 0.12, pawV2: 60, foreT: 0.3, hindT: [0.12, 0.4], hindKT: 0.9,   // set-down: tail lift target / omega while the body un-hangs on the floor
      HANG_LOW: HAS_DANGLE ? 13.2 : 14.0, tLift: -0.6, tCurl: -0.6,   // HANG_LOW: scruff → lowest point (tucked; the built-in straight legs hang lower)
    };
    c.setHangLow(K.HANG_LOW);
    const OM0 = Math.sqrt(K.g / K.L), CD = 2 * K.zeta * OM0;

    // ---------------------------------------------------------------- state (allocated once)
    const S = {
      gx: 0, gy: 0, gpx: 0, gpy: 0, vx: 0, vy: 0, ax: 0, ay: 0,
      th: 0, om: 0, trail: 0, swing: 0,
      legA: 0, legV: 0, tailB: 0, tailT: 0, ear: 0,
      still: 0, blinked: false, paddleT: -1, whee: 0, active: false,
      // drop / fall / land
      drop: false, core: false, rel: 0, h: 0, tF: 0.2, tR: 0.15, mode: 0, vxr: 0, red: false, x0: 0, y0: 0, xT: 0,
      landed: false, landPt: 0, impact: 0, vLand: 0, shake: false, faceYaw: 0, hang0: 1,
      lowAtRel: 0, lead: 0.08, homeLo: NaN, homeHi: NaN, walkOut: false, ySide: 1, slowOm: false, low0: 0, lift: 0, clr: 1, hp: 0,
    };
    const dbg = { theta: 0, omega: 0, phase: 'idle', trail: 0, still: 0, hangLow: K.HANG_LOW, dangle: HAS_DANGLE, yaw: HAS_YAW, h: 0, tFall: 0, impact: 0, frontFirstMs: 0, legD: [0, 0, 0, 0] };
    c.debug('carry', () => dbg);
    const v = new Float64Array(3), hipB = new Float64Array(6), shB = new Float64Array(6);
    const legT = new Float64Array(12);   // body-frame paw targets per leg
    const ext = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    const touch = new Float64Array(4);
    const lock = new Float64Array(12);
    const md0 = new Float64Array(8), md0w = new Float64Array(4), ov0 = new Float64Array(12), ovUse = new Uint8Array(4);     // pickup: each leg's effective metapodial angle and digit curl (no knee flip)   // pickup: each paw's world spot (held until that leg leaves)
    const cts = [0, 1, 2, 3].map(() => ({ leg: '', planted: true, x: 0, y: 0, z: 0 }));
    const e0 = new Float64Array(8);      // drop: spine/head params at release
    const pp = new Float64Array(12), fy0 = new Float64Array(12);   // capped paw targets (body frame) while carried
    const pr = new Float64Array(2);      // predicted root (x, y) for this frame   // sim time each paw's override weight hit 0 after a landing

    // ---------------------------------------------------------------- small rotation helpers (in place on v)
    function rx(a) { const cs = Math.cos(a), sn = Math.sin(a), y = v[1], z = v[2]; v[1] = y * cs - z * sn; v[2] = y * sn + z * cs; }
    function ry(a) { const cs = Math.cos(a), sn = Math.sin(a), x = v[0], z = v[2]; v[0] = x * cs + z * sn; v[2] = -x * sn + z * cs; }
    function rz(a) { const cs = Math.cos(a), sn = Math.sin(a), x = v[0], y = v[1]; v[0] = x * cs - y * sn; v[1] = x * sn + y * cs; }
    // soft limit: linear up to K.knee of the limit (17.5° of 35°), then a tanh knee to the hard limit
    function soft(x, lim) {
      const k = lim * K.knee, ax = Math.abs(x);
      return ax <= k ? x : Math.sign(x) * (k + (lim - k) * Math.tanh((ax - k) / (lim - k)));
    }
    function yawEff(h) { return R.yaw * (1 - h) + (0.3 + (HAS_YAW ? c.hangYaw : 0)) * h; }
    // world point (bone head) → body frame with the root rotation of the last built pose
    function boneBody(out, o, bone, h, sw) {
      const b = 16 * bone;
      v[0] = W[b + 12] - R.x; v[1] = W[b + 13] - R.y; v[2] = W[b + 14] - R.z;   // [fix] R.z: 0 at home (identical); a page pickup
      rz(sw * h); ry(-yawEff(h)); rx(1.32 * h);
      out[o] = v[0]; out[o + 1] = v[1]; out[o + 2] = v[2];
    }
    // hang-frame offset (x lateral, y world up, z toward the belly side; yawed with the body) → body-frame offset,
    // the limb trailing the body's swing by d (rad)
    function hangOff(x, y, z, h, d) {
      const ye = yawEff(h);
      v[0] = x; v[1] = y; v[2] = z;
      ry(ye); rz(d * h); ry(-ye); rx(1.32 * h);
    }
    function setLeg(i, w, x, y, z, m, dg) {
      const a = LEGW[i]; c.tgt[a] = w; cur[a] = w; vel[a] = 0;
      c.tgt[LEGX[i]] = cur[LEGX[i]] = x; vel[LEGX[i]] = 0;
      c.tgt[LEGY[i]] = cur[LEGY[i]] = y; vel[LEGY[i]] = 0;
      c.tgt[LEGZ[i]] = cur[LEGZ[i]] = z; vel[LEGZ[i]] = 0;
      c.tgt[LEGM[i]] = cur[LEGM[i]] = m; vel[LEGM[i]] = 0;
      c.tgt[LEGD[i]] = cur[LEGD[i]] = dg; vel[LEGD[i]] = 0;
    }
    function setP(T, p, x) { T[p] = x; cur[p] = x; vel[p] = 0; }
    // scruff in the world from the last built pose (the same point placeCarried pins to the grab point)
    function scruff(out) {
      const o = 16 * I.neck, n3 = 3 * I.neck;
      const px = (sk.tail[n3] - sk.head[n3]) * 0.75, py = (sk.tail[n3 + 1] - sk.head[n3 + 1]) * 0.75 + 1.6, pz = (sk.tail[n3 + 2] - sk.head[n3 + 2]) * 0.75;
      out[0] = W[o] * px + W[o + 4] * py + W[o + 8] * pz + W[o + 12];
      out[1] = W[o + 1] * px + W[o + 5] * py + W[o + 9] * pz + W[o + 13];
    }
    const sc = new Float64Array(2);
    const SIT_FAST = { fast: true };
    const SLOW = [P.hipZ, P.hipY, P.sitW, P.eC, P.eN, P.bend, P.roll, P.chestRoll, P.hP, P.hY, P.hR, P.jaw, P.scapLift, P.scapP, P.scapS], SLOWT = [P.tLift, P.tCurl, P.tWrap];
    const SPINE = [P.eP, P.e1, P.e2, P.eC, P.eN], SPH = [P.eP, P.e1, P.e2, P.eC, P.eN, P.hP], TAILP = [P.tLift, P.tCurl, P.tSide, P.tTip];

    // ---------------------------------------------------------------- carried (every carried update)
    function carried(dt, T) {
      const ct = c.carryT, red = c.reduced;
      if (S.slowOm && ct > 0.8) { S.slowOm = false; c.restoreOmega(); }
      if (S.yawFix && dt > 0) {   // [fix] page pickup facing away: ease the root yaw to the viewer (τ 0.15 s) inside the lift
        R.yaw = c.wrapA(R.yaw); R.yaw -= R.yaw * (1 - Math.exp(-dt / 0.15)); R.yawRate = 0;
        if (Math.abs(R.yaw) < 1e-3) { R.yaw = 0; S.yawFix = false; }
      }
      const h0 = clamp(cur[P.hang], 0, 1), sw0 = R.swing;
      if (HAS_DANGLE) {
        boneBody(hipB, 0, I.thighL, h0, sw0); boneBody(hipB, 3, I.thighR, h0, sw0);
        boneBody(shB, 0, I.upperArmL, h0, sw0); boneBody(shB, 3, I.upperArmR, h0, sw0);
      }
      // 1) scruff follow (τ 35 ms) → R.grab (placeCarried pins the scruff there); our own dt-based velocity/acceleration
      if (dt > 0) {
        const tau = ct < 0.35 ? 0.1 + (K.tauPiv - 0.1) * sstep(0.1, 0.35, ct) : K.tauPiv;   // a gentle first lift
        const a = 1 - Math.exp(-dt / tau);
        S.gpx = S.gx; S.gpy = S.gy;
        if (ct < K.liftT2) {
          // lift-off: a critically damped second-order follow (wn 10 → 30 rad/s) so the scruff accelerates from rest — no
          // velocity step in the first frame while the paws are still on the floor (a first-order follow jumps)
          const wn = 10 + 20 * sstep(0, K.liftT2, ct), n2 = 2;
          for (let k = 0; k < n2; k++) {
            const h = dt / n2;
            S.gvx += (wn * wn * (R.dragX - S.gx) - 2 * wn * S.gvx) * h; S.gvy += (wn * wn * (R.dragY - S.gy) - 2 * wn * S.gvy) * h;
            S.gx += S.gvx * h; S.gy += S.gvy * h;
          }
          // hand over to the first-order follow without a velocity step
          const bl = sstep(K.liftT2 - 0.1, K.liftT2, ct);
          if (bl > 0) { S.gx += ((S.gpx + (R.dragX - S.gpx) * a) - S.gx) * bl; S.gy += ((S.gpy + (R.dragY - S.gpy) * a) - S.gy) * bl; }
        } else { S.gx += (R.dragX - S.gx) * a; S.gy += (R.dragY - S.gy) * a; }
        const vxr = (S.gx - S.gpx) / dt, vyr = (S.gy - S.gpy) / dt;
        const nvx = S.vx + (vxr - S.vx) * a, nvy = S.vy + (vyr - S.vy) * a;
        S.ax = clamp((nvx - S.vx) / dt, -K.axMax, K.axMax); S.ay = clamp((nvy - S.vy) / dt, K.ayMin, K.ayMax);
        S.vx = nvx; S.vy = nvy;
      }
      scruff(sc);
      // floor guard: the hand lifts the whole kitten so the hanging body never swings below the floor (the core clamps the
      // root at y >= 0, so a scruff held low while the hang rotates would push the rear through the floor). Clearance of
      // the last built pose against a floor target that eases from the start pose's own lowest point (a sit's paws) to
      // +floorM; a deficit raises a lift offset (rate-limited, never a jump), a surplus lets it go again slowly.
      c.extents(ext);
      S.clr = 1;
      if (Number.isFinite(sc[1]) && Number.isFinite(ext.minY) && dt > 0) {
        const lowT = Math.min(K.floorM, S.low0 + (K.floorM - S.low0) * sstep(0, 0.4, ct));
        S.clr = R.y + ext.minY - lowT;
        if (S.clr < 0) S.lift += Math.min(-S.clr, K.liftUp * dt);
        else if (S.clr > 0.3) S.lift = Math.max(0, S.lift - Math.min(S.clr - 0.3, K.liftDown * dt));
      }
      let gyE = S.gy + S.lift;
      pr[0] = R.x + (S.gx - sc[0]); pr[1] = R.y + (gyE - sc[1]);
      // while a paw is still held on the floor the root rises at <= vLock (accelerating from rest): the held legs extend
      // at a hand's gentle lifting speed instead of the drag's (a locked paw moves against the body as fast as the root)
      // (the pose changes this frame too: predict the scruff's height over the root from its last step)
      const srel = sc[1] - R.y, dS = Number.isFinite(S.srel) ? srel - S.srel : 0; S.srel = srel;
      if (dt > 0 && ct < 0.9 && (S.hp < K.hindW[1] || S.lagY > 0.005)) {   // (and until a held-back rise has caught up, accel-limited)
        pr[1] -= dS;
        const vMax = (K.vLock + (K.vFree - K.vLock) * sstep(K.hindW[0], K.hindW[1], S.hp)) * (0.15 + 0.85 * sstep(0.04, 0.2, ct));   // barely rising while the override takes the legs over
        const vA = Math.min(vMax, Math.max(0, S.ryv) + K.aLock * dt, Math.sqrt(2 * K.aDec * Math.max(0, pr[1] - R.y)) + K.aDec * dt), lim = R.y + vA * dt;   // brakes into the hand, no sudden stop
        S.lagY = Math.max(0, pr[1] - lim);
        if (pr[1] > lim) { gyE -= pr[1] - lim; pr[1] = lim; }
        pr[1] += dS;
      }
      S.ryv = dt > 0 ? (pr[1] - R.y) / dt : 0;
      dbg.pr = pr[1]; dbg.gyE = gyE; dbg.srel = srel;
      R.grabX = S.gx; R.grabY = gyE; R.grabVX = S.vx; R.grabVY = S.vy;
      // 2) pendulum θ'' = -((g + a_y)/L) sin θ - (a_x/L) cos θ - c θ', sub-stepped at ≤ 1/120 s
      const n = Math.max(1, Math.ceil(dt / K.sub - 1e-9)), hs = dt / n;
      const cdamp = red ? 2 * OM0 : CD;
      for (let k = 0; k < n; k++) {
        const acc = -((K.g + S.ay) / K.L) * Math.sin(S.th) - (S.ax / K.L) * Math.cos(S.th) - cdamp * S.om;
        S.om += acc * hs; S.th += S.om * hs;
        if (S.th > 1.2) { S.th = 1.2; if (S.om > 0) S.om = 0; } else if (S.th < -1.2) { S.th = -1.2; if (S.om < 0) S.om = 0; }
      }
      const trT = red ? 0 : -clamp(S.vx * K.trailPer, -K.trailMax, K.trailMax);
      S.trail += (trT - S.trail) * (1 - Math.exp(-dt / K.tauTrail));
      S.swing = soft(S.th + S.trail, red ? K.redLim : K.lim);
      R.swing = S.swing; R.swingV = S.om;
      // 3) hang ramp (C1): ease in-out over 0.30 s, from wherever it is (a pickup from the air / lying)
      if (HAS_DANGLE || S.hang0 > 0.01) {
        // rate-limited lift (no pop): the body swings up at <= rLift1 /s (rLift2 after 0.33 s), eased in over 0.12 s and
        // out exponentially near the hang; it waits while the floor guard is short of clearance
        if (dt > 0) {
          const rm = Math.min(K.rLift1 + (K.rLift2 - K.rLift1) * sstep(0.30, 0.36, ct), (K.vRot1 + (K.vRot2 - K.vRot1) * sstep(0.30, 0.36, ct)) / (1.32 * S.rExt)) * sstep(0, 0.12, ct + dt) * (S.clr < 0 ? 0.3 : 1);
          S.hp = Math.min(1, S.hp + Math.min(rm, K.kLift * (1.002 - S.hp)) * dt);
        }
        setP(T, P.hang, S.hang0 + (1 - S.hang0) * S.hp);
      }
      else {
        // frozen core: the built-in dangle ignores leg overrides once hang > 0.01, so first ease any override (a sit's
        // haunch paws) onto the gait spots for 60 ms with the body still level, then lift
        setP(T, P.hang, ct < 0.06 ? 0 : sstep(0.06, 0.06 + K.liftT, ct));
        if (ct < 0.06) for (let i = 0; i < 4; i++) { const w = cur[LEGW[i]] * Math.max(0, 1 - dt / Math.max(dt, 0.06 - ct + dt)); cur[LEGW[i]] = w; c.tgt[LEGW[i]] = w; vel[LEGW[i]] = 0; }
      }
      const hh = clamp(cur[P.hang], 0, 1);
      // lags (second order for the limbs: τ ≈ 70 ms, ~10 % overshoot)
      const wl = 15, zl = 0.6;
      S.legV += (-2 * zl * wl * S.legV - wl * wl * (S.legA - S.swing)) * dt; S.legA += S.legV * dt;
      S.tailB += (S.swing - S.tailB) * (1 - Math.exp(-dt / 0.03));
      S.tailT += (S.swing - S.tailT) * (1 - Math.exp(-dt / 0.205));
      S.ear += (S.swing - S.ear) * (1 - Math.exp(-dt / 0.05));
      // yaw: 17° to the viewer (core) ± up to 15° toward travel (τ 0.4 s)
      if (HAS_YAW) { const yT = red ? 0 : clamp(S.vx / 60, -1, 1) * 15 * D; c.hangYaw = c.hangYaw + (yT - c.hangYaw) * (1 - Math.exp(-dt / 0.4)); }
      // stillness
      const spd = Math.hypot(S.vx, S.vy);
      S.still = spd < 4 && Math.abs(S.th) < 0.05 ? S.still + dt : 0;
      const fast = spd > 120 ? 1 : 0;
      S.whee += (fast - S.whee) * (1 - Math.exp(-dt / (fast ? 0.08 : 0.35)));
      // 4) dangle (C2): spine curled (ventroflexion), head sags a little so the face looks out at the viewer
      const pas = sstep(0.35, 0.8, ct);   // passive by 0.35-0.8 s
      T[P.sitW] = 0;
      T[P.eP] = (4 + 15 * pas) * D; T[P.e1] = (10 + 6 * pas) * D; T[P.e2] = (6 - 6 * pas) * D; T[P.eC] = (12 - 14 * pas) * D; T[P.eN] = (30 + 4 * pas) * D;
      T[P.hP] = 1.0 + 0.1 * pas;
      // breathing 30/min at 1.2× while held (the purr is off while carried)
      if (!c.purring) { c.breathRate = 30; c.breathAmp = 1.2; }
      // face: the "oh!" (0-0.2 s), then calm half lids; "whee" on a fast drag
      const oh = env(ct, 0, 0.04, 0.2, 0.45);
      // M4 (judges): calm half lids with the lower lid up (not wide pleading eyes from the raised head)
      T[P.lidU] = 0.1 * oh + (0.72 - 0.3 * S.whee) * (1 - oh); T[P.lidL] = 0.3 * (1 - oh) * (1 - 0.6 * S.whee);
      T[P.pupil] = 0.75 * oh + 0.52 * (1 - oh);
      T[P.earOut] = -0.15 * oh + 0.62 * (1 - oh) + 0.12 * clamp((S.ear - S.swing) * 4, -1, 1);
      T[P.earBack] = 0.45 * (1 - oh) - 0.1 * S.whee;   // relaxed: out and back (a 'whee' drag perks them a little)
      T[P.whisk] = -0.3;
      // held still > 4 s: one slow blink; ~7 s: one lazy hind-paw paddle (0.4 s)
      if (S.still > 4 && !S.blinked) { S.blinked = true; c.life.slowBlink = Math.max(c.life.slowBlink, 1e-3); }
      if (S.blinked && S.still > 4 && S.still < 5.2) c.life.slowBlink = Math.max(c.life.slowBlink, env(S.still, 4, 4.3, 4.7, 5.1));
      if (S.paddleT < 0 && ct > 7 && S.still > 2) S.paddleT = 0;
      if (S.paddleT >= 0 && S.paddleT < 0.4) S.paddleT += dt;
      const pad = S.paddleT >= 0 && S.paddleT < 0.4 ? Math.sin(PI * S.paddleT / 0.4) : 0;
      // 5) tail curled under; base trails the swing a little, the tip more (1.3×)
      setP(T, P.tLimp, 0);
      // M4 (judges): the tail tucks under toward the belly (curl +0.5, wrap 0.3), not hanging straight
      T[P.tLift] = K.tLift; T[P.tCurl] = K.tCurl + 0.5 * pas; T[P.tWrap] = 0.7 * pas;
      setP(T, P.tSide, clamp((S.tailB - S.swing) * 1.0, -0.6, 0.6));
      setP(T, P.tTip, clamp((S.tailT - S.swing) * 1.3, -0.8, 0.8));
      // 6) legs (core sync c.dangleOff): front relaxed under the shoulders, hinds drawn up and tucked
      if (HAS_DANGLE) {
        const dl = (S.swing - S.legA) * 1.0;
        for (let i = 0; i < 4; i++) {
          const front = i < 2, sg = i % 2 === 0 ? 1 : -1, b = front ? shB : hipB, o = (i % 2) * 3;
          if (front) hangOff(-0.35 * sg, -3.0, 0.9, hh, dl);
          else hangOff(-0.45 * sg, 0.3 + 0.6 * pad * (i === 2 ? 1 : 0), 2.1 - 0.8 * pad * (i === 2 ? 1 : 0), hh, dl * 1.2);
          let x = b[o] + v[0], y = b[o + 1] + v[1], z = b[o + 2] + v[2], m = front ? 0.25 : 0.45, dg = front ? 0.45 : 0.7;
          // lift-off: each paw stays on its spot until its leg leaves (fronts at 0, hinds 0.12 s later), then
          // travels to the dangle over 0.2 s (the IK lets it go earlier if the hip rises out of reach)
          const r = Math.max(sstep(front ? K.foreW[0] : K.hindW[0], front ? K.foreW[1] : K.hindW[1], S.hp), front ? sstep(0.06, K.foreT, ct) : sstep(K.hindT[0], K.hindT[1], ct));   // tied to the lift, and by time: the paws come off the floor as the hand lifts (the speed cap below keeps them smooth)
          // the hind knees swing in slowly (a fast knee/meta change sweeps the folded knee ~2 cm in a few frames)
          if (!front && ct < K.hindKT) { const rk = Math.min(r, sstep(K.hindT[0], K.hindKT, ct)); m = md0[2 * i] + (m - md0[2 * i]) * rk; dg = md0[2 * i + 1] + (dg - md0[2 * i + 1]) * rk; }
          if (r < 1) {
            v[0] = lock[3 * i] - pr[0]; v[1] = lock[3 * i + 1] - pr[1]; v[2] = lock[3 * i + 2];
            rz(S.swing * hh); ry(-yawEff(hh)); rx(1.32 * hh);
            // the front paws leave the floor with the chest (fronts first): a locked fore paw never drops more than
            // foreSlack below where it was at the pickup (body frame), so the rising shoulder never straightens the arm
            // (held at its pickup offset from the shoulder: the arm keeps its shape while the chest lifts and leans)
            if (front) { if (!S.ppOk) { fy0[3 * i] = v[0] - b[o]; fy0[3 * i + 1] = v[1] - b[o + 1]; fy0[3 * i + 2] = v[2] - b[o + 2]; } else { v[0] = b[o] + fy0[3 * i]; v[1] = b[o + 1] + fy0[3 * i + 1]; v[2] = b[o + 2] + fy0[3 * i + 2]; } }
            x = v[0] + (x - v[0]) * r; y = v[1] + (y - v[1]) * r; z = v[2] + (z - v[2]) * r;
            m = md0[2 * i] + (m - md0[2 * i]) * r; dg = md0[2 * i + 1] + (dg - md0[2 * i + 1]) * r;
            // a planted paw the rising hip would pull out of reach comes off softly (tanh knee) instead of the leg
            // snapping straight in the IK
            const dx = x - b[o], dy = y - b[o + 1], dz = z - b[o + 2], d = Math.hypot(dx, dy, dz);
            const Lr = front ? K.reachF : K.reachH, kn = 0.72 * Lr, top = 0.9 * Lr;
            if (d > kn) { const k = (kn + (top - kn) * Math.tanh((d - kn) / (top - kn))) / d; x = b[o] + dx * k; y = b[o + 1] + dy * k; z = b[o + 2] + dz * k; }
            dbg.legD[i] = d;
          }
          // a leg already under an override (a groom / bat / knead paw) starts from its own override spot, not the lock
          if (ovUse[i] && ct < 0.25) { const k = sstep(0, 0.25, ct); x = ov0[3 * i] + (x - ov0[3 * i]) * k; y = ov0[3 * i + 1] + (y - ov0[3 * i + 1]) * k; z = ov0[3 * i + 2] + (z - ov0[3 * i + 2]) * k; }
          // paw speed cap (body frame): whatever the leg comes from (a planted sit paw, a groom paw, a curl tuck), the paw
          // travels to the dangle at <= pawV (a lifted kitten's legs fall into the hang; they never snap)
          if (!S.ppOk) { pp[3 * i] = x; pp[3 * i + 1] = y; pp[3 * i + 2] = z; }
          else if (dt > 0) {
            const pv = front ? K.pawV : K.pawVH, cap = (pv * (0.25 + 0.75 * sstep(0, 0.12, ct)) + (K.pawV2 - pv) * sstep(0.7, 1.1, ct)) * dt;
            // polar about the hip / shoulder: the paw swings round the joint (radius and angle capped) instead of cutting
            // straight past it, where the folded leg's knee would flip in the IK
            const bx = b[o], by = b[o + 1], bz = b[o + 2];
            const ux = pp[3 * i] - bx, uy = pp[3 * i + 1] - by, uz = pp[3 * i + 2] - bz, ru = Math.hypot(ux, uy, uz);
            const wx = x - bx, wy = y - by, wz = z - bz, rw = Math.hypot(wx, wy, wz);
            if (ru > 1e-3 && rw > 1e-3) {
              const dr = clamp(rw - ru, -cap, cap), r1 = front ? ru + dr : Math.max(ru + dr, Math.min(ru, K.hindRmin)), capA = Math.sqrt(Math.max(0, cap * cap - dr * dr));
              const cs = clamp((ux * wx + uy * wy + uz * wz) / (ru * rw), -1, 1), ang = Math.acos(cs);
              const f = ang > 1e-5 ? Math.min(1, capA / Math.max(r1, 0.5) / ang) : 1;
              // slerp the direction by f
              const sa = Math.sin(ang), k0 = sa > 1e-5 ? Math.sin((1 - f) * ang) / sa : 1 - f, k1 = sa > 1e-5 ? Math.sin(f * ang) / sa : f;
              const dx = k0 * ux / ru + k1 * wx / rw, dy = k0 * uy / ru + k1 * wy / rw, dz = k0 * uz / ru + k1 * wz / rw, dn = Math.hypot(dx, dy, dz) || 1;
              pp[3 * i] = bx + dx / dn * r1; pp[3 * i + 1] = by + dy / dn * r1; pp[3 * i + 2] = bz + dz / dn * r1;
            } else { pp[3 * i] = x; pp[3 * i + 1] = y; pp[3 * i + 2] = z; }
            x = pp[3 * i]; y = pp[3 * i + 1]; z = pp[3 * i + 2];
          }
          const wr = front ? K.wRamp : K.wRampH;
          setLeg(i, ct < wr ? Math.max(K.wMin, md0w[i] + (1 - md0w[i]) * sstep(0, wr, ct)) : 1, x, y, z, m, dg);   // the override takes the leg over softly
        }
      }
      if (HAS_DANGLE) S.ppOk = true;
      dbg.theta = S.swing; dbg.omega = S.om; dbg.trail = S.trail; dbg.still = S.still; dbg.phase = ct < 0.35 ? 'lift' : 'dangle';
    }

    // ---------------------------------------------------------------- pickup (override)
    const pickup = {
      flags: { override: true, inAirOk: true, label: 'carried' },
      init(t) {
        const wasAir = R.air;
        S.hang0 = clamp(cur[P.hang], 0, 1);
        scruff(sc);
        // reach of the body about the scruff (an outstretched tail / a stretch reaches ~15 cm, a sit's curled tail ~9):
        // the hang rotation rate is held to a surface speed, so a long kitten swings up slower than a tucked one
        S.rExt = 6;   // [fix] reach measured about the root's floor depth: a mid-page kitten (z -45) swung up at a third of the rate
        // [fix] a page pickup facing away (up the page): the body turns to face the viewer while it is lifted (never at home)
        S.yawFix = R.z !== 0 && Math.abs(c.wrapA(R.yaw)) > PI / 2;
        if (Number.isFinite(sc[0])) for (let k = 1; k < sk.count; k++) { const d = Math.hypot(W[16 * k + 12] - sc[0], W[16 * k + 13] - sc[1], W[16 * k + 14] - R.z); if (d > S.rExt) S.rExt = d; }
        c.contacts(cts);
        for (let i = 0; i < 4; i++) {
          lock[3 * i] = cts[i].x; lock[3 * i + 1] = cts[i].y; lock[3 * i + 2] = cts[i].z;
          if (cts[i].planted) c.gait.replant(i, cts[i].x, cts[i].z);   // a paw mid-step is held where it is (no drop to the floor)
          const w0 = clamp(cur[LEGW[i]], 0, 1); md0w[i] = w0; ov0[3 * i] = cur[LEGX[i]]; ov0[3 * i + 1] = cur[LEGY[i]]; ov0[3 * i + 2] = cur[LEGZ[i]]; ovUse[i] = w0 > 0.02 ? 1 : 0; const base = i < 2 ? cur[P.metaF] : cur[P.metaH];
          md0[2 * i] = base + (cur[LEGM[i]] - base) * w0; md0[2 * i + 1] = cur[LEGD[i]] * w0;   // the gait spot = where the paw is (a sit's haunch override never snaps)
          // M4: a leg only partly under an override (a groom / bat paw fading out, w 0.02-0.35) is mostly between the gait
          // foot on the floor and the override spot: taking it over from either spot jumped the paw up to 1.8 cm/frame.
          // Take a fore leg over at once (weight 1) from where the paw really is (its digit bone); hinds (wiggle treading)
          // keep the ramp: a hind taken over at once flips the knee (1.8 cm)
          if (i < 2 && w0 > 0.02 && w0 < 0.35) { const o = 16 * LEGD_B[i]; lock[3 * i] = W[o + 12]; lock[3 * i + 1] = W[o + 13]; lock[3 * i + 2] = W[o + 14]; md0w[i] = 1; ovUse[i] = 0; }
        }
        corePickup.init(t);   // R.carried, grab defaults, carryT = 0, state 'carried'
        // the body eases into the hang from whatever it was doing (a curl, a groom, a pounce): slower posture springs for the
        // lift so a head turned into a curl or a raised paw does not snap to the dangle (restored at 0.8 s)
        for (let k = 0; k < SLOW.length; k++) omg[SLOW[k]] = Math.min(omg[SLOW[k]], K.liftOm);
        for (let k = 0; k < SLOWT.length; k++) omg[SLOWT[k]] = Math.min(omg[SLOWT[k]], K.liftOmT);
        S.slowOm = true;
        // no first-frame pop: the scruff stays where it is; the App's targets arrive through the τ 35 ms follow
        const sx = Number.isFinite(sc[0]) ? sc[0] : R.grabX, sy = Number.isFinite(sc[1]) ? sc[1] : R.grabY;
        R.grabX = R.dragX = R.pendX = sx; R.grabY = R.dragY = R.pendY = sy;
        S.gx = S.gpx = sx; S.gy = S.gpy = sy; S.vx = S.vy = S.ax = S.ay = 0; S.gvx = S.gvy = 0; S.ryv = 0; S.lagY = 0; S.ppOk = false; S.srel = NaN; S.lift = 0; S.clr = 1; S.hp = 0; c.extents(ext); S.low0 = Number.isFinite(ext.minY) ? Math.min(K.floorM, R.y + ext.minY) : 0;
        S.th = 0; S.om = 0; S.trail = 0; S.swing = 0; S.legA = S.legV = 0; S.tailB = S.tailT = S.ear = 0;
        S.still = 0; S.blinked = false; S.paddleT = -1; S.whee = 0; S.active = true; S.drop = false;
        if (HAS_YAW) c.hangYaw = 0;
        void wasAir;
        dbg.phase = 'lift';
      },
      step(t) { return t.t > 0.35; },
    };

    // ---------------------------------------------------------------- drop (override)
    function fallTime(y, vy) { return y > 0 ? (vy + Math.sqrt(vy * vy + 2 * K.g * y)) / K.g : 0; }
    const drop = {
      flags: { override: true, inAirOk: true, label: (t) => dropLabel(t) },
      init(t) {
        S.drop = false; S.landed = false; S.shake = false;
        if (!R.carried && !R.air && R.y <= 0) { t.phase = 2; return; }
        const o = t.o || {};
        const wasCarried = R.carried;
        c.extents(ext);
        S.lowAtRel = R.y + ext.minY;
        S.h = Math.max(0, wasCarried ? S.gy - K.HANG_LOW : S.lowAtRel);
        if (wasCarried) c.startDrop(); else if (!R.air) { R.air = true; R.airT = 0; }
        const vx = Number.isFinite(o.vx) ? o.vx : S.vx * 0.5, vy = Number.isFinite(o.vy) ? o.vy : S.vy * 0.5;
        R.vx = clamp(vx, -60, 60); R.vy = clamp(vy, -40, 40);
        S.red = !!c.reduced; S.x0 = R.x; S.y0 = R.y;
        S.xT = clamp(Number.isFinite(o.x) ? o.x : R.x + R.vx * fallTime(R.y, R.vy), c.minX, c.maxX);
        if (S.red) { R.vx = 0; R.vy = 0; }
        S.tF = S.red ? 0.35 : Math.max(0.02, fallTime(R.y, R.vy));
        S.ySide = Math.abs(R.vx) > 5 ? Math.sign(R.vx) : (R.yaw + 0.3 + (HAS_YAW ? c.hangYaw : 0)) >= 0 ? 1 : -1;
        fallSetup();   // 0 full righting, 1 plop, 2 set-down (hind paws first)
        S.hang0 = clamp(cur[P.hang], 0, 1);
        for (let k = 0; k < 6; k++) e0[k] = cur[SPH[k]];
        S.drop = true; S.rel = c.time; S.vxr = R.vx; S.faceYaw = R.yaw;
        // optional { homeMin, homeMax } (the caller's home range): a landing outside it resolves standing right after the
        // absorb, so the caller's walk home starts at once instead of after a landing sit (brief §3.8 drag-carry-edge)
        S.homeLo = Number.isFinite(o.homeMin) ? +o.homeMin : NaN; S.homeHi = Number.isFinite(o.homeMax) ? +o.homeMax : NaN; S.walkOut = false;
        S.active = false;
        if (c.breathRate === 30) { c.breathRate = null; c.breathAmp = 1; }
        dbg.h = S.h; dbg.tFall = S.tF; dbg.phase = 'fall';
        t.phase = 0;
        for (let i = 0; i < 4; i++) touch[i] = -1;
      },
      step(t, dt, T) {
        if (t.phase === 2) { if (t.t < dt * 1.5) { t.sub = null; c.sub(t, 'sit'); } return c.subStep(t, dt, T) || t.t > 2.5; }
        if (t.phase === 0) {
          c.posture = 'stand';
          if (!R.air && S.landed) { t.phase = 1; t.pt = 0; }
          return false;
        }
        return landStep(t, dt, T);
      },
    };
    function dropLabel(t) {
      if (!t) return 'sit';
      if (R.air || t.phase === 0) return R.air ? 'fall' : 'land';
      if (t.phase === 1) return t.sub && t.sub.kind === 'shake' && t.pt >= 0.45 ? 'shake' : t.pt < 0.45 || t.b < 2 ? 'land' : 'sit';
      return 'sit';
    }

    // modes: 0 full righting, 1 plop (h < 8 cm), 2 set-down (h < 2 cm: hind paws first, the front end lowered over 0.6 s)
    const LT2 = { c0: 0.93, c1: 0, p0: 0.72, p1: 0, pv: 0.07, hold: 0.12, plop: 0.65 };
    const LTD = { nd: 0, nn: 0, sp: 0, ss: -0.9, fy: 1.5, fz: -0.5 };
    function fallSetup() {
      S.mode = S.h < 2 ? 2 : S.h < 8 ? 1 : 0;
      S.lead = S.mode === 2 ? 0 : Math.min(0.08, 0.35 * S.tF);
      S.tR = S.mode === 2 ? (HAS_DANGLE ? K.sdTR : 0.4) : clamp(Math.min(0.75 * S.tF, S.tF - S.lead - 0.01), 0.10, 0.28);   // righted by touchdown
      // a short plop from a deep hang cannot right in the ~0.1 s a 2-8 cm fall takes (the body would spin ~3 cm/frame):
      // the descent is time-stretched (gravity-shaped) so the righting gets 0.15 + 0.2·hang s; set-downs are lowered too
      S.ctl = false;
      if (!c.reduced && S.mode === 1) { const need = 0.15 + 0.2 * clamp(cur[P.hang], 0, 1); if (need > S.tR) { S.tR = need; S.lead = Math.min(S.lead, 0.3 * need); S.ctl = true; } }
      if (!c.reduced && S.mode === 2 && HAS_DANGLE) S.ctl = true;
    }
    // fall hook (airStep falling branch; fallReplace skips the core legs): C4 righting
    function fall(dt, T, fallT, tFall) {
      if (!S.drop && fallT <= 0.05 && cur[P.hang] > 0.05) {
        // a release by the core (a request while carried lets go first): the same righting, no landing beat
        c.extents(ext);
        if (R.y < 0 || (R.y < 2 && R.vy < 0)) { R.y = Math.max(0, R.y - R.vy * dt); R.vy = -1; }   // released at the floor: start from where it was held (no first-frame drop to y 0)
        S.red = !!c.reduced; S.x0 = R.x; S.y0 = R.y; S.xT = R.x; S.h = Math.max(0, R.y + ext.minY); S.vxr = R.vx;
        S.tF = Math.max(0.02, fallTime(R.y, R.vy)); S.ySide = Math.abs(R.vx) > 5 ? Math.sign(R.vx) : 1; fallSetup(); S.hang0 = clamp(cur[P.hang], 0, 1);
        for (let k = 0; k < 6; k++) e0[k] = cur[SPH[k]];
        S.drop = true; S.core = true; S.rel = c.time - fallT; S.landed = false; c.posture = 'stand';
        if (c.breathRate === 30) { c.breathRate = null; c.breathAmp = 1; }
      }
      if (!S.drop) {
        // any other fall (e.g. a teleport high up): the core's generic righting legs
        for (let i = 0; i < 4; i++) {
          T[LEGW[i]] = 0.85; T[LEGX[i]] = (i % 2 ? -1 : 1) * (i < 2 ? 1.4 : 1.5); T[LEGY[i]] = i < 2 ? 0.4 : 0.8;
          T[LEGZ[i]] = i < 2 ? 2.6 : -4.4; T[LEGM[i]] = i < 2 ? 0.6 : 0.5; T[LEGD[i]] = 0;
        }
        T[P.eN] = 52 * D; T[P.hP] = 0.3; T[P.tLift] = 0.5; T[P.earBack] = 0.3; T[P.pupil] = 0.9; T[P.puff] = 0.3;
        return;
      }
      void tFall;
      const tr = S.tR, ft = fallT;
      if (S.red) {
        // reduced: eased descent (0.35 s) to x, no righting physics
        const u = clamp(ft / 0.35, 0, 1), e = u * u * (3 - 2 * u);
        R.x = S.x0 + (S.xT - S.x0) * e; R.y = S.y0 * (1 - e); R.vx = 0; R.vy = u >= 1 ? -30 : -1;
        if (u >= 1) R.y = 0;
      } else if (S.ctl) {
        // set-down (released within 2 cm of the floor): the root is lowered with the righting curve, so the rear (which
        // hangs below the scruff) never goes under the floor and the body arrives level instead of un-hanging on the floor;
        // plop: a gravity-shaped (u²) descent over tR that lands with the physical impact speed of the real drop height
        const u = clamp(ft / S.tR, 0, 1), e = S.mode === 2 ? u * u * (3 - 2 * u) : u * u;
        R.y = S.y0 * (1 - e);
        if (S.mode === 2) R.vx = 0;
        R.vy = u >= 1 ? (S.mode === 2 ? (S.core ? -12 : -30) : -Math.sqrt(2 * K.g * Math.max(0.5, S.h))) : -1;
        if (u >= 1) R.y = 0;
      }
      // righting: the chest (root pitch) first, the pelvis 80 ms behind
      const hc = S.hang0 * (1 - sstep(0, tr, ft));
      setP(T, P.hang, hc);
      rightSpine(T, ft);
      T[P.sitW] = 0; T[P.tLimp] = 0;
      // tail uncurls and lifts (balance)
      T[P.tLift] = S.mode === 2 ? K.sdTail : 0.55; T[P.tCurl] = 0.1; T[P.tSide] = 0; T[P.tTip] = 0;
      for (let k = 0; k < TAILP.length; k++) omg[TAILP[k]] = S.mode === 2 ? K.sdTailW : 15;   // set-down: the tail trails low and slow (no sweep up)   // the tail is up before the floor contact (hang < 0.5) acts
      // face: alert, ears a touch back, toes spread
      T[P.lidU] = 0.08; T[P.pupil] = 0.85; T[P.earBack] = 0.2; T[P.earOut] = 0.1; T[P.spread] = 1;
      // yaw: a righting kitten twists side-on toward its travel (or the side it hung toward), so the chest-first righting,
      // the fore reach and the front-first touchdown read in profile at page size; a set-down keeps its yaw
      if (!S.red && S.mode === 0) { const yT = S.ySide * (K.fallYaw + 12 * D * Math.min(1, Math.abs(S.vxr) / 60)); R.yaw += (yT - R.yaw) * (1 - Math.exp(-dt / 0.12)); }
      // legs: fronts reach down and forward from 0.02 s, hinds untuck from 0.06 s (body frame, root ground origin)
      const pawY = c.RS.pawY;
      // M4 (judges: "belly plop, legs hidden"): the last 0.08 s of a real fall: the body levels a little nose-down, both
      // forelegs extend down and forward so the fore paws meet the floor first; the hinds stay tucked a beat longer
      const LT = LTD;
      const endU = S.red || S.mode === 2 ? 0 : (S.mode === 1 ? 0.5 : 1) * sstep(S.tF - 0.08 - 0.02, S.tF - 0.02, ft);
      if (endU > 0) {
        T[P.eC] -= LT.nd * D * endU; T[P.e2] -= LT.nd * 0.6 * D * endU; T[P.e1] -= LT.nd * 0.3 * D * endU; T[P.eN] += LT.nn * D * endU;
        cur[P.eC] = T[P.eC]; cur[P.e2] = T[P.e2]; cur[P.e1] = T[P.e1];
        T[P.scapP] = LT.sp * endU; T[P.scapS] = LT.ss * endU; omg[P.scapP] = omg[P.scapS] = 40;
      }
      const fr = sstep(0.02, 0.02 + Math.max(0.06, tr * 0.8), ft), hu = sstep(0.06, 0.06 + Math.max(0.06, tr), ft);
      const hindUp = S.mode === 2 ? -0.1 : S.mode === 1 ? 0.45 : 1.3;   // set-down: the hinds touch first
      const foreUp = 0;
      for (let i = 0; i < 4; i++) {
        const front = i < 2, sg = i % 2 === 0 ? 1 : -1;
        const w = 1;
        if (front) {
          const x = sg * 1.15, y = pawY + foreUp - Math.min(LT.fy, Math.max(0, R.y)) * endU, z = (S.mode === 2 ? cur[P.nfz] : c.DEF[P.nfz]) + 0.5 + LT.fz * endU;
          blendLeg(i, fr, w, x, y, z, cur[P.metaF], 0);   // the gait's own wrist angle: the plant at touchdown hands over without a paw flip
        } else {
          const x = sg * 1.25, y = pawY + hindUp, z = (S.mode === 2 ? cur[P.nhz] : c.DEF[P.nhz]) + 0.6;
          blendLeg(i, hu, w, x, y, z, cur[P.metaH], 0);
        }
      }
      dbg.phase = 'fall';
    }
    // spine + head from the carried values to the stand (T holds the posture targets here), chest side first, pelvis
    // side 80 ms behind, ending 2-5° nose-down; written directly (springs are too slow for a 0.1-0.28 s righting)
    function rightSpine(T, ft) {
      const tr = S.tR, lead = S.lead;
      const rc = sstep(0, tr, ft), rp = sstep(0, tr, ft - lead);
      const hc = S.hang0 * (1 - rc), hpv = S.hang0 * (1 - rp);
      const nd = rc * (S.mode === 0 ? 4 : 2) * D;
      for (let k = 0; k < 6; k++) {
        const p = SPH[k], pelvisSide = k < 2;
        let tg = T[p];
        if (k >= 3 && k <= 4) tg -= nd;
        if (k === 5) tg = Math.max(tg, 0.15);
        let x = e0[k] + (tg - e0[k]) * (pelvisSide ? rp : rc);
        if (k === 0) x += 1.32 * (hpv - hc) * 0.9; else if (k === 1) x += 1.32 * (hpv - hc) * 0.5;
        T[p] = x; cur[p] = x; vel[p] = 0;
      }
      return hc;
    }
    // blend a leg's override from where it is (cur) toward a fall target by u (0..1); weight stays 1 in the air
    function blendLeg(i, u, w, x, y, z, m, dg) {
      const k = u;
      const nx = cur[LEGX[i]] + (x - cur[LEGX[i]]) * k, ny = cur[LEGY[i]] + (y - cur[LEGY[i]]) * k, nz = cur[LEGZ[i]] + (z - cur[LEGZ[i]]) * k;
      setLeg(i, w, nx, ny, nz, cur[LEGM[i]] + (m - cur[LEGM[i]]) * k, cur[LEGD[i]] + (dg - cur[LEGD[i]]) * k);
    }

    // land hook: keep the core impact scale (−vy/300); remember the touchdown
    function land(impact) {
      // the core re-plants the gait at the body's neutral spots right after this hook: move the neutrals to where the
      // paws are now (body frame, averaged left/right), so no partly weighted paw jumps at touchdown
      c.contacts(cts);
      const ye = R.yaw, cy = Math.cos(ye), sy = Math.sin(ye);
      for (let k = 0; k < 2; k++) {
        let ax = 0, az = 0;
        for (let j = 0; j < 2; j++) { const q = cts[2 * k + j], dx = q.x - R.x, dz = q.z - (R.z || 0); ax += Math.abs(dx * cy - dz * sy); az += dx * sy + dz * cy; }
        const px = k === 0 ? P.nfx : P.nhx, pz = k === 0 ? P.nfz : P.nhz;
        if (cur[P.hang] < 0.05) { ax = Math.abs(cur[LEGX[2 * k]]) * 2; az = cur[LEGZ[2 * k]] * 2; }   // level: exactly the override spots
        if (Number.isFinite(ax) && Number.isFinite(az)) { cur[px] = clamp(ax / 2, 0.8, 3.5); cur[pz] = clamp(az / 2, k === 0 ? 2 : -9, k === 0 ? 9 : -2); vel[px] = vel[pz] = 0; }
      }
      if (S.drop && S.core) { S.drop = false; S.core = false; return impact; }
      if (S.drop) { S.landed = true; S.impact = impact; S.vLand = impact * 300; S.landPt = c.time; dbg.impact = impact; }
      return impact;
    }

    // a landing param written directly while the compression and rebound run (springs would only reach ~70 %)
    function absorb(T, p, off, core, u) {
      const want = T[p] + off;
      T[p] = want - core;
      if (u < 0.5 && !S.red && S.absW) { cur[p] = want; vel[p] = 0; }   // not once the sit sub runs (T then holds the sit posture)
    }
    // C5 landing + C6 recover (drop phase 1)
    function landStep(t, dt, T) {
      const u = t.pt;
      if (u < dt * 1.5) {
        c.plantAll(); c.restoreOmega();
        omg[P.hipY] = 30; omg[P.eC] = 30; omg[P.eN] = 30; omg[P.e2] = 30; omg[P.hP] = 25;
        t.a = 0; t.b = 0; t.c = 0; t.d = 0;
        S.shake = !S.red && S.h > 25 && c.rand() < 0.35;
      }
      if (t.b < 2) c.posture = 'stand';
      // hold the gait's neutral paw spots where the paws landed through the absorb (land() moved them there): the
      // stance spring pulling them back made the fore paws re-step 0.1 s after touchdown, mid-compression
      if (u < LT2.hold && !S.red && S.mode !== 2) { T[P.nfx] = cur[P.nfx]; T[P.nfz] = cur[P.nfz]; T[P.nhx] = cur[P.nhx]; T[P.nhz] = cur[P.nhz]; c.noStep = true; }
      // the stiff absorb springs (omega 25-30) only for the compression + rebound: the recover (face turn, sit) eases
      if (!t.d && u > 0.5) { t.d = 1; c.restoreOmega(); }
      // ground righting (set-down / plop / a short fall): finish the chest-first curve on the floor
      const ftot = c.time - S.rel;
      if (ftot < S.tR + S.lead + dt) {
        setP(T, P.hang, rightSpine(T, ftot));
        if (cur[P.hang] > 0.02) { T[P.tLift] = Math.max(T[P.tLift], S.mode === 2 ? K.sdTail : 0.95); T[P.tCurl] = 0.1; omg[P.tLift] = S.mode === 2 ? K.sdTailW : 15; }   // tail up and back, clear of the floor
        }
      const vv = Math.min(1, S.vLand / 400);
      const red = S.red;
      // M4 (judges): a light kitten absorbs on extended legs: the chest compresses 0.6-0.8 cm over ~0.12 s (no belly plop)
      const pk = S.mode === 1 ? LT2.plop : 1;
      const chest = red ? 0.4 : (LT2.c0 + LT2.c1 * vv) * pk, pelv = red ? 0.3 : (LT2.p0 + LT2.p1 * vv) * pk;
      const comp = red ? 0.12 : 0.08 + 0.04 * vv;
      // compression (0 → comp), rebound with 0.2 cm overshoot by 0.30 s after
      const dn = u < comp ? sstep(0, comp, u) : 1 - sstep(comp, comp + 0.3, u);
      const os = u > comp ? -0.2 * bump(comp + 0.12, comp + 0.38, u) : 0;
      // the core adds its own absorb (hipY −2.0·a, eC −6°·a, eN −10°·a): compensate so the totals are ours
      const ca = env(u, 0, 0.05, 0.12, 0.6) * Math.min(1, S.impact + 0.3);
      const dc = (chest - pelv) * dn / 5.6;
      S.absW = t.b < 2;
      // desired = posture target + our offsets; T leaves room for the core absorb lifeStep adds afterwards
      absorb(T, P.hipY, -(pelv * dn + os), -2.0 * ca, u);
      absorb(T, P.e1, -dc * 0.5, 0, u); absorb(T, P.e2, -dc, 0, u);
      absorb(T, P.eC, -dc, -6 * D * ca, u); absorb(T, P.eN, 6 * D * dn, -10 * D * ca, u);   // the neck counters the chest drop: the head stays up and forward (cats stabilise the head)
      T[P.hP] += 0.3 / 3 * dn;   // a small head dip
      T[P.spread] = 1 - sstep(0.05, 0.3, u);
      // paws: fronts plant at touchdown, hinds 40-70 ms later (plop: 25 ms; set-down: hinds first, fronts 50 ms later)
      const lagH = S.mode === 0 ? 0.04 + 0.03 * (1 - vv) : S.mode === 1 ? 0.025 : 0;
      const lagF = S.mode === 2 ? Math.max(0.05, S.tR - (c.time - t.pt - S.rel)) : 0;   // set-down: fronts plant as the front end comes down
      for (let i = 0; i < 4; i++) {
        const front = i < 2;
        const t0 = front ? lagF : lagH;
        const w = 1 - sstep(t0, t0 + (S.mode === 2 ? 0.15 : 0.03), u);   // a set-down lets each paw down softly
        cur[LEGW[i]] = Math.min(cur[LEGW[i]], w); c.tgt[LEGW[i]] = Math.min(c.tgt[LEGW[i]], w); vel[LEGW[i]] = 0;
        if (w < 0.02 && touch[i] < 0) touch[i] = u;
      }
      if (touch[0] >= 0 && touch[2] >= 0 && !t.c) { t.c = 1; dbg.frontFirstMs = Math.round(1000 * (Math.min(touch[2], touch[3] >= 0 ? touch[3] : 9) - Math.max(touch[0], touch[1] >= 0 ? touch[1] : 9))); }
      if (u < dt * 1.5) S.walkOut = !red && Number.isFinite(S.homeLo) && Number.isFinite(S.homeHi) && (R.x < S.homeLo - 0.5 || R.x > S.homeHi + 0.5);
      if (S.walkOut && u > comp + 0.34) { S.drop = false; dbg.phase = 'idle'; return true; }   // standing, absorbed: the walk home takes over
      // blink at +0.15 s
      if (u > 0.15 && !t.a) { t.a = 1; c.life.blink = Math.max(c.life.blink, 1e-4); }
      // recover: optional shake, face the viewer, sit. Face the viewer again from the side-on landing: pivot on the planted
      // paws from the end of the compression (also through a shake), then sit
      if (t.b <= 1 && u > LT2.pv) { const d = c.wrapA(-R.yaw); R.yawRate += (clamp(d * 12, -5, 5) - R.yawRate) * Math.min(1, dt * 14); }
      if (u > 0.22 && t.b === 0) {
        t.b = 1;
        if (S.shake) { t.sub = null; c.sub(t, 'shake'); }
      }
      if (t.b === 1 && t.sub && t.sub.kind === 'shake') { if (c.subStep(t, dt, T)) { t.sub = null; } return false; }
      if (t.b === 1 && u > 0.22 && (Math.abs(c.wrapA(R.yaw)) <= 0.2 || u > 1.2)) { t.b = 2; t.sub = null; c.sub(t, 'sit', S.mode === 0 && !S.red ? SIT_FAST : undefined); }
      if (t.b === 2) {
        // the rest of the face turn rides under the sit (kept below the core's 'turn' relabel rate, 0.25 rad/s)
        if (Math.abs(c.wrapA(R.yaw)) > 0.003) { const d = c.wrapA(-R.yaw), cap = Math.abs(d) > 0.2 ? 2.5 : 0.22; R.yawRate += (clamp(d * 5, -cap, cap) - R.yawRate) * Math.min(1, dt * 12); }
        const done = c.subStep(t, dt, T);
        dbg.phase = 'recover';
        if (done) { S.drop = false; dbg.phase = 'idle'; return true; }
      }
      return false;
    }

    // life hook: a kitten left partly hanging on the floor by any path other than our drop (the core's "request while
    // carried" release, a teleport) rights within ~0.25 s instead of the 0.6 s hang spring (no body below the floor)
    function life(dt, T, tk) {
      if (R.carried || R.air || (tk && tk.kind === 'drop') || cur[P.hang] <= 0) { S.lifeV = 0; return; }
      // eased: the unwind speeds up over ~0.1 s and slows into the stand (a 0.7 hang rights in ~0.45 s, ears <= ~0.5 cm/frame)
      const h0 = cur[P.hang];
      S.lifeV = Math.min(S.lifeV + K.lifeA * dt, K.lifeV, 0.3 + 5 * h0);
      const h = Math.max(0, h0 - S.lifeV * dt);
      T[P.hang] = 0; cur[P.hang] = h; vel[P.hang] = 0;
    }
    // [roam] rebase hook: the App traded floor depth for height (R.y -= dy, grab/drag y -= dy); the scruff follow state
    // moves with it so the next carried update does not pull the kitten back to the old floor line
    function rebase(dy) {
      if (!(dy === dy) || dy === 0) return;
      S.gy -= dy; S.gpy -= dy; S.y0 -= dy;
    }
    const ready = { pickup: true, drop: true };
    return {
      kinds: { pickup, drop },
      hooks: { carried, carriedReplace: true, fall, fallReplace: true, land, life, rebase },
      ready,
    };
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
