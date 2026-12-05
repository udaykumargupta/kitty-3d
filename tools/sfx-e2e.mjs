#!/usr/bin/env node
// tools/sfx-e2e.mjs — sound + effects e2e scenarios (SFX, brief §3.9 / §3.10 / §4.9 / §6.2; the ONLY definitions of
// these scenarios), registered into tools/e2e.mjs through registerM3() (tools/app-e2e-m3.mjs). Each scenario declares
// its `needs` (pending rule, brief §4) and reports `pending` while a need is unmet. Long runs use the App's manual
// clock (MK.debug.clock); the sound lifecycle runs on the real clock (Web Audio has its own).
//
//   node tools/sfx-e2e.mjs [--only=sound-off,fx-hearts] [--keep] [--headful]
//     = node tools/e2e.mjs --mode=full --only=<the SFX scenario ids>
import { spawnSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SFX_IDS = ['sound-no-autoplay', 'sound-off', 'sound-hidden', 'fx-hearts', 'sleep-z', 'effects-off', 'effects-reduced', 'effects-palette', 'strict-csp-fx'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// minimal PNG decoder (8-bit RGB/RGBA, non-interlaced: what Chrome screenshots produce) → { w, h, px(x, y) → [r, g, b] }
function decodePng(buf) {
  let o = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; } else if (type === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat)), out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0, b = y ? out[dst - stride + x] : 0, c = x >= bpp && y ? out[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[dst + x] = v & 255;
    }
  }
  return { w, h, px: (x, y) => { const i = y * stride + x * bpp; return [out[i], out[i + 1], out[i + 2]]; } };
}
// rose = the heart fill (#e8698b / #f2849f) over a light or dark backdrop, at partial opacity
const isRose = ([r, g, b]) => r > 150 && r - g > 55 && r - b > 30 && b > g - 10;

// ---------------------------------------------------------------- page-side snippets (extension world)
const SND = 'MochiKitten.debug.sound && MochiKitten.debug.sound.debug ? MochiKitten.debug.sound.debug() : null';
const FX_NODES = `(() => { const L = MochiKitten.debug.overlay.fx; if (!L) return [];
  return [...L.children].filter((n) => n.style.visibility === 'visible' && +n.style.opacity > 0.02).map((n) => {
    const r = n.getBoundingClientRect(), svg = n.firstChild;
    return { kind: svg && svg.children.length > 2 ? 'heart' : 'z', x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height,
      top: r.y, tf: n.style.transform, op: +n.style.opacity };
  }); })()`;

export function registerSfx({ scenario, kittenReady, ARGS, needs }) {
  void ARGS;
  const SND_NEED = { features: ['sound'] }, FX_NEED = { features: ['effects'] };

  async function setup(t, settings, need, { route = '/page', before } = {}) {
    const b = await t.browser();
    await t.save(b, { enabled: false, roam: false, ...settings });
    const p = await t.page(b, route);
    if (before) await before(b, p);
    await t.save(b, { enabled: true });
    const info = await kittenReady(t, p);
    await needs(t, p, need);
    return { b, p, info };
  }
  // petting on: the pet pack / detector path is APP-INPUT's and APP-BRAIN's; here the animator is driven directly
  // (brief §3.10: "anim.setPetting(0.8) via MK.debug"), re-applied before every manual frame.
  const PET_STEP = (sec, level = 0.8, render = 'none') => `(() => { const D = MochiKitten.debug, n = Math.max(1, Math.round(${sec} * 60));
    for (let i = 0; i < n; i++) { D.anim.setPetting(${level}); D.clock.step(1 / 60, { render: i === n - 1 ? 'each' : '${render}' }); } return true; })()`;
  const ST = `(() => { const D = MochiKitten.debug; return { state: D.anim.state, fx: D.effects && D.effects.info ? D.effects.info() : null, snd: ${SND} }; })()`;
  const clickHead = async (t, p) => { const i = await t.info(p); await p.mouse.move(i.head.x, i.head.y, { steps: 4, delay: 16 }); await p.mouse.click(i.head.x, i.head.y); return i; };

  // ---------------------------------------------------------------- sound
  scenario('sound-no-autoplay', 'No AudioContext before a user activation; none at all with sound off (strict variant)', ['full'], async (t) => {
    const { b, p, info } = await setup(t, { sound: true }, SND_NEED, {
      before: async (b, p) => {
        // wrap the constructor in the extension world (and the main world) BEFORE the heavy scripts are injected
        const wrap = `(() => { const AC = globalThis.AudioContext; globalThis.__acN = 0;
          globalThis.AudioContext = function (...a) { globalThis.__acN++; return new AC(...a); };
          globalThis.AudioContext.prototype = AC.prototype; return typeof MochiKitten.App; })()`;
        t.note('appBeforeWrap', await t.ext(p, wrap));
        await p.eval(wrap.replace('return typeof MochiKitten.App;', 'return true;'));
      },
    });
    // hover (synthetic), a real CDP pointer stroke over the head (pointer moves are not user activations), then purr
    await t.ext(p, 'MochiKitten.debug.hover(); true');
    for (let i = 0; i < 6; i++) { await p.mouse.move(info.head.x - 30, info.head.y - 5, { steps: 6, delay: 16 }); await p.mouse.move(info.head.x + 30, info.head.y - 5, { steps: 6, delay: 16 }); }
    await t.ext(p, 'MochiKitten.debug.clock.manual(true); true');
    let sawPurr = false;
    for (let s = 0; s < 30; s += 2) {
      await t.ext(p, PET_STEP(2), { timeout: 20000 });
      const st = await t.ext(p, ST);
      if (st.state === 'purr' || (st.snd && st.snd.purrWant)) sawPurr = true;
    }
    await t.ext(p, 'MochiKitten.debug.clock.manual(false); true');
    await sleep(1500);
    const d = await t.ext(p, SND), acExt = await t.ext(p, 'globalThis.__acN'), acMain = await p.eval('globalThis.__acN');
    const act = await p.eval('navigator.userActivation.hasBeenActive');
    t.note('sound', { created: d.created, contextsCreated: d.contextsCreated, purrWant: d.purrWant, dropped: d.dropped });
    t.check(sawPurr, 'the purr was requested (state purr or sound.purr(true) asked)', { sawPurr });
    t.check(act === false, 'no user activation happened (hover and pointer moves only)', act);
    t.check(acExt === 0 && acMain === 0, '0 AudioContext constructions (extension and main world)', { acExt, acMain });
    t.check(d.created === false && d.contextsCreated === 0, 'sound.debug(): nothing created', d);
    // strict variant: sound off, then a real press on the kitten → still no context at all
    await t.save(b, { sound: false });
    await t.until(async () => (await t.ext(p, SND)).enabled === false, { timeout: 2000, what: 'sound off reached the App' });
    await clickHead(t, p);
    await sleep(800);
    const d2 = await t.ext(p, SND), ac2 = await t.ext(p, 'globalThis.__acN');
    t.check((await p.eval('navigator.userActivation.hasBeenActive')) === true, 'the click was a user activation');
    t.check(ac2 === 0 && d2.contextsCreated === 0, 'sound off: a press on the kitten still creates no AudioContext', { ac2, created: d2.contextsCreated });
  });

  scenario('sound-off', 'Sound switch off: context closed within 0.1 s, no calls play, back on after a click', ['full'], async (t) => {
    const { b, p } = await setup(t, { sound: false }, SND_NEED);
    await clickHead(t, p); await sleep(600);
    let d = await t.ext(p, SND);
    t.check(d.created === false && d.calls.length === 0, 'sound:false → click → created === false, no calls', { created: d.created, calls: d.calls.length });
    await t.save(b, { sound: true });
    await t.until(async () => (await t.ext(p, SND)).enabled === true, { timeout: 2000, what: 'sound on reached the App' });
    await sleep(10500);   // let the click's wander finish so the next press lands on a sitting kitten
    await clickHead(t, p);
    await t.until(async () => { const x = await t.ext(p, SND); return x.created && x.state === 'running'; }, { timeout: 400, what: 'click → context created and running' });
    // purr (animator driven) then switch off mid-purr
    await t.ext(p, `(() => { globalThis.__petIv = setInterval(() => MochiKitten.debug.anim.setPetting(0.8), 30); return true; })()`);
    await t.until(async () => (await t.ext(p, SND)).purring === true, { timeout: 3000, what: 'purring' });
    // measured in the page: time from sound.enabled flipping to contextsClosed incrementing
    await t.ext(p, `(() => { const s = MochiKitten.debug.sound; globalThis.__offT = null; globalThis.__flipT = null; const t0 = performance.now();
      const iv = setInterval(() => { const d = s.debug(); if (!d.enabled && globalThis.__flipT == null) globalThis.__flipT = performance.now();
        if (d.contextsClosed >= 1) { globalThis.__offT = performance.now() - (globalThis.__flipT == null ? t0 : globalThis.__flipT); clearInterval(iv); } }, 2); return true; })()`);
    const t0 = Date.now();
    await t.save(b, { sound: false });
    await t.until(async () => (await t.ext(p, 'globalThis.__offT')) != null, { timeout: 1500, what: 'contextsClosed === 1 after sound off' });
    const offMs = await t.ext(p, 'globalThis.__offT');
    t.note('closeMs', { afterEnabledFlip: +offMs.toFixed(1), afterSaveUpperBound: Date.now() - t0 });
    d = await t.ext(p, SND);
    t.check(d.contextsClosed === 1 && offMs <= 100, `sound off mid-purr: closed ${offMs.toFixed(1)} ms after setEnabled(false) (≤ 100)`, { closed: d.contextsClosed, offMs });
    t.check(d.state === 'none' && !d.purring && d.nodesLive === 0, 'no context, purr stopped, nodesLive 0', { state: d.state, purring: d.purring, nodes: d.nodesLive });
    const calls0 = d.calls.length;
    await t.ext(p, 'clearInterval(globalThis.__petIv); MochiKitten.debug.anim.setPetting(0); true');
    await sleep(1500);
    await clickHead(t, p);
    await sleep(600);
    d = await t.ext(p, SND);
    t.check(d.calls.length === calls0 && d.contextsCreated === 1, 'off: a click plays nothing and creates nothing', { calls: d.calls.length - calls0, created: d.contextsCreated });
    await t.save(b, { sound: true });
    await t.until(async () => (await t.ext(p, SND)).enabled === true, { timeout: 2000, what: 'sound back on' });
    await sleep(10500);
    await clickHead(t, p);
    await t.until(async () => { const x = await t.ext(p, SND); return x.contextsCreated === 2 && x.state === 'running'; }, { timeout: 500, what: 'back on: a click makes a new running context' });
    t.note('calls', (await t.ext(p, SND)).calls);
  });

  scenario('sound-hidden', 'Tab hidden: sound suspended; visible again: resumed (no burst of queued sounds)', ['full'], async (t) => {
    const { b, p } = await setup(t, { sound: true }, SND_NEED);
    await clickHead(t, p);
    await t.until(async () => (await t.ext(p, SND)).state === 'running', { timeout: 500, what: 'unlocked by the click' });
    await sleep(10500);
    await t.ext(p, `(() => { globalThis.__petIv = setInterval(() => MochiKitten.debug.anim.setPetting(0.8), 30); return true; })()`);
    await t.until(async () => (await t.ext(p, SND)).purring === true, { timeout: 3000, what: 'purring' });
    const before = await t.ext(p, SND);
    // hide the tab: headless keeps every tab 'visible' on a tab switch; with another tab in front, a lifecycle freeze → active round trip leaves
    // the page running with visibilityState 'hidden' (and fires visibilitychange), Page.bringToFront shows it again
    const other = await t.page(b, '/strict');
    await other.send('Page.bringToFront');
    await b.conn.send('Target.activateTarget', { targetId: other.targetId });
    await sleep(300);
    await p.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    await p.send('Page.setWebLifecycleState', { state: 'frozen' });
    await p.send('Page.setWebLifecycleState', { state: 'active' });
    let vis = 'visible';
    const r0 = Date.now();
    while (Date.now() - r0 < 1500 && (vis = await p.eval('document.visibilityState')) !== 'hidden') await sleep(50);
    t.check(vis === 'hidden', 'the kitten tab is hidden', vis);
    const h = await t.until(async () => { const x = await t.ext(p, SND); return x.state === 'suspended' && !x.purring ? x : null; }, { timeout: 1000, what: 'hidden → context suspended, purr stopped' });
    t.check(h.value.purrWant === true, 'the purr is still wanted (resumes when visible)', h.value.purrWant);
    await sleep(1500);
    await p.send('Page.bringToFront');
    await t.until(async () => (await p.eval('document.visibilityState')) === 'visible', { timeout: 2000, what: 'visible again' });
    const v = await t.until(async () => { const x = await t.ext(p, SND); return x.state === 'running' && x.purring ? x : null; }, { timeout: 1500, what: 'visible → resumed, purring again' });
    t.check(v.value.calls.length === before.calls.length, 'no burst of queued calls on return', { before: before.calls.length, after: v.value.calls.length });
    await t.ext(p, 'clearInterval(globalThis.__petIv); true');
  });

  // ---------------------------------------------------------------- effects
  async function heartsUp(t, p, sec = 2.2) {
    await t.ext(p, 'MochiKitten.debug.clock.manual(true); true');
    await t.ext(p, PET_STEP(sec), { timeout: 20000 });
    return t.ext(p, ST);
  }

  scenario('fx-hearts', 'Stroking → purr → hearts rise from the crown, capped, inside the viewport, click-through', ['full'], async (t) => {
    const { p, info } = await setup(t, { effects: true, sound: false }, FX_NEED);
    const st = await heartsUp(t, p, 2.0);
    t.note('state', st.state);
    const samples = [];
    for (let i = 0; i < 25; i++) {
      await t.ext(p, PET_STEP(0.2), { timeout: 20000 });
      const nodes = await t.ext(p, FX_NODES), fx = await t.ext(p, 'MochiKitten.debug.effects.info()'), inf = await t.info(p);
      samples.push({ nodes, fx, canvasTop: inf.canvas.y, head: inf.head });
    }
    const hearts = samples.flatMap((s) => s.nodes.filter((n) => n.kind === 'heart').map((n) => ({ ...n, canvasTop: s.canvasTop, headY: s.head.y })));
    t.note('hearts', { seen: hearts.length, maxAlive: Math.max(...samples.map((s) => s.fx.hearts)), nodes: Math.max(...samples.map((s) => s.fx.nodes)), spawned: samples[samples.length - 1].fx.spawned });
    t.check(hearts.length > 0, 'hearts appear while purring');
    t.check(samples.every((s) => s.fx.hearts <= 3 && s.fx.nodes <= 6), '≤ 3 hearts alive, ≤ 6 nodes');
    t.check(hearts.every((h) => h.y + h.h / 2 < h.headY), 'every heart is above the head', hearts.slice(0, 3).map((h) => [Math.round(h.y), Math.round(h.headY)]));
    t.check(hearts.every((h) => h.top >= h.canvasTop + 1), 'hearts stay at or below the canvas top', hearts.map((h) => +(h.top - h.canvasTop).toFixed(1)).slice(0, 8));
    const vw = await p.eval('innerWidth');
    t.check(hearts.every((h) => h.x - h.w / 2 >= 0 && h.x + h.w / 2 <= vw), 'hearts inside the viewport x');
    const px = hearts.map((h) => Math.min(h.w, h.h));
    t.note('heartBoxPx', [Math.min(...px), Math.max(...px)]);
    // click-through: elementFromPoint at a live heart is the page, and a click there reaches the page's strip
    const nodes = await t.ext(p, FX_NODES); const h = nodes.find((n) => n.kind === 'heart');
    t.check(!!h, 'a live heart to probe');
    const el = await p.eval(`(() => { const e = document.elementFromPoint(${h.x}, ${h.y}); return e ? e.tagName.toLowerCase() + '#' + e.id : null; })()`);
    t.check(el && el !== 'mochi-kitten#', 'elementFromPoint at a heart is not the host', el);
    const n0 = await p.eval('window.__stripClicks.length');
    await p.mouse.click(h.x, h.y);
    await sleep(150);
    t.check((await p.eval('window.__stripClicks.length')) === n0 + 1, 'a click on a heart reaches the page (strip counter)');
    await t.shot(p, 'hearts', { clip: { x: Math.max(0, info.head.x - 120), y: Math.max(0, info.canvas.y), width: 240, height: 200 } });
  });

  scenario('sleep-z', "Asleep: first z ≤ 2.0 s after 'sleep', ≥ 2 more within 5 s, none while loaf/drowsy/lie, gone ≤ 0.35 s after wake", ['full'], async (t) => {
    const { p, info } = await setup(t, { effects: true, sound: false }, { kinds: ['sleep', 'wake'], features: ['effects'] });
    // through the brain when it runs the sleep behaviour (else its idle timeline would pre-empt a bare animator
    // request), straight to the animator otherwise
    const BRAIN_SLEEP = `(() => { const f = MochiKitten.debug.brain && MochiKitten.debug.brain.info ? MochiKitten.debug.brain.info().features : null;
      return Array.isArray(f) ? f.includes('brain-sleep') || f.includes('sleep') : !!(f && (f['brain-sleep'] || f.sleep)); })()`;
    const viaBrain = await t.ext(p, BRAIN_SLEEP);
    t.note('viaBrain', viaBrain);
    await t.ext(p, `(() => { const D = MochiKitten.debug; D.clock.manual(true);
      if (${viaBrain}) D.brain.request('sleep', { skipLoaf: true }); else D.request('sleep', { skipLoaf: true }); return true; })()`);
    // 0.05 s samples until 7.5 s after 'sleep' (≤ 45 s): state, z's alive, spawned
    const rec = await t.ext(p, `(() => { const D = MochiKitten.debug, out = []; let sleepAt = -1;
      for (let i = 0; i < 900; i++) { D.clock.step(0.05, { render: 'none' }); const f = D.effects.info(), s = D.anim.state, tt = +(i * 0.05 + 0.05).toFixed(2);
        out.push([tt, s, f.zs, f.spawned]);
        if (s === 'sleep' && sleepAt < 0) sleepAt = tt;
        if (sleepAt >= 0 && tt > sleepAt + 7.5) break; }
      return { out, sleepAt }; })()`, { timeout: 60000 });
    const pre = rec.out.filter((r) => rec.sleepAt < 0 || r[0] < rec.sleepAt);
    const sleepRows = rec.out.filter((r) => rec.sleepAt >= 0 && r[0] >= rec.sleepAt);
    t.note('preStates', [...new Set(pre.map((r) => r[1]))]);
    t.check(rec.sleepAt >= 0, "the kitten reached 'sleep'", rec.sleepAt);
    t.check(pre.every((r) => r[3] === 0), 'no z during loaf / drowsy / lie', pre.filter((r) => r[3] > 0).slice(0, 3));
    const spawnTimes = []; let prev = 0; for (const r of sleepRows) if (r[3] > prev) { spawnTimes.push(+(r[0] - rec.sleepAt).toFixed(2)); prev = r[3]; }
    t.note('zTimes', spawnTimes);
    t.check(spawnTimes.length > 0 && spawnTimes[0] <= 2.0, `first z ${spawnTimes[0]} s after 'sleep' (≤ 2.0)`);
    t.check(spawnTimes.filter((x) => x > spawnTimes[0] && x <= spawnTimes[0] + 5.0).length >= 2, '≥ 2 more z within 5 s', spawnTimes);
    t.check(sleepRows.every((r) => r[2] <= 3), '≤ 3 z alive');
    await t.ext(p, 'MochiKitten.debug.clock.step(0.1, { render: "each" }); true');
    const i2 = await t.info(p);
    await t.shot(p, 'sleep-z', { clip: { x: Math.max(0, i2.head.x - 140), y: Math.max(0, i2.head.y - 170), width: 280, height: 220 } });
    void info;
    const w = await t.ext(p, `(() => { const D = MochiKitten.debug; const z0 = D.effects.info().zs; if (${viaBrain}) D.brain.request('wake', { mode: 'full' }); else D.request('wake', { mode: 'full' }); let gone = -1;
      for (let i = 1; i <= 40; i++) { D.clock.step(1 / 60, { render: 'none' }); if (D.effects.info().zs === 0) { gone = +(i / 60).toFixed(3); break; } } return { z0, gone, state: D.anim.state }; })()`);
    t.note('wake', w);
    t.check(w.gone >= 0 && w.gone <= 0.35, `wake → 0 z alive within ${w.gone} s (≤ 0.35)`, w);
  });

  scenario('effects-off', 'Effects switch off: no nodes, the live ones fade, nothing spawns', ['full'], async (t) => {
    const { b, p } = await setup(t, { effects: true, sound: false }, FX_NEED);
    const st = await heartsUp(t, p, 2.2);
    t.check(st.fx.hearts >= 1, 'hearts alive before the switch', st.fx);
    await t.save(b, { effects: false });
    await t.until(async () => (await t.ext(p, 'MochiKitten.debug.effects.info()')).enabled === false, { timeout: 2000, what: 'effects off reached the App' });
    const now = await t.ext(p, 'MochiKitten.debug.effects.info()');
    const vis = await t.ext(p, FX_NODES);
    t.check(now.alive === 0 && vis.length === 0, 'effects off: every particle hidden at once', { alive: now.alive, visible: vis.length });
    await t.ext(p, PET_STEP(4), { timeout: 20000 });
    const after = await t.ext(p, 'MochiKitten.debug.effects.info()');
    t.check(after.spawned === now.spawned && after.alive === 0, 'nothing spawns while off (4 s of purring)', { spawned: after.spawned - now.spawned });
  });

  scenario('effects-reduced', 'prefers-reduced-motion: calm effects (fewer, no travel / sway), still readable', ['full'], async (t) => {
    const { p } = await setup(t, { effects: true, sound: false }, FX_NEED, {
      before: async (b, p) => { await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); },
    });
    t.check(await p.eval('matchMedia("(prefers-reduced-motion: reduce)").matches'), 'reduced motion emulated');
    await t.ext(p, 'MochiKitten.debug.clock.manual(true); true');
    const tracks = new Map(); let maxAlive = 0, rot = false, seen = 0;
    for (let i = 0; i < 70; i++) {
      await t.ext(p, PET_STEP(0.1), { timeout: 20000 });
      const nodes = await t.ext(p, FX_NODES), fx = await t.ext(p, 'MochiKitten.debug.effects.info()');
      maxAlive = Math.max(maxAlive, fx.alive);
      for (const n of nodes) {
        seen++; if (/rotate/.test(n.tf)) rot = true;
        const key = `${n.kind}:${fx.spawned}`, k = tracks.get(key);
        if (!k) tracks.set(key, { x: n.x, y: n.y, w: n.w, dx: 0 }); else k.dx = Math.max(k.dx, Math.abs(n.x - k.x), Math.abs(n.y - k.y), Math.abs(n.w - k.w));
      }
    }
    const dx = Math.max(0, ...[...tracks.values()].map((k) => k.dx));
    t.note('reduced', { particles: tracks.size, maxAlive, dx, rot, seen });
    t.check(seen > 0 && tracks.size >= 1, 'hearts still shown');
    t.check(maxAlive <= 1, '≤ 1 alive', maxAlive);
    t.check(dx <= 0.5 && !rot, 'no travel, scale or rotation (≤ 0.5 px)', { dx, rot });
  });

  scenario('effects-palette', 'Light / dark page: the palette follows the page, contrast recorded', ['full'], async (t) => {
    const { p } = await setup(t, { effects: true, sound: false }, FX_NEED);
    const st = await heartsUp(t, p, 1.0);
    t.check(st.fx.palette === 'light', 'light page → light palette', st.fx.palette);
    // end the episode, darken the page (dark=1), start a new one
    await t.ext(p, `(() => { const D = MochiKitten.debug; for (let i = 0; i < 240; i++) { D.anim.setPetting(0); D.clock.step(1 / 60, { render: 'none' }); } return D.effects.info(); })()`);
    await p.eval(`(() => { document.body.style.background = '#16181c'; document.body.style.color = '#ddd'; const s = document.getElementById('strip'); if (s) s.style.background = '#16181c'; return true; })()`);
    const st2 = await heartsUp(t, p, 1.0);
    t.check(st2.fx.palette === 'dark', 'dark page → dark palette', st2.fx.palette);
    // contrast of the glyph colours against the two backdrops (WCAG ratio, recorded)
    const L = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const ratio = (a, b) => { const x = L(a), y = L(b); return +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2); };
    t.note('contrast', { heartLight: ratio('#e8698b', '#ffffff'), zLight: ratio('#6f7f99', '#ffffff'), heartDark: ratio('#f2849f', '#16181c'), zDark: ratio('#b9c5d9', '#16181c') });
    await t.ext(p, PET_STEP(0.6), { timeout: 20000 });
    const inf = await t.info(p);
    await t.shot(p, 'dark-hearts', { clip: { x: Math.max(0, inf.head.x - 120), y: Math.max(0, inf.canvas.y), width: 240, height: 200 } });
  });

  scenario('strict-csp-fx', 'Strict-CSP page: effects render (no inline-style or style-src failures)', ['full'], async (t) => {
    const { p } = await setup(t, { effects: true, sound: false }, FX_NEED, { route: '/strict' });
    await t.ext(p, 'MochiKitten.debug.clock.manual(true); true');
    await t.ext(p, PET_STEP(1.1), { timeout: 20000 });   // a heart ~0.6 s old: fully visible
    const nodes = await t.ext(p, FX_NODES);
    const h = nodes.find((n) => n.kind === 'heart');
    t.check(!!h, 'a heart is alive on the strict-CSP page', nodes.length);
    const crown = await t.ext(p, `(() => { const v = MochiKitten.debug.view, o = MochiKitten.debug.overlay; const a = v.boneWorld('earL'), b = v.boneWorld('earR'); if (!a || !b) return null;
      const q = v.project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]); return { x: o.left + q[0], y: o.top + q[1] }; })()`);
    t.note('heart', { x: h.x, y: h.y, w: h.w, crown });
    if (crown) t.check(h.y < crown.y, 'the heart is above the crown', { heartY: h.y, crownY: crown.y });
    const clip = { x: Math.round(h.x - 20), y: Math.round(h.y - 20), width: 40, height: 40 };
    const buf = await t.shot(p, 'heart-crop', { clip });
    const img = decodePng(buf); let rose = 0;
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if (isRose(img.px(x, y))) rose++;
    const scale = (img.w / 40) * (img.h / 40);
    t.note('rosePx', { raw: rose, css: +(rose / scale).toFixed(1), img: [img.w, img.h] });
    t.check(rose / scale >= 40, `≥ 40 rose pixels in the 40 × 40 css crop (${(rose / scale).toFixed(0)})`);
    const csp = p.console.filter((m) => /Content Security Policy|Refused to/i.test(m.text));
    t.check(csp.length === 0, '0 CSP console messages', csp.slice(0, 3));
  });
}

// direct run: delegate to the e2e runner with the SFX ids
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rest = process.argv.slice(2).filter((a) => !a.startsWith('--only=') && !a.startsWith('--mode='));
  const only = (process.argv.find((a) => a.startsWith('--only=')) || `--only=${SFX_IDS.join(',')}`).slice(7);
  const e2e = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e.mjs');
  const r = spawnSync(process.execPath, [e2e, '--mode=full', `--only=${only}`, ...rest], { stdio: 'inherit' });
  process.exit(r.status == null ? 1 : r.status);
}
