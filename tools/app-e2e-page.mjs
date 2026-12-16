// tools/app-e2e-page.mjs — "Walk all over the page" e2e scenarios (ROAM-DESIGN 5.4), registered into tools/e2e.mjs by
// registerPage(). Full mode only, medium size, 1280 x 800, the App's manual clock (MK.debug.clock) with real CDP input
// interleaved, like tools/app-e2e-m3.mjs.
//
// Every scenario first checks that the feature is wired (MK.debug.page(), anim.supports('roamPage'),
// view.setPageCamera, brain.request('page')); while a piece is missing it reports SKIP naming the missing pieces
// (never FAIL). Scenarios are registered with { page: true } so T.save() does NOT pin pageWalk:false for them.
//
// Kernel (extension world, globalThis.__pw):
//   run(sec, until, dt)   steps the clock frame by frame (render 'none'), yields to the microtask queue after every
//                         frame (brain promise continuations), runs the per-frame watches, stops when until(P, D, a) is
//                         true. Returns { hit, t, P } (P = the last MK.debug.page()).
//   watches               log of page phases / brain labels with sim times; camera t min/max; root page point visits
//                         (box thirds / halves, min/max x/y); canvas-inside-viewport while the root is inside the box;
//                         planted-paw page drift per stance (2D: canvas + view.project(contact - eye)).
//   body() / head()       page px of the chest / head bone (for real mouse input).
const RUN_TIMEOUT = 240000;

export const PAGE_KERNEL = `(() => {
  const MK = MochiKitten, D = MK.debug, a = D.anim || D.animator;
  const C = [];
  const W = globalThis.__pw = {};
  W.reset = () => {
    W.phases = []; W.labels = []; W.states = []; W.tMin = 1e9; W.tMax = -1e9; W.frames = 0; W.canvasOut = 0; W.canvasOutAt = [];
    W.visit = null; W.slip = null; W.speedLog = null; W.roamEvents = [];
  };
  W.reset();
  W.pg = () => { try { return D.page(); } catch (e) { return { error: String(e && e.message || e) }; } };
  W.now = () => D.clock.t;
  W.R = () => (a.debug && a.debug.R) || {};
  W.canvas = () => { const o = D.overlay, i = W.ci || (W.ci = D.info().canvas); return { x: o.left, y: o.top, w: i.width, h: i.height }; };
  W.bone = (n) => { const c = W.canvas(), q = D.view.project(D.view.boneWorld(n)); return { x: c.x + q[0], y: c.y + q[1] }; };
  W.body = () => W.bone('chest');
  W.head = () => W.bone('head');
  W.vp = () => ({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight });
  // watches ------------------------------------------------------------------------------------------------
  W.watchVisit = () => { W.visit = { cells: {}, minX: 1e9, maxX: -1e9, minY: 1e9, maxY: -1e9, frames: 0, firstAll: null, t0: D.clock.t }; };
  W.watchSlip = (phases, anyT) => { W.slip = { phases: phases || ['walk'], anyT: !!anyT, anc: [null, null, null, null], cur: [0, 0, 0, 0], stances: [], worst: null }; };
  W.watchSpeed = () => { W.speedLog = []; };
  W.closeSlip = () => { const S = W.slip; if (!S) return; for (let k = 0; k < 4; k++) if (S.anc[k]) { S.stances.push(S.cur[k]); S.anc[k] = null; } };
  W.tick = (P) => {
    W.frames++;
    const t = D.clock.t;
    const ph = P && P.phase != null ? String(P.phase) : '-';
    if (!W.phases.length || W.phases[W.phases.length - 1][0] !== ph) W.phases.push([ph, +t.toFixed(3)]);
    const lb = D.brain.label || '';
    if (!W.labels.length || W.labels[W.labels.length - 1][0] !== lb) W.labels.push([lb, +t.toFixed(3)]);
    { const sk = a.state + '/' + (P && P.t > 0 && P.t < 1 ? 'b' : P ? P.t : '-'); if (!W.states.length || W.states[W.states.length - 1][0] !== sk) { W.states.push([sk, +t.toFixed(3)]); if (W.states.length > 400) W.states.splice(0, 200); } }
    if (P && Number.isFinite(P.t)) { W.tMin = Math.min(W.tMin, P.t); W.tMax = Math.max(W.tMax, P.t); }
    if (W.speedLog) { const R = W.R(); W.speedLog.push([+t.toFixed(3), +(Math.abs(R.speed || 0)).toFixed(3), ph]); }
    const V = W.visit;
    if (V && P && P.root && P.box && ph !== '-') {
      const [x, y] = P.root, B = P.box;
      V.frames++;
      V.minX = Math.min(V.minX, x); V.maxX = Math.max(V.maxX, x); V.minY = Math.min(V.minY, y); V.maxY = Math.max(V.maxY, y);
      const fx = (x - B.l) / Math.max(1, B.r - B.l), fy = (y - B.t) / Math.max(1, B.b - B.t);
      if (fy >= -0.02 && fy <= 1.02) {
        const row = fy < 1 / 3 ? 'top' : fy < 2 / 3 ? 'middle' : 'bottom', side = fx < 0.5 ? 'left' : 'right';
        if (!V.cells[row]) V.cells[row] = +(t - V.t0).toFixed(2);
        if (!V.cells[side]) V.cells[side] = +(t - V.t0).toFixed(2);
        if (V.firstAll === null && ['top', 'middle', 'bottom', 'left', 'right'].every((k) => V.cells[k] != null)) V.firstAll = +(t - V.t0).toFixed(2);
      }
      // canvas inside the viewport while the root is inside the box (z <= z1 = root page y <= box bottom)
      if (y <= B.b + 0.5 && x >= B.l - 0.5 && x <= B.r + 0.5) {
        const c = W.canvas(), vp = W.vp();
        if (c.x < -0.51 || c.y < -0.51 || c.x + c.w > vp.w + 0.51 || c.y + c.h > vp.h + 0.51) {
          W.canvasOut++;
          if (W.canvasOutAt.length < 20) W.canvasOutAt.push([+t.toFixed(2), +c.x.toFixed(1), +c.y.toFixed(1), c.w, c.h, ph]);
        }
      }
    }
    const S = W.slip;
    if (S && P && P.eye) {
      const c = W.canvas(), ex = P.eye[0], ez = P.eye[1];
      const inPhase = S.phases.includes(ph) && (S.anyT || P.t >= 0.999) && a.state !== 'carried';
      a.contacts(C);
      for (let k = 0; k < 4; k++) {
        const ct = C[k];
        if (!ct) continue;
        if (ct.planted && inPhase) {
          const q = D.view.project([ct.x - ex, ct.y, ct.z - ez]);
          const px = c.x + q[0], py = c.y + q[1];
          if (!S.anc[k]) { S.anc[k] = [px, py]; S.cur[k] = 0; }
          else {
            const d = Math.hypot(px - S.anc[k][0], py - S.anc[k][1]);
            if (d > S.cur[k]) S.cur[k] = d;
            if (!S.worst || d > S.worst.px) S.worst = { px: +d.toFixed(3), leg: ct.leg, t: +t.toFixed(2), state: a.state, ph };
          }
        } else if (S.anc[k]) { S.stances.push(S.cur[k]); S.anc[k] = null; }
      }
    }
  };
  W.run = async (sec, until, dt) => {
    dt = dt || 1 / 60;
    const n = Math.max(1, Math.round(sec / dt));
    let P = null;
    for (let i = 0; i < n; i++) {
      D.clock.step(dt, { render: 'none' });
      await Promise.resolve();
      P = W.pg();
      W.tick(P);
      if (until && until(P, D, a)) return { hit: true, t: +D.clock.t.toFixed(3), P };
    }
    return { hit: false, t: +D.clock.t.toFixed(3), P };
  };
  W.render = () => { D.clock.step(1 / 60, { render: 'each' }); return true; };
  W.slipResult = () => {
    W.closeSlip();
    const s = (W.slip ? W.slip.stances : []).slice().sort((x, y) => x - y);
    const q = (f) => (s.length ? s[Math.min(s.length - 1, Math.floor(s.length * f))] : null);
    return { stances: s.length, p50: q(0.5), p95: q(0.95), max: s.length ? s[s.length - 1] : null, worst: W.slip && W.slip.worst };
  };
  try { if (a && typeof a.on === 'function') a.on('roam', (e) => { if (W.roamEvents.length < 400 && e) W.roamEvents.push([e.phase, e.kind || '', +D.clock.t.toFixed(2)]); }); } catch (_) { /* optional */ }
  return true;
})()`;

/** Which contract pieces are missing (ROAM-DESIGN 3.2-3.5). reduced: roamPage is expected to be unsupported. */
const WIRED = (reduced) => `(() => {
  const D = MochiKitten.debug; if (!D) return ['MK.debug'];
  const a = D.anim || D.animator, miss = [];
  if (typeof D.page !== 'function') miss.push('MK.debug.page()');
  if (!D.view || typeof D.view.setPageCamera !== 'function') miss.push('view.setPageCamera');
  if (!${reduced ? 'true' : 'false'} && !(a && typeof a.supports === 'function' && a.supports('roamPage'))) miss.push("anim.supports('roamPage')");
  if (!(a && typeof a.rebaseCarry === 'function')) miss.push('anim.rebaseCarry');
  if (!(a && typeof a.setRoamBox === 'function')) miss.push('anim.setRoamBox');
  let bp = false; try { const i = D.brain.info(); bp = !!(i && 'page' in i); } catch (_) { bp = false; }
  if (!bp) miss.push('brain.info().page');
  if (typeof D.page === 'function') { try { const P = D.page(); if (!P || !('phase' in P) || (!${reduced ? 'true' : 'false'} && !P.box)) miss.push('page() shape {phase, box, root, eye, t}'); } catch (e) { miss.push('page() throws: ' + e.message); } }
  return miss;
})()`;

const r2 = (x) => (x == null || !Number.isFinite(x) ? x : Math.round(x * 100) / 100);

export function registerPage({ scenario, MODE, sleep }) {
  const ex = (t, p, expr, timeout = RUN_TIMEOUT) => t.ext(p, expr, { timeout });
  const run = (t, p, sec, until = null, dt = 0) => ex(t, p, `globalThis.__pw.run(${sec}, ${until ? `(P, D, a) => (${until})` : 'null'}, ${dt || 0})`);
  const pg = (t, p) => ex(t, p, 'globalThis.__pw.pg()');
  const S = (id, title, fn, timeoutMs = 300000) => scenario(id, `[roam] ${title}`, ['full'], fn, { page: true, timeoutMs });

  /** Page with the kitten mounted (pageWalk as stored unless `settings` sets it), manual clock, kernel, home reached. */
  // det: [polish] deterministic in any scenario order: the kitten mounts on the manual clock from its first frame
  // (MK.testHooks.manualClock) with the whole instance seeded (MK.testHooks.seed: animator + brain + fx), so neither
  // machine load nor wall time before manual(true) changes what it does
  async function openPage(t, { settings = {}, frac = 0.5, width = 1280, height = 800, reduced = false, seed = 11, route = '/page', det = false } = {}) {
    const b = await t.browser();
    await t.save(b, { enabled: !det, roam: false, sound: false, effects: true, ...settings });
    await b.extEval(`chrome.storage.local.set({kittenPos:{x:${frac},facing:0}})`);
    const p = await t.page(b, 'about:blank', { width, height });
    if (reduced) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await p.goto(`${t.run.server.url}${route}`);
    if (det) {
      await t.until(async () => (await t.boot(p)) !== null, { timeout: 6000, what: 'content boot' });
      await t.ext(p, `MochiKitten.testHooks = { manualClock: true, seed: ${(seed == null ? 11 : seed) >>> 0} }; true`);
      await t.save(b, { enabled: true });
    }
    await t.mounted(p, 8000);
    if (!(await t.ext(p, 'typeof MochiKitten.debug === "object" && MochiKitten.debug !== null'))) t.skip('MK.debug test hook missing');
    const miss = await ex(t, p, WIRED(reduced));
    t.note('wired', miss.length ? { missing: miss } : 'all');
    if (miss.length) t.skip(`page roaming not wired yet: ${miss.join(', ')}`);
    await ex(t, p, 'MochiKitten.debug.clock.manual(true); true');
    if (seed != null) await ex(t, p, `MochiKitten.debug.seed(${seed}); true`);
    await ex(t, p, PAGE_KERNEL);
    const r = await run(t, p, 20, "D.brain.behaviour === 'home' && !a.busy");
    t.check(r.hit, 'the kitten walked in and sits at home (manual clock)', { t: r.t, behaviour: await ex(t, p, 'MochiKitten.debug.brain.behaviour') });
    const q = await ex(t, p, '(() => { const B = MochiKitten.debug.brain.info(); return B && B.idle && Number.isFinite(B.idle.quiet) ? B.idle.quiet : null; })()');
    return { b, p, homeT: r.t, t0: q === null ? r.t : r.t - q };
  }

  /** brain.request('page', {mode:'start'}) then run until phase 'walk' with the page camera at t = 1. */
  async function startRoam(t, p, { settle = 3 } = {}) {
    const ok = await ex(t, p, "(() => { const D = MochiKitten.debug; return D.brain.request('page', { mode: 'start' }); })()");
    t.note('requestStart', ok);
    const r = await run(t, p, 12, "P && P.phase === 'walk' && P.t >= 0.999");
    t.check(r.hit, "debug page start -> phase 'walk' with camera t = 1 within 12 s", { t: r.t, P: r.P });
    if (settle) await run(t, p, settle);
    return r.t;
  }

  /** Home life, sitting at home: behaviour not 'page', camera 0, R.z = 0, x at homeX (+-tol cm), yaw +-3 deg. */
  const AT_HOME = (tol = 0.5) => `(() => { const R = (a.debug && a.debug.R) || {}; const hx = D.brain.world.homeX;
    return D.brain.behaviour !== 'page' && P && P.t === 0 && a.state === 'sit' && !a.busy && Math.abs((R.z || 0)) <= 1e-6
      && Math.abs(a.position.x - hx) <= ${tol} && Math.abs(Math.atan2(Math.sin(R.yaw || 0), Math.cos(R.yaw || 0))) <= 3 * Math.PI / 180; })()`;
  const homeState = (t, p) => ex(t, p, `(() => { const D = MochiKitten.debug, a = D.anim, R = (a.debug && a.debug.R) || {};
    return { behaviour: D.brain.behaviour, label: D.brain.label, state: a.state, busy: a.busy, x: +a.position.x.toFixed(3), homeX: +D.brain.world.homeX.toFixed(3),
      z: R.z, yawDeg: +((R.yaw || 0) * 57.2958).toFixed(2), P: globalThis.__pw.pg() }; })()`);

  async function snap(t, p, suffix) { await ex(t, p, 'globalThis.__pw.render()'); await sleep(60); return t.shot(p, suffix); }

  async function clickAt(t, p, x, y) {
    await p.mouse.move(x, y);
    await run(t, p, 2 / 60);
    const tc = await ex(t, p, 'MochiKitten.debug.clock.t');
    await p.mouse.click(x, y, { delay: 30 });
    return tc;
  }

  /** Real-mouse pickup on the body, drag to `to` (pointer target, page px) over n frames, hold, release. */
  async function carryTo(t, p, to, { n = 40, hold = 0.5 } = {}) {
    const from = await ex(t, p, 'globalThis.__pw.body()');
    await p.mouse.move(from.x, from.y);
    await run(t, p, 2 / 60);
    await p.mouse.down(from.x, from.y);
    await run(t, p, 1 / 60);
    for (let k = 1; k <= n; k++) {
      await p.mouse.move(from.x + (to.x - from.x) * k / n, from.y + (to.y - from.y) * k / n);
      await run(t, p, 1 / 60);
    }
    await run(t, p, hold);
    const carried = await ex(t, p, "MochiKitten.debug.anim.state");
    // the landing point main uses: lowest hanging point (the paws) + 1.5 cm (ROAM-DESIGN 1.4)
    const before = await ex(t, p, `(() => { const D = MochiKitten.debug, a = D.anim, W = globalThis.__pw, C = [], P = W.pg(), c = W.canvas();
      let low = -1e9, lx = 0;
      for (const n of ['toesL', 'toesR', 'fingersL', 'fingersR']) { const w = D.view.boneWorld(n); if (!w) continue; const q = D.view.project(w); if (c.y + q[1] > low) { low = c.y + q[1]; lx = c.x + q[0]; } }
      const ppc = D.info().bounds.pxPerCm, ex = a.extents({}), R = (a.debug && a.debug.R) || {}, e = P.eye || [a.position.x, 0];
      // main's landing point (ROAM-DESIGN 1.4 / 2.4): lowest hanging point of the extents envelope (R.y + ext.minY) + 1.5 cm,
      // under the root, through the carry camera
      // render space differs from animator space by a carry offset: go through the lowest paw (animator contact y vs its
      // rendered digit bone), then down to yL - 1.5 cm
      const yL = (a.position.y || 0) + ex.minY, CC = a.contacts([]), DIG = ['fingersL', 'fingersR', 'toesL', 'toesR'];
      let k0 = 0; for (let k = 1; k < 4; k++) if (CC[k].y < CC[k0].y) k0 = k;
      const w = D.view.boneWorld(DIG[k0]), landY = c.y + D.view.project([w[0], w[1] - (CC[k0].y - (yL - 1.5)), w[2]])[1];
      return { t: D.clock.t, root: P.root, lowPawY: low, lowPawX: lx, landY, yL, ppc, bandTop: P.bandTop, homeX: D.brain.world.homeX }; })()`);
    await p.mouse.up(to.x, to.y);
    // trace 1.6 s after the release: root page point, lowest paw bone, anim state, camera t (diagnostics for APP)
    const trace = await ex(t, p, `(async () => { const D = MochiKitten.debug, a = D.anim, W = globalThis.__pw, out = [];
      for (let i = 0; i < 48; i++) { await W.run(1 / 30, null, 1 / 30); const P = W.pg(), c = W.canvas(); let low = -1e9;
        for (const n of ['toesL', 'toesR', 'fingersL', 'fingersR']) { const w = D.view.boneWorld(n); if (w) low = Math.max(low, c.y + D.view.project(w)[1]); }
        const e = [+D.clock.t.toFixed(2), P.root ? +P.root[0].toFixed(1) : null, P.root ? +P.root[1].toFixed(1) : null, +low.toFixed(1), a.state, +(+P.t).toFixed(2), P.phase, +(((a.debug && a.debug.R && a.debug.R.z) || 0)).toFixed(2), P.lastZone];
        const air = !!(a.debug && a.debug.R && a.debug.R.air);
        if (!out.landed && !air && a.state !== 'fall' && a.state !== 'carried') out.landed = e;
        if (i % 3 === 0) out.push(e); }
      return { rows: out, landed: out.landed || null }; })()`);
    t.note('dropTrace [t, rootX, rootY, lowPawY, state, camT, phase, z, zone]', trace.rows);
    t.note('landed', trace.landed);
    return { from, carried, before, landed: trace.landed };
  }

  // ---------------------------------------------------------------------------------------------------- scenarios

  S('page-start', 'pageWalk default ON: first roam "out" 25-35 s after the walk-in, "walk" <= 4 s later, camera t reaches 1', async (t) => {
    const { p, t0, homeT } = await openPage(t);
    const st = await ex(t, p, 'globalThis.__pw.pg()');
    t.check(st.on === true, 'MK.debug.page().on (pageWalk usable) with the default settings', st);
    t.check(st.t === 0, 'camera t = 0 at home before the first roam', st.t);
    const out = await run(t, p, 40, "P && P.phase === 'out'", 1 / 60);
    t.note('t0', r2(t0)); t.note('homeT', r2(homeT)); t.note('outT', out.t);
    t.check(out.hit, "phase 'out' within 40 s of reaching home", out);
    const dt = out.t - t0;
    t.note('outAfterWalkIn', r2(dt));
    t.check(dt >= 25 - 0.05 && dt <= 35 + 0.05, `first 'out' ${dt.toFixed(2)} s after the walk-in (25-35 s)`, { t0, out: out.t });
    const w = await run(t, p, 4, "P && P.phase === 'walk'");
    t.check(w.hit, `'walk' ${(w.t - out.t).toFixed(2)} s after 'out' (<= 4 s)`, w);
    const c = await run(t, p, 4, 'P && P.t >= 0.999');
    t.check(c.hit, 'camera t reaches 1', { t: c.t, P: c.P });
    await run(t, p, 2);
    await snap(t, p, 'walking');
    t.note('phases', await ex(t, p, 'globalThis.__pw.phases.slice(0, 20)'));
  });

  S('page-cover', 'within 90 s of "walk" the root visits top/middle/bottom thirds and left/right halves; canvas inside the viewport', async (t) => {
    const { p } = await openPage(t, { seed: 21 });
    const tw = await startRoam(t, p, { settle: 0 });
    await ex(t, p, 'globalThis.__pw.watchVisit(); true');
    for (let k = 0; k < 9; k++) await run(t, p, 10, null, 1 / 60);
    const v = await ex(t, p, '(() => { const W = globalThis.__pw; return { visit: W.visit, canvasOut: W.canvasOut, canvasOutAt: W.canvasOutAt, box: W.pg().box, phases: W.phases.slice(-40) }; })()');
    t.note('visit', v);
    const need = ['top', 'middle', 'bottom', 'left', 'right'];
    const missing = need.filter((k) => v.visit.cells[k] == null);
    t.check(!missing.length, `root visited every third and half of the box within 90 s (all by ${v.visit.firstAll} s)`, { missing, cells: v.visit.cells });
    t.check(v.canvasOut === 0, 'the canvas stays inside the viewport every frame while the root is inside the box', { out: v.canvasOut, at: v.canvasOutAt });
    const after = v.phases.filter((x, i, A) => x[1] >= tw - 1e-6 || (A[i + 1] && A[i + 1][1] > tw));
    t.check(after.every((x) => x[0] !== 'home' && x[0] !== '-'), 'it kept roaming the whole time after "walk" (no home phase without input)', after);
    await snap(t, p, 'roaming');
  });

  S('page-roam-slip', 'planted paws on the page while roaming: per stance p95 <= 1.0 px, max <= 1.8 px over 60 s', async (t) => {
    const { p } = await openPage(t, { seed: 5 });
    await startRoam(t, p, { settle: 1 });
    await ex(t, p, "globalThis.__pw.watchSlip(['walk', 'pause']); true");
    for (let k = 0; k < 6; k++) await run(t, p, 10, null, 1 / 60);
    const s = await ex(t, p, 'globalThis.__pw.slipResult()');
    t.note('slip', { ...s, p50: r2(s.p50), p95: r2(s.p95), max: r2(s.max) });
    t.check(s.stances >= 60, `enough stances measured (${s.stances})`);
    t.check(s.p95 <= 1.0, `per-stance page drift p95 ${r2(s.p95)} px (<= 1.0)`, s);
    t.check(s.max <= 1.8, `per-stance page drift max ${r2(s.max)} px (<= 1.8)`, s.worst);
  });

  S('page-blend-slip', 'planted paws through the camera blends: leaving home ("out", t 0 -> 1) and clicked home ("home", t 1 -> 0): per stance p95 <= 1.2 px, max <= 1.8 px', async (t) => {
    // the natural departure from the sit (the rise, the in-place turn to the side, the walk-off) on a small window
    const { p } = await openPage(t, { seed: 6, width: 1024, height: 700, frac: 0.3, det: true });
    // ('walk' too: the departure blend may still run after the brain's 'out' -> 'walk'; the run stops at camera t = 1)
    await ex(t, p, "globalThis.__pw.watchSlip(['out', 'walk'], true); true");
    const o = await run(t, p, 45, "P && P.phase === 'out'");
    t.check(o.hit, "the first page roam leaves home ('out') by itself", { t: o.t });
    const r = await run(t, p, 12, "P && P.phase === 'walk' && P.t >= 0.999");
    t.check(r.hit, "'out' -> 'walk' with camera t = 1 within 12 s", { t: r.t, P: r.P });
    const so = await ex(t, p, 'globalThis.__pw.slipResult()');
    t.note('outSlip', { ...so, p95: r2(so.p95), max: r2(so.max) });
    t.check(so.stances >= 8, `enough 'out' stances measured (${so.stances})`);
    t.check(so.p95 <= 1.2 && so.max <= 1.8, `'out' blend: per-stance drift p95 ${r2(so.p95)} px (<= 1.2), max ${r2(so.max)} px (<= 1.8)`, so.worst);
    await run(t, p, 12);
    const body = await ex(t, p, 'globalThis.__pw.body()');
    await ex(t, p, "globalThis.__pw.watchSlip(['home'], true); true");
    await clickAt(t, p, body.x, body.y);
    const s = await run(t, p, 14, AT_HOME(0.5));
    t.check(s.hit, 'clicked home and sitting', await homeState(t, p));
    const sh = await ex(t, p, 'globalThis.__pw.slipResult()');
    t.note('homeSlip', { ...sh, p95: r2(sh.p95), max: r2(sh.max) });
    t.check(sh.stances >= 8, `enough 'home' stances measured (${sh.stances})`);
    t.check(sh.p95 <= 1.2 && sh.max <= 1.8, `'home' walk + blend: per-stance drift p95 ${r2(sh.p95)} px (<= 1.2), max ${r2(sh.max)} px (<= 1.8)`, sh.worst);
  });

  S('page-click-home', 'click the roaming kitten mid-page (1280 x 800) and in the far top corner (1920 x 1080) -> "page-home" <= 0.4 s, sitting at home (x +-0.5, z 0, yaw +-3, t 0) <= 12 s', async (t) => {
    const { p, b } = await openPage(t, { seed: 3 });
    await startRoam(t, p, { settle: 1 });
    // wait for the top-left third of the box (owner's "mid page"); fall back to anywhere above the bottom band
    let r = await run(t, p, 60, 'P && P.box && P.root[0] < P.box.l + (P.box.r - P.box.l) / 3 && P.root[1] < P.box.t + (P.box.b - P.box.t) / 3');
    t.note('topLeftThird', r.hit);
    if (!r.hit) r = await run(t, p, 30, 'P && P.box && P.root[1] < P.box.t + (P.box.b - P.box.t) * 0.6');
    t.check(r.hit, 'the kitten is up the page (top-left third, else upper 60 % of the box)', r.P && { root: r.P.root, box: r.P.box });
    const homeBefore = await ex(t, p, 'MochiKitten.debug.brain.world.homeX');
    const kpBefore = (await t.settings(b)).kittenPos;
    const body = await ex(t, p, 'globalThis.__pw.body()');
    await snap(t, p, 'before-click');
    const tc = await clickAt(t, p, body.x, body.y);
    const h = await run(t, p, 0.4, "D.brain.label === 'page-home' || (P && P.phase === 'home')");
    t.check(h.hit, `label 'page-home' ${r2(h.t - tc)} s after the click (<= 0.4 s)`, { t: h.t, label: await ex(t, p, 'MochiKitten.debug.brain.label') });
    const s = await run(t, p, 12, AT_HOME(0.5));
    const hs = await homeState(t, p);
    t.note('home', hs); t.note('homeT', r2(s.t - tc));
    t.check(s.hit, `sitting at home ${r2(s.t - tc)} s after the click (<= 12 s): x +-0.5 cm, z 0, yaw +-3 deg, camera t 0`, hs);
    t.check(Math.abs(hs.homeX - homeBefore) < 0.002, 'a click-home does not move the saved home', { before: homeBefore, after: hs.homeX });
    await sleep(1200);
    t.check(JSON.stringify((await t.settings(b)).kittenPos) === JSON.stringify(kpBefore), 'kittenPos not rewritten by the walk home', { before: kpBefore, after: (await t.settings(b)).kittenPos });
    await snap(t, p, 'home');
    // [polish] the far top corner of a large screen (ROAM-DESIGN 1.3: anywhere -> sitting at home <= 12 s): 1920 x 1080,
    // home at 0.6, carried to the top-left corner (a mid-page drop: it lands there and roams on), clicked once it walks
    const C = await openPage(t, { seed: 7, width: 1920, height: 1080, frac: 0.6, det: true });
    await startRoam(t, C.p, { settle: 1 });
    await carryTo(t, C.p, { x: 0.05 * 1920, y: 0.1 * 1080 });
    const w = await run(t, C.p, 20, "P && P.phase === 'walk' && a.state === 'walk' && P.t >= 0.999");
    const pc = await pg(t, C.p);
    t.check(w.hit && pc.lastZone === 'page', "corner: dropped mid-page (zone 'page'), walking again", { t: w.t, zone: pc.lastZone, root: pc.root });
    t.check(pc.box && pc.root[0] < pc.box.l + 0.15 * (pc.box.r - pc.box.l) && pc.root[1] < pc.box.t + 0.15 * (pc.box.b - pc.box.t),
      'corner: the root is in the far top-left corner of the box (<= 15 % from its left and top)', { root: pc.root, box: pc.box });
    const cb = await ex(t, C.p, 'globalThis.__pw.body()');
    if (process.env.PAGE_TRACE) await ex(t, C.p, 'globalThis.__pw.watchSpeed(); true');
    const tc2 = await clickAt(t, C.p, cb.x, cb.y);
    const h2 = await run(t, C.p, 0.4, "D.brain.label === 'page-home' || (P && P.phase === 'home')");
    t.check(h2.hit, `corner: label 'page-home' ${r2(h2.t - tc2)} s after the click (<= 0.4 s)`, { t: h2.t });
    const s2 = await run(t, C.p, 15, AT_HOME(0.5));   // (runs on to 15 s so a miss reports the real time)
    const hs2 = await homeState(t, C.p);
    t.note('cornerHomeT', r2(s2.t - tc2));
    t.note('cornerTrace', await ex(t, C.p, `globalThis.__pw.states.filter((x) => x[1] >= ${tc2} - 0.5).map((x) => x[0] + '@' + (x[1] - ${tc2}).toFixed(2)).join(' ')`));
    if (process.env.PAGE_TRACE) t.note('cornerSpeed', await ex(t, C.p, `globalThis.__pw.speedLog.filter((x, i) => i % 6 === 0).map((x) => (x[0] - ${tc2}).toFixed(2) + ':' + x[1].toFixed(1) + ':' + (MochiKitten.debug.anim.debug.R ? '' : '')).join(' ')`));
    // [fix2] the design's 12 s holds here too (was loosened to 13.5 s by polish-gates): the click now stops, spins round on
    // the spot and sets off at a trot from four paws down (no walk -> trot change-over), dashing at up to 31 cm/s
    t.check(s2.hit && s2.t - tc2 <= 12 + 1e-6, `corner 1920 x 1080: sitting at home ${r2(s2.t - tc2)} s after the click (<= 12 s)`, hs2);
    await snap(t, C.p, 'corner-home');
  });

  S('page-rest-again', 'after click-home, no input: next "out" 180-500 s later; pointer near every 20 s (awake): 180-310 s', async (t) => {
    const { p } = await openPage(t, { seed: 8 });
    const goHome = async () => {
      await startRoam(t, p, { settle: 4 });
      const body = await ex(t, p, 'globalThis.__pw.body()');
      await clickAt(t, p, body.x, body.y);
      const s = await run(t, p, 15, AT_HOME(0.5));
      t.check(s.hit, 'clicked home and sitting', await homeState(t, p));
      await p.mouse.move(4, 4);   // pointer far away
      return s.t;
    };
    // (a) no input at all: it may fall asleep; it leaves 180-500 s after sitting
    const ta = await goHome();
    const a1 = await run(t, p, 520, "P && P.phase === 'out'", 1 / 30);
    t.note('noInput', { sat: ta, out: a1.t, after: r2(a1.t - ta), labels: await ex(t, p, 'globalThis.__pw.labels.slice(-25)') });
    t.check(a1.hit && a1.t - ta >= 180 && a1.t - ta <= 500, `no input: next 'out' ${r2(a1.t - ta)} s after sitting (180-500 s)`, { hit: a1.hit });
    // (b) a pointer move near the kitten every 20 s keeps it awake: 180-310 s
    await run(t, p, 6, "P && P.phase === 'walk'");
    const tb = await goHome();
    let b1 = { hit: false, t: tb };
    for (let k = 0; k < 17 && !b1.hit; k++) {
      const h = await ex(t, p, 'globalThis.__pw.head()');
      await p.mouse.move(Math.max(4, h.x - 90 + (k % 2) * 8), Math.max(4, h.y - 110));   // near, not on the kitten
      b1 = await run(t, p, 20, "P && P.phase === 'out'", 1 / 30);
    }
    t.note('awake', { sat: tb, out: b1.t, after: r2(b1.t - tb), labels: await ex(t, p, 'globalThis.__pw.labels.slice(-25)') });
    t.check(b1.hit && b1.t - tb >= 180 && b1.t - tb <= 310, `kept awake: next 'out' ${r2(b1.t - tb)} s after sitting (180-310 s)`, { hit: b1.hit });
  }, 900000);

  S('page-drop-mid', 'drag from mid-page, drop in the middle third -> lands <= 2 cm from the landing point, "walk" <= 2 s, home unchanged', async (t) => {
    const { p, b } = await openPage(t, { seed: 4 });
    await startRoam(t, p, { settle: 1 });
    await run(t, p, 30, 'P && P.box && P.root[1] < P.box.t + (P.box.b - P.box.t) * 0.7 && P.root[1] > P.box.t + 20');
    const kp0 = (await t.settings(b)).kittenPos;
    const P0 = await pg(t, p);
    // pointer target: the middle of the box (the kitten hangs ~10 cm below the pointer, so aim a bit higher)
    const to = { x: (P0.box.l + P0.box.r) / 2, y: P0.box.t + (P0.box.b - P0.box.t) * 0.42 };
    const c = await carryTo(t, p, to);
    t.check(c.carried === 'carried', 'picked up (anim state carried) before the release', c.carried);
    t.note('release', c.before);
    const L = await pg(t, p), Ld = c.landed;
    t.check(L.lastZone === 'page', "drop zone 'page' (landing point above the bottom band)", { lastZone: L.lastZone, landY: c.before.landY, bandTop: c.before.bandTop });
    const tol = 2 * c.before.ppc;
    t.check(!!Ld, 'landed within 1.6 s of the release', Ld);
    const dx = Ld[1] - c.before.root[0], dy = Ld[2] - c.before.landY;
    t.check(Math.abs(dx) <= tol && Math.abs(dy) <= tol, `landed at the release spot (dx ${r2(dx)} px, dy ${r2(dy)} px; <= 2 cm = ${r2(tol)} px)`, { landed: Ld, release: c.before });
    const walkT = (await ex(t, p, 'globalThis.__pw.phases.slice()')).find((x) => x[0] === 'walk' && x[1] >= c.before.t);
    t.check(walkT && walkT[1] - c.before.t <= 2, `'walk' resumes ${walkT ? r2(walkT[1] - c.before.t) : '-'} s after the release (<= 2 s)`, walkT);
    t.check(Math.abs((await ex(t, p, 'MochiKitten.debug.brain.world.homeX')) - c.before.homeX) < 1e-6, 'home x unchanged by a mid-page drop');
    await sleep(1200);
    t.check(JSON.stringify((await t.settings(b)).kittenPos) === JSON.stringify(kp0), 'saved kittenPos unchanged by a mid-page drop', { before: kp0, after: (await t.settings(b)).kittenPos });
    await run(t, p, 1);
    await snap(t, p, 'after-drop');
  });

  S('page-drop-band', 'drop with the landing point in the bottom band -> today\'s landing, home life, saved home = landing x', async (t) => {
    const { p, b } = await openPage(t, { seed: 6, frac: 0.3 });
    await startRoam(t, p, { settle: 1 });
    await run(t, p, 20, 'P && P.box && P.root[1] < P.box.t + (P.box.b - P.box.t) * 0.6');
    const P0 = await pg(t, p);
    const vp = await ex(t, p, 'globalThis.__pw.vp()');
    const to = { x: Math.min(vp.w - 220, Math.max(220, P0.root[0] + 180)), y: vp.h - 70 };
    const c = await carryTo(t, p, to);
    t.check(c.carried === 'carried', 'picked up before the release', c.carried);
    t.note('release', c.before);
    const land = await run(t, p, 4, "a.state !== 'carried' && a.state !== 'fall' && !(a.debug && a.debug.R && a.debug.R.air)");
    const L = await pg(t, p);
    t.check(L.lastZone === 'home', "drop zone 'home' (landing point in the bottom band)", { lastZone: L.lastZone, landY: c.before.landY, bandTop: c.before.bandTop });
    const s = await run(t, p, 8, "D.brain.behaviour !== 'page' && P && P.t === 0 && a.state === 'sit' && !a.busy");
    const hs = await homeState(t, p);
    t.note('home', hs); t.note('landT', land.t);
    t.check(s.hit && hs.behaviour !== 'page' && hs.P.t === 0 && Math.abs(hs.z || 0) < 1e-6, 'home life after the band drop (behaviour not page, camera t 0, z 0)', hs);
    t.check(Math.abs(hs.homeX - hs.x) <= 0.5, 'saved home = landing x (brain.world.homeX within 0.5 cm of where it sits)', hs);
    await run(t, p, 1);
    await sleep(1500);   // the debounced position save (real time)
    const frac = await ex(t, p, 'MochiKitten.debug.info().home.frac');
    const kp = (await t.settings(b)).kittenPos;
    t.note('kittenPos', { stored: kp, homeFrac: frac });
    t.check(kp && Math.abs(kp.x - frac) < 0.01 && Math.abs(kp.x - 0.3) > 0.01, `saved kittenPos = the new home (${kp && kp.x} vs home frac ${r2(frac)}; was 0.3)`, kp);
    await snap(t, p, 'home-after-band-drop');
  });

  S('page-drop-from-home', 'pick up the sitting kitten at home, drop mid-page -> roams from there', async (t) => {
    const { p } = await openPage(t, { seed: 9 });
    const ph = await pg(t, p);
    t.check(ph.phase == null || ph.phase === '-' || ph.phase === undefined || ph.t === 0, 'at home before the pickup', ph);
    const vp = await ex(t, p, 'globalThis.__pw.vp()');
    const c = await carryTo(t, p, { x: vp.w * 0.45, y: vp.h * 0.35 });
    t.check(c.carried === 'carried', 'picked up from home life', c.carried);
    const w = await run(t, p, 3, "P && P.phase === 'walk'");
    const L = await pg(t, p), Ld = c.landed;
    t.check(L.lastZone === 'page', "drop zone 'page'", L.lastZone);
    const walkT = (await ex(t, p, 'globalThis.__pw.phases.slice()')).find((x) => x[0] === 'walk' && x[1] >= c.before.t);
    t.check(walkT && walkT[1] - c.before.t <= 3, `roams from the drop spot ('walk' ${walkT ? r2(walkT[1] - c.before.t) : '-'} s after the release, <= 3 s)`, L.phase);
    t.check(!!Ld && Math.abs(Ld[2] - c.before.landY) <= 2 * c.before.ppc && Math.abs(Ld[1] - c.before.root[0]) <= 2 * c.before.ppc, 'it landed where it was dropped (root within 2 cm of the landing point)', { landed: Ld, landY: c.before.landY, x: c.before.root[0] });
    await run(t, p, 1.5);
    await snap(t, p, 'roaming-from-drop');
  });

  S('page-switch-off', 'pageWalk false mid-roam (storage, like the popup) -> walks home, sits, no "out" for 10 min sim', async (t) => {
    const { p, b } = await openPage(t, { seed: 12 });
    await startRoam(t, p, { settle: 4 });
    await t.save(b, { pageWalk: false });
    const off = await t.until(async () => { const P = await pg(t, p); return P && P.on === false ? P : null; }, { timeout: 3000, what: 'the page sees pageWalk:false (MK.debug.page().on false)' });
    t.note('off', off.value);
    const s = await run(t, p, 15, AT_HOME(0.5));
    t.check(s.hit, 'walked home and sits (<= 15 s sim)', await homeState(t, p));
    const n = await run(t, p, 600, "P && (P.phase === 'out' || P.phase === 'walk')", 1 / 30);
    t.check(!n.hit, 'no page roam for 10 min sim with the switch off', n);
    t.note('labels', await ex(t, p, 'globalThis.__pw.labels.slice(-15)'));
  }, 600000);

  S('page-click-through', 'page clicks next to the roaming kitten (inside the canvas, outside its silhouette) reach the page; on it they do not', async (t) => {
    const { p } = await openPage(t, { seed: 14 });
    await startRoam(t, p, { settle: 2 });
    // a page click = one whose target is a page element (a click on the kitten targets the <mochi-kitten> host)
    await p.eval(`(() => { window.__pwc = { click: 0, down: 0 }; const page = (e) => !(e.target && e.target.localName === 'mochi-kitten');
      window.__pwc.targets = [];
      document.addEventListener('mousedown', (e) => { window.__pwc.targets.push(['down', e.target && e.target.localName]); if (page(e)) window.__pwc.down++; }, true);
      document.addEventListener('click', (e) => { window.__pwc.targets.push(['click', e.target && e.target.localName]); if (page(e)) window.__pwc.click++; }, true); return true; })()`);
    const spot = await ex(t, p, `(() => { const D = MochiKitten.debug, c = globalThis.__pw.canvas();
      let off = null; for (let y = 8; y < c.h - 8 && !off; y += 6) for (let x = 8; x < c.w - 8; x += 6) {
        if (D.view.hitTest(x, y)) continue; let near = false;
        for (let dy = -14; dy <= 14 && !near; dy += 7) for (let dx = -14; dx <= 14; dx += 7) if (D.view.hitTest(x + dx, y + dy)) { near = true; break; }
        if (!near) { off = { x: c.x + x, y: c.y + y }; break; } }
      return { off, on: globalThis.__pw.body(), canvas: c }; })()`);
    t.note('spots', spot);
    t.check(!!spot.off, 'found a canvas point well outside the silhouette', spot);
    await p.mouse.move(spot.off.x, spot.off.y);
    await run(t, p, 2 / 60);
    await p.mouse.click(spot.off.x, spot.off.y, { delay: 30 });
    await run(t, p, 2 / 60);
    const c1 = await p.eval('({ ...window.__pwc })');
    t.check(c1.click === 1 && c1.down === 1, 'a click inside the canvas rect but off the kitten reaches the page', c1);
    const P1 = await pg(t, p);
    t.check(P1.phase !== 'home', 'and the roaming kitten does not react to it (keeps roaming)', P1.phase);
    const on = await ex(t, p, 'globalThis.__pw.body()');
    await clickAt(t, p, on.x, on.y);
    await run(t, p, 0.3);
    const c2 = await p.eval('({ ...window.__pwc })');
    t.note('targets', c2.targets);
    // the pressed kitten takes the press: no mousedown reaches the page. A trailing 'click' retargeted to <html> (press on the
    // host, release elsewhere after the kitten reacted) is noted, not failed: no page element under the pointer receives it.
    const late = c2.targets.slice(2).filter((x) => x[0] === 'click' && x[1] !== 'mochi-kitten');
    t.note('clickAfterKittenPress', late);
    t.check(c2.down === 1 && late.every((x) => x[1] === 'html'), 'a click on the kitten does not reach a page element (no mousedown; no click on an element)', c2);
    const P2 = await pg(t, p);
    t.check(P2.phase === 'home' || (await ex(t, p, 'MochiKitten.debug.brain.label')) === 'page-home', 'the click on the kitten calls it home', P2.phase);
  });

  S('page-pet', 'stroke the walking kitten -> stops <= 0.6 s, purrs, walks on <= 3 s after the stroke ends', async (t) => {
    const { p } = await openPage(t, { seed: 15 });
    await startRoam(t, p, { settle: 2 });
    await ex(t, p, 'globalThis.__pw.watchSpeed(); true');
    let tPet = null, k = 0;
    const tS = await ex(t, p, 'MochiKitten.debug.clock.t');
    for (; k < 200; k++) {   // stroke the head (no button), 20 ms samples, following the head
      const h = await ex(t, p, 'globalThis.__pw.head()');
      const x = h.x + Math.sin((2 * Math.PI * k * 0.02) / 0.75) * 22, y = h.y + Math.cos(k / 9) * 4;
      await p.mouse.move(x, y);
      const r = await run(t, p, 0.02, null, 0.02);
      if (tPet === null && (/^(pet|purr)$/.test(await ex(t, p, 'MochiKitten.debug.brain.label')) || (r.P && r.P.phase === 'pet'))) { tPet = r.t; }
      if (tPet !== null && r.t - tPet > 2.4) break;
    }
    t.check(tPet !== null, `petting detected while roaming (${tPet === null ? '-' : r2(tPet - tS)} s into the stroke)`, await ex(t, p, 'globalThis.__pw.labels.slice(-10)'));
    const sp = await ex(t, p, `globalThis.__pw.speedLog.filter((x) => x[0] >= ${tPet})`);
    const stopAt = sp.find((x) => x[1] < 0.5);
    t.check(stopAt && stopAt[0] - tPet <= 0.6, `stops (speed < 0.5 cm/s) ${stopAt ? r2(stopAt[0] - tPet) : '-'} s after the pet starts (<= 0.6 s)`, sp.slice(0, 40));
    const labels = await ex(t, p, 'globalThis.__pw.labels.slice()');
    t.check(labels.some((x) => x[0] === 'purr' && x[1] >= tPet - 0.05), 'purrs while petted', labels.slice(-10));
    await snap(t, p, 'petted');
    await p.mouse.move(4, 4);
    const tEnd = await ex(t, p, 'MochiKitten.debug.clock.t');
    const w = await run(t, p, 3, "P && P.phase === 'walk' && Math.abs((a.debug && a.debug.R && a.debug.R.speed) || 0) > 2");
    t.check(w.hit, `walks on ${r2(w.t - tEnd)} s after the stroke ends (<= 3 s)`, w.P && w.P.phase);
  });

  S('page-scroll-resize', 'scrolling does not move the roaming kitten; resize 1280 -> 760 mid-roam: on screen next frame, inside the new box <= 3 s', async (t) => {
    const { p } = await openPage(t, { seed: 16 });
    await startRoam(t, p, { settle: 2 });
    const before = await pg(t, p);
    await p.eval('window.scrollBy(0, 600); window.scrollY');
    await sleep(80);
    const after = (await run(t, p, 1 / 60)).P;
    const d = Math.hypot(after.root[0] - before.root[0], after.root[1] - before.root[1]);
    t.note('scroll', { before: before.root, after: after.root, d: r2(d), scrollY: await p.eval('window.scrollY') });
    t.check(d <= 3, `scrolling 600 px: the root page point moved ${r2(d)} px in that frame (walking only, <= 3)`, { before: before.root, after: after.root });
    t.check(after.phase === 'walk' || after.phase === 'pause', 'still roaming after the scroll', after.phase);
    await run(t, p, 1);
    await p.setViewport({ width: 760, height: 800, dpr: 1 });
    await sleep(150);
    const f1 = await run(t, p, 1 / 60);
    const c1 = await ex(t, p, '({ c: globalThis.__pw.canvas(), vp: globalThis.__pw.vp() })');
    t.note('resize', { canvas: c1, P: f1.P });
    t.check(c1.vp.w === 760, 'viewport is 760 px wide', c1.vp);
    const vis = Math.min(c1.c.x + c1.c.w, c1.vp.w) - Math.max(c1.c.x, 0);
    t.check(vis >= c1.c.w * 0.6 && f1.P.root[0] >= 0 && f1.P.root[0] <= c1.vp.w && f1.P.root[1] >= 0 && f1.P.root[1] <= c1.vp.h, 'the kitten is on screen the frame after the resize', { c: c1.c, root: f1.P.root });
    const inside = await run(t, p, 3, 'P && P.box && P.root[0] >= P.box.l - 0.5 && P.root[0] <= P.box.r + 0.5 && P.root[1] >= P.box.t - 0.5 && P.root[1] <= P.box.b + 0.5');
    t.check(inside.hit, `inside the new box ${r2(inside.t - f1.t)} s after the resize (<= 3 s)`, inside.P && { root: inside.P.root, box: inside.P.box });
    await snap(t, p, 'after-resize');
  });

  S('page-reduced', 'prefers-reduced-motion: no "out" in 10 min sim; turning it on mid-roam -> at home <= 1 s', async (t) => {
    {
      const { p } = await openPage(t, { reduced: true, seed: 17 });
      const P = await pg(t, p);
      t.check(P.on === false, 'page roaming unavailable under reduced motion (page().on false)', P);
      const n = await run(t, p, 600, "P && (P.phase === 'out' || P.phase === 'walk')", 1 / 30);
      t.check(!n.hit, 'no page roam in 10 min sim under reduced motion', n);
      await t.close(); t.browsers.length = 0; t.pages.length = 0;
    }
    const { p } = await openPage(t, { seed: 18 });
    await startRoam(t, p, { settle: 2 });
    await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(150);   // the matchMedia change event
    const tOn = await ex(t, p, 'MochiKitten.debug.clock.t');
    const s = await run(t, p, 1.0, `D.brain.behaviour !== 'page' && P && P.t === 0 && Math.abs(((a.debug && a.debug.R && a.debug.R.z) || 0)) < 1e-6 && Math.abs(a.position.x - D.brain.world.homeX) <= 0.5`);
    t.check(s.hit, `at home ${r2(s.t - tOn)} s after reduced motion turned on (<= 1 s)`, await homeState(t, p));
  }, 600000);

  S('page-hidden', 'tab hidden 30 s -> resumes roaming in place; hidden 3 min -> at home on the first visible frame', async (t) => {
    const { p } = await openPage(t, { seed: 19 });
    await startRoam(t, p, { settle: 2 });
    const has = await ex(t, p, 'typeof MochiKitten.debug.tabReturn === "function"');
    if (!has) t.skip('MK.debug.tabReturn missing');
    const P0 = await pg(t, p);
    await ex(t, p, 'MochiKitten.debug.tabReturn(30000); true');
    const f1 = (await run(t, p, 1 / 60)).P;
    const d = Math.hypot(f1.root[0] - P0.root[0], f1.root[1] - P0.root[1]);
    t.check((f1.phase === 'walk' || f1.phase === 'pause') && d <= 3, `hidden 30 s: still roaming from the same spot (moved ${r2(d)} px)`, { before: P0, after: f1 });
    await run(t, p, 2);
    await ex(t, p, 'MochiKitten.debug.tabReturn(180000); true');
    const f2 = (await run(t, p, 1 / 60)).P;
    const hs = await homeState(t, p);
    t.note('after3min', hs);
    t.check(hs.behaviour !== 'page' && f2.t === 0 && Math.abs(hs.z || 0) < 1e-6 && Math.abs(hs.x - hs.homeX) <= 0.5, 'hidden 3 min: at home on the first visible frame (camera t 0, z 0, at home x)', hs);
  });

  S('page-gpu', 'medium GPU <= 4 ms/frame at camera t = 1 (EXT_disjoint_timer_query; throughput fallback)', async (t) => {
    const { p } = await openPage(t, { seed: 20 });
    const measure = `(async () => { const D = MochiKitten.debug, V = D.view, gl = V.gl, px = new Uint8Array(4);
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
      V.gpuTimer(true); const gpu = [];
      for (let i = 0; i < 160 && gpu.length < 40; i++) { D.clock.step(1 / 60, { render: 'each' }); await frame(); const s = V.stats(); if (s.gpuMs != null && i > 4) gpu.push(s.gpuMs); }
      V.gpuTimer(false);
      let thr = null; if (gl) { for (let i = 0; i < 3; i++) V.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); const t0 = performance.now(); for (let i = 0; i < 30; i++) V.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); thr = (performance.now() - t0) / 30; }
      const s = [...gpu].sort((a, b) => a - b);
      return { median: s.length ? s[s.length >> 1] : null, min: s.length ? s[0] : null, n: s.length, throughput: thr, quality: D.info().quality, camT: globalThis.__pw.pg().t }; })()`;
    const home = await ex(t, p, measure);
    await startRoam(t, p, { settle: 2 });
    const roam = await ex(t, p, measure);
    t.note('gpu', { home, roam });
    t.check(roam.camT >= 0.999, 'measured on the page camera (t = 1)', roam.camT);
    const ms = roam.median != null ? roam.median : roam.throughput;
    t.check(ms != null && ms <= 4, `medium GPU ${r2(ms)} ms/frame at t = 1 (${roam.median != null ? 'timer query median' : 'throughput fallback'}; <= 4 ms; home ${r2(home.median != null ? home.median : home.throughput)})`, roam);
  });

  return { PAGE_KERNEL };
}
