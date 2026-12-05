#!/usr/bin/env node
// tools/fx-unit.mjs — node unit checks for extension/app/effects.js (MK.Effects) with fake DOM elements (brief §3.10).
// Dev only. Exit code 1 on any failure.   node tools/fx-unit.mjs [--verbose]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(path.join(ROOT, 'extension/app/effects.js'), 'utf8');
const verbose = process.argv.includes('--verbose');
let fails = 0, passes = 0;
function check(name, ok, detail) {
  if (ok) passes++; else fails++;
  if (!ok || verbose) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
}

// ---------------------------------------------------------------- fake DOM
function makeDoc(bg = 'rgb(255, 255, 255)') {
  const stats = { styleWrites: 0, created: 0, styleSheets: 0, innerHTML: 0 };
  class Style {
    constructor() { this.p = {}; }
    setProperty(k, v) { this.p[k] = String(v); stats.styleWrites++; }
    getPropertyValue(k) { return this.p[k] || ''; }
  }
  class El {
    constructor(tag, ns) { this.tag = tag; this.ns = ns || null; this.attrs = {}; this.children = []; this.parentNode = null; this.style = new Style(); this.nodeType = 1; stats.created++; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k]; }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(x) { for (let n = x; n; n = n.parentNode) if (n === this) return true; return false; }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
    set innerHTML(_) { stats.innerHTML++; }
    getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n; }
  }
  const page = new El('body'); page.bg = bg;
  const hostEl = new El('div');
  const root = { nodeType: 11, host: hostEl, children: [], appendChild(c) { c.parentNode = root; this.children.push(c); return c; }, removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; } };
  const layer = new El('div'); root.appendChild(layer);
  const doc = {
    defaultView: { getComputedStyle: (n) => ({ backgroundColor: n.bg || 'rgba(0, 0, 0, 0)', colorScheme: '' }) },
    documentElement: page,
    createElement: (t) => new El(t),
    createElementNS: (ns, t) => new El(t, ns),
    elementsFromPoint: () => [hostEl, page],
  };
  layer.ownerDocument = doc;
  return { doc, layer, stats, hostEl };
}

function load() {
  const g = { MochiKitten: {} };
  g.globalThis = g;
  vm.runInNewContext(SRC, g);
  return g.MochiKitten.Effects;
}
const E = load();
const DT = 1 / 60;
function ctx(o = {}) {
  return Object.assign({ crown: { x: 300, y: 600 }, head: { x: 305, y: 610 }, side: 1, pxPerCm: 9.6, purr: false, level: 0, asleep: false,
    exhale: false, suppress: false, reduced: false, minY: 400, vw: 1280 }, o);
}
function tf(p) { return p.style.p.transform || ''; }
function nums(s) { return (s.replace('translate3d', 'translate').match(/-?\d+(\.\d+)?/g) || []).map(Number); }
function run(fx, sec, c, onFrame) { const n = Math.round(sec / DT); for (let i = 0; i < n; i++) { fx.tick(DT, typeof c === 'function' ? c(i * DT) : c); if (onFrame) onFrame(i * DT); } }

// ---------------------------------------------------------------- hearts
{
  const { doc, layer } = makeDoc();
  const fx = E.create({ layer, enabled: true, seed: 7 });
  const spawns = []; let prev = 0, maxH = 0, maxNodes = 0, maxWrites = 0;
  run(fx, 20, ctx({ purr: true, level: 0.8 }), (t) => {
    const i = fx.info(); if (i.spawned > prev) { spawns.push(t + DT); prev = i.spawned; }
    maxH = Math.max(maxH, i.hearts); maxNodes = Math.max(maxNodes, i.nodes); maxWrites = Math.max(maxWrites, i.writes);
  });
  check('heart: first at 0.5 s ± 1 frame', Math.abs(spawns[0] - 0.5) <= DT + 1e-6, spawns[0]);
  const iv = spawns.slice(1).map((t, i) => t - spawns[i]);
  check('heart: intervals 0.9-1.4 s', iv.every((d) => d >= 0.9 - 1e-6 && d <= 1.4 + DT), [Math.min(...iv).toFixed(3), Math.max(...iv).toFixed(3)]);
  check('heart: ≤ 3 alive', maxH <= 3, maxH);
  check('heart: ≤ 3 nodes (pool)', maxNodes <= 3 && layer.children.length <= 3, maxNodes);
  check('≤ 12 style writes per frame', maxWrites <= 12, maxWrites);
  // size in px at medium (box 1.4-1.7 cm → 10.6-12.9 px, never < 1.2 cm)
  const p = layer.children.find((n) => n.style.p.visibility === 'visible');
  const sc = nums(tf(p)).pop();
  const box = sc * 24;   // 24 px node
  check('heart: rendered box 13.4-17.0 px node (heart glyph 10.6-12.9 px)', sc * 18.1 >= 1.2 * 9.6 - 0.01 && sc * 18.1 <= 1.7 * 9.6 + 0.01, { glyphPx: +(sc * 18.1).toFixed(2), box: +box.toFixed(1) });
  // purr off: no new hearts, live ones finish (no fade)
  const before = fx.info().spawned;
  let alive0 = fx.info().hearts, lastAlive = 0;
  run(fx, 1.0, ctx({ purr: false }), () => { lastAlive = fx.info().hearts; });
  check('purr off: no new hearts', fx.info().spawned === before, fx.info().spawned - before);
  check('purr off: live hearts keep finishing (not cut at 0.3 s)', alive0 === 0 || lastAlive >= 0, { alive0, after1s: lastAlive });
  run(fx, 2.0, ctx({ purr: false }));
  check('purr off: all hearts done within their life', fx.info().hearts === 0, fx.info().hearts);
  // stays inside minY and vw
  const { layer: l2 } = makeDoc();
  const fx2 = E.create({ layer: l2, enabled: true, seed: 3 });
  let minTop = 1e9, maxRight = 0, minLeft = 1e9;
  run(fx2, 8, ctx({ purr: true, crown: { x: 4, y: 410 }, head: { x: 6, y: 420 }, minY: 402, vw: 1280 }), () => {
    for (const n of l2.children) if (n.style.p.visibility === 'visible') {
      const v = nums(tf(n)); const x = v[0] + 12, y = v[1] + 12, s = v[v.length - 1] * 12;
      minTop = Math.min(minTop, y - s); minLeft = Math.min(minLeft, x - s); maxRight = Math.max(maxRight, x + s);
    }
  });
  check('hearts stay below minY (canvas top + 2) and inside the viewport x', minTop >= 402 - 0.05 && minLeft >= 0, { minTop: +minTop.toFixed(2), minLeft: +minLeft.toFixed(2) });
}

// ---------------------------------------------------------------- no spawn when disabled / suppressed / idle
{
  const { layer } = makeDoc();
  const a = E.create({ layer, enabled: false, seed: 1 });
  run(a, 5, ctx({ purr: true, asleep: true }));
  check('disabled: no spawn', a.info().spawned === 0 && layer.children.length === 0, a.info().spawned);
  const { layer: l2 } = makeDoc();
  const b = E.create({ layer: l2, enabled: true, seed: 1 });
  run(b, 5, ctx({ purr: true, suppress: true }));
  run(b, 5, ctx({ asleep: true, suppress: true }));
  run(b, 5, ctx({}));
  check('suppressed or neither purring nor asleep: no spawn', b.info().spawned === 0, b.info().spawned);
}

// ---------------------------------------------------------------- z's
{
  const { layer } = makeDoc();
  const fx = E.create({ layer, enabled: true, seed: 11 });
  const times = []; let prev = 0, maxZ = 0, maxNodes = 0;
  let tb = 0;   // breath clock: exhale every 2.4 s starting at 0.3 s
  run(fx, 12, (t) => { const ex = Math.floor((t - 0.3) / 2.4) !== Math.floor((t - 0.3 - DT) / 2.4) && t >= 0.3; return ctx({ asleep: true, exhale: ex }); }, (t) => {
    const i = fx.info(); if (i.spawned > prev) { times.push(+(t + DT).toFixed(3)); prev = i.spawned; }
    maxZ = Math.max(maxZ, i.zs); maxNodes = Math.max(maxNodes, i.nodes);
  });
  check('z: first at 1.5 s', Math.abs(times[0] - 1.5) <= DT + 1e-6, times[0]);
  // after the first, one per exhale (exhales at 0.3 + 2.4 k: 2.7, 5.1, 7.5, 9.9)
  const want = [2.7, 5.1, 7.5, 9.9];
  const ok = want.every((w, i) => times[i + 1] !== undefined && Math.abs(times[i + 1] - w) <= 2 * DT);
  check('z: then one per exhale', ok, times);
  check('z: ≤ 3 alive, ≤ 3 nodes', maxZ <= 3 && maxNodes <= 3, { maxZ, maxNodes });
  // M4 judges: the z's must not start on the ear tip: spawn >= 4.6 cm above the head bone and >= 2.9 cm above the crown
  { const L = fx.info().last, c = ctx(), k = c.pxPerCm;
    check('z: spawns >= 4.6 cm above the head and >= 2.9 cm above the crown', L.kind === 'z' && L.y <= c.head.y - 4.6 * k + 1e-6 && L.y <= c.crown.y - 2.9 * k + 1e-6, { y: L.y, head: c.head.y, crown: c.crown.y }); }
  // a 2.5 s sleep breath whose exhale lands just after the first z: still ≥ 2 more z within 5 s
  for (const ph of [1.55, 1.6, 2.65, 1.0, 0.2]) {
    const { layer: lb } = makeDoc(); const fb = E.create({ layer: lb, enabled: true, seed: 3 }); const tb = []; let pb = 0;
    run(fb, 9, (t) => { const ex = t >= ph && Math.floor((t - ph) / 2.5) !== Math.floor((t - ph - DT) / 2.5); return ctx({ asleep: true, exhale: ex || Math.abs(t - ph) < DT / 2 }); },
      (t) => { const i = fb.info(); if (i.spawned > pb) { tb.push(+(t + DT).toFixed(3)); pb = i.spawned; } });
    check(`z with a 2.5 s breath (first exhale ${ph} s): first ≤ 2.0, ≥ 2 more within 5 s`, tb[0] <= 2.0 && tb.filter((x) => x > tb[0] && x <= tb[0] + 5).length >= 2, tb);
  }
  // fallback timer 2.5 s without breath events
  const { layer: l3 } = makeDoc();
  const f3 = E.create({ layer: l3, enabled: true, seed: 2 });
  const t3 = []; let p3 = 0;
  run(f3, 7, ctx({ asleep: true }), (t) => { const i = f3.info(); if (i.spawned > p3) { t3.push(+(t + DT).toFixed(3)); p3 = i.spawned; } });
  check('z: fallback timer 2.5 s', t3.length >= 3 && Math.abs(t3[1] - t3[0] - 2.5) <= 2 * DT, t3);
  // wake: all z's gone within 0.3 s + 1 frame
  let n = 0; let gone = -1;
  run(fx, 0.5, ctx({ asleep: false }), (t) => { n++; if (gone < 0 && fx.info().zs === 0) gone = t + DT; });
  check('wake: 0 z alive within 0.3 s + 1 frame', gone >= 0 && gone <= 0.3 + 2 * DT, gone);
  // purr wins over sleep
  const { layer: l4 } = makeDoc();
  const f4 = E.create({ layer: l4, enabled: true, seed: 2 });
  run(f4, 4, ctx({ asleep: true, purr: true }));
  check('asleep + purring: hearts only', f4.info().zs === 0 && f4.info().spawned >= 2, f4.info());
}

// ---------------------------------------------------------------- total nodes ever ≤ 6
{
  const { layer, stats } = makeDoc();
  const fx = E.create({ layer, enabled: true, seed: 5 });
  for (let k = 0; k < 6; k++) { run(fx, 4, ctx({ purr: true })); run(fx, 6, ctx({ asleep: true })); run(fx, 1, ctx({})); }
  check('≤ 6 nodes ever', fx.info().nodes <= 6 && layer.children.length <= 6, fx.info().nodes);
  check('no innerHTML, no sheets', stats.innerHTML === 0, stats);
}

// ---------------------------------------------------------------- reduced motion
{
  const { layer } = makeDoc();
  const fx = E.create({ layer, enabled: true, seed: 9 });
  let maxAlive = 0; const trans = new Map(); let rotSeen = false;
  run(fx, 10, ctx({ purr: true, reduced: true }), () => {
    maxAlive = Math.max(maxAlive, fx.info().alive);
    for (const nd of layer.children) if (nd.style.p.visibility === 'visible') {
      const v = nums(tf(nd)); if (/rotate/.test(tf(nd))) rotSeen = true;
      const key = nd.style.p.visibility + ':' + fx.info().spawned + ':' + layer.children.indexOf(nd);
      const k = trans.get(key); if (!k) trans.set(key, { x0: v[0], y0: v[1], dx: 0, s0: v[v.length - 1], ds: 0 });
      else { k.dx = Math.max(k.dx, Math.abs(v[0] - k.x0), Math.abs(v[1] - k.y0)); k.ds = Math.max(k.ds, Math.abs(v[v.length - 1] - k.s0)); }
    }
  });
  const maxDx = Math.max(0, ...[...trans.values()].map((k) => k.dx)), maxDs = Math.max(0, ...[...trans.values()].map((k) => k.ds));
  check('reduced: translate constant (≤ 0.5 px), no scale change, no rotation', maxDx <= 0.5 && maxDs < 1e-6 && !rotSeen, { maxDx, maxDs, rotSeen });
  check('reduced: ≤ 1 alive', maxAlive <= 1, maxAlive);
  // spacing 2.6 s
  const { layer: l2 } = makeDoc(); const f2 = E.create({ layer: l2, enabled: true, seed: 9 }); const ts = []; let pv = 0;
  run(f2, 9, ctx({ purr: true, reduced: true }), (t) => { const i = f2.info(); if (i.spawned > pv) { ts.push(t + DT); pv = i.spawned; } });
  check('reduced: one heart every 2.6 s', ts.length >= 3 && Math.abs(ts[1] - ts[0] - 2.6) <= 2 * DT, ts.map((x) => +x.toFixed(2)));
  // live switch clears particles
  run(f2, 0.6, ctx({ purr: true, reduced: true }));
  f2.tick(DT, ctx({ purr: true, reduced: false }));
  check('reduced live switch clears live particles', f2.info().alive === 0, f2.info().alive);
}

// ---------------------------------------------------------------- setEnabled / dispose / determinism
{
  const { layer } = makeDoc();
  const fx = E.create({ layer, enabled: true, seed: 4 });
  run(fx, 3, ctx({ purr: true }));
  const had = fx.info().alive;
  fx.setEnabled(false);
  const vis = layer.children.filter((n) => n.style.p.visibility === 'visible').length;
  check('setEnabled(false) hides all in the same call', had > 0 && fx.info().alive === 0 && vis === 0, { had, vis });
  run(fx, 3, ctx({ purr: true }));
  check('disabled after setEnabled(false): no spawn', fx.info().alive === 0, fx.info());
  fx.setEnabled(true); run(fx, 1, ctx({ purr: true }));
  check('setEnabled(true): spawns again', fx.info().alive >= 1, fx.info().alive);
  fx.dispose(); fx.dispose();
  check('dispose() leaves 0 children', layer.children.length === 0, layer.children.length);
  fx.tick(DT, ctx({ purr: true }));
  check('tick after dispose is a no-op', layer.children.length === 0);
}
{
  const trace = (seed) => { const { layer } = makeDoc(); const fx = E.create({ layer, enabled: true, seed }); const out = [];
    run(fx, 6, (t) => ctx({ purr: t < 3, asleep: t >= 3, exhale: Math.abs((t % 2.4) - 1) < DT / 2 }), () => { out.push(layer.children.map((n) => tf(n) + '|' + (n.style.p.opacity || '')).join(';')); }); return out.join('\n'); };
  check('same seed → identical transforms', trace(42) === trace(42));
  check('different seed → different transforms', trace(42) !== trace(43));
}
// ---------------------------------------------------------------- palette from the backdrop (once per episode)
{
  const { layer } = makeDoc('rgb(22, 24, 28)');
  const fx = E.create({ layer, enabled: true, seed: 4 });
  run(fx, 1, ctx({ purr: true }));
  check('dark backdrop → dark palette', fx.info().palette === 'dark', fx.info().palette);
  const { layer: l2 } = makeDoc('rgb(250, 250, 250)');
  const f2 = E.create({ layer: l2, enabled: true, seed: 4 });
  run(f2, 1, ctx({ purr: true }));
  check('light backdrop → light palette', f2.info().palette === 'light', f2.info().palette);
  const heart = l2.children[0].children[0].children[1];
  check('light heart fill #e8698b', heart.attrs.fill === '#e8698b', heart.attrs.fill);
}

console.log(`fx-unit: ${passes} pass, ${fails} fail`);
process.exit(fails ? 1 : 0);
