// kitten/kinds-tricks-body.js — MK.AnimPacks.tricksBody: hover-trick animation pack (whole-body moves on the ground). Contract: SPEC §3.3 "Animation packs" and
// the ctx / hook table at the top of kitten/animator.js; design: artifacts/hover/HOVER-DESIGN.md (+ design/packs.json).
// Assigns only at load; the factory runs once per Animator.create(c) and must allocate its scratch there, never per frame.
// Kinds (each: from the sit at its start spot, facing the viewer → the gesture → back in that sit, facing the viewer;
// requested off that sit, the core pre-sit runs first). Ship state: READY below; numbers in tools/kinds/tricks-body.json.
//   chaseTail  lively, spin, 4.5-4.7 s [hover2 rescue]: the tail twitches, the head snaps round and locks on it, a low gathered
//              C-curl, 9 quick all-four hops each turning ~70 deg in the air about the mid-body (two full turns, ~1.1 s per
//              360; toward the cursor side), side-on a paw swat at the tail, a hop back to the viewer, a dizzy sway, sits
//              with a happy blink. wrapFast.
//   circleSit  calm, spin, 3.8-4.0 s: stands, one full planted turn in place (head low, tail up and curled over the back,
//              paws gathered), sits back down with the tail sweeping round.
//   roll       lively, ground, 5.4-5.6 s (fills the unbuilt core 'roll' name): lies down, flops onto one side, rolls all the way
//              on to its back (belly up, chest end curled) with loose curled paws in the air and two wriggles (hinds pedal)
//              while it looks at the cursor upside-down with a happy squint, rolls back over, sits up. wrapFast.
//   loafPurr   calm, ground, 3.7-4.1 s: tucks into a low loaf (paws under, neck drawn in), happy-squint crescents, slow deep
//              purr breathing, a deeper happy blink and a small nod, rises back into the sit. wrapFast.
// Home spins: gait.js caps planted paws at stage z <= 0.95 (the page bottom), so a full turn eases the root back (zBack,
// up to 4.5 cm, <= 9 cm/s) while the rump faces the viewer; a spin cut mid-way brings it forward again (life hook).
// Life hook (no writes unless one of these kinds ran): purr breathing after the rest pack's loaf breathing, a quicker
// loaf → sit rise for our rises, the post-cut guard of a rolled body (its exit path, legs on its geometry, no gait step
// while low, then a relHold-style release), the cut spin's z return.
// Registration rule (keeps 2.1.1 byte-identical): only READY kinds are handed to the animator, so a not-ready name stays
// unknown to request() (resolves 'interrupted' at once, never cuts the running task; 'roll' was such a name in 2.1.1).
// Lab/dev (MK.__tricksDev or MK.__playDev set before Animator.create): every kind is registered and reported ready.
// anim.debug.tricksBody → { kind, phase, t, acc } (the running kind of this pack; one object, updated in place)
(function (MK) {
  'use strict';
  (MK.AnimPacks || (MK.AnimPacks = {})).tricksBody = function (c) {
    const P = c.P, D = c.D, PI = c.PI, R = c.R, cur = c.cur, omg = c.omg, gait = c.gait, gbody = c.gbody, DEF = c.DEF, RS = c.RS;
    const LEGW = c.LEGW, LEGX = c.LEGX, LEGY = c.LEGY, LEGZ = c.LEGZ, LEGM = c.LEGM, LEGD = c.LEGD;
    const sstep = c.sstep, env = c.env, clamp = c.clamp, wrapA = c.wrapA, bump = c.bump;
    const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const dbg = { kind: '', phase: '', t: 0, acc: 0 };
    c.debug('tricksBody', () => dbg);
    const TUNE = { spinRate: 3.8, circRate: 3.5, colYaw: 1.3, sitAt: 0.7, sat: 0.6, quick: 1, gather: 1.5, riseY: -0.9 };
    const CT = { crouch: 0.05, bend: 0.1, hY: 0.75, n2: 0, side: -1.0, wrap: -1.0, lift: 0.45 };
    if (MK.__bodyCT) for (const k of Object.keys(MK.__bodyCT)) if (k in CT) CT[k] = +MK.__bodyCT[k];
    const ZB = { m: 4.5, a0: 0.6, a1: 2.4, d: 0.5, om: 10, v: 9 };
    if (MK.__bodyZB) for (const k of Object.keys(MK.__bodyZB)) if (k in ZB) ZB[k] = +MK.__bodyZB[k];
    if (MK.__bodyTune) for (const k of Object.keys(MK.__bodyTune)) if (k in TUNE) TUNE[k] = +MK.__bodyTune[k];

    let spinT = null, zRet = null;
    let faceT = null;   // [hover2] a running chaseTail / roll / loafPurr: every lid closing (a blink too) gets the cheek push (life hook)   // the running spin (zBack) / a cut spin's root still on its way back to z0
    function setPh(t, ph) { t.ph = ph; t.pt = 0; dbg.phase = ph; }
    function begin(t, name) {
      c.hoverInit(t);
      t.ph = ''; t.acc = 0; t.yPrev = R.yaw; t.k = 0; t.z0 = R.z; t.zo = 0; t.go = false;
      const lk = t.o && t.o.look;
      t.s = lk && Number.isFinite(lk[0]) ? (lk[0] >= R.x ? 1 : -1) : (t.r() < 0.5 ? 1 : -1);
      dbg.kind = name; dbg.t = 0; dbg.acc = 0;
      // requested off the home sit (a stand, a loaf, mid-spin of another kind, turned away): the core pre-sit (the same
      // faceSitStep the M2 hover kinds get: turn back with planted steps or sit up where it lies, then sit; the task
      // clock is held meanwhile) runs first; go() then takes the start spot from where it sat
      if (!R.air && !R.carried && (c.posture !== 'sit' || cur[P.sitW] < 0.9 || Math.abs(wrapA(R.yaw)) >= 0.05)) t.preSit = { ph: Math.abs(wrapA(R.yaw)) > 0.25 ? 'face' : 'sit', pt: 0, sub: null };
    }
    // the first gesture frame (after any pre-sit): start spot, facing, the spin's unwrapped goal; a spin cut by this kind
    // while the root was eased back hands its home z over (zBack continues from the current offset)
    function go(t) {
      if (t.go) return; t.go = true;
      t.x0 = R.x; t.yPrev = R.yaw; t.acc = 0; t.z0 = R.z; t.zo = 0;
      if (zRet) { t.z0 = zRet.z0; t.zo = zRet.z0 - R.z; zRet = null; }
      if (t.n) t.goal = t.s * 2 * PI * t.n - wrapA(R.yaw);
    }
    // the accumulated (unwrapped) facing change since the kind began; R.yaw itself is wrapped every frame
    function track(t) { t.acc += wrapA(R.yaw - t.yPrev); t.yPrev = R.yaw; dbg.acc = t.acc; }
    // drive the yaw rate toward an unwrapped goal (as turnLinear, on the accumulated turn)
    function spinTo(t, goal, dt, maxRate, gain) {
      const want = clamp((goal - t.acc) * (gain || 5), -maxRate, maxRate);
      R.yawRate += (want - R.yawRate) * Math.min(1, dt * 10);
    }
    // At home every planted paw spot is capped at stage z <= 0.95 (the page bottom; gait.js): turned away from the viewer
    // the hind paws would need z ~ +6.9, so the turn stalls (the reach limiter). The root eases back while the rump faces
    // the viewer (the kitten turns about its hind end there, as a real one does against an edge) and returns to z0.
    function zBack(t, dt) {
      const a = Math.abs(t.acc), G = Math.abs(t.goal);
      const want = a > 1e-6 ? ZB.m * sstep(ZB.a0, ZB.a1, a) * (1 - sstep(G - ZB.a1 - ZB.d, G - ZB.a0 - ZB.d, a)) : 0;
      t.zo += clamp((want - t.zo) * Math.min(1, dt * ZB.om), -ZB.v * dt, ZB.v * dt);   // (≤ ZB.v cm/s: the paws keep up)
      if (want === 0 && t.zo < 0.004) t.zo = 0;
      R.z = t.z0 - t.zo; spinT = t; zRet = null;
    }
    // the closing sit: turn the last degrees on the haunches, resolve once settled facing the viewer
    function closeSit(t, dt, T) {
      if (Math.abs(R.yaw) > 0.01) { c.turnLinear(0, dt, 2.5, 5); c.colSet = 1; gbody.quick = true; } else R.yawRate *= 0.5;
      // resolve once the haunches are well down facing the viewer (the idle sit targets finish the settle), as
      // pounceInPlace does; the root is back on its start spot by then
      const sat = c.posture === 'sit' && cur[P.sitW] > TUNE.sat && Math.abs(R.yaw) < 0.035 && Math.abs(R.z - t.z0) < 0.05;
      const sd = c.subStep(t, dt, T);
      if (sat) { c.restoreOmega(); return true; }
      return sd && (Math.abs(wrapA(R.yaw)) < 0.012 || t.pt > 1.2) && c.hoverEnd(t, true);
    }

    // ------------------------------------------------------------------ circleSit
    const circleSit = {
      flags: { hover: true, turns: true, label: 'circleSit', reduced: 'slowBlink', cutLead: 1.0 },
      init(t) { begin(t, 'circleSit'); t.n = 1; t.goal = t.s * 2 * PI; setPh(t, 'lead'); },
      step(t, dt, T) {
        go(t); dbg.t = t.t; track(t); zBack(t, dt);
        if (t.ph === 'lead') { c.hoverLead(t, T); if (t.t >= 0.3) setPh(t, 'rise'); return false; }
        if (t.ph === 'rise' || t.ph === 'turn') {
          c.posture = 'stand'; R.speed = 0; c.taskLookOn = false; if (TUNE.quick) gbody.quick = true;
          const k = sstep(0, 0.4, t.ph === 'turn' ? 1 : t.pt);
          // head low and leading the turn, tail high and curled over the back
          T[P.eN] -= 14 * D * k; T[P.hP] += 0.12 * k; T[P.hY] += t.s * 0.32 * k; T[P.bend] += t.s * 0.08 * k;
          T[P.tLift] = 1.35; T[P.tCurl] = 0.4; T[P.tSide] -= t.s * 0.25 * k; T[P.earOut] += 0.05;
          T[P.nfz] -= TUNE.gather * k; T[P.nhz] += TUNE.gather * k; T[P.nhx] -= 0.3 * k;   // paws gathered close under the body: a tight turn
          if (t.ph === 'rise') { if (cur[P.hipY] > TUNE.riseY && t.pt > 0.1) setPh(t, 'turn'); return false; }
          if (Math.abs(R.yaw) < TUNE.colYaw) c.colSet = 1;   // the paws gather under the body while it faces the viewer
          spinTo(t, t.goal, dt, TUNE.circRate, 4);
          if (Math.abs(t.goal - t.acc) < TUNE.sitAt && t.pt > 0.5 && t.zo < 0.02) { setPh(t, 'sit'); c.sub(t, 'sit', { fast: 1 }); }
          return false;
        }
        // settle: tail sweeps round to the paws
        T[P.tTip] += 0.5 * env(t.pt, 0.1, 0.3, 0.6, 0.9) * Math.sin(2 * PI * 2 * t.pt);
        return closeSit(t, dt, T);
      },
    };

    // ------------------------------------------------------------------ chaseTail
    // [hover2] RESCUE: hop-turns. The 2.2.0 planted spin took ~2.8 s per turn (gait paw cap + reach limiter) and read as a
    // slow turn like circleSit. Now: notice (the tip twitches, the head snaps round at it) → a low gathered stance curled
    // toward the tail → CH.nh quick all-four hops, each turning ~CH.deg IN THE AIR (the yaw and the paws rotate rigidly
    // about a pivot CH.pz cm along the body; the paws land where the turned body puts them; no gait step while chasing)
    // → side-on, one fast swat at the tail tip → a hop back to the viewer → a dizzy sway → sit with a happy blink.
    // At home the planted paws must stay at stage z <= 0.95 (gait cap; A9b): each hop also slides the root back as far as
    // the landing paws need, and the closing sit brings it forward again (<= ZB.v cm/s).
    // [hover2 integ] crouch 0.35 -> 0.7 (chase/swat; back hops 0.35): at 0.35 the gathered fore paws landed 0.12 cm above the floor and settled while planted (app-slip A8 1.07 px)
    const CH = { nh: 9, deg: 70, lin: 1, h: 2.2, gnd: 0.07, gather: 2.6, crouch: 0.7, crouchB: 0.35, bend: 0.9, wrap: -0.9, lift: 0.1, look: 1, pz: -2.5, zMax: 0.9, swat: 0.45, dz: 0.4 };
    if (MK.__bodyCH) for (const k of Object.keys(MK.__bodyCH)) if (k in CH) CH[k] = +MK.__bodyCH[k];
    const pb = new Float64Array(8);   // the paws in the body frame at a hop's take-off (x, z per leg)
    // start a hop that turns the body by d (rad) about the pivot; root z lands so every paw stays <= CH.zMax (and <= z0)
    function chaseHop(t, d, h, dt) {
      const c0 = Math.cos(R.yaw), s0 = Math.sin(R.yaw);
      for (let i = 0; i < 4; i++) { const L = gait.legs[i], dx = L.pos[0] - R.x, dz = L.pos[2] - R.z; pb[2 * i] = c0 * dx - s0 * dz; pb[2 * i + 1] = s0 * dx + c0 * dz; }
      const yg = R.yaw + d, cg = Math.cos(yg), sg = Math.sin(yg);
      let mz = -99; for (let i = 0; i < 4; i++) mz = Math.max(mz, -sg * pb[2 * i] + cg * pb[2 * i + 1]);
      const zp = R.z + CH.pz * (c0 - cg);   // where the pivot alone puts the root
      t.hz0 = R.z; t.hzg = Math.min(CH.pz && !t.zHome ? zp : t.z0, CH.zMax - mz);
      t.hy0 = R.yaw; t.hd = d; t.hpx = CH.pz * (s0 - sg); t.hxs = R.x;
      c.startHop(t, 0, h); t.landing = false; t.hk++;
      chaseAir(t, dt);   // (this frame's share: hopAir runs after the kind step)
    }
    // in the air (before hopAir moves x / y): turn the yaw and carry the paws rigidly with the body
    function chaseAir(t, dt) {
      const u = Math.min(1, (R.airT + dt) / t.htf), e = CH.lin * u + (1 - CH.lin) * sstep(0, 1, u);
      const yN = t.hy0 + t.hd * e, zN = t.hz0 + (t.hzg - t.hz0) * e;
      const c0 = Math.cos(R.yaw), s0 = Math.sin(R.yaw), c1 = Math.cos(yN), s1 = Math.sin(yN);
      for (let i = 0; i < 4; i++) {
        const L = gait.legs[i], dx = L.pos[0] - R.x, dz = L.pos[2] - R.z;
        const bx = c0 * dx - s0 * dz, bz = s0 * dx + c0 * dz;
        L.pos[0] = L.out[0] = R.x + c1 * bx + s1 * bz; L.pos[2] = L.out[2] = zN - s1 * bx + c1 * bz;
      }
      t.hx0 = t.hxs + t.hpx * e;   // pivot x: hopAir carries R.x and the paws there (hdx = 0)
      R.yaw = yN; R.z = zN;
    }
    const chaseTail = {
      flags: { hover: true, turns: true, label: 'chaseTail', reduced: 'headTilt', cutLead: 1.0, wrapFast: true },
      init(t) {
        begin(t, 'chaseTail'); faceT = t;
        t.nh = CH.nh; t.hk = 0; t.he = 0; t.swT = 0; t.sw = -1;
        t.notice = 0.3 + 0.08 * t.r(); t.dz = CH.dz + 0.1 * t.r(); t.dj = (t.r() - 0.5) * 10 * D;
        setPh(t, 'lead');
      },
      step(t, dt, T) {
        go(t); dbg.t = t.t; track(t); spinT = t; zRet = null;
        const s = t.s;
        if (t.inAir) { chaseAir(t, dt); }
        const wrap = c.wrapUp;
        if (wrap && !t.inAir && (t.ph === 'lead' || t.ph === 'notice' || t.ph === 'rise' || t.ph === 'chase' || t.ph === 'swat')) {
          for (let i = 0; i < 4; i++) T[LEGW[i]] = 0;
          setPh(t, Math.abs(wrapA(R.yaw)) > 0.06 ? 'back' : 'sit'); if (t.ph === 'sit') c.sub(t, 'sit', { fast: 1 });
        }
        if (t.ph === 'lead') { c.hoverLead(t, T); if (t.t >= 0.3) setPh(t, 'notice'); return false; }
        const chasing = t.ph === 'rise' || t.ph === 'chase' || t.ph === 'swat' || t.ph === 'back';
        if (t.ph === 'notice' || chasing) {
          c.taskLookOn = false;
          // the tail tip twitches; the head snaps round over the shoulder, eyes wide and locked on it, ears forward
          const k = t.ph === 'notice' ? sstep(0.04, 0.2, t.pt) : 1;
          const kb = t.ph === 'back' ? 1 - sstep(0, 0.15, t.pt) : 1;
          T[P.hY] += s * 0.45 * k * kb; T[P.hR] += s * 0.16 * k * kb; T[P.hP] += 0.12 * k;
          T[P.bend] += s * (t.ph === 'notice' ? 0.12 : CH.bend) * k * kb;
          T[P.tSide] -= s * 0.7 * k; T[P.tTip] += 0.9 * Math.sin(2 * PI * 5 * t.t) * k; omg[P.tTip] = 24; omg[P.hY] = 16;
          T[P.pupil] = 1; T[P.earOut] = Math.min(T[P.earOut], -0.08); T[P.earBack] = Math.min(T[P.earBack], 0); T[P.whisk] = 0.85;
          T[P.lidU] = Math.min(T[P.lidU], 0.02);
          // the eyes and head stay locked on the tail tip (beats the cursor look)
          if (CH.look && t.ph !== 'back') { const o = 16 * (c.I.tail8 != null ? c.I.tail8 : c.I.tail7); c.taskLookOn = true; c.taskLookForce = true; c.taskLook[0] = c.W[o + 12]; c.taskLook[1] = c.W[o + 13]; c.taskLook[2] = c.W[o + 14]; }
          if (t.ph === 'notice') { if (t.pt >= t.notice) setPh(t, 'rise'); return false; }
        }
        if (chasing) {
          c.posture = 'stand'; R.speed = 0; R.yawRate = 0; gbody.quick = true;
          const kr = t.ph === 'rise' ? sstep(0, 0.25, t.pt) : 1;
          // low and gathered: the paws bunched under the body (a tight C), hips down, the tail swung round ahead of the nose
          T[P.hipY] -= (t.ph === 'back' ? CH.crouchB : CH.crouch) * kr; T[P.eN] -= 8 * D * kr;   // [hover2 integ] the deep crouch only while chasing / swatting (the hops back round keep the 2.2.0-build 0.35: a wrap from the deep crouch stepped > 1 cm)
          T[P.nfz] -= CH.gather * kr; T[P.nhz] += CH.gather * kr; T[P.nhx] -= 0.3 * kr; T[P.nfx] -= 0.1 * kr;
          T[P.tSide] += s * CT.side * kr; T[P.tWrap] = s * CH.wrap * kr; T[P.tLift] = CH.lift; T[P.tCurl] = 0.1;
          if (t.ph === 'rise') { if (t.pt > 0.22 && cur[P.hipY] > -1.0) { setPh(t, 'chase'); t.gnd = 0; } return false; }
          c.noStep = true;
          if (t.ph === 'chase') {
            if (!t.inAir) {
              t.gnd += dt;
              // the crouch before each hop and the landing squash
              T[P.hipY] -= 0.45 * env(t.gnd, 0, 0.03, 0.06, 0.1) + 0.35 * sstep(CH.gnd - 0.06, CH.gnd, t.gnd); omg[P.hipY] = 18;
              if (t.gnd >= CH.gnd) {
                if (t.hk < t.nh) { const d = s * (CH.deg * D + (t.hk === 0 ? t.dj : t.hk === t.nh - 1 ? -t.dj : 0)); chaseHop(t, d, CH.h * (t.hk === 0 ? 0.9 : 1), dt); t.gnd = 0; }
                else { setPh(t, 'swat'); }
              }
            }
            return false;
          }
          if (t.ph === 'swat') {
            // side-on to the viewer, the tail tip in front: weight shifts away, the near fore paw lashes out at the tip, pats
            // it down, comes back ("got it")
            const u = t.pt, L = s > 0 ? 0 : 1;
            // the tail sweeps low beside the hind leg (on the viewer's side); the near fore paw lashes out sideways above it
            // and pats it down on the floor
            if (t.sw < 0) t.sw = s > 0 ? 0 : 1;
            const i = t.sw, sg = i === 0 ? 1 : -1, w = env(u, 0.06, 0.12, 0.33, 0.42);
            T[P.tWrap] = s * CH.wrap * 0.4; T[P.tLift] = -1.0;
            T[P.hipY] -= 0.35;   // [hover2 integ] keep the chase's held crouch (dropping it lifted the support paws 0.12 cm off the floor; they dropped back at the hop = page slip)
            T[P.hipX] -= sg * 0.45 * env(u, 0, 0.07, 0.36, 0.48); T[P.roll] -= sg * 0.05 * env(u, 0, 0.07, 0.36, 0.48);
            jointBody(jv, LEGJ[i]);
            // raise up and forward in front of the chest (in silhouette), then slap down and back-out at the tail
            const rs = sstep(0.07, 0.2, u), pat = sstep(0.21, 0.3, u);
            T[LEGW[i]] = w; T[LEGX[i]] = sg * (1.3 + 0.9 * pat); T[LEGY[i]] = RS.pawY + 0.15 + 2.5 * rs * (1 - pat);
            T[LEGZ[i]] = 0.4 + 2.9 * rs * (1 - pat) - 2.4 * pat; T[LEGM[i]] = DEF[P.metaF] + 0.9 * rs * (1 - pat); T[LEGD[i]] = 0;
            omg[LEGW[i]] = 30; omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = 26;
            T[P.hY] += s * 0.15 * env(u, 0.1, 0.2, 0.3, 0.45); T[P.hP] += 0.12 * env(u, 0.1, 0.2, 0.3, 0.45);
            if (u >= CH.swat) { T[LEGW[i]] = 0; setPh(t, 'back'); }
            return false;
          }
          // back: hop(s) round to the viewer (<= 110 deg per hop), the root back on its line
          if (!t.inAir) {
            t.gnd = (t.gnd || 0) + dt;
            T[P.hipY] -= 0.45 * env(t.gnd, 0, 0.03, 0.06, 0.1) + 0.35 * sstep(0.04, 0.1, t.gnd); omg[P.hipY] = 18;
            const a = wrapA(R.yaw);
            // (wrap: the paws are already on their sit spots (carried rigidly): the haunches drop at once, no gather)
            if (Math.abs(a) < 0.004 && (!wrap || t.gnd >= 0.08)) { R.yaw = 0; c.restoreOmega(); setPh(t, wrap ? 'sit' : 'dizzy'); if (wrap) { c.posture = 'sit'; c.sub(t, 'sit', { fast: 1 }); } return false; }
            if (Math.abs(a) >= 0.004 && t.gnd >= (wrap ? 0.04 : 0.1)) { t.zHome = wrap; chaseHop(t, -clamp(a, -100 * D, 100 * D), CH.h * 1.15, dt); t.gnd = 0; }
          }
          return false;
        }
        if (t.ph === 'dizzy') {   // a dizzy little sway and one head shake, then down
          c.posture = 'stand'; R.speed = 0; c.colSet = 1; gbody.quick = true;
          const u = t.pt, w = env(u, 0, 0.1, t.dz - 0.15, t.dz);
          T[P.roll] += 0.07 * Math.sin(2 * PI * 2 * u) * w; T[P.hipX] += 0.35 * Math.sin(2 * PI * 2 * u) * w;
          T[P.hR] += 0.14 * Math.sin(2 * PI * 2 * u - 0.6) * w;
          T[P.hY] += 0.2 * Math.sin(2 * PI * 6 * (u - 0.25)) * env(u, 0.2, 0.26, 0.45, 0.52);
          omg[P.hY] = 30; omg[P.roll] = omg[P.hipX] = 14;
          T[P.earOut] += 0.15 * w;
          if (u >= t.dz || wrap) { c.restoreOmega(); setPh(t, 'sit'); c.sub(t, 'sit', { fast: 1 }); }
          return false;
        }
        // sit: the root comes forward to its line while the haunches go down; a happy blink
        if (Math.abs(R.z - t.z0) > 1e-4) R.z += clamp((t.z0 - R.z) * Math.min(1, dt * ZB.om), -ZB.v * dt, ZB.v * dt); else R.z = t.z0;
        c.happyFace(T, env(t.pt, 0.15, 0.4, 0.6, 0.85));
        c.hoverLook(t);
        return closeSit(t, dt, T);
      },
    };

    // ------------------------------------------------------------------ loafPurr
    // the purr breathing is a ctx setting: restored when the kind ends or is cut (life hook)
    let purrT = null, riseT = null;
    const RISE_OM = MK.__bodyRiseOm ? +MK.__bodyRiseOm : 4, RISE_WQ = MK.__bodyRiseWq ? +MK.__bodyRiseWq : 11;
    function purrOff() { if (purrT) { c.breathRate = null; c.breathAmp = 1; purrT = null; } }
    // [hover2] a true tucked loaf: pelvis and chest settle low (LF.hip), the chest end lowers (eC/e2), the neck draws in
    // with the chin level, crescent eyes (happy squint), purr breathing; wrapFast: straight up into the sit, quick rise
    const LF = { hip: 0.55, ec: 14, e2: 4, en: 22, hp: 0.16, hf: 0.9 };
    if (MK.__bodyLF) for (const k of Object.keys(MK.__bodyLF)) if (k in LF) LF[k] = +MK.__bodyLF[k];
    const loafPurr = {
      flags: { hover: true, label: 'loafPurr', wrapFast: true },
      init(t) { begin(t, 'loafPurr'); faceT = t; t.hold = 1.3 + 0.4 * t.r(); t.bl = 0.35 + 0.3 * t.r(); setPh(t, 'lead'); },
      step(t, dt, T) {
        go(t); dbg.t = t.t;
        if (c.wrapUp && !t.wq) {
          t.wq = true;
          if (t.ph !== 'rise') { purrOff(); setPh(t, 'rise'); c.sub(t, 'sit', { fast: 1 }); riseT = t; }
        }
        if (t.ph === 'lead') { c.hoverLead(t, T); if (t.t >= 0.3) setPh(t, 'down'); return false; }
        if (t.ph === 'down' || t.ph === 'loaf') {
          c.posture = 'loaf'; c.hoverLook(t);
          const k = sstep(0.2, 1.0, t.ph === 'loaf' ? 9 : t.pt);
          T[P.hipY] -= LF.hip * k; T[P.eC] -= LF.ec * D * k; T[P.e2] -= LF.e2 * D * k; T[P.eN] -= LF.en * D * k; T[P.hP] += LF.hp * k;
          c.happyFace(T, LF.hf * k); T[P.whisk] = Math.min(T[P.whisk], -0.2);
          if (t.ph === 'down') { if (t.pt >= 0.9) { setPh(t, 'loaf'); purrT = t; } return false; }
          // purr: slow deep breaths (ctx), a 2 mm head nod, one slow blink (deeper crescents)
          T[P.hP] += 0.05 * Math.sin(2 * PI * 0.45 * t.pt) * sstep(0, 0.4, t.pt);
          c.happyFace(T, env(t.pt, t.bl, t.bl + 0.45, t.bl + 0.85, t.bl + 1.3));
          if (t.pt >= t.hold) { purrOff(); setPh(t, 'rise'); c.sub(t, 'sit', { fast: 1 }); riseT = t; }
          return false;
        }
        c.hoverLook(t);
        return c.subStep(t, dt, T) && c.hoverEnd(t, true);
      },
    };

    // ------------------------------------------------------------------ roll
    // lie down (loaf) → flop onto one side → roll on to the back, paws loose in the air, 2 wriggles while looking at the
    // cursor upside-down-ish → roll back to the side, then the belly → sit up. The body rolls about its long axis (it faces
    // the viewer throughout: box safe); every leg is on an override placed from its shoulder / hip along the rolled belly
    // direction (the gait cannot plant a rolled body's paws).
    // Roll convention (aimSpine): +roll lifts the kitten's left side; the belly direction in the body frame is (sin r, -cos r).
    // [hover2 integ] head 0.45 -> 0.35: on its back the floor-side ear tip went 0.3 cm through the floor (e2e hover-wiggle-roll stage box); 0.35 keeps it >= 1.3 cm up (2.2.0: 1.29)
    // [hover2 fix] both blind judges preferred the 2.2.0 roll: back/wrig/fl/hf/head/e*/ovd/kh and the lead/down timing are
    // back at their 2.2.0 values (head 0.45: the ear stays >= 1.29 cm up at back 155). Kept polish (verified fixes): the
    // wrap-up path (decision 6), the flop-mid wait (shin flip) and the cheek push on closing lids (faceT). The duplicate
    // 'wr' key (wriggle 7 deg was overwritten by the wrap reach 1) is split: wr = wriggle, wrr = wrap reach.
    const RL = { side: 88, back: 155, hipY: -2.75, wrig: 1.7, fl: 0.65, hf: 0, wb: 9, wr: 7, fr: 3.2, hr: 3.6, fz: 0.5, hz: -0.4, head: 0.45, nl: 14, hipB: 0.35, ts: 0.6, zb: 1.0, zv: 3.0, ep: 0, e1: 0, e2: 0, ec: 0, wom: 9, wun: 0.2, wd0: 0.2, wd1: 0.3, wrr: 1, ovd: 0.75, kh: 0.3, fm0: 0.3 };   // deg, Hz, deg, cm (reaches/offsets), head roll share, tail side on the floor
    if (MK.__bodyRL) for (const k of Object.keys(MK.__bodyRL)) if (k in RL) RL[k] = +MK.__bodyRL[k];
    const jv = new Float64Array(3);
    let rollT = null, rollCut = -9;
    const rollLast = { r: 0, k: 0, up: 0, r0: 0 };
    let rollRel = false, rollRelT = 0, rollMode = -1;
    const TUCK = [[1.1, 0.7, 1.4, -2.4, 1], [-1.1, 0.7, 1.4, -2.4, 1], [2.1, 0.75, -2.7, 1.45, 0], [-2.1, 0.75, -2.7, 1.45, 0]];   // the core loaf tuck (postureTargets 'loaf')
    function jointBody(out, b) { const o = 16 * b; c.toBody(out, c.W[o + 12], c.W[o + 14]); out[1] = c.W[o + 13] - R.y; return out; }
    const LEGJ = [c.I.upperArmL, c.I.upperArmR, c.I.thighL, c.I.thighR];
    // place leg i along the rolled belly direction from its shoulder / hip (k: override weight; curl: paw curl 0..1)
    function rollLeg(T, i, r, k, reach, dz, curl, pedal) {
      jointBody(jv, LEGJ[i]);
      const nx = Math.sin(r), ny = -Math.cos(r);
      const rr = reach * (1 - 0.18 * pedal);
      let x = jv[0] + nx * rr, y = jv[1] + ny * rr;
      y = Math.max(RS.pawY + 0.15, y);
      // blended from the loaf tuck (the base posture's override targets this frame, weight 1) so no leg ever lets go
      const m = (i < 2 ? DEF[P.metaF] : DEF[P.metaH]) + curl * (i < 2 ? 1.1 : 0.6);
      T[LEGW[i]] = 1; T[LEGX[i]] += (x - T[LEGX[i]]) * k; T[LEGY[i]] += (y - T[LEGY[i]]) * k; T[LEGZ[i]] += (jv[2] + dz + 0.5 * pedal - T[LEGZ[i]]) * k;
      T[LEGM[i]] += (m - T[LEGM[i]]) * k; T[LEGD[i]] += (curl * 0.8 - T[LEGD[i]]) * k;
    }
    const roll = {
      flags: { override: true, hover: true, label: 'roll', reduced: 'slowBlink', cutLead: 0.8, wrapFast: true },
      init(t) {
        begin(t, 'roll'); faceT = t;
        t.sd = t.r() < 0.5 ? 1 : -1;   // which side it flops onto
        t.nw = 2; t.wf = RL.wrig * (0.9 + 0.25 * t.r()); t.ph0 = 0; t.r0 = 0; t.lk = 0;
        setPh(t, 'lead');
      },
      step(t, dt, T) {
        go(t); dbg.t = t.t; rollT = t;
        // [integ] lying on its side / back the fore paws reached ~2-3 px past the page bottom at home: the root eases
        // RL.zb cm back (away from the viewer) for flop/back/over and returns while it unrolls, before the sit plants the
        // paws (a cut hands it to zRet); fore paws RL.fz 0.9 -> 0.5 for the same reason
        { const zw = t.ph === 'flop' || t.ph === 'back' || t.ph === 'over' || (t.ph === 'wrap' && t.pt < 0.15) ? RL.zb : 0;
          const zv = t.wq ? 2.2 * RL.zv : RL.zv;
          t.zo += clamp((zw - t.zo) * Math.min(1, dt * 6), -zv * dt, zv * dt); if (zw === 0 && t.zo < 0.004) t.zo = 0;
          if (t.zo > 0 || spinT === t) { R.z = t.z0 - t.zo; spinT = t; zRet = null; } }
        // [hover2] wrap-up (the pointer left): no new wriggle; roll straight back from wherever it is, onto the belly, sit up
        // [hover2 integ] a cut in the middle of the flop (roll 18-46 deg) rolled back while the hind legs were half on their
        // roll overrides and flipped a shin (1.5-3.6 cm/frame): wait (<= ~0.2 s) until the flop is past 46 deg, then roll back
        const flopMid = t.ph === 'flop' && Math.abs(cur[P.roll]) > RL.fm0 && Math.abs(cur[P.roll]) < 0.8;
        if (c.wrapUp && !t.wq && !flopMid) {
          t.wq = true;
          if (t.ph === 'lead' || t.ph === 'down') { c.restoreOmega(); setPh(t, 'sit'); c.sub(t, 'sit', { fast: 1 }); riseT = t; rollLast.k = 0; }
          else if (t.ph === 'flop' || t.ph === 'back' || t.ph === 'over') { t.rw = Math.abs(cur[P.roll]) / (RL.side * D) > 0.05 ? Math.abs(cur[P.roll]) : 0; setPh(t, 'wrap'); }
        }
        if (t.ph === 'lead') { c.hoverLead(t, T); if (t.t >= 0.3) setPh(t, 'down'); return false; }   // [hover2 fix] 2.2.0 lead 0.3 s
        if (t.ph === 'down') {   // lie down into the loaf (a little quicker than the posture springs)
          c.posture = 'loaf'; c.hoverLook(t); omg[P.hipY] = 9; omg[P.sitW] = 9;
          if (t.pt >= 0.5 && (Math.abs(cur[P.hipY] - c.tgt[P.hipY]) < 0.2 || t.pt > 0.8)) setPh(t, 'flop');
          return false;
        }
        const sd = t.sd;
        let tr = 0, wig = 0, lk = 0, up = 0;
        if (t.ph === 'flop') { tr = RL.side * D * sstep(0, RL.fl, t.pt); lk = 0; if (t.pt >= RL.fl) setPh(t, 'back'); }
        else if (t.ph === 'wrap') {   // straight back over onto the belly (<= ~0.5 s), the head up early
          const du = RL.wd0 + RL.wd1 * Math.min(1, t.rw / (RL.back * D));
          omg[P.roll] = omg[P.chestRoll] = RL.wom; omg[P.hipY] = 10;
          tr = t.rw * (1 - sstep(0, du, t.pt)); up = sstep(RL.side * D, RL.back * D, tr); lk = 1 - sstep(0, du * 0.5, t.pt) * (1 - sstep(du * 0.6, du, t.pt));
          if (t.pt >= du) setPh(t, 'unroll');
        }
        else if (t.ph === 'back') {
          tr = (RL.side + (RL.back - RL.side) * sstep(0, 0.35, t.pt)) * D; up = sstep(0, 0.35, t.pt); lk = sstep(0.15, 0.45, t.pt);
          t.ph0 += 2 * PI * t.wf * dt; wig = sstep(0.3, 0.5, t.pt) * (t.ph0 > 2 * PI * (t.nw + 0.25) ? 0 : 1);
          if (t.pt >= 0.45 + t.nw / t.wf + 0.1) setPh(t, 'over');
        } else if (t.ph === 'over') {   // back onto the side, then the belly
          const po = t.pt * 0.75 / RL.ovd;
          tr = (RL.back * (1 - sstep(0, 0.4, po)) + RL.side * sstep(0, 0.4, po) * (1 - sstep(0.35, 0.8, po))) * D; up = 1 - sstep(0, 0.35, po); lk = 1 - sstep(0.1, 0.4, po);
          if (po >= 0.75) setPh(t, 'unroll');
        } else if (t.ph === 'unroll') {
          tr = 0; lk = sstep(0, 0.3, t.pt);   // [integ] the head comes up as it rolls onto its belly (it dipped past the page bottom)
          if (t.wq) { omg[P.roll] = omg[P.chestRoll] = RL.wom; }
          if (t.pt >= (t.wq ? 0.0 : 0.2) && Math.abs(cur[P.roll]) < (t.wq ? RL.wun : 0.2) && t.zo < (t.wq ? 0.1 : 0.03)) {   // [integ] root back on its spot before the sit plants paws
            for (let i = 0; i < 4; i++) T[LEGW[i]] = 0; c.restoreOmega(); setPh(t, 'sit'); c.sub(t, 'sit', { fast: 1 }); riseT = t; rollLast.k = 0; return false; }
        }
        if (t.ph === 'sit') { c.hoverLook(t); if (t.wq) { omg[P.sitW] = Math.max(omg[P.sitW], 9); omg[P.hipY] = Math.max(omg[P.hipY], 9); } return c.subStep(t, dt, T) && c.hoverEnd(t, true); }
        c.posture = 'loaf'; c.noStep = true;
        const r = sd * tr, w = Math.sin(t.ph0) * wig;
        const side = Math.min(1, tr / (RL.side * D));
        T[P.roll] = r + sd * RL.wr * D * w; T[P.chestRoll] = 0.6 * r; omg[P.roll] = omg[P.chestRoll] = 7;
        T[P.bend] += RL.wb * D * w; omg[P.bend] = 10;
        T[P.hipY] = RL.hipY - RL.hipB * up; T[P.hipX] -= sd * 0.7 * side;
        T[P.eP] = (2 + RL.ep * up) * D; T[P.e1] = RL.e1 * up * D; T[P.e2] = RL.e2 * up * D; T[P.eC] = (2 + RL.ec * up) * D;
        // head: rolls part way with the body, rests on the floor on the side, lifts to look at the cursor on the back
        T[P.hR] = r * RL.head; T[P.eN] = RS.eN - (30 - RL.nl * lk) * D; T[P.hP] = 0.1 - 0.15 * lk;
        if (lk > 0.3) c.hoverLook(t); else c.taskLookOn = false;
        T[P.pupil] = 0.8; T[P.earOut] += 0.2 * side; T[P.whisk] = 0.4 * lk;
        // [hover2] on its back: the happy squint, looking at the viewer upside-down (cheeks up, ears relaxed)
        if (t.ph === 'back' && RL.hf > 0) c.happyFace(T, RL.hf * env(t.pt, 0.25, 0.5, 0.45 + t.nw / t.wf - 0.15, 0.45 + t.nw / t.wf + 0.1));
        T[P.tWrap] = 0; T[P.tLift] = -0.3; T[P.tSide] = sd * RL.ts * side + 0.5 * Math.sin(2 * PI * 0.9 * t.t) * up; omg[P.tSide] = 5;
        // legs: all four on overrides along the belly direction; loose and curled on the back, hinds pedal with the wriggle
        const k = sstep(0, 1, side);
        rollLast.r = r; rollLast.k = k; rollLast.up = up; rollLast.r0 = cur[P.roll];   // (the post-cut guard starts from these)
        for (let i = 0; i < 4; i++) {
          const fore = i < 2, pd = fore ? 0 : Math.max(0, (i === 2 ? 1 : -1) * w);
          rollLeg(T, i, r, k, (fore ? RL.fr : RL.hr) * (0.6 + 0.4 * up) * (t.ph === 'wrap' ? RL.wrr : 1), fore ? RL.fz : RL.hz, fore ? 0.3 + 0.6 * up : 0.2 + 0.3 * up, pd);
          omg[LEGW[i]] = 8; omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = 12;
        }
        dbg.phase = t.ph;
        return false;
      },
    };

    function lifeHook(dt, T, tk) {
      if (faceT) { if (faceT.settled) faceT = null; else { const lu = Math.max(T[P.lidU], cur[P.lidU]); if (lu >= 0.2) T[P.lidL] = Math.max(T[P.lidL], 0.62 * lu); } }
      if (purrT && purrT.settled) purrOff();
      // (after the rest pack's hook, which sets its loaf breathing every frame in the loaf posture)
      if (purrT) { c.breathRate = 26; c.breathAmp = 1.4; }
      // the rest pack eases every loaf → sit rise (sitW omega 1.8 → 7 over 2 s, no scapula pop); our rises may go a bit quicker
      if (riseT && !riseT.settled && c.posture === 'sit' && omg[P.sitW] < RISE_OM) omg[P.sitW] = RISE_OM;
      // [hover2] a wrap-up (pointer left) rise is quick: haunches down and the chest up in ~0.4 s
      if (riseT && !riseT.settled && riseT.wq && c.posture === 'sit') { omg[P.sitW] = Math.max(omg[P.sitW], RISE_WQ); omg[P.hipY] = Math.max(omg[P.hipY], RISE_WQ); }
      // a roll cut while the body is still rolled / low: no gait step until it is upright (a fore step swung from a rolled
      // body flips the elbow), for at most 3 s
      if (rollT && rollT.settled) { rollCut = rollLast.k > 0 ? c.time : -9; rollT = null; rollRel = false; rollMode = -1; }
      if (c.time - rollCut < 3 && !R.air && !R.carried) {
        const ar = Math.abs(cur[P.roll]);
        if (ar > 0.25 || cur[P.hipY] < -1.2) c.noStep = true;
        // (released at once, a leg swung through the rolled body and flipped its knee: 2.9 cm/frame). Afterwards the legs
        // let go from the loaf tuck by their weight with the targets held (the core's relHold, which a hook that writes
        // leg weights would cancel)
        if (!rollRel) {
          // two exits, by what comes next: a pre-sit (a hover kind) gets the kind's own exit path replayed (as 'over' +
          // 'unroll', time-based); anything else (wander, ...) unrolls by the springs (omega 7) with the legs on the last
          // in-kind geometry scaled by how far the body has unrolled; hips and haunches stay down until it is on its belly
          if (rollMode < 0) rollMode = tk && tk.preSit ? 1 : 0;
          const u = c.time - rollCut, r0 = rollLast.r, a0 = Math.abs(r0);
          let rc, arc, dur = 0;
          if (rollMode === 1) { dur = 0.35 + 0.5 * Math.min(1.6, a0 / (RL.side * D)); rc = r0 * (1 - sstep(0, dur, u)); T[P.roll] = rc; T[P.chestRoll] = 0.6 * rc; }
          else { const q = Math.abs(rollLast.r0) > 0.02 ? clamp(ar / Math.abs(rollLast.r0), 0, 1) : 0; rc = r0 * q; }
          arc = Math.abs(rc); omg[P.roll] = omg[P.chestRoll] = 7;
          const kh = sstep(0.04, RL.kh, Math.max(arc, ar));
          if (kh > 0) { T[P.hipY] = Math.min(T[P.hipY], T[P.hipY] + (RL.hipY - T[P.hipY]) * kh); T[P.sitW] *= 1 - kh; }
          const side = Math.min(1, arc / (RL.side * D)), k = rollLast.k > 0 ? (rollMode === 1 ? sstep(0, 1, side) : rollLast.k * (a0 > 0.02 ? Math.min(1, arc / a0) : 0)) : 0;
          const up = rollMode === 1 ? sstep(RL.side * D, RL.back * D, arc) : rollLast.up * (a0 > 0.02 ? Math.min(1, arc / a0) : 0);
          for (let i = 0; i < 4; i++) {
            const tk4 = TUCK[i];
            T[LEGW[i]] = 1; T[LEGX[i]] = tk4[0]; T[LEGY[i]] = tk4[1]; T[LEGZ[i]] = tk4[2]; T[LEGM[i]] = tk4[3]; T[LEGD[i]] = tk4[4];
            rollLeg(T, i, rc, k, (i < 2 ? RL.fr : RL.hr) * (0.6 + 0.4 * up), i < 2 ? RL.fz : RL.hz, i < 2 ? 0.3 + 0.6 * up : 0.2 + 0.3 * up, 0);
          }
          if (u >= dur && ar < 0.03) { rollRel = true; rollRelT = c.time; omg[P.roll] = omg[P.chestRoll] = 6 * (c.reduced ? 0.8 : 1); }
        } else {
          // release: a leg the next kind leaves to the gait lets go by its weight with its targets held (the core's
          // relHold, which a hook writing leg weights would cancel)
          let any = false;
          for (let i = 0; i < 4; i++) {
            if (cur[LEGW[i]] < 0.01 || T[LEGW[i]] > 0.05) continue;
            any = true; T[LEGX[i]] = cur[LEGX[i]]; T[LEGY[i]] = cur[LEGY[i]]; T[LEGZ[i]] = cur[LEGZ[i]]; T[LEGM[i]] = cur[LEGM[i]]; T[LEGD[i]] = cur[LEGD[i]];
          }
          if (!any) rollCut = -9;
        }
      }
      // a spin cut while the root is eased back (zBack): it comes forward to its spot again (<= ZB.v cm/s), unless it is
      // carried, airborne or roaming the page (roamPage owns z)
      if (zRet && !(tk && tk.kind === 'roamPage') && !R.carried && !R.air) {
        const e = zRet.z0 - R.z;
        if (Math.abs(e) < 0.004 || c.time - zRet.t > 4) zRet = null; else R.z += clamp(e * Math.min(1, ZB.om * dt), -ZB.v * dt, ZB.v * dt);
      }
      if (spinT && spinT.settled) { if (Math.abs(spinT.z0 - R.z) > 0.004) zRet = { z0: spinT.z0, t: c.time }; spinT = null; }
    }

    // ship switch: set a kind true only once it passes its acceptance (HOVER-DESIGN.md §6)
    const READY = { chaseTail: true, circleSit: true, roll: true, loafPurr: true };   // chaseTail: [hover2] rescued as hop-turns (the 2.2.0 planted spin read as a slow turn like circleSit; artifacts/hover2/body/NOTES.md)
    const DEV = !!(MK.__tricksDev || MK.__playDev);
    const ALL = { chaseTail, circleSit, roll, loafPurr };
    const kinds = {}, ready = {};
    for (const k of Object.keys(ALL)) if (READY[k] || DEV) { kinds[k] = ALL[k]; ready[k] = true; }
    return { kinds, hooks: Object.keys(kinds).length ? { life: lifeHook } : {}, ready };
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
