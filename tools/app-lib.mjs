// tools/app-lib.mjs — shared helpers for the app-* tools: launch Chrome with the real extension on a served text page
// (light/dark), set the home spot, wait for the settled home sit; `ext(expr)` evaluates in the extension world.
import { launch, serve } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const args = () => Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));

const page = (bg, fg) => `<!doctype html><html><head><meta charset=utf-8><title>app test page</title><style>body{margin:0;background:${bg};color:${fg};font:16px/1.5 Georgia,serif}main{max-width:720px;margin:40px auto;padding:0 16px}</style></head><body><main><h1>Field notes</h1>${'<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>'.repeat(12)}</main></body></html>`;

export async function openPage({ width = 1280, height = 800, frac = 0.8, dark = false, reduced = false, dpr = 2 } = {}) {
  const server = await serve(ROOT, { routes: { '/light': { body: page('#fafaf7', '#222') }, '/dark': { body: page('#16181c', '#ddd') } } });
  const b = await launch({ extension: path.join(ROOT, 'extension') });
  const ctx = { server, b };
  try {
    for (let i = 0; i < 60; i++) { try { if (await b.extEval('chrome.storage.local.get("settings").then(v=>!!v.settings)', { timeout: 2500 })) break; } catch { b._swSession = null; } await sleep(200); }
    await b.extEval(`chrome.storage.local.set({kittenPos:{x:${frac},facing:0}})`);
    await b.extEval('MochiKitten.settings.save({enabled:true, roam:false, pageWalk:false})');
    const p = await b.newPage(`${server.url}/${dark ? 'dark' : 'light'}`, { width, height, dpr });
    if (reduced) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    ctx.p = p;
    ctx.ext = (e, o) => p.eval(e, { world: 'extension', ...(o || {}) });
    let ok = false;
    for (let i = 0; i < 100 && !ok; i++) { ok = await ctx.ext('!!(globalThis.MochiKitten && MochiKitten.App && MochiKitten.App.current && MochiKitten.debug && MochiKitten.App.current.info().behaviour==="home" && !MochiKitten.App.current.info().anim.busy)').catch(() => false); if (!ok) await sleep(150); }
    if (!ok) throw new Error('kitten did not mount/settle');
    await sleep(500);
    return ctx;
  } catch (e) { await closePage(ctx); throw e; }
}
export async function closePage(ctx) { try { await ctx.b.close(); } catch { /* ignore */ } try { await ctx.server.close(); } catch { /* ignore */ } }

export async function animHash() {
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');
  return createHash('sha1').update(readFileSync(path.join(ROOT, 'extension/kitten/animator.js'))).digest('hex').slice(0, 10);
}

// In-page (extension world) measurement kernel, installed once per page as globalThis.__ms.
// frame(i) → measures every planted contact's page position = canvas left + view.project(contact − root) (I2) and its
// decomposition, the canvas rect and the kitten extents vs the viewport. Stance drift per leg = max distance from the
// touchdown position over the stance.
export const KERNEL = `(() => {
  const MK = MochiKitten, D = MK.debug;
  const ex = {}, C = [];
  const S = globalThis.__ms = {
    reset() { S.anc = [null, null, null, null]; S.cur = [0, 0, 0, 0]; S.ancU = [null, null, null, null]; S.curU = [0, 0, 0, 0];
      S.ancS = [null, null, null, null]; S.curS = [0, 0, 0, 0]; S.stances = []; S.frames = 0; S.canvasOut = 0; S.kittenOut = 0; S.kittenOut1 = 0; S.outAt = []; S.kittenOutPx = 0; S.minMargin = 1e9; S.worst = null; S.maxOff = 0; },
    frame(tag) {
      const a = D.animator, v = D.view, i = MK.App.current.info();
      const x = a.position.x, ppc = i.bounds.pxPerCm, W = i.canvas.width, vw = document.documentElement.clientWidth;
      const io = v.imageOffset ? v.imageOffset : [0, 0];
      const pl = i.placement || { pageX: x * ppc, c: 0 };
      S.frames++;
      if (i.canvas.x < -0.01 || i.canvas.x + W > vw + 0.01) S.canvasOut++;
      if (Math.abs(io[0]) > S.maxOff) S.maxOff = Math.abs(io[0]);
      a.extents(ex);
      const ppx = i.bounds.pxX || ppc, kl = pl.pageX + ex.minX * ppx, kr = pl.pageX + ex.maxX * ppx;
      S.minMargin = Math.min(S.minMargin, kl, vw - kr);
      if (kl < -1 || kr > vw + 1) S.kittenOut1 = (S.kittenOut1 || 0) + 1;   // INTEG M4: > 1 css px out (sub-pixel envelope pokes at a U-turn on the bound excluded)
      if (kl < 0 || kr > vw) { S.kittenOut++; S.kittenOutPx = Math.max(S.kittenOutPx, Math.max(-kl, kr - vw)); if ((S.outAt = S.outAt || []).length < 40) S.outAt.push([S.frames, +kl.toFixed(1), +kr.toFixed(1), vw, +x.toFixed(2), a.state]); }
      a.contacts(C);
      for (let k = 0; k < 4; k++) {
        const c = C[k];
        const ex0 = pl.eye !== undefined && Number.isFinite(pl.eye) ? pl.eye : x;   // the rendered root sits at x - eye (lazy camera)
        const q = v.project([c.x - ex0, c.y, c.z]);
        const px = i.canvas.x + q[0], py = i.canvas.y + q[1];
        const ux = pl.pageX - (x - ex0) * (i.bounds.pxX || ppc) - W / 2 + (q[0] - io[0]), uy = py;           // unsnapped: what a perfect sub-pixel placement shows
        const sx = c.x * ppc, sy = c.y * ppc;                            // pose: stage-space drift at the page scale
        if (c.planted) {
          if (!S.anc[k]) { S.anc[k] = [px, py]; S.ancU[k] = [ux, uy]; S.ancS[k] = [sx, sy]; S.cur[k] = S.curU[k] = S.curS[k] = 0; }
          else {
            const d = Math.hypot(px - S.anc[k][0], py - S.anc[k][1]); if (d > S.cur[k]) S.cur[k] = d;
            const du = Math.hypot(ux - S.ancU[k][0], uy - S.ancU[k][1]); if (du > S.curU[k]) S.curU[k] = du;
            const ds = Math.hypot(sx - S.ancS[k][0], sy - S.ancS[k][1]); if (ds > S.curS[k]) S.curS[k] = ds;
            if (!S.worst || d > S.worst.px) S.worst = { px: +d.toFixed(3), leg: c.leg, tag, state: i.anim.state, f: S.frames };
          }
        } else if (S.anc[k]) { S.stances.push([S.cur[k], S.curU[k], S.curS[k], tag]); S.anc[k] = null; }
      }
    },
    close() { for (let k = 0; k < 4; k++) if (S.anc[k]) { S.stances.push([S.cur[k], S.curU[k], S.curS[k], 'open']); S.anc[k] = null; } },
  };
  S.reset();
  return true;
})()`;

// In-page (extension world) readability kernel for the e2e 'hover-readable' scenario (I5 / readability-thresholds.json):
// page px of joints = canvas left + view.project(boneWorld) (image offset included), relative to the same joint in the
// settled home sit just before the action (life frozen while measuring). __rd.begin(kind) → __rd.frame(info) per frame
// → __rd.ended(info) → __rd.result() (the page-measurable metrics; see app-e2e-m2.mjs judge()).
export const READ_KERNEL = `(() => {
  const MK = MochiKitten, D = MK.debug;
  const BN = ['pelvis', 'chest', 'neck', 'head', 'jaw', 'earL', 'earR', 'eyeL', 'eyeR', 'fingersL', 'fingersR', 'toesL', 'toesR'];
  const LEG = { fingersL: /^(handL|fingersL|forearmL)$/, fingersR: /^(handR|fingersR|forearmR)$/ };
  const C = [];
  const R = globalThis.__rd = { hopsOn: false };
  function page(n, i) { const w = D.view.boneWorld(n); const q = D.view.project(w); return { x: i.canvas.x + q[0], y: i.canvas.y + q[1], w, lx: q[0], ly: q[1] }; }
  function floorY(w, i) { return i.canvas.y + D.view.project([w[0], 0, w[2]])[1]; }
  const TV = [0, 0, 0];
  function tip(n) { const v = D.view; MK.Skeleton.tailWorld(v.skel, v.world, v.skel.index[n], TV); return [TV[0], TV[1], TV[2]]; }
  function snap(i) { const o = {}; for (const n of BN) o[n] = page(n, i); const j = tip('jaw'), h = tip('head'); o.mouth = [0, 1, 2].map((k) => 0.5 * (j[k] + h[k])); return o; }
  // hysteresis peak count, identical to tools/motion-readability.mjs peaks()
  function peaks(arr, prom) { let n = 0, hi = false, mn = Infinity, mx = -Infinity; const at = [];
    for (let i = 0; i < arr.length; i++) { const v = arr[i];
      if (!hi) { if (v < mn) mn = v; if (v > mn + prom) { hi = true; mx = v; n++; at.push(i); } }
      else { if (v > mx) { mx = v; at[at.length - 1] = i; } if (v < mx - prom) { hi = false; mn = v; } } }
    return { n, at }; }
  R.begin = (kind) => {
    if (!R.hopsOn) { R.hopsOn = true; D.animator.on('hop', (e) => { if (!R.on || !e) return; const i = D.info(); if (e.phase === 'up') R.hopUp = { x: i.placement ? i.placement.pageX : i.anim.x * i.bounds.pxPerCm, yaw: Math.abs(i.anim.facing) * 180 / Math.PI }; else if (e.phase === 'land' && R.hopUp) { const x = i.placement ? i.placement.pageX : i.anim.x * i.bounds.pxPerCm; R.hops.push({ lat: Math.abs(x - R.hopUp.x), yaw: R.hopUp.yaw }); R.hopUp = null; } }); }
    R.ls = D.animator.debug && 'lifeScale' in D.animator.debug ? D.animator.debug.lifeScale : null;
    if (R.ls !== null) D.animator.debug.lifeScale = 0;
    D.clock.step(1.2, { render: 'none' });
    const i = D.info();
    R.kind = kind; R.sit = snap(i); R.i0 = i; R.pageX0 = i.placement ? i.placement.pageX : 0;
    // the sit silhouette rows (hitTest scan, 3 px grid) → left/right page x per row
    R.rows = new Map();
    for (let y = 0; y < i.canvas.height; y += 3) { let l = null, r = null;
      for (let x = 0; x < i.canvas.width; x += 3) if (D.view.hitTest(x, y)) { if (l === null) l = x; r = x; }
      if (l !== null) R.rows.set(y, [i.canvas.x + l, i.canvas.x + r]); }
    R.f = []; R.hops = []; R.hopUp = null; R.on = true; R.started = false; R.tEnd = null; R.busySeen = false; R.tIdle = null;
    R.t0 = D.clock.t;
    D.request('hover', { kind });
  };
  R.frame = (i) => {
    if (!R.on) return;
    if (i.hover.action) R.started = true;
    if (R.started && !i.hover.action && R.tEnd === null) R.tEnd = D.clock.t;
    if (i.anim.busy) R.busySeen = true; else if (R.busySeen && R.tIdle === null) R.tIdle = D.clock.t;   // the animator's own end (lab durS)
    const s = snap(i); D.animator.contacts(C);
    const air = C.length === 4 && C.every((c) => !c.planted && c.y > 0.8);
    const vis = {};
    for (const n of ['fingersL', 'fingersR']) { const h = D.view.hitTest(s[n].lx, s[n].ly); vis[n] = !!(h && LEG[n].test(h.bone)); s[n].fy = floorY(s[n].w, i); }
    const row = (y) => { let best = null, bd = 1e9; for (const [ry, v] of R.rows) { const d = Math.abs(ry + i.canvas.y - y); if (d < bd) { bd = d; best = v; } } return bd <= 4 ? best : null; };
    let out = 0;
    for (const n of ['fingersL', 'fingersR']) { const rw = row(s[n].y); out = Math.max(out, rw ? Math.max(rw[0] - s[n].x, s[n].x - rw[1], 0) : 0); }
    R.f.push({ t: D.clock.t - R.t0, s, air, vis, out, y: i.anim.y !== undefined ? i.anim.y : (D.animator.position.y || 0), px: i.placement ? i.placement.pageX : 0 });
  };
  R.ended = (i) => R.started && R.tEnd !== null && !i.anim.busy && D.clock.t - R.tEnd > 0.3;
  R.result = () => {
    R.on = false;
    if (R.ls !== null) D.animator.debug.lifeScale = R.ls;
    const F = R.f, S0 = R.sit, ppc = R.i0.bounds.pxPerCm, dt = 1 / 60;
    const runs = (pred) => { let best = 0, cur = 0; for (const f of F) { if (pred(f)) { cur += dt; if (cur > best) best = cur; } else cur = 0; } return best; };
    const excursions = (vals, th) => { const ex = []; let on = false, st = 0; vals.forEach((v, k) => { if (!on && v > th) { on = true; st = k; } else if (on && v <= th) { on = false; ex.push((k - st) * dt); } }); if (on) ex.push((vals.length - st) * dt); return ex; };
    const m = {};
    m.dur = (R.tEnd !== null ? R.tEnd - R.t0 : F.length * dt);
    m.durAnim = R.tIdle !== null ? R.tIdle - R.t0 : m.dur;   // request -> animator not busy (motion-readability durS)
    m.rootRisePx = Math.max(0, ...F.map((f) => Math.max(f.y * ppc, f.air ? Math.min(...['fingersL', 'fingersR'].map((n) => f.s[n].fy - f.s[n].y)) : 0)));
    m.allAirS = runs((f) => f.air);
    const lats = R.hops.map((h) => h.lat).sort((a, b) => a - b), yaws = R.hops.map((h) => h.yaw).sort((a, b) => a - b);
    m.hops = R.hops.length; m.hopLatMedPx = lats.length ? lats[Math.floor(lats.length / 2)] : 0; m.hopYawDeg = yaws.length ? yaws[Math.floor(yaws.length / 2)] : 0;
    m.forePawHeightPx = Math.max(0, ...F.map((f) => Math.max(f.s.fingersL.fy - f.s.fingersL.y, f.s.fingersR.fy - f.s.fingersR.y)));
    m.pawOutsidePx = Math.max(0, ...F.map((f) => f.out));
    const liftOf = (f, n) => f.s[n].fy - f.s[n].y;
    const fn = Math.max(...F.map((f) => liftOf(f, 'fingersL'))) >= Math.max(...F.map((f) => liftOf(f, 'fingersR'))) ? 'fingersL' : 'fingersR';
    const ex = F.map((f) => Math.hypot(f.s[fn].x - S0[fn].x, f.s[fn].y - S0[fn].y));
    const pk = peaks(ex, 1.5 * ppc);
    m.strikes = pk.n;
    m.strikeOutS = pk.at.map((i) => { let j = i; while (j > 0 && ex[j - 1] > ex[i] - 3) j--; while (j > 0 && ex[j - 1] < ex[j] - 0.5) j--; const lo = ex[j], hi = ex[i]; let b = i; while (b > j && ex[b - 1] >= lo + 0.9 * (hi - lo)) b--; let a = b; while (a > j && ex[a - 1] >= lo + 0.15 * (hi - lo)) a--; return +((b - a + 1) / 60).toFixed(3); });
    const lifted = F.filter((f) => Math.max(f.s.fingersL.fy - f.s.fingersL.y, f.s.fingersR.fy - f.s.fingersR.y) > ppc);
    m.vis = lifted.length ? lifted.filter((f) => (f.s.fingersL.fy - f.s.fingersL.y > ppc && f.vis.fingersL) || (f.s.fingersR.fy - f.s.fingersR.y > ppc && f.vis.fingersR)).length / lifted.length : 0;
    const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // groom (lab definitions): mouth = midway between the chin tip and the nose tip; the active paw = the higher fore paw
    const pm = F.map((f) => d3(f.s[fn].w, f.s.mouth));
    m.pawToMouthCm = pm.length ? Math.min(...pm) : 99;
    const lk = peaks(pm.map((v) => (v < 1.5 ? -v : -1.5)), 0.25);
    m.licks = lk.n; m.lickHz = lk.at.length > 1 ? (lk.at.length - 1) / ((lk.at[lk.at.length - 1] - lk.at[0]) / 60) : 0;
    const pastEye = F.map((f) => { const ey = Math.min(f.s.eyeL.y, f.s.eyeR.y); return Math.max(ey - f.s.fingersL.y, ey - f.s.fingersR.y); });
    m.pastEyePx = Math.max(0, ...pastEye); m.wipes = excursions(pastEye, 10).length;
    const chestDrop = F.map((f) => f.s.neck.y - S0.neck.y);   // front of the thorax (neck joint), as in the lab
    m.chestDropPx = Math.max(0, ...chestDrop);
    m.rumpAboveChestCm = Math.max(-99, ...F.map((f) => f.s.pelvis.w[1] - f.s.chest.w[1]));
    m.forePawForwardPx = Math.max(0, ...F.map((f) => Math.max(Math.abs(f.s.fingersL.x - S0.fingersL.x), Math.abs(f.s.fingersR.x - S0.fingersR.x))));
    m.holdS = m.chestDropPx >= 10 ? runs((f) => f.s.neck.y - S0.neck.y >= 0.85 * m.chestDropPx) : 0;
    const liftL = F.map((f) => S0.fingersL.y - f.s.fingersL.y), liftR = F.map((f) => S0.fingersR.y - f.s.fingersR.y);
    m.forePawLiftPx = Math.max(0, ...liftL, ...liftR);
    m.lifts = peaks(liftL, 0.5 * ppc).n + peaks(liftR, 0.5 * ppc).n;   // lifts / presses: lab peaks (prominence 0.5 cm)
    const cy = F.map((f) => f.s.chest.y); m.chestBobPx = cy.length ? Math.max(...cy) - Math.min(...cy) : 0;
    const ang = (s) => Math.atan2(s.earR.y - s.earL.y, s.earR.x - s.earL.x) * 180 / Math.PI;
    const a0 = ang(S0); m.headRollDeg = Math.max(0, ...F.map((f) => { let d = Math.abs(ang(f.s) - a0); if (d > 180) d = 360 - d; return d; }));
    m.earMovePx = Math.max(0, ...F.map((f) => Math.max(Math.hypot(f.s.earL.x - S0.earL.x, f.s.earL.y - S0.earL.y), Math.hypot(f.s.earR.x - S0.earR.x, f.s.earR.y - S0.earR.y))));
    m.headDipPx = Math.max(0, ...F.map((f) => f.s.head.y - S0.head.y));
    const px = F.map((f) => f.s.pelvis.x); m.rumpSwayPx = px.length ? Math.max(...px) - Math.min(...px) : 0;
    m.rootTravelPx = Math.max(0, ...F.map((f) => Math.abs(f.px - R.pageX0)));
    m.pawsUpPx = Math.max(0, ...F.map((f) => Math.max(...['fingersL', 'fingersR', 'toesL', 'toesR'].map((n) => f.s.chest.y - f.s[n].y))));
    for (const k in m) if (typeof m[k] === 'number') m[k] = Math.round(m[k] * 1000) / 1000;
    m.frames = F.length;
    return m;
  };
  return true;
})()`;
