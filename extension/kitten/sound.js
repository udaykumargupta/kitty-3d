// kitten/sound.js — MK.Sound (SPEC §4.4, brief §1.5 / §3.9). Synthesised kitten voice with the Web Audio API only:
// mew / meow / trill calls (source-filter formant synthesis), a breathing purr (pre-rendered pulse-train phases that
// follow the animator's breath events), and a soft landing thump. No audio files, no AudioWorklet, no third-party
// code, no document or window listeners (main.js calls suspend() / resume() on visibility changes).
//
// Policy (binding, brief §1.5): nothing is created or played unless `enabled` and (`unlocked` or
// navigator.userActivation.hasBeenActive). The context is created lazily on the first allowed sound (or in unlock(),
// which the App calls inside a press on the kitten), idle-suspends 4 s after the last sound ends, and is closed by
// setEnabled(false) / dispose() after a 30 ms fade. At most one context per tab. Requests that are not allowed are
// dropped, never queued, so nothing can play later on its own. A missing audio device sets debug().deviceError and
// never throws.
//
//   const sound = MK.Sound.create({ enabled, seed })
//   sound.enabled, sound.unlocked, sound.unlock(), sound.mew(kind, { dur, peakAt, level }) → bool,
//   sound.purr(on, level), sound.purrBreath(phase, dur, level), sound.thump(impact), sound.cancel(),
//   sound.suspend(), sound.resume(), sound.setEnabled(b), sound.dispose(), sound.debug()
//   MK.Sound.render(kind, seed, opts) → Promise<Float32Array>   (OfflineAudioContext; dev tools and tests only)
//
// Tuning levers (one table, R below; voice STUDY §7): per-kind duration, F0 contour, formants, amp (peak calibration),
// breath; R.peaks (nominal peak bounds for the overlap ceiling); R.ceiling; R.caps; R.purr (phase lengths, pool,
// 45 s cap level, brightness); R.thump; R.limiter.
(function (MK) {
  'use strict';

  // ------------------------------------------------------------------ tuning data (one table: tuning = data edit)
  const R = {
    // dur s (±14 %), F0 start/peak/end Hz, peak position (frac of dur), F1 closed/open/end Hz, attack/release s,
    // amp = linear output gain (calibrated so peaks land at the target dBFS), breath = steady aspiration level
    mew:    { dur: 0.30, f0: [760, 1010, 690], pk: 0.42, f1: [1150, 2050, 1250], att: 0.025, rel: 0.07, amp: 0.140, breath: 0.11, scale: 1.00, fg: [1, -0.8, 0.35, 0.45], durJit: 0.25, pJit: 0.10, f0lim: [600, 1050], families: true },
    meow:   { dur: 0.60, f0: [650, 900, 520],  pk: 0.40, f1: [1050, 2150, 1150], att: 0.04,  rel: 0.13, amp: 0.195, breath: 0.045, scale: 1.00, fg: [1, 0.40, 0.15, 0.45], durJit: 0.20, pJit: 0.10, f0lim: [480, 1000], families: true },
    sleepy: { dur: 0.36, f0: [700, 880, 600],  pk: 0.38, f1: [1050, 1750, 1100], att: 0.05,  rel: 0.11, amp: 0.120, breath: 0.075, scale: 0.96, fg: [1, 0.40, 0.15, 0.45], durJit: 0.14, pJit: 0.07, f0lim: [500, 1000], families: false },
    // contour family probabilities for mew / meow (rest = flat-then-fall) and the two-pulse "mew-ew" chance
    contour: { riseFall: 0.6, rising: 0.2, twoPulse: 0.08 },
    trill:  { dur: 0.36, f0: [620, 900, 860],  amp: 0.057, roll: [30, 38], jit: 0.12, shimmer: 0.2, depth: 0.65, base: 0.3, breath: 0.5 },
    thump:  { minImpact: 0.25, amp: 0.076, gapMin: 0.06, gapRnd: 0.03, minGap: 0.6 },
    purr:   { selfOut: 0.80, selfIn: 0.64, xfade: 0.02, outFade: 0.035, margin: 0.03,
              egress: [0.78, 23.5, 1.0, 0.04], ingress: [0.58, 24.8, 0.5, 0.08], gap: 0, overlap: 0.015, overlapJit: 0.01, floor: 0.28, shelfHz: 600, shelfLo: -9,
              gain: 0.05, lpLo: 500, lpHi: 1400,
              pool: 4, capS: 45, capLevel: 0.5, fadeIn: 0.10, fadeOut: 0.15 },
    maxVoices: 3,
    // Level ceiling for overlapping sounds (linear peak, 0.2 = -14 dBFS). Every voice carries a nominal peak bound
    // (measured max over seeds + margin, linear, at level/impact 1); when the bounds of the voices that are sounding
    // plus the purr would exceed the ceiling, every call voice (old ones ramped down by the new voice's start, the
    // new one born there) is scaled so the bounds sum to the ceiling. A single voice is never touched.
    ceiling: 0.2, peaks: { mew: 0.143, meow: 0.175, trill: 0.118, sleepy: 0.108, thump: 0.072, purr: 0.102 },   // tools/sound-peaks.mjs
    callMinGap: 0.25,          // s: a call request within this time of the previous call's start is dropped
    // [SFX M3] lifecycle / policy levers
    flatFallMeowGain: 1.26,    // [SFX M3] +2 dB: flat-fall meows peaked ~2.2 dB under the meow target
    caps: { perWindow: 6, windowMs: 60000, minGapMs: 900 },   // brief §2.5: ≤ 6 calls per rolling 60 s, ≥ 0.9 s apart
    idleSuspend: 4.0,          // s after the last sound ends → context.suspend()
    limiter: { threshold: -10, knee: 0, ratio: 20, attack: 0.003, release: 0.12 },
  };

  // ------------------------------------------------------------------ helpers
  function mulberry(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0; let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  let seedCounter = 0;
  function freshSeed() {
    const t = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 1000;
    return ((t >>> 0) ^ Math.imul(++seedCounter, 0x9E3779B9)) >>> 0;
  }
  const jit = (r, c, s) => c * (1 + (r() * 2 - 1) * s);
  const gauss = (r) => { let s = 0; for (let i = 0; i < 4; i++) s += r(); return (s - 2) * 1.73; };
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const KINDS = { mew: 1, meow: 1, trill: 1, sleepy: 1 };

  // Per-context shared assets: glottal PeriodicWave, 1.5 s noise buffer, trill pulse curve, soft-clip curve.
  const shared = new WeakMap();
  function assets(ctx) {
    let c = shared.get(ctx);
    if (c) return c;
    const N = 28, re = new Float32Array(N + 1), im = new Float32Array(N + 1);
    for (let n = 1; n <= N; n++) im[n] = Math.pow(n, -1.15);              // ~ -7 dB/oct, softer than a saw
    const wave = ctx.createPeriodicWave(re, im, { disableNormalization: false });
    const len = Math.round(ctx.sampleRate * 1.5), noise = ctx.createBuffer(1, len, ctx.sampleRate), d = noise.getChannelData(0);
    const r = mulberry(12345);
    for (let i = 0; i < len; i++) d[i] = r() * 2 - 1;
    const pulse = new Float32Array(257);
    for (let i = 0; i < 257; i++) pulse[i] = Math.pow(i / 256, 3);         // ((x+1)/2)^3: narrow roll pulses
    const clip = new Float32Array(1025);                                    // identity below 0.4, soft ceiling 0.9
    for (let i = 0; i < 1025; i++) {
      const x = i / 512 - 1, a = Math.abs(x);
      clip[i] = Math.sign(x) * (a < 0.4 ? a : 0.4 + 0.5 * Math.tanh((a - 0.4) / 0.5));
    }
    c = { wave, noise, pulse, clip };
    shared.set(ctx, c);
    return c;
  }

  // Node factory that records every node of a voice (so the voice can disconnect them all when it ends).
  function kit(ctx, list) {
    const add = (n) => { list.push(n); return n; };
    return {
      gain: (v) => { const n = add(ctx.createGain()); n.gain.value = v; return n; },
      filt: (type, f, q) => { const n = add(ctx.createBiquadFilter()); n.type = type; n.frequency.value = f; n.Q.value = q; return n; },
      osc: (type) => { const n = add(ctx.createOscillator()); if (type) n.type = type; return n; },
      src: (buf) => { const n = add(ctx.createBufferSource()); n.buffer = buf; return n; },
      shaper: (curve) => { const n = add(ctx.createWaveShaper()); n.curve = curve; return n; },
    };
  }
  function path3(param, t0, dur, a, peak, p, end) {
    param.setValueAtTime(a, t0);
    param.exponentialRampToValueAtTime(peak, t0 + dur * p);
    param.exponentialRampToValueAtTime(end, t0 + dur);
  }

  // ------------------------------------------------------------------ recipes
  // Each returns { out, nodes, sources, end, info }: `out` is the voice's final gain (used for steal/cancel fades).

  // Mew / meow / sleepy: periodic glottal source with an F0 contour, vibrato, flutter and slow random jitter ->
  // parallel formant band-passes (F1 carries the open-close "i-a-u" gesture) + nasal low-pass path + breath noise.
  function call(ctx, dest, t0, kind, r, opts) {
    const V = R[kind], A = assets(ctx), nodes = [], k = kit(ctx, nodes);
    const C = R.contour, lim = V.f0lim;
    let dur = jit(r, V.dur, V.durJit);
    if (opts && opts.dur > 0) dur = clamp(opts.dur * 0.8 * jit(r, 1, 0.05), V.dur * 0.7, V.dur * 1.4);   // fit the jaw action
    const ps = jit(r, 1, V.pJit) * V.scale;
    // macro-variation (mew / meow): contour family drawn per call so repeated clicks do not all share one shape
    const u = V.families ? r() : 0;
    const fam = u < C.riseFall ? 'riseFall' : u < C.riseFall + C.rising ? 'rising' : 'flatFall';
    let pk = fam === 'rising' ? 0.75 + 0.1 * r() : fam === 'flatFall' ? 0.4 + 0.1 * r() : clamp(V.pk + (r() - 0.5) * 0.14, 0.25, 0.6);
    if (opts && opts.peakAt > 0) pk = clamp(opts.peakAt / dur - 0.05, 0.25, fam === 'rising' ? 0.85 : 0.6);   // F1 peak on jaw peak
    const f0 = [V.f0[0] * ps, V.f0[1] * ps * jit(r, 1, 0.03), V.f0[2] * ps * jit(r, 1, 0.06)];
    if (fam === 'rising') f0[2] = f0[1] * (0.93 + 0.04 * r());                // "mew?": peak late, small end drop
    if (fam === 'flatFall') f0[0] = f0[1] * (0.95 + 0.02 * r());              // starts near the top, then falls
    for (let i = 0; i < 3; i++) f0[i] = clamp(f0[i], lim[0], lim[1]);
    const two = !!V.families && r() < C.twoPulse;                            // "mew-ew": a short dip at 55 %
    const T = t0 + dur, stop = T + 0.03;

    const osc = k.osc(); osc.setPeriodicWave(A.wave);
    osc.frequency.setValueAtTime(f0[0] * 0.95, t0);                          // soft scoop into the call
    osc.frequency.exponentialRampToValueAtTime(f0[0], t0 + 0.035);
    osc.frequency.exponentialRampToValueAtTime(f0[1], t0 + dur * pk);
    osc.frequency.exponentialRampToValueAtTime(f0[2], T);
    const vib = k.osc('sine'); vib.frequency.value = 5 + 2 * r(); const vibG = k.gain(15 + 10 * r());
    const flu = k.osc('sine'); flu.frequency.value = 11 + 6 * r(); const fluG = k.gain(6);
    vib.connect(vibG).connect(osc.detune); flu.connect(fluG).connect(osc.detune);
    // slow random pitch jitter (natural irregularity, not a perfect synth tone): noise -> LP 30 Hz -> ~±10 cents
    const jn = k.src(A.noise); jn.loop = true; const jl = k.filt('lowpass', 30, 0.7); const jg = k.gain(450);
    jn.connect(jl).connect(jg).connect(osc.detune);

    const env = k.gain(0);
    env.gain.setValueAtTime(0, t0);
    env.gain.linearRampToValueAtTime(1, t0 + V.att);
    env.gain.linearRampToValueAtTime(0.9, clamp(t0 + dur * (pk + 0.15), t0 + V.att + 0.005, T - V.rel - 0.005));
    env.gain.setValueAtTime(0.9, T - V.rel);
    env.gain.linearRampToValueAtTime(0, T);
    if (two) {
      const tD = t0 + dur * 0.55, dip = k.gain(1);
      dip.gain.setValueAtTime(1, tD - 0.02); dip.gain.linearRampToValueAtTime(0.35, tD); dip.gain.linearRampToValueAtTime(1, tD + 0.02);
      osc.detune.setValueAtTime(0, tD - 0.025); osc.detune.linearRampToValueAtTime(-89, tD); osc.detune.linearRampToValueAtTime(0, tD + 0.03);
      osc.connect(dip).connect(env);
    } else osc.connect(env);

    const sum = k.gain(1);
    const f1 = k.filt('bandpass', V.f1[0], 5); path3(f1.frequency, t0, dur, V.f1[0] * ps, V.f1[1] * jit(r, 1, 0.05), Math.min(0.85, pk + 0.05), V.f1[2] * jit(r, 1, 0.04));
    const f2 = k.filt('bandpass', 3300, 7);    path3(f2.frequency, t0, dur, 3300, jit(r, 3900, 0.04), Math.min(0.85, pk + 0.05), 3050);
    const f3 = k.filt('bandpass', 5400, 9);
    const nas = k.filt('lowpass', 1300, 0.7);
    // branch gains V.fg = [F1, F2, F3, nasal]; the mew alternates F2's polarity (as parallel formant synthesisers do)
    // so F1 and F2 skirts add instead of cancelling between them (no H3 antiresonance)
    env.connect(f1).connect(k.gain(V.fg[0])).connect(sum);
    env.connect(f2).connect(k.gain(V.fg[1])).connect(sum);
    env.connect(f3).connect(k.gain(V.fg[2])).connect(sum);
    env.connect(nas).connect(k.gain(V.fg[3])).connect(sum);

    // breath: onset puff then a low steady aspiration, band 4.2 kHz
    const nz = k.src(A.noise), nf = k.filt('bandpass', 4200, 0.9), ng = k.gain(0);
    ng.gain.setValueAtTime(0, t0); ng.gain.linearRampToValueAtTime(V.breath * 2.2, t0 + 0.015);
    ng.gain.linearRampToValueAtTime(V.breath, t0 + 0.08); ng.gain.setValueAtTime(V.breath, T - V.rel); ng.gain.linearRampToValueAtTime(0, T);
    nz.connect(nf).connect(ng).connect(sum);

    const air = k.filt('lowpass', 4500, 0.5);
    const lvl = opts && opts.level != null ? clamp(+opts.level || 0, 0, 1) : (kind === 'sleepy' ? 0.85 : 1);
    const out = k.gain(V.amp * lvl * (kind === 'meow' && V.families && fam === 'flatFall' ? R.flatFallMeowGain : 1));
    sum.connect(air).connect(out).connect(dest);

    const sources = [osc, vib, flu, jn, nz];
    for (const s of [osc, vib, flu]) { s.start(t0); s.stop(stop); }
    jn.start(t0, r() * 1.2); jn.stop(stop);
    nz.start(t0, r() * 1.0); nz.stop(stop);
    return { out, nodes, sources, end: stop, info: { kind, dur: +dur.toFixed(3), f0: f0.map(Math.round), pk: +pk.toFixed(2), fam: V.families ? fam : 'riseFall', two } };
  }

  // Trill roll envelope: one pulse per closure, rate sweeping roll[0] -> roll[1] with 8 % Gaussian interval jitter and
  // 20 % amplitude shimmer (a real rolled "brrr" is never perfectly periodic). Rendered per call into a small 12 kHz
  // AudioBuffer (about 5k samples, < 0.1 ms) and played into the AM gain.
  function rollBuffer(ctx, dur, r0, r1, r) {
    const sr = 12000, n = Math.round((dur + 0.06) * sr), buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let t = 0.5 / r0 + r() * 0.01;                 // pulse centres; each pulse is one nominal period wide
    while (t < n / sr) {
      const rate = r0 + (r1 - r0) * clamp(t / dur, 0, 1), m = Math.round(sr / rate);
      const a = clamp(1 + R.trill.shimmer * gauss(r), 0.45, 1.45);
      const i0 = Math.round(t * sr) - (m >> 1);
      for (let k = 0; k < m; k++) {
        const i = i0 + k; if (i < 0 || i >= n) continue;
        const c = 0.5 - 0.5 * Math.cos(6.283185 * k / m), v = a * c * c * c;
        if (v > d[i]) d[i] = v;
      }
      t += (1 / rate) * clamp(1 + R.trill.jit * gauss(r), 0.75, 1.3);
    }
    return buf;
  }

  // Trill (chirrup, mouth closed): rising voiced F0 (with slow pitch jitter) through a nasal low-pass, amplitude rolled
  // by an irregular 30-38 Hz pulse train; a little breath noise rides the same roll so each closure has turbulence.
  // 40 % of trills open the mouth at the end ("brrr-ip").
  function trill(ctx, dest, t0, r, opts) {
    const V = R.trill, A = assets(ctx), nodes = [], k = kit(ctx, nodes);
    let dur = jit(r, V.dur, 0.14);
    if (opts && opts.dur > 0) dur = clamp(opts.dur * 0.8, 0.26, 0.48);
    const ps = jit(r, 1, 0.07), T = t0 + dur, stop = T + 0.03, tail = r() < 0.4;
    const osc = k.osc(); osc.setPeriodicWave(A.wave);
    osc.frequency.setValueAtTime(V.f0[0] * ps, t0);
    osc.frequency.exponentialRampToValueAtTime(V.f0[1] * ps, t0 + dur * 0.8);
    osc.frequency.exponentialRampToValueAtTime((tail ? 960 : V.f0[2]) * ps, T);
    const jn = k.src(A.noise); jn.loop = true; const jl = k.filt('lowpass', 30, 0.7), jg = k.gain(450);
    jn.connect(jl).connect(jg).connect(osc.detune);                           // ~±10 cents slow pitch wander
    const roll = k.src(rollBuffer(ctx, dur, jit(r, V.roll[0], 0.08), jit(r, V.roll[1], 0.08), r));
    const depth = k.gain(V.depth), am = k.gain(V.base), amN = k.gain(V.base);   // amN: the breath rides the same roll
    roll.connect(depth); depth.connect(am.gain); depth.connect(amN.gain);
    if (tail) {
      depth.gain.setValueAtTime(V.depth, t0 + dur * 0.68); depth.gain.linearRampToValueAtTime(0.1, T - 0.04);
      for (const g of [am, amN]) { g.gain.setValueAtTime(V.base, t0 + dur * 0.68); g.gain.linearRampToValueAtTime(0.9, T - 0.04); }
    }
    const env = k.gain(0), envN = k.gain(0);
    for (const g of [env, envN]) {
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(1, t0 + 0.02);
      g.gain.setValueAtTime(1, T - 0.07); g.gain.linearRampToValueAtTime(0, T);
    }
    osc.connect(am).connect(env);
    const lp = k.filt('lowpass', 1500, 1.2), nasal = k.filt('bandpass', 1000, 3), sum = k.gain(1);
    if (tail) { lp.frequency.setValueAtTime(1500, t0 + dur * 0.68); lp.frequency.exponentialRampToValueAtTime(3200, T - 0.03); }
    env.connect(lp).connect(sum); env.connect(nasal).connect(k.gain(0.6)).connect(sum);
    const nz = k.src(A.noise), nf = k.filt('bandpass', 2200, 0.8);            // breath 1.5-3 kHz, after the nasal LP
    nz.connect(nf).connect(k.gain(V.breath)).connect(amN).connect(envN).connect(sum);
    const lvl = opts && opts.level != null ? clamp(+opts.level || 0, 0, 1) : 1;
    const out = k.gain(V.amp * lvl);
    sum.connect(out).connect(dest);
    osc.start(t0); osc.stop(stop); roll.start(t0); roll.stop(stop);
    jn.start(t0, r() * 1.2); jn.stop(stop); nz.start(t0, r() * 1.0); nz.stop(stop);
    return { out, nodes, sources: [osc, roll, jn, nz], end: stop, info: { kind: 'trill', dur: +dur.toFixed(3), tail } };
  }

  // Landing thump: front paws, then hind paws 60-90 ms later at 55 %. A short, shallow 95->70 Hz body (not a kick-drum
  // sweep), a 210->150 Hz knock (what laptop speakers can play) and a padded noise "pf" (LP 450 Hz, the main contact
  // cue). Under 0.3 s.
  function thump(ctx, dest, t0, impact, r) {
    const V = R.thump, A = assets(ctx), nodes = [], k = kit(ctx, nodes);
    const out = k.gain(V.amp * clamp(impact, 0, 1));
    out.connect(dest);
    const sources = [];
    let stop = t0;
    const hits = [[t0, 1], [t0 + V.gapMin + V.gapRnd * r(), 0.55]];
    for (const [t, a] of hits) {
      const o1 = k.osc('sine'); o1.frequency.setValueAtTime(jit(r, 95, 0.08), t); o1.frequency.exponentialRampToValueAtTime(70, t + 0.06);
      const e1 = k.gain(0); e1.gain.setValueAtTime(0, t); e1.gain.linearRampToValueAtTime(a * 0.6, t + 0.004); e1.gain.setTargetAtTime(0, t + 0.004, 0.018);
      const o2 = k.osc('sine'); o2.frequency.setValueAtTime(jit(r, 210, 0.08), t); o2.frequency.exponentialRampToValueAtTime(150, t + 0.05);
      const e2 = k.gain(0); e2.gain.setValueAtTime(0, t); e2.gain.linearRampToValueAtTime(a * 0.6, t + 0.003); e2.gain.setTargetAtTime(0, t + 0.003, 0.015);
      const nz = k.src(A.noise), nf = k.filt('lowpass', 450, 0.5);
      const e3 = k.gain(0); e3.gain.setValueAtTime(0, t); e3.gain.linearRampToValueAtTime(a * 0.9, t + 0.002); e3.gain.setTargetAtTime(0, t + 0.002, 0.02);
      o1.connect(e1).connect(out); o2.connect(e2).connect(out); nz.connect(nf).connect(e3).connect(out);
      const st = t + 0.3;
      o1.start(t); o1.stop(st); o2.start(t); o2.stop(st); nz.start(t, r()); nz.stop(st);
      sources.push(o1, o2, nz); stop = st;
    }
    return { out, nodes, sources, end: stop, info: { kind: 'thump', impact } };
  }

  // Purr phase buffer: a train of laryngeal closures (damped 280/750/1500 Hz resonances + 70 Hz body + noise tick)
  // with 6 % period jitter and 18 % amplitude shimmer, a swell inside the phase, breath noise, LP 2 kHz, DC block
  // and raised-cosine fades (25 ms in / 35 ms out). Ingress: F0 +1.3 Hz, -4.4 dB, more breath.
  function purrBuffer(ctx, egress, r) {
    const P = egress ? R.purr.egress : R.purr.ingress, sr = ctx.sampleRate;
    const dur = jit(r, P[0], 0.10), n = Math.max(1, Math.round(dur * sr));
    const buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
    const f0 = jit(r, P[1], 0.06), A = P[2], breath = P[3];
    const res = [[280, 0.008, 1.0], [750, 0.004, 0.55], [1500, 0.002, 0.2]];
    const L = Math.round(0.035 * sr), tabs = res.map(([f, tau, a]) => {
      const e = new Float32Array(L), w = 6.283185 * f / sr;
      for (let i = 0; i < L; i++) e[i] = a * Math.exp(-i / (tau * sr));
      return { e, w };
    });
    const body = new Float32Array(L), tick = new Float32Array(L);
    for (let i = 0; i < L; i++) { body[i] = 0.3 * Math.exp(-i / (0.015 * sr)) * Math.sin(6.283185 * 70 * i / sr); tick[i] = 0.12 * Math.exp(-i / (0.0025 * sr)); }
    let t = 0.01 + r() * 0.02;
    while (t < dur) {
      const u = t / dur, sw = Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.15)), 0.6);
      const a = A * sw * clamp(1 + 0.18 * gauss(r), 0.4, 1.4);
      const i0 = Math.round(t * sr), M = Math.min(n - i0, L);
      const p0 = r() * 6.283, p1 = r() * 6.283, p2 = r() * 6.283;
      const T0 = tabs[0], T1 = tabs[1], T2 = tabs[2];
      for (let k = 0; k < M; k++) {
        d[i0 + k] += a * (T0.e[k] * Math.sin(T0.w * k + p0) + T1.e[k] * Math.sin(T1.w * k + p1) + T2.e[k] * Math.sin(T2.w * k + p2) +
          body[k] + tick[k] * (r() * 2 - 1));
      }
      t += (1 / f0) * Math.max(0.8, 1 + 0.06 * gauss(r));
    }
    let lpN = 0, lp = 0, hx = 0, hy = 0;
    const aN = 1 - Math.exp(-6.283 * 900 / sr), aL = 1 - Math.exp(-6.283 * 2000 / sr), aH = Math.exp(-6.283 * 30 / sr);
    const fi = 0.025 * sr, fo = 0.035 * sr;
    for (let i = 0; i < n; i++) {
      lpN += aN * ((r() * 2 - 1) - lpN);
      let x = d[i] + breath * 3 * lpN;
      lp += aL * (x - lp); x = lp;
      const y = aH * (hy + x - hx); hx = x; hy = y;
      const w = i < fi ? 0.5 - 0.5 * Math.cos(Math.PI * i / fi) : i > n - fo ? 0.5 - 0.5 * Math.cos(Math.PI * (n - i) / fo) : 1;
      d[i] = y * w;
    }
    return { buf, dur, f0, egress };
  }

  // Purr engine (shared by the live instance and the offline renderer). Chain:
  //   phase segments -> phase gain -> lp + high shelf (brightness by level) -> bus (loudness by level) -> dest
  // Buffers come from a pool of R.purr.pool exhale + R.purr.pool inhale phases, pre-rendered one per pump tick
  // (fill()), so no per-phase synthesis runs once the pool is full.
  // phase(t, egress, want) plays one phase of exactly `want` s (brief §1.5): want ≤ buffer → the first `want` s of
  // the buffer (its baked 25 ms fade-in) with a 35 ms fade-out; want > buffer → the buffer's middle 60 % loops with
  // 20 ms crossfades, so a long phase never has a silent gap.
  function purrEngine(ctx, dest, r, stats) {
    const P = R.purr, nodesFixed = [];
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.6; lp.frequency.value = P.lpLo;
    const shelf = ctx.createBiquadFilter(); shelf.type = 'highshelf'; shelf.frequency.value = P.shelfHz; shelf.gain.value = P.shelfLo;
    const bus = ctx.createGain(); bus.gain.value = 0;
    lp.connect(shelf).connect(bus).connect(dest); nodesFixed.push(lp, shelf, bus);
    let st = stats;
    const count = (n) => { if (st) st.nodesLive += n; };
    count(nodesFixed.length);
    const pool = { true: [], false: [] }, lastPick = { true: -1, false: -1 };
    const live = new Set();
    let synthMs = 0;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : 0);
    function make(egress) {
      const t = now(); const b = purrBuffer(ctx, egress, r); pool[egress].push(b); synthMs += now() - t; return b;
    }
    function fill() {                          // one buffer per call until the pool is full
      if (pool.true.length < P.pool && pool.true.length <= pool.false.length) { make(true); return true; }
      if (pool.false.length < P.pool) { make(false); return true; }
      if (pool.true.length < P.pool) { make(true); return true; }
      return false;
    }
    function buffer(egress) {
      const p = pool[egress];
      if (!p.length) { lastPick[egress] = 0; return make(egress); }
      let i = Math.floor(r() * p.length);
      if (p.length > 1 && i === lastPick[egress]) i = (i + 1) % p.length;
      lastPick[egress] = i;
      return p[i];
    }
    function seg(item, buf, t, off, dur, fadeIn, fadeOut) {
      const src = ctx.createBufferSource(); src.buffer = buf;
      const g = ctx.createGain();
      if (fadeIn > 0) { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + fadeIn); } else g.gain.value = 1;
      g.gain.setValueAtTime(1, t + dur - fadeOut); g.gain.linearRampToValueAtTime(0, t + dur);
      src.connect(g).connect(item.g);
      count(2); item.n++;
      src.onended = () => {
        try { src.disconnect(); g.disconnect(); } catch (_) { /* ignore */ }
        count(-2);
        if (--item.n === 0) { try { item.g.disconnect(); } catch (_) { /* ignore */ } count(-1); live.delete(item); }
      };
      src.start(t, off); src.stop(t + dur + 0.002);
      item.srcs.push(src);
    }
    // schedule one phase at time t; returns its length in seconds
    function phase(t, egress, want) {
      const b = buffer(egress); eng.lastBuf = b;
      const d = b.buf.duration, len = want > 0 ? want : d;
      const g = ctx.createGain(); g.gain.value = 1; g.connect(lp); count(1);
      const item = { g, t, end: t + len, egress, n: 0, srcs: [] };
      live.add(item);
      if (len <= d + 1e-6) seg(item, b.buf, t, 0, len, 0, Math.min(P.outFade, len * 0.4));
      else {
        const a = d * 0.2, e = d * 0.8, X = P.xfade;
        let tt = t, first = true, left = len;
        while (left > 1e-4) {
          const off = first ? 0 : a, avail = (first ? e : e - a);
          const last = left <= avail + 1e-6;
          const dur = last ? left : avail;
          seg(item, b.buf, tt, off, dur, first ? 0 : X, last ? Math.min(P.outFade, dur * 0.4) : X);
          if (last) break;
          tt += dur - X; left -= dur - X; first = false;
        }
      }
      return len;
    }
    // breath-noise floor (LP 900 Hz) under the phases while purring
    let floor = null;
    function startFloor(t) {
      if (floor) return;
      const A = assets(ctx), src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = A.noise; src.loop = true; f.type = 'lowpass'; f.frequency.value = 900; f.Q.value = 0.5;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(P.floor, t + 0.05);
      src.connect(f).connect(g).connect(lp); src.start(t, r() * 1.2); count(3);
      const fl = floor = { src, f, g };
      src.onended = () => { try { src.disconnect(); f.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } count(-3); if (floor === fl) floor = null; };
    }
    function stopFloor(t) {
      if (!floor) return;
      const fl = floor; floor = null;
      try { fl.g.gain.cancelScheduledValues(t); fl.g.gain.setValueAtTime(P.floor, Math.max(ctx.currentTime, t - 0.05)); fl.g.gain.linearRampToValueAtTime(0, t); fl.src.stop(t + 0.01); } catch (_) { /* ignore */ }
    }
    // level = the final purr level (brief §2.5: the App passes 0.35 + 0.65·petLevel, 0.5 after 45 s); loudness is
    // linear in it, brightness follows the pet level it came from
    function setLevel(level, at, tau) {
      const v = P.gain * level;
      level = clamp((level - 0.35) / 0.65, 0, 1);
      bus.gain.cancelScheduledValues(at); bus.gain.setTargetAtTime(v, at, tau);
      lp.frequency.cancelScheduledValues(at); lp.frequency.setTargetAtTime(P.lpLo + (P.lpHi - P.lpLo) * level, at, tau);
      shelf.gain.cancelScheduledValues(at); shelf.gain.setTargetAtTime(P.shelfLo * (1 - level), at, tau);   // duller when soft
    }
    function fadeOut(at, tau) { bus.gain.cancelScheduledValues(at); bus.gain.setTargetAtTime(0, at, tau); }
    // stop phases from `at`: ones not yet started are cancelled, sounding ones fade over `fade`
    function killFrom(at, fade) {
      for (const it of live) {
        if (it.t > at + 0.002) { for (const s of it.srcs) { try { s.stop(); } catch (_) { /* ignore */ } } }
        else {
          try { it.g.gain.cancelScheduledValues(at); it.g.gain.setValueAtTime(1, at); it.g.gain.linearRampToValueAtTime(0, at + fade); } catch (_) { /* ignore */ }
          for (const s of it.srcs) { try { s.stop(at + fade + 0.005); } catch (_) { /* ignore */ } }
        }
      }
    }
    function dispose() {
      if (floor) { try { floor.src.onended = null; floor.src.stop(); floor.src.disconnect(); floor.f.disconnect(); floor.g.disconnect(); } catch (_) { /* ignore */ } count(-3); floor = null; }
      for (const it of live) {
        for (const s of it.srcs) { try { s.onended = null; s.stop(); s.disconnect(); } catch (_) { /* ignore */ } }
        try { it.g.disconnect(); } catch (_) { /* ignore */ }
        count(-(it.n * 2 + 1));
      }
      live.clear(); pool.true.length = 0; pool.false.length = 0;
      for (const n of nodesFixed) { try { n.disconnect(); } catch (_) { /* ignore */ } }
      count(-nodesFixed.length);
    }
    const eng = { detach() { st = null; }, phase, fill, startFloor, stopFloor, setLevel, fadeOut, killFrom, dispose, live, pool, bus, lp, lastBuf: null, get synthMs() { return synthMs; }, get floorOn() { return !!floor; } };
    return eng;
  }

  // ------------------------------------------------------------------ live instance
  // Master chain: gain (enable/close fades) -> soft clip (identity below 0.4) -> limiter (DynamicsCompressor, brief
  // §3.9: threshold -10 dB, knee 0, ratio 20, attack 3 ms, release 120 ms) -> make-up compensation (the node's
  // automatic make-up gain is measured once per context with an OfflineAudioContext-free rule: Chrome applies
  // (1 / fullRangeGain)^0.6; we undo it so the chain is unity below the threshold) -> destination.
  function makeupDb(thr, ratio) {
    const full = thr + (0 - thr) / ratio;                // output level (dB) of a 0 dBFS input with knee 0
    return -full * 0.6;
  }
  function master(ctx, live) {
    const g = ctx.createGain(); g.gain.value = 1;
    const sc = ctx.createWaveShaper(); sc.curve = assets(ctx).clip;
    const nodes = [g, sc];
    let last = sc;
    if (live && typeof ctx.createDynamicsCompressor === 'function') {
      const L = R.limiter, c = ctx.createDynamicsCompressor();
      c.threshold.value = L.threshold; c.knee.value = L.knee; c.ratio.value = L.ratio; c.attack.value = L.attack; c.release.value = L.release;
      const mk = ctx.createGain(); mk.gain.value = Math.pow(10, -makeupDb(L.threshold, L.ratio) / 20);
      sc.connect(c).connect(mk); nodes.push(c, mk); last = mk;
    }
    g.connect(sc); last.connect(ctx.destination);
    return { input: g, nodes };
  }

  let ctxOpen = 0;                                       // module-wide: open contexts (≤ 1 per tab by construction)

  function create(opts) {
    opts = opts || {};
    let enabled = !!opts.enabled;
    let ctx = null, mst = null, purrE = null, disposed = false, unlocked = false, hidden = false;
    let contextsCreated = 0, contextsClosed = 0, deviceError = null, idleTimer = 0, lastEnd = 0;
    const voices = [];                       // { out, nodes, sources, end, kind, t0, peak, base, scale, fading }
    const P = R.purr;
    const purr = { want: false, level: 1, running: false, timer: 0, nextT: 0, egress: true, startT: 0, capped: false,
      extUntil: 0, wallStart: 0, lastEnd: 0 };
    const stats = { calls: [], recent: [], dropped: 0, capped: 0, stolen: 0, ducked: 0, thumps: 0, phases: 0, nodesLive: 0,
      lastThumpT: -1e9, lastCallT: -1e9 };
    const rng = mulberry(((opts.seed >>> 0) || freshSeed()) ^ 0x5bd1e995);
    const nextSeed = () => (rng() * 4294967296) >>> 0;
    const wallNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    // the activation rule (brief §1.5): nothing is created or played unless enabled and (unlocked or the page has
    // had a user activation). Where the browser reports activation (navigator.userActivation) it is the authority:
    // an unlock() from a handler that did not carry a real activation (e.g. a synthetic or emulated touch) does not
    // create a context, so Chrome never logs "The AudioContext was not allowed to start".
    function activation() {
      try {
        const ua = typeof navigator !== 'undefined' ? navigator.userActivation : null;
        if (!ua) return unlocked;
        return !!(ua.isActive || ua.hasBeenActive);
      } catch (_) { return unlocked; }
    }
    const allowed = () => enabled && !disposed && !hidden && activation();

    function ensureCtx() {
      if (ctx) return true;
      if (!allowed()) return false;
      const AC = typeof AudioContext !== 'undefined' ? AudioContext : (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null);
      if (!AC) { deviceError = 'no AudioContext'; return false; }
      if (ctxOpen > 0) { deviceError = 'another context is open'; return false; }
      try { ctx = new AC({ latencyHint: 'interactive' }); }
      catch (e) { ctx = null; deviceError = String((e && e.message) || e); return false; }
      contextsCreated++; ctxOpen++;
      try {
        mst = master(ctx, true);
        stats.nodesLive += mst.nodes.length;
        purrE = purrEngine(ctx, mst.input, rng, stats);
      } catch (e) { deviceError = String((e && e.message) || e); closeCtx(true); return false; }
      return true;
    }
    function wake() {                         // resume a suspended context (idle-suspend); never while hidden
      if (!ctx || hidden || !activation()) return;
      if (ctx.state === 'suspended') ctx.resume().catch((e) => { deviceError = String((e && e.message) || e); });
    }
    // idle-suspend: 4 s after the last sound ends (and no purr) the context suspends; the next sound resumes it
    function armIdle() {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
      if (!ctx) return;
      const left = Math.max(0, lastEnd - ctx.currentTime) + R.idleSuspend;
      idleTimer = setTimeout(() => {
        idleTimer = 0;
        if (!ctx || purr.running || purr.want) return;
        if (ctx.currentTime < lastEnd + R.idleSuspend - 0.05) { armIdle(); return; }
        if (ctx.state === 'running') ctx.suspend().catch(() => {});
      }, Math.ceil(left * 1000) + 20);
    }
    function soundAt(t0, end) { if (end > lastEnd) lastEnd = end; armIdle(); void t0; }

    function unlock() {
      if (!enabled || disposed) return false;
      unlocked = true;
      if (!ctx) { if (!ensureCtx()) return false; }
      wake();
      return true;
    }

    // ---- voices
    function track(v, kind, t0) {
      v.kind = kind; v.t0 = t0; voices.push(v);
      stats.nodesLive += v.nodes.length;
      let left = v.sources.length;
      const done = () => {
        if (--left > 0) return;
        for (const n of v.nodes) { try { n.disconnect(); } catch (_) { /* ignore */ } }
        if (!v.released) stats.nodesLive -= v.nodes.length;
        v.nodes.length = 0;
        const i = voices.indexOf(v); if (i >= 0) voices.splice(i, 1);
      };
      for (const s of v.sources) s.onended = done;
    }
    function fadeVoice(v, fade) {
      if (!ctx) return;
      const now = ctx.currentTime, gp = v.out.gain;
      try {
        gp.cancelScheduledValues(now); gp.setValueAtTime(gp.value, now); gp.linearRampToValueAtTime(0, now + fade);
        for (const s of v.sources) { try { s.stop(now + fade + 0.01); } catch (_) { /* ignore */ } }
      } catch (_) { /* ignore */ }
      v.fading = true;
    }
    function cutVoices(fade) { for (const v of voices.slice()) if (!v.fading) fadeVoice(v, fade); }
    function makeRoom() {
      const alive = voices.filter((v) => !v.fading);
      while (alive.length >= R.maxVoices) { fadeVoice(alive.shift(), 0.03); stats.stolen++; }
    }
    // Overlap ceiling (R.ceiling): scale the new voice and, if needed, duck the live ones so the sum of the nominal
    // peak bounds of everything sounding stays at or below the ceiling. Returns the new voice's scale (<= 1).
    function duck(newPeak, t0) {
      const now = ctx.currentTime;
      const live = voices.filter((v) => !v.fading && v.end > t0);
      const purrPk = purr.running ? R.peaks.purr * effLevel() : 0;
      let sum = newPeak + purrPk;
      for (const v of live) sum += v.peak * v.scale;
      if (sum <= R.ceiling) return 1;
      let raw = newPeak;
      for (const v of live) raw += v.peak;
      const s = Math.max(0.2, (R.ceiling - purrPk) / raw);
      for (const v of live) {
        if (v.scale <= s) continue;
        v.scale = s;
        try { const gp = v.out.gain; gp.cancelScheduledValues(now); gp.setValueAtTime(gp.value, now); gp.linearRampToValueAtTime(v.base * s, Math.max(now + 0.004, t0)); } catch (_) { /* ignore */ }
      }
      stats.ducked++;
      return s;
    }
    function place(v, s) { v.base = v.out.gain.value; v.scale = s; if (s < 1) v.out.gain.value = v.base * s; }

    // call caps (brief §2.5, also enforced here): ≤ 6 per rolling 60 s, ≥ 0.9 s apart. A trill may follow a call
    // inside the gap (the burst answer replaces the running call, which fades over 40 ms).
    function capOk(kind, nowW) {
      const C = R.caps;
      while (stats.recent.length && nowW - stats.recent[0] > C.windowMs) stats.recent.shift();
      if (stats.recent.length >= C.perWindow) return false;
      if (nowW - stats.lastCallT < C.minGapMs && kind !== 'trill') return false;
      if (nowW - stats.lastCallT < R.callMinGap * 1000) return false;      // hard floor even for the trill
      return true;
    }
    function mew(kind, o) {
      o = o || {};
      const k = KINDS[kind] ? kind : 'mew';
      if (!allowed() || !ensureCtx()) { stats.dropped++; return false; }
      const nowW = wallNow();
      if (!capOk(k, nowW)) { stats.capped++; stats.dropped++; return false; }
      wake();
      const t0 = ctx.currentTime + 0.01, r = mulberry(nextSeed());
      if (k === 'trill') cutVoices(0.04);
      stats.lastCallT = nowW; stats.recent.push(nowW);
      makeRoom();
      const level = o.level != null && isFinite(o.level) ? clamp(+o.level, 0, 1) : 1;
      const oo = { dur: o.dur, peakAt: o.peakAt, level };
      const v = k === 'trill' ? trill(ctx, mst.input, t0, r, oo) : call(ctx, mst.input, t0, k, r, oo);
      v.peak = R.peaks[k] * level;
      place(v, duck(v.peak, t0));
      track(v, k, t0);
      soundAt(t0, v.end);
      stats.calls.push({ kind: k, t: +nowW.toFixed(1), level: +level.toFixed(3), dur: v.info.dur }); if (stats.calls.length > 50) stats.calls.shift();
      return true;
    }

    function thumpFn(impact) {
      const imp = impact == null ? 0.8 : +impact;
      if (!(imp >= R.thump.minImpact)) return false;
      if (!allowed() || !ensureCtx()) { stats.dropped++; return false; }
      const nowW = wallNow();
      if (nowW - stats.lastThumpT < R.thump.minGap * 1000) { stats.dropped++; return false; }
      stats.lastThumpT = nowW;
      wake();
      const t0 = ctx.currentTime + 0.005;
      makeRoom();
      const v = thump(ctx, mst.input, t0, imp, mulberry(nextSeed()));
      v.peak = R.peaks.thump * clamp(imp, 0, 1);
      place(v, duck(v.peak, t0));
      track(v, 'thump', t0); stats.thumps++;
      soundAt(t0, v.end);
      return true;
    }

    // ---- purr
    function effLevel() {
      const capped = purr.running && wallNow() - purr.wallStart > P.capS * 1000;
      return capped ? Math.min(purr.level, P.capLevel) : purr.level;
    }
    function pump() {
      purr.timer = 0;
      if (!purr.running || !ctx) return;
      const now = ctx.currentTime;
      if (!purr.capped && wallNow() - purr.wallStart > P.capS * 1000) { purr.capped = true; purrE.setLevel(effLevel(), now, 1.0); }
      purrE.fill();                                                      // pre-render the pool, one buffer per tick
      if (wallNow() >= purr.extUntil) {                                  // no breath events: self-timer (1.40 s/cycle)
        if (purr.nextT < now + 0.01) purr.nextT = now + 0.01;
        while (purr.nextT < now + 0.3) {
          const want = purr.egress ? P.selfOut : P.selfIn;
          const len = purrE.phase(purr.nextT, purr.egress, want);
          stats.phases++;
          purr.nextT += len - P.xfade; purr.egress = !purr.egress;
        }
      }
      if (purr.nextT > lastEnd) lastEnd = purr.nextT;
      purr.timer = setTimeout(pump, 100);
    }
    function startPurrAudio() {
      if (purr.running || !ctx) return;
      const now = ctx.currentTime;
      purr.running = true; purr.startT = now; purr.wallStart = wallNow(); purr.capped = false;
      if (purr.nextT < now + 0.02) { purr.nextT = now + 0.02; purr.egress = true; }
      purrE.setLevel(effLevel(), now, P.fadeIn);
      purrE.startFloor(now + 0.02);
      pump();
    }
    // soft stop (purr off): the bus fades, the phase chain ends under it. hard stop (hidden / closing): every phase is
    // cut with a short fade and pending ones are cancelled.
    function stopPurrAudio(fade, hard) {
      if (!purr.running && !hard) return;
      purr.running = false;
      if (purr.timer) { clearTimeout(purr.timer); purr.timer = 0; }
      if (!ctx) return;
      const now = ctx.currentTime;
      purrE.fadeOut(now, fade / 3);
      purrE.killFrom(now, fade);
      purrE.stopFloor(now + fade);
      purr.nextT = 0; purr.extUntil = 0;
      soundAt(now, now + fade);
    }
    function purrFn(on, level) {
      if (level != null && isFinite(level)) purr.level = clamp(+level, 0, 1);
      if (!on) { purr.want = false; stopPurrAudio(P.fadeOut, false); return false; }
      purr.want = true;
      if (!allowed() || !ensureCtx()) { stats.dropped++; return false; }
      wake();
      if (purr.running) { purrE.setLevel(effLevel(), ctx.currentTime, 0.08); return true; }
      startPurrAudio();
      return true;
    }
    // one breath phase from the animator 'breath' event (brief §1.5): plays a phase of exactly `dur` seconds now
    // (crossfading 20 ms into the previous one so there is never a gap); the self-timer pauses while events arrive.
    function purrBreath(ph, dur, level) {
      if (level != null && isFinite(level)) {
        const l = clamp(+level, 0, 1);
        if (Math.abs(l - purr.level) > 1e-3) { purr.level = l; if (purr.running && ctx) purrE.setLevel(effLevel(), ctx.currentTime, 0.08); }
      }
      if (!purr.running || !ctx || hidden) return false;
      const now = ctx.currentTime, first = wallNow() >= purr.extUntil;
      purr.extUntil = wallNow() + 2500;
      const egress = ph !== 'in';
      let t = now + 0.01;
      if (first) purrE.killFrom(t + P.xfade, P.xfade);                 // self-timer phases yield (crossfaded)
      else if (purr.lastEnd > t) t = Math.max(t, purr.lastEnd - P.xfade - P.margin);
      const want = clamp(+dur || 0.7, 0.2, 3.0) + P.margin;            // + margin: covers the next event's frame jitter
      const len = purrE.phase(t, egress, want);
      purr.lastEnd = t + len;
      stats.phases++;
      purr.nextT = t + len - P.xfade; purr.egress = !egress;
      if (purr.nextT > lastEnd) lastEnd = purr.nextT;
      return true;
    }

    function closeCtx(hard) {
      if (!ctx) return;
      const c = ctx, m = mst, pe = purrE;
      purr.running = false;
      if (purr.timer) { clearTimeout(purr.timer); purr.timer = 0; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
      try { const now = c.currentTime; m.input.gain.cancelScheduledValues(now); m.input.gain.setValueAtTime(m.input.gain.value, now); m.input.gain.linearRampToValueAtTime(0, now + 0.03); } catch (_) { /* ignore */ }
      ctx = null; mst = null; purrE = null;
      // logically closed now: every node of this context is released and the context counts as closed; the 30 ms
      // fade-out then runs and close() follows (debug() and app-leak read the state right after unmount)
      ctxOpen = Math.max(0, ctxOpen - 1);
      contextsClosed++;
      if (pe) pe.detach();
      const vs = voices.splice(0);
      for (const v of vs) v.released = true;
      stats.nodesLive = 0;
      const fin = () => {
        for (const v of vs) { for (const s of v.sources) { try { s.onended = null; s.stop(); } catch (_) { /* ignore */ } } for (const n of v.nodes) { try { n.disconnect(); } catch (_) { /* ignore */ } } v.nodes.length = 0; }
        try { if (pe) pe.dispose(); } catch (_) { /* ignore */ }
        if (m) { for (const n of m.nodes) { try { n.disconnect(); } catch (_) { /* ignore */ } } }
        try { if (c.state !== 'closed') c.close().catch(() => {}); } catch (_) { /* ignore */ }
      };
      if (!hard && c.state === 'running') setTimeout(fin, 32); else fin();
    }

    return {
      get enabled() { return enabled; },
      get unlocked() { return unlocked; },
      unlock,
      mew,
      purr: purrFn,
      purrBreath,
      thump: thumpFn,
      cancel() { cutVoices(0.04); },
      // main calls these on visibility hidden / visible (no listeners in here)
      suspend() {
        if (hidden) return;
        hidden = true;
        if (!ctx) return;
        cutVoices(0.025);
        const want = purr.want;
        stopPurrAudio(0.025, true);
        purr.want = want;                                               // resumes on visible if still wanted
        const c = ctx;
        setTimeout(() => { if (ctx === c && hidden && c.state === 'running') c.suspend().catch(() => {}); }, 30);
      },
      resume() {
        if (!hidden) return;
        hidden = false;
        if (!ctx || !enabled || disposed) return;
        if (purr.want) { wake(); startPurrAudio(); }                   // only if a sound is due
      },
      setEnabled(b) {
        b = !!b;
        if (b === enabled) return;
        enabled = b;
        if (!b) { purr.running = false; closeCtx(false); unlocked = false; }
      },
      dispose() {
        if (disposed) return;
        closeCtx(false);
        disposed = true; unlocked = false;
      },
      debug() {
        return {
          stub: false, created: contextsCreated > 0, state: ctx ? ctx.state : 'none', unlocked, enabled, hidden, disposed,
          calls: stats.calls.slice(), purring: purr.running, purrWant: purr.want, purrLevel: +effLevel().toFixed(3), purrCapped: purr.capped,
          phases: stats.phases, thumps: stats.thumps, nodesLive: stats.nodesLive, contextsCreated, contextsClosed, deviceError,
          dropped: stats.dropped, capped: stats.capped, stolen: stats.stolen, ducked: stats.ducked,
          voices: voices.length, purrLive: purrE ? purrE.live.size : 0, purrPool: purrE ? purrE.pool.true.length + purrE.pool.false.length : 0,
          purrSynthMs: purrE ? +purrE.synthMs.toFixed(2) : 0, sampleRate: ctx ? ctx.sampleRate : 0,
        };
      },
    };
  }

  // ------------------------------------------------------------------ offline renderer (dev tools and tests only)
  // MK.Sound.render(kind, seed, opts) → Promise<Float32Array> (mono; .sr, .info and .nodes are attached to the array).
  // kind: 'mew'|'meow'|'trill'|'sleepy'|'thump'|'purr'|'purrPhase'. opts: { len, sr, level, impact, dur, peakAt,
  // levelAt: [[t, level], ...] (purr), offAt (purr off time s), breath: [[phase, dur], ...] (purr via purrBreath
  // timing), phase: 'out'|'in' + dur (purrPhase: one phase of exactly dur s) }.
  function render(kind, seed, o) {
    if (seed && typeof seed === 'object') { o = seed; seed = o.seed; }
    o = o || {};
    const sr = o.sr || 48000;
    const len = o.len || (kind === 'purr' ? 6 : kind === 'purrPhase' ? (o.dur || 0.78) + 0.3 : kind === 'meow' ? 1.2 : 0.9);
    const ctx = new OfflineAudioContext(1, Math.round(sr * len), sr);
    const m = master(ctx, !!o.limiter), r = mulberry(seed == null ? 1 : ((seed >>> 0) * 2654435761) >>> 0), t0 = 0.05;
    let info = {}, nodes = m.nodes.length;
    if (kind === 'thump') { const v = thump(ctx, m.input, t0, o.impact == null ? 1 : o.impact, r); info = v.info; nodes += v.nodes.length; }
    else if (kind === 'purrPhase') {
      const pe = purrEngine(ctx, m.input, r, null), P = R.purr;
      pe.fill(); pe.fill();
      pe.setLevel(o.level == null ? 1 : o.level, 0, 0.001);
      const l = pe.phase(t0, o.phase !== 'in', o.dur || 0.78);
      info = { len: l };
    } else if (kind === 'purr') {
      const pe = purrEngine(ctx, m.input, r, null), P = R.purr;
      let lv = o.level == null ? 1 : o.level;
      pe.setLevel(lv, t0, P.fadeIn);
      for (const [t, l] of (o.levelAt || [])) { lv = l; pe.setLevel(lv, t, 0.08); }
      const offAt = o.offAt || (len - 0.95);
      if (isFinite(offAt)) pe.fadeOut(offAt, P.fadeOut / 3);
      let t = t0 + 0.02, eg = true; const phases = [];
      const tEnd = Math.min(len - 0.05, offAt + P.fadeOut);
      pe.startFloor(t);
      while (t < tEnd) {
        pe.fill();
        const want = eg ? P.selfOut : P.selfIn;
        const l2 = pe.phase(t, eg, want), b = pe.lastBuf;
        phases.push([eg ? 'out' : 'in', +t.toFixed(3), +l2.toFixed(3), +b.f0.toFixed(2)]);
        t += l2 - P.xfade; eg = !eg;
      }
      pe.stopFloor(Math.min(len - 0.01, t));
      info = { phases, synthMs: +pe.synthMs.toFixed(2) }; nodes += 2 + phases.length * 2;
    } else {
      const k = KINDS[kind] ? kind : 'mew';
      const v = k === 'trill' ? trill(ctx, m.input, t0, r, o) : call(ctx, m.input, t0, k, r, o);
      info = v.info; nodes += v.nodes.length;
    }
    return ctx.startRendering().then((buf) => {
      const data = buf.getChannelData(0);
      data.sr = sr; data.info = info; data.nodes = nodes; data.t0 = t0;
      return data;
    });
  }

  MK.Sound = { create, render, RECIPES: R, KINDS: Object.keys(KINDS) };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
