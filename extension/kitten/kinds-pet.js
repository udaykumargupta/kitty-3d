// kitten/kinds-pet.js — MK.AnimPacks.pet: animation pack (A-PET; pet hook, purr breathing, knead). Contract: SPEC §3.3 "Animation packs" and the
// ctx / hook table at the top of kitten/animator.js. Assigns only at load (SPEC §1.3); the factory runs once per
// Animator.create(c) and must allocate its scratch there, never per frame.
//
// Being stroked (M3 brief §3.7). The pack replaces the core pet block (hooks.petReplace) and layers, on top of whatever
// posture is held:
//   P1 lean 0-0.4 s: the neck reaches 0.4-0.6 cm toward the hand; crown strokes lift the chin, cheek strokes roll the
//      head toward the hand; lids 0 -> 0.45 over 0.5 s.
//   P2 rub-follow: head yaw = 0.30 rad x (hand x - head x) / 3 cm, clamped +-14 deg; head roll 0.5 x yaw; body roll 30 %.
//   P3 at the purr (core event, 0.35 s): ears relax (out +0.25, back +0.15, never flat), whiskers back, pupils 0.42.
//   P4 cheek bunts (first ~1.2 s, then every 2.0-3.5 s): 0.25 s in / 0.2 hold / 0.4 out, roll 15, yaw 12 deg into the hand.
//   P5 slow blinks (first ~1.8 s, then every 3-5 s): lids 0.45 -> 1 in 0.35 s, hold 0.4, reopen 0.5, 3 deg head dip.
//   P6 tail: sitting, the wrapped tip curls +-15 deg at 0.3 Hz; standing, tail up (tLift 1.25) with a 9-11 Hz quiver
//      of the tip in bursts of 0.6-1.0 s every 2-3 s (replaces the core 4.9 Hz wag).
//   P7 standing back strokes: head turns back (<= 25 deg), withers up, pelvis up as the hand passes the hips.
//      Knead after 4 s of continuous petting from the sit or loaf: 1.1 cm paw lifts (target 1.4: the toes trail the
//      wrist) at 1.5 Hz per paw, bursts 3-6 s,
//      rests 1-3 s.  P8 at >= 45 s: one 0.8 s chest lick; purr level 0.7.
//   P9 stop: everything eases back (head 0.5 s, ears 0.4 s, lids 0.6 s); a last slow blink ~1 s after the hand stops.
//   Asleep: purr, ears and tail only (no lean, follow, bunt or blink). Reduced motion: lids, ears and purr only.
// Breath precedence (frozen, brief §1.1): while c.purring this pack owns c.breathRate / c.breathAmp (purr breathing:
// inhale 0.58 s, exhale 0.78 s, a 1.36 s cycle, awake and asleep); it hands them back (null / 1) when the purr stops.
(function (MK) {
  'use strict';
  (MK.AnimPacks || (MK.AnimPacks = {})).pet = function (c) {
    const P = c.P, D = c.D, PI = Math.PI, I = c.I, W = c.W, T0 = c.PDEF, omg = c.omg, life = c.life, R = c.R;
    const PET_LU = MK.__petLU !== undefined ? +MK.__petLU : 0.86, PET_LL = MK.__petLL !== undefined ? +MK.__petLL : 0.55;   // M4 fix pass: rubbing lids
    const clamp = c.clamp, sstep = c.sstep, rand = c.rand;
    const LEGW = c.LEGW, LEGX = c.LEGX, LEGY = c.LEGY, LEGZ = c.LEGZ, LEGM = c.LEGM, LEGD = c.LEGD, SIT = c.SIT, RS = c.RS;
    const OM = (p) => T0[p][2] * (c.reduced ? 0.8 : 1);   // a param's default spring rate (what restoreOmega sets)
    // timing constants (brief §3.7)
    const INHALE = 0.58, EXHALE = 0.78;
    const RATE_IN = 60 * 0.5 / INHALE, RATE_OUT = 60 * 0.5 / EXHALE;   // breaths/min that make each half last as long
    const YAW_K = 0.30 / 3, YAW_MAX = 14 * D, BACK_MAX = 25 * D;
    const BUNT_IN = 0.25, BUNT_HOLD = 0.2, BUNT_OUT = 0.4, BUNT_LEN = BUNT_IN + BUNT_HOLD + BUNT_OUT;
    const BL_IN = 0.35, BL_HOLD = 0.4, BL_OUT = 0.5, BL_LEN = BL_IN + BL_HOLD + BL_OUT;
    const KNEAD_AT = 4, KNEAD_HZ = 1.5, KNEAD_LIFT = 1.55, LICK_AT = 45, LICK_LEN = 0.8;
    c.purrOffDelay = 0.65;

    // state (all scalars; scratch vectors allocated here, once)
    const hb = new Float64Array(3), hh = new Float64Array(3), pv = new Float64Array(3);
    let fol = 0, prevPetTime = 0, active = false, sessT = 0, eng = 0, purrE = 0, lidE = 0, asleepE = 0, standE = 0;
    let yawF = 0, side = 1, buntT = -1, nextBunt = 1.2, buntSide = 1, blinkT = -1, nextBlink = 1.8, finalBlinkAt = -1;
    let quivT = -1, quivLen = 0.8, quivHz = 10, nextQuiv = 0.5, quivPh = 0, kneadOn = false, kneadT = 0, kneadLen = 0, kneadPh = 0, kneadAmt = 0;
    let lickT = -1, lickDone = false, kneadStarted = false, ownBreath = false, ownOmega = false, ownTipOm = false, stopT = 99, purrLevel = 0;
    let bunts = 0, blinks = 0, kneads = 0, quivers = 0, lean = 0, licks = 0, followYaw = 0;

    function resetSession() {
      sessT = 0; buntT = -1; nextBunt = 1.2; blinkT = -1; nextBlink = 1.8; quivT = -1; nextQuiv = 0.5;
      kneadOn = false; kneadStarted = false; kneadT = 0; lickT = -1; lickDone = false; yawF = 0;
    }
    function boostOmega(on) {
      if (on) { omg[P.hY] = Math.max(omg[P.hY], 14); omg[P.hR] = Math.max(omg[P.hR], 14); ownOmega = true; }
      else if (ownOmega) { omg[P.hY] = OM(P.hY); omg[P.hR] = OM(P.hR); ownOmega = false; }
    }

    function pet(dt, T, level, hand, purring, tk) {
      const pt = c.petTime, carried = R.carried || R.air;
      const wasActive = active;
      active = pt > prevPetTime && !carried; prevPetTime = pt;
      if (wasActive && !active) { stopT = 0; finalBlinkAt = lidE > 0.3 && !c.reduced ? 1.0 : -1; }
      stopT += dt;
      const asleep = c.asleep || c.posture === 'sleep';
      const posture = c.posture;
      const calm = !tk || tk.kind === 'sit' || tk.kind === 'loaf' || tk.kind === 'stand';
      const awake = !asleep && calm && !carried;
      const red = c.reduced;
      // envelopes (linear ramps, eased where they are used)
      // (an interrupting kind - wander, pickup - takes the lean out in 0.25 s, before its stand-up starts at ~0.37 s)
      eng = clamp(eng + (active && awake && !red ? dt / 0.4 : -dt / (tk && !calm ? 0.25 : 0.5)), 0, 1);
      lidE = clamp(lidE + (active && !asleep && !carried ? dt / 0.5 : -dt / 0.6), 0, 1);
      purrE = clamp(purrE + (purring && !carried ? dt / 0.4 : -dt / 0.4), 0, 1);
      asleepE = clamp(asleepE + (asleep ? dt / 0.5 : -dt / 0.5), 0, 1);
      // the body-follow lean has its own faster envelope: gone within 0.25 s of an interrupt, before a stand-up starts
      fol = clamp(fol + (active && awake && !red && !tk && posture === 'sit' ? dt / 0.4 : -dt / 0.25), 0, 1);
      standE = clamp(standE + (posture === 'stand' && !tk ? dt / 0.4 : -dt / 0.4), 0, 1);
      if (active) sessT += dt;
      else if (eng <= 0 && purrE <= 0 && !purring) resetSession();
      // purr breathing (frozen precedence: this pack owns breathRate/breathAmp while purring)
      if (purring) {
        const b = life.breath, h = Math.floor(b / PI), inh = (h & 1) === 0;
        let r = inh ? RATE_IN : RATE_OUT;
        if (Math.floor((b + dt * (r / 60) * 2 * PI) / PI) !== h) r = inh ? RATE_OUT : RATE_IN;   // the next half's rate, so 'breath'.dur is right
        c.breathRate = r; c.breathAmp = 1; ownBreath = true;
      } else if (ownBreath) { c.breathRate = null; c.breathAmp = 1; ownBreath = false; }
      purrLevel = purring ? (sessT >= LICK_AT ? 0.7 : 1) : 0;

      const e = sstep(0, 1, eng), pe = sstep(0, 1, purrE), le = sstep(0, 1, lidE);
      // P3 + lids (also reduced; asleep only the ears relax)
      if (pe > 0) {
        // M4 (judges): awake, the ears stay up and forward into the hand (out -0.06, back -0.04: content, not
        // splayed); asleep they relax out/back as before
        T[P.earOut] += (0.25 * asleepE - 0.06 * (1 - asleepE)) * pe; T[P.earBack] += (0.075 * asleepE - 0.04 * (1 - asleepE)) * pe;
        if (!asleep) { T[P.whisk] += (-0.2 - T[P.whisk]) * pe; T[P.pupil] += (0.42 - T[P.pupil]) * pe; }
      }
      // M4 (judges): a happy squint, not a flat half lid: upper lid 0.62, lower lid up 0.42 (the cheeks push up)
      // M4 fix pass (both judges: the 0.62 slit read smug at page size): soft, nearly closed crescents while rubbing
      if (le > 0 && !asleep) { T[P.lidU] = Math.max(T[P.lidU], PET_LU * le); T[P.lidL] = Math.max(T[P.lidL], PET_LL * le); }
      if (carried) {
        boostOmega(false); tipOmega(false); kneadOn = false;
        // a pickup mid-knead: fade the paw presses out fast instead of dropping their IK weight in one frame
        kneadAmt = clamp(kneadAmt - dt / 0.2, 0, 1); if (kneadAmt > 0) knead(T, dt, sstep(0, 1, kneadAmt));
        return;
      }

      // ----- awake engagement: lean, follow, bunts, blinks (not reduced, not asleep)
      boostOmega(e > 0.01);
      lean = 0; followYaw = 0;
      if (e > 0) {
        // hand relative to the head, body frame
        c.headPointBody(hb, 0, 0, 0);
        let dx = 0, dy = 1.2, dz = 0, part = 'head';
        if (hand) {
          c.toBody(hh, hand.x, hand.z); hh[1] = hand.y - R.y;
          dx = hh[0] - hb[0]; dy = hh[1] - hb[1]; dz = hh[2] - hb[2]; part = hand.part;
        }
        if (Math.abs(dx) > 0.3) side = dx > 0 ? 1 : -1;
        const onHead = part === 'head' ? 1 : 0;
        // P2 rub-follow (head strokes) / P7 look back (back strokes while standing)
        let yT = clamp(YAW_K * dx, -YAW_MAX, YAW_MAX) * onHead;
        if (part === 'back') yT = side * BACK_MAX * clamp(-dz / 4, 0, 1);   // looks back over the shoulder at the hand
        yawF = yT;   // the head's own spring (omega 14 while petted) gives the ~0.1 s follow lag
        followYaw = yT;
        // P1 lean: crown strokes lift the chin, cheek strokes roll the head toward the hand; the neck reaches up/forward
        const crown = onHead * clamp((dy - 0.6) / 1.2, 0, 1), cheek = onHead * clamp((Math.abs(dx) - 0.8) / 1.2, 0, 1);
        lean = e * onHead;
        // (sit-measured: hipY +0.38 / e1 +0.15 / eN -0.24 lifts the head ~0.4 cm, haunches ~0.25; more hipY does not add reach; eN down adds forward reach)
        const fwd = clamp(dz / 2, 0, 1);
        T[P.e1] += 0.15 * lean; T[P.eN] -= (0.24 + 0.15 * fwd) * lean; T[P.hipY] += 0.6 * lean;
        // M4 (judges): the body follows the head into the hand (pelvis 0.4 cm forward, chest tips 10 deg) -> lean 0.45-0.5 cm
        const lf = sstep(0, 1, fol) * onHead; T[P.hipZ] += 0.4 * lf; T[P.eC] -= 10 * D * lf;
        T[P.hP] -= (8 * D * crown + 3 * D) * lean;   // the chin rises into the hand (M4 fix pass: less, so the eyes don't look down the nose)
        let yAdd = yawF;
        T[P.hR] += (0.5 * yawF + 8 * D * cheek * side) * e; T[P.roll] += 0.3 * (0.5 * yawF) * e;
        // P4 bunts (head strokes only)
        if (onHead && sessT >= nextBunt && buntT < 0 && lickT < 0) { buntT = 0; buntSide = side; bunts++; nextBunt = sessT + 2.0 + 1.5 * rand(); }
        if (buntT >= 0) {
          buntT += dt;
          const u = buntT < BUNT_IN ? sstep(0, BUNT_IN, buntT) : buntT < BUNT_IN + BUNT_HOLD ? 1 : 1 - sstep(BUNT_IN + BUNT_HOLD, BUNT_LEN, buntT);
          T[P.hR] += buntSide * 15 * D * u * e; yAdd += buntSide * 12 * D * u; T[P.eN] -= 0.12 * u * e; T[P.e1] += 0.06 * u * e; T[P.hP] -= 4 * D * u * e;
          T[P.roll] += buntSide * 0.05 * u * e; T[P.earBack] += 0.12 * u;
          if (buntT >= BUNT_LEN) { buntT = -1; nextBunt = Math.max(nextBunt, sessT + 0.3); }
        }
        // the follow and the bunt share one yaw budget (|head yaw| <= 14 deg incl. the idle micro-motion)
        const yLim = part === 'back' ? BACK_MAX : YAW_MAX - 1.5 * D;
        T[P.hY] += clamp(yAdd, -yLim, yLim) * e;
        // P7 standing back strokes: withers and rump rise under the hand ("elevator bottom")
        if (part === 'back' && standE > 0) {
          const s = sstep(0, 1, standE) * e;
          const hip = clamp(1 - Math.abs(hh[2] + 4.5) / 3, 0, 1);   // the hand near the hips (body z ~ -4.5 cm)
          T[P.hipY] += 0.6 * hip * s; T[P.eP] -= 4 * D * hip * s; T[P.scapLift] += 0.4 * s; T[P.tLift] = Math.max(T[P.tLift], 1.25 * s);
        }
      }
      // P5 slow blinks (awake, not reduced) + the final one after the hand stops
      if (!red && !asleep && (e > 0.5 || finalBlinkAt >= 0)) {
        if (blinkT < 0 && active && e > 0.5 && sessT >= nextBlink && lickT < 0) { blinkT = 0; blinks++; nextBlink = sessT + 3 + 2 * rand(); }
        if (blinkT < 0 && finalBlinkAt >= 0 && stopT >= finalBlinkAt) { blinkT = 0; blinks++; finalBlinkAt = -1; }
      }
      if (blinkT >= 0) {
        blinkT += dt;
        const u = blinkT < BL_IN ? sstep(0, BL_IN, blinkT) : blinkT < BL_IN + BL_HOLD ? 1 : 1 - sstep(BL_IN + BL_HOLD, BL_LEN, blinkT);
        if (!asleep) { T[P.lidU] = Math.max(T[P.lidU], PET_LU + (1 - PET_LU) * u); T[P.lidL] = Math.max(T[P.lidL], PET_LL + 0.05 * u); T[P.hP] += 3 * D * u; }
        if (blinkT >= BL_LEN) blinkT = -1;
      }
      if (red) { tipOmega(false); return; }

      // ----- P6 tail (awake or asleep, while purring)
      if (pe > 0) {
        if (standE > 0.05 && !asleep) {
          const s = sstep(0, 1, standE) * pe;
          T[P.tLift] = Math.max(T[P.tLift], 1.25 * s);
          if (quivT < 0 && sessT >= nextQuiv) { quivT = 0; quivLen = 0.6 + 0.4 * rand(); quivHz = 9.3 + 1.4 * rand(); quivers++; }
          if (quivT >= 0) {
            quivT += dt; quivPh += dt * quivHz * 2 * PI;
            const k = sstep(0, 0.12, quivT) * (1 - sstep(quivLen - 0.15, quivLen, quivT)) * s;
            T[P.tTip] += 2.6 * Math.sin(quivPh) * k;
            tipOmega(true);
            if (quivT >= quivLen) { quivT = -1; nextQuiv = sessT + 2.0 + rand() - quivLen; }
          } else tipOmega(false);
        } else {
          tipOmega(false);
          // sitting / loafing / asleep: the wrapped tail's tip curls slowly
          T[P.tTip] += 0.125 * Math.sin(sessT * 0.3 * 2 * PI) * pe;
        }
      } else tipOmega(false);

      // ----- P7 knead (sit or loaf, calm, after 4 s of continuous petting) and P8 chest lick (once, at >= 45 s)
      const canKnead = awake && pe > 0.5 && (posture === 'sit' || posture === 'loaf');
      if (canKnead && !lickDone && pt >= LICK_AT && lickT < 0 && buntT < 0 && blinkT < 0) { lickT = 0; kneadOn = false; licks++; }
      if (lickT >= 0) {
        lickT += dt;
        const u = sstep(0, 0.2, lickT) * (1 - sstep(LICK_LEN - 0.2, LICK_LEN, lickT)) * e;
        const l = Math.max(0, Math.sin(lickT / LICK_LEN * 2 * PI * 2));
        T[P.hP] += 0.55 * u + 0.08 * l * u; T[P.eN] -= 14 * D * u; T[P.jaw] = Math.max(T[P.jaw], (0.06 + 0.08 * l) * u);
        T[P.tongueOut] = Math.max(T[P.tongueOut], 0.5 * l * u); T[P.lidU] = Math.max(T[P.lidU], 0.6 * u);
        if (lickT >= LICK_LEN) { lickT = -1; lickDone = true; }
      }
      if (canKnead && lickT < 0 && pt >= KNEAD_AT) {
        kneadT += dt;
        if (!kneadStarted) { kneadStarted = true; kneadOn = true; kneadT = 0; kneadLen = 3 + 3 * rand(); kneads++; }
        else if (kneadT >= kneadLen) { kneadOn = !kneadOn; kneadT = 0; kneadLen = kneadOn ? 3 + 3 * rand() : 1 + 2 * rand(); if (kneadOn) kneads++; }
      } else { kneadOn = false; if (!canKnead) { kneadStarted = false; kneadT = 0; } }
      kneadAmt = clamp(kneadAmt + (kneadOn ? dt / 0.3 : -dt / 0.35), 0, 1);
      if (kneadAmt > 0) knead(T, dt, sstep(0, 1, kneadAmt));
    }
    function tipOmega(on) {
      if (on) { omg[P.tTip] = 260; ownTipOm = true; }
      else if (ownTipOm) { omg[P.tTip] = OM(P.tTip); ownTipOm = false; }
    }
    // alternating fore-paw presses from the sit's paw spots: 1.1 cm lifts at 1.5 Hz per paw, toes spread on the push,
    // the chest rocks onto the pressing paw
    function knead(T, dt, amt) {
      kneadPh += dt * KNEAD_HZ * 2 * PI;
      for (let i = 0; i < 2; i++) {
        const lift = Math.max(0, Math.sin(kneadPh + i * PI));
        T[LEGW[i]] = Math.max(T[LEGW[i]], amt);
        T[LEGX[i]] = (i ? -1 : 1) * (Math.abs(SIT.fk[0]) + 0.1 * lift); T[LEGY[i]] = RS.pawY + KNEAD_LIFT * lift;
        T[LEGZ[i]] = SIT.fk[2] + 0.3 + 0.15 * lift; T[LEGM[i]] = SIT.metaF - 0.9 * lift; T[LEGD[i]] = 0;
      }
      T[P.chestRoll] += 0.05 * Math.sin(kneadPh) * amt; T[P.eC] += 2.5 * D * amt;
      T[P.spread] = Math.max(T[P.spread], 0.4 * amt + 0.4 * amt * Math.max(0, -Math.cos(2 * kneadPh)));
    }
    // end of lifeStep: while engaged, take the cursor-gaze out of the head (the hand IS the cursor; the eyes keep it)
    function lifeHook(dt, T) {
      const e = sstep(0, 1, eng);
      if (e > 0) { T[P.hY] -= life.gazeY * e; T[P.hP] -= life.gazeP * e; }
    }
    c.debug('pet', () => ({ lean: +lean.toFixed(3), bunts, blinks, kneads, quivers, licks, eng: +eng.toFixed(3), purrLevel, followYaw: +followYaw.toFixed(4), kneading: kneadOn, kneadAmt: +kneadAmt.toFixed(3), active, layer: +Math.max(eng, lidE, purrE, kneadAmt, blinkT >= 0 ? 1 : 0, buntT >= 0 ? 1 : 0, lickT >= 0 ? 1 : 0).toFixed(3) }));
    return { kinds: {}, hooks: { pet, life: lifeHook, petReplace: true }, ready: {} };
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
