// kitten/kinds-tricks-paws.js — MK.AnimPacks.tricksPaws: hover-trick animation pack (front-paw tricks from the sit). Contract: SPEC §3.3 "Animation packs" and
// the ctx / hook table at the top of kitten/animator.js; design: artifacts/hover/HOVER-DESIGN.md (+ design/packs.json).
// Assigns only at load; the factory runs once per Animator.create(c) and must allocate its scratch there, never per frame.
// Kinds (each: from the sit at its start spot, facing the viewer → the gesture → back in that sit, facing the viewer):
//   wave       lively, family paw, 2.4-3.6 s: weight onto the far fore paw, the near paw (cursor side) curls up and out to a
//              high "hi" BESIDE the head (arm out-up, paw ~3.4 cm out from the midline at about eye level -1.3 cm: the
//              rig's arm reach caps the height), windshield wags from the wrist, 30 % of takes swap paws; the paw sets down
//              on its sit spot with a small press; half of the takes end with a happy squint blink [hover2]
//   screenTap  lively, family paw, 2.6-3.2 s [hover2 rescue, READY false]: lean in (chest forward 1.4 cm), the cursor-side
//              paw rises in an arc to a hover point beside the cheek (3 cm out, 4.3 cm ahead), 2-3 pats (lift, forward-
//              and-down strike, hold, recoil; the head bobs, half-turns to the paw, the tilt swaps), the last pat slides
//              down the glass, happy blink. NOT SHIPPED: at page size it reads as pawing at something beside the cheek,
//              not at the glass, and its stills share wave's raised-paw-at-the-cheek silhouette (artifacts/hover2/paws/
//              NOTES.md, film/distinct-paw-4.png); a two-paw variant hid under the chin on the page camera
//   headRub    calm, family soft, 2.4-3.8 s: closed happy crescents (c.happyFace), chin up, ears relaxed forward, head turned
//              to the cursor side, 2-3 bunting passes (cheek → crown → neck) rolling and sliding sideways into an invisible
//              hand, the body follows; the eyes open on the viewer before the sit [hover2]
//   sitPretty  calm, family soft, 2.6-4 s [READY false]: sits tall with the fore paws together, the tail sweeps round
//              (c.sitWrap, POLISH-DESIGN §B1, guarded), a happy slow blink at the viewer, the tail unwraps, chest settles.
//              NOT SHIPPED: the rig's tail is ~40 % too short to wrap round the fore paws (artifacts/hover2/rig/NOTES.md
//              21:25); without that beat it is slowBlink + a taller sit
// [hover2] every kind: flags.wrapFast (c.wrapUp → no new beat, back in the sit <= 0.9 s); content moments use c.happyFace.
// Registration rule (keeps 2.1.1 byte-identical): only READY kinds are handed to the animator, so a not-ready name stays
// unknown to request() (resolves 'interrupted' at once, never cuts the running task). Lab/dev (MK.__tricksDev or
// MK.__playDev set before Animator.create): every kind is registered and reported ready, so the tools can run it.
// Per-gesture randomness only from t.r (c.hoverInit seeds it from o.seed). No allocation per frame.
// anim.debug.tricksPaws → { kind, phase, t } (the running kind of this pack; one object, updated in place)
(function (MK) {
  'use strict';
  (MK.AnimPacks || (MK.AnimPacks = {})).tricksPaws = function (c) {
    const P = c.P, D = c.D, PI = c.PI, R = c.R, omg = c.omg, SIT = c.SIT, RS = c.RS, life = c.life;
    const LEGW = c.LEGW, LEGX = c.LEGX, LEGY = c.LEGY, LEGZ = c.LEGZ, LEGM = c.LEGM, LEGD = c.LEGD;
    const sstep = c.sstep, env = c.env, bump = c.bump, clamp = c.clamp;
    const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const dbg = { kind: '', phase: '', t: 0 };
    c.debug('tricksPaws', () => dbg);
    const cue = { kind: '', cue: '' };
    function hoverCue(kind, what) { cue.kind = kind; cue.cue = what; c.emit('hoverCue', cue); }
    // lab tuning (MK.__pawsTune, read once at create; never set in the extension)
    const TU = { wy: 10.2, wz: 1.6, wx: 6.5, wa: 2.5, wm: 0.9, wlag: 1.3, rise: 1.5, cr: 2.5, hr: 1, sc: 0.9, nd: 5, lean: 0, hb: 0.8, wd: 0.9 };
    if (MK.__pawsTune) for (const k of Object.keys(MK.__pawsTune)) if (k in TU) TU[k] = +MK.__pawsTune[k];
    const FX = Math.abs(SIT.fk[0]), FZ = SIT.fk[2], PY = RS.pawY;

    // which fore paw is on the cursor side: facing the viewer the kitten's left paw (leg 0) is on stage +x
    function cursorLeg(t) {
      const lk = t.o.look;
      const lx = lk && lk.length >= 1 ? num(lk[0], R.x + 5) : num(t.o.x, R.x + (t.r() < 0.5 ? 5 : -5));
      return lx >= R.x ? 0 : 1;
    }
    function setPh(t, ph) { if (t.ph !== ph) { t.ph = ph; dbg.phase = ph; } }
    // [hover2] wrap-up (POLISH-DESIGN §0 rule 2 / §B4): true once, on the first frame c.wrapUp is seen (no allocation)
    function wrapNow(t) { if (t.wr || !c.wrapUp) return false; t.wr = 1; return true; }

    // ------------------------------------------------------------------ wave
    // Paw program per leg i: lift a→b (wrist curls first, the paw rises past the chest), waves b→e, lower e→f.
    // k(i) = the raise, wv(i) = the wave envelope. Body: sits a touch taller while a paw is up (shoulder blade up), the
    // weight is already on the other fore paw 0.15 s before the lift; head tilts toward the waving side.
    function waveInit(t) {
      c.hoverInit(t);
      t.leg = cursorLeg(t);
      if (t.r() < 0.15) t.leg = 1 - t.leg;   // sometimes the other paw
      t.f = 2.25 + 0.5 * t.r();
      t.sw = t.r() < 0.3 ? 1 : 0;
      t.n1 = t.sw ? 2 : (t.r() < 0.5 ? 2 : 3);
      t.n2 = t.r() < 0.5 ? 1 : 2;
      if (t.sw) { t.f = Math.max(t.f, 2.5); t.n2 = 1; }   // a swap take (2 waves, swap, 1 wave) stays within 3.6 s
      // times (u = s after the 0.3 s lead)
      t.a0 = 0.22; t.a1 = t.a0 + 0.42; t.a2 = t.a1 + t.n1 / t.f; t.a3 = t.a2 + 0.48;
      if (t.sw) { t.a3 = t.a2 + 0.4; t.b0 = t.a3 - 0.08; t.b1 = t.b0 + 0.35;   // (the second paw lifts only as the first lands: weight across first)
        t.b2 = t.b1 + t.n2 / t.f; t.b3 = t.b2 + 0.42; } else { t.b0 = t.b1 = t.b2 = t.b3 = 99; }
      t.end = (t.sw ? t.b3 : t.a3) + 0.32;
      t.blink = t.r() < 0.5 ? 1 : 0; t.cued = 0;
      dbg.kind = 'wave'; dbg.t = 0; setPh(t, 'lead');
    }
    function wavePaw(T, i, u, a0, a1, a2, a3, f) {
      const sg = i === 0 ? 1 : -1;
      const w = sstep(a0, a0 + 0.12, u) * (1 - sstep(a3 - 0.1, a3, u));
      if (w <= 0) return 0;
      const k = sstep(a0 + 0.03, a1, u) * (1 - sstep(a2, a3 - 0.06, u));   // the raise
      const curl = bump(a0, a1 + 0.05, u) + bump(a2 - 0.02, a3, u);       // the wrist folds on the way up / down
      const wv = env(u, a1 - 0.08, a1 + 0.1, a2 - 0.1, a2 + 0.06);
      const ph = 2 * PI * f * (u - a1 + 0.05);
      const s = Math.sin(ph);
      // raised pose: in front of the chest on its side, at face height, pad toward the viewer
      T[LEGW[i]] = w;
      T[LEGX[i]] = sg * (FX + (TU.wx - FX) * k + TU.wa * s * wv);
      T[LEGY[i]] = PY + 0.25 * (1 - k) * w + TU.wy * k - TU.wd * s * s * wv;
      T[LEGZ[i]] = FZ + (TU.wz) * k + 0.25 * k * Math.cos(ph) * wv;
      T[LEGM[i]] = SIT.metaF + (TU.wm - SIT.metaF) * k - 1.5 * curl + 0.75 * Math.sin(ph - TU.wlag) * wv;
      T[LEGD[i]] = 0;
      omg[LEGX[i]] = omg[LEGY[i]] = omg[LEGZ[i]] = 24 + 12 * wv; omg[LEGM[i]] = 30; omg[LEGW[i]] = 14;
      return k;
    }
    const wave = {
      flags: { hover: true, label: 'wave', reduced: 'headTilt', wrapFast: true },
      init: waveInit,
      step(t, dt, T) {
        dbg.t = t.t;
        if (c.hoverLead(t, T)) return false;
        const u = t.t - 0.3, f = t.f;
        if (wrapNow(t)) {   // no new wave: the raised paw comes down now (or the lift reverses), no swap, end soon
          if (t.sw && u < t.b0) { t.sw = 0; t.a3 = t.a2 + 0.48; }
          if (t.sw) { if (u < t.b2) { t.b2 = u; t.b3 = t.b2 + 0.4; } }
          else if (u < t.a0) { t.a0 = t.a1 = t.a2 = t.a3 = 99; t.end = u + 0.05; }
          else if (u < t.a2) { t.a2 = u; t.a3 = t.a2 + 0.42; }
          t.end = Math.min(t.end, t.a0 > 90 ? t.end : (t.sw ? t.b3 : t.a3) + 0.08); t.blink = 0;
        }
        const L1 = t.leg, L2 = 1 - t.leg;
        const k1 = wavePaw(T, L1, u, t.a0, t.a1, t.a2, t.a3, f);
        const k2 = t.sw ? wavePaw(T, L2, u, t.b0, t.b1, t.b2, t.b3, f) : 0;
        setPh(t, u < t.a1 ? 'lift' : u < t.a2 ? 'wave' : u < t.a3 ? 'lower' : t.sw && u < t.b3 ? 'wave2' : 'settle');
        // weight: onto the other fore paw before the lift (chest rolls away from the lifting paw, hips follow a little)
        const sh1 = env(u, t.a0 - 0.18, t.a0 + 0.02, t.a2 + 0.1, t.a3 + 0.1), sh2 = t.sw ? env(u, t.b0 - 0.2, t.b0 + 0.02, t.b2 + 0.1, t.b3 + 0.1) : 0;
        const g1 = L1 === 0 ? 1 : -1, sh = g1 * sh1 - g1 * sh2;   // + = weight onto leg 1 (stage -x)
        T[P.hipX] -= 0.45 * sh; T[P.chestRoll] += TU.cr * 0.07 * sh; T[P.roll] += TU.cr * 0.03 * sh;
        // sit a touch taller while a paw is up; the shoulder blade swings up so the paw reaches face height
        const up = Math.max(k1, k2) * TU.rise;
        T[P.hipY] += 0.35 * up; T[P.e1] += 8 * D * up; T[P.e2] += 10 * D * up; T[P.eC] += 9 * D * up; T[P.scapLift] -= TU.sc * up;
        T[P.eN] -= TU.nd * D * up; T[P.roll] -= TU.lean * g1 * up;   // [hover2] chin in a touch, body leans under the paw: the paw tops out at eye level
        // head: tilts toward the waving paw, counter-bobs each wave; ears and whiskers forward, eyes bright
        const wv = Math.max(env(u, t.a1 - 0.08, t.a1 + 0.1, t.a2 - 0.1, t.a2 + 0.06), t.sw ? env(u, t.b1 - 0.08, t.b1 + 0.1, t.b2 - 0.1, t.b2 + 0.06) : 0);
        const ph = 2 * PI * f * (u - (u < t.b0 ? t.a1 : t.b1));
        T[P.hR] += TU.hr * 0.14 * sh; T[P.hP] += 0.035 * Math.sin(ph - 1.2) * wv - 0.05 * up;
        T[P.earOut] -= 0.22 * Math.max(up, sh1); T[P.earBack] = 0; T[P.whisk] = Math.max(T[P.whisk], 0.6 * up);
        T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.2 * up); T[P.spread] = Math.max(T[P.spread], 0.75 * wv);
        // tail: up a little, a happy slow swish with a quick tip
        T[P.tLift] += 0.25 * up; T[P.tSide] += 0.25 * Math.sin(2 * PI * 0.8 * u) * up; T[P.tTip] += 0.35 * Math.sin(2 * PI * 3 * u) * wv;
        // the plant: a small press as the (last) paw takes the weight back, a mew cue, sometimes a slow blink
        const pl = t.sw ? t.b3 : t.a3;
        T[P.hipY] -= 0.15 * bump(pl - 0.12, pl + 0.15, u);
        if (!t.cued && u >= pl - 0.1) { t.cued = 1; hoverCue('wave', 'mew'); }
        if (t.blink) { const hb = env(u, pl - 0.1, pl + 0.12, pl + 0.24, pl + 0.5); c.happyFace(T, TU.hb * hb); T[P.hP] -= 0.06 * hb; }   // [hover2] a happy squint (chin a touch up), not a flat lid
        c.hoverLook(t);
        return c.hoverEnd(t, u > t.end);
      },
    };

    // ------------------------------------------------------------------ stubs (built below)
    function stubInit(t, name) { t.x0 = R.x; dbg.kind = name; dbg.phase = 'stub'; dbg.t = 0; }
    function stubStep(t) { dbg.t = t.t; dbg.phase = 'done'; return true; }
    // ------------------------------------------------------------------ screenTap
    // [hover2 rescue] pawing at the glass: lean in (chest forward, weight onto the far fore paw), the cursor-side paw rises
    // in an arc to a hover point BESIDE the face (3 cm out from the midline, about eye level, 4 cm ahead: never over the
    // muzzle, never under the chin) → 2-3 pats: a little lift, then forward-and-down onto the "glass" (toes spread = the
    // pad squashes), a short contact hold, recoil; the head bobs on each contact and tilts the other way between pats, an
    // ear flicks on the 2nd → paw back down onto its sit spot, lean back, a happy blink. From the front the pats read as a
    // bob beside the cheek; from above / 3/4 as a reach to the viewer.
    const ST = { x: 3.6, y: 7.8, z: 5.4, tz: 1.8, ty: 2.0, pre: 1.6, hy: 0.15, m: 1.6, tilt: 0.26, lz: 1.4, lc: 11, ln: 5, slide: 1.6 };
    if (MK.__pawsTapTune) for (const k of Object.keys(MK.__pawsTapTune)) if (k in ST) ST[k] = +MK.__pawsTapTune[k];
    function tapHit(x) { return x <= 0 ? 0 : sstep(0, 0.08, x) * (1 - sstep(0.15, 0.3, x)); }   // strike 0.08, hold, recoil
    function tapPre(x) { return bump(-0.14, 0.03, x); }   // the little lift before each strike
    const screenTap = {
      flags: { hover: true, label: 'screenTap', reduced: 'headTilt', wrapFast: true },
      init(t) {
        c.hoverInit(t);
        t.leg = cursorLeg(t);
        t.n = t.r() < 0.45 ? 3 : 2;
        t.a = t.r() < 0.5 ? 1 : -1;   // first tilt side
        t.a0 = 0.25; t.a1 = 0.66;
        t.t0 = t.a1 + 0.1; t.t1 = t.t0 + 0.42 + 0.12 * t.r(); t.t2 = t.n === 3 ? t.t1 + 0.38 + 0.14 * t.r() : 99;
        const last = t.n === 3 ? t.t2 : t.t1;
        t.a2 = last + 0.3; t.a3 = t.a2 + 0.44; t.end = t.a3 + 0.38;
        t.fl = 0;
        dbg.kind = 'screenTap'; dbg.t = 0; t.ph = ''; setPh(t, 'lead');
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (c.hoverLead(t, T)) return false;
        const u = t.t - 0.3, i = t.leg, sg = i === 0 ? 1 : -1;
        if (wrapNow(t)) {   // no new pat: finish the one in contact (<= 0.3 s), then the paw comes down
          if (u < t.a0) { t.a0 = t.a1 = t.a2 = t.a3 = t.t0 = t.t1 = t.t2 = 99; t.end = u + 0.3; }
          else {
            if (t.t0 > u + 0.03) t.t0 = 99;
            if (t.t1 > u + 0.03) t.t1 = 99;
            if (t.t2 > u + 0.03) t.t2 = 99;
            const lastT = Math.max(t.t0 < 90 ? t.t0 : -9, t.t1 < 90 ? t.t1 : -9, t.t2 < 90 ? t.t2 : -9);
            const a2 = Math.max(u, lastT + 0.22);
            if (a2 < t.a2) { t.a2 = a2; t.a3 = a2 + 0.4; t.end = t.a3 + 0.08; }
          }
        }
        const x0 = u - t.t0, x1 = u - t.t1, x2 = u - t.t2;
        const hit = tapHit(x0) + tapHit(x1) + tapHit(x2), pre = tapPre(x0) + tapPre(x1) + tapPre(x2);
        const w = sstep(t.a0, t.a0 + 0.12, u) * (1 - sstep(t.a3 - 0.1, t.a3, u));
        const k = sstep(t.a0 + 0.03, t.a1, u) * (1 - sstep(t.a2, t.a3 - 0.06, u));
        const curl = bump(t.a0, t.a1 + 0.05, u) + bump(t.a2 - 0.02, t.a3, u);
        const on = env(u, t.a1 - 0.1, t.a1 + 0.05, t.a2, t.a2 + 0.2);   // reaching and patting
        setPh(t, u < t.a1 ? 'reach' : u < t.a2 ? 'tap' : u < t.a3 ? 'lower' : 'settle');
        if (w > 0) {
          T[LEGW[i]] = w;
          T[LEGX[i]] = sg * (FX + (ST.x - FX) * k);
          T[LEGY[i]] = PY + 0.25 * (1 - k) * w + (ST.y - PY) * k + ST.pre * pre - ST.ty * hit;
          const sl = ST.slide * bump(t.a2 - 0.02, t.a3 - 0.08, u);   // the last pat slides down the glass as the paw lowers
          T[LEGZ[i]] = FZ + (ST.z - 0) * k - 0.3 * pre + ST.tz * hit + sl;
          T[LEGM[i]] = SIT.metaF + (ST.m - SIT.metaF) * k - 1.4 * curl - 0.5 * pre + 0.4 * hit;
          T[LEGD[i]] = 0;
          omg[LEGX[i]] = omg[LEGY[i]] = 24 + 10 * on; omg[LEGZ[i]] = 24 + 14 * on; omg[LEGM[i]] = 30; omg[LEGW[i]] = 14;
        }
        T[P.spread] = Math.max(T[P.spread], 0.5 * on + 0.45 * hit);
        // the lean: weight forward and onto the other fore paw before the lift; chest forward and lower, head forward
        const lean = env(u, -0.05, 0.35, t.a2 + 0.05, t.a3 + 0.3);
        const sh = sg * env(u, t.a0 - 0.18, t.a0 + 0.02, t.a2 + 0.1, t.a3 + 0.1);
        T[P.hipX] -= 0.4 * sh; T[P.chestRoll] += 0.06 * sh; T[P.roll] += 0.025 * sh;
        T[P.hipZ] += ST.lz * lean; T[P.eC] -= ST.lc * D * lean + 2 * D * hit; T[P.eN] -= ST.ln * D * lean; T[P.scapLift] -= 0.7 * k;
        // curious head: tilted, the tilt swaps sides between pats; a little bob on each contact; eyes on the cursor
        const sw = u < t.t0 + 0.2 ? 1 : u < t.t1 + 0.2 ? -1 : 1;
        T[P.hR] += t.a * sw * ST.tilt * lean; T[P.hP] += 0.1 * hit - 0.04 * lean; T[P.hY] += ST.hy * sg * on + 0.07 * sg * lean;   // the head turns to the paw
        omg[P.hR] = 9;
        T[P.earOut] -= 0.28 * lean; T[P.earBack] = 0; T[P.whisk] = Math.max(T[P.whisk], 0.4 + 0.45 * lean);
        T[P.pupil] = Math.max(T[P.pupil], 0.62 + 0.3 * lean);
        if (!t.fl && x1 > 0.04 && t.t1 < 90) { t.fl = 1; const e = sg > 0 ? 0 : 1; life.earFlick[e] = 1; life.earFlickDir[e] = 1; }
        T[P.tTip] += 0.4 * Math.sin(2 * PI * 2.5 * u) * on; T[P.tLift] += 0.15 * lean;
        c.hoverLook(t);
        // the plant: a small press, then a happy blink at the viewer
        T[P.hipY] -= 0.12 * bump(t.a3 - 0.12, t.a3 + 0.15, u);
        if (t.a3 < 90) { const hb = env(u, t.a3 - 0.08, t.a3 + 0.1, t.a3 + 0.18, t.a3 + 0.36); c.happyFace(T, 0.8 * hb); T[P.hP] -= 0.05 * hb; }
        return c.hoverEnd(t, u > t.end);
      },
    };
    // ------------------------------------------------------------------ headRub (bunting)
    // eyes half shut, ears relaxed out, head lower and turned to the cursor side → 2-3 rub passes into an invisible hand
    // (cheek: head rolled and yawed in; crown: the head dips so the forehead leads; neck: chin up, the side of the neck
    // slides along), each pass pushes the head sideways 1.5-2 cm with the body following ~30 %; tail up, slow tip curl →
    // head back to centre, eyes open through a slow blink
    const HB = { roll: 0.34, yaw: 0.22, hx: 0.75, bend: 9, cr: 0.07, lid: 0.95, chin: 0.3 };
    if (MK.__pawsRubTune) for (const k of Object.keys(MK.__pawsRubTune)) if (k in HB) HB[k] = +MK.__pawsRubTune[k];
    const headRub = {
      flags: { hover: true, label: 'headRub', wrapFast: true },
      init(t) {
        c.hoverInit(t);
        t.s = cursorLeg(t) === 0 ? 1 : -1;
        t.n = t.r() < 0.5 ? 3 : 2;
        t.dp = 0.62 + 0.1 * t.r();
        t.p0 = 0.42; t.p1 = t.p0 + t.n * t.dp; t.end = t.p1 + 0.85;
        t.cued = 0;
        dbg.kind = 'headRub'; dbg.t = 0; t.ph = ''; setPh(t, 'lead');
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (!t.cued) { t.cued = 1; hoverCue('headRub', 'trill'); }
        if (c.hoverLead(t, T)) return false;
        const u = t.t - 0.3, s = t.s;
        if (wrapNow(t) && u < t.p1) { t.p1 = Math.max(u, t.p0 - 0.2); t.end = t.p1 + 0.55; }   // no new pass: out now
        const k = env(u, 0, 0.4, t.p1, t.p1 + 0.5);   // into the rub and back out
        // passes: q = 0..1 within a pass; push rises and falls; pass kinds cycle cheek → crown → neck
        let push = 0, pk = 0;
        if (u > t.p0 && u < t.p1) { const x = (u - t.p0) / t.dp, j = Math.floor(x), q = x - j; push = Math.sin(PI * q); pk = j % 3; }
        setPh(t, u < t.p0 ? 'in' : u < t.p1 ? (pk === 0 ? 'cheek' : pk === 1 ? 'crown' : 'neck') : 'out');
        const pc = pk === 1 ? 1 : 0, pn = pk === 2 ? 1 : 0;
        // the head: lower, turned and rolled toward the hand; each pass pushes in and slides along
        // (chin a touch up into the hand: a lowered head with heavy lids read as sulky at page size)
        T[P.eN] += 3 * D * k - 4 * D * push * pc; T[P.hP] += -HB.chin * k + 0.16 * push * pc - 0.16 * push * pn;
        T[P.hY] += s * (HB.yaw * k + 0.1 * push + 0.12 * push * pn);
        T[P.hR] += s * (0.12 * k + HB.roll * push * (1 - 0.4 * pn));
        omg[P.hR] = omg[P.hY] = omg[P.hP] = 11;
        // the body follows the push (~30 %): hips and chest lean into the hand, the spine bends toward it
        T[P.hipX] += s * HB.hx * push; T[P.bend] += s * HB.bend * D * push; T[P.chestRoll] += s * HB.cr * push; T[P.roll] += s * 0.03 * push;
        omg[P.hipX] = omg[P.bend] = 9;
        // face [hover2]: bliss, the happy squint (upper lid down, cheeks push the lower lid up: crescents, never a flat
        // half lid), ears relaxed forward, the near ear tips out a touch on each push; whiskers soft; chin into the hand
        const hf = k * (1 - sstep(t.p1 - 0.05, t.p1 + 0.25, u));
        c.happyFace(T, Math.min(1, HB.lid * hf + 0.18 * push));
        T[P.earOut] += 0.08 * push * hf; T[P.earBack] = Math.min(T[P.earBack], 0.04 * push);
        T[P.whisk] = Math.max(T[P.whisk], 0.15 * k);
        // tail: up, a slow tip curl
        T[P.tLift] += 0.5 * k; T[P.tCurl] += 0.15 * k; T[P.tTip] += 0.3 * Math.sin(2 * PI * 0.7 * u) * k;
        // out [hover2]: the head comes up and the eyes open on the viewer (>= 0.3 s before the sit)
        if (u > t.p1 - 0.1) c.hoverLook(t);
        else c.taskLookOn = false;
        return c.hoverEnd(t, u > t.end);
      },
    };
    // ------------------------------------------------------------------ sitPretty
    // sits tall (chest and neck up, head high), the fore paws step in neatly side by side (one then the other, a small
    // weight shift before each), the tail tip sweeps round toward the front, a slow blink at the viewer (head dips
    // 1-2 mm), then the tail unwraps, the paws step back out and the chest settles
    // NOTE: in the home sit the tail chain is the model-poses curl (sitW blend): tWrap/tSide do not act there, only tTip
    // does (segments 5-7). The wrap is the tip sweep + tWrap set for the record (PATCH REQUEST in artifacts/hover/paws/NOTES.md).
    const SP = { px: 0.98, tip: 1.6, tall: 1, wrap: 1.1 };
    const HAS_WRAP = 'sitWrap' in c;   // the animator's sit-tail wrap (PATCH REQUEST); without it the tail cannot wrap in the sit
    if (MK.__pawsPrettyTune) for (const k of Object.keys(MK.__pawsPrettyTune)) if (k in SP) SP[k] = +MK.__pawsPrettyTune[k];
    function pawIn(T, i, w) {
      if (w <= 0) return;
      T[LEGW[i]] = w; T[LEGX[i]] = (i === 0 ? 1 : -1) * SP.px; T[LEGY[i]] = PY; T[LEGZ[i]] = FZ + 0.12; T[LEGM[i]] = SIT.metaF; T[LEGD[i]] = 0;
      omg[LEGW[i]] = 11;
    }
    const sitPretty = {
      flags: { hover: true, label: 'sitPretty', wrapFast: true },
      init(t) {
        c.hoverInit(t);
        t.s = t.r() < 0.5 ? 1 : -1;   // the side the tail sweeps round
        t.first = cursorLeg(t);
        t.bl = 1.45 + 0.2 * t.r();     // slow blink start
        t.out = t.bl + 1.05;           // unwrap / paws out
        t.end = t.out + 0.85;
        dbg.kind = 'sitPretty'; dbg.t = 0; t.ph = ''; setPh(t, 'lead');
      },
      step(t, dt, T) {
        dbg.t = t.t;
        if (c.hoverLead(t, T)) return false;
        const u = t.t - 0.3;
        if (wrapNow(t) && u < t.out) { t.out = u; t.bl = Math.min(t.bl, u - 1.2); t.end = u + 0.55; }   // no blink: tail and paws back now
        const tall = env(u, 0, 0.6, t.out + 0.1, t.out + 0.5) * SP.tall;
        setPh(t, u < 0.95 ? 'tall' : u < t.bl ? 'wrap' : u < t.out ? 'blink' : 'out');
        T[P.hipY] += 0.3 * tall; T[P.e2] += 5 * D * tall; T[P.eC] += 9 * D * tall; T[P.eN] += 7 * D * tall; T[P.hP] -= 0.06 * tall;
        // paws in: the first (cursor side) at 0.3-0.62, the other 0.55-0.87; out in reverse order at t.out
        const a = t.first, b = 1 - a;
        const wa = sstep(0.3, 0.62, u) * (1 - sstep(t.out + 0.22, t.out + 0.54, u)), wb = sstep(0.55, 0.87, u) * (1 - sstep(t.out, t.out + 0.32, u));
        pawIn(T, a, wa); pawIn(T, b, wb);
        const sa = (a === 0 ? 1 : -1);   // weight shift away from the stepping paw (just before and during each step)
        const sh = sa * (bump(0.2, 0.62, u) - bump(0.45, 0.87, u) - bump(t.out - 0.1, t.out + 0.32, u) + bump(t.out + 0.12, t.out + 0.54, u));
        T[P.hipX] -= 0.25 * sh; T[P.chestRoll] += 0.04 * sh;
        // tail: the tip sweeps round to the front of the paws and curls (the wrap), back out at the end
        const wr = sstep(0.35, 1.25, u) * (1 - sstep(t.out, t.out + 0.5, u));
        T[P.tTip] += t.s * SP.tip * wr; T[P.tWrap] = Math.max(T[P.tWrap], 0.9 * wr); T[P.tCurl] += 0.1 * wr;
        if (HAS_WRAP) c.sitWrap = t.s * SP.wrap * wr;
        // [hover2] the slow blink at the viewer is a happy squint (cheeks up), a tiny nod; ears relaxed, a soft face
        const hb = env(u, t.bl, t.bl + 0.4, t.bl + 0.7, t.bl + 1.05);
        c.happyFace(T, hb); T[P.hP] += 0.05 * hb;
        T[P.earOut] += 0.05 * tall; T[P.whisk] = Math.max(T[P.whisk], 0.15 * tall);
        c.hoverLook(t);
        return c.hoverEnd(t, u > t.end);
      },
    };
    void clamp;

    // ship switch: set a kind true only once it passes its acceptance (HOVER-DESIGN.md §6)
    const READY = { wave: true, screenTap: false, headRub: true, sitPretty: false };   // [hover2] screenTap / sitPretty: reasons in the header (artifacts/hover2/paws/NOTES.md)
    const DEV = !!(MK.__tricksDev || MK.__playDev);
    const ALL = { wave, screenTap, headRub, sitPretty };
    const kinds = {}, ready = {};
    for (const k of Object.keys(ALL)) if (READY[k] || DEV) { kinds[k] = ALL[k]; ready[k] = true; }
    return { kinds, hooks: {}, ready };
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
