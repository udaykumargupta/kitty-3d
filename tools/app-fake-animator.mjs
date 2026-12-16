// tools/app-fake-animator.mjs — a tiny kinematic stand-in for MK.Animator (DESIGN §4.1 / §4.3, M3 BRIEF §1.2/§1.4)
// for App unit tests. Nothing here is rendered: it only moves a root (x, y), keeps a state label and resolves request
// promises on the simulated clock, so the brain / interaction logic can be tested without the real animator or packs.
//
//   const anim = createFakeAnimator({ supports: [...] | 'all' | 'm2' | 'legacy', hoverDur: 2.5 (new tricks kinds: HOVER_DUR
//                                     unless hoverDur is given), lateInterrupt: false,
//                                     dur: { yawn, stretchWake, groomSit, shift, lookAbout, loaf, stir, approach, full,
//                                            drowsy, lie, land, landSit }, seed })
//   anim.update(dt); anim.requests (log of [kind, opts, t]); anim.look (last look target)
//   anim.vocals (log of [kind, level, t, ok]); anim.petLog; anim.events (log of [name, payload, t])
//
// M3 kinds: loaf (holds), sleep (settle → drowsy → lie → sleep loop; never resolves), wake {mode stir|approach|full,
// end sit|loaf}, yawn, stretchWake, groomSit, roamTo {x, speed, end}, shift, lookAbout, pickup (holds; dragTo moves
// the root), drop {vx, vy, x} (fall → land → sit), vocalize, setPetting(level, hand) with the purr event (on 0.35 s
// after the level rises, off 0.65 s after it reaches 0), breath / mouth / land / state events, hangLow,
// debug.sleep { phase, t, dream, drowsyDur, lieDur }, debug.cur[debug.P.bend] (curl, decays in 0.6 s on waking),
// debug.requests. Requests made while airborne (falling) wait for the landing (≤ 0.35 s), like the real landing queue.
// M4 kinds: hunt { getTarget, homeX } / pounce { x | getTarget } (lead huntLead s polling getTarget — null aborts in place
// within 0.8 s —, flight huntFlight s airborne to the sampled x, land + look huntAfter s, hunt walks home at 12.5 cm/s),
// crouch (holds), enter { fromX, toX } (25 cm/s, the last 10 cm at 12.5), exit { toX, deadline } (28 cm/s; 'offscreen'
// event once the ±8 cm extents pass the 0..opts.vwCm viewport; resolves then or at the deadline); debug.hunt.
// supports: 'all' (M2+M3+M4+ROAM) | 'm3' (M2+M3) | 'm2' | 'legacy' | [...]
// ROAM (ROAM-DESIGN §3.3): roamPage { mode: 'roam' | 'home' | 'stop', box, x, seed, speed } — planar root (x, z):
// roam = straight legs at `speed` (12) to random points in the box (outside the box it first walks in), never resolves;
// home = straight to (x, z 0) (trot 20 cm/s while > 40 cm away, else 13), 'roam' { phase: 'home' } at the start,
// { phase: 'final' } at the start of the last 14 cm, sit 0.4 s, z = 0 exactly, 'arrive', 'done'; stop = 'stand' after 0.3 s, 'done'. Re-requesting keeps x/z/yaw.
// rebaseCarry(dy, dz) (carried or airborne only), setRoamBox(box), setReducedMotion(b) (roamPage unsupported while
// reduced; opts.reduced too), debug.roam { mode, phase, goal, box, legs }. Carry / drop / other kinds keep R.z.
// [hover2] (POLISH-DESIGN §B3-B6) stubs that count their calls in anim.calls { hoverWrap, eyeWorld, lifeCue, setHoverFace }:
// hoverWrap() → true when the running task is in opts.wrapFast (a kind list, or 'all' for every hover kind); it then
// resolves 'done' opts.wrapDur (0.6) s later (or at its own end, if sooner). opts.wrapIgnore: same list, but the kind
// says true and ignores it (runs to its end). eyeWorld → [x, anim.eyeY (8.6), z + 3]; lifeCue(name, side) → logs
// [name, side, t] in anim.cues; setHoverFace(on) → anim.faceLog [on, t], get hoverFaceOn. opts.noHover2: none of them.
// A core hover kind requested with { quick: 1 } (the page hello's face-and-sit) lasts dur.quickFace (1.3 s).
// opts.quickSettle { at, yaw }: that face-and-sit sits (posture 'sit') at 'at' s with yaw 'yaw' rad left (R.yaw 0.6 before).

export const HOVER_KINDS = ['dance', 'pawLifts', 'headTilt', 'bat', 'groom', 'stretch', 'knead', 'slowBlink',
  'pounceInPlace', 'wiggle', 'roll',
  // [HOVER] the 4 tricks packs (HOVER-DESIGN §2; roll above is tricksBody's): durations = the packs.json mid-range
  'wave', 'screenTap', 'headRub', 'sitPretty', 'standUp', 'boxing', 'jumpCatch', 'pronk', 'chaseTail', 'circleSit',
  'loafPurr', 'peekaboo', 'scratchEar', 'sniffUp', 'sneeze'];
export const OLD_HOVER_KINDS = HOVER_KINDS.slice(0, 11);
export const NEW_HOVER_KINDS = HOVER_KINDS.slice(10);   // incl. roll
// per-kind fake durations for the new kinds (s); the 2.1.1 kinds keep opts.hoverDur (2.5)
export const HOVER_DUR = { wave: 3.0, screenTap: 3.0, headRub: 3.1, sitPretty: 3.3, standUp: 2.8, boxing: 3.2, jumpCatch: 2.6,
  pronk: 2.8, chaseTail: 5.2, circleSit: 3.85, roll: 6.1, loafPurr: 3.9, peekaboo: 2.6, scratchEar: 3.3, sniffUp: 2.6, sneeze: 2.7 };
const LEGACY = ['stretch', 'groom', 'knead', 'slowBlink', 'bat', 'walkTo', 'sit'];
export const M2_KINDS = [...HOVER_KINDS, 'wander', 'walkPath', 'perk', 'sniff', 'lookAround', 'lookAbout', 'walkTo', 'sit', 'stand'];
export const M3_KINDS = ['loaf', 'sleep', 'wake', 'yawn', 'stretchWake', 'groomSit', 'roamTo', 'shift', 'pickup', 'drop', 'meow'];
export const M4_KINDS = ['hunt', 'pounce', 'crouch', 'enter', 'exit'];
export const ROAM_KINDS = ['roamPage'];
const ENDS_SIT = { stretchWake: 1, groomSit: 1, shift: 1, lookAbout: 1, sit: 1, meow: 1 };

export function createFakeAnimator(opts = {}) {
  const sup = opts.supports === 'legacy' ? null
    : new Set(opts.supports === 'all' || !opts.supports ? [...M2_KINDS, ...M3_KINDS, ...M4_KINDS, ...ROAM_KINDS]
      : opts.supports === 'm3' ? [...M2_KINDS, ...M3_KINDS]
      : opts.supports === 'm2' ? M2_KINDS : opts.supports);
  const hoverDur = opts.hoverDur || 2.5;
  const D = Object.assign({ yawn: 2.4, stretchWake: 5.5, groomSit: 4, shift: 1.1, lookAbout: 3, loaf: 1.75, stir: 1.5,
    approach: 5, full: 8, drowsy: null, lie: null, land: 0.35, landSit: 0.6, settle: 1.75,
    huntLead: 2.5, huntFlight: 0.4, huntAfter: 1.2, enterSpeed: 25, exitSpeed: 28, quickFace: 1.3 }, opts.dur || {});
  let seed = (opts.seed >>> 0) || 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const R = { x: 0, y: 0, z: 0, yaw: 0, minX: -1e6, maxX: 1e6, home: null, carried: false, air: false, vy: 0, vx: 0 };
  let state = 'sit';
  let posture = 'sit';
  let task = null;
  let queued = null;
  let t = 0;
  let hangLow = 12;
  const listeners = {};
  const requests = [];
  const vocals = [];
  const events = [];
  const petLog = [];
  const late = [];
  const pet = { level: 0, hand: null, onT: 0, offT: 0, purring: false };
  const breath = { t: 0, phase: 'in' };
  let vocLast = -1e9;
  let carryT = 0;
  const cur = [0];
  const sleepDbg = { phase: null, t: 0, dream: false, drowsyDur: 0, lieDur: 0 };
  const huntDbg = { phase: null, target: null, sampled: null, aborted: 0, getTargetCalls: 0 };
  const roamDbg = { mode: null, phase: null, goal: [0, 0], box: null, legs: 0, homeAt: null };
  let animReduced = !!opts.reduced;
  const emit = (name, e) => { events.push([name, e, t]); const l = listeners[name]; if (l) for (const cb of l.slice()) cb(e); };
  const setState = (s) => { if (s !== state) { const from = state; state = s; emit('state', { from, to: s }); } };

  const api = {
    requests, vocals, events, petLog,
    look: null,
    lookSets: 0,
    get state() { return state; },
    get posture() { return posture; },
    get position() { return { x: R.x, y: R.y, z: R.z }; },
    get facing() { return R.yaw; },
    get busy() { return !!task || !!queued; },
    get time() { return t; },
    get hangLow() { return hangLow; },
    get purring() { return pet.purring; },
    get petLevel() { return pet.level; },
    get asleep() { return state === 'sleep' || state === 'stir'; },
    get air() { return R.air; },
    skeleton: null,
    debug: {
      wander: { active: false, homeT: null }, sleep: sleepDbg, hunt: huntDbg, roam: roamDbg, cur, P: { bend: 0 },
      get requests() { return requests.map((r) => ({ t: r[2], kind: r[0], opts: r[1] })); },
      R,
    },
    update(dt) {
      t += dt;
      for (let i = late.length - 1; i >= 0; i--) if (t >= late[i].at) { late[i].fn(); late.splice(i, 1); }
      if (task) step(task, dt);
      if (queued && !R.air && !R.carried) { const q = queued; queued = null; begin(q); }
      if (R.carried) carryT += dt;
      // curl: lying / asleep → 0.5, otherwise decays to 0 in 0.6 s
      const curled = state === 'lie' || state === 'sleep' || state === 'stir';
      cur[0] = curled ? 0.5 : Math.max(0, cur[0] - dt * 0.5 / 0.6);
      // purr (core onset 0.35 s; A-PET off delay 0.65 s)
      if (pet.level > 0) { pet.onT += dt; pet.offT = 0; if (!pet.purring && pet.onT >= 0.35) { pet.purring = true; emit('purr', { on: true }); } }
      else { pet.onT = 0; if (pet.purring) { pet.offT += dt; if (pet.offT >= 0.65) { pet.purring = false; emit('purr', { on: false }); } } }
      // breathing: 30/min awake (2 s cycle), purring 1.4 s, asleep 25/min
      breath.t -= dt;
      if (breath.t <= 0) {
        const cyc = pet.purring ? 1.4 : api.asleep ? 2.4 : 2.0;
        breath.phase = breath.phase === 'in' ? 'out' : 'in';
        breath.t = cyc * (breath.phase === 'out' ? 0.57 : 0.43);
        emit('breath', { phase: breath.phase, dur: breath.t, rate: 60 / cyc });
      }
      return {};
    },
    setRoamBox(b) { roamDbg.box = b ? { x0: b.x0, x1: b.x1, z0: b.z0, z1: b.z1 } : null; if (task && task.kind === 'roamPage' && b) task.o.box = roamDbg.box; },
    rebaseCarry(dy, dz) {
      if (!(R.carried || R.air) || !Number.isFinite(dy) || !Number.isFinite(dz)) return false;
      R.y -= dy; R.z += dz; return true;
    },
    setReducedMotion(b) { animReduced = !!b; },
    setBounds(a, b) { R.minX = Math.min(a, b); R.maxX = Math.max(a, b); R.x = Math.min(R.maxX, Math.max(R.minX, R.x)); },
    setHome(x) { R.home = x; if (task && task.kind === 'wander') task.o.homeX = x; },
    setPosition(x, y, z) { R.x = x; R.y = y || 0; if (Number.isFinite(z)) R.z = z; R.carried = false; R.air = false; },
    setLookTarget(p) { api.look = p ? [p[0], p[1], p[2]] : null; api.lookSets++; },
    setPetting(level, hand) {
      const l = Math.max(0, Math.min(1, +level || 0));
      if (l !== pet.level || !!hand !== !!pet.hand) petLog.push([l, hand ? { ...hand } : null, t]);
      pet.level = l; pet.hand = hand || null;
    },
    vocalize(kind, o) {
      const ok = (kind === 'mew' || kind === 'meow' || kind === 'trill') && !api.asleep && !R.air
        && !(R.carried && carryT < 0.35) && t - vocLast >= 0.6;
      vocals.push([kind, o && o.level, t, ok]);
      if (!ok) return false;
      vocLast = t;
      emit('mouth', { kind, dur: kind === 'meow' ? 0.7 : 0.4, peakAt: 0.15, level: o && o.level != null ? o.level : 1 });
      return true;
    },
    dragTo(x, y) { if (!R.carried) return; R.x = Math.min(R.maxX + 2, Math.max(R.minX - 2, x)); R.y = Math.max(0, y - hangLow); },
    setHangLow(v) { hangLow = v; },
    on(name, cb) {
      (listeners[name] = listeners[name] || []).push(cb);
      return () => { const l = listeners[name]; const i = l ? l.indexOf(cb) : -1; if (i >= 0) l.splice(i, 1); };
    },
    extents(out) { out = out || {}; out.minX = -8; out.maxX = 8; out.minY = 0; out.maxY = 12; return out; },
    request(kind, o = {}) {
      requests.push([kind, o, t]);
      if (task) {
        const old = task;
        task = null;
        if (opts.lateInterrupt) late.push({ at: t + 0.3, fn: () => old.resolve('interrupted') });
        else old.resolve('interrupted');
      }
      if (queued) { queued.resolve('interrupted'); queued = null; }
      if (sup && !api.supports(kind)) return Promise.resolve('interrupted');
      if (!sup && !LEGACY.includes(kind)) return Promise.resolve('interrupted');
      if (kind === 'drop' && !R.carried) return Promise.resolve('interrupted');
      let resolve;
      const p = new Promise((r) => { resolve = r; });
      const tk = { kind, o, t: 0, resolve, x0: R.x, phase: 0, pt: 0 };
      if (R.air && kind !== 'pickup') queued = tk;    // landing queue
      else begin(tk);
      return p;
    },
  };
  if (sup) api.supports = (k) => (k === 'roamPage' && animReduced ? false : sup.has(k));
  api.supportSet = sup;
  // [hover2] the polish-round animator API (stubs; see the header)
  api.calls = { hoverWrap: 0, eyeWorld: 0, lifeCue: 0, setHoverFace: 0 };
  api.cues = []; api.faceLog = []; api.eyeY = 8.6;
  let faceOn = false;
  const eyeOut = [0, 0, 0];
  const inList = (l, k) => l === 'all' ? HOVER_KINDS.includes(k) : Array.isArray(l) && l.includes(k);
  if (!opts.noHover2) {
    api.hoverWrap = () => {
      api.calls.hoverWrap++;
      if (!task) return false;
      if (inList(opts.wrapIgnore, task.kind)) return true;
      if (!inList(opts.wrapFast, task.kind)) return false;
      task.wrapAt = Math.min(task.wrapAt ?? Infinity, task.t + (opts.wrapDur ?? 0.6));
      return true;
    };
    Object.defineProperty(api, 'eyeWorld', { get() { api.calls.eyeWorld++; eyeOut[0] = R.x; eyeOut[1] = api.eyeY; eyeOut[2] = R.z + 3; return eyeOut; } });
    api.lifeCue = (name, side) => { api.calls.lifeCue++; if (state === 'sleep' || R.carried) return false; api.cues.push([name, side, t]); return true; };
    api.setHoverFace = (on) => { api.calls.setHoverFace++; faceOn = !!on; api.faceLog.push([faceOn, t]); };
    Object.defineProperty(api, 'hoverFaceOn', { get() { return faceOn; } });
  }   // tests may add/remove kinds mid-session (M2 P5)

  function begin(tk) {
    task = tk;
    const kind = tk.kind, o = tk.o;
    if (kind === 'pickup') { R.carried = true; R.air = false; carryT = 0; posture = 'carried'; setState('carried'); return; }
    if (R.carried && kind !== 'drop') { R.carried = false; R.y = 0; }
    if (kind === 'drop') {
      R.carried = false;
      if (o.x != null && Number.isFinite(o.x)) { tk.reduced = true; tk.x1 = Math.min(R.maxX, Math.max(R.minX, o.x)); tk.y0 = R.y; }
      R.air = R.y > 0.01; R.vy = Math.max(-40, Math.min(40, o.vy || 0)); R.vx = Math.max(-60, Math.min(60, o.vx || 0));
      tk.h = R.y;
      setState(R.air ? 'fall' : 'land');
      if (!R.air) { tk.phase = 1; emit('land', { impact: 0 }); }
      return;
    }
    if (kind === 'sleep') {
      tk.reduced = !!opts.reduced;
      sleepDbg.drowsyDur = D.drowsy != null ? D.drowsy : 12 + 13 * rnd();
      sleepDbg.lieDur = tk.reduced ? 0 : D.lie != null ? D.lie : 3.5 + rnd();
      sleepDbg.dream = false;
      tk.phase = o.skipLoaf ? 1 : 0; tk.pt = 0;
      sleepDbg.phase = o.skipLoaf ? 'drowsy' : 'settle'; sleepDbg.t = 0;
      posture = 'loaf';
      setState(o.skipLoaf ? 'drowsy' : 'loaf');
      return;
    }
    if (kind === 'wake') {
      const mode = o.mode || 'approach';
      tk.mode = mode;
      tk.dur = mode === 'stir' ? D.stir : mode === 'full' ? D.full : D.approach;
      sleepDbg.phase = mode === 'stir' ? 'stir' : 'wake'; sleepDbg.t = 0;
      setState(mode === 'stir' ? 'stir' : 'wake');
      return;
    }
    if (kind === 'hunt' || kind === 'pounce') {
      tk.phase = 0; tk.pt = 0; huntDbg.phase = 'notice'; huntDbg.sampled = null; tk.home = num(o.homeX, R.x);
      setState(kind); posture = 'stalk'; return;
    }
    if (kind === 'crouch') { setState('crouch'); posture = 'stalk'; return; }
    if (kind === 'enter') {
      R.x = num(o.fromX, R.x); tk.to = num(o.toX, R.x); tk.side = Math.sign(tk.to - R.x) || 1; setState('enter'); posture = 'stand'; return;
    }
    if (kind === 'exit') { tk.to = num(o.toX, R.x); tk.deadline = num(o.deadline, 2.45); tk.off = false; setState('exit'); posture = 'stand'; return; }
    if (HOVER_KINDS.includes(kind) || kind === 'sit') R.yaw = 0;   // [HOVER] hover kinds / the sit face the viewer (core preSit)
    // [hover2] opts.quickSettle { at, yaw }: a quick face-and-sit turns from 0.6 rad and sits at 'at' s still 'yaw' rad off
    // the viewer (the real one sits before its slow blink ends; the brain starts the greeting once |yaw| < LOOP.faceGo)
    if (opts.quickSettle && kind === 'slowBlink' && o.quick === 1) {
      R.yaw = 0.6; posture = 'stand';
      late.push({ at: t + opts.quickSettle.at, fn: () => { if (task === tk) { posture = 'sit'; R.yaw = opts.quickSettle.yaw; } } });
    }
    if (kind === 'loaf') { posture = 'loaf'; setState('loaf'); return; }
    if (kind === 'roamPage') {
      tk.mode = o.mode === 'home' || o.mode === 'stop' ? o.mode : 'roam'; tk.phase = 0; tk.pt = 0; tk.legT = 0;
      roamDbg.mode = tk.mode; roamDbg.phase = tk.mode === 'roam' ? 'walk' : tk.mode; roamDbg.homeAt = null;
      if (o.box) roamDbg.box = { x0: o.box.x0, x1: o.box.x1, z0: o.box.z0, z1: o.box.z1 };
      if (tk.mode === 'roam') pickGoal(tk);
      setState(tk.mode === 'stop' ? 'walk' : 'walk'); posture = 'stand'; return;
    }
    if (kind === 'roamTo') { setState('walk'); return; }
    if (kind === 'yawn') { tk.back = state === 'loaf' || posture === 'loaf' ? 'loaf' : 'sit'; setState('yawn'); return; }
    if (kind === 'stretchWake') { setState('stretch'); return; }
    if (kind === 'groomSit') { setState('groom'); return; }
    if (kind === 'shift') { setState('sit'); return; }
    setState(kind === 'walkTo' ? 'walk' : kind === 'wander' ? 'perk' : kind);
    if (kind === 'wander') { api.debug.wander.active = true; api.debug.wander.homeT = null; }
  }

  function pickGoal(tk) {
    const b = roamDbg.box || { x0: R.x - 20, x1: R.x + 20, z0: -60, z1: -20 };
    roamDbg.goal[0] = b.x0 + (b.x1 - b.x0) * rnd(); roamDbg.goal[1] = b.z0 + (b.z1 - b.z0) * rnd(); roamDbg.legs++;
    tk.legT = 0;
  }
  function num(v, d) { return typeof v === 'number' && Number.isFinite(v) ? v : d; }

  function finish(r, endState) {
    const tk = task; task = null;
    if (endState) { setState(endState); posture = endState === 'loaf' ? 'loaf' : endState === 'stand' ? 'stand' : 'sit'; }
    else if (tk.kind === 'walkTo') { setState('stand'); posture = 'stand'; }
    else if (state !== 'sit') { setState('sit'); posture = 'sit'; }
    else posture = 'sit';
    tk.resolve(r);
  }

  function step(tk, dt) {
    tk.t += dt;
    const k = tk.kind, o = tk.o;
    if (tk.wrapAt !== undefined && tk.t >= tk.wrapAt) { finish('done', 'sit'); return; }   // [hover2] wrapped up
    if (k === 'wander') {
      const h = o.homeX;
      const far = Math.min(R.maxX, h + 30) - h >= 20 ? Math.min(R.maxX, h + 30) : Math.max(R.minX, h - 30);
      const T = o.duration || 10;
      const u = Math.min(1, tk.t / T);
      R.x = h + (far - h) * Math.sin(Math.PI * u);
      setState(tk.t < T ? 'walk' : 'sit');
      if (tk.t >= T && api.debug.wander.homeT === null) api.debug.wander.homeT = T;
      if (tk.t >= T + 1.2) { R.x = h; api.debug.wander.active = false; finish('done'); }
    } else if (k === 'walkTo' || k === 'roamTo' || k === 'walkPath') {
      const tx0 = k === 'walkPath' ? (o.pts ? o.pts[o.pts.length - 1] : o.x) : o.x;
      const tx = Math.min(R.maxX, Math.max(R.minX, tx0));
      const d = tx - R.x;
      if (tk.phase === 0) {
        const v = (o.speed || (k === 'roamTo' ? 10 : 12)) * dt;
        if (Math.abs(d) <= v) { R.x = tx; if (k === 'walkTo') finish('done'); else { tk.phase = 1; tk.pt = 0; setState('sit'); } }
        else R.x += Math.sign(d) * v;
      } else {
        tk.pt += dt;
        if (tk.pt >= 0.4) finish('done', o.end === 'loaf' ? 'loaf' : 'sit');
      }
    } else if (k === 'hunt' || k === 'pounce') {
      // notice + stalk + wiggle (huntLead s, getTarget polled each frame: null aborts), freeze (target sampled),
      // flight (airborne, root to the target), land + peek + look (huntAfter s), walk home at 12.5 cm/s (hunt only), sit
      tk.pt += dt;
      const g = typeof o.getTarget === 'function' ? o.getTarget : null;
      if (tk.phase === 0) {
        const tg = g ? (huntDbg.getTargetCalls++, g()) : [num(o.x, R.x + 10), 0];
        if (!tg) { huntDbg.aborted++; huntDbg.phase = 'abort'; tk.phase = 4; tk.pt = 0; return; }
        huntDbg.target = [tg[0], tg[1]];
        if (tk.pt >= D.huntLead) { huntDbg.sampled = [tg[0], tg[1]]; tk.tx = Math.min(R.maxX, Math.max(R.minX, tg[0])); tk.fx = R.x; tk.phase = 1; tk.pt = 0; huntDbg.phase = 'flight'; R.air = true; setState('pounce'); }
        else huntDbg.phase = tk.pt < 0.3 ? 'notice' : tk.pt < D.huntLead - 1.3 ? 'stalk' : 'wiggle';
      } else if (tk.phase === 1) {
        const u = Math.min(1, tk.pt / D.huntFlight);
        R.x = tk.fx + (tk.tx - tk.fx) * u; R.y = 3 * Math.sin(Math.PI * u);
        if (u >= 1) { R.y = 0; R.air = false; tk.phase = 2; tk.pt = 0; huntDbg.phase = 'land'; setState(k); }
      } else if (tk.phase === 2) {
        if (tk.pt >= D.huntAfter) { if (k === 'pounce') { finish('done', 'sit'); return; } tk.phase = 3; tk.pt = 0; huntDbg.phase = 'home'; setState('walk'); }
      } else if (tk.phase === 3) {
        const d = tk.home - R.x, v = 12.5 * dt;
        if (Math.abs(d) <= v) { R.x = tk.home; huntDbg.phase = null; finish('done', 'sit'); }
        else R.x += Math.sign(d) * v;
      } else if (tk.phase === 4) {
        if (tk.pt >= 0.8) { huntDbg.phase = null; finish('done', 'sit'); }   // abort settle ≤ 1.0 s, in place
      }
    } else if (k === 'roamPage') {
      const sp = num(o.speed, 12);
      if (tk.mode === 'stop') {
        if (tk.t >= 0.3) finish('done', 'stand');
      } else if (tk.mode === 'roam') {
        const gx = roamDbg.goal[0], gz = roamDbg.goal[1], dx = gx - R.x, dz = gz - R.z, d = Math.hypot(dx, dz), v = sp * dt;
        tk.legT += dt;
        if (d <= v || tk.legT > 20) { if (d <= v) { R.x = gx; R.z = gz; } pickGoal(tk); }
        else { R.x += dx / d * v; R.z += dz / d * v; R.yaw = Math.atan2(dx, dz); }
        if (state !== 'walk') setState('walk');
      } else {   // home
        const hx = num(o.x, R.home != null ? R.home : R.x);
        if (tk.phase === 0) {
          const dx = hx - R.x, dz = 0 - R.z, d = Math.hypot(dx, dz), v = (d > 40 ? 20 : 13) * dt;
          if (tk.pt === 0 && tk.t <= dt + 1e-9) emit('roam', { phase: 'home', t });   // (start of the home mode, as the real one)
          if (roamDbg.homeAt === null && d <= 14) { roamDbg.homeAt = t; roamDbg.phase = 'final'; emit('roam', { phase: 'final', t }); }
          if (d <= v) { R.x = hx; R.z = 0; R.yaw = 0; tk.phase = 1; tk.pt = 0; setState('sit'); posture = 'sit'; }
          else { R.x += dx / d * v; R.z += dz / d * v; R.yaw = Math.atan2(dx, dz); setState(d > 40 ? 'trot' : 'walk'); }
        } else {
          tk.pt += dt;
          if (tk.pt >= 0.4) { roamDbg.phase = 'arrive'; emit('roam', { phase: 'arrive', t }); finish('done', 'sit'); }
        }
      }
    } else if (k === 'crouch') {
      // holds
    } else if (k === 'enter') {
      const d = tk.to - R.x, v = (Math.abs(d) > 10 ? D.enterSpeed : 12.5) * dt;
      if (Math.abs(d) <= v) { R.x = tk.to; finish('done', 'sit'); }
      else R.x += Math.sign(d) * v;
    } else if (k === 'exit') {
      const d = tk.to - R.x, v = D.exitSpeed * dt;
      if (Math.abs(d) > v) R.x += Math.sign(d) * v; else R.x = tk.to;
      if (!tk.off && (R.x + 8 < 0 || R.x - 8 > (opts.vwCm || 133.33))) { tk.off = true; emit('offscreen', { side: Math.sign(d) || 1 }); }
      if (tk.off || tk.t >= tk.deadline) finish('done', 'stand');
    } else if (k === 'sit' || k === 'stand') {
      if (tk.t >= 0.3) finish('done');
    } else if (k === 'loaf') {
      if (tk.t >= D.loaf) finish('done', 'loaf');
    } else if (k === 'pickup') {
      // holds until the drop
    } else if (k === 'drop') {
      if (tk.phase === 0) {
        if (tk.reduced) {
          const u = Math.min(1, tk.t / 0.35);
          R.x = tk.x0 + (tk.x1 - tk.x0) * u; R.y = tk.y0 * (1 - u);
          if (u >= 1) { R.air = false; tk.phase = 1; tk.pt = 0; setState('land'); emit('land', { impact: 0.1 }); }
        } else {
          R.vy -= 980 * dt; R.y += R.vy * dt;
          R.x = Math.min(R.maxX, Math.max(R.minX, R.x + R.vx * dt));
          if (R.y <= 0) {
            const impact = Math.min(1.5, Math.max(0, -R.vy / 300));
            R.y = 0; R.air = false; tk.phase = 1; tk.pt = 0; setState('land'); emit('land', { impact });
          }
        }
      } else if (tk.phase === 1) {
        tk.pt += dt;
        if (tk.pt >= D.land) { tk.phase = 2; tk.pt = 0; setState('sit'); posture = 'sit'; }
      } else {
        tk.pt += dt;
        if (tk.pt >= D.landSit) finish('done', 'sit');
      }
    } else if (k === 'sleep') {
      sleepDbg.t += dt; tk.pt += dt;
      if (tk.phase === 0 && tk.pt >= D.settle) { tk.phase = 1; tk.pt = 0; sleepDbg.phase = 'drowsy'; sleepDbg.t = 0; setState('drowsy'); }
      else if (tk.phase === 1 && tk.pt >= sleepDbg.drowsyDur) {
        tk.phase = tk.reduced ? 3 : 2; tk.pt = 0; sleepDbg.t = 0;
        if (tk.reduced) { sleepDbg.phase = 'sleep'; setState('sleep'); } else { sleepDbg.phase = 'lie'; setState('lie'); posture = 'lie'; }
      } else if (tk.phase === 2 && tk.pt >= sleepDbg.lieDur) { tk.phase = 3; tk.pt = 0; sleepDbg.phase = 'sleep'; sleepDbg.t = 0; setState('sleep'); posture = 'sleep'; }
    } else if (k === 'wake') {
      sleepDbg.t += dt;
      if (tk.t >= tk.dur) {
        if (tk.mode === 'stir') { sleepDbg.phase = 'sleep'; sleepDbg.t = 0; const tk2 = task; task = null; setState('sleep'); tk2.resolve('done'); }
        else { sleepDbg.phase = null; finish('done', o.end === 'loaf' ? 'loaf' : 'sit'); }
      }
    } else if (k === 'yawn') {
      if (tk.t >= D.yawn) finish('done', tk.back);
    } else if (D[k] != null && ENDS_SIT[k]) {
      if (tk.t >= (o.dur || D[k])) finish('done', 'sit');
    } else if (tk.t >= (o.dur || (o.quick === 1 && D.quickFace) || (opts.hoverDur ? hoverDur : HOVER_DUR[k] || hoverDur))) {   // [hover2] quick face-and-sit
      finish('done');
    }
  }
  return api;
}
