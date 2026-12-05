// app/interaction.js — MK.Interaction: pointer policy, hover dwell, click / drag / stroke detection (SPEC §3.4,
// DESIGN §2.1, review must-fix 1 and 9; M3 brief §1.3, §3.7, §3.8, §4.5).
//
//   const input = MK.Interaction.create({ overlay, hit, onPress, onGesture, head?, neckBaseY? })
//     hit(clientX, clientY) → { part, point:[x,y,z] stage cm, bone?, neckY? } | part | null   the App's hit test (rect
//                                                check + view.hitTest); called AT MOST ONCE PER FRAME by input.frame /
//                                                input.hitNow (a touch press adds one event-time test)
//     onPress()    every press on the kitten        onGesture()  mouse/pen pointerdown and touch pointerup on the kitten
//                                                                 (inside the user activation: main unlocks sound there)
//     head()       optional → [x, y] | {x, y} css px of the head (cursorDist, calm.nearMoveT); else input.setHead(x, y),
//                  else the canvas centre line 10 cm above the floor line
//     neckBaseY()  optional → stage-cm y of the neck base: a 'body' hit is a petting zone within 2.5 cm below it
//   input.frame(dt, moving) → events[]          drains the pointer state once per frame (sim time); `moving` = the body
//                                                is moving: only used to drop pointer-events when the body leaves a still
//                                                pointer (never to arm or disarm a hover)
//   events: hover-enter / hover-rest / hover-leave { x, y }
//           click { x, y, n }                    n = presses in the burst (within 1.2 s and 12 px of the first)
//           drag-start { x, y }                  mouse/pen: press on the kitten + move > 5 px; touch: > 8 px within 0.5 s
//           drag-move { x, y, vx, vy }           every frame while dragging (css px, px/s smoothed τ 35 ms)
//           drag-end { x, y, vx, vy, cancel }    exactly one per drag: pointerup (cancel false), pointercancel,
//                                                lostpointercapture, blur, hidden, pagehide, buttons 0 on a move, or 10 s
//                                                of pointer silence (cancel true)
//           pet-start { part } / pet-end         the stroke detector (MK.Interaction.strokeDetector)
//           prey { phase: 'scurry'|'freeze'|'gone', x, y, dx, why }   M4: the prey tracker (MK.Interaction.preyTracker;
//                                                dx = css px from the nose; gone why 'idle' = 3 s still, 'lost' = left the
//                                                band / pressed / blurred / onto the kitten); mouse/pen, bottom 90·s px band
//   input.hitNow() → part | null    input.hitInfo() → { part, point } | null    input.disarm()    input.setHead(x, y)
//   input.state → { has, x, y, over, dwell, pressed, type, armed, pointerType, buttons, cursorDist, dragging,
//                   pet: { active, level, hand: { part, point } | null, sessions },
//                   calm: { scrollT, keyT, selecting, nearMoveT } }          (one reused object; read, do not keep)
//   input.debug() → { touchCapture, features, simT, dragging, down, pet: {...}, burst, anchorPath, s }
//   input.synth.move / leave / click / press / release / cancel / stroke   synthetic pointer (same code paths)
//   input.listeners                              live listener count (leak checks)      input.dispose()
//
// Hover rules (sim time, dt-driven — no setTimeout):
//   * A hover is armed ONLY by a real pointermove (coordinates changed) that lands on the kitten. Body motion under
//     a still pointer never arms, disarms or resets the dwell.
//   * Dwell: the pointer rests (≤ 12 px from its anchor and < 40·s px of deadband path since it; a bigger move
//     re-anchors and restarts) with no button for 0.45 s → 'hover-rest' (once per hover). The dwell is frozen while a
//     stroke candidate (a qualifying or small reversal in the last 0.8 s) or a pet session lives.
//   * Leave: a pointermove landing off the kitten that stays off for 0.15 s, the pointer leaving the window, window
//     blur, the tab hidden, pagehide. A new hover then needs a new real pointermove onto the kitten.
//   * Click = press + release on the kitten without moving > 5 px (touch: tap < 0.5 s). A press freezes the dwell
//     and ends a pet session.
// Touch (frozen gating, §1.3): a non-passive capture touchstart on window is installed while
// matchMedia('(any-pointer: coarse)') matches or navigator.maxTouchPoints > 0 (re-evaluated on the query's change);
// a touch on the kitten is taken from the window pointerdown (rect check + hit) and its touchstart is
// preventDefault-ed, so the page does not scroll. Long-press 0.5 s within 10 px on head/back → pet ("noticed"),
// never a carry.
(function (MK) {
  'use strict';

  const DWELL = 0.45;
  const DRIFT = 12;
  const LEAVE_GRACE = 0.15;
  const CLICK_SLOP = 5;
  const TAP_MS = 500;
  const TAP_S = 0.5;
  const TOUCH_SLOP = 8;
  const LONG_PRESS = 0.5;
  const LONG_DRIFT = 10;
  const BURST_T = 1.2;
  const BURST_R = 12;
  const DRAG_TAU = 0.035;
  const WATCHDOG = 10;
  const NEAR_RADIUS = 400;
  const ANCHOR_PATH = 40;
  const DEADBAND = 2;
  const CALM_NEVER = 1e9;

  // ================================================================ stroke detector (pure; brief §3.7, touch STUDY §3.1)
  // const d = MK.Interaction.strokeDetector.create({ s })      s = pxPerCm / 9.6 (px thresholds scale with the size)
  // d.sample(x, y, t, inZone)    one pointer sample (css px, sim seconds); inZone = the hit is a petting zone
  // d.update(t) → d.state        once per frame after the samples: { active, level, started, ended, sessions,
  //                               reversals, candidate, soft, path, lastMotionT }
  // d.press(t) / d.blur(t)       a press or blur ends a session at once (the 0.10 s release ramp starts)
  // d.holdStart(t) / d.holdEnd(t)  touch long-press "noticed" → session at L 0.45 (≤ 3 s without strokes); finger up
  // d.reset()
  // No allocation per sample or update (ring buffers).
  const SD = Object.freeze({
    TAU: 0.04, VMIN: 40, VMAX: 1600, LEG_DIR: 3, EXC_MIN: 14, EXC_MAX: 260, INT_MIN: 0.12, INT_MAX: 1.2,
    WIN: 1.5, NREV: 2, PATH: 90, MEAN_MAX: 1200, COVER: 0.6, NEAR: 14, NEAR_T: 0.35,
    LVL_OFF: 40, LVL_SPAN: 160, LVL_MIN: 0.35, ATTACK: 0.15, GRACE: 0.30, RELEASE: 0.10, CAND_T: 0.8,
    TOUCH_REV: 1, TOUCH_PATH: 60, TOUCH_REST: 0.45, TOUCH_REST_T: 3,
    SOFT_EXC: 9, FLIP_DB: 8, GAP: 0.3, DT_CAP: 0.05,
  });

  function createStroke(o) {
    const s = (o && o.s > 0) ? o.s : 1;
    const N = 256, RN = 32;
    const rt = new Float64Array(N), rx = new Float32Array(N), ry = new Float32Array(N), rseg = new Float32Array(N);
    const rdt = new Float32Array(N), rzone = new Uint8Array(N), rnear = new Uint8Array(N);
    let head = 0, count = 0;
    const revT = new Float64Array(RN);
    let revHead = 0, revCount = 0;
    let have = false, lx = 0, ly = 0, lt = 0, vx = 0, vy = 0;
    // legs: from the last turn point; excursion = the leg's farthest point from it
    let wasZone = false, turnX = 0, turnY = 0, turnT = 0, legMax = 0, legX = 0, legY = 0, legN = 0;
    let softT = -1e9, lastZoneT = -1e9, lzx = 0, lzy = 0, lastNearT = -1e9, lastMotionT = -1e9;
    let active = false, level = 0, sessions = 0, lastUpd = NaN;
    let hold = false, holdT0 = 0, pStart = false, pEnd = false;
    const st = { active: false, level: 0, started: false, ended: false, sessions: 0, reversals: 0, candidate: false,
      soft: false, path: 0, lastMotionT: -1e9, hold: false };

    function push(t, x, y, seg, dt, zone, near) {
      rt[head] = t; rx[head] = x; ry[head] = y; rseg[head] = seg; rdt[head] = dt; rzone[head] = zone; rnear[head] = near;
      head = (head + 1) % N;
      if (count < N) count++;
    }
    // the release ramp runs from the nominal end time (grace expiry, near-zone expiry, press, blur), not the frame
    // that noticed it, so L reaches 0 at last motion + 0.30 + 0.10 s whatever the frame rate
    let rel0 = 0, relT0 = 0;
    function endSession(tEnd) {
      if (!active) return;
      active = false;
      pEnd = true;
      rel0 = level; relT0 = tEnd;
    }
    const api = {
      sample(x, y, t, inZone) {
        inZone = !!inZone;
        if (!have || t - lt > SD.GAP) {
          have = true; vx = 0; vy = 0;
          lx = x; ly = y; lt = t;
          turnX = x; turnY = y; turnT = t; legMax = 0; legX = x; legY = y; legN = 0; wasZone = inZone;
          if (inZone) { lastZoneT = t; lzx = x; lzy = y; lastNearT = t; }
          push(t, x, y, 0, 0, inZone ? 1 : 0, inZone ? 1 : 0);
          return;
        }
        const dt = Math.max(t - lt, 1e-3);
        const seg = Math.hypot(x - lx, y - ly);
        const a = 1 - Math.exp(-dt / SD.TAU);
        vx += ((x - lx) / dt - vx) * a;
        vy += ((y - ly) / dt - vy) * a;
        const speed = Math.hypot(vx, vy);
        const nearGeom = !inZone && t - lastZoneT < SD.WIN && Math.hypot(x - lzx, y - lzy) <= SD.NEAR * s;
        const nearRecent = nearGeom && t - lastZoneT < SD.NEAR_T;
        if (inZone) { lastZoneT = t; lzx = x; lzy = y; }
        const zoneish = inZone || nearRecent;
        if (inZone || nearGeom) lastNearT = t;
        const counted = zoneish && speed >= SD.VMIN * s && speed <= SD.VMAX * s ? seg : 0;
        if (counted > 0) lastMotionT = t;
        lx = x; ly = y; lt = t;
        push(t, x, y, counted, Math.min(dt, SD.DT_CAP), zoneish ? 1 : 0, (inZone || nearGeom) ? 1 : 0);
        if (zoneish && !wasZone) { turnX = x; turnY = y; turnT = t; legMax = 0; legX = x; legY = y; legN = 0; vx = 0; vy = 0; }  // a leg starts in the zone (the jump onto it is not a stroke)
        wasZone = zoneish;
        const dl = Math.hypot(x - turnX, y - turnY);
        if (dl >= legMax) { legMax = dl; legX = x; legY = y; }
        legN++;
        // a turn: the smoothed velocity points back along the leg (turn point → its farthest point). The leg is its own
        // stroke axis, so horizontal, vertical, diagonal strokes turn at each end and a circular rub every half turn.
        if (legMax >= SD.LEG_DIR * s) {
          const along = (vx * (legX - turnX) + vy * (legY - turnY)) / legMax;
          if (along < -SD.FLIP_DB * s) {
            const exc = legMax, iv = t - turnT;
            const okIv = iv >= SD.INT_MIN && iv <= SD.INT_MAX;
            if (zoneish && okIv && exc >= SD.EXC_MIN * s && exc <= SD.EXC_MAX * s) {
              revT[revHead] = t; revHead = (revHead + 1) % RN; if (revCount < RN) revCount++;
            }
            // a small continuous scrub (≥ 3 samples per leg; discrete jumps are not a scrub) freezes the dwell
            if (okIv && legN >= 3 && exc >= SD.SOFT_EXC * s && exc <= SD.EXC_MAX * s) softT = t;
            turnX = legX; turnY = legY; turnT = t; legMax = Math.hypot(x - legX, y - legY); legX = x; legY = y; legN = 0;
          }
        }
      },
      update(t) {
        const dt = Number.isFinite(lastUpd) ? Math.max(0, t - lastUpd) : 0;
        lastUpd = t;
        // window statistics
        let path = 0, path1 = 0, zoneDt = 0, nearDt = 0, totDt = 0;
        for (let k = 0, i = (head - 1 + N) % N; k < count; k++, i = (i - 1 + N) % N) {
          if (rt[i] <= t - SD.WIN) break;
          path += rseg[i];
          if (rt[i] > t - 1) path1 += rseg[i];
          totDt += rdt[i];
          if (rzone[i]) zoneDt += rdt[i];
          if (rnear[i]) nearDt += rdt[i];
        }
        let revs = 0, cand = false;
        for (let k = 0, i = (revHead - 1 + RN) % RN; k < revCount; k++, i = (i - 1 + RN) % RN) {
          if (revT[i] <= t - SD.WIN) break;
          revs++;
          if (revT[i] > t - SD.CAND_T) cand = true;
        }
        const recent = t - lastMotionT < SD.GRACE;
        if (!active && recent) {
          const mean = zoneDt > 0 ? path / zoneDt : 0;
          const cover = totDt > 0 ? nearDt / totDt : 0;
          const enough = hold ? (revs >= SD.TOUCH_REV || path >= SD.TOUCH_PATH * s) : (revs >= SD.NREV && path >= SD.PATH * s);
          if (enough && mean >= SD.VMIN * s && mean <= SD.MEAN_MAX * s && cover >= SD.COVER) {
            active = true; sessions++; pStart = true; level = Math.max(level, SD.LVL_MIN);
          }
        }
        if (active) {
          let target = Math.min(1, Math.max(SD.LVL_MIN, (path1 - SD.LVL_OFF * s) / (SD.LVL_SPAN * s)));
          const restFrom = Math.max(lastMotionT, holdT0);
          if (hold && !recent && t - restFrom < SD.TOUCH_REST_T) target = Math.max(target, SD.TOUCH_REST);   // a resting finger = gentle petting
          level += (target - level) * (1 - Math.exp(-dt / SD.ATTACK));
          if (hold) {
            if (!recent && t - restFrom >= SD.TOUCH_REST_T) endSession(restFrom + SD.TOUCH_REST_T);
          } else if (!recent) {
            endSession(lastMotionT + SD.GRACE);
          } else if (t - lastNearT > SD.NEAR_T) {
            endSession(lastNearT + SD.NEAR_T);
          }
        }
        if (!active && level > 0) level = Math.max(0, rel0 * (1 - Math.max(0, t - relT0) / SD.RELEASE));
        st.active = active; st.level = level; st.sessions = sessions; st.reversals = revs; st.candidate = cand;
        st.soft = t - softT < SD.CAND_T; st.path = path; st.lastMotionT = lastMotionT; st.hold = hold;
        st.started = pStart; st.ended = pEnd; pStart = false; pEnd = false;
        return st;
      },
      press(t) { endSession(t); revCount = 0; softT = -1e9; lastMotionT = -1e9; },
      blur(t) { endSession(t); revCount = 0; softT = -1e9; lastMotionT = -1e9; hold = false; have = false; },
      holdStart(t) {
        hold = true; holdT0 = t;
        if (!active) { active = true; sessions++; pStart = true; level = Math.max(level, SD.LVL_MIN); }
      },
      holdEnd(t) {
        if (!hold) return;
        hold = false;
        if (active) { lastMotionT = Math.max(lastMotionT, t); lastNearT = t; }
      },
      reset() {
        head = 0; count = 0; revHead = 0; revCount = 0; have = false; active = false; level = 0; hold = false; pStart = pEnd = false;
        softT = -1e9; lastZoneT = -1e9; lastNearT = -1e9; lastMotionT = -1e9; lastUpd = NaN; wasZone = false;
      },
      get state() { return st; },
      get s() { return s; },
    };
    return api;
  }
  // ================================================================ the input
  // ================================================================ prey tracker (pure; M4 brief §3.12, §5.3 step 1)
  // const p = MK.Interaction.preyTracker.create({ s })   s = pxPerCm / 9.6 (px thresholds scale with the size)
  // p.sample(t, x, y)        one pointer sample per frame with a real move, taken only while the pointer is an eligible
  //                           prey (band, mouse/pen, no button, focused, off the kitten); the caller resets otherwise
  // p.update(t, x, y, inRange) → 'scurry' | 'freeze' | 'gone' | null    once per frame, after the sample
  //    scurry: ≥ 100·s px of path within 1.0 s with one frame segment > 150·s px/s (all in the band, ≥ 70 % of it
  //            horizontal: along the floor);
  //    freeze: then < 30·s px/s for 0.35 s, at a spot 50-400·s px horizontally from the nose (inRange);
  //    gone:   an armed prey (scurry or freeze) not refreshed for 3 s, or reset() while armed.
  // p.reset(t) → 'gone' | null   the pointer stopped being an eligible prey (left the band, pressed, blurred, ...)
  // p.state → { phase, x, y, t, path, segV }      ring buffer of 90 entries (1.5 s at 60 Hz); no allocation.
  const PR = Object.freeze({ BAND: 90, NEAR: 50, FAR: 400, PATH: 100, WIN: 1.0, SEG_V: 150, FREEZE_V: 30, FREEZE_T: 0.35,
    ARM_T: 3, RING: 90, KEEP: 1.5, HORIZ: 0.7, DWELL: 1.0, GAP: 0.4 });
  function createPrey(o) {
    const s = (o && o.s > 0) ? o.s : 1;
    const N = PR.RING;
    const rt = new Float64Array(N), rx = new Float32Array(N), ry = new Float32Array(N), rv = new Float32Array(N);
    let head = 0, n = 0;             // ring: oldest at (head - n) mod N
    let phase = null, lastFastT = -1e9, armT = -1e9, lastMoveT = -1e9, inSince = -1, outStart = -1, outT = -1;   // inSince: band entry (sim s); gaps ≤ GAP s are bridged
    const st = { phase: null, x: 0, y: 0, t: 0, path: 0, segV: 0, why: null };
    function clear() { n = 0; }
    function sample(t, x, y) {
      let v = 0;
      if (n > 0) {
        const j = (head - 1 + N) % N, dt = t - rt[j];
        if (dt > 1e-4) v = Math.hypot(x - rx[j], y - ry[j]) / dt;
        else if (dt >= 0) { rx[j] = x; ry[j] = y; return; }   // same instant: keep the newest point
      }
      rt[head] = t; rx[head] = x; ry[head] = y; rv[head] = v;
      head = (head + 1) % N; if (n < N) n++;
      // drop entries older than KEEP
      while (n > 1 && t - rt[(head - n + N) % N] > PR.KEEP) n--;
      lastMoveT = t;
      if (v >= PR.FREEZE_V * s) lastFastT = t;
    }
    function scurryNow(t) {
      let path = 0, hpath = 0, maxV = 0;
      for (let k = n - 1; k >= 1; k--) {
        const i = (head - n + k + N) % N, j = (i - 1 + N) % N;
        if (t - rt[j] > PR.WIN) break;
        path += Math.hypot(rx[i] - rx[j], ry[i] - ry[j]);
        hpath += Math.abs(rx[i] - rx[j]);
        if (rv[i] > maxV) maxV = rv[i];
      }
      st.path = path; st.segV = maxV;
      // a prey runs ALONG the floor: ≥ 70 % of the path horizontal (a reach down to a link at the bottom is not prey)
      return path >= PR.PATH * s && maxV > PR.SEG_V * s && hpath >= PR.HORIZ * path;
    }
    function update(t, x, y, inRange) {
      if (outStart >= 0) { if (outT - outStart > PR.GAP) inSince = t; outStart = -1; }
      if (inSince < 0) inSince = t;
      const fresh = lastMoveT === t;
      if (fresh && scurryNow(t) && (phase !== 'scurry')) {
        phase = 'scurry'; armT = t; st.x = x; st.y = y; st.t = t; st.phase = phase;
        return 'scurry';
      }
      if (phase === 'scurry') {
        if (fresh && lastFastT === t) armT = t;            // still running: the arm stays fresh
        if (t - lastFastT >= PR.FREEZE_T && inRange) {
          // M4 fix: a teasing pointer plays IN the band; a reader's cursor only passes through it. The pointer must have
          // been in the band ≥ DWELL s when the prey freezes, else the arm is dropped (verifier rtrace: 1-7 false hunts/10 min).
          if (t - inSince < PR.DWELL) return reset(t, 'short');
          phase = 'freeze'; armT = t; st.x = x; st.y = y; st.t = t; st.phase = phase; clear();
          return 'freeze';
        }
        if (t - armT >= PR.ARM_T) return reset(t, 'idle');
      } else if (phase === 'freeze') {
        if (fresh) armT = t;
        if (t - armT >= PR.ARM_T) return reset(t, 'idle');
      }
      return null;
    }
    function reset(t, why) {
      clear();
      if (why !== 'short') { if (outStart < 0) outStart = t; outT = t; }
      if (!phase) return null;
      phase = null; st.phase = null; st.t = t; st.why = why || 'lost';
      return 'gone';
    }
    return { sample, update, reset, get state() { return st; }, get phase() { return phase; } };
  }

  function create(opts) {
    const overlay = opts.overlay;
    const canvas = overlay.canvas;
    const hitFn = opts.hit;
    const onPress = opts.onPress || null;
    const onGesture = opts.onGesture || null;
    const headFn = typeof opts.head === 'function' ? opts.head : null;
    const neckFn = typeof opts.neckBaseY === 'function' ? opts.neckBaseY : null;
    const win = window, doc = document;
    const nav = win.navigator || globalThis.navigator || null;
    const scale = () => ((overlay.H > 0 ? overlay.H : 240) / 240);
    const det = createStroke({ s: scale() });
    let detS = det.s;
    let stroke = det;
    let prey = createPrey({ s: det.s }), preyOnKitten = false, preyMoved = false;

    let simT = 0;                    // sim time (sum of frame dt): every timer here runs on it
    // pointer
    let has = false, px = 0, py = 0, ptype = 'mouse', buttons = 0, lastType = null;
    let moveDirty = false;           // a real pointermove since the last frame
    // samples since the last frame (coalesced events included), for the stroke detector
    const SN = 64;
    const sx = new Float32Array(SN), sy = new Float32Array(SN), stt = new Float64Array(SN);
    let sn = 0;
    // hover
    let over = false, dwell = 0, restFired = false, missT = -1, ax = 0, ay = 0;
    let fx = 0, fy = 0, anchorPath = 0;   // deadband-filtered pointer + its path since the anchor (dwell re-anchor)
    let suppress = null;             // {x, y}: no hover arming until the pointer moved > DRIFT from here
    // press / drag
    let down = null;                 // { id, x, y, type, t0, moved, viaWin, hold, silence }
    let pressed = false;             // any button down anywhere (freezes the dwell)
    let dragging = false, dvx = 0, dvy = 0, dlx = 0, dly = 0;
    let swallowUntil = -1;           // event timeStamp (ms) until which a page click is swallowed (after a moved press)
    let burst = null;                // { t0, x, y, n }: click bursts (§0.1: presses within 1.2 s, within 12 px)
    // per-frame hit cache
    let hitFrame = -1, frameNo = 0, lastHit = null, lastPoint = null, lastBone = null, lastNeck = null;
    let interactive = false;
    let restCheck = false;           // one hit test when the body stops moving under a still pointer
    // pet
    let petHandPart = null;
    const petHand = { part: null, point: [0, 0, 0] };
    // calm
    let scrollT = CALM_NEVER, keyT = CALM_NEVER, nearMoveT = CALM_NEVER, selecting = false;
    let scrolled = false, keyed = false, selDirty = false;
    let headX = NaN, headY = NaN, headSet = false;
    let touchOn = false, mql = null;
    const events = [];
    const pendingEvents = [];
    let disposed = false;
    const added = [];

    function listen(target, type, fn, o) {
      target.addEventListener(type, fn, o);
      added.push([target, type, fn, o]);
    }
    function unlisten(target, type, fn) {
      for (let i = 0; i < added.length; i++) {
        const a = added[i];
        if (a[0] === target && a[1] === type && a[2] === fn) {
          try { target.removeEventListener(type, fn, a[3]); } catch (_) { /* ignore */ }
          added.splice(i, 1);
          return;
        }
      }
    }

    function setInteractive(on) {
      on = !!on;
      interactive = on;
      overlay.setInteractive(on);
    }
    function setCursor(kind) { if (typeof overlay.setCursor === 'function') overlay.setCursor(kind); }

    function takeHit(r) {
      if (r && typeof r === 'object') {
        lastHit = r.part || null; lastPoint = r.point || null; lastBone = r.bone || null;
        lastNeck = typeof r.neckY === 'number' ? r.neckY : null;
      } else {
        lastHit = r || null; lastPoint = null; lastBone = null; lastNeck = null;
      }
    }
    function hitNow() {
      if (hitFrame === frameNo) return lastHit;
      hitFrame = frameNo;
      takeHit(has ? hitFn(px, py) : null);
      return lastHit;
    }
    /** petting zone (§3.7): head, back, or body within 2.5 cm below the neck base (not tail, not leg) */
    function inZone() {
      if (lastHit === 'head' || lastHit === 'back') return true;
      if (lastHit !== 'body') return false;
      let ny = lastNeck;
      if (ny === null && neckFn) { try { const v = neckFn(); if (typeof v === 'number') ny = v; } catch (_) { /* ignore */ } }
      if (lastPoint && ny !== null) return lastPoint[1] >= ny - 2.5;
      return !!lastBone && /^(neck|scapula|chest)/.test(lastBone);
    }
    function headPoint() {
      if (headFn) {
        try {
          const h = headFn();
          if (h) { headX = Array.isArray(h) ? h[0] : h.x; headY = Array.isArray(h) ? h[1] : h.y; return Number.isFinite(headX); }
        } catch (_) { /* ignore */ }
        return false;
      }
      if (headSet) return Number.isFinite(headX);
      const l = overlay.left, t = overlay.top, W = overlay.W, H = overlay.H;
      if (!(Number.isFinite(l) && Number.isFinite(t) && W > 0 && H > 0)) return false;
      headX = l + W / 2; headY = t + H * 11 / 25;      // ≈ the canvas centre line, 10 cm above the floor line
      return true;
    }

    function leave() {
      if (over) {
        over = false;
        pendingEvents.push({ type: 'hover-leave', x: px, y: py });
      }
      dwell = 0; restFired = false; missT = -1; anchorPath = 0;
    }

    // ---------------------------------------------------------------- drags
    function startDrag(x, y) {
      down.moved = true;
      dragging = true;
      dvx = 0; dvy = 0; dlx = x; dly = y;
      down.silence = 0;
      setCursor('grabbing');
      pendingEvents.push({ type: 'drag-start', x, y });
    }
    /** ends the press; a drag gets exactly one drag-end (cancel = not a plain pointerup) */
    function endPress(x, y, cancel, ts) {
      const d = down;
      down = null;
      if (!d) return;
      if (d.hold) stroke.holdEnd(simT);
      if (!d.moved) return;
      dragging = false;
      setCursor('grab');
      pendingEvents.push({ type: 'drag-end', x, y, vx: dvx, vy: dvy, cancel: !!cancel });
      if (!cancel) swallowUntil = (typeof ts === 'number' ? ts : 0) + 400;
    }
    function startPress(e, viaWin) {
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, type: e.pointerType || 'mouse', t0: simT, moved: false,
        viaWin: !!viaWin, hold: false, silence: 0 };
      pressed = true;
      ptype = e.pointerType || 'mouse'; lastType = ptype;
      has = true; px = e.clientX; py = e.clientY;
      stroke.press(simT);
      if (onPress) { try { onPress(); } catch (_) { /* ignore */ } }
    }
    function emitClick(x, y, extra) {
      const t0 = down ? down.t0 : simT;
      if (burst && t0 - burst.t0 <= BURST_T && Math.hypot(x - burst.x, y - burst.y) <= BURST_R) burst.n++;
      else burst = { t0, x, y, n: 1 };
      const ev = { type: 'click', x, y, n: burst.n };
      if (extra) ev.synthetic = true;
      pendingEvents.push(ev);
    }

    // ---------------------------------------------------------------- raw events
    let mx = NaN, my = NaN;          // last pointermove coordinates (kept across blur: a same-place move is not real)
    function moveTo(x, y, type, btns, tSample) {
      const changed = !(Math.abs(x - mx) <= 0.5 && Math.abs(y - my) <= 0.5);
      mx = x; my = y;
      has = true;
      px = x; py = y;
      if (type) { ptype = type; lastType = type; }
      buttons = btns | 0;
      if (changed) {
        moveDirty = true;
        if (sn === SN) { sn--; for (let i = 0; i < sn; i++) { sx[i] = sx[i + 1]; sy[i] = sy[i + 1]; stt[i] = stt[i + 1]; } }
        sx[sn] = x; sy[sn] = y; stt[sn] = typeof tSample === 'number' ? tSample : NaN; sn++;
        if (over) {                  // deadband (2·s px) path since the dwell anchor: jitter adds ~nothing, a scrub adds its travel
          const r = DEADBAND * detS, d = Math.hypot(x - fx, y - fy);
          if (d > r) { const k = (d - r) / d; fx += (x - fx) * k; fy += (y - fy) * k; anchorPath += d - r; }
        }
      }
      if (suppress && Math.hypot(x - suppress.x, y - suppress.y) > DRIFT) suppress = null;
      if (down) {
        down.silence = 0;
        const dist = Math.hypot(x - down.x, y - down.y);
        if (!down.moved && !down.hold) {
          if (down.type === 'touch') {
            if (dist > TOUCH_SLOP && simT - down.t0 < LONG_PRESS) startDrag(x, y);
          } else if (dist > CLICK_SLOP) {
            startDrag(x, y);
          }
        }
      }
    }

    function onMove(e) {
      if (!e.isPrimary && e.pointerType !== 'mouse') return;
      if (down && e.pointerId === down.id && e.pointerType !== 'touch' && (e.buttons | 0) === 0) {
        // the button is up but no pointerup reached us (released outside, devtools, ...): end the press now
        endPress(e.clientX, e.clientY, true);
        pressed = false;
      }
      if (typeof e.getCoalescedEvents === 'function' && !down) {
        let list = null;
        try { list = e.getCoalescedEvents(); } catch (_) { list = null; }
        if (list && list.length > 1) {
          for (let i = 0; i < list.length - 1; i++) moveTo(list[i].clientX, list[i].clientY, e.pointerType, e.buttons);
        }
      }
      moveTo(e.clientX, e.clientY, e.pointerType, e.buttons);
    }
    function kittenAt(x, y) {
      const l = overlay.left, t = overlay.top, W = overlay.W, H = overlay.H;
      if (Number.isFinite(l) && Number.isFinite(t) && W > 0 && H > 0 && !(x >= l && y >= t && x <= l + W && y <= t + H)) return null;
      let r = null;
      try { r = hitFn(x, y); } catch (_) { r = null; }
      return r;
    }
    function onWinDown(e) {
      pressed = true;
      if (e.pointerType) { ptype = e.pointerType; lastType = e.pointerType; }
      buttons = e.buttons | 0;
      stroke.press(simT);
      if (e.pointerType === 'touch' && e.isPrimary !== false && !down) {
        // touch never hovers, so the canvas is usually pointer-events: none: the window sees the press (§1.3)
        if (kittenAt(e.clientX, e.clientY)) { startPress(e, true); setInteractive(true); }
      }
    }
    function onWinUp(e) {
      pressed = false;
      buttons = e.buttons | 0;
      if (!down || !down.viaWin || e.pointerId !== down.id) return;
      const d = down;
      if (onGesture) { try { onGesture(); } catch (_) { /* ignore */ } }
      if (d.moved || d.hold) { endPress(e.clientX, e.clientY, false, e.timeStamp); return; }
      down = null;
      if (simT - d.t0 < TAP_S && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= CLICK_SLOP) {
        down = d; emitClick(e.clientX, e.clientY); down = null;
      }
    }
    function onTouchStart(e) {
      if (down && down.type === 'touch') { if (e.cancelable) e.preventDefault(); return; }
      const tl = e.touches || e.changedTouches;
      const tch = tl && tl[0];
      if (!tch) return;
      if (kittenAt(tch.clientX, tch.clientY) && e.cancelable) e.preventDefault();   // no page scroll from a touch on the kitten
    }
    function onCanvasDown(e) {
      if (down && down.id === e.pointerId) return;          // already taken by the window (touch)
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      startPress(e, false);
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (e.pointerType !== 'touch') {
        if (onGesture) { try { onGesture(); } catch (_) { /* ignore */ } }
        if (e.cancelable !== false && typeof e.preventDefault === 'function') e.preventDefault();  // no compat mousedown: no selection, no focus steal
      } else if (typeof e.preventDefault === 'function') e.preventDefault();
    }
    function onCanvasUp(e) {
      pressed = false;
      if (!down || down.viaWin || e.pointerId !== down.id) return;
      const d = down;
      try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (d.type === 'touch' && onGesture) { try { onGesture(); } catch (_) { /* ignore */ } }
      if (d.moved || d.hold) { endPress(e.clientX, e.clientY, false, e.timeStamp); return; }
      if (d.type === 'touch' && simT - d.t0 >= TAP_S) { down = null; return; }   // long-press: reserved for petting
      emitClick(e.clientX, e.clientY);
      down = null;
    }
    function onCancel(e) {
      pressed = false;
      if (!down) return;
      if (e && e.pointerId !== undefined && down.id !== undefined && e.pointerId !== down.id) return;
      endPress(px, py, true);
    }
    function onLostCapture(e) {
      if (!down || down.viaWin) return;
      if (e && e.pointerId !== undefined && down.id !== undefined && e.pointerId !== down.id) return;
      endPress(px, py, true);
    }
    function onWindowOut(e) {
      if (e.relatedTarget === null || e.relatedTarget === undefined) { if (!down) { has = false; leave(); } }
    }
    function onBlur() {
      if (down) endPress(px, py, true);
      has = false; pressed = false; leave();
      stroke.blur(simT);
    }
    function onVis() { if (doc.visibilityState !== 'visible') onBlur(); }
    function onClickSwallow(e) {
      if (swallowUntil < 0) return;
      const ts = typeof e.timeStamp === 'number' ? e.timeStamp : 0;
      if (ts <= swallowUntil) {
        swallowUntil = -1;
        e.preventDefault();
        e.stopImmediatePropagation();
        e.stopPropagation();
      } else swallowUntil = -1;
    }
    function onSelectStart(e) { if (down) e.preventDefault(); }
    function onCanvasNoDefault(e) { e.preventDefault(); }
    function onScroll() { scrolled = true; }
    function onKey() { keyed = true; }
    function onSel() { selDirty = true; }

    function touchWanted() {
      return !!((mql && mql.matches) || (nav && nav.maxTouchPoints > 0));
    }
    function evalTouch() {
      if (disposed) return;
      const want = touchWanted();
      if (want && !touchOn) { listen(win, 'touchstart', onTouchStart, { capture: true, passive: false }); touchOn = true; }
      else if (!want && touchOn) { unlisten(win, 'touchstart', onTouchStart); touchOn = false; }
    }

    const cap = { capture: true, passive: true };
    listen(win, 'pointermove', onMove, cap);
    listen(win, 'pointerdown', onWinDown, cap);
    listen(win, 'pointerup', onWinUp, cap);
    listen(win, 'pointercancel', onCancel, cap);
    listen(win, 'blur', onBlur, false);
    listen(win, 'pagehide', onBlur, false);
    listen(doc, 'visibilitychange', onVis, false);
    listen(doc, 'mouseout', onWindowOut, cap);
    listen(win, 'click', onClickSwallow, { capture: true, passive: false });
    listen(win, 'selectstart', onSelectStart, { capture: true, passive: false });
    listen(win, 'scroll', onScroll, cap);
    listen(win, 'wheel', onScroll, cap);
    listen(win, 'keydown', onKey, cap);
    listen(doc, 'selectionchange', onSel, false);
    listen(canvas, 'pointerdown', onCanvasDown, false);
    listen(canvas, 'pointerup', onCanvasUp, false);
    listen(canvas, 'pointercancel', onCancel, false);
    listen(canvas, 'lostpointercapture', onLostCapture, false);
    listen(canvas, 'selectstart', onCanvasNoDefault, false);
    listen(canvas, 'dragstart', onCanvasNoDefault, false);
    if (typeof win.matchMedia === 'function') {
      try { mql = win.matchMedia('(any-pointer: coarse)'); } catch (_) { mql = null; }
      if (mql && typeof mql.addEventListener === 'function') listen(mql, 'change', evalTouch, false);
    }
    evalTouch();

    // ---------------------------------------------------------------- synthetic strokes (MK.debug, tests)
    let syn = null;                  // { x, y, amp, period, dur, dir, t }
    function synthStep(dt) {
      const sub = Math.max(1, Math.round(dt * 60));
      for (let k = 1; k <= sub; k++) {
        const tt = syn.t + (dt * k) / sub;
        if (tt > syn.dur) { syn = null; return; }
        const w = (2 * Math.PI * tt) / syn.period;
        let x = syn.x, y = syn.y;
        if (syn.dir === 'v') y += Math.sin(w) * syn.amp;
        else if (syn.dir === 'c') { x += Math.cos(w) * syn.amp; y += Math.sin(w) * syn.amp; }
        else x += Math.sin(w) * syn.amp;
        moveTo(x, y, 'mouse', 0, simT - dt + (dt * k) / sub);
      }
      syn.t += dt;
    }

    // ---------------------------------------------------------------- per frame
    function frame(dt, moving) {
      frameNo++;
      simT += dt;
      events.length = 0;
      if (syn) synthStep(dt);
      const s = scale();
      if (Math.abs(s - detS) > 1e-6) { stroke = createStroke({ s }); prey = createPrey({ s }); detS = s; }

      // drag watchdog + per-frame drag-move
      if (down) {
        down.silence += dt;
        if (dragging && down.silence >= WATCHDOG) endPress(px, py, true);
        else if (down.type === 'touch' && !down.moved && !down.hold && simT - down.t0 >= LONG_PRESS &&
          Math.hypot(px - down.x, py - down.y) <= LONG_DRIFT) {
          hitFrame = -1; hitNow();
          if (inZone()) { down.hold = true; stroke.holdStart(simT); }
        }
      }
      for (let i = 0; i < pendingEvents.length; i++) events.push(pendingEvents[i]);
      pendingEvents.length = 0;
      if (dragging && down) {
        const a = 1 - Math.exp(-Math.max(dt, 1e-4) / DRAG_TAU);
        if (dt > 0) { dvx += ((px - dlx) / dt - dvx) * a; dvy += ((py - dly) / dt - dvy) * a; }
        dlx = px; dly = py;
        events.push({ type: 'drag-move', x: px, y: py, vx: dvx, vy: dvy });
      }

      let zone = false;
      preyMoved = false;
      if (moveDirty) {
        moveDirty = false;
        preyMoved = true;
        const h = hitNow();
        preyOnKitten = !!h;
        if (h) {
          missT = -1;
          if (!over) {
            if (suppress && Math.hypot(px - suppress.x, py - suppress.y) <= DRIFT) {
              // just clicked here: the pointer must really move before a new hover can start
            } else {
              suppress = null;
              if (ptype !== 'touch') {
                over = true; dwell = 0; restFired = false; ax = px; ay = py; fx = px; fy = py; anchorPath = 0;
                events.push({ type: 'hover-enter', x: px, y: py });
              }
            }
          } else if (Math.hypot(px - ax, py - ay) > DRIFT || anchorPath > ANCHOR_PATH * s) {
            ax = px; ay = py; fx = px; fy = py; anchorPath = 0; dwell = 0; // moving / stroking is not resting
          }
          setInteractive(true);
          const petOk = (ptype !== 'touch' && !down && !(buttons & 7)) || (down && down.hold);
          zone = petOk && inZone();
          if (zone) {
            petHandPart = lastHit;
            if (lastPoint) { petHand.point[0] = lastPoint[0]; petHand.point[1] = lastPoint[1]; petHand.point[2] = lastPoint[2] || 0; }
          }
        } else {
          if (over && missT < 0) missT = 0;
          if (!down) setInteractive(false);
        }
        // stroke samples of this frame (they share this frame's hit)
        for (let i = 0; i < sn; i++) {
          const t = Number.isFinite(stt[i]) ? stt[i] : simT - dt + (dt * (i + 1)) / sn;
          stroke.sample(sx[i], sy[i], t, zone);
          if (api.rec) api.rec.push(t, sx[i], sy[i], zone ? 1 : 0);   // dev: sample recorder (tests set an array)
        }
        sn = 0;
        // calm: a pointer move near the kitten
        if (has && headPoint() && Math.hypot(px - headX, py - headY) <= NEAR_RADIUS) nearMoveT = 0;
        else nearMoveT += dt;
      } else {
        sn = 0;
        nearMoveT += dt;
        if (interactive && !down && moving) {
          // the body moved away from a still pointer: give the page its pointer back (never switches ON while moving)
          if (!hitNow()) setInteractive(false);
        } else if (restCheck && !moving && has && !down) {
          // the body came to rest under a still pointer (e.g. back home after a wander): the user sees the kitten
          // under the cursor, so a click must reach it. Pointer-events only; this never arms a hover.
          restCheck = false;
          setInteractive(!!hitNow());
        } else if (interactive && !has && !down) {
          setInteractive(false);
        }
      }
      if (moving) restCheck = true;

      const ps = stroke.update(simT);
      if (ps.started) events.push({ type: 'pet-start', part: petHandPart || 'head' });
      if (ps.ended) events.push({ type: 'pet-end' });

      if (over) {
        if (missT >= 0) {
          missT += dt;
          if (missT >= LEAVE_GRACE) {
            leave();
            events.push(pendingEvents.pop());
          }
        } else if (!pressed && !down && !(buttons & 1) && ptype !== 'touch' &&
          !(ps.active || ps.candidate || ps.soft || ps.level > 0)) {
          dwell += dt;                                         // frozen while a stroke candidate or a session lives
          if (dwell >= DWELL && !restFired) {
            restFired = true;
            events.push({ type: 'hover-rest', x: px, y: py });
          }
        }
      }

      // prey tracker (M4 §3.12): a mouse/pen pointer that scurries along the bottom band, then freezes
      {
        const de = doc.documentElement;
        const vh = (de && de.clientHeight > 0) ? de.clientHeight : (win.innerHeight > 0 ? win.innerHeight : 0);
        let focused = true;
        try { if (typeof doc.hasFocus === 'function') focused = !!doc.hasFocus(); } catch (_) { focused = true; }
        const eligible = has && vh > 0 && ptype !== 'touch' && !down && !dragging && !pressed && !(buttons & 7) && focused &&
          !selecting && !preyOnKitten && !over && py >= vh - PR.BAND * s;
        let ph = null;
        if (!eligible) ph = prey.reset(simT);
        else {
          if (preyMoved) prey.sample(simT, px, py);
          const nx = headPoint() ? headX : NaN, ddx = Math.abs(px - nx);
          ph = prey.update(simT, px, py, ddx >= PR.NEAR * s && ddx <= PR.FAR * s);
        }
        if (ph) events.push({ type: 'prey', phase: ph, x: px, y: py, dx: headPoint() ? px - headX : NaN, why: ph === 'gone' ? prey.state.why : null });
      }

      // calm timers (sim time)
      scrollT = scrolled ? 0 : scrollT + dt; scrolled = false;
      keyT = keyed ? 0 : keyT + dt; keyed = false;
      if (selDirty) {
        selDirty = false;
        let sel = null;
        try { sel = typeof doc.getSelection === 'function' ? doc.getSelection() : null; } catch (_) { sel = null; }
        selecting = !!(sel && sel.rangeCount > 0 && !sel.isCollapsed);
      }
      return events;
    }

    const state = { has: false, x: 0, y: 0, over: false, dwell: 0, pressed: false, type: 'mouse', armed: true,
      pointerType: null, buttons: 0, cursorDist: Infinity, dragging: false,
      pet: { active: false, level: 0, hand: null, sessions: 0 },
      calm: { scrollT: CALM_NEVER, keyT: CALM_NEVER, selecting: false, nearMoveT: CALM_NEVER } };
    const handOut = { part: null, point: null };
    const features = ['click-n', 'drag-move', 'drag-end', 'pet', 'touch', 'calm', 'cursorDist', 'prey'];
    const api = {
      rec: null,
      frame,
      hitNow,
      /** the frame's hit as { part, point } (point null when the App's hit gives only a part) */
      hitInfo() { const p = hitNow(); return p ? { part: p, point: lastPoint } : null; },
      disarm() {
        suppress = { x: px, y: py };
        if (over) { over = false; dwell = 0; restFired = false; missT = -1; anchorPath = 0; }
      },
      /** optional: the head point in css px (main can call it each frame); otherwise opts.head or the canvas centre */
      setHead(x, y) { headX = +x; headY = +y; headSet = Number.isFinite(headX) && Number.isFinite(headY); },
      get state() {
        state.has = has; state.x = px; state.y = py; state.over = over; state.dwell = dwell;
        state.pressed = pressed || !!down; state.type = ptype; state.armed = !suppress;
        state.pointerType = lastType; state.buttons = buttons; state.dragging = dragging;
        state.cursorDist = has && headPoint() ? Math.hypot(px - headX, py - headY) : Infinity;
        const ps = stroke.state, pet = state.pet;
        pet.active = !!ps.active; pet.level = ps.level; pet.sessions = ps.sessions;
        if (ps.active || ps.level > 0) {
          handOut.part = petHandPart || 'head'; handOut.point = lastPoint ? petHand.point : null;
          pet.hand = handOut;
        } else pet.hand = null;
        const c = state.calm;
        c.scrollT = scrollT; c.keyT = keyT; c.selecting = selecting; c.nearMoveT = nearMoveT;
        return state;
      },
      get over() { return over; },
      get has() { return has; },
      get x() { return px; },
      get y() { return py; },
      get interactive() { return interactive; },
      get dragging() { return dragging; },
      get listeners() { return disposed ? 0 : added.length; },
      debug() {
        const ps = stroke.state;
        return { touchCapture: touchOn, features, simT, dragging, down: down ? { type: down.type, moved: down.moved, hold: down.hold } : null,
          pet: { active: ps.active, level: ps.level, sessions: ps.sessions, reversals: ps.reversals, candidate: ps.candidate,
            soft: ps.soft, path: ps.path, hold: ps.hold }, burst: burst ? burst.n : 0, anchorPath, s: detS,
          prey: { phase: prey.phase, path: prey.state.path, segV: prey.state.segV, x: prey.state.x, y: prey.state.y } };
      },
      synth: {
        move(x, y) { moveTo(+x, +y, down ? down.type : 'mouse', down ? 1 : 0); },
        leave() { if (down) endPress(px, py, true); has = false; leave(); },
        click(x, y) {
          moveTo(+x, +y, 'mouse', 0);
          emitClick(+x, +y, true);
        },
        /** a press on the kitten (as a canvas pointerdown); then synth.move drags and synth.release ends it */
        press(x, y, type) {
          type = type || 'mouse';
          moveTo(+x, +y, type, 1);
          startPress({ pointerId: -7, clientX: +x, clientY: +y, pointerType: type }, type === 'touch');
          if (type !== 'touch' && onGesture) { try { onGesture(); } catch (_) { /* ignore */ } }
        },
        release(x, y) {
          if (x !== undefined) moveTo(+x, +y, down ? down.type : 'mouse', 1);
          if (!down) return;
          const d = down;
          if (d.moved || d.hold) { endPress(px, py, false, -1); buttons = 0; pressed = false; return; }
          if (!(d.type === 'touch' && simT - d.t0 >= TAP_S)) emitClick(px, py, true);
          down = null; buttons = 0; pressed = false;
        },
        cancel() { if (down) endPress(px, py, true); pressed = false; },
        /** a stroke path generated on the sim clock: { x, y, amp = 22, period = 0.75, dur = 2, dir: 'h'|'v'|'c' } → dur */
        stroke(o) {
          o = o || {};
          syn = { x: +o.x || 0, y: +o.y || 0, amp: o.amp > 0 ? +o.amp : 22, period: o.period > 0 ? +o.period : 0.75,
            dur: o.dur > 0 ? +o.dur : 2, dir: o.dir || 'h', t: 0 };
          return syn.dur;
        },
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const [t, ty, fn, o] of added) { try { t.removeEventListener(ty, fn, o); } catch (_) { /* ignore */ } }
        added.length = 0;
        down = null; dragging = false; syn = null; touchOn = false;
      },
    };
    return api;
  }

  MK.Interaction = {
    create, DWELL, DRIFT, LEAVE_GRACE, CLICK_SLOP, TAP_MS, TOUCH_SLOP, LONG_PRESS, BURST_T, BURST_R, WATCHDOG,
    strokeDetector: { create: createStroke, PARAMS: SD },
    preyTracker: { create: createPrey, PARAMS: PR },
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
