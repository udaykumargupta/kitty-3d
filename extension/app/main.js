// app/main.js — MK.App (SPEC §3.4 + DESIGN §4.2): mount / update / unmount / info / current, the frame loop and
// MK.debug (with a deterministic manual clock).
//
// Frame order (one rAF): input.frame (≤ 1 hit test, against what is on screen) → brain.update → anim.update →
// place the canvas from anim.position (translate3d) → copy the pose, strip root x → view.setPose → data-state →
// view.render. Transform and render happen in the same rAF, after anim.update (no 1-frame canvas/GL mismatch).
(function (MK) {
  'use strict';

  const EK = 12;          // cm: half-width of the kitten's own envelope while walking / dancing (wander bounds; animator max |extents.x| 11.8)
  const NARROW = 24;      // cm: below this floor width the root is pinned to the middle (look-about only)
  const LOOK_RADIUS = 450; // px from the head: the cursor is looked at within this distance
  const PREROLL = 2.0;    // s of animator updates before the first render (first frame = the settled sit)
  const FADE = 0.4;
  // [M2 P3] page placement: the canvas left is snapped to device px and kept inside the viewport; the remainder is a
  // sub-pixel image offset (view.setImageOffset, I1/I2). PC_* = the parallax correction c (css px): the root-stripped
  // pose is rendered by a camera that follows the kitten, so a planted paw off the midline (z != 0) drifts by ~2 % of the
  // root travel; c cancels the mean page drift of the planted paws, is clamped and leaks back to 0.
  const PC_MAX = 2;       // px: |c| clamp
  const PC_LEAK = 0.5;    // px/s: linear leak of c toward 0 (keeps c near 0 over a wander; <= 0.2 px per stance)
  const PC_TOL = 0.5;    // px: [M2 repair] per-stance page drift c tries to stay within
  const PC_RATE = 0.08;  // px/frame: [M2 repair] max change of c per frame
  const PC_JUMP = 3;      // px: a larger mean step in one frame is a teleport / pose snap, not drift (ignored)
  const KX_A = [-1, 0.5, 0], KX_B = [1, 0.5, 0];   // cm: where the x page scale is measured (paw contact height)
  const OFF_KEEP = 12;    // cm: the image offset never pushes the kitten's own envelope out of the canvas
  const EYE_PULL = 1.5;   // cm/s: the eye re-centres on the root while the root is (nearly) still and a paw steps
  const EYE_STILL = 2;    // cm/s: root speed below which the kitten counts as stepping on the spot
  const EYE_BAND = 3;     // cm: lazy-camera dead band (<= 2.4 deg off-axis view at the page camera's ~71 cm)
  const EYE_BAND_WIDE = 6; // cm: [M2 repair] dead band while the planted paws are spread in depth (<= 4.8 deg off-axis)
  const SPREAD_WIDE = 2.4; // cm: planted-paw depth spread above which the wide band applies (walking side-on ~2.2)
  const EYE_CATCH = 2.5;    // cm/s: [M2 repair] the eye's catch-up speed beyond the root's
  // [M2 repair] the floor line sits 1 cm (~10 css px at medium) above the viewport bottom, so the paws, the lower legs
  // and the contact shadow show (with the floor on the bottom edge ~10 px of the sit and ~8.5 px of the walk were cut,
  // and knead / pawLifts did not read at all)
  const FLOOR_LIFT = 1;   // cm
  const EDGE_KEEP = 1;    // cm: after a viewport change mid-wander the kitten's envelope is put >= 1 cm inside the edge
  // [M3] carry placement (brief §3.8 App): the scruff follows the pointer through a critically damped grip spring from the
  // pickup offset to GRIP_DY px under the pointer; the scruff target is clamped; the canvas rises with the root.
  const GRIP_W = 14;      // rad/s: grip spring (≈ 0.3 s)
  const GRIP_DY = 5;      // css px: final scruff offset below the pointer
  const GRIP_LIFT = 0.35; // s: a scruff grabbed below the hang limit rises to it over this time (C1 lift-off)
  const SCRUFF_LOW = 0.5; // cm above hangLow (lowest hanging point stays above the floor)
  const SCRUFF_TOP = 4.5; // cm below the viewport top
  const SCRUFF_SIDE = 2;  // cm inside the bounds
  const SCRUFF_FLOOR = 0.9;   // cm between the kitten's lowest point (extents) and the floor while carried (swing / lag margin)
  const SCRUFF_HEADROOM = 1.2; // cm between the kitten's top (extents) and the viewport top while carried
  const SLEEP_GATE = 49;  // ms: [M3 §3.11] render (and update) at most every 49 ms of real time while asleep
  const PURR_LONG = 45;   // s: [M3 §2.5] after this much continuous purr the purr level drops to 0.5
  const THUMP_MIN = 0.25; // land impact below which no thump is played (carry drops only)
  // [M4 §3.14] arrive / leave at the page edge (placement mode 'edge': no canvas clamp, no image-offset clamp)
  const EDGE_OUT = EK + 1;   // cm: the walking envelope (<= EK) starts / ends >= 1 cm past the viewport edge
  const ARRIVE_PRE = 2.5;    // cm: walk-pose pre-roll distance (the kitten is placed this much further out first)
  const ARRIVE_PRE_MAX = 0.3; // s: at most this much pre-roll
  const ARRIVE_MAX = 8;      // s: placement mode 'edge' ends after this even if the brain never leaves 'enter'
  const LEAVE_FADE_AT = 1.95; // s: not off-screen yet → fade while trotting
  const LEAVE_FADE = 0.45;    // s
  const LEAVE_END = 2.45;     // s: teardown at the latest (sim time of the walk)
  const LEAVE_TIMER = 2500;   // ms: real-time fallback (a hidden tab has no frames)
  const OFF_PAD = 2;          // css px: the envelope is this far past the edge to count as off-screen
  // [M4 §3.15] tab return: hidden this long (wall clock) → the kitten is found loafed / asleep (pre-rolled, no pop)
  const RETURN_LOAF_MS = 2 * 60 * 1000;
  const RETURN_SLEEP_MS = 10 * 60 * 1000;
  const RETURN_LOAF_PRE = 3;     // s: loaf pre-roll (the fold-down settles before the first visible frame)
  const RETURN_SETTLE = 1.5;     // s: extra pre-roll once asleep (the curl settles)
  const RETURN_SLEEP_MAX = 40;   // s: sim time the sleep pre-roll may take (drowsy 12-25 s + lie 3.5-4.5 s)
  const IDLE_QUIET_SLEEP = 45, IDLE_FAR_SLEEP = 10;   // the return-to-sleep pre-roll sets quiet / far like a long quiet spell
  const ADOPT_MIN = 5;           // cm: a saved spot moved by another tab less than this is ignored (own writes echo back)

  const IDLE_GATE = 31;   // ms: [M4, v1 battery fix] awake, at home and still: draw at about 30 fps (skip a frame if < 31 ms passed)

  /** [M3 §3.11 + M4] time-based frame throttle: pure; acc = real ms accumulated since the last rendered frame.
   *  gate = 0 every frame, IDLE_GATE (awake at home, not moving) or SLEEP_GATE (asleep). A rendered frame gets the
   *  accumulated time (skipped frames are never lost); the first frame after a gate ends renders at once. */
  function gateInto(out, gate, acc, frameMs) {
    const f = Number(frameMs) || 0;
    const a = (Number(acc) || 0) + f;
    if (!(gate > 0) || a >= gate) { out.render = true; out.acc = 0; out.dtMs = a; } else { out.render = false; out.acc = a; out.dtMs = 0; }
    return out;
  }
  function sleepGate(acc, frameMs) { return gateInto({ render: false, acc: 0, dtMs: 0 }, SLEEP_GATE, acc, frameMs); }
  /** the tick's decision: frameGate(asleep, acc, frameMs, idle) → { render, acc, dtMs } (sleep gate when asleep, the
   *  ~30 fps idle gate when idle, else every frame) */
  /** [M4 §3.15] what a tab return does: 'none' | 'loaf' | 'sleep' (pure). s = { behaviour, busy, state } of the kitten
   *  when it was hidden: only an awake kitten idle at home is pre-rolled; asleep stays asleep, mid-act resumes. */
  function returnPlan(hiddenMs, s) {
    s = s || {};
    if (!(hiddenMs >= RETURN_LOAF_MS) || s.behaviour !== 'home' || s.busy) return 'none';
    if (hiddenMs >= RETURN_SLEEP_MS) return 'sleep';
    return s.state === 'loaf' ? 'none' : 'loaf';
  }
  function frameGate(asleep, acc, frameMs, idle) { return gateInto({ render: false, acc: 0, dtMs: 0 }, asleep ? SLEEP_GATE : idle ? IDLE_GATE : 0, acc, frameMs); }
  const gateOut = { render: true, acc: 0, dtMs: 0 };   // the tick's scratch (no per-frame allocation)
  let current = null;
  let warned = false;
  const stats = { mounts: 0, unmounts: 0, liveListeners: 0, liveInstances: 0 };

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function codeErr(code, msg) { const e = new Error(msg); e.code = code; return e; }

  function warnNoGL() {
    if (warned) return;
    warned = true;
    console.warn('[Mochi] WebGL2 unavailable: the kitten cannot be shown on this page.');
  }

  function normSettings(s) {
    try { if (MK.settings && MK.settings.normalize) return MK.settings.normalize(s || {}); } catch (_) { /* ignore */ }
    return Object.assign({ enabled: false, coat: 'ginger', size: 'medium', sound: true, roam: true, effects: true, quality: 'auto', name: 'Kitty' }, s || {});   // [M3] = MK.settings DEFAULTS (SPEC §1.7)
  }
  const sizeK = (s) => (MK.SIZES && MK.SIZES[s.size]) || ({ small: 0.75, medium: 1, large: 1.35 })[s.size] || 1;
  const qualityOf = (q) => (q === 'high' || q === 'medium' || q === 'low' ? q : 'medium');

  async function mount(o) {
    o = o || {};
    if (current) await current.unmount({ animate: false });
    if (!MK.KittenView || !MK.KittenView.supported()) {
      warnNoGL();
      throw codeErr('NO_WEBGL2', 'WebGL2 is not available');
    }
    const h = createInstance(o);
    current = h;
    return h;
  }

  function createInstance(o) {
    const S = MK.Skeleton;
    let settings = normSettings(o.settings);
    const onPositionChange = typeof o.onPositionChange === 'function' ? o.onPositionChange : () => {};
    const seed = Number.isFinite(o.seed) ? o.seed >>> 0 : ((Date.now() ^ Math.floor(performance.now() * 1000)) >>> 0) || 1;
    let homeFrac = o.position && Number.isFinite(o.position.x) ? clamp(o.position.x, 0, 1) : 0.8;

    let overlay = null, view = null;
    overlay = MK.Overlay.create({ sizeK: sizeK(settings) });
    let quality = settings.quality === 'auto' ? 'medium' : qualityOf(settings.quality);
    try {
      view = MK.KittenView.create(overlay.canvas, { coat: 'ginger', quality });   // [one kitten] always the peach kitten
    } catch (e) {
      overlay.dispose();
      if (e && e.code === 'NO_WEBGL2') warnNoGL();
      throw e;
    }

    let mql = null, reduced = false;
    try { mql = window.matchMedia('(prefers-reduced-motion: reduce)'); reduced = !!mql.matches; } catch (_) { mql = null; }

    let anim, brain, input, sound, effects;
    try {
      anim = MK.Animator.create({ seed, reducedMotion: reduced });
      // [M3 §1.4] frozen create opts: onVocal → anim.vocalize (the mouth event then voices it), onHomeChange → save once
      brain = MK.Brain.create({ anim, seed: (seed * 2654435761 + 1) >>> 0, reduced,
        onVocal: (kind, vo) => onVocal(kind, vo), onHomeChange: (x) => onHomeChange(x) });
      sound = MK.Sound ? MK.Sound.create({ enabled: !!settings.sound, seed: (seed ^ 0x5bd1e995) >>> 0 }) : null;
      effects = MK.Effects ? MK.Effects.create({ layer: overlay.fx, enabled: !!settings.effects, seed: (seed ^ 0x27d4eb2f) >>> 0 }) : null;
    } catch (e) {
      try { view.dispose(); } catch (_) { /* ignore */ }
      overlay.dispose();
      throw e;
    }

    // ---------------------------------------------------------------- [M3] animator → sound / effects (§1.5, §1.6, §2.5)
    // Every call is guarded, so the M1 stubs and the real SFX files both fit. Sound only ever answers a kitten event
    // (mouth after a click, purr after a stroke, thump after a carry drop); sound.js enforces the activation rule.
    let purringNow = false, purrT = 0;
    let vocalLevel = 1;          // level of the last brain onVocal, used by the mouth event it causes
    let carryLive = false;       // carried, or falling / landing from a carry drop (canvas rise, thump gate)
    const animOff = [];
    const fxCtx = { crown: { x: 0, y: 0 }, head: { x: 0, y: 0 }, side: 1, pxPerCm: 0, purr: false, level: 0, asleep: false,
      exhale: false, suppress: false, reduced: false, minY: 0, vw: 0 };
    const petLevel = () => { const ps = input && input.state && input.state.pet; return ps && typeof ps.level === 'number' ? ps.level : 1; };
    const purrLevel = () => {
      if (brain && typeof brain.purrLevel === 'function') { const v = Number(brain.purrLevel(clamp(petLevel(), 0, 1))); if (Number.isFinite(v)) return v; }
      return purrT > PURR_LONG ? 0.5 : 0.35 + 0.65 * clamp(petLevel(), 0, 1);
    };
    const sndCall = (fn, a, b, c) => { if (sound && typeof sound[fn] === 'function') { try { return sound[fn](a, b, c); } catch (_) { /* ignore */ } } return undefined; };
    if (typeof anim.on === 'function') {
      animOff.push(anim.on('mouth', (e) => { sndCall('mew', e.kind, { dur: e.dur, peakAt: e.peakAt, level: e.level == null ? vocalLevel : e.level }); vocalLevel = 1; }));
      animOff.push(anim.on('purr', (e) => { purringNow = !!e.on; if (purringNow) purrT = 0; sndCall('purr', purringNow, purrLevel()); }));
      animOff.push(anim.on('breath', (e) => {
        if (e.phase === 'out') fxCtx.exhale = true;
        if (purringNow) sndCall('purrBreath', e.phase, e.dur, purrLevel());
      }));
      animOff.push(anim.on('offscreen', () => { if (edgeMode === 'exit') offSeen = true; }));   // [M4 §1.2] A-EDGE
      animOff.push(anim.on('land', (e) => {
        // thump only for a carry drop (never hops, pounces or footsteps), from impact 0.25 (sound also ignores less)
        if ((carryLive || brain.thumpOk === true) && e && e.impact >= THUMP_MIN) sndCall('thump', e.impact);
      }));
    }
    function onVocal(kind, vo) {
      if (!mounted || typeof anim.vocalize !== 'function') return false;
      vocalLevel = vo && Number.isFinite(vo.level) ? clamp(vo.level, 0, 1) : 1;
      let ok = false;
      try { ok = !!anim.vocalize(kind, vo || {}); } catch (_) { ok = false; }
      if (!ok) vocalLevel = 1;
      return ok;
    }
    const sndInfo = () => (sound && typeof sound.debug === 'function' ? sound.debug() : { stub: true, enabled: !!(sound && sound.enabled), unlocked: !!(sound && sound.unlocked) });
    const fxInfo = () => (effects && typeof effects.info === 'function' ? effects.info() : { stub: true });

    const M = {};
    let mounted = true, glOk = true, visible = document.visibilityState !== 'hidden';
    // [M4] tests: MK.testHooks.manualClock (extension world only, set before the mount) starts on the manual clock, so the
    // arrive walk can be stepped from its first frame (e2e arrive-walk); never set in normal use
    let raf = 0, last = 0, manual = !!(MK.testHooks && MK.testHooks.manualClock === true), simT = 0, frameN = 0;
    let fpsE = 60, cpuE = 0, slowT = 0, autoQ = settings.quality === 'auto';
    let layoutDirty = false, errorLogged = false;
    let unmountPromise = null;
    const rpose = S.createPose(anim.skeleton || S.get());
    const cursorArr = [0, 0, 18];
    const ext = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    // [M3 §1.4] the brain ctx: M2 fields + cursorDist, calm, pet, pointerType, buttons
    const ctx = { cursor: null, over: false, hitNow: null, disarm: null, cursorDist: Infinity, calm: null, pet: null,
      pointerType: null, buttons: 0 };
    // [M3] pet hand for the animator: input's { part, point } plus x, y, z (stage cm) so it fits setPetting's shape too
    const petHand = { part: 'body', point: null, x: 0, y: 0, z: 0 };
    const petCtx = { active: false, level: 0, hand: null, sessions: 0 };
    let petFed = false;          // main is feeding setPetting (fallback while the brain has no 'brain-pet' feature)
    // [M3] carry state: grip spring offset (css px, scruff − pointer), pointer, last scruff target, canvas rise
    const grip = { on: false, ox: 0, oy: 0, vx: 0, vy: 0, px: 0, py: 0, tx: 0, ty: 0, t: 0, low0: NaN, n: 0 };
    const rnd = { eye: 0, rise: 0 };   // the stage → render frame shift of the last setPose (hit points back to stage)
    const sc = [0, 0, 0];
    let pendingHome = NaN;       // onHomeChange x (stage cm), applied after brain.update
    let homeWrites = 0;
    let sleepAcc = 0, sleepSkips = 0, sleepRenders = 0, idleSkips = 0, idleRenders = 0;
    let edgeMode = null;         // [M4 §3.14] 'enter' | 'exit' while the kitten walks in / out at the page edge (no canvas clamp)
    // [M2 P3] placement state
    const pl = { pageX: 0, c: 0, off: 0, b: 0, eye: NaN, swing: false, spread: 0, lastX: NaN, rise: 0 };
    const pcC = [], pcPrev = [NaN, NaN, NaN, NaN], pcWas = [false, false, false, false], pcQ = [0, 0, 0];
    const pcA0 = [0, 0, 0, 0], pcC0 = [0, 0, 0, 0];   // [M2 repair] per planted paw: page x (without c) and c at touchdown
    let pcX = NaN;

    function hit(cx, cy) {
      if (!mounted || !glOk || brain.behaviour === 'exit') return null;
      const lx = cx - overlay.left, ly = cy - overlay.top;
      if (!(lx >= 0 && ly >= 0 && lx <= M.W && ly <= M.H)) return null;
      const r = view.hitTest(lx, ly);
      if (!r) return null;
      // [M3 §1.3] { part, point } with the point in stage cm (the hit is against what is on screen: the last setPose)
      const p = r.point;
      return { part: r.part, point: p ? [p[0] + rnd.eye, p[1] + rnd.rise, p[2]] : null, bone: r.bone || null, neckY: neckBaseY() };
    }
    // [M3] for the input: the head point (css px, of what is on screen; cached per setPose) and the neck base y (stage cm)
    const headXY = [NaN, NaN];
    let headStamp = -1, poseStamp = 0;
    function headPage() {
      if (headStamp !== poseStamp) {
        headStamp = poseStamp;
        const p = glOk ? view.boneWorld('head') : null;
        if (p) { const q = view.project(p); headXY[0] = overlay.left + q[0]; headXY[1] = overlay.top + q[1]; } else { headXY[0] = NaN; headXY[1] = NaN; }
      }
      return Number.isFinite(headXY[0]) ? headXY : null;
    }
    function neckBaseY() { const p = glOk ? view.boneWorld('neck') : null; return p ? p[1] + rnd.rise : null; }
    const unlockSound = () => { if (sound) sound.unlock(); };
    input = MK.Interaction.create({ overlay, hit, onPress: unlockSound, onGesture: unlockSound, head: headPage, neckBaseY });
    const inputListeners = input.listeners;
    stats.liveListeners += inputListeners;
    ctx.hitNow = input.hitNow;
    ctx.disarm = input.disarm;

    // ---------------------------------------------------------------- layout
    function layout(snap) {
      overlay.metrics(M);
      view.resize(M.W, M.H, M.dpr);
      // [M2 P3] x page scale at the paws' floor height: the default framing's 1 cm = H/25 px holds at the stage origin's
      // screen height only; at the floor contacts (y 0.5, z 0) the camera sees 1 cm as ~3.9 % more px. Moving the canvas
      // by x * pxPerCm made every planted paw drift ~3.9 % of the root travel (the M1 page slip); x maps with pxX instead.
      const ka = view.project(KX_A), kb = view.project(KX_B), kx = (kb[0] - ka[0]) / (KX_B[0] - KX_A[0]);
      M.pxX = Number.isFinite(kx) && kx > 0.5 * M.pxPerCm && kx < 2 * M.pxPerCm ? kx : M.pxPerCm;
      M.vwCm = M.vw / M.pxX;
      const vwCm = M.vwCm;
      // [M2] page offset b (px) of the stage origin. 0 at rest; when the viewport changes under a wander, b shifts the
      // stage so the kitten is on screen right away (one shift at the reflow, never a slide) and the rest of the walk,
      // the new home and the bounds are planned in the shifted stage (setHome/setBounds as before).
      const bh = brain.behaviour;
      if ((bh === 'home' || bh === 'enter') && !anim.busy) pl.b = 0;
      else if (brain.wanderActive && typeof anim.extents === 'function') {
        anim.extents(ext);
        const x = anim.position.x, m = EDGE_KEEP * M.pxX;
        const l = (x + ext.minX) * M.pxX + pl.b + pl.c, r = (x + ext.maxX) * M.pxX + pl.b + pl.c;
        if (r - l > M.vw - 2 * m) pl.b += M.vw / 2 - (l + r) / 2;
        else if (r > M.vw - m) pl.b -= r - (M.vw - m);
        else if (l < m) pl.b += m - l;
      }
      const bCm = pl.b / M.pxX;
      let minX = EK + 1, maxX = vwCm - EK - 1, homeX, hMin, hMax;
      if (maxX - minX < NARROW) {
        minX = maxX = homeX = hMin = hMax = vwCm / 2;
      } else {
        // at rest the whole canvas stays on screen when the viewport allows it; the wander may use the kitten's
        // own envelope (the canvas may then cross the viewport edge: position:fixed, no scroll, kitten visible)
        // (the rest spot keeps M1's page px: 21 cm at H/25 px per cm from each edge)
        const edge = (21 * M.pxPerCm) / M.pxX, wide = M.vw >= 42 * M.pxPerCm;
        hMin = wide ? edge : minX; hMax = wide ? vwCm - edge : maxX;
        homeX = clamp(homeFrac * vwCm, hMin, hMax);
      }
      minX -= bCm; maxX -= bCm; homeX -= bCm; hMin -= bCm; hMax -= bCm;
      // [M3 §1.4] floorCm = usable floor width; pxPerCm / pxX are extra (the brain may convert css px drag velocities)
      // (homeMin/homeMax = the home range a carry landing is clamped into, for the brain)
      brain.setWorld({ vwCm, homeX, minX, maxX, floorCm: maxX - minX, pxPerCm: M.pxPerCm, pxX: M.pxX, homeMin: hMin, homeMax: hMax });
      const b = brain.behaviour;
      // at rest the kitten is put on its rest spot (brain.restX: a roam moves it; the saved home does not change)
      const rest = Number.isFinite(brain.restX) ? brain.restX : homeX;
      if (snap !== false && !carryLive && (b === 'home' || b === 'enter') && !anim.busy && Math.abs(anim.position.x - rest) > 0.3) anim.setPosition(rest);
      layoutDirty = false;
    }

    // [M2 P3] parallax correction c: keep the mean page position of the paws that stay planted fixed (I2)
    function pcReset() { for (let k = 0; k < 4; k++) { pcPrev[k] = NaN; pcWas[k] = false; } }
    function followEye(x, pull, dt) {
      if (!Number.isFinite(pl.eye)) pl.eye = x;
      if (pull > 0) pl.eye += clamp(x - pl.eye, -pull, pull);   // re-centre slowly while stepping on the spot
      // [M2 repair] while the planted paws stand far apart in depth (the turn out of the sit, U-turns) every cm the eye
      // moves drifts them apart on the page (~0.135 px per cm of eye travel and cm of depth): the eye then holds still
      // up to EYE_BAND_WIDE and catches up (<= EYE_CATCH cm/s faster than the root) once the paws are back in line
      if (dt > 0) {
        const band = pl.spread > SPREAD_WIDE ? EYE_BAND_WIDE : EYE_BAND, d = x - pl.eye;
        const v = Number.isFinite(pl.lastX) ? Math.abs(x - pl.lastX) / dt : 0; pl.lastX = x;
        const ex = Math.abs(d) - band;
        if (ex > 0) pl.eye += Math.sign(d) * Math.min(ex, (Math.min(v, 30) + EYE_CATCH) * dt);
      }
      if (x - pl.eye > EYE_BAND_WIDE) pl.eye = x - EYE_BAND_WIDE; else if (pl.eye - x > EYE_BAND_WIDE) pl.eye = x + EYE_BAND_WIDE;
    }
    function correct(dt) {
      const x = anim.position.x;
      if (carryLive) {
        // [M3] carried / dropping: no planted paws; the eye eases onto the root (τ 0.15 s) so the hanging kitten is seen
        // straight on, and c leaks to 0
        if (!Number.isFinite(pl.eye)) pl.eye = x;
        if (dt > 0) pl.eye += (x - pl.eye) * (1 - Math.exp(-dt / 0.15));
        if (x - pl.eye > EYE_BAND_WIDE) pl.eye = x - EYE_BAND_WIDE; else if (pl.eye - x > EYE_BAND_WIDE) pl.eye = x + EYE_BAND_WIDE;
        pl.lastX = x; pcX = x; pl.swing = true;
        const lk = PC_LEAK * dt; pl.c = pl.c > lk ? pl.c - lk : pl.c < -lk ? pl.c + lk : 0;
        return;
      }
      const still = dt > 0 && Math.abs(x - pcX) < EYE_STILL * dt;
      followEye(x, still && pl.swing ? EYE_PULL * dt : 0, dt);
      let swing = true;   // the leak runs only while a paw is off the floor: with all four planted it would move them
      if (typeof anim.contacts !== 'function' || !(Math.abs(x - pcX) < 2)) { pcX = x; pcReset(); pl.c = 0; pl.eye = x; }
      else {
        swing = false;
        pcX = x;
        anim.contacts(pcC);
        // [M2 repair] c keeps every planted paw's page drift since ITS touchdown inside +-PC_TOL: the drift of paw k is
        // e_k + c with e_k = (px - px@touchdown) - c@touchdown, so c is moved (<= PC_RATE px/frame) into the interval
        // that minimises the largest |e_k + c| (paws at different depths drift differently under the follow camera;
        // cancelling their mean, as before, left up to ~1.1 px on the deepest paw). Inside that interval c leaks to 0.
        let eMin = Infinity, eMax = -Infinity, jump = false;
        for (let k = 0; k < 4 && k < pcC.length; k++) {
          const c = pcC[k];
          pcQ[0] = c.x - pl.eye; pcQ[1] = c.y; pcQ[2] = c.z;
          const px = pl.eye * M.pxX + view.project(pcQ)[0] - pl.off;   // page x without c (canvas-left constant dropped)
          if (c.planted && pcWas[k] && Number.isFinite(pcPrev[k])) {
            if (Math.abs(px - pcPrev[k]) > PC_JUMP) jump = true;
            const e = px - pcA0[k] - pcC0[k]; if (e < eMin) eMin = e; if (e > eMax) eMax = e;
          } else if (c.planted) { pcA0[k] = px; pcC0[k] = NaN; }   // c@touchdown = this frame's final c (below)
          pcPrev[k] = px; pcWas[k] = !!c.planted;
          if (!c.planted) swing = true;
        }
        { let zl = Infinity, zh = -Infinity; for (let k = 0; k < 4 && k < pcC.length; k++) if (pcC[k].planted) { zl = Math.min(zl, pcC[k].z); zh = Math.max(zh, pcC[k].z); } pl.spread = zh > zl ? zh - zl : 0; }
        if (jump) { for (let k = 0; k < 4 && k < pcC.length; k++) if (pcWas[k]) { pcA0[k] = pcPrev[k]; pcC0[k] = pl.c; } }
        else if (eMax >= eMin) {
          const mid = -(eMax + eMin) / 2, slack = Math.max(0, PC_TOL - (eMax - eMin) / 2);
          const lk = PC_LEAK * dt;
          let want = pl.c > lk ? pl.c - lk : pl.c < -lk ? pl.c + lk : 0;
          want = clamp(want, mid - slack, mid + slack);
          pl.c += clamp(want - pl.c, -PC_RATE, PC_RATE);
        }
        for (let k = 0; k < 4 && k < pcC.length; k++) if (pcWas[k] && !(pcC0[k] === pcC0[k])) pcC0[k] = pl.c;
      }
      pl.swing = swing;
      if (!(pl.c === pl.c)) pl.c = 0;
      if (swing && eMinNone()) { const lk = PC_LEAK * dt; pl.c = pl.c > lk ? pl.c - lk : pl.c < -lk ? pl.c + lk : 0; }
      pl.c = clamp(pl.c, -PC_MAX, PC_MAX);
    }
    function eMinNone() { for (let k = 0; k < 4 && k < pcC.length; k++) if (pcC[k] && pcC[k].planted) return false; return true; }

    function place() {
      const x = anim.position.x;
      // lazy camera: the eye only follows the root once it is EYE_BAND cm away, so the first steps of a walk, U-turns
      // and the turn-out from the sit (when the paws stand far apart in depth) show no follow-camera parallax
      if (!carryLive) followEye(x);
      const e = (x - pl.eye) * M.pxX;
      pl.pageX = x * M.pxX + pl.b + pl.c;
      const target = pl.pageX - e - M.W / 2;
      // A13: the whole canvas inside the viewport when it fits, centred when it does not; the kitten keeps its page x
      // [M4 §3.14] placement mode 'edge' (enter / exit only): the canvas follows the kitten past the viewport edge
      const l = edgeMode ? target : M.vw >= M.W ? clamp(target, 0, M.vw - M.W) : (M.vw - M.W) / 2;
      const top0 = M.vh - M.groundY - FLOOR_LIFT * M.pxPerCm;
      if (carryLive) {
        // [M3 §3.8] the canvas rises with the root (device-px snapped by overlay.place) and never leaves the viewport top;
        // pl.rise = the snapped rise in cm (the pose keeps the remainder, the ground plane moves down by it)
        const d = window.devicePixelRatio || 1, base = Math.round(top0 * d) / d;
        overlay.place(l, top0 - clamp(anim.position.y * M.pxPerCm, 0, Math.max(0, base)));
        pl.rise = Math.max(0, (base - overlay.top) / M.pxPerCm);
      } else {
        overlay.place(l, top0);   // snapped to device px; [M2 repair] floor lifted
        pl.rise = 0;
      }
      const cap = Math.max(0, M.W / 2 - OFF_KEEP * M.pxPerCm);
      pl.off = edgeMode ? target - overlay.left : clamp(target - overlay.left, -cap - e, cap - e);   // the kitten (at off + e from the centre) stays in the canvas
      view.setImageOffset(pl.off, 0);
    }

    // ---------------------------------------------------------------- [M3] helpers: head / scruff on the page
    function headDist(x, y) {
      const h = headPage(); if (!h) return Infinity;
      const dx = x - h[0], dy = y - h[1];
      return Math.sqrt(dx * dx + dy * dy);
    }
    // the scruff (dorsal neck just behind the head, as the animator grabs it) in client px, from what is on screen
    function scruffPage(out) {
      const a = view.boneWorld('neck'), b = view.boneWorld('head');
      if (!a || !b) { out.x = overlay.left + M.W / 2 + pl.off; out.y = overlay.top + M.groundY - 12 * M.pxPerCm; return out; }
      sc[0] = a[0] + 0.75 * (b[0] - a[0]); sc[1] = a[1] + 0.75 * (b[1] - a[1]) + 1.6; sc[2] = a[2] + 0.75 * (b[2] - a[2]);
      const q = view.project(sc);
      out.x = overlay.left + q[0]; out.y = overlay.top + q[1];
      return out;
    }
    const gripStart = { x: 0, y: 0 };
    let gripStartOk = false;
    let brainFeat = null;
    function brainHas(f) {
      if (!brainFeat) { try { const bi = brain.info(); brainFeat = Array.isArray(bi && bi.features) ? bi.features.slice() : []; } catch (_) { brainFeat = []; } }
      return brainFeat.indexOf(f) >= 0;
    }

    // [M3 §3.8 App] while carried: pointer → scruff target (stage cm) through the grip spring, clamped; anim.dragTo
    function carryStep(dt, evs) {
      if (anim.state !== 'carried' || typeof anim.dragTo !== 'function') { grip.on = false; return; }
      const st = input.state;
      let px = st.x, py = st.y, have = !!input.has;
      for (let i = 0; i < evs.length; i++) {
        const e = evs[i];
        if ((e.type === 'drag-move' || e.type === 'drag-start') && Number.isFinite(e.x)) { px = e.x; py = e.y; have = true; }
      }
      if (!grip.on) {
        grip.on = true; grip.n++;
        const s0 = gripStartOk ? gripStart : scruffPage(gripStart);
        gripStartOk = false;
        grip.ox = have ? s0.x - px : 0; grip.oy = have ? s0.y - py : GRIP_DY; grip.vx = 0; grip.vy = 0;
        if (!have) { px = s0.x; py = s0.y - GRIP_DY; }
        grip.ty = NaN; grip.t = 0; grip.low0 = NaN;
        pcReset(); pl.c = 0;
      } else if (dt > 0) {
        grip.t += dt;
        // critically damped spring (exact step) of the offset toward (0, GRIP_DY)
        const ex = Math.exp(-GRIP_W * dt);
        let e = grip.ox, tmp = (grip.vx + GRIP_W * e) * dt;
        grip.vx = (grip.vx - GRIP_W * tmp) * ex; grip.ox = (e + tmp) * ex;
        e = grip.oy - GRIP_DY; tmp = (grip.vy + GRIP_W * e) * dt;
        grip.vy = (grip.vy - GRIP_W * tmp) * ex; grip.oy = GRIP_DY + (e + tmp) * ex;
      }
      if (!have) return;   // no pointer (a debug pickup): the animator keeps its target
      grip.px = px; grip.py = py;
      const w = brain.world;
      let tx = (px + grip.ox - pl.b - pl.c) / M.pxX;
      tx = clamp(tx, w.minX + SCRUFF_SIDE, Math.max(w.minX + SCRUFF_SIDE, w.maxX - SCRUFF_SIDE));
      // vertical: page y = vh − (FLOOR_LIFT + y)·pxPerCm + err, err = the perspective error of the camera at the scruff's
      // height in the (risen) canvas frame, so the scruff lands under the pointer, not only at the floor's scale
      const hS = Number.isFinite(grip.ty) ? grip.ty - pl.rise : 12;
      sc[0] = (Number.isFinite(grip.ty) ? grip.tx : tx) - pl.eye; sc[1] = hS; sc[2] = 0;
      let err = view.project(sc)[1] - (M.groundY - hS * M.pxPerCm);
      if (!(Math.abs(err) < 40)) err = 0;
      const hl = Number.isFinite(anim.hangLow) ? anim.hangLow : 15;
      // top: vh − 4.5 cm, and never so high that the head / ears (measured above the scruff on the previous frame) would
      // leave the viewport top (the ears of the hanging kitten reach ~5-8 cm above the scruff)
      let top = M.vh / M.pxPerCm - SCRUFF_TOP, low = hl + SCRUFF_LOW;
      if (Number.isFinite(grip.ty) && typeof anim.extents === 'function') {
        anim.extents(ext);
        // bottom: the lowest point (measured below the scruff on the previous frame) stays SCRUFF_LOW above the floor
        const below = grip.ty - (anim.position.y + ext.minY);
        if (below > 0 && below < 40) low = Math.max(low, below + SCRUFF_FLOOR);
        const above = anim.position.y + ext.maxY - grip.ty;
        if (above > 0 && above < 30) {
          // + the camera's perspective at the top point (it projects a few px higher than the linear scale says)
          const hT = grip.ty - pl.rise + above;
          sc[0] = grip.tx - pl.eye; sc[1] = hT; sc[2] = 0;
          let eT = view.project(sc)[1] - (M.groundY - hT * M.pxPerCm);
          if (!(Math.abs(eT) < 60)) eT = 0;
          top = Math.min(top, (M.vh + Math.min(0, eT)) / M.pxPerCm - FLOOR_LIFT - above - SCRUFF_HEADROOM);
        }
      }
      let ty = (M.vh - (py + grip.oy) + err) / M.pxPerCm - FLOOR_LIFT;
      // lift-off: a scruff picked up below the hang limit (a sitting kitten's scruff is ~9-10 cm high) is raised to it
      // over GRIP_LIFT s (smoothstep), never in one frame
      if (!Number.isFinite(grip.low0)) grip.low0 = ty;
      let lowE = low;
      if (grip.low0 < low && grip.t < GRIP_LIFT) { const u = grip.t / GRIP_LIFT, k = u * u * (3 - 2 * u); lowE = grip.low0 + (low - grip.low0) * k; }
      ty = clamp(ty, lowE, Math.max(lowE, top));
      grip.tx = tx; grip.ty = ty;
      anim.dragTo(tx, ty);
    }

    // ---------------------------------------------------------------- frame
    function frameStep(dt, doRender) {
      if (!mounted) return;
      const t0 = performance.now();
      simT += dt;
      frameN++;
      if (layoutDirty) layout();
      const evs = input.frame(dt, brain.moving);
      const ist = input.state;
      // cursor → stage cm look target (only when near the head; approximate head = canvas centre, ~10 cm up)
      ctx.over = input.over;
      ctx.cursor = null;
      if (input.has) {
        const hx = overlay.left + M.W / 2 + pl.off, hy = overlay.top + M.groundY - 10 * M.pxPerCm;
        const dx = input.x - hx, dy = input.y - hy;
        if (dx * dx + dy * dy < LOOK_RADIUS * LOOK_RADIUS) {
          cursorArr[0] = (input.x - pl.b - pl.c) / M.pxX;
          cursorArr[1] = (M.vh - FLOOR_LIFT * M.pxPerCm - input.y) / M.pxPerCm;
          cursorArr[2] = 18;
          ctx.cursor = cursorArr;
        }
      }
      // [M3 §1.4] cursorDist from the projected head (Infinity when the input says unknown / outside / blurred)
      ctx.cursorDist = typeof ist.cursorDist === 'number' ? ist.cursorDist : (input.has ? headDist(input.x, input.y) : Infinity);
      ctx.calm = ist.calm || null;
      ctx.pointerType = ist.pointerType !== undefined ? ist.pointerType : (ist.type || null);
      ctx.buttons = ist.buttons | 0;
      const ps = ist.pet;
      if (ps) {
        petCtx.active = !!ps.active; petCtx.level = Number(ps.level) || 0; petCtx.sessions = ps.sessions | 0;
        const h = ps.hand, hp = h && (h.point || (Number.isFinite(h.x) ? h : null));
        if (h && hp) {
          petHand.part = h.part || 'body';
          petHand.point = Array.isArray(hp) ? hp : null;
          petHand.x = Array.isArray(hp) ? hp[0] : hp.x; petHand.y = Array.isArray(hp) ? hp[1] : hp.y; petHand.z = Array.isArray(hp) ? hp[2] : hp.z;
          petCtx.hand = petHand;
        } else petCtx.hand = null;
        ctx.pet = petCtx;
      } else ctx.pet = null;
      // [M3] drag velocities in stage cm/s (extra fields; y up) for the drop; the scruff before a pickup
      for (let i = 0; i < evs.length; i++) {
        const e = evs[i];
        if (e.type === 'drag-move' || e.type === 'drag-end') { e.vxCm = (Number(e.vx) || 0) / M.pxX; e.vyCm = -(Number(e.vy) || 0) / M.pxPerCm; }
        else if (e.type === 'drag-start' && glOk) { scruffPage(gripStart); gripStartOk = true; }
      }
      brain.update(dt, evs, ctx);
      if (pendingHome === pendingHome) applyHome();
      if (edgeMode === 'enter') { edgeT += dt; if (brain.behaviour !== 'enter' || edgeT > ARRIVE_MAX) endEdge(); }
      // pet fallback: until the brain drives setPetting itself (feature 'brain-pet'), main feeds the input's stroke
      if (!brainHas('brain-pet') && typeof anim.setPetting === 'function') {
        if (petCtx.active && ctx.pet) { anim.setPetting(petCtx.level, petCtx.hand); petFed = true; }
        else if (petFed) { anim.setPetting(0, null); petFed = false; }
      }
      carryStep(dt, evs);
      if (purringNow) purrT += dt;
      const pose = anim.update(dt);
      // carry mode: carried, then the fall / landing of the drop, until the root is back on the floor
      const ast = anim.state, ay = anim.position.y;
      const wasCarry = carryLive;
      if (ast === 'carried') carryLive = true;
      else if (carryLive && !(ay > 0) && ast !== 'fall') carryLive = false;
      if (wasCarry !== carryLive) { pcReset(); pcX = anim.position.x; pl.c = 0; }
      correct(dt);
      place();
      S.copyPose(rpose, pose);
      rpose.pos[0] = anim.position.x - pl.eye;   // [M2] the camera follows the root lazily (EYE_BAND)
      if (carryLive) rpose.pos[1] = pose.pos[1] - pl.rise;   // [M3] the canvas carries the rise; the pose keeps the rest
      rnd.eye = pl.eye; rnd.rise = carryLive ? pl.rise : 0;
      view.setPose(rpose);
      poseStamp++;
      view.setGround(carryLive ? -pl.rise : 0);   // the floor (and its shadow) stays on the page floor
      if (brain.wanderActive && typeof anim.extents === 'function') {
        anim.extents(ext);
        const x = anim.position.x;
        brain.trackCanvas((x + ext.minX) * M.pxX + pl.b + pl.c, (x + ext.maxX) * M.pxX + pl.b + pl.c);
      }
      if (effects) fxTick(dt);
      overlay.setState(brain.label);
      const t1 = performance.now();
      cpuE += ((t1 - t0) - cpuE) * 0.05;
      if (doRender && glOk) view.render();
      if (edgeMode === 'exit') leaveStep(dt);
    }

    function applyHome() {
      const x = pendingHome; pendingHome = NaN;
      if (!Number.isFinite(x) || !(M.vwCm > 0)) return;
      homeFrac = clamp((x + pl.b / M.pxX) / M.vwCm, 0, 1);
      layout(false);   // new home + bounds; never snaps the kitten (it lands, then walks home)
      homeWrites++;
      try { onPositionChange({ x: homeFrac, facing: 0 }); } catch (_) { /* ignore */ }
    }
    function onHomeChange(x) { pendingHome = Number(x); }

    // ---------------------------------------------------------------- [M4 §3.14] arrive and leave at the page edge
    let edgeT = 0, leaveFaded = false, offSeen = false, leaveDone = null, leaveTimer = 0;
    const edgeInfo = { arrive: null, leave: null };
    /** root x (stage cm) with the walking envelope EDGE_OUT cm past the left (side -1) or right (side 1) edge */
    function outsideX(side) { return side < 0 ? -EDGE_OUT - pl.b / M.pxX : (M.vw - pl.b) / M.pxX + EDGE_OUT; }
    function nearestSide(x) { return x * M.pxX + pl.b <= M.vw / 2 ? -1 : 1; }
    /** the kitten's envelope fully past a viewport edge (page px from anim.extents; side or 0) */
    function offSide() {
      if (typeof anim.extents !== 'function') return 0;
      anim.extents(ext);
      const x = anim.position.x, l = (x + ext.minX) * M.pxX + pl.b + pl.c, r = (x + ext.maxX) * M.pxX + pl.b + pl.c;
      return r < -OFF_PAD ? -1 : l > M.vw + OFF_PAD ? 1 : 0;
    }
    /** Mount: walk in from the nearest edge (brain.enter → anim 'enter'), with a walk-pose pre-roll off-screen. */
    function startArrive() {
      if (reduced || typeof brain.enter !== 'function' || typeof anim.supports !== 'function' || !anim.supports('enter')) return false;
      const w = brain.world, toX = Number.isFinite(brain.restX) ? brain.restX : w.homeX;
      if (!(M.vwCm > 0) || w.maxX - w.minX < NARROW) return false;
      const side = nearestSide(toX), dir = -side, fromX = outsideX(side) - dir * ARRIVE_PRE;
      anim.setPosition(fromX);
      let ok = false;
      try { ok = brain.enter({ fromX, toX }) === true; } catch (_) { ok = false; }
      if (!ok) { anim.setPosition(w.homeX); return false; }
      edgeMode = 'enter'; edgeT = 0;
      let n = 0;
      for (; n < Math.round(ARRIVE_PRE_MAX * 60); n++) { anim.update(1 / 60); if (dir * (anim.position.x - fromX) >= ARRIVE_PRE - 0.05) break; }
      pl.eye = anim.position.x; pl.lastX = NaN; pcX = NaN; pcReset(); pl.c = 0;
      edgeInfo.arrive = { side, fromX, toX, preFrames: n + 1, x0: anim.position.x, off0: offSide() };
      return true;
    }
    function endEdge() {
      if (edgeMode === 'enter' && edgeInfo.arrive) { edgeInfo.arrive.endT = edgeT; edgeInfo.arrive.endX = anim.position.x; }
      edgeMode = null; pl.eye = anim.position.x; pcX = NaN; pcReset();
      if (pendingAdopt === pendingAdopt && visible && mounted) applyAdopt();   // a spot saved elsewhere during the walk-in
    }
    /** Unmount: walk out to the nearest edge when awake on the floor, else a 0.4 s fade. Returns the walk's toX or NaN. */
    function startLeave() {
      const bh = brain.behaviour, st = anim.state;
      const air = !!(anim.debug && anim.debug.R && anim.debug.R.air);
      const walk = visible && glOk && !reduced && !carryLive && !air && st !== 'carried' && st !== 'fall' && bh !== 'carry' && bh !== 'sleep'
        && typeof anim.supports === 'function' && anim.supports('exit') && M.vwCm > 0;
      const side = nearestSide(anim.position.x), toX = outsideX(side) + side * 4;   // aim beyond the line (no slow-down inside)
      // edgeX: the viewport edge in stage x as the kitten is placed (offset b and the parallax correction c included),
      // so the exit kind's `offscreen` event fires exactly when the envelope is past it
      const edgeX = ((side < 0 ? 0 : M.vw) - pl.b - pl.c) / M.pxX;
      let r;
      try { r = brain.exit(walk ? { toX, deadline: LEAVE_END, edgeX } : undefined); } catch (_) { r = undefined; }
      if (!walk) return NaN;
      if (r !== true) { try { anim.request('exit', { toX, deadline: LEAVE_END, edgeX }); } catch (_) { return NaN; } }
      edgeMode = 'exit'; edgeT = 0; leaveFaded = false; offSeen = false;
      edgeInfo.leave = { side, toX, edgeX, x0: anim.position.x, byBrain: r === true, endT: null, how: null };
      return toX;
    }
    function leaveStep(dt) {
      edgeT += dt;
      const off = offSeen || offSide() !== 0;
      if (off || edgeT >= LEAVE_END) { finishLeave(off ? 'offscreen' : 'deadline'); return; }
      if (!leaveFaded && edgeT >= LEAVE_FADE_AT) { leaveFaded = true; overlay.fade(0, LEAVE_FADE); }
    }
    function finishLeave(how) {
      if (edgeInfo.leave && !edgeInfo.leave.how) {
        edgeInfo.leave.how = how; edgeInfo.leave.endT = edgeT;
        try { edgeInfo.leave.opacity = Number(getComputedStyle(overlay.canvas).opacity); } catch (_) { /* ignore */ }
        edgeInfo.leave.off = offSide();
      }
      const d = leaveDone; leaveDone = null;
      if (d) d();
    }

    // ---------------------------------------------------------------- [M4 §3.15] tab return and cross-tab
    let hiddenAt = visible ? NaN : performance.now(), hiddenSkew = 0, pendingAdopt = NaN;
    const retInfo = { n: 0, last: null }, adoptInfo = { n: 0, last: null };
    const NO_EVENTS = [];
    const quietCtx = { cursor: null, over: false, hitNow: () => null, disarm: () => {}, cursorDist: Infinity, calm: null, pet: null, pointerType: null, buttons: 0 };
    /** sim pre-roll without rendering: brain + animator only (the pointer is unknown: the tab was away) */
    function preRoll(maxS, dt, until) {
      quietCtx.disarm = ctx.disarm || quietCtx.disarm; quietCtx.calm = (input.state && input.state.calm) || null;
      let t = 0;
      for (; t < maxS - 1e-9; t += dt) {
        brain.update(dt, NO_EVENTS, quietCtx);
        anim.update(dt);
        simT += dt;
        if (until && until()) { t += dt; break; }
      }
      return t;
    }
    function tabReturn(hiddenMs) {
      if (!mounted || edgeMode) return;
      const r = { hiddenMs: Math.round(hiddenMs), plan: 'none', adopt: null, preS: 0, label: null };
      if (pendingAdopt === pendingAdopt) r.adopt = applyAdopt();
      if (r.adopt !== 'walk') {
        // a loaf holds until the next request (anim.busy): it still counts as idle at home
        r.plan = returnPlan(hiddenMs, { behaviour: brain.behaviour, busy: (!!anim.busy && anim.state !== 'loaf') || brain.busy, state: anim.state });
        if (r.plan === 'loaf' && brain.request('loaf')) r.preS = preRoll(RETURN_LOAF_PRE, 1 / 60, null);
        else if (r.plan === 'sleep') {
          brain.request('quiet', { t: IDLE_QUIET_SLEEP, far: IDLE_FAR_SLEEP });
          if (brain.request('sleep')) { r.preS = preRoll(RETURN_SLEEP_MAX, 1 / 30, () => brain.label === 'sleep'); r.preS += preRoll(RETURN_SETTLE, 1 / 60, null); }
          else r.plan = 'none';
        } else r.plan = r.plan === 'loaf' ? 'none' : r.plan;
      }
      r.label = brain.label;
      retInfo.n++; retInfo.last = r;
      // the first visible frame shows the pre-rolled pose (placed and rendered now; rAF continues from it)
      try { frameStep(0, glOk); } catch (_) { /* ignore */ }
    }
    /** a spot saved in another tab (boot → handle.adoptPosition): walk there now if visible, else on return */
    function adoptPosition(pos) {
      const x = pos && Number.isFinite(pos.x) ? clamp(pos.x, 0, 1) : NaN;
      if (!mounted || !(x === x) || !(M.vwCm > 0)) return false;
      if (Math.abs(x - homeFrac) * M.vwCm <= ADOPT_MIN) { pendingAdopt = NaN; return 'same'; }
      pendingAdopt = x;
      if (visible && !edgeMode) return applyAdopt();
      return 'pending';
    }
    function applyAdopt() {
      const x = pendingAdopt; pendingAdopt = NaN;
      const r = { frac: x, homeX: null, result: false };
      adoptInfo.n++; adoptInfo.last = r;
      if (typeof brain.adoptHome !== 'function' || brain.behaviour === 'exit') { r.result = 'unsupported'; return r.result; }   // used at the next mount
      homeFrac = x;
      layout(false);   // new home + bounds, never snapping the kitten: it walks there (or adopts it at its next wake)
      r.homeX = brain.world.homeX;
      try { r.result = brain.adoptHome(brain.world.homeX); } catch (_) { r.result = false; }
      return r.result;
    }

    // [M3 B0 stub] effects context (§1.6); positions are projected only while hearts or z's can spawn
    function fxProject(out, name, name2) {
      const p = view.boneWorld(name); if (!p) return;
      if (name2) { const p2 = view.boneWorld(name2); if (p2) { p[0] = (p[0] + p2[0]) / 2; p[1] = (p[1] + p2[1]) / 2; p[2] = (p[2] + p2[2]) / 2; } }
      // fx layer frame = client px (the fx div sits at the fixed host origin; the canvas is translated by place())
      const q = view.project(p);
      out.x = overlay.left + q[0]; out.y = overlay.top + q[1];
    }
    function fxTick(dt) {
      const st = anim.state;
      fxCtx.purr = purringNow || st === 'purr'; fxCtx.asleep = st === 'sleep'; fxCtx.level = fxCtx.purr ? petLevel() : 0;
      fxCtx.side = anim.facing >= 0 ? 1 : -1; fxCtx.pxPerCm = M.pxPerCm; fxCtx.reduced = reduced;
      fxCtx.suppress = brain.behaviour === 'exit' || st === 'carried' || st === 'fall' || !!(anim.debug && anim.debug.R && anim.debug.R.air);
      fxCtx.minY = overlay.top + 2; fxCtx.vw = M.vw;   // particles stay inside the stage band and the viewport
      if (fxCtx.purr || fxCtx.asleep) { fxProject(fxCtx.crown, 'earL', 'earR'); fxProject(fxCtx.head, 'head'); }
      try { effects.tick(dt, fxCtx); } catch (_) { /* ignore */ }
      fxCtx.exhale = false;
    }

    function tick(now) {
      raf = 0;
      if (!mounted || manual) return;
      const dtMs = last ? now - last : 16.7;
      last = now;
      fpsE += (1000 / Math.max(1, dtMs) - fpsE) * 0.05;
      // [M3 §3.11] asleep: render (and update with the accumulated time) only every >= 49 ms of real time
      // [M4] awake, at home and not moving: about 30 fps (v1's battery fix); full rate for everything else
      const asleep = anim.state === 'sleep';
      const idleHome = !asleep && !carryLive && edgeMode === null && brain.behaviour === 'home' && !brain.moving;
      const g = gateInto(gateOut, asleep ? SLEEP_GATE : idleHome ? IDLE_GATE : 0, sleepAcc, dtMs);
      sleepAcc = g.acc;
      if (!g.render) { if (asleep) sleepSkips++; else idleSkips++; schedule(); return; }
      if (asleep) sleepRenders++; else if (idleHome) idleRenders++;
      const dt = clamp(g.dtMs / 1000, 0, asleep ? 0.1 : 0.05);
      if (autoQ && quality !== 'low') {
        slowT = dtMs > 26 && fpsE < 38 ? slowT + dt : Math.max(0, slowT - dt);
        if (slowT > 4) { quality = 'low'; view.setQuality('low'); view.resize(M.W, M.H, M.dpr); }
      }
      try {
        frameStep(dt, true);
      } catch (e) {
        if (!errorLogged) { errorLogged = true; console.error('[Mochi] frame failed:', (e && e.message) || e); }
      }
      schedule();
    }
    function schedule() {
      if (!raf && mounted && visible && glOk && !manual) raf = requestAnimationFrame(tick);
    }
    function stopLoop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }

    // ---------------------------------------------------------------- page events
    const added = [];
    function listen(t, ty, fn, op) { t.addEventListener(ty, fn, op); added.push([t, ty, fn, op]); stats.liveListeners++; }
    const onResize = () => { layoutDirty = true; if (manual || !raf) { try { layout(); place(); } catch (_) { /* ignore */ } } };
    const onVis = () => {
      const was = visible;
      visible = document.visibilityState !== 'hidden';
      if (!visible) { stopLoop(); if (was) hiddenAt = performance.now(); }
      else {
        // [M4 §3.15] back from hidden: adopt a spot saved in another tab, else pre-roll into the loaf / sleep — all
        // before the first visible frame (the sim was paused; the pre-roll runs here, inside visibilitychange)
        if (!was && Number.isFinite(hiddenAt)) { const ms = performance.now() - hiddenAt + hiddenSkew; hiddenSkew = 0; hiddenAt = NaN; tabReturn(ms); }
        last = 0; schedule();
      }
      // [M3 §3.11] hidden: the sim pauses, sound suspends (it fades the purr first); visible: resume only if a sound is due
      if (!visible) sndCall('suspend'); else if (purringNow) sndCall('resume');
    };
    const onPageHide = () => { if (visible) hiddenAt = performance.now(); visible = false; stopLoop(); };
    const onPageShow = () => {
      const was = visible;
      visible = document.visibilityState !== 'hidden';
      // [M4 §3.15] back from the back/forward cache: the same return rule as a hidden tab
      if (visible && !was && Number.isFinite(hiddenAt)) { const ms = performance.now() - hiddenAt + hiddenSkew; hiddenSkew = 0; hiddenAt = NaN; tabReturn(ms); }
      last = 0; schedule();
    };
    const onReduced = () => {
      reduced = !!(mql && mql.matches);
      brain.setReduced(reduced);
      if (typeof anim.setReducedMotion === 'function') anim.setReducedMotion(reduced);
    };
    listen(window, 'resize', onResize, false);
    listen(document, 'visibilitychange', onVis, false);
    listen(window, 'pagehide', onPageHide, false);
    listen(window, 'pageshow', onPageShow, false);
    if (mql && mql.addEventListener) listen(mql, 'change', onReduced, false);
    view.onContextLost(() => {
      if (!mounted) return;
      glOk = false;
      stopLoop();
      overlay.setInteractive(false);
      overlay.setVisible(false);
    });
    view.onContextRestored(() => {
      if (!mounted) return;
      glOk = true;
      overlay.setVisible(true);
      last = 0;
      schedule();
    });

    // [M3 §1.4] live settings for the brain (roam, sound): at mount and on every change
    function pushSettings() {
      if (typeof brain.setSettings === 'function') { try { brain.setSettings({ roam: !!settings.roam, sound: !!settings.sound }); } catch (_) { /* ignore */ } }
    }
    pushSettings();

    // ---------------------------------------------------------------- arrive (M1: fade in sitting)
    layout();
    // [M4 §3.14] walk in from the nearest edge (pre-rolled off-screen); reduced motion / no support: M1's fade-in sitting
    if (!startArrive()) {
      anim.setPosition(brain.world.homeX);
      anim.request('sit');
      for (let i = 0, n = Math.round(PREROLL * 60); i < n; i++) anim.update(1 / 60);
    }
    frameStep(0, true);
    overlay.fade(1, FADE);
    stats.mounts++;
    stats.liveInstances++;
    schedule();

    // ---------------------------------------------------------------- handle
    function point(name, dy) {
      const p = view.boneWorld(name);
      if (!p) return null;
      p[1] -= dy || 0;
      const q = view.project(p);
      return { x: Math.round((overlay.left + q[0]) * 10) / 10, y: Math.round((overlay.top + q[1]) * 10) / 10 };
    }

    function info() {
      const b = brain.info();
      const st = input.state;
      const pos = anim.position;
      return {
        state: brain.label,
        mounted,
        canvas: { x: overlay.left, y: overlay.top, width: M.W, height: M.H, imageOffset: Math.round(pl.off * 1000) / 1000 },
        placement: { pageX: pl.pageX, c: pl.c, off: pl.off, b: pl.b, eye: pl.eye, floorLiftPx: FLOOR_LIFT * M.pxPerCm },
        head: point('head', 0),
        body: point('spine2', 1.5),
        fps: Math.round(fpsE * 10) / 10,
        quality,
        anim: { state: anim.state, x: pos.x, z: pos.z || 0, facing: anim.facing, busy: !!anim.busy },
        home: { x: brain.world.homeX, frac: homeFrac },
        bounds: { minX: brain.world.minX, maxX: brain.world.maxX, vwCm: brain.world.vwCm, pxPerCm: M.pxPerCm, pxX: M.pxX },
        behaviour: b.behaviour,
        settling: b.settling,
        hover: { over: st.over, dwell: st.dwell, armed: st.armed, action: b.hover.action, extras: b.hover.extras,
          last: b.hover.last, count: b.hover.count },
        wander: { active: b.wander.active, t: b.wander.t, phase: b.wander.phase, mode: b.wander.mode,
          homeT: b.wander.homeT, count: b.wander.count, last: b.wander.last },
        reduced,
        interactive: input.interactive,
        clock: { manual, t: simT },
        frame: { cpuMs: Math.round(cpuE * 1000) / 1000, n: frameN },
        listeners: input.listeners + added.length,
        sound: sndInfo(),
        effects: fxInfo(),
        // [M3] brain fields (§1.4; absent with an M2 brain) and the App's own carry / sleep / input state
        features: b.features || [],
        idle: b.idle || null,
        pet: Object.assign({}, b.pet || {}, { input: st.pet ? { active: !!st.pet.active, level: st.pet.level, sessions: st.pet.sessions,
          part: st.pet.hand ? st.pet.hand.part : null } : null, fed: petFed, purring: purringNow, purrT: Math.round(purrT * 100) / 100 }),
        carry: Object.assign({}, b.carry || {}, { live: carryLive, carried: anim.state === 'carried', y: pos.y || 0, rise: pl.rise,
          risePx: Math.round(pl.rise * M.pxPerCm * 100) / 100, hangLow: anim.hangLow, grip: { on: grip.on, ox: grip.ox, oy: grip.oy, n: grip.n },
          target: grip.on ? { x: grip.tx, y: grip.ty } : null, homeWrites }),
        sleep: Object.assign({}, b.sleep || {}, { gate: { acc: sleepAcc, skips: sleepSkips, renders: sleepRenders } }),
        idleGate: { skips: idleSkips, renders: idleRenders },
        voice: b.voice || null,
        edge: { mode: edgeMode, t: edgeT, arrive: edgeInfo.arrive, leave: edgeInfo.leave, faded: leaveFaded },
        tabReturn: { n: retInfo.n, last: retInfo.last, hidden: !visible },
        adopt: { n: adoptInfo.n, last: adoptInfo.last, pending: pendingAdopt === pendingAdopt ? pendingAdopt : null },
        cursorDist: ctx.cursorDist,
        calm: st.calm || null,
      };
    }

    function teardown() {
      if (!mounted) return;
      mounted = false;
      stopLoop();
      if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = 0; }
      leaveDone = null;
      for (const [t, ty, fn, op] of added) { try { t.removeEventListener(ty, fn, op); } catch (_) { /* ignore */ } stats.liveListeners--; }
      added.length = 0;
      try { input.dispose(); } catch (_) { /* ignore */ }
      stats.liveListeners -= inputListeners - input.listeners;
      try { brain.dispose(); } catch (_) { /* ignore */ }
      for (const off of animOff) { try { off(); } catch (_) { /* ignore */ } }
      animOff.length = 0;
      try { if (effects) effects.dispose(); } catch (_) { /* ignore */ }
      try { if (sound) sound.dispose(); } catch (_) { /* ignore */ }
      try { view.dispose(); } catch (_) { /* ignore */ }
      overlay.dispose();
      stats.unmounts++;
      stats.liveInstances--;
      if (current === handle) current = null;
      if (MK.debug && MK.debug._handle === handle) MK.debug = null;
    }

    function unmount(uo) {
      if (unmountPromise) return unmountPromise;
      const animate = !uo || uo.animate !== false;
      if (!animate || !mounted) {
        teardown();
        unmountPromise = Promise.resolve();
        return unmountPromise;
      }
      overlay.setInteractive(false);
      // [M4 §3.14] walk off at the nearest edge (teardown on 'offscreen' / off-screen / 2.45 s / the 2.5 s timer);
      // carried, airborne, asleep, reduced or hidden: the 0.4 s fade
      startLeave();
      const walking = edgeMode === 'exit';
      if (!walking) overlay.fade(0, FADE);
      unmountPromise = new Promise((resolve) => {
        const done = () => { teardown(); resolve(); };
        leaveDone = done;
        leaveTimer = setTimeout(() => { leaveTimer = 0; if (edgeInfo.leave && !edgeInfo.leave.how) { edgeInfo.leave.how = 'timer'; edgeInfo.leave.endT = edgeT; } done(); },
          walking ? LEAVE_TIMER : Math.min(LEAVE_TIMER, FADE * 1000 + 60));
      });
      return unmountPromise;
    }

    function update(next) {
      if (!mounted) return;
      const s = normSettings(Object.assign({}, settings, next || {}));
      // [one kitten] the coat setting is ignored: always the peach kitten
      if (s.quality !== settings.quality) {
        autoQ = s.quality === 'auto';
        quality = autoQ ? 'medium' : qualityOf(s.quality);
        slowT = 0;
        view.setQuality(quality);
      }
      if (s.size !== settings.size) overlay.setSize(sizeK(s));
      if (sound && s.sound !== settings.sound) sound.setEnabled(!!s.sound);
      if (effects && s.effects !== settings.effects) effects.setEnabled(!!s.effects);
      settings = s;
      pushSettings();
      layout();
      place();
      if (manual || !raf) { try { frameStep(0, glOk); } catch (_) { /* ignore */ } }
    }

    const clock = {
      manual(on) {
        manual = on !== false;
        if (manual) stopLoop(); else { last = 0; schedule(); }
        return manual;
      },
      step(seconds, so) {
        so = so || {};
        const fps = so.fps || 60;
        const n = Math.max(1, Math.round((Number(seconds) || 0) * fps));
        for (let i = 0; i < n && mounted; i++) frameStep(1 / fps, so.render !== 'none' && (so.render === 'each' || i === n - 1));
        return info();
      },
      get t() { return simT; },
    };

    /** [M4 §1.7] cheap status for the popup ping: behaviour, label, asleep (state sleep / stir, as c.asleep) */
    function status() {
      const st = anim.state;
      const asleep = mounted && (st === 'sleep' || st === 'stir' || brain.label === 'sleep');
      return { behaviour: mounted ? brain.behaviour : 'off', label: brain.label, asleep };
    }

    const handle = {
      update,
      unmount,
      info,
      status,
      adoptPosition,
      get mounted() { return mounted; },
    };

    function bodyXY() { const b = point('spine2', 1.5) || { x: overlay.left + M.W / 2, y: overlay.top + M.groundY - 40 }; return b; }

    MK.debug = {
      _handle: handle,
      info,
      animator: anim,
      anim,
      sound,
      effects,
      view,
      brain,
      input,
      overlay,
      clock,
      stats,
      request(action, ro) {
        ro = ro || {};
        if (action === 'wander' || action === 'hover') {
          const ok = brain.request(action, ro);
          return Promise.resolve(ok);
        }
        if (action === 'moveTo') {
          homeFrac = clamp(Number(ro.x) || 0, 0, 1);
          layout();
          anim.setPosition(brain.world.homeX);
          place();
          onPositionChange({ x: homeFrac, facing: 0 });
          return Promise.resolve('done');
        }
        return anim.request(action, ro);
      },
      seed(n) { brain.seed(n); },
      vocal(kind, level) { return onVocal(kind, { level: level == null ? 1 : level }); },   // [M3] the brain's onVocal path
      sleepGate,
      returnPlan,
      /** [M4] tests: add ms to the next measured hidden time (a 3 / 12 min absence without waiting) */
      skewHidden(ms) { hiddenSkew += Number(ms) || 0; return hiddenSkew; },
      tabReturn(ms) { tabReturn(Number(ms) || 0); return retInfo.last; },
      adoptPosition,
      status,
      hover(x, y) { if (x === undefined) { const b = bodyXY(); x = b.x; y = b.y; } input.synth.move(x, y); },
      leave() { input.synth.leave(); },
      click(x, y) { if (x === undefined) { const b = bodyXY(); x = b.x; y = b.y; } input.synth.click(x, y); },
      // [M3] synthetic press / drag / release and strokes (input.synth; same code paths as real pointers)
      press(x, y, type) { if (x === undefined) { const b = bodyXY(); x = b.x; y = b.y; } if (input.synth.press) input.synth.press(x, y, type); },
      release(x, y) { if (input.synth.release) input.synth.release(x, y); },
      cancel() { if (input.synth.cancel) input.synth.cancel(); },
      stroke(so) { return input.synth.stroke ? input.synth.stroke(so) : undefined; },
      get head() { return info().head; },
    };
    return handle;
  }

  MK.App = {
    mount,
    get current() { return current; },
    stats,
    sleepGate,
    frameGate,
    returnPlan,
    SLEEP_GATE,
    IDLE_GATE,
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
