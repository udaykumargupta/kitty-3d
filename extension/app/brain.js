// app/brain.js — MK.Brain: the behaviour state machine (Motion M1/M2 + M3 "life and touch", BRIEF §1.4, §2).
//
//   const brain = MK.Brain.create({ anim, seed, reduced, onVocal /* (kind, { level }) */, onHomeChange /* (xCm) */ })
//   brain.setWorld({ vwCm, homeX, minX, maxX, floorCm, [pxPerCm], [homeMin], [homeMax] })
//        minX/maxX = the root bounds; floorCm = usable floor width (roam needs ≥ 40; default maxX − minX);
//        optional: pxPerCm / pxX (css px per cm vertical / horizontal: drag-end px/s → cm/s when the event has no
//        vxCm/vyCm), homeMin/homeMax (the home range a
//        carry landing is clamped into; default minX/maxX)
//   brain.setSettings({ roam, sound })               live
//   brain.update(dt, events, ctx)                    events = input.frame(...) unchanged;
//        ctx = { cursor: [x,y,z] | null, over, hitNow(), disarm(), cursorDist, calm, pet, pointerType, buttons }
//   brain.label        data-state value (§1.4 list)
//   brain.behaviour    'enter' | 'home' | 'idle' | 'hover' | 'wander' | 'pet' | 'carry' | 'sleep' | 'wake' | 'hunt' | 'exit'
//   M4: brain.enter({ fromX, toX }) → bool   once after setWorld: the walk-in (false → main's M1 fade-in sit);
//       brain.arrive() → plan (enter with the brain's own nearest-edge start)
//       brain.exit([{ toX, deadline } | { auto: true }]) → bool   from any state; true = the brain requested the walk-off
//       brain.adoptHome(x) → 'walk' | 'done' | 'deferred' | false   the saved spot changed in another tab
//       brain.tabReturn(hiddenS) → 'resume' | 'loaf' | 'sleep' | 'asleep'   (§3.15 pre-roll decision; main pre-rolls)
//       hunt: input 'prey' events (freeze → hunt { getTarget, homeX } behind every §3.12 gate; roam off / reduced /
//       no hunt kind → a 1.5 s lock-on look); idle bat: cursor resting 0.3 s 3-14 cm up within 6 cm of the head
//   brain.restX        the current rest spot (a roam moves it; the saved home never changes by a roam)
//   brain.thumpOk      true while a carry drop is landing (main: thump only then)
//   brain.purrLevel(petLevel) → sound purr level (0.35 + 0.65·L; 0.5 after 45 s of continuous purr)
//   brain.actions()    the hover kinds the animator supports (what the bag draws from)
//   brain.request(kind, opts)   debug: 'wander' | 'hover' {kind?} | 'sleep' | 'wake' {mode} | 'act' {kind} | 'loaf'
//   brain.info()       { behaviour, label, features, hover, wander, idle, pet, carry, sleep, voice }
//   brain.seed(n), brain.setReduced(b), brain.exit(), brain.dispose()
//
// Arbitration (§2.1): exit > carry > fall/land > click (wander, or wake when asleep) > pet > hover play >
// wake-on-approach > roam > self acts > loaf/sleep > idle sit. A new behaviour starts only if it outranks the running
// one; nothing is queued except the animator's landing queue and pendingRest. Every async continuation carries a
// generation token. All timers are sim time (dt), never setTimeout.
//
// Hover / wander rules (M1/M2, unchanged): first hover = dance, shuffle bag without immediate repeats, ≤ 2 calm extras
// while the pointer keeps resting; a click during a wander is a 0.8 s glance (+ a mew at most every 2 s).
(function (MK) {
  'use strict';

  const ALL_HOVER = ['dance', 'pawLifts', 'headTilt', 'bat', 'groom', 'stretch', 'knead', 'slowBlink',
    'pounceInPlace', 'wiggle', 'roll'];
  const CALM = ['headTilt', 'slowBlink', 'knead', 'groom', 'pawLifts'];
  const REDUCED_OK = ['headTilt', 'slowBlink', 'groom', 'knead', 'bat'];
  const LEGACY = ['stretch', 'groom', 'knead', 'slowBlink', 'bat', 'walkTo', 'sit'];
  const WANDER_T = 10;
  const NARROW = 24;
  const MAX_EXTRAS = 2;
  const MAIN_EXCLUDE = ['slowBlink'];   // [M2 I4] never drawn from the main hover bag (still a calm extra)
  const FEATURES = ['brain-sleep', 'brain-pet', 'brain-carry', 'brain-hunt', 'brain-bat', 'brain-edge', 'brain-adopt'];

  // M3 §2.3 idle timeline
  const IDLE = {
    first: [6, 14], every: [6, 14], afterRoam: [8, 12], loafAt: 30, sleepAt: 45, farFor: 10, farPx: 300,
    weights: { groom: 30, roam: 30, look: 15, shift: 15, stretch: 6, yawn: 4 },
    roamGap: 25, stretchGap: 90, yawnQuiet: 20, userGap: 3, floorMin: 40,
    calmScroll: 4, calmNear: 1.5,
    roam: { min: 8, max: 25, inside: 2.5, minLeg: 6, homeAfter: 2, homeFar: 20, speed: [8.5, 11] },
    nearPx: 150, holdPx: 200, holdT: 0.3, stirLook: 1.2, approachGap: 20,
    selfWake: [180, 480], selfWakeP: 0.5, petWake: 6, sitUpT: 1.0,
  };
  // M3 §2.5 voice policy
  const VOICE = { perMin: 6, gap: 0.9, burst10: 3, burstP: 0.5, wanderMewGap: 2, trillQuiet: 3, burstT: 1.2,
    burstPx: 12, sleepyMewDelay: 0.4, sleepyLevel: 0.7, mewP: 0.65 };
  // M4 §3.12 hunt + idle bat, §3.14 arrive/leave, §3.15 adopt, charm fix (judge3-charm: no roam right after mount)
  const HUNT = { calm: 8, afterPlay: 10, cool: [20, 10], per2min: 3, win: 120, lookT: 1.5, riseT: 1.2, maxT: 12,
    batRest: 0.3, batBox: [3, 14], batNear: 6, batCool: 8, batRow: 3, batStill: 0.35 };
  const EDGE = { off: 13, exitDeadline: 2.45, enterMax: 6 };
  const ROAM_MOUNT_T = 20;       // no roam in the first 20 s after the mount
  const ROAM_CALM_SCROLL = 8;    // roam waits 8 s after a scroll / wheel / key (M4 fix: hunt also 8 s, was 4)
  const PET_CALM_T = 3;          // §0 item 6 / §2.6: one calm-extra window after a pet session
  const SLEEPISH = { loaf: 1, drowsy: 1, lie: 1, sleep: 1, stir: 1 };

  const wrapPi = (a) => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const fin = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

  function create(opts) {
    const anim = opts.anim;
    let rng = MK.math.rng((opts.seed >>> 0) || 1);
    let irng = MK.math.rng((((opts.seed >>> 0) || 1) ^ 0x5bd1e995) >>> 0 || 1);   // M3 idle/voice draws (keeps the M2 hover draws)
    let reduced = !!opts.reduced;
    const onVocal = typeof opts.onVocal === 'function' ? opts.onVocal : null;
    const onHomeChange = typeof opts.onHomeChange === 'function' ? opts.onHomeChange : null;
    const world = { vwCm: 133, homeX: 100, minX: 11, maxX: 122, floorCm: 111, pxPerCm: 9.6, pxX: 0, homeMin: 11, homeMax: 122 };
    const settings = { roam: true, sound: true };

    let behaviour = 'enter';
    let gen = 0;                 // generation token for async continuations
    let disposed = false;
    let enterT = 0;
    let label = 'enter';
    let simT = 0;
    let restX = world.homeX;     // current rest spot (roams move it)

    // hover
    let firstHover = true;
    let bag = [];
    let lastKind = null;
    const hover = { over: false, dwell: 0, action: null, extras: 0, last: null, session: false, count: 0 };
    let extraT = 0, extraWait = 4;

    // wander
    const wander = {
      active: false, t: 0, phase: null, homeX: 0, seed: 0, mode: null, left: false, homeT: null,
      prevX: 0, minLeft: Infinity, maxRight: -Infinity, minX: Infinity, maxX: -Infinity, count: 0, last: null,
    };
    let glanceT = 0;
    const fb = { stage: null, pending: false, legs: 0, pauses: 0, waitT: 0, dist: 0, walkT: 0, lastPause: false, dir: 0, effD: 0, effT: 0 };

    // look target
    const lookArr = [0, 0, 0];
    let lookHold = 0;
    let lookSet = false;

    // settle-at-home bookkeeping (after a hover action)
    let settling = false;
    let pendingRest = false;     // a hover-rest that arrived while the kitten was sitting back down (or in a self act)

    // M3 clocks and state
    let quiet = 0, far = 0;
    let lastCursor = null;       // [x, y] stage cm of the last frame's cursor (real-move check)
    const idle = { nextAct: NaN, suppressT: 0, lastAct: null, acts: 0, act: null, actT: 0, actDur: 0, lastRoamT: -1e9,
      lastStretchT: -1e9, roamsAway: 0, roams: 0, standT: 0, loafed: false, sitUpT: -1, lookDir: 1, roamHome: false, log: [] };
    const sleep = { phase: null, sleptT: 0, selfWakeAt: Infinity, holdT: -1, stirT: -1, stirCause: null,
      lastApproachT: -1e9, petT: 0, count: 0, wakeCause: null, wakeT: 0, mewAt: -1, firstClickT: -1,
      wanderAfterUncurl: false, uncurlT: 0, prevState: null, yawnAfter: false };
    const pet = { active: false, level: 0, sessions: 0, ending: false, endT: 0, lastEndT: -1e9, applied: false,
      waking: false, startT: 0 };
    const carry = { active: false, phase: null, count: 0, last: null, fromSleep: false, releaseT: 0, landT: -1,
      dropX: 0, h: 0, homeDone: false, stillT: 0, stillMew: false, vx: 0, vy: 0 };
    const voice = { times: [], calls: 0, lastKind: null, capped: 0, lastT: -1e9, lastWanderMewT: -1e9, trillQuietT: 0,
      clicks: [], purrOn: false, purrT: 0, log: [] };
    let userEvtT = -1e9;         // sim time of the last user event on the kitten (voice gate)
    // M4 state
    const hunt = { active: false, mode: null, t: 0, count: 0, looks: 0, starts: [], nextOkT: -1e9, lastPlayT: -1e9,
      prey: null, preyX: 0, preyY: 0, preyT: -1e9, preyDx: NaN, riseAt: -1, last: null, blocked: null, tgt: [0, 0],
      freezes: 0, why: {} };
    const bat = { count: 0, row: 0, lastT: -1e9, restT: 0, cx: NaN, cy: NaN, last: null, armed: false };
    const edge = { entering: false, enterT: 0, plan: null, exitPlan: null, adopts: 0, pendingAdopt: NaN, adopting: false };

    const unsubs = [];
    if (typeof anim.on === 'function') {
      unsubs.push(anim.on('wander', (e) => { if (wander.active && e && e.phase) wander.phase = e.phase; }));
      unsubs.push(anim.on('purr', (e) => { voice.purrOn = !!(e && e.on); if (!voice.purrOn) voice.purrT = 0; }));
    }

    // ---------------------------------------------------------------- capabilities
    function supports(kind) {
      if (typeof anim.supports === 'function') {
        try { return !!anim.supports(kind); } catch (_) { return false; }
      }
      return LEGACY.indexOf(kind) >= 0;
    }
    function hoverKinds() {
      const src = (MK.Animator && Array.isArray(MK.Animator.HOVER_KINDS)) ? MK.Animator.HOVER_KINDS : ALL_HOVER;
      const out = [];
      for (let i = 0; i < src.length; i++) {
        const k = src[i];
        if (reduced && REDUCED_OK.indexOf(k) < 0) continue;
        if (supports(k)) out.push(k);
      }
      return out;
    }
    const randInt = () => Math.floor(rng() * 2147483646) + 1;
    const urand = (a) => a[0] + a[1] * irng();
    function resetQuiet() { quiet = 0; idle.nextAct = NaN; }
    const req = (kind, o) => { try { return Promise.resolve(anim.request(kind, o)); } catch (e) { return Promise.resolve('interrupted'); } };
    const animState = () => anim.state || 'sit';
    const isAir = () => !!((anim.debug && anim.debug.R && anim.debug.R.air) || anim.state === 'fall');
    const bendNow = () => {
      const d = anim.debug;
      if (d && d.cur && d.P && Number.isFinite(d.P.bend)) return Math.abs(fin(d.cur[d.P.bend], 0));
      return 0;
    };
    const postureNow = () => anim.posture || animState();
    const inLoaf = () => animState() === 'loaf' || postureNow() === 'loaf';

    // ---------------------------------------------------------------- voice (§2.5)
    function vocal(kind, level, gated) {   // gated = caused by a user event earlier than 1 s ago (sleepy mew)
      const t = simT;
      while (voice.times.length && t - voice.times[0] > 60) voice.times.shift();
      let n10 = 0;
      for (let i = 0; i < voice.times.length; i++) if (t - voice.times[i] <= 10) n10++;
      if (voice.times.length >= VOICE.perMin || t - voice.lastT < VOICE.gap || (t - userEvtT > 1.0 && !gated)) { voice.capped++; return false; }
      if (n10 > VOICE.burst10 && irng() >= VOICE.burstP) { voice.capped++; return false; }
      voice.times.push(t); voice.lastT = t; voice.calls++; voice.lastKind = kind;
      if (voice.log.length < 200) voice.log.push([kind, level, t]);
      if (onVocal) { try { onVocal(kind, { level }); } catch (_) { /* ignore */ } }
      return true;
    }
    const clickVocal = () => vocal(irng() < VOICE.mewP ? 'mew' : 'meow', 1);

    // ---------------------------------------------------------------- choice
    function shuffle(a) {
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
      return a;
    }
    function nextKind() {
      // [M2 I4] the main bag is every supported kind except slowBlink. Reduced motion keeps its calm list unchanged.
      let kinds = hoverKinds();
      if (!reduced) { const lively = kinds.filter((k) => MAIN_EXCLUDE.indexOf(k) < 0); if (lively.length) kinds = lively; }
      if (!kinds.length) return null;
      if (firstHover) {
        firstHover = false;
        if (kinds.indexOf('dance') >= 0) { lastKind = 'dance'; return 'dance'; }
      }
      bag = bag.filter((k) => kinds.indexOf(k) >= 0);
      if (!bag.length) {
        bag = shuffle(kinds.slice());
        if (bag.length > 1 && bag[0] === lastKind) {
          const j = 1 + Math.floor(rng() * (bag.length - 1));
          const t = bag[0]; bag[0] = bag[j]; bag[j] = t;
        }
      }
      if (bag.length > 1 && bag[0] === lastKind) bag.push(bag.shift());
      const k = bag.shift();
      lastKind = k;
      return k;
    }
    function calmKind() {
      const kinds = hoverKinds().filter((k) => CALM.indexOf(k) >= 0 && k !== lastKind);
      if (!kinds.length) return null;
      const k = kinds[Math.floor(rng() * kinds.length)];
      lastKind = k;
      const bi = bag.indexOf(k);
      if (bi >= 0) bag.splice(bi, 1); // counts as this round's use of the kind
      return k;
    }

    // ---------------------------------------------------------------- common
    /** End whatever runs now (no animator request); the caller starts the next behaviour. */
    function leave(why) {
      gen++;
      hover.action = null;
      settling = false;
      if (wander.active) {
        wander.last = { result: why || 'interrupted', mode: wander.mode, seed: wander.seed, doneT: wander.t, homeT: wander.homeT,
          homeErrCm: Math.abs(anim.position.x - wander.homeX), facingErrDeg: 0, minLeft: wander.minLeft,
          maxRight: wander.maxRight, minX: wander.minX, maxX: wander.maxX, legs: fb.legs, pauses: fb.pauses };
        wander.active = false; wander.phase = null; fb.stage = null;
      }
      idle.act = null;
      hunt.active = false;
      hunt.riseAt = -1;
      edge.entering = false; edge.adopting = false;
      sleep.stirT = -1; sleep.holdT = -1; sleep.mewAt = -1; sleep.wanderAfterUncurl = false;
      if (pet.active || pet.applied) endPetNow();
      if (carry.active && carry.phase !== 'held' && carry.phase !== 'drop') carry.active = false;
    }
    /** A user-started behaviour ended: quiet resets, no self act for 3 s (§2.2, §2.3). */
    function userEnd() {
      resetQuiet();
      idle.suppressT = IDLE.userGap;
      idle.loafed = false;
    }
    function goHome() {
      behaviour = 'home';
      extraT = 0;
    }

    // ---------------------------------------------------------------- hover actions
    function startHover(kind, extra) {
      if (!kind) return false;
      leave();
      const tok = gen;
      behaviour = 'hover';
      resetQuiet();
      hover.action = kind;
      hover.count++;
      if (!extra) hover.extras = 0;
      const o = { seed: randInt(), homeX: restX };
      if (lookSet) o.look = [lookArr[0], lookArr[1], lookArr[2]];
      if (kind === 'bat' && lookSet) { o.x = lookArr[0]; o.y = clamp(lookArr[1], 2, 12); }
      req(kind, o).then((r) => {
        hover.last = { kind, result: r };
        if (tok !== gen || disposed) return;
        hover.action = null;
        goHome();
        userEnd();
        extraWait = 3.5 + rng() * 1.5;
        settleHome();
      });
      return true;
    }

    /** After an action: back in the sit at the rest spot (tiny re-centre if an action drifted > 1 cm). */
    function settleHome() {
      const tok = gen;
      const x = anim.position.x;
      if (Math.abs(x - restX) > 1.0 && supports('walkTo')) {
        settling = true;
        req('walkTo', { x: restX, face: true }).then((r) => {
          if (tok !== gen || disposed) return;
          if (r !== 'done') { settling = false; return; }
          req('sit').then(() => { if (tok === gen) settling = false; });
        });
      } else if (anim.state !== 'sit' && !anim.busy && !inLoaf()) {
        settling = true;
        req('sit').then(() => { if (tok === gen) settling = false; });
      }
    }

    // ---------------------------------------------------------------- wander
    function startWander(cursor) {
      leave();
      const tok = gen;
      behaviour = 'wander';
      resetQuiet();
      glanceT = 0;
      const x0 = anim.position.x;
      Object.assign(wander, {
        active: true, t: 0, phase: 'perk', homeX: restX, seed: randInt(), left: false, homeT: null,
        prevX: x0, minLeft: Infinity, maxRight: -Infinity, minX: x0, maxX: x0,
      });
      wander.count++;
      const narrow = world.maxX - world.minX < NARROW;
      if (supports('wander')) {
        wander.mode = 'animator';
        const o = { homeX: restX, seed: wander.seed, duration: WANDER_T };
        if (cursor) o.lookAt = [cursor[0], cursor[1], cursor[2]];
        req('wander', o).then((r) => { if (tok === gen && !disposed) endWander(r); });
      } else {
        wander.mode = reduced || narrow ? 'fallback-reduced' : 'fallback-legs';
        Object.assign(fb, { stage: reduced || narrow ? 'reduced' : 'legs', pending: false, legs: 0, pauses: 0, waitT: 0,
          dist: 0, walkT: 0, lastPause: false, dir: 0, effD: 0, effT: 0 });
        if (cursor) { lookArr[0] = cursor[0]; lookArr[1] = cursor[1]; lookArr[2] = cursor[2]; glanceT = 0.6; }
      }
    }

    function endWander(result) {
      if (!wander.active) return;
      const x = anim.position.x;
      const dbg = anim.debug && anim.debug.wander;
      wander.last = {
        homeT: dbg && Number.isFinite(dbg.homeT) && dbg.homeT >= 0 ? dbg.homeT : wander.homeT,
        doneT: wander.t,
        homeErrCm: Math.abs(x - wander.homeX),
        facingErrDeg: Math.abs(wrapPi(anim.facing || 0)) * 180 / Math.PI,
        minLeft: wander.minLeft, maxRight: wander.maxRight,
        minX: wander.minX, maxX: wander.maxX,
        result, mode: wander.mode, seed: wander.seed,
        legs: fb.legs, pauses: fb.pauses,
      };
      wander.active = false;
      wander.phase = null;
      fb.stage = null;
      hunt.lastPlayT = simT;
      goHome();
      userEnd();
      hover.session = false; // a resting pointer after the wander needs leave + return
      if (result === 'done') settleHome();
    }

    /** Fallback wander when the animator has no 'wander' request yet: walkTo legs (study-app plan, review fixes). */
    function fallbackStep(dt) {
      if (!fb.stage || (fb.pending && fb.stage !== 'reduced')) return;
      const tok = gen;
      const x = anim.position.x;
      const t = wander.t;
      const go = (p, next) => {
        fb.pending = true;
        Promise.resolve(p).then((r) => {
          if (tok !== gen || disposed) return;
          fb.pending = false;
          if (r !== 'done' && fb.stage !== 'reduced') { endWander(r); return; }
          next(r);
        });
      };
      if (fb.stage === 'reduced') {
        // in-place look-about: perk at the cursor (glance), look left, look right, slow blink; ≤ 3 s, no root motion
        fb.waitT += dt;
        const k = fb.waitT;
        lookArr[0] = x + (k < 0.6 ? 0 : k < 1.4 ? -40 : k < 2.2 ? 40 : 0);
        lookArr[1] = 8; lookArr[2] = 18;
        if (k > 0.6) glanceT = Math.max(glanceT, 0.05);
        if (k >= 1.6 && fb.legs === 0 && !fb.pending) {
          fb.legs = 1;
          if (supports('slowBlink')) go(anim.request('slowBlink'), () => { fb.stage = null; endWander('done'); });
          else { fb.stage = null; endWander('done'); }
        } else if (k >= 3.2 && fb.legs === 1) { fb.stage = null; endWander('done'); }
        return;
      }
      if (fb.stage === 'wait') {
        fb.waitT -= dt;
        // look-around sweep while standing
        lookArr[0] = x + Math.sin(fb.waitT * 4) * 30; lookArr[1] = 3; lookArr[2] = 18;
        glanceT = Math.max(glanceT, 0.05);
        if (fb.waitT <= 0) fb.stage = 'legs';
        return;
      }
      if (fb.stage !== 'legs') return;
      // effective leg speed measured on the finished legs (includes turn + acceleration), 10 cm/s until known
      const speed = fb.effT > 1 ? Math.max(5, fb.effD / fb.effT) : 10;
      const eta = (d) => d / speed + 0.35;
      if (t + eta(Math.abs(x - wander.homeX)) >= WANDER_T - 0.15 || fb.legs >= 8) {
        fb.stage = 'return';
        wander.phase = 'return';
        go(anim.request('walkTo', { x: wander.homeX, face: true }), () => {
          wander.phase = 'sit';
          go(anim.request('sit'), () => endWander('done'));
        });
        return;
      }
      // a pause after a leg (≤ 2, never two in a row, never in the last 2.5 s)
      if (fb.legs > 0 && !fb.lastPause && fb.pauses < 2 && t < WANDER_T - 2.5 - 1.4 - eta(Math.abs(x - wander.homeX)) && rng() < 0.4) {
        fb.lastPause = true;
        fb.pauses++;
        const dur = 0.8 + rng() * 0.6;
        wander.phase = 'pause';
        const kind = rng() < 0.5 ? 'sniff' : 'lookAround';
        if (supports(kind)) go(anim.request(kind, { dur }), () => { fb.stage = 'legs'; });
        else { fb.stage = 'wait'; fb.waitT = dur; }
        return;
      }
      fb.lastPause = false;
      // next leg: random length, capped so that the kitten can still be home by the 10 s mark
      const fits = (dir) => {
        // largest d with t + eta(d) + eta(|x + dir·d − home|) ≤ budget (scan; legs are short)
        let best = 0;
        for (let d = 4; d <= 60; d += 1) {
          const tx = x + dir * d;
          if (tx < world.minX || tx > world.maxX) break;
          if (t + eta(d) + eta(Math.abs(tx - wander.homeX)) <= WANDER_T - 0.1) best = d;
        }
        return best;
      };
      const roomL = x - world.minX, roomR = world.maxX - x;
      let dir;
      if (fb.legs === 0) dir = (roomR >= roomL ? 1 : -1) * (rng() < 0.75 ? 1 : -1);
      else dir = rng() < 0.4 ? -fb.dir : fb.dir;
      let dmax = fits(dir);
      if (dmax < 4) { dir = -dir; dmax = fits(dir); }
      if (dmax < 4) {
        // no leg fits any more: spend spare time in a short look-around, then head home
        const slack = WANDER_T - 0.3 - t - eta(Math.abs(x - wander.homeX));
        if (slack > 0.5 && fb.pauses < 4) {
          fb.pauses++; fb.lastPause = true; wander.phase = 'pause';
          fb.stage = 'wait'; fb.waitT = Math.min(1.6, slack - 0.1);
          return;
        }
        fb.legs = 99;
        return;
      }
      const want = fb.legs === 0 ? 20 + rng() * 25 : 12 + rng() * 25;
      const target = x + dir * Math.max(4, Math.min(want, dmax));
      fb.dir = Math.sign(target - x);
      fb.legs++;
      wander.phase = fb.legs === 1 ? 'out' : 'turn';
      const legT0 = t, legD = Math.abs(target - x);
      go(anim.request('walkTo', { x: target, face: false }), () => {
        wander.phase = 'out';
        fb.effD += legD; fb.effT += Math.max(0.1, wander.t - legT0);
      });
    }


    // ---------------------------------------------------------------- M3 idle timeline (§2.3)
    const EST = { groom: 9, look: 3.5, shift: 1.4, stretch: 6.5, yawn: 2.6 };
    function calmOk(ctx) {
      const c = ctx && ctx.calm;
      if (ctx && ctx.buttons) return false;
      if (!c) return true;
      return !(fin(c.scrollT, Infinity) < IDLE.calmScroll || fin(c.keyT, Infinity) < IDLE.calmScroll || c.selecting
        || fin(c.nearMoveT, Infinity) < IDLE.calmNear);
    }
    function roamCalm(ctx) {     // judge3-charm: a reader scrolling every 4-12 s is not left by a roam
      const c = ctx && ctx.calm;
      return !c || !(fin(c.scrollT, Infinity) < ROAM_CALM_SCROLL || fin(c.keyT, Infinity) < ROAM_CALM_SCROLL);
    }
    function roamCan() {
      return settings.roam && !reduced && world.floorCm >= IDLE.floorMin && (supports('roamTo') || supports('walkTo'))
        && simT - idle.lastRoamT >= IDLE.roamGap && simT >= ROAM_MOUNT_T;
    }
    /** Roam target (§3.6): home ± 8-25 cm toward the roomier side (p 0.65); homing after 2 roams away or > 20 cm. */
    function roamTarget() {
      const R = IDLE.roam, home = world.homeX, x = anim.position.x;
      const lo = world.minX + R.inside, hi = world.maxX - R.inside;
      if (hi - lo < 2 * R.minLeg) return null;
      if (idle.roamsAway >= R.homeAfter || Math.abs(x - home) > R.homeFar) {
        const t = clamp(home + (irng() * 2 - 1), lo, hi);
        if (Math.abs(t - x) < R.minLeg) { idle.roamsAway = 0; return null; }
        return { x: t, homing: true };
      }
      const roomR = hi - home, roomL = home - lo;
      let dir = (roomR >= roomL ? 1 : -1) * (irng() < 0.65 ? 1 : -1);
      const d = R.min + (R.max - R.min) * irng();
      let t = home + dir * d;
      if (t < lo || t > hi) { dir = -dir; t = home + dir * d; }
      t = clamp(t, lo, hi);
      if (Math.abs(t - x) < R.minLeg) {
        const t2 = clamp(home - dir * d, lo, hi);
        if (Math.abs(t2 - x) < R.minLeg) return null;
        t = t2;
      }
      return { x: t, homing: false };
    }
    function pickAct(ctx) {
      const w = {};
      const room = IDLE.loafAt - 0.3 - quiet;     // awake acts must end before the loaf (loaf at 30 ± 1 s)
      if (inLoaf() && (idle.loafed || quiet >= IDLE.loafAt)) {   // the timeline loaf: look and yawn only (a roam may end loafed: awake)
        w.look = 60;
        if (supports('yawn') && quiet > IDLE.yawnQuiet) w.yawn = 40;
      } else {
        const W = IDLE.weights;
        if (supports('groomSit') && room >= EST.groom) w.groom = W.groom;
        if (roamCan() && calmOk(ctx) && roamCalm(ctx)) w.roam = W.roam;
        if (room >= EST.look) w.look = W.look;
        if (room >= EST.shift) { if (supports('shift')) w.shift = W.shift; else if (w.look) w.look += W.shift; }
        if (simT - idle.lastStretchT >= IDLE.stretchGap && room >= EST.stretch
          && (reduced ? supports('slowBlink') : supports('stretchWake'))) w.stretch = W.stretch;
        if (quiet > IDLE.yawnQuiet && supports('yawn') && room >= EST.yawn) w.yawn = W.yawn;
      }
      if (idle.lastAct === 'roamHome') delete w.roam;
      delete w[idle.lastAct];
      let sum = 0;
      for (const k in w) sum += w[k];
      if (sum <= 0) return null;
      let r = irng() * sum;
      for (const k in w) { r -= w[k]; if (r < 0) return k; }
      return null;
    }
    function startAct(kind, o) {
      o = o || {};
      let target = null;
      if (kind === 'roam' || kind === 'roamHome') {
        target = kind === 'roamHome' ? { x: world.homeX, homing: true } : roamTarget();
        if (!target) return false;
        if (kind === 'roam' && (o.room != null) && Math.abs(target.x - anim.position.x) / IDLE.roam.speed[0] + 1.6 > o.room) return false;
      }
      leave();
      const tok = gen;
      behaviour = 'idle';
      idle.act = kind; idle.actT = 0; idle.actDur = 0;
      if (kind !== 'roamHome' && !o.extra) { idle.acts++; idle.lastAct = kind; }
      if (idle.log.length < 400) idle.log.push([kind, simT, quiet]);
      const loaf = inLoaf();
      let p;
      if (kind === 'groom') {
        const r = irng();
        const variant = reduced ? 'face' : r < 0.7 ? 'face' : 'chest';   // shoulder (M4) → face
        p = req('groomSit', { variant, wipes: !reduced });
      } else if (kind === 'roam' || kind === 'roamHome') {
        const homing = target.homing;
        const ro = kind === 'roamHome'
          ? { x: target.x, speed: 10, pauses: 0, end: 'sit' }
          : { x: target.x, speed: IDLE.roam.speed[0] + (IDLE.roam.speed[1] - IDLE.roam.speed[0]) * irng(),
            pauses: Math.floor(irng() * 3), end: irng() < 0.7 ? 'sit' : 'loaf', faceYaw: 0 };
        if (kind === 'roam' && irng() >= 0.7) {
          const toC = Math.sign(world.vwCm / 2 - target.x) || 1;
          ro.faceYaw = toC * (25 + 10 * irng()) * Math.PI / 180;
        }
        if (kind === 'roam') { idle.lastRoamT = simT; idle.roams++; idle.roamsAway = homing ? 0 : idle.roamsAway + 1; }
        if (supports('roamTo')) p = req('roamTo', ro);
        else {
          p = req('walkTo', { x: target.x, face: true }).then((r) => {
            if (r !== 'done' || tok !== gen) return r;
            return ro.end === 'loaf' && supports('loaf') ? req('loaf') : req('sit');
          });
        }
      } else if (kind === 'look') {
        if (!loaf && supports('lookAbout')) p = req('lookAbout');
        else { idle.actDur = 2 + irng(); idle.lookDir = irng() < 0.5 ? -1 : 1; p = null; }   // a look sweep in the loaf
      } else if (kind === 'shift') {
        p = req('shift');
      } else if (kind === 'stretch') {
        idle.lastStretchT = simT;
        p = reduced ? req('slowBlink') : req('stretchWake', { side: irng() < 0.5 ? -1 : 1, hind: irng() < 0.5 });
      } else if (kind === 'yawn') {
        p = req('yawn', loaf ? { fromLoaf: true } : {});
      } else return false;
      if (p) p.then((r) => { if (tok === gen && !disposed) endAct(r); });
      return true;
    }
    function endAct(result) {
      const kind = idle.act;
      idle.act = null;
      goHome();
      if ((kind === 'roam' || kind === 'roamHome') && result === 'done') restX = anim.position.x;
      idle.nextAct = quiet + urand(kind === 'roam' ? IDLE.afterRoam : IDLE.every);
      if (kind === 'yawn' && quiet >= IDLE.loafAt && !inLoaf()) idle.loafed = false;   // settle back into the loaf
      if (!settings.roam && Math.abs(restX - world.homeX) > 0.5) idle.roamHome = true;
    }
    function idleStep(dt, ctx, cd) {
      if (behaviour === 'idle') {
        idle.actT += dt;
        if (idle.act === 'look' && idle.actDur > 0) {
          const x = anim.position.x;
          const k = idle.actT / idle.actDur;
          lookArr[0] = x + idle.lookDir * (k < 0.45 ? 35 : -35); lookArr[1] = 6; lookArr[2] = 20;
          anim.setLookTarget(lookArr); lookSet = true; lookHold = 0.3;
          if (idle.actT >= idle.actDur) endAct('done');
        }
        // safety: a lost act promise never strands the timeline
        if (behaviour === 'idle' && idle.actT > 20 && !anim.busy) endAct('timeout');
        return;
      }
      if (behaviour !== 'home' || settling || pendingRest) return;
      // the idle base state is the sit: a kitten left standing at home (after the mount / a walk) sits down after 0.6 s
      if (animState() === 'stand' && !anim.busy) {
        idle.standT += dt;
        if (idle.standT >= 0.6 && supports('sit')) { idle.standT = 0; settling = true; const tok = gen; req('sit').then(() => { if (tok === gen) settling = false; }); return; }
      } else idle.standT = 0;
      if (idle.sitUpT >= 0 && simT >= idle.sitUpT) {
        idle.sitUpT = -1;
        if (inLoaf() && cd <= IDLE.holdPx) { idle.loafed = false; settling = true; const tok = gen; req('sit').then(() => { if (tok === gen) settling = false; }); return; }
      }
      if (idle.roamHome) {
        idle.roamHome = false;
        if (Math.abs(anim.position.x - world.homeX) > 0.5 && !reduced) { startAct('roamHome'); return; }
        restX = world.homeX;
      }
      if (hover.over) return;   // the pointer rests on the kitten: the hover policy owns this time
      if (quiet >= IDLE.sleepAt && far >= IDLE.farFor && supports('sleep')) { startSleep(); return; }
      if (quiet >= IDLE.loafAt && !idle.loafed && supports('loaf')) {
        idle.loafed = true;
        const tok = gen;
        req('loaf').then(() => { if (tok !== gen) return; });
        return;
      }
      if (Number.isNaN(idle.nextAct)) idle.nextAct = urand(IDLE.first);
      if (idle.suppressT > 0 || quiet < idle.nextAct) return;
      if (quiet >= IDLE.sleepAt - 4 && far >= IDLE.farFor - 4) return;   // the sleep comes next: no act now
      const kind = pickAct(ctx);
      if (!kind || !startAct(kind, { room: IDLE.loafAt - 0.3 - quiet })) idle.nextAct = quiet + 1.0;
    }

    // ---------------------------------------------------------------- M3 sleep and wake (§2.3, §2.4)
    function sleepPhase() {
      const s = animState();
      if (s === 'stir') return 'stir';
      if (s === 'loaf') return 'settle';
      if (s === 'drowsy' || s === 'lie' || s === 'sleep') return s;
      const d = anim.debug && anim.debug.sleep;
      const p = d && d.phase;
      if (p === 'settle' || p === 'loaf') return 'settle';
      if (p === 'drowsy') return 'drowsy';
      if (p === 'turn' || p === 'circle' || p === 'rise' || p === 'lie' || p === 'curl') return 'lie';
      if (p === 'sleep' || p === 'dream') return 'sleep';
      if (p === 'stir') return 'stir';
      return 'drowsy';
    }
    function startSleep() {
      leave();
      behaviour = 'sleep';
      sleep.count++;
      sleep.sleptT = 0;
      sleep.petT = 0;
      sleep.phase = inLoaf() ? 'settle' : 'drowsy';
      sleep.selfWakeAt = irng() < IDLE.selfWakeP ? urand([IDLE.selfWake[0], IDLE.selfWake[1] - IDLE.selfWake[0]]) : Infinity;
      req('sleep', { skipLoaf: inLoaf(), skipCircle: true });
    }
    function startWake(mode, cause, extra) {
      const wasPet = cause === 'pet';
      if (!wasPet) leave();
      const tok = gen;
      if (!wasPet) behaviour = 'wake';
      sleep.wakeCause = cause; sleep.wakeT = 0; sleep.mewAt = -1; sleep.mewDone = cause !== 'click';
      sleep.firstClickT = cause === 'click' ? simT : -1;
      const o = Object.assign({ mode }, extra || {});
      if (reduced && mode !== 'stir') { o.end = o.end || 'sit'; o.stretch = false; }
      if (mode === 'approach' && cause === 'approach') sleep.lastApproachT = simT;
      req('wake', o).then((r) => {
        if (tok !== gen || disposed) return;
        if (wasPet) { pet.waking = false; return; }
        if (behaviour !== 'wake') return;
        goHome();
        if (cause === 'self') { quiet = IDLE.loafAt; idle.loafed = false; idle.nextAct = quiet + urand(IDLE.every); idle.suppressT = 0; }
        else userEnd();
        if (o.end === 'loaf') idle.loafed = true;
      });
    }
    function clickWake() {
      const ph = sleepPhase();
      if (ph === 'settle' || ph === 'drowsy') startWake('approach', 'click', { stretch: false, end: 'sit' });
      else startWake('full', 'click', {});
    }
    function sleepStep(dt, cd, nearMove, ctx) {
      const ph = sleepPhase();
      sleep.phase = ph;
      if (ph === 'sleep') sleep.sleptT += dt;
      // pet while asleep (§2.4): stays asleep and purrs; after 6 s of stroking the approach wake into the loaf
      const ps = ctx && ctx.pet;
      if (sleep.petting) {
        applyPet(ctx);
        if (ps && ps.active) {
          sleep.petT += dt;
          if (sleep.petT >= IDLE.petWake) {
            startPet(ctx, false);
            pet.waking = true;
            startWake('approach', 'pet', { end: 'loaf', stretch: false, yawn: false });
            return;
          }
        } else {
          sleep.petT = 0;
          if (!ps || !(ps.level > 0)) { sleep.petting = false; endPetNow(); }
        }
      }
      // self-wake after 3-8 min (p 0.5)
      if (ph === 'sleep' && sleep.sleptT >= sleep.selfWakeAt && !sleep.petting) { startWake('full', 'self', {}); return; }
      // approach (real moves only)
      if (sleep.holdT >= 0) { if (cd <= IDLE.holdPx) sleep.holdT += dt; else sleep.holdT = -1; }
      if (nearMove && cd <= IDLE.nearPx && sleep.holdT < 0) sleep.holdT = 0;
      if (sleep.holdT >= IDLE.holdT) {
        sleep.holdT = -1;
        if (ph === 'settle' || ph === 'drowsy') {
          leave(); goHome(); resetQuiet(); idle.loafed = true; 
          req('loaf');
          return;
        }
        if (ph === 'lie') { startWake('approach', 'approach', { stretch: false, end: 'sit' }); return; }
        if (ph === 'sleep' && sleep.stirT < 0) {
          sleep.stirT = 0;
          req('wake', { mode: 'stir' });
        }
      }
      if (sleep.stirT >= 0) {
        sleep.stirT += dt;
        if (sleep.stirT >= IDLE.stirLook) {
          sleep.stirT = -1;
          if (cd <= IDLE.holdPx && simT - sleep.lastApproachT >= IDLE.approachGap) { startWake('approach', 'approach', {}); return; }
        }
      }
    }
    function wakeStep(dt) {
      sleep.wakeT += dt;
      if (!sleep.mewDone && sleep.mewAt < 0 && animState() === 'wake') sleep.mewAt = simT + VOICE.sleepyMewDelay;
      if (!sleep.mewDone && sleep.mewAt >= 0 && simT >= sleep.mewAt - 1e-6) {
        sleep.mewDone = true; sleep.mewAt = -1;
        vocal('mew', VOICE.sleepyLevel, true);
      }
      if (sleep.wanderAfterUncurl) {
        sleep.uncurlT += dt;
        if (bendNow() < 0.1 || sleep.uncurlT >= 1.0) { sleep.wanderAfterUncurl = false; startWander(lookSet ? lookArr : null); }
      }
      if (sleep.wakeT > 30 && !anim.busy) { goHome(); userEnd(); }   // safety: a lost wake promise
    }

    // ---------------------------------------------------------------- M3 pet (§2.6)
    const handArg = { part: 'body', x: 0, y: 0, z: 0 };
    function applyPet(ctx) {
      const ps = ctx && ctx.pet;
      const level = ps ? clamp(fin(ps.level, 0), 0, 1) : 0;
      let hand = null;
      if (ps && ps.hand && ps.hand.point) {
        const pt = ps.hand.point;
        handArg.part = ps.hand.part || 'body'; handArg.x = fin(pt[0], anim.position.x); handArg.y = fin(pt[1], 8); handArg.z = fin(pt[2], 0);
        hand = handArg;
      }
      pet.level = level;
      if (typeof anim.setPetting === 'function') anim.setPetting(level, hand);
      pet.applied = true;
    }
    function endPetNow() {
      if (pet.applied && typeof anim.setPetting === 'function') anim.setPetting(0, null);
      pet.applied = false;
      if (pet.active) { pet.active = false; pet.lastEndT = simT; pet.calmUsed = false; hunt.lastPlayT = simT; }
      pet.ending = false; pet.level = 0;
      sleep.petting = false;
    }
    function startPet(ctx, cut) {
      leave();
      behaviour = 'pet';
      pet.active = true; pet.sessions++; pet.ending = false; pet.startT = simT; pet.waking = false;
      resetQuiet();
      hover.session = true;   // the hover stays spent until leave + return + dwell
      if (cut) { const tok = gen; settling = false; req('sit').then(() => { if (tok !== gen) return; }); }
      applyPet(ctx);
    }
    function onPetStart(ctx) {
      if (behaviour === 'exit' || behaviour === 'carry' || behaviour === 'wander' || behaviour === 'pet') return;
      if (behaviour === 'enter' && edge.entering) return;   // arriving: the stroke is picked up at home
      if (behaviour === 'idle' && (idle.act === 'roam' || idle.act === 'roamHome')) return;   // a walking kitten is not petted
      if (behaviour === 'sleep') {
        const ph = sleepPhase();
        if (ph === 'settle' || ph === 'drowsy') { startPet(ctx, false); req('loaf'); idle.loafed = true; return; }
        if (ph === 'lie') { startPet(ctx, false); pet.waking = true; startWake('approach', 'pet', { stretch: false, end: 'loaf' }); return; }
        if (!sleep.petting) { sleep.petting = true; sleep.petT = 0; pet.sessions++; }
        applyPet(ctx);
        return;
      }
      const cut = behaviour === 'hover' || behaviour === 'hunt' || (behaviour === 'idle' && !inLoaf());
      startPet(ctx, cut);
    }
    function petStep(dt, ctx) {
      const ps = ctx && ctx.pet;
      applyPet(ctx);
      resetQuiet();
      if (!pet.ending && ps && ps.active === false && !pet.waking) { pet.ending = true; pet.endT = simT; }
      if (pet.ending) {
        const t = simT - pet.endT;
        if ((t >= 0.3 && !voice.purrOn && pet.level <= 0) || t >= 1.8) {
          endPetNow();
          goHome();
          userEnd();
          settleHome();
        }
      }
    }

    // ---------------------------------------------------------------- M3 carry (§2.6, §3.8)
    function startCarry() {
      const st = animState();
      const fromSleep = behaviour === 'sleep' || st === 'sleep' || st === 'lie' || st === 'drowsy' || st === 'stir';
      leave();
      const tok = gen;
      behaviour = 'carry';
      resetQuiet();
      Object.assign(carry, { active: true, phase: 'held', fromSleep, releaseT: 0, landT: -1, homeDone: false,
        stillT: 0, stillMew: false, heldT: 0, touchT: -1 });
      carry.count++;
      req('pickup').then((r) => { if (tok !== gen) return; if (r !== 'done' && carry.phase === 'held' && anim.state !== 'carried') { /* lost */ } });
    }
    function dropCarry(e) {
      if (!carry.active || carry.phase !== 'held') return;
      carry.phase = 'drop';
      carry.releaseT = simT;
      carry.dropX = anim.position.x;
      carry.h = anim.position.y;
      // release velocity (stage cm/s, y up): main's vxCm/vyCm when present, else the css px/s payload converted here
      const vxCm = e && Number.isFinite(e.vxCm) ? e.vxCm : fin(e && e.vx, 0) / (world.pxX || world.pxPerCm || 9.6);
      const vyCm = e && Number.isFinite(e.vyCm) ? e.vyCm : -fin(e && e.vy, 0) / (world.pxPerCm || 9.6);
      let o;
      if (reduced) o = { vx: 0, vy: 0, x: clamp(anim.position.x, world.homeMin, world.homeMax) };
      else o = { vx: clamp(0.5 * vxCm, -60, 60), vy: clamp(0.5 * vyCm, -40, 40), homeMin: world.homeMin, homeMax: world.homeMax };
      carry.vx = o.vx; carry.vy = o.vy;
      const tok = gen;
      req('drop', o).then((r) => { if (tok !== gen || disposed) return; if (r === 'done') landed(); else if (carry.phase === 'drop') landed(); });
    }
    function landed() {
      if (carry.homeDone) return;
      carry.homeDone = true;
      const landX = anim.position.x;
      const home = clamp(landX, world.homeMin, world.homeMax);
      const dc = anim.debug && anim.debug.carry;
      carry.last = { dropX: carry.dropX, landX, h: carry.h, frontFirstMs: dc && Number.isFinite(dc.frontFirstMs) ? dc.frontFirstMs : null,
        landT: carry.landT, homeX: home };
      world.homeX = home; restX = home; idle.roamsAway = 0;
      if (onHomeChange) { try { onHomeChange(home); } catch (_) { /* ignore */ } }
      userEnd();
      const d = Math.abs(landX - home);
      if (d > 0.5 && !reduced && (supports('roamTo') || supports('walkTo'))) {
        carry.phase = 'walk';
        const tok = gen;
        const o = { x: home, speed: clamp(d / 1.2, 12.5, 18), pauses: 0, end: 'sit' };
        const p = supports('roamTo') ? req('roamTo', o)
          : req('walkTo', { x: home, face: true }).then((r) => (r === 'done' && tok === gen ? req('sit') : r));
        p.then(() => { if (tok === gen && !disposed) finishCarry(); });
      } else finishCarry();
    }
    function finishCarry() {
      const fromSleep = carry.fromSleep;
      carry.active = false; carry.phase = null;
      hunt.lastPlayT = simT;
      goHome();
      if (fromSleep && supports('yawn') && irng() < 0.7) startAct('yawn', { extra: true });
    }
    function carryStep(dt, events) {
      if (carry.phase === 'held') {
        carry.heldT += dt;
        // still > 4 s → p 0.3 tiny mew (subject to the caps)
        if (carry.stillT > 4 && !carry.stillMew) { carry.stillMew = true; if (irng() < 0.3) vocal('mew', 0.6); }
        if (carry.heldT > 1.0 && anim.state !== 'carried' && !isAir()) { carry.active = false; carry.phase = null; goHome(); userEnd(); }
      } else if (carry.phase === 'drop') {
        if (carry.landT < 0 && anim.state === 'land') carry.landT = simT - carry.releaseT;
        // repair2 (SELF S1): a drop that lands outside the home range walks home as soon as the landing absorb is
        // over (0.3 s after touchdown or the label leaves 'land', on the floor), not after the drop's own landing sit + recover turn; the
        // roamTo starts from the stand / crouch. A drop inside the home range keeps its landing sit.
        if (carry.landT >= 0 && !isAir() && !(carry.touchT >= 0)) carry.touchT = simT;
        if (carry.touchT >= 0 && (anim.state !== 'land' || simT - carry.touchT > 0.3) && !isAir() && !reduced && !carry.homeDone) {
          const lx = anim.position.x;
          if (Math.abs(lx - clamp(lx, world.homeMin, world.homeMax)) > 0.5 && supports('roamTo')) landed();
        }
        if (simT - carry.releaseT > 6 && !anim.busy) landed();   // safety: a lost drop promise
      }
    }

    // ---------------------------------------------------------------- M4 hunt + idle bat (§3.12)
    /** The hunt's target for the animator: the prey in stage cm, or null when it is gone (the hunt then aborts). */
    function preyTarget() {
      if (!hunt.active || hunt.prey === null || hunt.prey === 'gone' || hunt.btn) return null;
      return hunt.tgt;
    }
    const getTarget = () => preyTarget();
    function preyUpdate(ctx) {
      // keep the target in stage cm: the look cursor when main gives one, else the nose offset of the prey event
      const c = ctx && ctx.cursor;
      if (c && Number.isFinite(c[0])) { hunt.tgt[0] = c[0]; hunt.tgt[1] = Math.max(0, fin(c[1], 0)); }
      else if (Number.isFinite(hunt.preyDx)) { hunt.tgt[0] = anim.position.x + hunt.preyDx / (world.pxX || world.pxPerCm); hunt.tgt[1] = 0; }
      hunt.tgt[0] = clamp(hunt.tgt[0], world.minX, world.maxX);
      hunt.btn = !!(ctx && ctx.buttons);
    }
    /** Why a hunt may not start now (null = it may). Every gate of §3.12. */
    function huntBlock(ctx) {
      if (behaviour !== 'home' && behaviour !== 'idle') return 'behaviour';
      if (settling || pendingRest || hover.over) return 'busy';
      if (idle.act === 'roamHome' || edge.adopting) return 'busy';
      if (ctx && ctx.buttons) return 'button';
      const pt = ctx && ctx.pointerType;
      if (pt && pt !== 'mouse' && pt !== 'pen') return 'touch';
      const c = ctx && ctx.calm;
      if (c && (c.selecting || fin(c.scrollT, Infinity) < HUNT.calm || fin(c.keyT, Infinity) < HUNT.calm)) return 'calm';
      if (simT - hunt.lastPlayT < HUNT.afterPlay) return 'afterPlay';
      if (simT < hunt.nextOkT) return 'cool';
      let n = 0;
      for (let i = 0; i < hunt.starts.length; i++) if (simT - hunt.starts[i] < HUNT.win) n++;
      if (n >= HUNT.per2min) return 'rate';
      if (isAir()) return 'air';
      return null;
    }
    function startHunt(ctx) {
      const full = settings.roam && !reduced && supports('hunt');
      leave();
      const tok = gen;
      behaviour = 'hunt';
      hunt.active = true; hunt.t = 0; hunt.mode = full ? 'hunt' : 'look';
      hunt.starts.push(simT); if (hunt.starts.length > 8) hunt.starts.shift();
      hunt.nextOkT = simT + urand(HUNT.cool);
      preyUpdate(ctx);
      if (full) {
        hunt.count++;
        hunt.x0 = restX;
        req('hunt', { getTarget, homeX: restX }).then((r) => { if (tok === gen && !disposed) endHunt(r); });
      } else hunt.looks++;
    }
    function endHunt(result) {
      if (!hunt.active) return;
      hunt.last = { mode: hunt.mode, result, t: hunt.t, homeErrCm: Math.abs(anim.position.x - restX), x: hunt.tgt[0] };
      hunt.active = false; hunt.mode = null;
      goHome();
      userEnd();
      hover.session = false;
      if (result === 'done') settleHome();
    }
    function huntStep(dt, ctx) {
      hunt.t += dt;
      preyUpdate(ctx);
      if (hunt.mode === 'look') {
        // reduced motion / roam off / no hunt kind: a 1.5 s lock-on look at the prey, nothing else
        lookArr[0] = hunt.tgt[0]; lookArr[1] = Math.max(1, hunt.tgt[1]); lookArr[2] = 12;
        anim.setLookTarget(lookArr); lookSet = true; lookHold = 0.3;
        if (hunt.t >= HUNT.lookT) endHunt('done');
      } else if (hunt.t > 0.5 && !anim.busy) endHunt('done');   // INTEG M4: the kind has ended (its promise may resolve
        // only after this frame's microtasks; a host that steps several frames in one task would otherwise see the label lag)
      else if (hunt.t > HUNT.maxT && !anim.busy) endHunt('timeout');   // safety: a lost hunt promise
    }
    /** A prey froze (or is still frozen): start a hunt if every gate passes; from the loaf: rise first (≥ 1.2 s). */
    function huntTry(ctx) {
      if (hunt.prey !== 'freeze') return;
      const why = huntBlock(ctx);
      hunt.blocked = why;
      if (why) { if (!hunt.counted) { hunt.counted = true; hunt.why[why] = (hunt.why[why] || 0) + 1; } return; }
      if (inLoaf() && supports('sit')) {
        if (hunt.riseAt < 0) {
          hunt.riseAt = simT + HUNT.riseT;
          idle.loafed = false; settling = true;
          const tok = gen;
          req('sit').then(() => { if (tok === gen) settling = false; });
        }
        return;
      }
      startHunt(ctx);
    }
    /** Idle bat: the cursor rests 0.3 s in a box 3-14 cm above the floor within 6 cm of the head → bat { x, y }. */
    function batStep(dt, ctx) {
      const c = ctx && ctx.cursor;
      if (!c) { bat.row = 0; bat.restT = 0; bat.armed = false; bat.cx = NaN; return; }
      const hx = anim.position.x, inBox = c[1] >= HUNT.batBox[0] && c[1] <= HUNT.batBox[1] && Math.abs(c[0] - hx) <= HUNT.batNear;
      // a real move of the pointer (stage cm; body motion under a still pointer never arms) arms one bat
      const moved = !(Math.abs(c[0] - bat.cx) < HUNT.batStill && Math.abs(c[1] - bat.cy) < HUNT.batStill);
      if (moved) { if (bat.cx === bat.cx) bat.armed = true; bat.cx = c[0]; bat.cy = c[1]; bat.restT = 0; }
      else bat.restT += dt;
      if (!inBox) { bat.row = 0; return; }
      if (!bat.armed || bat.restT < HUNT.batRest || simT - bat.lastT < HUNT.batCool || bat.row >= HUNT.batRow) return;
      const ok = behaviour === 'home' && !settling && !pendingRest && !hover.over && !reduced && supports('bat') &&
        !(ctx.buttons) && !inLoaf() && (animState() === 'sit' || animState() === 'stand') && !anim.busy;
      if (!ok) return;
      bat.armed = false;
      if (ctx.hitNow && ctx.hitNow()) return;             // the pointer rests ON the kitten: the hover policy owns it
      bat.count++; bat.row++; bat.lastT = simT; bat.restT = 0;
      bat.last = { x: c[0], y: c[1], t: simT };
      lookArr[0] = c[0]; lookArr[1] = c[1]; lookArr[2] = fin(c[2], 12); lookSet = true;
      startHover('bat', true);
    }

    // ---------------------------------------------------------------- M4 arrive / leave / adopt (§3.14, §3.15)
    function nearSide(x) { return x < world.vwCm / 2 ? -1 : 1; }
    function edgeX(side) { return side < 0 ? -EDGE.off : world.vwCm + EDGE.off; }
    function startAdopt(x) {
      edge.pendingAdopt = NaN;
      const d = Math.abs(anim.position.x - x);
      if (d <= 0.5 || reduced || !(supports('roamTo') || supports('walkTo'))) { restX = x; return false; }
      leave();
      const tok = gen;
      behaviour = 'idle'; idle.act = 'adopt'; idle.actT = 0; idle.actDur = 0;
      edge.adopting = true; edge.adopts++;
      const o = { x, speed: clamp(d / 3.6, 10, 30), pauses: 0, end: 'sit' };   // ≤ 4.5 s with the rise and the sit
      const p = supports('roamTo') ? req('roamTo', o)
        : req('walkTo', { x, face: true }).then((r) => (r === 'done' && tok === gen ? req('sit') : r));
      p.then((r) => {
        if (tok !== gen || disposed) return;
        edge.adopting = false; idle.act = null;
        restX = r === 'done' ? x : anim.position.x;
        goHome();
        idle.suppressT = IDLE.userGap;
      });
      return true;
    }

    // ---------------------------------------------------------------- clicks (§2.4, §2.5)
    function burstCount(e) {
      if (e && Number.isFinite(e.n)) return e.n;
      const x = fin(e && e.x, 0), y = fin(e && e.y, 0);
      const c = voice.clicks;
      while (c.length && simT - c[0][0] > VOICE.burstT) c.shift();
      if (c.length && Math.hypot(x - c[0][1], y - c[0][2]) > VOICE.burstPx) c.length = 0;
      c.push([simT, x, y]);
      return c.length;
    }
    function glance() { glanceT = 0.8; }
    function onClick(e, cursor, ctx) {
      userEvtT = simT;
      resetQuiet();
      if (ctx && ctx.disarm) ctx.disarm();
      if (behaviour === 'exit' || behaviour === 'carry') return;   // carry: the release is the drop
      if (behaviour === 'enter' && edge.entering) { glance(); return; }   // arriving: a glance, the walk-in goes on
      const n = burstCount(e);
      if (behaviour === 'sleep') { clickWake(); return; }
      if (voice.trillQuietT > 0) { glance(); return; }
      if (n >= 3) {
        voice.trillQuietT = VOICE.trillQuiet;
        glance();
        if (!vocal('trill', 1) && simT - voice.lastT < VOICE.gap) voice.pendingTrillAt = voice.lastT + VOICE.gap;
        return;
      }
      if (behaviour === 'wake') {
        if (sleep.wakeCause !== 'click' || simT - sleep.firstClickT >= 0.6) {
          clickVocal();
          sleep.wanderAfterUncurl = true; sleep.uncurlT = 0;
        } else glance();
        return;
      }
      if (behaviour === 'wander') {
        glance();
        if (simT - voice.lastWanderMewT >= VOICE.wanderMewGap && clickVocal()) voice.lastWanderMewT = simT;
        return;
      }
      clickVocal();
      voice.lastWanderMewT = simT;
      startWander(cursor);
    }

    // ---------------------------------------------------------------- per frame
    function update(dt, events, ctx) {
      if (disposed) return;
      dt = fin(dt, 0);
      simT += dt;
      const cursor = ctx && ctx.cursor;
      hover.over = !!(ctx && ctx.over);
      // cursor distance (css px from the head) and real near moves
      let cd = ctx && typeof ctx.cursorDist === 'number' ? ctx.cursorDist : NaN;
      if (Number.isNaN(cd)) cd = cursor ? Math.hypot(cursor[0] - anim.position.x, cursor[1] - 10) * world.pxPerCm : Infinity;
      let nearMove;
      const calm = ctx && ctx.calm;
      if (calm && typeof calm.nearMoveT === 'number') nearMove = calm.nearMoveT < dt + 1e-3;
      else nearMove = !!(cursor && lastCursor && (Math.abs(cursor[0] - lastCursor[0]) > 1e-6 || Math.abs(cursor[1] - lastCursor[1]) > 1e-6));
      if (cursor) { if (!lastCursor) lastCursor = [0, 0]; lastCursor[0] = cursor[0]; lastCursor[1] = cursor[1]; } else lastCursor = null;
      nearMove = nearMove && cd <= IDLE.nearPx;
      far = cd > IDLE.farPx ? far + dt : 0;
      quiet += dt;
      if (idle.suppressT > 0) idle.suppressT -= dt;
      if (voice.trillQuietT > 0) voice.trillQuietT -= dt;
      if (voice.purrOn) voice.purrT += dt;
      if (voice.pendingTrillAt && simT >= voice.pendingTrillAt) { voice.pendingTrillAt = 0; vocal('trill', 1, true); }
      if (nearMove && behaviour !== 'sleep') {
        resetQuiet();
        if (behaviour === 'home' && inLoaf() && idle.loafed && idle.sitUpT < 0) idle.sitUpT = simT + IDLE.sitUpT;
      }

      for (let i = 0; i < events.length; i++) {
        const e = events[i];
        if (!e) continue;
        const ty = e.type;
        if (ty === 'drag-start') {
          userEvtT = simT;
          if (behaviour === 'exit' || isAir() || !supports('pickup') || (behaviour === 'enter' && edge.entering)) continue;
          if (carry.active && carry.phase === 'held') continue;
          startCarry();
        } else if (ty === 'drag-move') {
          userEvtT = simT;
          if (carry.active && carry.phase === 'held') {
            const sp = Math.hypot(fin(e.vx, 0), fin(e.vy, 0));
            carry.stillT = sp < 40 ? carry.stillT + dt : 0;
          }
        } else if (ty === 'drag-end') {
          userEvtT = simT;
          dropCarry(e);
        } else if (ty === 'click') {
          onClick(e, cursor, ctx);
        } else if (ty === 'pet-start') {
          userEvtT = simT;
          resetQuiet();
          onPetStart(ctx);
        } else if (ty === 'pet-end') {
          if (behaviour === 'pet' && !pet.ending) { pet.ending = true; pet.endT = simT; }
          if (behaviour === 'sleep' && sleep.petting) sleep.petT = 0;
        } else if (ty === 'hover-rest') {
          // at home: start now; while the kitten sits back down or does a self act (not a roam): start after it;
          // during a wander, pet, carry, sleep or wake: ignored
          resetQuiet();
          if (behaviour === 'home' || behaviour === 'enter') pendingRest = true;
          else if (behaviour === 'idle' && idle.act !== 'roam' && idle.act !== 'roamHome') pendingRest = true;
        } else if (ty === 'prey') {
          // a still prey that times out (why 'idle') stays the target of a running hunt; a lost one aborts it
          if (e.phase === 'gone' && e.why === 'idle' && hunt.active) continue;
          hunt.prey = e.phase === 'scurry' || e.phase === 'freeze' ? e.phase : 'gone';
          if (e.phase === 'freeze') { hunt.freezes++; hunt.counted = false; }
          hunt.preyT = simT; hunt.preyX = fin(e.x, 0); hunt.preyY = fin(e.y, 0); hunt.preyDx = fin(e.dx, NaN);
        } else if (ty === 'hover-leave' || ty === 'hover-enter') {
          hover.session = false;
          pendingRest = false;
        }
      }
      // a stroke session that began while the kitten could not be petted (walking, carried) starts the pet once it can
      const psx = ctx && ctx.pet;
      if (psx && psx.active && !pet.active && !sleep.petting && (behaviour === 'home' || behaviour === 'idle' || behaviour === 'hover')) onPetStart(ctx);
      if (pendingRest && behaviour !== 'home' && behaviour !== 'enter' && behaviour !== 'idle') pendingRest = false;
      if (pendingRest && behaviour === 'home' && !settling) {
        pendingRest = false;
        hover.session = true;
        if (simT - pet.lastEndT <= PET_CALM_T) {
          // within 3 s after a pet session: one calm extra at most, never a dance or a big action
          if (!pet.calmUsed) { pet.calmUsed = true; const k = calmKind(); if (k) { hover.extras++; startHover(k, true); } }
        } else startHover(nextKind(), false);
      }

      if (behaviour === 'enter') {
        enterT += dt;
        if (edge.entering) { if (enterT > EDGE.enterMax && !anim.busy) { edge.entering = false; goHome(); } }   // safety
        else if (enterT >= 0.4) behaviour = 'home';
      }

      // extras while the pointer keeps resting after an action
      if (behaviour === 'home' && hover.session && hover.over && !settling && hover.extras < MAX_EXTRAS) {
        extraT += dt;
        if (extraT >= extraWait) {
          extraT = 0;
          extraWait = 3.5 + rng() * 1.5;
          if (ctx && ctx.hitNow && ctx.hitNow()) {
            const k = calmKind();
            if (k) { hover.extras++; startHover(k, true); }
          }
        }
      }

      // behaviour steps
      if (behaviour === 'pet') petStep(dt, ctx);
      else if (behaviour === 'sleep') sleepStep(dt, cd, nearMove, ctx);
      else if (behaviour === 'wake') wakeStep(dt);
      else if (behaviour === 'carry') carryStep(dt, events);
      else if (behaviour === 'hunt') huntStep(dt, ctx);
      // M4: cross-tab adopt (awake at home), the hunt trigger, the idle bat
      if (behaviour === 'home' && edge.pendingAdopt === edge.pendingAdopt && !settling) startAdopt(edge.pendingAdopt);
      if (hunt.riseAt >= 0 && simT >= hunt.riseAt) {
        // the rise from the loaf takes ≥ 1.2 s; a slow one gets ≤ 1 s more, then the prey is let go
        const t0 = hunt.riseAt;
        hunt.riseAt = -1;
        if (settling || inLoaf()) { if (simT - hunt.preyT < HUNT.riseT + 1.0) hunt.riseAt = t0 + 0.1; }
        else huntTry(ctx);
      }
      else if (hunt.riseAt < 0 && hunt.prey === 'freeze' && simT - hunt.preyT < 0.5) huntTry(ctx);
      if (hunt.prey === 'gone' || simT - hunt.preyT > 3.5) { if (!hunt.active) hunt.prey = null; }
      if (behaviour === 'home') batStep(dt, ctx);
      if (behaviour === 'home' || behaviour === 'idle') idleStep(dt, ctx, cd);

      // wander tracking
      if (wander.active) {
        wander.t += dt;
        const x = anim.position.x;
        if (x < wander.minX) wander.minX = x;
        if (x > wander.maxX) wander.maxX = x;
        if (Math.abs(x - wander.homeX) > 2) wander.left = true;
        const v = dt > 0 ? Math.abs(x - wander.prevX) / dt : 0;
        if (anim.state === 'walk' || anim.state === 'trot') { fb.dist += Math.abs(x - wander.prevX); fb.walkT += dt; }
        wander.prevX = x;
        // homeT = the final arrival: back within 0.5 cm of home and slow, and still there at the end
        if (Math.abs(x - wander.homeX) > 0.5) wander.homeT = null;
        else if (wander.left && wander.homeT === null && v < 0.5) wander.homeT = wander.t;
        if (wander.mode !== 'animator') fallbackStep(dt);
        // safety: never stuck in 'wander' (animator promise lost)
        if (wander.active && wander.t > 30) endWander('timeout');
      }

      // look target (a sleeping or waking kitten does not track the cursor; the loaf look sweep sets its own)
      const st = animState();
      const dozy = behaviour === 'sleep' || (behaviour === 'wake' && (st === 'stir' || sleep.wakeT < 0.6)) || behaviour === 'carry';
      if (behaviour === 'wander' && wander.active) {
        if (glanceT > 0) {
          glanceT -= dt;
          if (cursor && wander.mode === 'animator') { lookArr[0] = cursor[0]; lookArr[1] = cursor[1]; lookArr[2] = cursor[2]; }
          anim.setLookTarget(lookArr); lookSet = true;
        } else if (lookSet) { anim.setLookTarget(null); lookSet = false; }
      } else if (behaviour === 'idle' && idle.act === 'look' && idle.actDur > 0) {
        // set by idleStep
      } else if (behaviour === 'hunt' && hunt.mode === 'hunt') {
        // INTEG M4 (play's request): the hunt kind aims the eyes itself (the prey, the trap peek, the proud look at the
        // viewer); the animator's look target would override those beats
        if (lookSet) { anim.setLookTarget(null); lookSet = false; }
      } else if (behaviour !== 'exit' && !dozy) {
        if (cursor) {
          lookArr[0] = cursor[0]; lookArr[1] = cursor[1]; lookArr[2] = cursor[2];
          lookHold = 0.5;
          anim.setLookTarget(lookArr); lookSet = true;
        } else if (lookSet) {
          lookHold -= dt;
          if (lookHold <= 0) { anim.setLookTarget(null); lookSet = false; }
        }
      } else if (dozy && lookSet) { anim.setLookTarget(null); lookSet = false; }

      label = computeLabel(st);
    }

    const LBL = {};
    const lbl = (p, k) => { const key = p + k; return LBL[key] || (LBL[key] = key); };   // (string concat is cheap; the cache keeps label identity stable)
    function computeLabel(st) {
      switch (behaviour) {
        case 'home': return st || 'sit';
        case 'hover': return lbl('hover-', hover.action);
        case 'idle': return lbl('idle-', idle.act === 'roamHome' ? 'roam' : idle.act === 'adopt' ? 'walk' : idle.act || 'look');
        case 'sleep': return SLEEPISH[st] ? st : sleep.phase === 'settle' ? 'loaf' : sleep.phase || 'drowsy';
        case 'wake': return st === 'stir' ? 'stir' : 'wake';
        case 'pet': return voice.purrOn ? 'purr' : 'pet';
        case 'carry': return st === 'stand' ? 'sit' : st || 'carried';
        default: return behaviour;
      }
    }

    function trackCanvas(left, right) {
      if (!wander.active) return;
      if (left < wander.minLeft) wander.minLeft = left;
      if (right > wander.maxRight) wander.maxRight = right;
    }

    const infoOut = {
      behaviour: '', label: '', settling: false, features: FEATURES,
      hover: { over: false, dwell: 0, action: null, extras: 0, last: null, count: 0, session: false },
      wander: { active: false, t: 0, phase: null, mode: null, homeX: 0, seed: 0, count: 0, last: null },
      idle: { quiet: 0, far: 0, nextAct: 0, suppressT: 0, lastAct: null, acts: 0, act: null, roams: 0, restX: 0, loafed: false },
      pet: { active: false, level: 0, sessions: 0, asleep: false },
      carry: { active: false, phase: null, count: 0, last: null },
      sleep: { phase: null, sleptT: 0, count: 0, wakeCause: null },
      voice: { calls: 0, lastKind: null, capped: 0, purr: false },
      hunt: { active: false, mode: null, count: 0, looks: 0, prey: null, blocked: null, nextOkT: 0, last: null, lastPlayT: 0, batCount: 0, batLast: null },
      edge: { entering: false, plan: null, exitPlan: null, adopts: 0, pendingAdopt: NaN, adopting: false },
      simT: 0,
    };

    const api = {
      get label() { return label; },
      get behaviour() { return behaviour; },
      get busy() { return behaviour === 'hover' || behaviour === 'wander' || behaviour === 'idle' || behaviour === 'carry' || settling; },
      get moving() { return behaviour === 'wander' || behaviour === 'hover' || behaviour === 'idle' || behaviour === 'carry' || settling || !!anim.busy; },
      get reduced() { return reduced; },
      get wanderActive() { return wander.active; },
      get restX() { return restX; },
      get thumpOk() { return carry.active && carry.phase === 'drop'; },
      get features() { return FEATURES; },
      world,
      settings,
      actions: hoverKinds,
      supports,
      update,
      trackCanvas,
      purrLevel(L) { return voice.purrT > 45 ? 0.5 : 0.35 + 0.65 * clamp(fin(L, 0), 0, 1); },
      setWorld(w) {
        world.vwCm = w.vwCm; world.minX = w.minX; world.maxX = w.maxX;
        world.floorCm = Number.isFinite(w.floorCm) ? w.floorCm : world.maxX - world.minX;
        if (Number.isFinite(w.pxPerCm) && w.pxPerCm > 0) world.pxPerCm = w.pxPerCm;
        if (Number.isFinite(w.pxX) && w.pxX > 0) world.pxX = w.pxX;
        world.homeMin = Number.isFinite(w.homeMin) ? w.homeMin : world.minX;
        world.homeMax = Number.isFinite(w.homeMax) ? w.homeMax : world.maxX;
        const homeChanged = Math.abs(world.homeX - w.homeX) > 1e-6;
        world.homeX = w.homeX;
        if (homeChanged) restX = world.homeX;
        restX = clamp(restX, world.minX, world.maxX);
        if (typeof anim.setBounds === 'function') anim.setBounds(world.minX, world.maxX);
        if (wander.active) {
          wander.homeX = restX;
          if (homeChanged && typeof anim.setHome === 'function') anim.setHome(restX);
        }
      },
      setSettings(s) {
        if (!s) return;
        if (s.roam !== undefined) settings.roam = !!s.roam;
        if (s.sound !== undefined) settings.sound = !!s.sound;
        if (!settings.roam && Math.abs(restX - world.homeX) > 0.5) idle.roamHome = true;   // finish the leg, then home once
      },
      setReduced(b) { reduced = !!b; bag = []; },
      seed(n) { rng = MK.math.rng((n >>> 0) || 1); irng = MK.math.rng((((n >>> 0) || 1) ^ 0x5bd1e995) >>> 0 || 1); bag = []; lastKind = null; },
      request(kind, o) {
        o = o || {};
        if (kind === 'wander') { startWander(o.lookAt || null); return true; }
        if (kind === 'hover') {
          if (behaviour === 'wander' || behaviour === 'exit') return false;
          hover.session = true;
          return startHover(o.kind && supports(o.kind) ? o.kind : nextKind(), false);
        }
        if (behaviour === 'exit') return false;
        if (kind === 'sleep') { if (!supports('sleep')) return false; startSleep(); return true; }
        if (kind === 'loaf') { if (!supports('loaf')) return false; leave(); goHome(); quiet = Math.max(quiet, IDLE.loafAt); idle.loafed = true; idle.nextAct = quiet + urand(IDLE.every); req('loaf'); return true; }
        if (kind === 'wake') { if (behaviour !== 'sleep') return false; startWake(o.mode || 'approach', o.cause || 'debug', o.mode === 'stir' ? {} : { end: o.end || 'sit' }); return true; }
        if (kind === 'act') { if (behaviour !== 'home') return false; return startAct(o.kind || pickAct(null) || 'look', {}); }
        if (kind === 'quiet') { quiet = fin(o.t, quiet); far = fin(o.far, far); return true; }
        return false;
      },
      /** Leave (unmount, §3.14), from any state: stop everything (M3 behaviour; no animator request). With
       *  `{ toX, deadline }` (main's edge target) or `{ auto: true }` (the brain picks the nearest edge) the brain also
       *  requests `exit` when the kitten can walk off (awake on the floor, not reduced, the kind supported) and returns
       *  true; false = main fades 0.4 s (carried, airborne, asleep, reduced, no exit kind). Idempotent: a second call
       *  returns the first answer. info().edge.exitPlan = { mode: 'walk', toX, side, deadline } | { mode: 'fade', why }. */
      exit(o) {
        if (behaviour === 'exit') return !!(edge.exitPlan && edge.exitPlan.mode === 'walk');
        const st = animState();
        const asleep = behaviour === 'sleep' || st === 'sleep' || st === 'lie' || st === 'stir' || st === 'drowsy';
        const held = (carry.active && carry.phase === 'held') || st === 'carried';
        const air = isAir();
        leave('exit'); behaviour = 'exit'; label = 'exit'; carry.active = false; carry.phase = null;
        edge.pendingAdopt = NaN;
        const want = !!(o && (o.auto || Number.isFinite(o.toX)));
        const why = asleep ? 'asleep' : held ? 'carried' : air ? 'air' : reduced ? 'reduced' : !supports('exit') ? 'kind' : null;
        if (!want || why) { edge.exitPlan = { mode: 'fade', why: why || 'main' }; return false; }
        const side = Number.isFinite(o.toX) ? (o.toX < anim.position.x ? -1 : 1) : nearSide(anim.position.x);
        const toX = Number.isFinite(o.toX) ? o.toX : edgeX(side);
        const deadline = Number.isFinite(o.deadline) ? o.deadline : EDGE.exitDeadline;
        edge.exitPlan = { mode: 'walk', toX, side, deadline };
        if (Number.isFinite(o.edgeX)) req('exit', { toX, deadline, edgeX: o.edgeX }); else req('exit', { toX, deadline });
        return true;
      },
      /** Arrive (mount, §3.14): main calls it once after setWorld, before the first update, with its own off-screen
       *  start (`fromX`, walking envelope ≥ 1 cm past the nearest edge) and `toX` (default the rest spot). Requests
       *  `enter { fromX, toX }` and keeps behaviour/label 'enter' until it resolves (no hover, idle acts, hunt, pet or
       *  carry meanwhile; a click only glances), then 'home' with restX = toX and quiet 0. → true; false = main does the
       *  M1 fade-in sit (reduced, no enter kind, already arrived). */
      enter(o) {
        if (behaviour !== 'enter' || edge.plan) return !!(edge.plan && edge.plan.mode === 'walk');
        const toX = o && Number.isFinite(o.toX) ? clamp(o.toX, world.minX, world.maxX) : restX;
        const side = o && Number.isFinite(o.fromX) ? (o.fromX < toX ? -1 : 1) : nearSide(toX);
        const fromX = o && Number.isFinite(o.fromX) ? o.fromX : edgeX(side);
        if (reduced || !supports('enter')) { edge.plan = { mode: 'fade', toX }; return false; }
        edge.entering = true; enterT = 0;
        const tok = gen;
        edge.plan = { mode: 'walk', fromX, toX, side };
        req('enter', { fromX, toX }).then((r) => {
          if (tok !== gen || disposed || behaviour !== 'enter') return;
          edge.entering = false;
          restX = toX;
          goHome();
          resetQuiet();
          idle.suppressT = IDLE.userGap;
        });
        return true;
      },
      /** arrive() = enter() with the brain's own nearest-edge start → the plan ({ mode: 'walk', fromX, toX, side } |
       *  { mode: 'fade', toX }). */
      arrive() { api.enter(); return edge.plan; },
      /** The saved spot changed in another tab (§3.15): awake at home or in a self act → walk there (≤ 4.5 s, even with
       *  roam off); asleep / waking / busy with the user → adopt when back home. The saved home becomes x at once. */
      /** → 'walk' (walking there now) | 'done' (already there, or reduced: adopted in place) | 'deferred' | false */
      adoptHome(x) {
        if (!Number.isFinite(x) || behaviour === 'exit') return false;
        x = clamp(x, world.minX, world.maxX);
        world.homeX = x;
        if ((behaviour === 'home' || (behaviour === 'idle' && idle.act !== 'adopt')) && !settling) return startAdopt(x) ? 'walk' : 'done';
        edge.pendingAdopt = x;
        return 'deferred';
      },
      /** Tab return (§3.15) after `hiddenS` sim-free seconds: < 120 → 'resume'; ≥ 120 awake at home → 'loaf' (quiet 30);
       *  ≥ 600 → 'sleep' (quiet 45, far 10); asleep stays asleep ('asleep'). Main pre-rolls the animator after it. */
      tabReturn(hiddenS) {
        const h = fin(hiddenS, 0);
        if (behaviour === 'sleep') return 'asleep';
        if (h < 120 || (behaviour !== 'home' && behaviour !== 'idle') || settling) return 'resume';
        if (h >= 600 && supports('sleep')) { quiet = Math.max(quiet, IDLE.sleepAt); far = Math.max(far, IDLE.farFor); startSleep(); return 'sleep'; }
        if (!supports('loaf')) return 'resume';
        leave(); goHome(); quiet = Math.max(quiet, IDLE.loafAt); idle.loafed = true; idle.nextAct = quiet + urand(IDLE.every);
        req('loaf');
        return 'loaf';
      },
      info() {
        infoOut.behaviour = behaviour; infoOut.label = label;
        const h = infoOut.hover;
        h.over = hover.over; h.action = hover.action; h.extras = hover.extras; h.last = hover.last;
        h.count = hover.count; h.session = hover.session; infoOut.settling = settling;
        const w = infoOut.wander;
        w.active = wander.active; w.t = wander.active ? wander.t : 0; w.phase = wander.phase; w.mode = wander.mode;
        w.homeX = wander.homeX; w.seed = wander.seed; w.count = wander.count; w.last = wander.last;
        w.homeT = wander.homeT; w.legs = fb.legs;
        const id = infoOut.idle;
        id.quiet = quiet; id.far = far; id.nextAct = idle.nextAct; id.suppressT = Math.max(0, idle.suppressT);
        id.lastAct = idle.lastAct; id.acts = idle.acts; id.act = idle.act; id.roams = idle.roams; id.restX = restX; id.loafed = idle.loafed;
        const pi = infoOut.pet;
        pi.active = pet.active || !!sleep.petting; pi.level = pet.level; pi.sessions = pet.sessions; pi.asleep = !!sleep.petting;
        const ci = infoOut.carry;
        ci.active = carry.active; ci.phase = carry.phase; ci.count = carry.count; ci.last = carry.last;
        const si = infoOut.sleep;
        si.phase = behaviour === 'sleep' ? sleep.phase : behaviour === 'wake' ? 'wake' : null;
        si.sleptT = sleep.sleptT; si.count = sleep.count; si.wakeCause = sleep.wakeCause;
        const vi = infoOut.voice;
        vi.calls = voice.calls; vi.lastKind = voice.lastKind; vi.capped = voice.capped; vi.purr = voice.purrOn;
        const hi = infoOut.hunt;
        hi.active = hunt.active; hi.mode = hunt.mode; hi.count = hunt.count; hi.looks = hunt.looks; hi.prey = hunt.prey;
        hi.blocked = hunt.blocked; hi.nextOkT = hunt.nextOkT; hi.last = hunt.last; hi.lastPlayT = hunt.lastPlayT;
        hi.batCount = bat.count; hi.batLast = bat.last; hi.freezes = hunt.freezes; hi.why = hunt.why;
        const ei = infoOut.edge;
        ei.entering = edge.entering; ei.plan = edge.plan; ei.exitPlan = edge.exitPlan; ei.adopts = edge.adopts;
        ei.pendingAdopt = edge.pendingAdopt; ei.adopting = edge.adopting;
        infoOut.simT = simT;
        return infoOut;
      },
      dispose() {
        disposed = true;
        gen++;
        if (pet.applied) endPetNow();
        for (const u of unsubs) { try { u(); } catch (_) { /* ignore */ } }
        unsubs.length = 0;
      },
    };
    return api;
  }

  MK.Brain = { create, ALL_HOVER, CALM, REDUCED_OK, WANDER_T, MAIN_EXCLUDE, IDLE, VOICE, FEATURES, PET_CALM_T };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
