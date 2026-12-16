// kitten/gait.js — footfall planner with stage-space foot planting (owned by [motion]).
//
// MK.Gait.create() -> planner. Each update the animator passes the body state (root position, yaw,
// velocity, yaw rate) and per-leg NEUTRAL paw positions in root-local space (x lateral, z forward). The
// planner owns where every paw is in STAGE space:
//   * a planted (stance) paw never moves — zero slip by construction (the IK keeps it reachable);
//   * a leg lifts only when its phase crosses the end of stance AND (the body is moving or its paw is off
//     neutral), so starting / stopping / turning in place are all "just stepping";
//   * the landing point is predicted Raibert-style: neutral position at touchdown + v * Tstance / 2,
//     including the body's yaw rate, and re-targeted continuously during swing; it locks at touchdown;
//   * swing paws follow an arc (lift early, reach, set down softly) and report a 0..1 swing progress so the
//     animator can curl the wrist / flex the hock.
// Legs: 0 FL, 1 FR, 2 HL, 3 HR (same order as MK.IK.solveLeg).
// Gaits:
//   walk — lateral sequence LH 0, LF .27, RH .5, RF .77 (+ seeded jitter); duty .72-.60 by speed; 1.4-2.8 Hz;
//          cruise 12.5 cm/s at ~1.9 Hz (M2: stride 6.6 cm)
//   trot — diagonal pairs (LH+RF, RH+LF; hind lands .03 cycle first); duty .46; 3.0-3.5 Hz; ~25 cm/s
// No allocations in update().
(function (MK) {
  'use strict';

  // Kitten-scaled gaits (motion-m1 DESIGN §5.1; ~7-week kitten, BL 13 cm). off indexed by leg: FL, FR, HL, HR.
  // duty: [creep, cruise, brisk] interpolated by speed over [vCreep, vNom, vBrisk]; stanceMax per leg (cm).
  const GAITS = {
    // M2 AN2: longer, lighter stride (6.6 cm at 1.9 Hz at cruise instead of 5 cm at 2.5 Hz); the AN1 shoulder-blade
    // travel provides the fore reach; higher swing apex (fore 1.4, hind 1.2 cm)
    walk: { name: 'walk', off: [0.27, 0.77, 0.0, 0.5], duty: [0.72, 0.65, 0.60], vCreep: 6, vNom: 12.5, vBrisk: 18,
      fMin: 1.3, fNom: 1.9, fMax: 2.6, lift: [1.4, 1.4, 1.2, 1.2], stanceMax: [4.6, 4.6, 5.2, 5.2], jitter: 0.02 },
    // trot: diagonal pairs (HL+FR, HR+FL); the hind of each diagonal lands 0.03 cycle before its fore
    trot: { name: 'trot', off: [0.53, 0.03, 0.0, 0.5], duty: [0.5, 0.46, 0.44], vCreep: 18, vNom: 25, vBrisk: 30,
      fMin: 3.0, fNom: 3.4, fMax: 3.8, lift: [1.1, 1.1, 0.9, 0.9], stanceMax: [3.4, 3.4, 4.2, 4.2], jitter: 0.01 },
  };
  const PAW_Y_DEFAULT = 0.5;
  const ERR_FORE = 0.85, ERR_HIND = 1.6;
  const Z_PLANT_MAX = 0.95;   // cm toward the viewer from the root: the page's bottom edge (motion-m1 review A9b)   // cm from neutral: beyond this a planted paw steps out of turn

  function frac(x) { return x - Math.floor(x); }
  // [roam fix2] the snap change-over: all four paws down, or one paw in the second half of its swing (it lands as it was)
  function snapReady(legs) {
    let n = 0;
    for (let i = 0; i < 4; i++) if (!legs[i].planted) { if (legs[i].u < 0.5 || ++n > 1) return false; }
    return true;
  }
  // swing ease: position from a velocity profile ∝ sin(πu)^0.6 (zero speed at lift-off and touchdown, low peak)
  const EASE = new Float64Array(65);
  (function () { let acc = 0; EASE[0] = 0; for (let k = 1; k <= 64; k++) { const u = (k - 0.5) / 64; acc += Math.pow(Math.sin(Math.PI * u), 0.6); EASE[k] = acc; } for (let k = 1; k <= 64; k++) EASE[k] /= acc; })();
  const LAND_JUMP = 0.35;   // cm per frame (INTEG M4)
  function swingEase(u) { if (u <= 0) return 0; if (u >= 1) return 1; const f = u * 64, k = Math.floor(f); return EASE[k] + (EASE[k + 1] - EASE[k]) * (f - k); }

  /** opts: { pawY (rest knuckle height, from the skeleton), seed } */
  function create(opts) {
    opts = opts || {};
    const pawY = Number.isFinite(opts.pawY) ? opts.pawY : PAW_Y_DEFAULT;
    let rs = ((opts.seed >>> 0) || 0x2545f491) >>> 0;
    const rnd = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296; };
    const v3p = () => { const v = new Float64Array(3); v[1] = pawY; return v; };
    const legs = [];
    for (let i = 0; i < 4; i++) {
      legs.push({
        planted: true, pos: v3p(), from: v3p(), land: v3p(), out: v3p(),
        u: 0,            // swing progress 0..1 (0 when planted)
        swingDur: 0.2, swingT: 0, prevP: 0, err: 0, lift: 0.8, jit: 0, plantT: 1,
      });
    }
    const offB = new Float64Array(4);   // blended offsets (walk <-> trot over ~one stride)
    for (let i = 0; i < 4; i++) offB[i] = GAITS.walk.off[i];
    const g = {
      legs, phase: 0, freq: 2, active: false, weight: 0, gaitName: 'walk', gait: GAITS.walk, duty: 0.65, pawY,
      speed: 0, onStep: null, steps: 0, trotW: 0,
      /** Teleport: plant all paws at their neutral positions. */
      reset(root, yaw, neutral) {
        for (let i = 0; i < 4; i++) {
          const L = legs[i];
          neutralWorld(L.pos, root, yaw, neutral, i, 0, 0);
          L.pos[1] = pawY; L.planted = true; L.u = 0;
          L.out[0] = L.pos[0]; L.out[1] = L.pos[1]; L.out[2] = L.pos[2];
        }
        this.active = false; this.weight = 0;
      },
      /** Re-plant one paw at stage (x, z) (after a hop / posture change moved it without stepping). */
      replant(i, x, z) {
        const L = legs[i];
        if (typeof x !== 'number') { z = x[2]; x = x[0]; }   // legacy: replant(i, [x, y, z])
        L.pos[0] = x; L.pos[1] = pawY; L.pos[2] = z; L.planted = true; L.u = 0;
        L.out[0] = x; L.out[1] = pawY; L.out[2] = z;
      },
      /**
       * body: { x, z, yaw, vx, vz, yawRate, speed (signed along facing, cm/s), gait: 'walk'|'trot', allowStep, quick }
       * neutral: Float64Array(12) root-local neutral paw positions (x,y,z per leg).
       */
      update(dt, body, neutral) {
        const G = GAITS[body.gait] || GAITS.walk;
        if (G !== this.gait) { this.gait = G; this.gaitName = G.name; }
        const spd = Math.abs(body.speed);
        // walk <-> trot: offsets and duty blend over about one stride (no phase jump)
        this.trotW += ((G === GAITS.trot ? 1 : 0) - this.trotW) * Math.min(1, dt * this.freq * 2.5);
        // [roam fix2] opt-in (body.snapGait, page roaming only): with all four paws on the floor the gait goes over at
        // once (no re-phasing while a leg swings: the blended change-over stretched stances and overlapped swings)
        if (body.snapGait && snapReady(legs) && this.trotW !== (G === GAITS.trot ? 1 : 0)) {
          this.trotW = G === GAITS.trot ? 1 : 0;
          for (let i = 0; i < 4; i++) { let d = GAITS.trot.off[i] - GAITS.walk.off[i]; d -= Math.round(d); legs[i].prevP = frac(this.phase - (GAITS.walk.off[i] + d * this.trotW) - legs[i].jit); }
        }
        const tw = this.trotW, Wk = GAITS.walk, Tr = GAITS.trot;
        for (let i = 0; i < 4; i++) {
          let d = Tr.off[i] - Wk.off[i]; d -= Math.round(d);
          offB[i] = Wk.off[i] + d * tw;
        }
        const dutyOf = (Gx) => spd <= Gx.vNom
          ? Gx.duty[0] + (Gx.duty[1] - Gx.duty[0]) * Math.min(1, Math.max(0, (spd - Gx.vCreep) / (Gx.vNom - Gx.vCreep)))
          : Gx.duty[1] + (Gx.duty[2] - Gx.duty[1]) * Math.min(1, (spd - Gx.vNom) / (Gx.vBrisk - Gx.vNom));
        const duty = dutyOf(Wk) + (dutyOf(Tr) - dutyOf(Wk)) * tw;
        this.duty = duty;
        const fMin = Wk.fMin + (Tr.fMin - Wk.fMin) * tw, fNom = Wk.fNom + (Tr.fNom - Wk.fNom) * tw, fMax = Wk.fMax + (Tr.fMax - Wk.fMax) * tw;
        const sK = body.strideK > 1 ? body.strideK : 1;   // [roam fix2] opt-in longer trot stance (the trot home), 1 everywhere else
        const vNom = Wk.vNom + (Tr.vNom - Wk.vNom) * tw, sMax = (Wk.stanceMax[0] + (Tr.stanceMax[0] - Wk.stanceMax[0]) * tw) * sK;
        // stepping frequency rises with speed, and is at least fMin.. while turning/settling; the stance length
        // (v·duty/f) never exceeds the fore leg's stanceMax
        const turning = Math.min(1, Math.abs(body.yawRate) / 1.2);
        const want = body.quick ? 2.6 : Math.min(fMax, Math.max(fMin + (fNom - fMin) * turning, spd * duty / (sMax * 0.95), fMin + (fNom - fMin) * Math.min(1.6, spd / vNom)));
        this.freq += (want - this.freq) * Math.min(1, dt * 6);
        // error of every planted paw relative to where neutral is now
        let maxErr = 0, swinging = 0;
        for (let i = 0; i < 4; i++) {
          const L = legs[i];
          neutralWorld(tmp, body, body.yaw, neutral, i, 0, 0);
          const ex = L.pos[0] - tmp[0], ez = L.pos[2] - tmp[2]; L.err = Math.sqrt(ex * ex + ez * ez);
          if (!L.planted) swinging++;
          else if (L.err > maxErr) maxErr = L.err;
        }
        const moving = spd > 0.5 || Math.abs(body.yawRate) > 0.12;
        const eOn = body.precise ? 0.05 : body.quick ? 0.12 : 0.45, eOff = body.precise ? 0.03 : body.quick ? 0.08 : 0.35;   // precise: the sit's gathering steps (G4)
        if (body.allowStep && (moving || maxErr > eOn) && !this.active) {
          // starting from rest: the first step begins now (no glide on planted paws while the cycle winds up) — the
          // fore leg on the side that lags most, else the left fore
          let k = 0, e = -1;
          for (let i = 0; i < 2; i++) if (legs[i].err > e) { e = legs[i].err; k = i; }
          this.phase = frac(offB[k] + legs[k].jit + this.duty - 0.004);
          for (let i = 0; i < 4; i++) legs[i].prevP = frac(this.phase - offB[i] - legs[i].jit);
        }
        if (body.allowStep && (moving || maxErr > eOn)) this.active = true;
        else if (!body.allowStep || (swinging === 0 && maxErr < eOff && !moving)) {
          if (swinging === 0) this.active = false;
        }
        this.weight += ((this.active ? 1 : 0) - this.weight) * Math.min(1, dt * (this.active ? 5 : 3));
        if (this.active) this.phase = frac(this.phase + this.freq * dt);
        const cycle = 1 / this.freq;
        const tStance = duty * cycle;
        for (let i = 0; i < 4; i++) {
          const L = legs[i];
          const p = frac(this.phase - offB[i] - L.jit);
          if (this.active && L.planted && body.allowStep) {
            // lift when the phase crosses into swing — or early, when a turn has carried the body so far over a
            // planted paw that it is near the edge of its reach (event-driven stepping keeps tight turns slip-free)
            const crossed = L.prevP < duty && p >= duty && p - L.prevP < 0.5;
            const pair = legs[i ^ 1];
            // out-of-turn threshold grows with the stance length (M2: a long cruise stride is not an emergency)
            const sHalf = 0.5 * spd * duty / this.freq;
            const urgent = L.err > Math.max(i < 2 ? ERR_FORE : ERR_HIND, sHalf + (i < 2 ? 0.45 : 0.9)) * (body.quick ? 0.7 : 1) && pair.planted && swinging < 2 && L.plantT > 0.06;
            // emergency: a paw so far out that the leg is at the end of its reach steps NOW, whatever the others do
            // (M2: otherwise the reach guard drops the whole body up to 2 cm)
            const stuck = moving && L.plantT > 0.1 && L.err > sHalf + (i < 2 ? 1.3 : 1.8);
            if ((crossed && (moving || L.err > (body.precise ? 0.04 : body.quick ? 0.08 : 0.25))) || urgent || stuck) {
              if ((urgent || stuck) && !crossed) swinging++;
              L.planted = false; L.swingT = 0; L.landN = 0; L.swingDur = Math.min((1 - duty) * cycle, urgent && !crossed ? 0.16 : 1);
              L.lift = (Wk.lift[i] + (Tr.lift[i] - Wk.lift[i]) * tw) * Math.min(1, 0.35 + spd / 14 + L.err * 0.3) * (1 - 0.3 * turning);   // full apex at cruise, lower steps when turning on the spot
              L.from[0] = L.pos[0]; L.from[1] = L.pos[1]; L.from[2] = L.pos[2];
              // a long catch-up step (tight turns) gets a longer swing: the paw never moves faster than ~0.6 cm/frame
              neutralWorld(tmp, body, body.yaw + body.yawRate * L.swingDur, neutral, i, body.vx * L.swingDur, body.vz * L.swingDur);
              const sd = Math.hypot(tmp[0] - L.pos[0], tmp[2] - L.pos[2]);
              // M2: only catch-up steps (out of turn, or while turning) get the longer swing; a regular step keeps the
              // cycle's swing time, otherwise swings overlap and the walk loses its 2-3 paw support
              // M2: only catch-up steps (out of turn, or while turning) get the longer swing; a regular step keeps the
              // cycle's swing time, otherwise swings overlap and the walk loses its 2-3 paw support
              if ((urgent && !crossed) || turning > 0.3 || body.quick) L.swingDur = Math.max(L.swingDur, (body.quick ? 0.11 : 0.08) + sd * 0.055);
              else L.swingDur = Math.max(L.swingDur, Math.min(0.08 + sd * 0.055, 0.15));
              L.jit = (rnd() * 2 - 1) * (i < 2 ? G.jitter : G.jitter * 0.5);
            }
          }
          L.prevP = frac(this.phase - offB[i] - L.jit);
          if (L.planted) L.plantT += dt;
          if (!L.planted) {
            L.swingT += dt;
            const remain = Math.max(0, L.swingDur - L.swingT);
            // Raibert landing point: neutral at touchdown + half the stance travel
            // (the half-stance lead is capped so the landing stays inside IK reach)
            let hx = body.vx * tStance * 0.5, hz = body.vz * tStance * 0.5;
            const hl = Math.sqrt(hx * hx + hz * hz), cap = (Wk.stanceMax[i] + (Tr.stanceMax[i] - Wk.stanceMax[i]) * tw) * 0.5 * sK;
            if (hl > cap) { hx *= cap / hl; hz *= cap / hl; }
            const lx0 = L.land[0], lz0 = L.land[2];
            neutralWorld(L.land, body, body.yaw + body.yawRate * (remain + tStance * 0.5), neutral, i,
              body.vx * remain + hx, body.vz * remain + hz);
            // INTEG M4: the landing spot extrapolates the yaw rate, which the core reach limiter can cut in one frame
            // (a fast pivot, e.g. the hunt's walk home): never let the spot jump more than LAND_JUMP cm in a frame, or the
            // late swing paw teleports with it (2-3.5 cm toe pops). Normal walking moves it far less, so it is untouched.
            if (L.landN++ > 0 && body.smoothLand) {   // (opt-in per frame: M2 kinds stay bit-identical)
              const jx = L.land[0] - lx0, jz = L.land[2] - lz0, jl = Math.sqrt(jx * jx + jz * jz);
              if (jl > LAND_JUMP) { const k = LAND_JUMP / jl; L.land[0] = lx0 + jx * k; L.land[2] = lz0 + jz * k; }
            }
            const u = Math.min(1, L.swingT / L.swingDur);
            L.u = u;
            // horizontal: ease (fast mid-swing), vertical: early lift (peak ~40 % of swing), soft set-down
            const s = swingEase(u);   // M2: flatter speed profile (peak 1.3x the mean instead of smoothstep's 1.5x)
            L.pos[0] = L.from[0] + (L.land[0] - L.from[0]) * s;
            L.pos[2] = L.from[2] + (L.land[2] - L.from[2]) * s;
            // early lift (apex ~35 % of swing) with a finite lift-off speed (M2: was u^0.75, an infinite slope at lift-off)
            const hShape = Math.sin(Math.PI * u * (1.6 - 0.6 * u));
            L.pos[1] = pawY + L.lift * hShape;
            if (u >= 1) {
              L.planted = true; L.u = 0; L.plantT = 0;
              L.pos[0] = L.land[0]; L.pos[1] = pawY; L.pos[2] = L.land[2];
              this.steps++;
              if (this.onStep) this.onStep(i);
            }
          }
          L.out[0] = L.pos[0]; L.out[1] = L.pos[1]; L.out[2] = L.pos[2];
        }
        this.speed = spd;
      },
      /** Local phase 0..1 of a leg in the current gait. */
      legPhase(i) { return frac(this.phase - offB[i] - legs[i].jit); },
      GAITS,
    };
    g.gaitObj = GAITS.walk;
    return g;
  }

  const tmp = new Float64Array(3);
  /** Neutral paw i in stage space for a root at (x,z) with yaw, plus an offset (y = the neutral's y). */
  function neutralWorld(out, root, yaw, neutral, i, ox, oz) {
    const lx = neutral[3 * i], lz = neutral[3 * i + 2];
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // root-local (x lateral = kitten's left, z forward) -> stage: rotate by yaw about +Y
    out[0] = root.x + c * lx + s * lz + ox;
    out[1] = neutral[3 * i + 1];
    out[2] = root.z - s * lx + c * lz + oz;
    // never a paw spot in front of the stage plane (it would project below the page bottom; review A9b). [roam] The
    // plane is the home line z = 0 (absolute): identical while the root sits on it (every non-roaming path keeps
    // root.z = 0), and a kitten walking toward the viewer up the page plants its fore paws ahead as at any heading.
    if (out[2] > Z_PLANT_MAX) out[2] = Z_PLANT_MAX;
    return out;
  }

  MK.Gait = { create, GAITS, PAW_Y: PAW_Y_DEFAULT };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
