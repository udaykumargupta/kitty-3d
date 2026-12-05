// tools/app-e2e-m3.mjs — Motion M3 e2e scenarios (full mode), registered into tools/e2e.mjs by registerM3() (APP-E2E,
// brief §4.8 / §6.2). Every scenario declares its `needs` (the pending rule, brief §4): while a need is unmet it reports
// `pending` naming the unmet need, never FAIL. All of them run on the App's manual clock (MK.debug.clock) except
// sleep-fps (the only real-clock scenario). Real CDP input (mouse / touch) is interleaved with clock steps.
//
// Kernel (extension world, globalThis.__m3): async run(sec, until, dt) steps the clock frame by frame (render 'none')
// and yields to the microtask queue after every frame, so the brain's promise continuations run as they would in rAF.
// It logs, in sim time: brain labels (data-state), anim.state, every anim.request (kind, opts), every anim.vocalize,
// the animator events mouth / purr / land / state, and every sound.mew / purr / purrBreath / thump / unlock call;
// optional per-frame watches: the kitten box on the page (extents projected through the view), root x travel, effects.
//
// needs(t, p, { kinds, features, debug }) — the pending rule (brief §4):
//   kinds     anim.supports(kind) must be true for each
//   features  'sound'   MK.debug.sound.debug().stub === false        'effects'  MK.debug.effects.info().stub === false
//             'drag-end' / 'pet'                                    in MK.debug.input.debug().features
//             'brain-sleep' / 'brain-pet' / 'brain-carry'           in MK.debug.brain.info().features
//   debug     anim.debug[name] present (e.g. 'sleep', 'pet', 'carry')
// p = a page with the kitten mounted (MK.debug present). p = null → one shared probe page per run (cached).
// Unmet → t.pending('needs unmet: …').
import { registerSfx } from './sfx-e2e.mjs';
import { KERNEL as SLIP_KERNEL } from './app-lib.mjs';

const FEATURES = ['sound', 'effects', 'drag-end', 'pet', 'brain-sleep', 'brain-pet', 'brain-carry', 'brain-edge', 'brain-adopt', 'brain-hunt'];
const PROBE_KINDS = ['loaf', 'sleep', 'wake', 'yawn', 'stretchWake', 'groomSit', 'roamTo', 'shift', 'pickup', 'drop', 'meow', 'lookAbout'];
const PROBE_DEBUG = ['sleep', 'pet', 'carry'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function probeExpr(kinds, debugNames) {
  return `(() => {
    const D = MochiKitten.debug; if (!D) return { error: 'MK.debug missing' };
    const a = D.anim || D.animator;
    const has = (list, k) => Array.isArray(list) ? list.includes(k) : !!(list && list[k]);
    const kinds = {}; for (const k of ${JSON.stringify(kinds)}) { try { kinds[k] = !!(a && typeof a.supports === 'function' && a.supports(k)); } catch (_) { kinds[k] = false; } }
    const f = {};
    try { f.sound = !!(D.sound && typeof D.sound.debug === 'function' && D.sound.debug().stub === false); } catch (_) { f.sound = false; }
    try { f.effects = !!(D.effects && typeof D.effects.info === 'function' && D.effects.info().stub === false); } catch (_) { f.effects = false; }
    let inf = null, bf = null;
    try { inf = D.input && typeof D.input.debug === 'function' ? D.input.debug().features : null; } catch (_) { inf = null; }
    try { bf = D.brain && typeof D.brain.info === 'function' ? D.brain.info().features : null; } catch (_) { bf = null; }
    f['drag-end'] = has(inf, 'drag-end'); f.pet = has(inf, 'pet');
    f['brain-sleep'] = has(bf, 'brain-sleep') || has(bf, 'sleep');
    f['brain-pet'] = has(bf, 'brain-pet') || has(bf, 'pet');
    f['brain-carry'] = has(bf, 'brain-carry') || has(bf, 'carry');
    // [M4] edge / cross-tab / hunt: the brain's FEATURES flag, or (edge, adopt) the brain method main calls
    f['brain-edge'] = has(bf, 'brain-edge') || !!(D.brain && typeof D.brain.enter === 'function');
    f['brain-adopt'] = has(bf, 'brain-adopt') || !!(D.brain && typeof D.brain.adoptHome === 'function');
    f['brain-hunt'] = has(bf, 'brain-hunt') || has(bf, 'hunt');
    const dbg = {}; for (const n of ${JSON.stringify(debugNames)}) dbg[n] = !!(a && a.debug && a.debug[n] != null);
    return { kinds, features: f, debug: dbg };
  })()`;
}

function unmet(probe, need) {
  const k = (need.kinds || []).filter((x) => !probe.kinds[x]);
  const f = (need.features || []).filter((x) => !probe.features[x]);
  const d = (need.debug || []).filter((x) => !probe.debug[x]);
  const parts = [];
  if (k.length) parts.push(`kinds ${k.join(',')}`);
  if (f.length) parts.push(`features ${f.join(',')}`);
  if (d.length) parts.push(`anim.debug ${d.join(',')}`);
  return parts.join('; ');
}

export function makeNeeds({ kittenReady }) {
  let cached = null;   // shared probe (per e2e run)
  async function probeShared(t) {
    if (cached) return cached;
    const b = await t.browser();
    await t.save(b, { enabled: true, roam: false });
    const p = await t.page(b, '/page');
    await kittenReady(t, p);
    cached = await t.ext(p, probeExpr(PROBE_KINDS, PROBE_DEBUG));
    return cached;
  }
  return async function needs(t, p, need = {}) {
    for (const f of need.features || []) if (!FEATURES.includes(f)) throw new Error(`needs: unknown feature '${f}'`);
    const kinds = [...new Set([...(need.kinds || []), ...(p ? [] : PROBE_KINDS)])];
    const dbg = [...new Set([...(need.debug || []), ...(p ? [] : PROBE_DEBUG)])];
    const probe = p ? await t.ext(p, probeExpr(kinds, dbg)) : await probeShared(t);
    if (!probe || probe.error) t.pending(`needs: probe failed (${probe && probe.error})`);
    if (!p) for (const k of need.kinds || []) if (!(k in probe.kinds)) t.pending(`needs: kind '${k}' not in the shared probe list`);
    const miss = unmet(probe, need);
    t.note('needs', { need, unmet: miss || null });
    if (miss) t.pending(`needs unmet: ${miss}`);
    return probe;
  };
}

/** A stub scenario: needs first (shared probe), then pending until its body is written. */
export function stub(scenario, needs, id, title, need, owner) {
  scenario(id, title, ['full'], async (t) => {
    await needs(t, null, need);
    t.pending(`stub: scenario body not written yet (${owner}); needs met`);
  });
}

// ---------------------------------------------------------------------------------------------- in-page kernel
const KERNEL3 = `(() => {
  if (globalThis.__m3) return true;
  const MK = MochiKitten, D = MK.debug, a = D.anim || D.animator;
  const clone = (x) => { try { return x == null ? null : JSON.parse(JSON.stringify(x)); } catch (_) { return null; } };
  const T = () => D.clock.t;
  const R = globalThis.__m3 = { labels: [], states: [], reqs: [], voc: [], ev: [], snd: [], frames: 0, label: null, state: null, hook: null,
    watch: { box: false, fx: false, x: false, xSkip: [] },
    box: { n: 0, out: 0, worstPx: 0, at: null, lowMin: 1e9, lowAt: null, carriedN: 0 },
    fx: { maxHearts: 0, maxZs: 0, firstHeartT: null, zLog: [], heartSpawns: 0, lastKey: '', nodesSeen: 0, moved: 0, maxMovePx: 0 },
    x: { x0: null, maxDev: 0, at: null, n: 0 } };
  const req = a.request;
  a.request = function (k, x) { R.reqs.push([k, clone(x), T()]); return req.call(a, k, x); };
  if (typeof a.vocalize === 'function') { const v = a.vocalize; a.vocalize = function (k, x) { const r = v.call(a, k, x); R.voc.push([k, x && x.level != null ? x.level : null, T(), r]); return r; }; }
  for (const n of ['mouth', 'purr', 'land', 'state']) { try { a.on(n, (e) => R.ev.push([n, clone(e), T()])); } catch (_) { /* ignore */ } }
  const S = D.sound;
  if (S) for (const m of ['mew', 'purr', 'purrBreath', 'thump', 'unlock']) if (typeof S[m] === 'function') { const f = S[m]; S[m] = function (...args) { R.snd.push([m, clone(args), T()]); return f.apply(S, args); }; }
  const ex = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  // page box of the RENDERED kitten (what is on screen: lazy camera eye and carry rise included): every joint and bone
  // tail projected through the view, padded by the bone's flesh radius; low = anim.extents minY (anim space, cm)
  const Sk = MK.Skeleton, jw = [0, 0, 0], tw = [0, 0, 0];
  R.boxNow = () => {
    const i = D.info(), v = D.view, sk = v.skel, ppc = i.bounds.pxPerCm;
    const vw = document.documentElement.clientWidth, vh = innerHeight;
    let l = 1e9, r = -1e9, tp = 1e9, bt = -1e9, bj = 0;
    for (let k = 1; k < sk.count; k++) {
      const rad = sk.radius[k] * ppc;
      for (const P of [Sk.jointWorld(v.world, k, jw), Sk.tailWorld(sk, v.world, k, tw)]) {
        const q = v.project(P); const X = i.canvas.x + q[0], Y = i.canvas.y + q[1];
        if (X - rad < l) l = X - rad; if (X + rad > r) r = X + rad; if (Y - rad < tp) tp = Y - rad; if (Y + rad > bt) { bt = Y + rad; bj = k; }
      }
    }
    a.extents(ex);
    return { l, r, top: tp, bottom: bt, bj: sk.names ? sk.names[bj] : bj, vw, vh, low: a.debug.R.y + ex.minY, canvas: i.canvas, label: R.label, t: T() };
  };
  // the scruff on the page, defined as main.js does (dorsal neck just behind the head: neck→head 0.75 + 1.6 cm up)
  const sc = [0, 0, 0];
  R.scruff = () => { const i = D.info(), v = D.view, A = v.boneWorld('neck'), B = v.boneWorld('head'); if (!A || !B) return null;
    sc[0] = A[0] + 0.75 * (B[0] - A[0]); sc[1] = A[1] + 0.75 * (B[1] - A[1]) + 1.6; sc[2] = A[2] + 0.75 * (B[2] - A[2]);
    const q = v.project(sc); return { x: i.canvas.x + q[0], y: i.canvas.y + q[1] }; };
  R.frame = () => {
    const t = T();
    const L = D.brain && typeof D.brain.label === 'string' ? D.brain.label : D.info().state;
    if (L !== R.label) { R.labels.push([L, t]); R.label = L; }
    const s = a.state; if (s !== R.state) { R.states.push([s, t]); R.state = s; }
    if (R.watch.x) {
      const x = a.position.x; if (R.x.x0 === null) R.x.x0 = x;
      if (!R.watch.xSkip.includes(s)) { const d = Math.abs(x - R.x.x0); R.x.n++; if (d > R.x.maxDev) { R.x.maxDev = d; R.x.at = [s, R.label, t]; } }
      else R.x.x0 = null;   // re-anchor after a skipped state (it returns to its own spot)
    }
    if (R.watch.box) {
      const b = R.boxNow(); R.box.n++;
      const o = Math.max(-b.l, b.r - b.vw, -b.top, b.bottom - b.vh);
      if (o > 1) { R.box.out++; if (o > R.box.worstPx) { R.box.worstPx = o; R.box.at = b; try { const pl = a.debug.play; b.ph = pl && pl.phase; b.pt = pl && pl.t; const v = D.view, k = v.skel.index[b.bj]; const w = Sk.jointWorld(v.world, k, [0, 0, 0]); b.jw = w.map((q) => +q.toFixed(2)); b.ry = a.debug.R.y; b.rad = v.skel.radius[k]; b.ppc = D.info().bounds.pxPerCm; b.cv = D.info().canvas; b.floorY = +(b.cv.y + v.project([w[0], 0, 0])[1]).toFixed(1); b.jY = +(b.cv.y + v.project(w)[1]).toFixed(1); b.floorY0 = +(b.cv.y + v.project([0, 0, 0])[1]).toFixed(1); } catch (_) { /* ignore */ } } }
      if (s === 'carried') { if (R.box.carT0 == null) R.box.carT0 = t; R.box.carriedN++;
        if (t - R.box.carT0 >= 0.35 && b.low < R.box.lowMin) { R.box.lowMin = b.low; R.box.lowAt = b; } }   // after the 0.35 s lift-off (C1)
      else R.box.carT0 = null;
    }
    if (R.watch.fx && D.effects && typeof D.effects.info === 'function') {
      const f = D.effects.info();
      if (f.hearts > R.fx.maxHearts) R.fx.maxHearts = f.hearts;
      if (f.zs > R.fx.maxZs) R.fx.maxZs = f.zs;
      if (f.hearts > 0 && R.fx.firstHeartT === null) R.fx.firstHeartT = t;
      const zl = R.fx.zLog; if (!zl.length || zl[zl.length - 1][0] !== f.zs) zl.push([f.zs, t]);
      const l = f.last; const key = l ? l.kind + ':' + l.t + ':' + l.x + ':' + l.y : '';
      if (l && key !== R.fx.lastKey) { R.fx.lastKey = key; if (l.kind === 'heart') R.fx.heartSpawns++; }
      // on-screen motion of every visible fx node (the layer's children; transform translate px), per visible life
      const lay = D.overlay && D.overlay.fx;
      if (lay) for (const el of lay.children) {
        const st = el.style, vis = st.visibility !== 'hidden' && st.display !== 'none' && parseFloat(st.opacity || '1') > 0;
        if (!vis) { el.__m3p = null; continue; }
        const m = (st.transform || '').match(/-?[0-9.]+(?=px)/g);   // translate3d(Xpx, Ypx, 0px) …
        if (!m || m.length < 2) continue;
        const x = +m[0], y = +m[1];
        if (!el.__m3p) { el.__m3p = [x, y, 0]; R.fx.nodesSeen++; continue; }
        const d = Math.hypot(x - el.__m3p[0], y - el.__m3p[1]);
        if (d > el.__m3p[2]) { if (el.__m3p[2] <= 0.5 && d > 0.5) R.fx.moved++; el.__m3p[2] = d; if (d > R.fx.maxMovePx) R.fx.maxMovePx = d; }
      }
    }
  };
  R.run = async (sec, until, dt) => {
    dt = dt || 1 / 60;
    const n = Math.max(1, Math.round(sec / dt));
    for (let k = 0; k < n; k++) {
      D.clock.step(dt, { fps: 1 / dt, render: 'none' });
      R.frames++; R.frame();
      for (let j = 0; j < 4; j++) await null;   // promise continuations (brain / animator resolutions) run between frames
      if (R.hook) { try { R.hook(R, D, a); } catch (e) { R.hookError = String(e); } }
      if (until && until(R, D, a)) return { hit: true, t: T(), label: R.label };
    }
    return { hit: false, t: T(), label: R.label };
  };
  R.render = () => { D.clock.step(1 / 60, { render: 'each' }); R.frames++; R.frame(); return true; };   // one rendered frame (screenshots)
  R.frame();
  return true;
})()`;

// ---------------------------------------------------------------------------------------------- node-side helpers
const RUN_TIMEOUT = 120000;
const ex = (t, p, expr, timeout = RUN_TIMEOUT) => t.ext(p, expr, { timeout });
/** Step the manual clock `sec` sim seconds (or until the JS condition `until` over R, D, a holds). */
const run = (t, p, sec, until = null, dt = 0) => ex(t, p, `globalThis.__m3.run(${sec}, ${until ? `(R, D, a) => (${until})` : 'null'}, ${dt || 0})`);
const info = (t, p) => ex(t, p, 'MochiKitten.debug.info()');
const binfo = (t, p) => ex(t, p, '(() => { const B = MochiKitten.debug.brain; return B && typeof B.info === "function" ? B.info() : null; })()');
const now = (t, p) => ex(t, p, 'MochiKitten.debug.clock.t');
const logs = (t, p) => ex(t, p, '(() => { const R = globalThis.__m3; return { labels: R.labels.slice(), states: R.states.slice(), reqs: R.reqs.slice(), voc: R.voc.slice(), ev: R.ev.slice(), snd: R.snd.slice() }; })()');
const sndDebug = (t, p) => ex(t, p, '(() => { const S = MochiKitten.debug.sound; return S && typeof S.debug === "function" ? S.debug() : null; })()');
const since = (list, t0) => list.filter((x) => x[x.length - 1] >= t0 - 1e-6 || (x.length >= 2 && typeof x[1] === 'number' && x[1] >= t0 - 1e-6));
const labelsSince = (L, t0) => L.labels.filter((x) => x[1] >= t0 - 1e-6);
const firstLabel = (L, re, t0 = 0) => { const x = L.labels.find((y) => y[1] >= t0 - 1e-6 && re.test(y[0])); return x ? x[1] : null; };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const r3 = (x) => (x == null ? x : Math.round(x * 1000) / 1000);
const callsOf = (dbg, kind) => (dbg && Array.isArray(dbg.calls) ? dbg.calls.filter((c) => !kind || c.kind === kind || (Array.isArray(kind) && kind.includes(c.kind))) : []);

/**
 * Open a page with the kitten on the manual clock and the kernel installed. Emulation (reduced motion, touch) is set
 * on about:blank BEFORE the page loads, so the kitten mounts under it. Returns { b, p, t0 } (t0 = first home frame).
 */
async function openKitten(t, needs, { need = {}, settings = {}, frac = 0.5, width = 1280, height = 800, reduced = false, touch = false, route = '/page', seed = null } = {}) {
  const b = await t.browser();
  await t.save(b, { enabled: true, roam: false, sound: true, effects: true, ...settings });
  await b.extEval(`chrome.storage.local.set({kittenPos:{x:${frac},facing:0}})`);
  const p = await t.page(b, 'about:blank', { width, height });
  if (reduced) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  if (touch) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await p.goto(`${t.run.server.url}${route}`);
  await t.mounted(p, 8000);
  if (!(await t.ext(p, 'typeof MochiKitten.debug === "object" && MochiKitten.debug !== null'))) t.pending('MK.debug test hook missing');
  await ex(t, p, 'MochiKitten.debug.clock.manual(true); true');
  if (seed != null) await ex(t, p, `MochiKitten.debug.seed(${seed}); true`);
  await needs(t, p, need);
  await ex(t, p, KERNEL3);
  const r = await run(t, p, 15, "D.brain.behaviour === 'home' && !a.busy");
  t.check(r.hit, 'the kitten arrived and sits at home (manual clock)', r);
  // t0 = the end of `enter` as the brain counts it: now − idle.quiet (the quiet clock starts there; brief §4.8)
  const q = await ex(t, p, '(() => { const B = MochiKitten.debug.brain.info(); return B && B.idle && Number.isFinite(B.idle.quiet) ? B.idle.quiet : null; })()');
  return { b, p, t0: q === null ? r.t : r.t - q, homeT: r.t };
}

/** Screenshot of what the kitten looks like NOW (the manual clock steps with render 'none': render one frame first). */
async function snap(t, p, suffix) { await ex(t, p, 'globalThis.__m3.render()'); await sleep(60); return t.shot(p, suffix); }
/** Real CDP move onto (x, y), one frame so the canvas becomes interactive there, then a real click. */
async function clickAt(t, p, x, y) {
  await p.mouse.move(x, y);
  await run(t, p, 2 / 60);
  const tc = await now(t, p);
  await p.mouse.click(x, y, { delay: 30 });
  return tc;
}
/** Park the real pointer at `d` css px from the head (up-left; clamped into the window). */
async function parkAt(t, p, d) {
  const i = await info(t, p);
  const h = i.head;
  const ang = Math.atan2(-0.6, -0.8);
  let x = h.x + Math.cos(ang) * d, y = h.y + Math.sin(ang) * d;
  if (x < 4) { x = h.x + Math.cos(Math.PI - ang) * d; }
  y = Math.max(4, y);
  await p.mouse.move(x, y);
  return { x, y, d: Math.hypot(x - h.x, y - h.y), head: h };
}
/** Drive the idle timeline to sleep: pointer parked far, step until the label is 'sleep' (≤ maxS sim s). */
async function toSleep(t, p, maxS = 140) {
  await p.mouse.move(6, 6);   // > 300 px from the head (far): the sleep rule needs quiet ≥ 45 s and far ≥ 10 s
  const r = await run(t, p, maxS, "R.label === 'sleep'");
  t.check(r.hit, `asleep (label 'sleep') within ${maxS} sim s of parking the pointer far`, r);
  await run(t, p, 1.0);
  return r.t;
}
/** Press on the body and drag along `pts` (one frame per point), real CDP mouse with the button held. */
async function pressAndDrag(t, p, from, pts, dt = 1 / 60) {
  await p.mouse.move(from.x, from.y);
  await run(t, p, 2 / 60);
  const tDown = await now(t, p);
  await p.mouse.down(from.x, from.y);
  await run(t, p, dt);
  let tCross = null, i = 0;
  for (const q of pts) {
    await p.mouse.move(q.x, q.y);
    await run(t, p, dt);
    if (tCross === null && Math.hypot(q.x - from.x, q.y - from.y) > 5) tCross = (await now(t, p)) - dt;
    i++;
  }
  return { tDown, tCross };
}
const line = (a, b, n) => Array.from({ length: n }, (_, k) => ({ x: a.x + (b.x - a.x) * (k + 1) / n, y: a.y + (b.y - a.y) * (k + 1) / n }));
/** A head stroke (no button): ±amp px, period s, 20 ms samples, one 20 ms frame per sample, paced ≥ 20 ms real. */
async function stroke(t, p, h, { amp = 22, period = 0.75, secs = 2.4, touch = false } = {}) {
  const n = Math.round(secs / 0.02);
  for (let k = 0; k < n; k++) {
    const w0 = Date.now();
    const x = h.x + Math.sin((2 * Math.PI * k * 0.02) / period) * amp, y = h.y + Math.cos(k / 9) * 4;
    if (touch) await p.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] });
    else await p.mouse.move(x, y);
    await run(t, p, 0.02, null, 0.02);
    const w = Date.now() - w0; if (w < 20) await sleep(20 - w);
  }
}
/** Install main-world spies: page mousedown / click listeners (document, bubble) and a selection probe. */
const PAGE_SPY = `(() => { window.__pg = { down: 0, click: 0, targets: [] };
  document.addEventListener('mousedown', (e) => { window.__pg.down++; window.__pg.targets.push(['down', e.target && e.target.nodeName]); });
  document.addEventListener('click', (e) => { window.__pg.click++; window.__pg.targets.push(['click', e.target && e.target.nodeName]); });
  return true; })()`;
const pageSpy = (p) => p.eval('({ ...window.__pg, sel: String(getSelection()).length })');
/** Extension-world spy on storage writes of kittenPos (chrome.storage.onChanged). */
const POS_SPY = `(() => { globalThis.__posW = []; chrome.storage.onChanged.addListener((ch) => { if (ch.kittenPos) globalThis.__posW.push(ch.kittenPos.newValue); }); return true; })()`;

const ROAM_SEED = 1;    // roam-calm: a seed whose idle timeline includes a roam (scan: --roam-seed=N; Dec 5 brain: 1,5,7,9 roam; 12 roams but walks 11.8 % of the first 30 s)
const REDUCED_OK = new Set(['loaf', 'sleep', 'wake', 'yawn', 'slowBlink', 'groomSit', 'shift', 'lookAbout', 'sit', 'headTilt', 'meow']);

// ---------------------------------------------------------------------------------------------- registration
export function registerM3({ scenario, kittenReady, ARGS }) {
  const needs = makeNeeds({ kittenReady });
  const open = (t, o) => openKitten(t, needs, o);
  const SC = (id, title, fn, opts) => scenario(id, title, ['full'], fn, opts);
  const CARRY = { kinds: ['pickup', 'drop'], features: ['drag-end', 'brain-carry'], debug: ['carry'] };   // pickup/drop are core kinds too: gate on the pack's anim.debug.carry
  const SLEEP = { kinds: ['loaf', 'sleep', 'wake'], features: ['brain-sleep'], debug: ['sleep'] };   // loaf/sleep/wake overridable: gate on anim.debug.sleep

  // ------------------------------------------------------------------ §3.9 / §2.5 voice
  /** click-meow (e2e.mjs; rewritten for M3): click → wander ≤ 0.4 s, one mew/meow ≤ 300 ms, at the mouth event, jaw open. */
  async function clickMeow(t) {
    const { p } = await open(t, { need: { features: ['sound'] }, settings: { sound: true } });
    const i0 = await info(t, p);
    const tc = await clickAt(t, p, i0.body.x, i0.body.y);
    const w0 = Date.now();
    const jaw = await ex(t, p, `(async () => { const R = globalThis.__m3, a = MochiKitten.debug.anim, J = () => (a.debug.cur && a.debug.P ? a.debug.cur[a.debug.P.jaw] : 0) || 0; let mx = J();
      const tc = ${tc}; while (MochiKitten.debug.clock.t < tc + 0.5) { await R.run(1 / 60); const v = J(); if (v > mx) mx = v; } return mx; })()`);
    let ctxState = null, ctxMs = null;
    for (;;) { const d = await sndDebug(t, p); ctxState = d && d.state; if (ctxState === 'running' || Date.now() - w0 > 1500) { ctxMs = Date.now() - w0; break; } await sleep(10); }
    const L = await logs(t, p);
    const dbg = await sndDebug(t, p);
    const tw = firstLabel(L, /^wander$/, tc);
    t.note('click', { tc: r3(tc), wanderAt: r3(tw && tw - tc), jaw: r3(jaw), ctxState, ctxMs, calls: callsOf(dbg), snd: L.snd, voc: L.voc, mouth: L.ev.filter((e) => e[0] === 'mouth') });
    t.check(tw !== null && tw - tc <= 0.4, `label 'wander' ≤ 0.4 s after the click (${tw === null ? 'none' : (tw - tc).toFixed(3) + ' s'})`);
    const mews = L.snd.filter((s) => s[0] === 'mew' && s[2] >= tc && s[2] <= tc + 0.3);
    const played = callsOf(dbg, ['mew', 'meow']);
    t.check(mews.length === 1 && ['mew', 'meow'].includes(mews[0][1][0]) && played.length === 1, 'exactly one mew or meow call within 300 ms', { mews, played });
    const mouth = L.ev.find((e) => e[0] === 'mouth' && e[2] >= tc);
    t.check(mouth && Math.abs(mews[0][2] - mouth[2]) <= 0.05, 'the call is within 50 ms of the mouth event', { mouth, call: mews[0] });
    t.check(jaw >= 0.25, `jaw opens ≥ 0.25 within 0.5 s (${r3(jaw)})`);
    t.check(ctxState === 'running' && ctxMs <= 100, `AudioContext 'running' within 100 ms of the click (${ctxState}, ${ctxMs} ms real)`);
    // sound off: the mouth still opens, no calls
    await t.save(t.browsers[0], { sound: false });
    await sleep(300);
    await run(t, p, 14, "D.brain.behaviour === 'home' && !a.busy");
    await run(t, p, 1.5);
    const i1 = await info(t, p);
    const tc2 = await clickAt(t, p, i1.body.x, i1.body.y);
    await run(t, p, 0.6);
    const L2 = await logs(t, p);
    const dbg2 = await sndDebug(t, p);
    const mouth2 = L2.ev.filter((e) => e[0] === 'mouth' && e[2] >= tc2);
    t.note('soundOff', { mouth: mouth2, calls: callsOf(dbg2).length, enabled: dbg2 && dbg2.enabled });
    t.check(mouth2.length >= 1, 'sound off: the mouth still opens on a click');
    t.check(callsOf(dbg2).length === played.length, 'sound off: no new calls', { before: played.length, after: callsOf(dbg2).length });
    await snap(t, p);
  }

  SC('rapid-trill', 'Rapid clicks: one mew, then a trill; never more voice than the §2.5 caps', async (t) => {
    const { p } = await open(t, { need: { features: ['sound'] }, settings: { sound: true } });
    const n0 = (await info(t, p)).wander.count;
    const t0 = await now(t, p);
    for (let k = 0; k < 3; k++) {
      const i = await info(t, p);
      await clickAt(t, p, i.body.x, i.body.y);
      if (k < 2) await run(t, p, 0.3);
    }
    const t3 = await now(t, p);
    await run(t, p, 1.5);
    const L = await logs(t, p);
    const dbg = await sndDebug(t, p);
    const n1 = (await info(t, p)).wander.count;
    const win = L.snd.filter((s) => s[0] === 'mew' && s[2] >= t0 && s[2] <= t3 + 0.6);
    t.note('voice', { span: r3(t3 - t0), win, calls: callsOf(dbg), wanderStarts: labelsSince(L, t0).filter((x) => x[0] === 'wander').length, n0, n1 });
    t.check(t3 - t0 <= 0.95, `3 clicks within 0.9 s of sim time (${(t3 - t0).toFixed(2)} s)`);
    const wStarts = labelsSince(L, t0).filter((x) => x[0] === 'wander').length;
    t.check(wStarts === 1, `exactly one wander (${wStarts} 'wander' label starts)`);
    t.check(win.filter((s) => s[1][0] === 'trill').length === 1, 'exactly one trill', win);
    t.check(win.length <= 2, `≤ 2 calls in that window (${win.length})`);
  });

  // ------------------------------------------------------------------ §2.4 wake by click
  SC('click-wake', 'Click a sleeping kitten: stir → wake, the mew 0.4 s after wake (not while asleep)', async (t) => {
    const { p } = await open(t, { need: { kinds: SLEEP.kinds, features: ['brain-sleep', 'sound'], debug: ['sleep'] }, settings: { sound: true } });
    // one page click first (activation for the sound; far from the kitten, so it is not a kitten interaction)
    await p.mouse.click(30, 30);
    await toSleep(t, p);
    const i = await info(t, p);
    const sc0 = callsOf(await sndDebug(t, p)).length;
    const tc = await clickAt(t, p, i.body.x, i.body.y);
    await run(t, p, 2.0);
    const L = await logs(t, p);
    const dbg = await sndDebug(t, p);
    const tw = firstLabel(L, /^wake$/, tc);
    const after = labelsSince(L, tc);
    const mews = L.snd.filter((s) => s[0] === 'mew' && s[2] >= tc);
    const played = callsOf(dbg).slice(sc0);
    t.note('wake', { wakeAt: r3(tw && tw - tc), labels: after, mews, played, reqs: L.reqs.filter((r) => r[2] >= tc) });
    t.check(tw !== null && tw - tc <= 0.2, `label 'wake' ≤ 0.2 s after the click (${tw === null ? 'none' : (tw - tc).toFixed(3) + ' s'})`);
    t.check(!after.some((x) => x[0] === 'wander'), 'no wander', after);
    t.check(mews.length === 1 && mews[0][1][0] === 'mew' && mews[0][2] - tc >= 0.3 && mews[0][2] - tc <= 0.8, 'exactly one mew 0.3-0.8 s after the click', mews.map((m) => [m[1][0], r3(m[2] - tc)]));
    const lvl = played.length && played[0].level != null ? played[0].level : (mews[0] && mews[0][1][1] ? mews[0][1][1].level : null);
    t.check(played.length === 1 && lvl != null && Math.abs(lvl - 0.7) < 0.01, `played once with level 0.7 (${played.length} played, level ${lvl})`, { played, lvl });
    await snap(t, p);
  });

  SC('click-wake-wander', 'Click while asleep → full wake, then the click wander starts from the sit', async (t) => {
    const { p } = await open(t, { need: SLEEP });
    await toSleep(t, p);
    const i = await info(t, p);
    const tc = await clickAt(t, p, i.body.x, i.body.y);
    await run(t, p, 0.7);
    let L = await logs(t, p);
    t.check(!labelsSince(L, tc).some((x) => x[0] === 'wander'), 'the first click wakes, no wander', labelsSince(L, tc));
    t.check(firstLabel(L, /^wake$/, tc) !== null, "the first click → 'wake'");
    const i2 = await info(t, p);
    const tc2 = await clickAt(t, p, i2.body.x, i2.body.y);
    const r = await run(t, p, 2.0, "R.label === 'wander'");
    L = await logs(t, p);
    t.note('wake', { labels: labelsSince(L, tc), states: L.states.filter((s) => s[1] >= tc), wanderAt: r3(r.t - tc2) });
    t.check(r.hit && r.t - tc2 <= 1.2, `a second click ≥ 0.6 s later → 'wander' within 1.2 s (uncurl ≤ 0.8 s + start) (${r.hit ? (r.t - tc2).toFixed(2) + ' s' : 'none'})`);
    const pre = L.states.filter((s) => s[1] <= r.t).pop();
    t.check(!pre || !/^(sleep|lie|stir)$/.test(pre[0]), 'the wander does not start from the curl', pre);
    const end = await run(t, p, 25, "D.brain.behaviour === 'home' && !a.busy && D.info().wander.last");
    t.check(end.hit, 'the wander ends back home');
    await snap(t, p);
  }, { timeoutMs: 180000 });

  // ------------------------------------------------------------------ §3.8 carry
  /** drag-carry-land (e2e.mjs, un-pended): carried ≤ 0.3 s after the 5 px crossing, scruff tracks, lands, saves. */
  async function dragCarryLand(t, { edge = false } = {}) {
    const { b, p } = await open(t, { need: CARRY, settings: { sound: true }, frac: edge ? 0.6 : 0.5 });
    await p.eval(PAGE_SPY);
    await ex(t, p, POS_SPY);
    const i0 = await info(t, p);
    const vw = await p.eval('document.documentElement.clientWidth');
    const from = i0.body;
    const to = edge ? { x: vw - 2 * i0.bounds.pxPerCm, y: from.y - 300 } : { x: Math.max(200, from.x - 320), y: from.y - 300 };
    const pts = [...line(from, { x: from.x, y: from.y - 10 }, 5), ...line({ x: from.x, y: from.y - 10 }, to, 40)];
    const { tCross } = await pressAndDrag(t, p, from, pts);
    const L0 = await logs(t, p);
    const tc = firstLabel(L0, /^carried$/, tCross - 0.1);
    t.check(tc !== null && tc - tCross <= 0.3, `'carried' within 0.3 s of the 5 px crossing (${tc === null ? 'none' : (tc - tCross).toFixed(3) + ' s'})`);
    await run(t, p, 0.4);
    await sleep(300);   // real time too: the release velocity is smoothed over event timestamps
    const held = await ex(t, p, '(() => ({ s: globalThis.__m3.scruff(), i: MochiKitten.debug.info() }))()');
    const sd = held.s ? dist(held.s, to) : null;
    t.note('held', { scruff: held.s, pointer: to, d: r3(sd), canvasY0: i0.canvas.y, canvasY: held.i.canvas.y });
    if (!edge) {
      t.check(sd !== null && sd <= 12, `scruff within 12 px of the pointer after 0.4 s held (${sd === null ? 'n/a' : sd.toFixed(1) + ' px'})`);
      t.check(i0.canvas.y - held.i.canvas.y >= 100, `canvas top rises ≥ 100 px on a 300 px lift (${(i0.canvas.y - held.i.canvas.y).toFixed(0)} px)`);
      await snap(t, p, 'carried');
    }
    const th0 = (await sndDebug(t, p)) || {};
    const tr = await now(t, p);
    await p.mouse.up(to.x, to.y);
    const rl = await run(t, p, 3, "R.label === 'land'");
    const landI = await info(t, p);   // where it lands (page px of the root)
    const rs = await run(t, p, edge ? 6 : 4, edge ? "D.brain.behaviour === 'home' && !a.busy" : "R.label === 'sit' || (D.brain.behaviour === 'home' && !a.busy)");
    // the carry ends (drop resolved, onHomeChange called) — sim time must run for that; the save itself is real-time debounced
    const re = await run(t, p, 6, "D.brain.behaviour === 'home' && !a.busy && !((D.brain.info().carry || {}).active)");
    t.note('carryEnd', { afterRelease: r3(re.t - tr), hit: re.hit });
    await run(t, p, 0.5);
    const L = await logs(t, p);
    const seq = labelsSince(L, tc).map((x) => x[0]);
    const order = ['carried', 'fall', 'land'].map((s) => seq.indexOf(s));
    t.note('labels', labelsSince(L, tc));
    t.check(order.every((k, j) => k >= 0 && (j === 0 || k > order[j - 1])), 'order carried > fall > land', seq);
    t.check(!seq.includes('wander'), 'no wander', seq);
    t.check(rl.hit && rl.t - tr <= 1.0, `land ≤ 1.0 s after release (${rl.hit ? (rl.t - tr).toFixed(2) + ' s' : 'none'})`);
    t.check(rs.hit, 'back to the sit at home', rs);
    const i1 = await info(t, p);
    if (edge) {
      const lx = landI.placement ? landI.placement.pageX : landI.canvas.x + landI.canvas.width / 2;
      t.note('land', { pageX: lx, dropX: to.x, cm: r3((lx - to.x) / landI.bounds.pxPerCm) });
      // the pointer is 2 cm inside the viewport edge, beyond the root bounds: "lands there" = at the bounds edge (C3 clamp)
      t.note('landEdge', { x: landI.anim.x, maxX: landI.bounds.maxX });
      t.check(landI.anim.x >= landI.bounds.maxX - 2, `lands at the right edge (root x ${landI.anim.x.toFixed(1)} cm, bounds maxX ${landI.bounds.maxX.toFixed(1)}; ≥ maxX − 2 cm)`);
      const walk = labelsSince(L, rl.t).some((x) => x[0] === 'walk');
      t.check(walk, "then walks (label 'walk') to the clamped home", labelsSince(L, rl.t));
      t.check(Math.abs(i1.anim.x - i1.home.x) <= 0.5 && rs.t - tr <= 3.0, `sits at the clamped home ± 0.5 cm within 3 s of release (|Δ| ${Math.abs(i1.anim.x - i1.home.x).toFixed(2)} cm, ${(rs.t - tr).toFixed(2)} s)`);
    }
    await sleep(1200);   // the debounced position save (real time)
    const s = await t.settings(b);
    const writes = await ex(t, p, 'globalThis.__posW.slice()');
    const expected = (edge ? i1.home.frac : to.x / vw);
    const bc = await binfo(t, p);
    t.note('saved', { kittenPos: s.kittenPos, expected, writes, brainCarry: bc && bc.carry, home: i1.home, stats: await ex(t, p, '(() => { const s = MochiKitten.App.stats || {}; return { homeWrites: s.homeWrites }; })()') });
    t.check(s.kittenPos && Math.abs(s.kittenPos.x - (edge ? i1.home.frac : to.x / vw)) < (edge ? 0.01 : 0.08), `kittenPos.x matches the drop (${s.kittenPos && s.kittenPos.x} vs ${expected.toFixed(3)})`);
    if (edge) t.check(writes.length === 1, `kittenPos written exactly once (${writes.length})`, writes);
    const pg = await pageSpy(p);
    t.check(pg.down === 0 && pg.click === 0, 'no page mousedown / click listener fired', pg);
    t.check(pg.sel === 0, 'getSelection() empty');
    if (!edge) {
      const dbg = await sndDebug(t, p);
      const th = L.snd.filter((x) => x[0] === 'thump' && x[2] >= tr);
      const played = (dbg && typeof dbg.thumps === 'number' ? dbg.thumps : callsOf(dbg, 'thump').length) - (typeof th0.thumps === 'number' ? th0.thumps : callsOf(th0, 'thump').length);
      t.note('thump', { calls: th, played });
      t.check(th.length === 1 && th[0][1][0] >= 0.25 && played === 1, 'exactly one thump with impact ≥ 0.25', { th, played });
    }
    await snap(t, p, 'landed');
  }
  SC('drag-carry-edge', 'Carry to the viewport edge: the kitten stays inside, drops and walks home', (t) => dragCarryLand(t, { edge: true }));

  SC('carry-clamp', 'Carry far above / outside the stage: the scruff is clamped, the kitten stays in the box', async (t) => {
    const { p } = await open(t, { need: CARRY });
    const i0 = await info(t, p);
    const vw = await p.eval('document.documentElement.clientWidth'), vh = await p.eval('innerHeight');
    const from = i0.body;
    const down = { x: from.x, y: vh - 2 }, left = { x: 2, y: vh - 2 }, right = { x: vw - 2, y: vh - 40 }, top = { x: vw / 2, y: 2 };
    t.note('restBox', await ex(t, p, 'globalThis.__m3.boxNow()'));
    await ex(t, p, 'globalThis.__m3.watch.box = true; true');
    await pressAndDrag(t, p, from, [...line(from, down, 10), ...line(down, left, 30), ...line(left, right, 60), ...line(right, top, 40)]);
    await run(t, p, 0.5);
    await snap(t, p, 'top');
    await p.mouse.up(top.x, top.y);
    const rs = await run(t, p, 6, "D.brain.behaviour === 'home' && !a.busy");
    const box = await ex(t, p, '({ ...globalThis.__m3.box })');
    t.note('box', box);
    t.check(box.carriedN > 30, `carried frames measured (${box.carriedN})`);
    t.check(box.out === 0, `extents inside the viewport in every frame (${box.out}/${box.n} out, worst ${box.worstPx.toFixed(1)} px)`, box.at);
    t.check(box.lowMin >= 0.3, `lowest point ≥ floor + 0.3 cm while carried, after the 0.35 s lift-off (${box.lowMin.toFixed(2)} cm)`, box.lowAt);
    t.check(rs.hit, 'lands and sits at home again', rs);
  });

  SC('carry-cancel', 'Carry cancelled (pointercancel / blur / Escape): a soft drop at the release point', async (t) => {
    const { p } = await open(t, { need: CARRY });
    const i0 = await info(t, p);
    const from = i0.body;
    // (a) window blur mid-carry
    await pressAndDrag(t, p, from, line(from, { x: from.x - 120, y: from.y - 150 }, 20));
    t.check((await logs(t, p)).labels.some((x) => x[0] === 'carried'), 'carried before the blur');
    const tb = await now(t, p);
    await p.eval('window.dispatchEvent(new Event("blur")), true');
    const r = await run(t, p, 1.5, "R.label === 'land' || R.label === 'sit'");
    await p.mouse.up();   // reset the CDP button state (the carry already ended)
    t.check(r.hit, `blur → drop and land ≤ 1.5 s (${r.hit ? (r.t - tb).toFixed(2) + ' s' : 'stuck at ' + r.label})`);
    const h1 = await run(t, p, 6, "D.brain.behaviour === 'home' && !a.busy");
    t.check(h1.hit && (await info(t, p)).state !== 'carried', 'no stuck carried');
    await run(t, p, 1.0);
    // the next click wanders
    const i1 = await info(t, p);
    const tc = await clickAt(t, p, i1.body.x, i1.body.y);
    const w = await run(t, p, 0.6, "R.label === 'wander'");
    t.check(w.hit, `the next click wanders (${w.hit ? (w.t - tc).toFixed(2) + ' s' : 'no wander'})`);
    await run(t, p, 25, "D.brain.behaviour === 'home' && !a.busy && D.info().wander.last");
    // (b) the 10 s pointer-silence watchdog: button held, no events for > 10 s (sim and real)
    const i2 = await info(t, p);
    await pressAndDrag(t, p, i2.body, line(i2.body, { x: i2.body.x + 60, y: i2.body.y - 120 }, 15));
    const tw = await now(t, p);
    let hit = null;
    for (let k = 0; k < 13 && !hit; k++) {
      const w0 = Date.now();
      const rr = await run(t, p, 1.0, "R.label === 'land' || R.label === 'sit'");
      if (rr.hit) hit = rr;
      const w = Date.now() - w0; if (w < 1000) await sleep(1000 - w);
    }
    await p.mouse.up();
    t.note('watchdog', { after: hit && r3(hit.t - tw), labels: labelsSince(await logs(t, p), tw) });
    t.check(hit && hit.t - tw >= 9.5 && hit.t - tw <= 12.0, `the 10 s silence watchdog drops the kitten (${hit ? (hit.t - tw).toFixed(1) + ' s' : 'still ' + (await info(t, p)).state})`);
  }, { timeoutMs: 150000 });

  SC('carry-over-text', 'Carry over selectable page text: no text selection, no page click after the drop', async (t) => {
    const { p } = await open(t, { need: CARRY, route: '/carrytext' });
    await p.eval(PAGE_SPY);
    const i0 = await info(t, p);
    const from = i0.body;
    const to = { x: Math.max(120, from.x - 400), y: Math.max(60, from.y - 260) };
    await pressAndDrag(t, p, from, [...line(from, to, 40), ...line(to, { x: to.x + 250, y: to.y + 40 }, 25)]);
    await run(t, p, 0.3);
    const L = await logs(t, p);
    t.check(L.labels.some((x) => x[0] === 'carried'), 'carried over the text');
    await snap(t, p, 'over-text');
    await p.mouse.up();
    const rs = await run(t, p, 6, "D.brain.behaviour === 'home' && !a.busy");
    const pg = await pageSpy(p);
    t.note('page', pg);
    t.check(rs.hit, 'dropped and back home');
    t.check(pg.sel === 0, `no text selection (${pg.sel} chars)`);
    t.check(pg.down === 0 && pg.click === 0, 'no page mousedown / click', pg);
  });

  SC('carry-from-sleep', 'Pick up a sleeping kitten: it wakes in the air (carried label from the first frame)', async (t) => {
    const { p } = await open(t, { need: { kinds: [...SLEEP.kinds, ...CARRY.kinds], features: ['drag-end', 'brain-carry', 'brain-sleep'], debug: ['sleep', 'carry'] } });
    await toSleep(t, p);
    const i = await info(t, p);
    const { tCross } = await pressAndDrag(t, p, i.body, line(i.body, { x: i.body.x - 60, y: i.body.y - 200 }, 25));
    await run(t, p, 0.5);
    let L = await logs(t, p);
    const after = labelsSince(L, tCross - 0.05);
    t.note('labels', after);
    const firstAwake = after.find((x) => !/^(sleep|stir)$/.test(x[0]));
    t.check(firstAwake && firstAwake[0] === 'carried' && firstAwake[1] - tCross <= 0.3, "the first label after the sleep is 'carried' (≤ 0.3 s; no wake / stand first)", after);
    await snap(t, p, 'carried');
    await p.mouse.up();
    const rs = await run(t, p, 8, "D.brain.behaviour === 'home' && !a.busy");
    L = await logs(t, p);
    t.check(rs.hit && !labelsSince(L, tCross).some((x) => x[0] === 'wander'), 'lands, sits, no wander', labelsSince(L, tCross));
  }, { timeoutMs: 150000 });

  // ------------------------------------------------------------------ §3.7 pet
  /** pet-purr (e2e.mjs, un-pended): stroke → /purr/ ≤ 2.5 s, no hover, off 0.8-1.4 s after, 1 session, sound + hearts. */
  async function petPurr(t) {
    const { p } = await open(t, { need: { features: ['pet', 'brain-pet'], debug: ['pet'] }, settings: { sound: true, effects: true } });
    await p.mouse.click(30, 30);   // one prior click on the page (activation for the sound)
    await ex(t, p, 'globalThis.__m3.watch.fx = true; true');
    const i0 = await info(t, p);
    const h = i0.head;
    await p.mouse.move(h.x + 40, h.y - 60);
    await run(t, p, 2 / 60);
    const t0 = await now(t, p);
    await stroke(t, p, h, { amp: 22, period: 0.75, secs: 2.4 });
    const tEnd = await now(t, p);
    const r = await run(t, p, 3, "!/purr/.test(R.label)");
    const L = await logs(t, p);
    const dbg = await sndDebug(t, p);
    const fx = await ex(t, p, '({ ...globalThis.__m3.fx, zLog: undefined })');
    const bi = await binfo(t, p);
    const tp = firstLabel(L, /purr/, t0);
    const after = labelsSince(L, t0);
    const purrEv = L.ev.filter((e) => e[0] === 'purr' && e[2] >= t0);
    const sPurr = L.snd.filter((s) => (s[0] === 'purr' || s[0] === 'purrBreath') && s[2] >= t0);
    t.note('pet', { purrAt: r3(tp && tp - t0), offAfter: r3(r.t - tEnd), labels: after, purrEv, sPurr: sPurr.slice(0, 12), sessions: bi && bi.pet, fx, phases: dbg && dbg.phases });
    t.check(tp !== null && tp - t0 <= 2.5, `label /purr/ within 2.5 s of the stroke start (${tp === null ? 'none' : (tp - t0).toFixed(2) + ' s'})`);
    t.check(!after.some((x) => /^hover-/.test(x[0])), 'no hover-* action', after);
    t.check(r.hit && r.t - tEnd >= 0.8 && r.t - tEnd <= 1.4, `leaves purr 0.8-1.4 s after the path ends (${r.hit ? (r.t - tEnd).toFixed(2) + ' s' : 'still ' + r.label})`);
    t.check(bi && bi.pet && bi.pet.sessions === 1, 'pet.sessions === 1', bi && bi.pet);
    const on = sPurr.find((s) => s[0] === 'purr' && s[1][0] === true), off = sPurr.find((s) => s[0] === 'purr' && s[1][0] === false);
    t.check(on && off && off[2] > on[2], 'sound: purr on, then off', sPurr.filter((s) => s[0] === 'purr'));
    const br = on ? sPurr.filter((s) => s[0] === 'purrBreath' && s[2] <= on[2] + 3) : [];
    const alt = br.filter((s, k) => k === 0 || s[1][0] !== br[k - 1][1][0]).length;
    t.check(br.length >= 2 && alt === br.length, `≥ 2 alternating breath phases within 3 s (${br.map((s) => s[1][0]).join(' ')})`);
    const ponT = purrEv.find((e) => e[1] && e[1].on);
    t.check(fx.firstHeartT !== null && ponT && fx.firstHeartT - ponT[2] <= 1.0, `fx hearts ≥ 1 within 1.0 s of purr on (${fx.firstHeartT !== null && ponT ? (fx.firstHeartT - ponT[2]).toFixed(2) + ' s' : 'none'})`);
    await snap(t, p);
  }

  SC('pet-touch', 'Touch stroke on the head (touch emulation) → purr; a tap is still a click', async (t) => {
    // control run first: no touch emulation → no touch capture
    {
      const b = await t.browser();
      await t.save(b, { enabled: true, roam: false });
      const p = await t.page(b, '/page');
      await t.mounted(p, 8000);
      const tc = await t.ext(p, '(() => { const I = MochiKitten.debug && MochiKitten.debug.input; return I && typeof I.debug === "function" ? I.debug().touchCapture : undefined; })()');
      t.note('control', { touchCapture: tc });
      if (tc === undefined) t.pending('needs unmet: input.debug().touchCapture');
      t.check(tc === false, 'control run (no touch emulation): touchCapture === false', tc);
      await b.close().catch(() => {}); t.browsers.splice(t.browsers.indexOf(b), 1);
    }
    const { p } = await open(t, { need: { features: ['pet', 'brain-pet'], debug: ['pet'] }, touch: true });
    const tcap = await ex(t, p, 'MochiKitten.debug.input.debug().touchCapture');
    t.check(tcap === true, 'touch emulation: touchCapture === true', tcap);
    await p.eval('document.body.style.minHeight = "3000px", true');
    const sy0 = await p.eval('scrollY');
    const h = (await info(t, p)).head;
    const t0 = await now(t, p);
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: h.x, y: h.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] });
    for (let k = 0; k < 10; k++) { await run(t, p, 0.05); await sleep(50); }   // long-press 0.5 s (sim and real)
    await stroke(t, p, h, { amp: 22, period: 0.75, secs: 2.0, touch: true });
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await run(t, p, 0.5);
    const L = await logs(t, p);
    const after = labelsSince(L, t0);
    const sy1 = await p.eval('scrollY');
    t.note('touch', { labels: after, scroll: [sy0, sy1], snd: L.snd.slice(0, 12), problems: t.problems().length });
    t.check(after.some((x) => /^(pet|purr)$/.test(x[0])), "label 'pet' / 'purr' from the touch strokes", after);
    t.check(!after.some((x) => /^(carried|fall)$/.test(x[0])), 'no carry', after);
    t.check(sy1 === sy0, `scrollY unchanged (${sy0} → ${sy1})`);
    await run(t, p, 3, "D.brain.behaviour === 'home' && !a.busy");
    // a tap is still a click
    await run(t, p, 3.5);
    const h2 = (await info(t, p)).body;
    const tt = await now(t, p);
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: h2.x, y: h2.y, id: 2, radiusX: 6, radiusY: 6, force: 1 }] });
    await run(t, p, 0.1);
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const w = await run(t, p, 0.8, "R.label === 'wander'");
    t.check(w.hit, `a tap → wander (${w.hit ? (w.t - tt).toFixed(2) + ' s' : 'none: ' + w.label})`);
  });

  // ------------------------------------------------------------------ §4.8 idle timeline, §3.11 sleep fps
  // Seed 4242 expected times (Dec 5 2026, stage brain + A-REST pack; t from the end of enter = now − idle.quiet):
  //   loaf 30.02 s · drowsy 60.02 s · lie 60 + drowsyDur · sleep 60 + drowsyDur + lieDur (drowsyDur 12.8-23.5 s and lieDur
  //   3.7-4.5 s come from the animator's own RNG, so 'sleep' was 76.5-86.9 s across runs) · pointer at 120 px: stir +0.33 s,
  //   wake +1.52 s (stir + 1.18), sit +11.4 s (approach wake = rise ≈ 4 s + stretchWake ≈ 5.4 s: over the 8 s spec).
  SC('idle-sleep-wake', 'Idle timeline (seed 4242): loaf at 31 s, drowsy at 60 s, sleep + z, pointer near → stir → wake → sit', async (t) => {
    const { p, t0 } = await open(t, { need: { kinds: SLEEP.kinds, features: ['brain-sleep', 'effects'], debug: ['sleep'] }, seed: 4242, settings: { roam: false, effects: true } });
    await ex(t, p, 'globalThis.__m3.watch.fx = true; true');
    const park = await parkAt(t, p, 200);
    t.note('park200', park);
    const at = (s) => run(t, p, Math.max(0, s - 0) , `D.clock.t >= ${t0} + ${s}`);
    await at(50);
    let L = await logs(t, p);
    const tLoaf = firstLabel(L, /^loaf$/, t0);
    const tDrowsyEarly = firstLabel(L, /^drowsy$/, t0);
    t.check(tLoaf !== null && Math.abs(tLoaf - t0 - 31) <= 1, `label 'loaf' at t = 31 ± 1 s (${tLoaf === null ? 'none' : (tLoaf - t0).toFixed(2) + ' s'})`, labelsSince(L, t0));
    t.check(tDrowsyEarly === null, 'no drowsy before 50 s');
    const far = await parkAt(t, p, 420);
    t.note('park420', far);
    const rd = await run(t, p, 15, "R.label === 'drowsy'");
    t.check(rd.hit && Math.abs(rd.t - t0 - 60) <= 0.3, `'drowsy' at 60 ± 0.3 s (${rd.hit ? (rd.t - t0).toFixed(2) + ' s' : 'none'})`);
    const sdNow = () => ex(t, p, '(() => { const s = MochiKitten.debug.anim.debug.sleep; return s ? { ...s } : null; })()');
    const sd0 = await sdNow();
    const rl = await run(t, p, 40, "R.label === 'lie' || R.label === 'sleep'");
    const rs = await run(t, p, 40, "R.label === 'sleep'");
    await run(t, p, 0.05);
    const sd = await sdNow();   // drowsyDur / lieDur as debug.sleep reports them once asleep
    const expSleep = rd.t - t0 + (sd ? sd.drowsyDur + sd.lieDur : 30);
    t.note('lieStart', { at: r3(rl.t - t0), debugSleepAtDrowsy: sd0 });
    t.note('times', { seed: 4242, loaf: r3(tLoaf - t0), drowsy: r3(rd.t - t0), sleep: r3(rs.t - t0), expectedSleep: r3(expSleep), debugSleep: sd });
    t.check(rs.hit && Math.abs(rs.t - t0 - expSleep) <= 1 && rs.t - t0 <= 90, `'sleep' at 60 + drowsyDur + lieDur ± 1 s (${rs.hit ? (rs.t - t0).toFixed(2) : 'none'} vs ${expSleep.toFixed(2)}; ≤ 90)`);
    await ex(t, p, 'globalThis.__m3.fx.maxZs = 0; true');
    await run(t, p, 5);
    const zs = await ex(t, p, 'globalThis.__m3.fx.maxZs');
    t.check(zs >= 1 && zs <= 3, `1-3 z elements within 5 s of sleep (max alive ${zs})`);
    await snap(t, p, 'asleep');
    // pointer near (120 px) and hold: stir ≤ 0.35 s after the 0.3 s hold, wake at 1.2 s, sit ≤ 8 s after the move
    const near = await parkAt(t, p, 120);
    const tm = await now(t, p);
    const r1 = await run(t, p, 1.0, "R.label === 'stir'");
    const r2 = await run(t, p, 2.5, "R.label === 'wake'");
    const r3s = await run(t, p, 20, "R.label === 'sit'");   // waits up to 20 s so a late sit is measured; the check is ≤ 8 s
    L = await logs(t, p);
    t.note('wake', { near, stir: r3(r1.t - tm), wake: r3(r2.t - tm), sit: r3(r3s.t - tm), labels: labelsSince(L, tm), states: L.states.filter((x) => x[1] >= tm), reqs: L.reqs.filter((x) => x[2] >= tm) });
    t.check(r1.hit && r1.t - tm <= 0.65, `'stir' ≤ 0.35 s after the 0.3 s hold (${r1.hit ? (r1.t - tm).toFixed(2) + ' s after the move' : 'none'})`);
    t.check(r2.hit && Math.abs(r2.t - r1.t - 1.2) <= 0.25, `'wake' 1.2 s after the stir (${r2.hit ? (r2.t - r1.t).toFixed(2) + ' s' : 'none'})`);
    t.check(r3s.hit && r3s.t - tm <= 8, `label 'sit' ≤ 8 s after the move (${r3s.hit ? (r3s.t - tm).toFixed(2) + ' s' : 'none'})`);
    await snap(t, p, 'awake');
  }, { timeoutMs: 180000 });

  SC('sleep-fps', 'Asleep: the frame rate drops to the sleep throttle; any input restores it (real clock)', async (t) => {
    const { p } = await open(t, { need: { kinds: ['sleep'], features: ['brain-sleep'], debug: ['sleep'] } });
    await toSleep(t, p);
    const res = await ex(t, p, `(async () => {
      const D = MochiKitten.debug, v = D.view, ts = []; const r0 = v.render; v.render = function (...x) { ts.push(performance.now()); return r0.apply(v, x); };
      D.clock.manual(false);
      await new Promise((r) => setTimeout(r, 5000));
      const st = D.anim.state; v.render = r0; D.clock.manual(true);
      const iv = ts.slice(1).map((x, k) => x - ts[k]).sort((a, b) => a - b);
      return { n: ts.length, st, median: iv.length ? iv[iv.length >> 1] : null, fps: ts.length > 1 ? (ts.length - 1) / ((ts[ts.length - 1] - ts[0]) / 1000) : 0 };
    })()`, 30000);
    t.note('throttle', res);
    t.check(res.st === 'sleep', 'still asleep after 5 s on the real clock', res.st);
    t.check(res.n >= 10, `rendered while asleep (${res.n} frames in 5 s)`);
    t.check(res.median >= 48, `median render interval ≥ 48 ms (${res.median && res.median.toFixed(1)} ms)`);
    t.check(res.fps <= 20.5, `mean ≤ 20.5 fps (${res.fps.toFixed(2)})`);
    // input restores the full rate: a real click wakes it (real clock); 1.5 s later the render interval is back to ~16.7 ms
    const i = await info(t, p);
    await ex(t, p, `(() => { const D = MochiKitten.debug, v = D.view; globalThis.__fpsTs = []; const r0 = v.render; globalThis.__fpsR0 = r0;
      v.render = function (...x) { globalThis.__fpsTs.push(performance.now()); return r0.apply(v, x); }; D.clock.manual(false); return true; })()`);
    await p.mouse.move(i.body.x, i.body.y);
    await sleep(120);
    await p.mouse.click(i.body.x, i.body.y, { delay: 30 });
    await sleep(2500);
    const back = await ex(t, p, `(() => { const D = MochiKitten.debug, v = D.view; v.render = globalThis.__fpsR0; D.clock.manual(true);
      const now = performance.now(), ts = globalThis.__fpsTs.filter((x) => x > now - 1000), iv = ts.slice(1).map((x, k) => x - ts[k]).sort((a, b) => a - b);
      return { st: D.anim.state, label: D.brain.label, n: ts.length, median: iv.length ? iv[iv.length >> 1] : null }; })()`);
    t.note('afterClick', back);
    t.check(back.st !== 'sleep' && back.median !== null && back.median <= 25, `a click wakes it and the full rate returns (state ${back.st}, median ${back.median && back.median.toFixed(1)} ms over the last 1 s)`);
  }, { timeoutMs: 180000 });

  // ------------------------------------------------------------------ §3.6 roam, §2.3 reduced
  SC('roam-off', 'roam: false → never roams; the idle timeline stays at home', async (t) => {
    const { p } = await open(t, { need: { kinds: ['loaf', 'roamTo'], features: ['brain-sleep'], debug: ['sleep'] }, settings: { roam: false }, seed: 77 });
    await p.mouse.move(6, 6);
    await ex(t, p, 'globalThis.__m3.watch.x = true; globalThis.__m3.x.x0 = null; true');
    const t0 = await now(t, p);
    await run(t, p, 120);
    const L = await logs(t, p);
    const x = await ex(t, p, '({ ...globalThis.__m3.x })');
    const roams = L.reqs.filter((r) => r[2] >= t0 && /^(roamTo|walkPath)$/.test(r[0]));
    t.note('roam', { x, roams, labels: labelsSince(L, t0).slice(0, 40), reqs: L.reqs.filter((r) => r[2] >= t0).map((r) => r[0]) });
    t.check(roams.length === 0, `0 roamTo / walkPath requests in 120 s (${roams.length})`);
    t.check(x.maxDev <= 0.5, `root x unchanged ≤ 0.5 cm over 120 sim s (${x.maxDev.toFixed(3)} cm)`, x.at);
  }, { timeoutMs: 150000 });

  SC('roam-calm', 'roam: true → calm strolls along the bottom, back home, never off screen', async (t) => {
    const seed = Number(ARGS['roam-seed']) || ROAM_SEED;
    const { b, p } = await open(t, { need: { kinds: ['loaf', 'roamTo'], features: ['brain-sleep'], debug: ['sleep'] }, settings: { roam: true }, seed });
    await p.mouse.move(6, 6);
    const pos0 = (await t.settings(b)).kittenPos;
    await ex(t, p, `(() => { const R = globalThis.__m3; R.cv = { n: 0, out: 0, loco30: 0, n30: 0, t0: MochiKitten.debug.clock.t };
      R.hook = (R, D, a) => { const i = D.info(), vw = document.documentElement.clientWidth; R.cv.n++; if (i.canvas.x < -0.5 || i.canvas.x + i.canvas.width > vw + 0.5) R.cv.out++;
        if (D.clock.t - R.cv.t0 <= 30) { R.cv.n30++; if (/^(walk|trot)$/.test(a.state)) R.cv.loco30++; } }; return true; })()`);
    const t0 = await now(t, p);
    const diag = [];
    for (let k = 0; k < 6; k++) {   // 6 × 20 s, with a brain / calm snapshot after each (diagnostics)
      await run(t, p, 20);
      diag.push(await ex(t, p, '(() => { const D = MochiKitten.debug, B = D.brain.info(), I = D.input.state; return { t: +D.clock.t.toFixed(1), label: D.brain.label, idle: B.idle, calm: I.calm, cursorDist: I.cursorDist, supports: D.anim.supports("roamTo"), world: D.brain.world }; })()'));
    }
    t.note('diag', diag.slice(0, 3));
    const cv = await ex(t, p, '({ ...globalThis.__m3.cv })');
    const L = await logs(t, p);
    const roams = L.reqs.filter((r) => r[2] >= t0 && r[0] === 'roamTo');
    await sleep(1200);
    const pos1 = (await t.settings(b)).kittenPos;
    t.note('roam', { cv, roams, pos0, pos1 });
    t.check(roams.length >= 1, `at least one roam in 120 s (${roams.length}; seed ${seed})`);
    t.check(cv.loco30 / Math.max(1, cv.n30) <= 0.10, `locomotion ≤ 10 % of the first 30 s (${((100 * cv.loco30) / Math.max(1, cv.n30)).toFixed(1)} %)`);
    t.check(cv.out === 0, `canvas inside the viewport in 100 % of frames (${cv.out}/${cv.n} out)`);
    t.check(JSON.stringify(pos0) === JSON.stringify(pos1), 'kittenPos unchanged', { pos0, pos1 });
  }, { timeoutMs: 150000 });

  SC('reduced-all', 'prefers-reduced-motion: every M3 behaviour takes its calm form (§2.3 table)', async (t) => {
    const { p } = await open(t, { need: { kinds: ['loaf', 'sleep', 'wake', 'yawn', 'stretchWake', 'groomSit', 'pickup', 'drop'], features: ['brain-sleep', 'brain-pet', 'brain-carry', 'pet', 'effects'], debug: ['sleep', 'pet'] }, reduced: true, seed: 5150, settings: { roam: true, effects: true } });
    t.check((await info(t, p)).reduced === true, 'the App sees prefers-reduced-motion');
    await p.mouse.move(6, 6);
    await ex(t, p, "globalThis.__m3.watch.x = true; globalThis.__m3.watch.xSkip = ['lookAbout']; globalThis.__m3.x.x0 = null; globalThis.__m3.watch.fx = true; true");
    const t0 = await now(t, p);
    const goTo = (s) => run(t, p, 600, `D.clock.t >= ${t0} + ${s}`);
    const clickK = async () => { const i = await info(t, p); await clickAt(t, p, i.body.x, i.body.y); await p.mouse.move(6, 6); };
    const pet5 = async () => { const h = (await info(t, p)).head; await p.mouse.move(h.x + 40, h.y - 50); await run(t, p, 2 / 60); await stroke(t, p, h, { secs: 5 }); await p.mouse.move(6, 6); };
    for (const [s, f] of [[60, clickK], [120, pet5], [200, clickK], [300, pet5], [400, clickK]]) { await goTo(s); await f(); }
    await goTo(600);
    const L = await logs(t, p);
    const x = await ex(t, p, '({ ...globalThis.__m3.x })');
    const fx = await ex(t, p, '({ ...globalThis.__m3.fx, zLog: undefined })');
    const reqs = L.reqs.filter((r) => r[2] >= t0);
    const bad = reqs.filter((r) => /^(roamTo|walkPath|stretchWake)$/.test(r[0]));
    const odd = reqs.filter((r) => !REDUCED_OK.has(r[0]) && !/^(roamTo|walkPath|stretchWake)$/.test(r[0]));
    const groomBad = reqs.filter((r) => r[0] === 'groomSit' && !(r[1] && r[1].variant === 'face' && r[1].wipes === false));
    const wakeBad = reqs.filter((r) => r[0] === 'wake' && r[1] && r[1].mode !== 'stir' && r[1].stretch !== false);
    const kinds = {}; for (const r of reqs) kinds[r[0]] = (kinds[r[0]] || 0) + 1;
    t.note('reduced', { kinds, bad, odd: odd.slice(0, 10), groomBad, wakeBad, x, fx, sleeps: labelsSince(L, t0).filter((l) => l[0] === 'sleep').length });
    t.check(bad.length === 0, `0 roamTo / walkPath / stretchWake requests (${bad.length})`, bad.slice(0, 5));
    t.check(odd.length === 0, 'every requested kind is in the reduced set', odd.slice(0, 5));
    t.check(groomBad.length === 0, "groomSit: face variant, wipes: false only", groomBad.slice(0, 3));
    t.check(wakeBad.length === 0, 'wake approach/full: stretch false', wakeBad.slice(0, 3));
    t.check(x.maxDev <= 0.5, `root x change ≤ 0.5 cm outside lookAbout (${x.maxDev.toFixed(3)} cm)`, x.at);
    t.check(labelsSince(L, t0).some((l) => l[0] === 'sleep'), "label 'sleep' reached at least once");
    t.check(fx.heartSpawns >= 1 && fx.nodesSeen >= 1, `hearts shown while stroked (${fx.heartSpawns} spawned, ${fx.nodesSeen} fx node lives seen)`);
    t.check(fx.moved === 0, `0 hearts moving: no fx node travels > 0.5 px on the page during its life (${fx.moved} moved, max ${fx.maxMovePx.toFixed(1)} px)`);
  }, { timeoutMs: 300000 });

  // ================================================================== M4 "play and edges" (APP-MAIN-2, brief §3.12-3.15, §5.4)
  // Edge: arrive-walk (manual clock from the mount via MK.testHooks.manualClock), leave-walk (real clock), canvas-inside-edge;
  // tab life: return-drowsy (real hide + MK.debug.skewHidden), cross-tab (storage write from "another tab");
  // play: hunt-pounce, hunt-no-false (real CDP pointer, needs brain-hunt + the hunt kind), hover-wiggle-roll.
  const POSE = `(() => { const D = MochiKitten.debug, v = D.view, e = D.info().placement.eye || 0, out = [];
    for (const n of ['head', 'neck', 'spine2', 'pelvis', 'earL', 'earR', 'tail8', 'handL', 'handR', 'footL', 'footR']) { const q = v.boneWorld(n); out.push(q ? [q[0] + e, q[1], q[2]] : null); } return out; })()`;
  const poseDelta = (a, b) => Math.max(0, ...a.map((q, i) => (q && b[i] ? Math.hypot(q[0] - b[i][0], q[1] - b[i][1], q[2] - b[i][2]) : 0)));
  const packOf = (t, p, kind) => ex(t, p, `(() => { const k = (MochiKitten.debug.anim.debug.kinds || []).find((x) => x.name === ${JSON.stringify(kind)}); return k ? { pack: k.pack, ready: k.ready } : null; })()`);
  /** A fresh page whose kitten mounts on the manual clock (the arrive walk is stepped from its very first frame). */
  async function edgeMount(t, b, { width = 1280, height = 800, frac = 0.5, settings = {}, need = {} } = {}) {
    await t.save(b, { enabled: false, roam: false, sound: false, effects: true, ...settings });
    await b.extEval(`chrome.storage.local.set({kittenPos:{x:${frac},facing:0}})`);
    const p = await t.page(b, '/page', { width, height });
    await t.until(async () => (await t.boot(p)) !== null, { timeout: 6000, what: 'content boot' });
    await t.ext(p, 'MochiKitten.testHooks = { manualClock: true }; true');
    await t.save(b, { enabled: true });
    await t.mounted(p, 8000);
    if (!(await t.ext(p, 'typeof MochiKitten.debug === "object" && MochiKitten.debug !== null && MochiKitten.debug.clock.manual !== undefined'))) t.pending('MK.debug test hook missing');
    await needs(t, p, need);
    await ex(t, p, KERNEL3);
    await ex(t, p, SLIP_KERNEL);
    return p;
  }
  /** Hide the tab for real (another tab in front + lifecycle round trip; headless otherwise keeps every tab visible), then show it. */
  async function hideShow(t, b, p, { holdMs = 300, onHidden = null } = {}) {
    const other = await t.page(b, '/strict');
    await other.send('Page.bringToFront');
    await b.conn.send('Target.activateTarget', { targetId: other.targetId });
    await sleep(200);
    await p.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    await p.send('Page.setWebLifecycleState', { state: 'frozen' });
    await p.send('Page.setWebLifecycleState', { state: 'active' });
    let vis = 'visible';
    const r0 = Date.now();
    while (Date.now() - r0 < 1500 && (vis = await p.eval('document.visibilityState')) !== 'hidden') await sleep(50);
    t.check(vis === 'hidden', 'the kitten tab is hidden', vis);
    if (onHidden) await onHidden();
    await sleep(holdMs);
    await p.send('Page.bringToFront');
    await t.until(async () => (await p.eval('document.visibilityState')) === 'visible', { timeout: 2000, what: 'visible again' });
    await other.close();
  }

  // ------------------------------------------------------------------ §3.14 arrive
  SC('arrive-walk', 'M4 arrive: first frame fully off-screen, walks in from the nearest edge, sits at home ±0.5 cm / ±3° within 4.5 s, A8 ≤ 1 px, no page scroll', async (t) => {
    const b = await t.browser();
    const rows = [];
    let pend = null;
    for (const width of [600, 1280, 1920]) {
      for (const frac of [0.02, 0.5, 0.8, 0.98]) {
        const p = await edgeMount(t, b, { width, frac, need: { features: ['brain-edge'] } });
        const pk = await packOf(t, p, 'enter');
        if (!pk || pk.pack === 'core') pend = `A-EDGE enter not landed (enter pack ${pk && pk.pack})`;
        const first = await ex(t, p, '(() => { const R = globalThis.__m3, D = MochiKitten.debug; return { box: R.boxNow(), edge: D.info().edge, bh: D.brain.behaviour }; })()');
        await ex(t, p, `(() => { const R = globalThis.__m3; R.sw = 0; R.hook = (R, D) => { if (D.brain.behaviour === 'enter') globalThis.__ms.frame('enter'); const w = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (w > R.sw) R.sw = w; }; return true; })()`);
        const r = await run(t, p, 10, "D.brain.behaviour !== 'enter'");
        await ex(t, p, 'globalThis.__m3.hook = null; true');
        await run(t, p, 1.2);
        const end = await ex(t, p, `(() => { const S = globalThis.__ms, R = globalThis.__m3, D = MochiKitten.debug, i = D.info(); S.close();
          const st = S.stances.map((s) => s[0]); return { x: i.anim.x, home: i.home.x, rest: D.brain.restX, facing: i.anim.facing, label: i.state, bh: i.behaviour, edge: i.edge, sw: R.sw,
          canvas: i.canvas, vw: document.documentElement.clientWidth, slip: st.length ? Math.max(...st) : 0, stances: st.length, worst: S.worst }; })()`);
        const b0 = first.box, out0 = b0.r < 0 || b0.l > b0.vw;
        const dur = r.t + ((first.edge.arrive && first.edge.arrive.preFrames) || 0) / 60;
        const tgt = Number.isFinite(end.rest) ? end.rest : end.home;
        const inside = end.vw < end.canvas.width || (end.canvas.x >= -0.01 && end.canvas.x + end.canvas.width <= end.vw + 0.01);
        rows.push({ width, frac, side: first.edge.arrive && first.edge.arrive.side, out0, firstL: Math.round(b0.l), firstR: Math.round(b0.r), dur: r3(dur), hit: r.hit, dx: r3(end.x - tgt), facingDeg: r3(end.facing * 180 / Math.PI),
          label: end.label, slip: r3(end.slip), stances: end.stances, sw: end.sw, inside, edgeAfter: end.edge.mode, arriveBy: first.bh });
        await p.close();
      }
    }
    t.note('runs', rows);
    if (pend) t.pending(pend);
    t.check(rows.every((o) => o.arriveBy === 'enter'), 'the brain walks in (behaviour enter from the first frame) at every width / home', rows.filter((o) => o.arriveBy !== 'enter').map((o) => [o.width, o.frac, o.arriveBy]));
    t.check(rows.every((o) => o.out0), 'first frame: the kitten is fully outside the viewport (projected joints + flesh)', rows.filter((o) => !o.out0).map((o) => [o.width, o.frac, o.firstL, o.firstR]));
    t.check(rows.every((o) => o.side === (o.frac <= 0.5 ? -1 : 1) || o.frac === 0.5), 'it comes in from the nearest edge', rows.map((o) => [o.width, o.frac, o.side]));
    t.check(rows.every((o) => o.hit && o.dur <= 4.5), 'arrival ≤ 4.5 s (from the first frame, pre-roll included)', rows.map((o) => [o.width, o.frac, o.dur]));
    t.check(rows.every((o) => Math.abs(o.dx) <= 0.5 && Math.abs(o.facingDeg) <= 3), 'stops at home ±0.5 cm, facing the viewer ±3°', rows.filter((o) => !(Math.abs(o.dx) <= 0.5 && Math.abs(o.facingDeg) <= 3)).map((o) => [o.width, o.frac, o.dx, o.facingDeg]));
    t.check(rows.every((o) => o.label === 'sit'), 'sits at the end (label sit)', rows.map((o) => o.label));
    t.check(rows.every((o) => o.slip <= 1.0), 'A8: planted paws ≤ 1.0 css px per stance during the walk-in', rows.map((o) => [o.width, o.frac, o.slip, o.stances]));
    t.check(rows.every((o) => o.sw <= 0), 'no horizontal page scroll while the canvas is past the edge', rows.filter((o) => o.sw > 0).map((o) => [o.width, o.frac, o.sw]));
    t.check(rows.every((o) => o.inside && o.edgeAfter === null), "edge mode ends with the walk: the canvas is back inside the viewport (A13) at home", rows.filter((o) => !(o.inside && o.edgeAfter === null)).map((o) => [o.width, o.frac, o.edgeAfter]));
  }, { timeoutMs: 300000 });

  // ------------------------------------------------------------------ canvas-inside: the explicit enter / exit exception (A13)
  SC('canvas-inside-edge', 'M4 A13 exception: the canvas may leave the viewport only in placement mode edge (enter / exit); everywhere else it stays inside', async (t) => {
    const b = await t.browser();
    const p = await edgeMount(t, b, { width: 1280, frac: 0.9, need: { features: ['brain-edge'] } });
    await ex(t, p, `(() => { const R = globalThis.__m3; R.ci = { out: 0, outEdge: 0, n: 0, bad: [] }; R.hook = (R, D) => { const i = D.info(), c = i.canvas, vw = document.documentElement.clientWidth;
      const o = c.x < -0.01 || c.x + c.width > vw + 0.01; R.ci.n++; if (o) { if (i.edge.mode) R.ci.outEdge++; else { R.ci.out++; if (R.ci.bad.length < 5) R.ci.bad.push([i.behaviour, c.x, i.edge.mode]); } } }; return true; })()`);
    await run(t, p, 10, "D.brain.behaviour !== 'enter'");
    await run(t, p, 2);
    const a = await ex(t, p, '({ ...globalThis.__m3.ci })');
    t.note('enter', a);
    t.check(a.outEdge > 0, `the canvas is past the edge during the walk-in (${a.outEdge} frames, edge mode)`);
    t.check(a.out === 0, 'outside edge mode the canvas never leaves the viewport', a.bad);
    // a wander right after: A13 back in force
    await ex(t, p, 'MochiKitten.debug.request("wander"); true');
    await run(t, p, 14, "D.brain.behaviour === 'home' && !a.busy");
    const w = await ex(t, p, '({ ...globalThis.__m3.ci })');
    t.check(w.out === 0, 'wander after the arrive: canvas inside in every frame', w.bad);
    await ex(t, p, 'globalThis.__m3.hook = null; true');
    await p.close();
  }, { timeoutMs: 120000 });

  // ------------------------------------------------------------------ §3.14 leave (real clock)
  SC('leave-walk', 'M4 leave: unmount resolves ≤ 2.5 s + 50 ms, at teardown off-screen or opacity ≤ 0.02, 0 live instances / listeners; hidden tab → timer teardown', async (t) => {
    const b = await t.browser();
    const rows = [];
    const UNMOUNT = `(async () => { const MK = MochiKitten, h = MK.App.current, t0 = performance.now(); const pr = h.unmount({ animate: true });
      const L = h.info().edge.leave; await pr;
      return { ms: performance.now() - t0, leave: L ? JSON.parse(JSON.stringify(L)) : null, stats: { ...MK.App.stats }, hosts: document.querySelectorAll('mochi-kitten').length, debug: !!MK.debug, vis: document.visibilityState }; })()`;
    for (const [width, frac] of [[1280, 0.02], [1280, 0.5], [1280, 0.98], [600, 0.5], [1920, 0.8]]) {
      await t.save(b, { enabled: true, roam: false, sound: false });
      await b.extEval(`chrome.storage.local.set({kittenPos:{x:${frac},facing:0}})`);
      const p = await t.page(b, '/page', { width, height: 800 });
      await kittenReady(t, p);
      const r = await t.ext(p, UNMOUNT, { timeout: 10000 });
      rows.push({ width, frac, ms: Math.round(r.ms), how: r.leave && r.leave.how, endT: r.leave && r3(r.leave.endT), off: r.leave && r.leave.off, opacity: r.leave && r.leave.opacity,
        live: r.stats.liveInstances, listeners: r.stats.liveListeners, hosts: r.hosts, debug: r.debug });
      await t.save(b, { enabled: false });
      await p.close();
    }
    // the real path: settings off → boot → unmount (animate while visible)
    await t.save(b, { enabled: true, roam: false, sound: false });
    await b.extEval('chrome.storage.local.set({kittenPos:{x:0.3,facing:0}})');
    const p2 = await t.page(b, '/page');
    await kittenReady(t, p2);
    const t0 = Date.now();
    await t.save(b, { enabled: false });
    await t.until(async () => (await t.hosts(p2)) === 0, { timeout: 4000, what: 'host removed after settings off' });
    const viaSettings = Date.now() - t0;
    const lv = await t.ext(p2, '({ stats: { ...MochiKitten.App.stats } })');
    // hidden tab: unmount while hidden → the timer tears down (no frames)
    await t.save(b, { enabled: true });
    await t.mounted(p2, 8000);
    await settledHome(t, p2);
    let hid = null;
    await hideShow(t, b, p2, { holdMs: 2800, onHidden: async () => { hid = t.ext(p2, UNMOUNT, { timeout: 10000 }); } });
    const rh = await hid;
    t.note('runs', rows);
    t.note('settingsOff', { ms: viaSettings, stats: lv.stats });
    t.note('hidden', rh);
    t.check(rows.every((o) => o.ms <= 2550), 'unmount resolves ≤ 2.5 s + 50 ms', rows.map((o) => [o.width, o.frac, o.ms]));
    t.check(rows.every((o) => o.how && (o.off !== 0 || o.opacity <= 0.02)), 'at teardown the kitten is off-screen or faded (opacity ≤ 0.02)', rows.map((o) => [o.width, o.frac, o.how, o.off, o.opacity]));
    t.check(rows.every((o) => o.live === 0 && o.listeners === 0 && o.hosts === 0 && !o.debug), '0 live instances / listeners, host removed, MK.debug cleared', rows.map((o) => [o.live, o.listeners, o.hosts]));
    t.check(viaSettings <= 2800, `settings off → host removed ≤ 2.8 s (${viaSettings} ms incl. storage)`);
    t.check(rh && rh.vis === 'hidden' && rh.ms <= 2550 && rh.stats.liveInstances === 0, 'hidden tab: the unmount still resolves by the timer ≤ 2.55 s, 0 live', rh && { ms: rh.ms, vis: rh.vis, live: rh.stats.liveInstances });
    await p2.close();
  }, { timeoutMs: 180000 });
  async function settledHome(t, p) {
    await t.until(async () => t.ext(p, '!!(MochiKitten.debug && MochiKitten.debug.brain.behaviour === "home" && !MochiKitten.debug.anim.busy)'), { timeout: 12000, what: 'kitten home' });
  }

  // ------------------------------------------------------------------ §3.15 tab return
  SC('return-drowsy', 'M4 tab return: hidden 30 s → unchanged; 3 min → loaf on the first visible frame; 12 min → asleep; pose continuity ≤ 0.05 cm', async (t) => {
    const { b, p } = await open(t, { need: SLEEP, settings: { roam: false } });
    await run(t, p, 1);
    const rows = [];
    for (const [mins, want, label] of [[0.5, 'none', /^(sit|stand)$/], [3, 'loaf', /^loaf$/], [12, 'sleep', /^sleep$/]]) {
      const before = await ex(t, p, '(() => { const D = MochiKitten.debug; return { label: D.brain.label, bh: D.brain.behaviour, n: D.info().tabReturn.n }; })()');
      const pose0 = await ex(t, p, POSE);
      await ex(t, p, `MochiKitten.debug.skewHidden(${mins * 60000}); true`);
      await hideShow(t, b, p);
      const back = await ex(t, p, '(() => { const D = MochiKitten.debug, i = D.info(); return { r: i.tabReturn.last, n: i.tabReturn.n, label: D.brain.label, state: i.anim.state }; })()');
      const pose1 = await ex(t, p, POSE);
      await run(t, p, 1 / 60);
      const pose2 = await ex(t, p, POSE);
      rows.push({ mins, want, before, plan: back.r && back.r.plan, preS: back.r && r3(back.r.preS), hiddenMs: back.r && back.r.hiddenMs, label: back.label, state: back.state,
        cont: r3(poseDelta(pose1, pose2)), moved: r3(poseDelta(pose0, pose1)), ok: back.n === before.n + 1 && back.r.plan === want && label.test(back.label) });
      await snap(t, p, `return-${mins}min`);
      await run(t, p, 0.5);
    }
    t.note('returns', rows);
    t.check(rows[0].ok && rows[0].moved <= 0.05, 'hidden 30 s: resumes exactly (no pre-roll, pose unchanged)', rows[0]);
    t.check(rows[1].ok, 'hidden 3 min: pre-rolled into the loaf (label loaf on the first visible frame)', rows[1]);
    t.check(rows[2].ok, 'hidden 12 min: pre-rolled into sleep (label sleep on the first visible frame)', rows[2]);
    t.check(rows.every((r) => r.cont <= 0.05), 'pose continuity ≤ 0.05 cm from the first visible frame to the next', rows.map((r) => [r.mins, r.cont]));
  }, { timeoutMs: 180000 });

  // ------------------------------------------------------------------ §3.15 cross-tab
  SC('cross-tab', 'M4 cross-tab: a spot saved in another tab → awake idle kitten walks there ≤ 4.5 s (roam off); asleep → stays, walks there after waking; own echoes ignored', async (t) => {
    const { b, p } = await open(t, { need: { ...SLEEP, features: [...SLEEP.features, 'brain-adopt'] }, frac: 0.8, settings: { roam: false } });
    await run(t, p, 1);
    const n0 = (await info(t, p)).adopt.n;
    await b.extEval('chrome.storage.local.set({kittenPos:{x:0.25,facing:0}})');
    await t.until(async () => (await info(t, p)).adopt.n > n0, { timeout: 2000, what: 'the tab saw the storage change' });
    const a = await info(t, p);
    const t1 = await now(t, p);
    const r = await run(t, p, 8, "D.brain.behaviour === 'home' && !a.busy && Math.abs(a.position.x - D.brain.restX) <= 0.5");
    const e = await info(t, p);
    t.note('awake', { adopt: a.adopt.last, t: r3(r.t - t1), x: r3(e.anim.x), home: e.home, rest: (await binfo(t, p)).idle.restX });
    t.check(a.adopt.last.result === 'walk', `awake at home: adopt → walk (${a.adopt.last.result})`);
    t.check(r.hit && r.t - t1 <= 4.5 && Math.abs(e.anim.x - e.home.x) <= 0.5 && Math.abs(e.home.frac - 0.25) < 0.01, 'walks to the new spot ≤ 4.5 s and sits there (±0.5 cm), even with roam off', { t: r3(r.t - t1), x: e.anim.x, home: e.home });
    // own echo / tiny change: ignored
    const n1 = e.adopt.n;
    await b.extEval(`chrome.storage.local.set({kittenPos:{x:${(e.home.frac + 0.01).toFixed(4)},facing:0}})`);
    await sleep(400);
    const f = await info(t, p);
    t.check(!f.adopt.last || f.adopt.n === n1 || f.adopt.last.frac === e.home.frac, 'a change ≤ 5 cm (own write echo) is ignored: no walk', f.adopt);
    // asleep: deferred
    await toSleep(t, p);
    const xs = (await info(t, p)).anim.x;
    await b.extEval('chrome.storage.local.set({kittenPos:{x:0.7,facing:0}})');
    await t.until(async () => (await info(t, p)).adopt.n > f.adopt.n, { timeout: 2000, what: 'asleep tab saw the change' });
    const g = await info(t, p);
    await run(t, p, 3);
    const h = await info(t, p);
    t.check(['deferred'].includes(g.adopt.last.result) && h.state === 'sleep' && Math.abs(h.anim.x - xs) <= 0.3, 'asleep: adopt deferred, it keeps sleeping in place', { adopt: g.adopt.last, state: h.state, dx: h.anim.x - xs });
    await ex(t, p, "MochiKitten.debug.brain.request('wake', { mode: 'full' }); true");
    const w = await run(t, p, 25, "D.brain.behaviour === 'home' && !a.busy && Math.abs(a.position.x - D.info().home.x) <= 0.5");
    t.check(w.hit, 'after waking it walks to the adopted spot and sits there', w);
  }, { timeoutMs: 240000 });

  // ------------------------------------------------------------------ §3.12 hunt (real CDP pointer; manual clock in step with it)
  /** Move the real pointer along pts [[x, y, dtSec]], stepping the sim clock by each dt (prey timing follows the frames). */
  async function pointerPath(t, p, pts) { for (const [x, y, dt] of pts) { await p.mouse.move(x, y); await run(t, p, Math.max(1 / 60, dt)); } }
  const HUNT = { kinds: ['hunt'], features: ['brain-hunt'] };
  SC('hunt-pounce', 'M4 hunt: a flick along the bottom + a pause → stalk, wiggle, pounce onto the pointer, look up, walk home (±0.5 cm); silent; stage box every frame', async (t) => {
    const { p, t0 } = await open(t, { need: HUNT, frac: 0.6, settings: { roam: true, sound: true } });
    await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });   // the prey tracker needs document.hasFocus()
    await ex(t, p, 'globalThis.__m3.watch.box = true; true');
    await run(t, p, 11);   // ≥ 10 s after the arrival (no wander / pet / carry before), no scroll / key
    const i0 = await info(t, p), vh = 800, nose = i0.placement.pageX;
    const tStart = await now(t, p);
    // rest low and far left of the nose 0.3 s, a 270 px scurry along the bottom band in 0.5 s, then hold still
    const pts = []; for (let k = 0; k < 18; k++) pts.push([nose - 420, vh - 30, 1 / 60]);
    for (let k = 1; k <= 30; k++) pts.push([nose - 420 + 270 * k / 30, vh - 30 + 5 * k / 30, 1 / 60]);
    for (let k = 0; k < 40; k++) pts.push([nose - 150, vh - 25, 1 / 60]);
    await pointerPath(t, p, pts);
    const r = await run(t, p, 12, "R.label === 'hunt'");
    t.check(r.hit, `label 'hunt' after the flick + pause (${r3(r.t - tStart)} s)`, r);
    const sn0 = (await logs(t, p)).snd.length;
    const d = await run(t, p, 16, "D.brain.behaviour === 'home' && !a.busy && R.label !== 'hunt'");
    const L = await logs(t, p);
    const e = await info(t, p);
    const box = await ex(t, p, '(() => { const B = globalThis.__m3.box; return { n: B.n, out: B.out, worstPx: B.worstPx, at: B.at && { l: B.at.l, r: B.at.r, top: B.at.top, bottom: B.at.bottom, bj: B.at.bj, vh: B.at.vh, label: B.at.label, t: B.at.t, ph: B.at.ph, pt: B.at.pt, jw: B.at.jw, ry: B.at.ry, rad: B.at.rad, ppc: B.at.ppc, cv: B.at.cv, floorY: B.at.floorY, jY: B.at.jY, floorY0: B.at.floorY0 } }; })()');
    const pounces = L.reqs.filter((q) => q[0] === 'hunt' && q[2] >= tStart);
    const hs = L.labels.find((l) => l[0] === 'hunt' && l[1] >= tStart), he = hs && L.labels.find((l) => l[1] > hs[1] && l[0] !== 'hunt');
    t.note('hunt', { reqs: pounces, labels: labelsSince(L, tStart), x: e.anim.x, home: e.home, rest: (await binfo(t, p)).idle.restX, box });
    t.check(pounces.length === 1, 'exactly one hunt request', pounces.length);
    t.check(hs && he && he[1] - hs[1] <= 8.5 + 0.5, `the hunt (label hunt) lasts ≤ 8.5 s (+0.5 settle) (${hs && he ? (he[1] - hs[1]).toFixed(2) : 'open'} s)`);
    t.check(d.hit && Math.abs(e.anim.x - (await binfo(t, p)).idle.restX) <= 0.5 && e.state === 'sit', 'back home ±0.5 cm, sitting', { x: e.anim.x, label: e.state });
    t.check(L.snd.slice(sn0).filter((s) => s[0] === 'mew' || s[0] === 'purr').length === 0, 'silent (self-started: no mew / purr calls)');
    t.check(box.out === 0, `stage box: the kitten inside the viewport in every frame (${box.out}/${box.n} out, worst ${r3(box.worstPx)} px)`);
  }, { timeoutMs: 120000 });

  SC('hunt-no-false', 'M4 hunt: 60 s of reading-like drift along the bottom + a scroll every 2 s → 0 hunts, 0 wanders, 0 sounds', async (t) => {
    const { p } = await open(t, { need: HUNT, frac: 0.6, settings: { roam: true, sound: true } });
    await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });   // the prey tracker is live (focused page)
    const t0 = await now(t, p);
    const i0 = await info(t, p), y = 800 - 50;
    let x = 80;
    for (let s = 0; s < 60; s += 0.5) {
      x += 9 + 6 * Math.sin(s * 1.7);   // ~20-30 px/s reading drift with small jitter (never a scurry + freeze)
      if (x > 1200) x = 80;
      await p.mouse.move(x, y + 8 * Math.sin(s));
      if (Math.abs(s % 2) < 1e-9) await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y: 300, deltaX: 0, deltaY: 120 });
      await run(t, p, 0.5);
    }
    const L = await logs(t, p);
    const lab = labelsSince(L, t0).map((l) => l[0]);
    const snd = L.snd.filter((s) => s[2] >= t0 && /^(mew|purr|thump)$/.test(s[0]));
    t.note('trace', { labels: [...new Set(lab)], hunts: L.reqs.filter((q) => q[0] === 'hunt').length, snd: snd.length, head: i0.head });
    t.check(!lab.includes('hunt') && L.reqs.filter((q) => q[0] === 'hunt' && q[2] >= t0).length === 0, '0 hunts');
    t.check(!lab.includes('wander'), '0 wanders');
    t.check(snd.length === 0, '0 sounds', snd.slice(0, 3));
  }, { timeoutMs: 180000 });

  // ------------------------------------------------------------------ §3.13 wiggle / roll through the real hover path, page-size readable
  SC('hover-wiggle-roll', 'M4 hover kinds wiggle and roll: real pointer rest → the kind plays from the home sit and ends there (±0.5 cm, ±3°), stage box, page-size motion', async (t) => {
    const { p } = await open(t, { need: {}, frac: 0.5 });
    const sup = await ex(t, p, '["wiggle", "roll", "pounceInPlace"].filter((k) => MochiKitten.debug.anim.supports(k))');
    if (!sup.includes('wiggle') && !sup.includes('roll')) t.pending(`needs unmet: kinds wiggle / roll not ready (supported: ${sup.join(',') || 'none'})`);
    await ex(t, p, 'globalThis.__m3.watch.box = true; true');
    const rows = [];
    for (const kind of sup) {
      await run(t, p, 1.5);
      const i0 = await info(t, p);
      const ext0 = await ex(t, p, 'globalThis.__m3.boxNow()');
      await ex(t, p, `(() => { const R = globalThis.__m3; R.hv = { l: 1e9, r: -1e9, top: 1e9, bottom: -1e9 }; R.hook = (R) => { const b = R.boxNow(); R.hv.l = Math.min(R.hv.l, b.l); R.hv.r = Math.max(R.hv.r, b.r); R.hv.top = Math.min(R.hv.top, b.top); R.hv.bottom = Math.max(R.hv.bottom, b.bottom); }; return true; })()`);
      await ex(t, p, `MochiKitten.debug.brain.request('hover', { kind: ${JSON.stringify(kind)} }); true`);
      const f0 = await ex(t, p, 'globalThis.__m3.frames');
      const r = await run(t, p, 8, `D.brain.behaviour === 'home' && !a.busy && a.state === 'sit' && R.frames > ${f0} + 5`);
      const hv = await ex(t, p, '(() => { const R = globalThis.__m3; R.hook = null; return R.hv; })()');
      const e = await info(t, p);
      rows.push({ kind, t: r3(r.t), hit: r.hit, dx: r3(e.anim.x - i0.anim.x), facingDeg: r3(e.anim.facing * 180 / Math.PI), label: e.anim.state,
        spanX: Math.round((hv.r - hv.l) - (ext0.r - ext0.l)), riseTop: Math.round(ext0.top - hv.top), dropTop: Math.round(hv.top - ext0.top) });
    }
    const box = await ex(t, p, '({ ...globalThis.__m3.box, at: null })');
    t.note('kinds', rows);
    t.check(rows.every((o) => o.hit && Math.abs(o.dx) <= 0.5 && Math.abs(o.facingDeg) <= 3 && o.label === 'sit'), 'each kind ends in the home sit ±0.5 cm / ±3°', rows);
    t.check(box.out === 0, `stage box: inside the viewport in every frame (${box.out}/${box.n})`);
    t.check(rows.every((o) => o.spanX >= 6 || o.riseTop >= 14 || o.dropTop >= 14), 'each kind changes the page silhouette by ≥ 6 px wide or ≥ 14 px high (readable at page size)', rows);
  }, { timeoutMs: 120000 });

  // SFX scenarios (tools/sfx-e2e.mjs; also runnable on their own: node tools/sfx-e2e.mjs)
  registerSfx({ scenario, kittenReady, ARGS, needs });
  return { needs, clickMeow, dragCarryLand, petPurr, open, run, info, logs, labelsSince, firstLabel };
}
