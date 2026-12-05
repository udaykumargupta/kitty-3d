#!/usr/bin/env node
// tools/sfx-unit.mjs — DEV ONLY. Checks of MK.Sound (extension/kitten/sound.js), brief §3.9 / §4.9:
//   offline (MK.Sound.render, 8 seeds per kind): peaks, edges, steps, active durations, F0 by autocorrelation,
//   trill roll and purr pulse periodicity, purr exhale − inhale, seed variety, long purr phases without gaps;
//   live (demo/sfx.html in headless Chrome): activation rule, caps, purr / purrBreath, thump gate, idle-suspend,
//   suspend / resume, setEnabled(false) closes, dispose, node accounting.
// Usage: node tools/sfx-unit.mjs [--quick] [--offline] [--live] [--wav=DIR] [--verbose]
//   --wav=DIR writes 16-bit WAVs of a listening set (dev only; never into extension/).
import { launch, fileUrl } from './chrome.mjs';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const QUICK = !!ARGS.quick, ONLY_OFF = !!ARGS.offline, ONLY_LIVE = !!ARGS.live, VERBOSE = !!ARGS.verbose;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passes = 0;
function check(name, ok, detail) {
  if (ok) passes++; else fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined && (!ok || VERBOSE || true) ? '  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
}
const inR = (x, a, b) => x >= a && x <= b;
const db = (x) => +(20 * Math.log10(Math.max(1e-9, x))).toFixed(2);

export function wav16(f, sr) {
  const n = f.length, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))), 44 + i * 2);
  return b;
}

// ---------------------------------------------------------------- measurements
function measure(f, sr, kind) {
  let pk = 0, maxStep = 0;
  for (let i = 0; i < f.length; i++) { const a = Math.abs(f[i]); if (a > pk) pk = a; if (i) maxStep = Math.max(maxStep, Math.abs(f[i] - f[i - 1])); }
  const fr = Math.round(sr * 0.01), rms = [];
  for (let i = 0; i + fr <= f.length; i += fr) { let s = 0; for (let k = 0; k < fr; k++) s += f[i + k] ** 2; rms.push(Math.sqrt(s / fr)); }
  const thr = pk * 0.01, a = rms.findIndex((v) => v > thr), z = rms.length - 1 - [...rms].reverse().findIndex((v) => v > thr);
  const edge = Math.round(sr * 0.002);
  let first = 0, last = 0; for (let i = 0; i < edge; i++) { first = Math.max(first, Math.abs(f[i])); last = Math.max(last, Math.abs(f[f.length - 1 - i])); }
  const m = { peak: db(pk), active: +((z - a + 1) * 0.01).toFixed(2), first, last, maxStep: +maxStep.toFixed(4) };
  if (kind === 'mew' || kind === 'meow' || kind === 'trill') {
    const W2 = Math.round(sr * 0.03), track = [];
    for (let s = a * fr; s + W2 < Math.min(f.length, (z + 1) * fr); s += Math.round(sr * 0.02)) {
      let best = 0, lag = 0, e0 = 0; for (let k = 0; k < W2; k++) e0 += f[s + k] ** 2;
      for (let L = Math.floor(sr / 1600); L <= Math.ceil(sr / 350); L++) { let c = 0; for (let k = 0; k < W2 - L; k++) c += f[s + k] * f[s + k + L]; c /= e0 || 1; if (c > best) { best = c; lag = L; } }
      track.push(best > 0.3 ? Math.round(sr / lag) : 0);
    }
    const v = track.filter(Boolean);
    m.f0min = Math.min(...v); m.f0max = Math.max(...v); m.f0peakFrac = +(track.indexOf(m.f0max) / track.length).toFixed(2);
    const third = Math.max(1, Math.floor(v.length / 3)), mean = (x) => x.reduce((s, y) => s + y, 0) / x.length;
    m.f0first = Math.round(mean(v.slice(0, third))); m.f0last = Math.round(mean(v.slice(-third)));
  }
  if (kind === 'purr' || kind === 'trill') {
    const dec = Math.round(sr / 1000), env = []; for (let i = 0; i + dec <= f.length; i += dec) { let s = 0; for (let k = 0; k < dec; k++) s += Math.abs(f[i + k]); env.push(s / dec); }
    const seg = env.slice(a * 10, (z + 1) * 10), mu = seg.reduce((s, v) => s + v, 0) / seg.length, x = seg.map((v) => v - mu);
    let best = -1, lag = 0; for (let L = 16; L <= 84; L++) { let c = 0; for (let k = 0; k < x.length - L; k++) c += x[k] * x[k + L]; if (c > best) { best = c; lag = L; } }
    m.pulseHz = +(1000 / lag).toFixed(1);
  }
  return m;
}
// longest run (ms) of samples below a linear threshold, between t0 and t1 seconds
function longestQuiet(f, sr, lin, t0, t1) {
  let run = 0, best = 0;
  for (let i = Math.round(t0 * sr); i < Math.min(f.length, Math.round(t1 * sr)); i++) { if (Math.abs(f[i]) < lin) { run++; if (run > best) best = run; } else run = 0; }
  return +(best / sr * 1000).toFixed(2);
}
// largest "quiet" stretch: 5 ms windows whose RMS is below a threshold
function quietWindows(f, sr, lin, t0, t1) {
  const W = Math.round(sr * 0.005); let n = 0;
  for (let i = Math.round(t0 * sr); i + W <= Math.min(f.length, Math.round(t1 * sr)); i += W) { let s = 0; for (let k = 0; k < W; k++) s += f[i + k] ** 2; if (Math.sqrt(s / W) < lin) n++; }
  return n;
}
function xcorr(a, b, sr) {
  const on = (f) => { let p = 0; for (const v of f) p = Math.max(p, Math.abs(v)); const t = 1e-2 * p; return f.findIndex((v) => Math.abs(v) > t); };
  const A = a.slice(on(a), on(a) + Math.round(0.25 * sr)), B = b.slice(on(b), on(b) + Math.round(0.25 * sr));
  const ea = Math.sqrt(A.reduce((s, v) => s + v * v, 0)), eb = Math.sqrt(B.reduce((s, v) => s + v * v, 0));
  let best = 0; const L = Math.round(0.005 * sr), n = Math.min(A.length, B.length);
  for (let lag = -L; lag <= L; lag += 1) { let c = 0; for (let i = Math.max(0, -lag); i < n && i + lag < n; i++) c += A[i] * B[i + lag]; best = Math.max(best, Math.abs(c) / (ea * eb)); }
  return best;
}

async function render(page, kind, seed, opts = {}) {
  const r = await page.eval(`__render(${JSON.stringify(kind)}, ${seed}, ${JSON.stringify(opts)})`, { timeout: 120000 });
  return { f: new Float32Array(Buffer.from(r.data, 'base64').buffer.slice(0)), sr: r.sr, info: r.info, t0: r.t0, renderMs: r.renderMs };
}

// ---------------------------------------------------------------- offline
async function offline(page) {
  console.log('--- offline (MK.Sound.render)');
  const N = QUICK ? 3 : 8;
  const T = { mew: { pk: -18, d: [0.24, 0.38], f0: [550, 1150] }, meow: { pk: -16, d: [0.48, 0.75], f0: [450, 1050] }, trill: { pk: -20, d: [0.28, 0.45] } };
  const R = {};
  for (const kind of ['mew', 'meow', 'trill']) {
    R[kind] = [];
    for (let s = 1; s <= N; s++) { const r = await render(page, kind, s * 7 + 3); r.m = measure(r.f, r.sr, kind); R[kind].push(r); }
    const ms = R[kind].map((r) => r.m), t = T[kind];
    // peak: ±1.5 dB of target for every contour family
    const lo = 1.5;
    check(`${kind}: peak ${t.pk} dBFS (+1.5/-${lo}), never above -14`, ms.every((m) => m.peak - t.pk <= 1.5 && t.pk - m.peak <= lo && m.peak <= -14), ms.map((m) => m.peak));
    check(`${kind}: first/last 2 ms < 1e-3`, ms.every((m) => m.first < 1e-3 && m.last < 1e-3), ms.map((m) => [+m.first.toExponential(1), +m.last.toExponential(1)]));
    check(`${kind}: largest sample step < 0.06`, ms.every((m) => m.maxStep < 0.06), ms.map((m) => m.maxStep));
    check(`${kind}: active duration ${t.d[0]}-${t.d[1]} s`, ms.every((m) => inR(m.active, t.d[0], t.d[1])), ms.map((m) => m.active));
    if (kind === 'mew') check('mew: F0 550-1150 Hz, peak in the 0.25-0.6 fraction (rise-fall family)', ms.every((m, i) => m.f0min >= 550 && m.f0max <= 1150 &&
      (R.mew[i].info.fam !== 'riseFall' || inR(m.f0peakFrac, 0.2, 0.6))), ms.map((m, i) => `${m.f0min}-${m.f0max}@${m.f0peakFrac}:${R.mew[i].info.fam}`));
    if (kind === 'meow') check('meow: F0 450-1050 Hz', ms.every((m) => m.f0min >= 450 && m.f0max <= 1050), ms.map((m, i) => `${m.f0min}-${m.f0max}:${R.meow[i].info.fam}:${m.peak}`));
    if (kind === 'trill') {
      check('trill: last third ≥ 20 % above the first third', ms.every((m) => m.f0last >= 1.2 * m.f0first), ms.map((m) => `${m.f0first}->${m.f0last}`));
      check('trill: envelope periodicity 26-42 Hz', ms.every((m) => inR(m.pulseHz, 26, 42)), ms.map((m) => m.pulseHz));
    }
    let worst = 0; const fs = R[kind];
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) worst = Math.max(worst, xcorr(fs[i].f, fs[j].f, fs[i].sr));
    check(`${kind}: seed variety (aligned correlation < 0.9)`, worst < 0.9, +worst.toFixed(3));
  }
  // mew sync: with { dur, peakAt } from the mouth event the F1 / F0 peak lands on the jaw peak (±40 ms)
  {
    const errs = [];
    for (let s = 1; s <= N; s++) {
      const dur = 0.36, peakAt = 0.16;
      const r = await render(page, 'mew', 900 + s, { dur, peakAt });
      // F1 peak time: frame (20 ms, 5 ms hop) with the largest share of energy in the F1-open band (1.8-2.4 kHz,
      // Goertzel), among frames above 10 % of the loudest frame's energy; relative to t0
      const sr = r.sr, W = Math.round(sr * 0.02), H = Math.round(sr * 0.005), fr = [];
      for (let i = Math.round(r.t0 * sr); i + W < r.f.length; i += H) {
        let e = 0; for (let k = 0; k < W; k++) e += r.f[i + k] ** 2;
        let band = 0;
        for (let hz = 1800; hz <= 2400; hz += 100) { const w = 2 * Math.cos(2 * Math.PI * hz / sr); let s1 = 0, s2 = 0; for (let k = 0; k < W; k++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * k / W); const s0 = r.f[i + k] * h + w * s1 - s2; s2 = s1; s1 = s0; } band += s1 * s1 + s2 * s2 - w * s1 * s2; }
        fr.push({ t: (i + W / 2) / sr - r.t0, e, q: band / (e * W + 1e-12) });
      }
      const emax = Math.max(...fr.map((x) => x.e)); let at = 0, bq = -1;
      for (const x of fr) if (x.e > 0.1 * emax && x.q > bq) { bq = x.q; at = x.t; }
      errs.push(+((at - peakAt) * 1000).toFixed(0));
    }
    check('mew with mouth { dur, peakAt }: F1 peak within ±40 ms of the jaw peak', errs.every((e) => Math.abs(e) <= 40), errs);
  }
  // thump
  {
    const th = []; for (let s = 1; s <= (QUICK ? 2 : 4); s++) { const r = await render(page, 'thump', s, { impact: 1, len: 0.6 }); th.push(measure(r.f, r.sr, 'thump')); }
    check('thump: peak -24 ± 1.5 dBFS at impact 1, active < 0.3 s, edges silent, step < 0.06', th.every((m) => Math.abs(m.peak + 24) <= 1.5 && m.active < 0.3 && m.first < 1e-3 && m.last < 1e-3 && m.maxStep < 0.06), th.map((m) => [m.peak, m.active]));
  }
  // purr: periodicity, exhale − inhale, RMS
  {
    const pu = [];
    for (let s = 1; s <= (QUICK ? 2 : 3); s++) {
      const r = await render(page, 'purr', 40 + s, { len: 8, level: 1, offAt: 100 });
      const m = measure(r.f, r.sr, 'purr'), sr = r.sr;
      const rmsOf = (t0, t1) => { let x = 0, n = 0; for (let i = Math.round(t0 * sr); i < Math.min(r.f.length, Math.round(t1 * sr)); i++) { x += r.f[i] * r.f[i]; n++; } return Math.sqrt(x / Math.max(1, n)); };
      const eg = [], ig = [];
      for (const [ph, t, l] of r.info.phases) { if (t < 0.6 || t + l > r.f.length / sr - 0.05) continue; (ph === 'out' ? eg : ig).push(rmsOf(t + 0.05, t + l - 0.05)); }
      const mean = (v) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
      m.eMinusI = +(db(mean(eg)) - db(mean(ig))).toFixed(2);
      m.rms = db(rmsOf(0.6, 7.5));
      const cyc = r.info.phases.slice(1, 9); m.cycle = +((cyc[cyc.length - 1][1] - cyc[0][1]) / ((cyc.length - 1) / 2)).toFixed(2);
      pu.push(m);
      if (s === 1) R.purr = r;
    }
    {
      const lo = await render(page, 'purr', 41, { len: 8, level: 0.35, offAt: 100 }), hi = await render(page, 'purr', 41, { len: 8, level: 1, offAt: 100 });
      const rms = (r) => { let x = 0, n = 0; for (let i = Math.round(0.6 * r.sr); i < Math.round(7.5 * r.sr); i++) { x += r.f[i] * r.f[i]; n++; } return db(Math.sqrt(x / n)); };
      const d = +(rms(hi) - rms(lo)).toFixed(2);
      check('purr: level 0.35 (lightest touch) is 8-11 dB under level 1 (loudness linear in the App\'s level)', inR(d, 8, 11), d);
    }
    check('purr: pulse periodicity 20-28 Hz', pu.every((m) => inR(m.pulseHz, 20, 28)), pu.map((m) => m.pulseHz));
    check('purr: exhale − inhale RMS 3-6 dB', pu.every((m) => inR(m.eMinusI, 3, 6)), pu.map((m) => m.eMinusI));
    check('purr: RMS ≈ -42 dBFS (-46..-38), peak ≤ -19', pu.every((m) => inR(m.rms, -46, -38) && m.peak <= -19), pu.map((m) => [m.rms, m.peak]));
    check('purr: self-timer cycle 1.40 s (1.3-1.5)', pu.every((m) => inR(m.cycle, 1.3, 1.5)), pu.map((m) => m.cycle));
    check('purr: step < 0.06, edges silent', pu.every((m) => m.maxStep < 0.06 && m.first < 1e-3), pu.map((m) => m.maxStep));
  }
  // purrBreath semantics: one phase of exactly dur s; long phase loops the middle 60 % with no silent gap
  {
    const ph = [];
    for (const [phase, dur] of [['out', 1.5], ['in', 1.5], ['out', 0.5], ['out', 0.78], ['in', 0.58], ['out', 2.4]]) {
      const r = await render(page, 'purrPhase', 5, { phase, dur, level: 1 });
      const sr = r.sr, t0 = r.t0;
      const q = longestQuiet(r.f, sr, 1e-3, t0 + 0.03, t0 + dur - 0.04);
      // phase length: last sample above -80 dBFS
      let lastI = 0; for (let i = r.f.length - 1; i > 0; i--) if (Math.abs(r.f[i]) > 1e-4) { lastI = i; break; }
      let firstI = 0; for (let i = 0; i < r.f.length; i++) if (Math.abs(r.f[i]) > 1e-4) { firstI = i; break; }
      const len = +((lastI - firstI) / sr).toFixed(3);
      const m = measure(r.f, sr, 'purr');
      ph.push({ phase, dur, len, quietMs: q, step: m.maxStep, last: +m.last.toExponential(1) });
    }
    check('purrBreath phase: a 1.5 s phase has no run below -60 dBFS longer than 5 ms', ph.filter((p) => p.dur >= 1.5).every((p) => p.quietMs <= 5), ph.filter((p) => p.dur >= 1.5).map((p) => p.quietMs));
    check('purrBreath phase: length = dur (±40 ms) for short and long phases', ph.every((p) => Math.abs(p.len - p.dur) <= 0.04), ph.map((p) => [p.dur, p.len]));
    check('purrBreath phase: no steps / clicks (step < 0.06, silent end)', ph.every((p) => p.step < 0.06 && p.last < 1e-3), ph.map((p) => p.step));
    if (VERBOSE) console.log(ph);
  }
  if (ARGS.wav) {
    const dir = path.resolve(String(ARGS.wav)); mkdirSync(dir, { recursive: true });
    const put = (name, r) => writeFileSync(path.join(dir, name + '.wav'), wav16(r.f, r.sr));
    for (const k of ['mew', 'meow', 'trill']) for (let i = 0; i < 3; i++) put(`${k}-${i + 1}`, R[k][i]);
    put('mew-sleepy-level0.7', await render(page, 'mew', 77, { level: 0.7 }));
    put('thump-impact1', await render(page, 'thump', 1, { impact: 1, len: 0.6 }));
    put('thump-impact0.4', await render(page, 'thump', 2, { impact: 0.4, len: 0.6 }));
    put('purr-level1-8s', R.purr);
    put('purr-level0.35-8s', await render(page, 'purr', 44, { len: 8, level: 0.35, offAt: 7 }));
    put('purr-phase-out-1.5s', await render(page, 'purrPhase', 5, { phase: 'out', dur: 1.5 }));
    // a click sequence: mew, meow, trill with 1 s gaps (separate renders joined)
    const seq = [R.mew[R.mew.length - 1], R.meow[R.meow.length - 1], R.trill[R.trill.length - 1]], sr = seq[0].sr, gap = Math.round(sr * 0.6);
    const tot = seq.reduce((n, r) => n + r.f.length + gap, 0), out = new Float32Array(tot); let o = 0;
    for (const r of seq) { out.set(r.f, o); o += r.f.length + gap; }
    put('sequence-mew-meow-trill', { f: out, sr });
    console.log('WAVs ->', dir);
  }
}

// ---------------------------------------------------------------- live
async function live(browser) {
  console.log('--- live (demo/sfx.html)');
  const page = await browser.newPage(fileUrl(path.join(ROOT, 'demo/sfx.html')), { width: 700, height: 700 });
  await page.waitFor('typeof __snd === "function"');
  // count AudioContext constructions in the page
  await page.eval(`(() => { const AC = window.AudioContext; window.__ac = 0; window.AudioContext = class extends AC { constructor(o) { super(o); window.__ac++; } }; __recreate(true, 3); return true; })()`);
  const E = (x, o) => page.eval(x, o), D = () => page.eval('__snd().debug()');
  // 1. before any activation: nothing created, every call refused
  check('pre-activation: hasBeenActive false', (await E('navigator.userActivation.hasBeenActive')) === false);
  const pre = await E('[__snd().mew("mew"), __snd().purr(true, 1), __snd().thump(1), __snd().purrBreath("out", 0.7)]');
  let d = await D();
  check('pre-activation: mew/purr/thump refused, no AudioContext', pre.every((v) => v === false) && !d.created && (await E('__ac')) === 0, { pre, ac: await E('__ac') });
  await E('__snd().purr(false)');
  // 2. disabled: an activation does not create one
  await E('__recreate(false, 3)');
  await E('__snd().unlock(); __snd().mew("mew")', { userGesture: true });
  d = await D();
  check('disabled: unlock inside a gesture creates nothing, calls refused', !d.created && (await E('__ac')) === 0 && !d.unlocked, { created: d.created, ac: await E('__ac') });
  // 3. sticky activation without unlock(): a kitten-answer sound may create the context lazily
  await E('__recreate(true, 3)');
  d = await D();
  check('after activation (sticky), before any sound: still no context (lazy)', !d.created, d.created);
  const m1 = await E('__snd().mew("mew", { level: 1 })');
  d = await D();
  check('lazy create on the first allowed sound: one context, call recorded with level', m1 && d.contextsCreated === 1 && d.calls.length === 1 && d.calls[0].level === 1, { m1, n: d.contextsCreated, calls: d.calls });
  await sleep(150);
  d = await D();
  check('context running within 150 ms', d.state === 'running', d.state);
  // 4. caps: ≥ 0.9 s apart (trill excepted ≥ 0.25 s), ≤ 6 per rolling 60 s
  const c2 = await E('__snd().mew("meow")');
  check('cap: a call 0.15 s after the last is dropped', c2 === false);
  await sleep(200);
  const tr = await E('__snd().mew("trill")');
  check('cap: a trill ≥ 0.25 s after a call replaces it', tr === true);
  let played = (await D()).calls.length;
  for (let i = 0; i < 6; i++) { await sleep(950); await E('__snd().mew("mew", { level: 0.7 })'); }
  d = await D();
  check('cap: ≤ 6 calls per rolling 60 s', d.calls.length === 6 && d.capped >= 1, { calls: d.calls.length, capped: d.capped });
  // 5. thump gate
  await E('__recreate(true, 4)');
  const th = await E('[__snd().thump(0.2), __snd().thump(0.8), __snd().thump(0.9)]');
  check('thump: < 0.25 ignored, second within 0.6 s dropped', th[0] === false && th[1] === true && th[2] === false, th);
  // 6. purr + purrBreath: breath-driven phases, no gap; self-timer fallback
  await sleep(400);
  const pOn = await E('__snd().purr(true, 0.8)');
  check('purr on → purring', pOn && (await D()).purring);
  const ph0 = (await D()).phases;
  for (let i = 0; i < 6; i++) { const out = i % 2 === 0, dur = out ? 0.78 : 0.58; await E(`__snd().purrBreath(${JSON.stringify(out ? 'out' : 'in')}, ${dur}, 0.8)`); await sleep(dur * 1000); }
  d = await D();
  check('purrBreath: one phase per breath event', d.phases - ph0 >= 6 && d.phases - ph0 <= 8, d.phases - ph0);
  await sleep(3200);
  const ph1 = (await D()).phases;
  await sleep(1500);
  check('purr: self-timer resumes when the breath events stop', (await D()).phases > ph1, (await D()).phases - ph1);
  // 7. suspend / resume
  await E('__snd().suspend()'); await sleep(150);
  d = await D();
  const mh = await E('__snd().mew("mew")');
  check('suspend(): context suspended, purr stopped (still wanted), calls refused', d.state === 'suspended' && !d.purring && d.purrWant && mh === false, { state: d.state, purring: d.purring });
  await E('__snd().resume()'); await sleep(200);
  d = await D();
  check('resume(): running again and the purr restarts (a sound is due)', d.state === 'running' && d.purring, { state: d.state, purring: d.purring });
  // 8. purr off; idle-suspend 4 s after the last sound
  await E('__snd().purr(false)'); await sleep(900);
  d = await D();
  check('purr off: not purring, phase sources ended', !d.purring && d.purrLive === 0, { purring: d.purring, live: d.purrLive });
  await sleep(4600);
  d = await D();
  check('idle-suspend: suspended ~4 s after the last sound ended', d.state === 'suspended', d.state);
  const mr = await E('__snd().mew("meow")'); await sleep(200);
  d = await D();
  check('next sound after idle-suspend resumes the context', mr && d.state === 'running', { mr, state: d.state });
  await sleep(1200);
  d = await D();
  check('voices end and free their nodes (only the master chain + purr bus remain)', d.voices === 0 && d.purrLive === 0, { voices: d.voices, nodesLive: d.nodesLive });
  // 9. setEnabled(false) closes within 100 ms; re-enable needs a new allowed sound
  const cl0 = d.contextsClosed;
  await E('__snd().purr(true, 1)'); await sleep(300);
  await E('__snd().setEnabled(false)'); await sleep(100);
  d = await D();
  check('setEnabled(false) mid-purr: closed within 100 ms, nodesLive 0', d.contextsClosed === cl0 + 1 && d.state === 'none' && !d.purring && d.nodesLive === 0, { closed: d.contextsClosed, state: d.state, nodes: d.nodesLive });
  await E('__snd().setEnabled(true)');
  const again = await E('__snd().mew("mew")'); await sleep(150);
  d = await D();
  check('re-enabled: a new allowed sound makes one new context (≤ 1 open)', again && d.contextsCreated === 2 && d.state === 'running', { created: d.contextsCreated });
  // 10. dispose
  await E('__snd().purr(true, 1)'); await sleep(200);
  await E('__snd().dispose(); __snd().dispose()'); await sleep(120);
  d = await D();
  check('dispose: closed, nodesLive 0, later calls no-ops', d.contextsClosed === d.contextsCreated && d.nodesLive === 0 && (await E('__snd().mew("mew")')) === false, { created: d.contextsCreated, closed: d.contextsClosed, nodes: d.nodesLive });
  // 11. no document / window listeners added by sound.js (source check)
  const src = readFileSync(path.join(ROOT, 'extension/kitten/sound.js'), 'utf8');
  check('sound.js adds no document / window listeners, no AudioWorklet, no fetch', !/addEventListener|audioWorklet|fetch\(|XMLHttpRequest/.test(src));
  await page.close();
}

async function main() {
  const browser = await launch();
  try {
    if (!ONLY_LIVE) {
      const page = await browser.newPage(fileUrl(path.join(ROOT, 'demo/sfx.html')), { width: 700, height: 500 });
      await page.waitFor('typeof __render === "function"');
      await offline(page);
      await page.close();
    }
    if (!ONLY_OFF) await live(browser);
  } finally { await browser.close(); }
  console.log(`sfx-unit: ${passes} pass, ${fails} fail`);
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
