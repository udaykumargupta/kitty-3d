// kitten/kinds-tricks-face.js — MK.AnimPacks.tricksFace: hover-trick animation pack (head and face). Contract: SPEC §3.3 "Animation packs" and
// the ctx / hook table at the top of kitten/animator.js; design: artifacts/hover/HOVER-DESIGN.md (+ design/packs.json).
// Assigns only at load; the factory runs once per Animator.create(c) and must allocate its scratch there, never per frame.
// Kinds (each: from the sit at its start spot, facing the viewer → the gesture → back in that sit, facing the viewer):
//   peekaboo   lively, family face: a playful hunting peek: ducks low (head and chest down) with the ears up and forward, eyes
//              wide and bright (big pupils), whiskers forward, a tiny rump wiggle; then pops up tall (overshoot) with wide eyes,
//              ears up, a small surprised tilt, a happy squint blink; settles. 2.2-3.4 s [hover2: no airplane ears / narrowed eyes]
//   scratchEar calm, family groom: weight onto the far haunch, head rolls down into the scratch, the near hind paw comes
//              up outside the elbow to behind the ear, 6-9 Hz strokes with eyes half shut, paw down, quick head shake. 2.6-4 s
//              NOT SHIPPED (READY false): the raised hind leg stays buried in the body fur from the front / page views (only the
//              white paw shows at the cheek, the head turned away): it does not read as a scratch (artifacts/hover/face/NOTES.md)
//              hover2 rescue tries (artifacts/hover2/face/NOTES.md, films film/scratchEar-T1..T10): the leg either reaches the
//              ear and stays inside the flank / chest silhouette (as 2.2.0), or abducts wide enough to show (SC bend -10,
//              px 6.8-7, reach 7.5: a clear limb) but the foot then sits 7.6 cm from the face, below the cheek: a leg poking
//              out, not a scratch behind the ear; a sit cannot turn its flank to the viewer (planted paws: ~6 deg); the rig's
//              hind-leg separation (§B2) was not doable on this mesh (weight-ramp tears). Kept: the 2.2.0 pose with the happy
//              crescents, relaxed ears and the c.hindSep guard (a future separated-leg rig), wrapFast.
//   sniffUp    calm, family face: the neck stretches up toward the cursor (nose up), 3-5 sniff bursts (nose bobs, whisker
//              twitches), small re-aims, back down, a lip lick. 2-3.2 s [hover2: the eyes follow the nose up during the reach
//              (the upper lid rides on the gaze: looking down from a chin-up head read heavy-lidded)]
//   sneeze     calm, family groom: a pre-sneeze scrunch (nose up, whiskers forward then back, eyes squeezed shut WITH the cheeks
//              up: the happy-squint shape, ears up, 2 inhale nods), a head-jerk sneeze (mouth opens, one quick ear flick
//              <= 0.2 s), sometimes a second smaller one, blink open, small head shake, a nose lick big enough for page size. 2-3.6 s
// [hover2] every kind: flags.wrapFast (honours c.wrapUp: no new beat, offsets fade 0.4 s, back in its start sit, POLISH-DESIGN §B4)
// A kind requested off the sit (standing, or turned away) first sits facing the viewer (sub 'sit'), then plays.
// Registration rule (keeps 2.1.1 byte-identical): only READY kinds are handed to the animator, so a not-ready name stays
// unknown to request() (resolves 'interrupted' at once, never cuts the running task). Lab/dev (MK.__tricksDev or
// MK.__playDev set before Animator.create): every kind is registered and reported ready, so the tools can run it.
// anim.debug.tricksFace → { kind, phase, t } (the running kind of this pack; one object, updated in place)
(function (MK) {
  'use strict';
  (MK.AnimPacks || (MK.AnimPacks = {})).tricksFace = function (c) {
    const R = c.R, P = c.P, D = c.D, PI = c.PI, W = c.W, I = c.I, SIT = c.SIT, RS = c.RS, cur = c.cur, omg = c.omg, life = c.life;
    const LEGW = c.LEGW, LEGX = c.LEGX, LEGY = c.LEGY, LEGZ = c.LEGZ, LEGM = c.LEGM, LEGD = c.LEGD;
    const sstep = c.sstep, env = c.env, bump = c.bump, clamp = c.clamp;
    const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const dbg = { kind: '', phase: '', t: 0, omRestored: 0 };
    c.debug('tricksFace', () => dbg);
    const v2 = new Float64Array(3), v3 = new Float64Array(3);
    // spring omegas this pack raises: remembered, and put back to the defaults on the first frame none of its kinds steps
    // (a cut by click / pickup / another hover kind, or the normal end) unless the next kind set that omega itself
    const NP = c.PDEF.length, myOm = new Float64Array(NP), touched = new Int32Array(NP);
    let nTouched = 0, lastStep = -1;
    function om(i, v) { if (myOm[i] === 0) touched[nTouched++] = i; omg[i] = v; myOm[i] = v; }
    function lifeHook() {
      if (nTouched === 0 || lastStep === c.time) return;
      for (let k = 0; k < nTouched; k++) { const i = touched[k]; if (omg[i] === myOm[i]) omg[i] = c.PDEF[i][2] * (c.reduced ? 0.8 : 1); myOm[i] = 0; }
      nTouched = 0; dbg.omRestored++;
    }

    // ---------------------------------------------------------------- shared: start (pre-sit), clock, lead, end
    function begin(t, name) {
      c.hoverInit(t); t.z0 = R.z; t.g = 0;
      t.pre = c.posture !== 'sit' || Math.abs(c.wrapA(R.yaw)) > 0.05 || cur[P.sitW] < 0.9;
      t.face = t.pre && Math.abs(c.wrapA(R.yaw)) > 0.25; t.fpt = 0;   // turned well away: stand and step round first
      if (t.pre && !t.face) c.sub(t, 'sit', { fast: 1 });
      dbg.kind = name; dbg.phase = t.pre ? 'pre' : 'lead'; dbg.t = 0;
    }
    // → gesture time g (s since the gesture began), or -1 while the pre-sit runs
    function clock(t, dt, T) {
      dbg.t = t.t; lastStep = c.time;
      if (t.face) {
        if (Math.abs(R.yaw) > PI) R.yaw = c.wrapA(R.yaw);
        t.fpt += dt; c.posture = 'stand'; c.colSet = 1; c.gbody.quick = true; c.taskLookOn = false; R.speed = 0;
        c.turnLinear(0, dt, 4.2, 9);
        if (Math.abs(R.yaw) < 0.2 && t.fpt > 0.1 && c.gait.legs[0].planted && c.gait.legs[1].planted) { t.face = false; c.sub(t, 'sit', { fast: 1 }); }
        return -1;
      }
      if (t.pre) {
        if (Math.abs(R.yaw) > 0.01) { c.turnLinear(0, dt, 2.5, 5); c.colSet = 1; c.gbody.quick = true; }
        const ok = c.subStep(t, dt, T);
        if (ok && cur[P.sitW] > 0.9 && Math.abs(c.wrapA(R.yaw)) < 0.05) { t.pre = false; t.sub = null; t.g = 0; dbg.phase = 'lead'; }
        return -1;
      }
      c.posture = 'sit';
      t.g += dt;
      return t.g;
    }
    function lead(t, T, g) { if (g < 0.3 && t.wrU === undefined && !c.wrapUp) { c.perkTargets(T, g, t.o.look || t.o.lookAt); return true; } return false; }
    function ph(name) { dbg.phase = name; }
    // [hover2] wrap-up (POLISH-DESIGN §B4, §0 rule 2): from the frame c.wrapUp turns true no new beat starts (the gesture time
    // u freezes), the frame's base targets (the sit's, before the kind adds its offsets) are kept and every offset fades to 0
    // over WRAP_FADE s (a leg override fades by its weight only, so the paw eases back onto its planted spot); then the kind
    // ends through hoverEnd (in its start sit, facing the viewer, eyes on the viewer). Without c.wrapUp: 2.2.0 exactly.
    const WRAP_FADE = 0.4, base = new Float64Array(NP), legPos = new Uint8Array(NP);
    for (let i = 0; i < 4; i++) { legPos[LEGX[i]] = 1; legPos[LEGY[i]] = 1; legPos[LEGZ[i]] = 1; legPos[LEGM[i]] = 1; legPos[LEGD[i]] = 1; }
    function wrapT(t, T, u) {
      if (t.wrU === undefined && c.wrapUp) { t.wrU = u; t.wrG = t.g; }
      if (t.wrU === undefined) return u;
      t.wrK = 1 - sstep(0, WRAP_FADE, t.g - t.wrG);
      for (let i = 0; i < NP; i++) base[i] = T[i];
      return t.wrU;
    }
    function fin(t, T, cond) {
      if (t.wrU === undefined) return c.hoverEnd(t, cond);
      const k = t.wrK;
      for (let i = 0; i < NP; i++) if (!legPos[i]) T[i] = base[i] + (T[i] - base[i]) * k;
      ph('wrap'); c.taskLookForce = false; c.hoverLook(t);
      return c.hoverEnd(t, t.g - t.wrG >= WRAP_FADE);
    }

    // ---------------------------------------------------------------- peekaboo
    const peekaboo = {
      flags: { hover: true, label: 'peekaboo', reduced: 'slowBlink', wrapFast: true },
      init(t) {
        begin(t, 'peekaboo');
        t.hold = 0.28 + 0.22 * t.r();          // duck hold
        t.tilt = (t.r() < 0.5 ? 1 : -1) * (0.28 + 0.12 * t.r());
        t.paw = t.r() < 0.5 ? 1 : 0;           // a tiny fore-paw lift at the pop
        t.side = t.r() < 0.5 ? 0 : 1;
      },
      step(t, dt, T) {
        const g = clock(t, dt, T); if (g < 0) return false;
        if (lead(t, T, g)) return false;
        const u = wrapT(t, T, g - 0.3);
        const tPop = 0.4 + t.hold;               // pop starts
        const tEnd = tPop + 1.3;                 // settle done (+ the happy blink)
        // duck: head and chest drop, crouch back on the haunches: a playful hunting peek (ears up and forward, eyes wide)
        const duck = sstep(0, 0.32, u) * (1 - sstep(tPop, tPop + 0.12, u));
        // pop: up tall with an overshoot, held, then settles
        const up = sstep(tPop, tPop + 0.16, u) * (1 - sstep(tPop + 0.75, tPop + 1.15, u));
        const over = bump(tPop + 0.06, tPop + 0.38, u);
        ph(u < tPop ? 'duck' : u < tPop + 0.4 ? 'pop' : u < tEnd ? 'hold' : 'end');
        const o1 = u >= tPop && u < tPop + 0.4 ? 22 : 12; om(P.eN, o1); om(P.eC, o1); om(P.e2, o1); om(P.e1, o1); om(P.hipY, o1); om(P.hP, o1);
        T[P.eN] -= 26 * D * duck; T[P.eC] -= 32 * D * duck; T[P.e2] -= 26 * D * duck; T[P.e1] -= 18 * D * duck; T[P.eP] -= 8 * D * duck; T[P.hP] += 0.28 * duck; T[P.hipZ] -= 0.3 * duck;
        // [hover2] not a scared cower: ears up and forward (no airplane ears), eyes wide open and bright, big pupils, whiskers
        // forward; a tiny rump wiggle (4 Hz) and a tail-tip flick before the pop
        T[P.earBack] *= 1 - duck; T[P.earOut] += (-0.14 - T[P.earOut]) * duck;
        T[P.lidU] = Math.min(T[P.lidU], 0.06 * (1 - duck)); T[P.lidL] = Math.min(T[P.lidL], T[P.lidL] * (1 - duck)); T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.3 * duck);
        T[P.tTip] += 0.7 * Math.sin(2 * PI * 4 * u) * duck; T[P.whisk] += 0.5 * duck;
        const wig = env(u, tPop - 0.42, tPop - 0.32, tPop - 0.12, tPop - 0.02);
        T[P.hipX] += 0.16 * Math.sin(2 * PI * 4 * u) * wig; T[P.tTip] += 0.5 * Math.sin(2 * PI * 4 * u + 1) * wig;
        T[P.eN] += 8 * D * up + 6 * D * over; T[P.eC] += 14 * D * up + 8 * D * over; T[P.e2] += 10 * D * up + 6 * D * over; T[P.e1] += 7 * D * up + 4 * D * over; T[P.hipY] += 0.5 * up + 0.7 * over; T[P.hipZ] += 0.15 * up;
        T[P.hP] -= 0.03 * up + 0.06 * over;
        T[P.earOut] -= 0.4 * up; T[P.lidU] = Math.min(T[P.lidU], 0.06 * (1 - up)); T[P.lidL] = Math.min(T[P.lidL], T[P.lidL] * (1 - up)); T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.33 * up);
        T[P.whisk] += 0.9 * up; T[P.tLift] += 0.35 * up; T[P.tTip] += 0.4 * over;
        const tl = env(u, tPop + 0.35, tPop + 0.6, tPop + 0.8, tPop + 1.15);
        T[P.hR] += t.tilt * tl;
        // [hover2] then a happy squint blink at the viewer
        c.happyFace(T, env(u, tPop + 0.82, tPop + 0.95, tPop + 1.03, tPop + 1.22));
        // the pop rears up a touch: both fore paws leave the floor for a moment (relaxed wrists), then land back on their spots
        const pk = env(u, tPop + 0.03, tPop + 0.13, tPop + 0.32, tPop + 0.5);
        for (let i = 0; i < 2; i++) {
          const sg = i ? -1 : 1, k = pk * (i === t.side ? 1 : 0.85);
          T[LEGW[i]] = Math.min(1, 2 * k); T[LEGX[i]] = sg * Math.abs(SIT.fk[0]); T[LEGY[i]] = SIT.fk[1] + 0.9 * k; T[LEGZ[i]] = SIT.fk[2] + 0.1 * k; T[LEGM[i]] = SIT.metaF - 0.9 * k; T[LEGD[i]] = 0;
          om(LEGY[i], 18); om(LEGZ[i], 18); om(LEGM[i], 18);
        }
        if (u < tPop - 0.05 || u > tPop + 0.1) c.hoverLook(t);
        else c.taskLookOn = false;
        return fin(t, T, u > tEnd + 0.1);
      },
    };

    // ---------------------------------------------------------------- scratchEar
    // SC: head/spine into the scratch (rad / deg / cm); the paw goes to a head-local point behind the ear (ex, ey, ez), held
    // outside the elbow (body x = px) and inside the leg's reach from the hip; MK.__faceTune (lab only) overrides at create
    const SC = { roll: 1.0, yaw: 0.8, bend: 26, eN: 45, eC: 15, hP: 0.18, ex: 2.3, ey: 0.6, ez: 0.2, px: 4.6, reach: 5.7, sy: 0.7, sz: 0.45 };
    if (MK.__faceTune) for (const k of Object.keys(MK.__faceTune)) if (k in SC) SC[k] = +MK.__faceTune[k];
    const scratchEar = {
      flags: { hover: true, label: 'scratchEar', reduced: 'headTilt', wrapFast: true },
      init(t) {
        begin(t, 'scratchEar');
        t.s = t.r() < 0.5 ? 1 : -1;               // +1: the left hind (leg 2, stage +x facing the viewer)
        t.f = 6.5 + 2 * t.r();                     // strokes / s
        t.dur = 1.3 + 0.4 * t.r();                 // scratching time
        t.ph0 = 0;
      },
      step(t, dt, T) {
        const g = clock(t, dt, T); if (g < 0) return false;
        if (lead(t, T, g)) return false;
        const u = wrapT(t, T, g - 0.3), s = t.s, leg = s > 0 ? 2 : 3, fleg = s > 0 ? 0 : 1;
        const tLift = 0.35, tScr = 0.7, tDown = tScr + t.dur, tShake = tDown + 0.4, tEnd = tShake + 0.45;
        const lean = sstep(0, 0.35, u) * (1 - sstep(tDown, tDown + 0.4, u));            // weight onto the far haunch, head down into it
        const lift = sstep(tLift, tScr, u) * (1 - sstep(tDown, tDown + 0.35, u));        // the paw up / down
        const scr = sstep(tScr, tScr + 0.1, u) * (1 - sstep(tDown - 0.1, tDown, u));
        ph(u < tLift ? 'lean' : u < tScr ? 'lift' : u < tDown ? 'scratch' : u < tShake ? 'down' : u < tEnd ? 'shake' : 'end');
        // body: lean away from the scratching side, chest rolls toward it, head rolls/dips toward the paw
        T[P.hipX] -= s * 0.55 * lean; T[P.roll] -= s * 7 * D * lean; T[P.chestRoll] += s * 6 * D * lean;
        T[P.eN] -= SC.eN * D * lean; T[P.eC] -= SC.eC * D * lean; T[P.hP] += SC.hP * lean;
        T[P.hR] -= s * SC.roll * lean; T[P.hY] += s * SC.yaw * lean; T[P.bend] += s * SC.bend * D * lean;
        // each stroke pushes the head a little and flattens the ear
        if (t.wrU === undefined) t.ph0 += 2 * PI * t.f * dt;
        const st = Math.sin(t.ph0) * scr;
        T[P.hR] -= s * 0.06 * st; T[P.hP] += 0.03 * st;
        // [hover2] blissful crescents (the happy squint), ears relaxed (the stroke only nudges the near ear), mouth a little open
        c.happyFace(T, 0.25 * lean + 0.75 * scr);
        T[P.earOut] += (0.12 + 0.1 * st) * scr; T[P.earBack] = Math.max(T[P.earBack], 0.15 * scr);
        T[P.jaw] = Math.max(T[P.jaw], 0.08 * scr); T[P.whisk] -= 0.1 * scr;
        if ('hindSep' in c) c.hindSep = s * lift;   // §B2: the rig separates the raised thigh from the flank (0 = today's skin) T[P.tTip] += 0.3 * Math.sin(2 * PI * 2 * u) * lean;
        om(P.hR, 16); om(P.hP, 16);
        // the hind paw: from the sit tuck to behind the ear (head-local), clamped to the leg's reach from the hip
        if (lift > 0) {
          c.headPointBody(v2, s * SC.ex, SC.ey, SC.ez);
          const ho = 16 * (s > 0 ? I.thighL : I.thighR);
          c.toBody(v3, W[ho + 12], W[ho + 14]); v3[1] = W[ho + 13] - R.y;
          // outside the elbow: the paw comes up beside the shoulder, not through the fore leg
          const dx = s * SC.px - v3[0], rr = Math.sqrt(Math.max(1, SC.reach * SC.reach - dx * dx));
          let dy = v2[1] - v3[1], dz = v2[2] - v3[2];
          const d = Math.hypot(dy, dz);
          if (d > rr) { const k = rr / d; dy *= k; dz *= k; }
          const px = v3[0] + dx, py = v3[1] + dy, pz = v3[2] + dz;
          // stroke: along the side of the head (up-back / down-forward)
          const sx = Math.abs(SIT.hk[0]) * s;
          T[LEGW[leg]] = 1;
          T[LEGX[leg]] = sx + (px - sx) * lift;
          T[LEGY[leg]] = SIT.hk[1] + (py - SIT.hk[1]) * lift + SC.sy * st;
          T[LEGZ[leg]] = SIT.hk[2] + (pz - SIT.hk[2]) * lift - SC.sz * st;
          T[LEGM[leg]] = SIT.metaH + (0.2 - SIT.metaH) * lift; T[LEGD[leg]] = 0;
          const o2 = scr > 0.05 ? 44 : 12; om(LEGX[leg], o2); om(LEGY[leg], o2); om(LEGZ[leg], o2); om(LEGM[leg], 12);
        }
        // the eyes stay ahead (no cursor look while scratching); the head shake after
        c.taskLookOn = true; c.taskLookForce = lean > 0.05; c.taskLook[0] = R.x; c.taskLook[1] = 7; c.taskLook[2] = R.z + 30;
        if (lean <= 0.05) { c.taskLookForce = false; c.hoverLook(t); }
        const sh = env(u, tShake, tShake + 0.05, tEnd - 0.12, tEnd);
        if (sh > 0) {
          const w = Math.sin(2 * PI * 5.5 * (u - tShake));
          T[P.hY] += 0.26 * w * sh; T[P.hR] += 0.1 * w * sh; T[P.earOut] += 0.2 * Math.abs(w) * sh;
          om(P.hY, 48); om(P.hR, 48); om(P.earOut, 30);
        }
        // keep the near fore paw planted (the paw override fades to zero)
        T[LEGW[fleg]] = 0;
        return fin(t, T, u > tEnd + 0.05);
      },
    };

    // ---------------------------------------------------------------- sniffUp
    // [hover2 fix] both blind judges preferred the 2.2.0 sniffUp: p 0.1 -> 0.2 and eb 0.5 -> 0 restore its motion and eyes exactly
    // (only the wrap-up path, a decision-6 fix, stays; without c.wrapUp this kind is 2.2.0 byte for byte)
    const SU = { n: 26, c: 18, e2: 12, e1: 8, y: 0.6, z: 0.5, p: 0.2, bob: 0.1, bn: 5, py: 2.2, pz: 1.2, ey: 30, ez: 22, eb: 0 };
    SU.fx = Math.abs(SIT.fk[0]); SU.fz = SIT.fk[2]; SU.pyR = RS.pawY;
    if (MK.__sniffTune) for (const k of Object.keys(MK.__sniffTune)) if (k in SU) SU[k] = +MK.__sniffTune[k];
    const sniffUp = {
      flags: { hover: true, label: 'sniffUp', wrapFast: true },
      init(t) {
        begin(t, 'sniffUp');
        t.n = 3 + Math.floor(t.r() * 2);          // sniff bursts
        t.bl = 0.2 + 0.04 * t.r();                // burst length
        t.gap = 0.08 + 0.04 * t.r();
        t.lick = t.r() < 0.7 ? 1 : 0;
        t.aimS = t.r() < 0.5 ? 1 : -1;
        const lk = t.o.look; t.leg = (lk && lk.length >= 1 ? num(lk[0], R.x + 5) : R.x + 5 * t.aimS) >= R.x ? 0 : 1;
      },
      step(t, dt, T) {
        const g = clock(t, dt, T); if (g < 0) return false;
        if (lead(t, T, g)) return false;
        const u = wrapT(t, T, g - 0.3);
        const tS0 = 0.5, per = t.bl + t.gap, tS1 = tS0 + t.n * per, tDn = tS1 + 0.1, tEnd = tDn + 0.45 + (t.lick ? 0.2 : 0);
        const ext = sstep(0, 0.5, u) * (1 - sstep(tDn, tDn + 0.5, u));
        ph(u < tS0 ? 'reach' : u < tS1 ? 'sniff' : u < tEnd ? 'down' : 'end');
        // neck stretches up toward the cursor, chest lifts, rising a little off the haunches; nose tipped up
        // [hover fix] a full-body reach (it read as an idle sit at page size): the weight goes back onto the haunches, the
        // spine and neck extend tall, the chest rises clear of the fore paws, the nose tips up toward the cursor
        T[P.eN] += SU.n * D * ext; T[P.eC] += SU.c * D * ext; T[P.e2] += SU.e2 * D * ext; T[P.e1] += SU.e1 * D * ext; T[P.hipY] += SU.y * ext; T[P.hipZ] += SU.z * ext; T[P.hP] -= SU.p * ext;
        om(P.hipY, 7); om(P.eN, 8); om(P.eC, 8);
        T[P.whisk] += 0.85 * ext; T[P.earOut] -= 0.3 * ext; T[P.pupil] = Math.max(T[P.pupil], 0.8 * ext);
        T[P.lidU] = Math.min(T[P.lidU], 0.06 * (1 - ext)); T[P.lidL] = Math.min(T[P.lidL], T[P.lidL] * (1 - ext));   // eyes wide (curious), not the chin-up squint
        T[P.tLift] += 0.15 * ext;
        // one fore paw (cursor side) comes up off the floor as it stretches toward the cursor: the weight goes across
        // first (hip and chest shift), the paw curls and lifts ~2 cm, then sets back down on its sit spot
        {
          const i = t.leg, sg = i === 0 ? 1 : -1;
          const sh = sg * env(u, 0.15, 0.4, tS1 - 0.1, tDn + 0.25);
          T[P.hipX] -= 0.35 * sh; T[P.chestRoll] += 0.05 * sh;
          const w = sstep(0.3, 0.42, u) * (1 - sstep(tDn + 0.2, tDn + 0.32, u));
          const k = sstep(0.35, 0.7, u) * (1 - sstep(tS1 - 0.15, tDn + 0.2, u));
          if (w > 0) {
            T[LEGW[i]] = w; T[LEGX[i]] = sg * SU.fx; T[LEGY[i]] = SU.pyR + SU.py * k; T[LEGZ[i]] = SU.fz + SU.pz * k;
            T[LEGM[i]] = SIT.metaF - 0.9 * bump(0.35, 0.8, u) - 0.5 * k; T[LEGD[i]] = 0;
            om(LEGX[i], 22); om(LEGY[i], 22); om(LEGZ[i], 22); om(LEGM[i], 26); om(LEGW[i], 14);
          }
        }
        // sniff bursts: quick nose bobs (4-6 Hz) with whisker twitches; a small re-aim between bursts
        if (u >= tS0 && u < tS1) {
          const k = Math.floor((u - tS0) / per), q = (u - tS0) - k * per;
          const on = q < t.bl ? bump(0, t.bl, q) : 0;
          const f = 5 + 0.6 * ((k * 0.618) % 1);
          T[P.hP] += SU.bob * Math.sin(2 * PI * f * q) * on - 0.05 * on; T[P.whisk] += 0.25 * Math.sin(2 * PI * 2 * f * q) * on;
          T[P.eN] += SU.bn * D * on; T[P.hipY] += 0.25 * on;
          const aim = ((k & 1) ? -1 : 1) * t.aimS;
          T[P.hY] += 0.08 * aim * sstep(0, 0.12, q); T[P.hR] += 0.05 * aim * sstep(0, 0.12, q);
          om(P.hP, 30); om(P.whisk, 24);
        }
        // lip lick on the way down
        if (t.lick) { const l = env(u, tDn + 0.2, tDn + 0.27, tDn + 0.4, tDn + 0.5); T[P.tongueOut] = 0.5 * l; T[P.jaw] = Math.max(T[P.jaw], 0.06 * l); }
        c.hoverLook(t);
        // [hover2] bright eyes in the chin-up pose: the eyes follow the nose up toward the scent (the upper lid rides on the
        // gaze, so looking down at the viewer from a tipped-up head read heavy-lidded), back on the viewer as it comes down
        const eu = SU.eb * sstep(0.15, 0.45, u) * (1 - sstep(tS1 - 0.05, tDn + 0.15, u));
        if (eu > 0) {
          const lk = t.o.look, lx = lk && lk.length >= 2 ? num(lk[0], R.x) : R.x, ly = lk && lk.length >= 2 ? num(lk[1], 12) : 12, lz = lk && lk.length >= 3 ? num(lk[2], R.z + 18) : R.z + 18;
          c.taskLookOn = true; c.taskLookForce = true;
          c.taskLook[0] = lx + (R.x + 0.3 * (lx - R.x) - lx) * eu; c.taskLook[1] = ly + (SU.ey - ly) * eu; c.taskLook[2] = lz + (R.z + SU.ez - lz) * eu;
        }
        return fin(t, T, u > tEnd);
      },
    };

    // ---------------------------------------------------------------- sneeze
    const sneeze = {
      flags: { hover: true, label: 'sneeze', reduced: 'headTilt', wrapFast: true },
      init(t) {
        begin(t, 'sneeze');
        t.two = t.r() < 0.4 ? 1 : 0;
        t.wu = 0.45 + 0.1 * t.r();                 // wind-up
        t.gap2 = 0.38 + 0.12 * t.r();
        t.licks = t.r() < 0.5 ? 1 : 2;
        t.ls = t.r() < 0.5 ? 1 : -1;
      },
      step(t, dt, T) {
        const g = clock(t, dt, T); if (g < 0) return false;
        if (lead(t, T, g)) return false;
        const u = wrapT(t, T, g - 0.3);
        const ts1 = t.wu, ts2 = ts1 + t.gap2, tLast = t.two ? ts2 : ts1;
        const tOpen = tLast + 0.25, tShake = tOpen + 0.3, tLick = tShake + 0.4, tEnd = tLick + LK * t.licks + 0.15;
        // [hover2] a pre-sneeze scrunch, not a frown: nose up with 2 quick inhale nods, whiskers forward then back, the eyes
        // squeezed shut WITH the cheeks pushed up (the happy-squint shape: lidL 0.62 under lidU 0.95), ears up, mouth ajar
        const wind = sstep(0.05, ts1, u) * (1 - sstep(tLast + 0.12, tOpen, u));
        const inh = sstep(0.05, ts1, u) * (1 - sstep(ts1, ts1 + 0.06, u));
        const nod = bump(0.3 * ts1 - 0.09, 0.3 * ts1 + 0.09, u) + bump(0.66 * ts1 - 0.09, 0.66 * ts1 + 0.09, u);
        ph(u < ts1 ? 'wind' : u < tOpen ? 'sneeze' : u < tShake ? 'open' : u < tLick ? 'shake' : u < tEnd ? 'lick' : 'end');
        T[P.hP] -= 0.16 * inh + 0.05 * nod; T[P.eN] += 6 * D * inh; T[P.eC] += 4 * D * inh; T[P.hipY] += 0.15 * inh + 0.1 * nod; T[P.jaw] = Math.max(T[P.jaw], 0.05 * inh);
        T[P.whisk] += 0.35 * bump(0.05, 0.55 * ts1, u) - 0.7 * sstep(0.4 * ts1, ts1, u) * (1 - sstep(tLast + 0.12, tOpen, u));
        T[P.earBack] *= 1 - wind; T[P.earOut] += (-0.06 - T[P.earOut]) * wind;
        // the eyes stay open (a little wider, big pupils) through the inhale and squeeze shut fast just before the sneeze, so
        // no slow half-lid frames (they read as a frown)
        const sq = sstep(ts1 - SQ, ts1 - 0.02, u) * (1 - sstep(tLast + 0.12, tOpen, u));
        T[P.lidU] = Math.max(Math.min(T[P.lidU], 0.06 * (1 - wind)), 0.95 * sq); T[P.lidL] = Math.max(T[P.lidL] * (1 - wind), 0.62 * sq);
        T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.2 * (wind - sq));
        if (sq > 0 && sq < 1) { om(P.lidU, 30); om(P.lidL, 30); }
        // the sneeze(s): a sharp head jerk down-forward, mouth pops open, ears flick
        const j1 = sneezeK(u - ts1), j2 = t.two ? 0.65 * sneezeK(u - ts2) : 0, j = j1 + j2;
        T[P.hP] += 0.45 * j; T[P.eN] -= 18 * D * j; T[P.eC] -= 18 * D * j; T[P.e2] -= 12 * D * j; T[P.e1] -= 6 * D * j; T[P.hipZ] += 0.25 * j;
        T[P.jaw] = Math.max(T[P.jaw], 0.14 * Math.max(bump(0, 0.12, u - ts1), t.two ? 0.7 * bump(0, 0.12, u - ts2) : 0));
        T[P.earOut] += 0.44 * bump(0, 0.16, u - ts1) + (t.two ? 0.3 * bump(0, 0.14, u - ts2) : 0); T[P.tTip] += 0.6 * j;   // one quick flick
        const near = Math.max(bump(-0.05, 0.3, u - ts1), t.two ? bump(-0.05, 0.3, u - ts2) : 0);
        const o3 = near > 0 ? 40 : 12; om(P.hP, o3); om(P.eN, o3); om(P.eC, o3); om(P.e2, o3); om(P.e1, o3); om(P.jaw, 40); om(P.earOut, near > 0 ? 18 : 10);
        // blink open, a small head shake, then the nose lick(s)
        const sh = env(u, tShake, tShake + 0.04, tLick - 0.08, tLick);
        if (sh > 0) { const w = Math.sin(2 * PI * 6 * (u - tShake)); T[P.hY] += 0.14 * w * sh; T[P.earOut] += 0.12 * Math.abs(w) * sh; om(P.hY, 40); }
        // [hover2] the nose lick, big enough for page size: the tongue sweeps out and up over the nose, the chin lifts into it
        if (u >= tLick && u < tEnd - 0.15) {
          const q = (u - tLick) / LK, l = bump(0, 1, q - Math.floor(q));
          T[P.tongueOut] = LT * l; T[P.tongue] = LC * l; T[P.jaw] = Math.max(T[P.jaw], LJ * l); T[P.hP] -= 0.14 * l; T[P.hY] += 0.06 * t.ls * l;
          om(P.tongueOut, 30);
        }
        if (u > tOpen) c.hoverLook(t); else c.taskLookOn = false;
        return fin(t, T, u > tEnd);
      },
    };
    const LK = 0.34, LT = 1.0, LJ = 0.12, LC = 0.6, SQ = 0.18;   // nose lick: period (s), tongue out, jaw, tongue curl; eye squeeze (s)
    // sneeze jerk profile over s seconds after the sneeze instant: 0.08 s snap, 0.3 s recover
    function sneezeK(s) { return s < -0.02 ? 0 : s < 0.08 ? sstep(-0.02, 0.08, s) : 1 - sstep(0.12, 0.42, s); }

    // ship switch: set a kind true only once it passes its acceptance (HOVER-DESIGN.md §6)
    const READY = { peekaboo: true, scratchEar: false, sniffUp: true, sneeze: true };   // scratchEar: see the header + artifacts/hover2/face/NOTES.md
    const DEV = !!(MK.__tricksDev || MK.__playDev);
    const ALL = { peekaboo, scratchEar, sniffUp, sneeze };
    const kinds = {}, ready = {};
    for (const k of Object.keys(ALL)) if (READY[k] || DEV) { kinds[k] = ALL[k]; ready[k] = true; }
    return { kinds, hooks: { life: lifeHook }, ready };
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
