// app/effects.js — MK.Effects (SPEC §4.4, brief §1.6 / §3.10): small soft hearts while purring and a gentle "z"
// while asleep. A fixed pool of at most 6 inline-SVG nodes (3 hearts + 3 z's) in the overlay's fx layer, created on
// first use with createElementNS / setAttribute, styled only through CSSOM style.setProperty (strict-CSP safe: no
// style sheets, no style attributes from markup), moved per tick from the App's simulation clock (transform and
// opacity only), hidden when done, removed in dispose(). Deterministic for a seed under the manual clock; pauses
// with the loop; no listeners, no timers.
//
//   const fx = MK.Effects.create({ layer, enabled, seed })
//   fx.tick(dt, ctx)   ctx = { crown:{x,y}, head:{x,y} (css px in the fx layer frame = client px), side −1|1,
//                              pxPerCm, purr, level, asleep, exhale, suppress, reduced, minY, vw,
//                              cursorX? (optional: hearts start 0.45 cm away from it) }
//   fx.setEnabled(b)   false: every live particle hidden in the same call, nothing spawns
//   fx.clear()         hides every live particle
//   fx.dispose()       removes every node; idempotent
//   fx.info()          { stub:false, enabled, palette, alive, hearts, zs, nodes, spawned, writes, last:{kind,x,y,t} | null }
(function (MK) {
  'use strict';
  const SVGNS = 'http://www.w3.org/2000/svg';

  // ---------------------------------------------------------------- tuning (cm at kitten scale; × pxPerCm → css px)
  const H = {                         // hearts while purring
    first: 0.5, every: 1.15, jitter: 0.25, max: 3,
    life: 1.9, rise: 4.0, sway: 0.28, swayHz: 0.85, tilt: 9, grow: 0.3,
    size: [1.4, 1.7], minSize: 1.2, fadeIn: 0.25, fadeFrom: 0.55, alpha: 0.92,
    xJit: 0.7, away: 0.45, up: 1.2,   // spawn 1.2 cm above the crown (ear-root midpoint; the brief's 0.9 cm
                                      // started new hearts on the forehead of the A-PET sit)
  };
  const Z = {                         // z's while asleep: first 1.5 s after 'sleep', then one per exhale (an exhale
                                      // < 1.2 s after the previous z is served 1.2 s after it, so a 2.5 s breath
                                      // still gives ≥ 2 more z's within 5 s)
    first: 1.5, fallback: 2.5, minGap: 1.2, max: 3,
    life: 3.6, rise: 3.6, drift: 1.6, wob: 0.15, wobHz: 0.35, rot: [-12, 6],
    size: [0.75, 1.4], fadeIn: 0.7, fadeFrom: 0.6, alpha: 0.72,
    up: 4.6, upCrown: 2.9, side: 1.2, // spawn 4.6 cm above the head bone and >= 2.9 cm above the crown (ear roots),
                                      // whichever is higher (M4 judges: 3.7 still started on the ear tip of the
                                      // ears-up curl), 1.2 cm toward the face side
  };
  const OUT = 0.3;                    // s: live particles fade on wake / suppress / effects off (purr off: hearts finish)
  const RM = { heartEvery: 2.6, heartLife: 2.0, zEvery: 4.8, zLife: 4.2, heartUp: 1.8, zUp: 1.6, max: 1 };

  const PAL = {
    light: { heart: '#e8698b', shade: '#c94a70', rimA: '0.55', drop: '0.13', z: '#6f7f99', halo: '#ffffff', haloA: '0' },
    dark: { heart: '#f2849f', shade: '#d75a7e', rimA: '0.35', drop: '0', z: '#b9c5d9', halo: '#000000', haloA: '0.25' },
  };
  const HEART = 'M12 21 C11.5 20.6 2.5 14.6 2.5 8.3 C2.5 5.2 4.9 2.9 7.9 2.9 C9.7 2.9 11.2 3.8 12 5.2 C12.8 3.8 14.3 2.9 16.1 2.9 C19.1 2.9 21.5 5.2 21.5 8.3 C21.5 14.6 12.5 20.6 12 21 Z';
  const LOBE = 'M12 19.6 C14.6 17.5 20 13.2 20 8.6 C20 6.6 18.9 5.2 17.4 4.6 C18.6 6.4 18.2 11.5 12 19.6 Z';
  const ZPATH = 'M6.5 7 H17.5 L6.5 18 H17.5';
  const ZUNITS = 11;                  // the z path is 11 units tall
  const HUNITS = 18.1;                // the heart path spans y 2.9..21

  const ease = (u) => 1 - (1 - u) * (1 - u);
  const sstep = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  const fin = (v) => typeof v === 'number' && isFinite(v);

  // backdrop under a client point: the first page element (skipping our host) whose background-color has alpha ≥ 0.5,
  // walking up its ancestors; perceptual lightness (√ of the relative luminance) < 0.45 → dark. Once per episode.
  function backdrop(doc, x, y, host) {
    try {
      const els = doc.elementsFromPoint(x, y);
      const view = doc.defaultView;
      for (const e of els) {
        if (host && (e === host || (host.contains && host.contains(e)))) continue;
        for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
          const m = /rgba?\(([^)]+)\)/.exec(view.getComputedStyle(n).backgroundColor || '');
          if (!m) continue;
          const v = m[1].split(',').map(Number);
          if (v.length > 3 && !(v[3] >= 0.5)) continue;
          const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
          const L = 0.2126 * lin(v[0]) + 0.7152 * lin(v[1]) + 0.0722 * lin(v[2]);
          return Math.sqrt(L) < 0.45 ? 'dark' : 'light';
        }
        break;
      }
      const cs = view.getComputedStyle(doc.documentElement).colorScheme || '';   // nothing opaque: the page's scheme
      if (/^dark/.test(cs)) return 'dark';
    } catch (_) { /* ignore */ }
    return 'light';
  }

  function create(opts) {
    opts = opts || {};
    const layer = opts.layer || null;
    const doc = layer && layer.ownerDocument ? layer.ownerDocument : (typeof document !== 'undefined' ? document : null);
    let enabled = opts.enabled !== false;
    let seed = (opts.seed >>> 0) || 0x9e3779b9;
    let disposed = false;
    const pool = [];
    let zPend = false;
    let hT = -1, zT = -1, zGap = 0, zFallback = 0, spawned = 0, pal = '', writes = 0, simT = 0;
    let reducedNow = null;
    const last = { kind: '', x: 0, y: 0, t: 0 };
    let hasLast = false;
    const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return (seed % 100000) / 100000; };
    let hostEl = null;
    function host() {
      if (hostEl) return hostEl;
      try { const r = layer.getRootNode && layer.getRootNode(); hostEl = (r && r.host) || null; } catch (_) { hostEl = null; }
      return hostEl;
    }

    function el(name, attrs, parent) {
      const e = doc.createElementNS(SVGNS, name);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      if (parent) parent.appendChild(e);
      return e;
    }
    function makeNode(kind) {
      const w = doc.createElement('div');
      const s = w.style;
      s.setProperty('position', 'absolute'); s.setProperty('left', '0px'); s.setProperty('top', '0px');
      s.setProperty('width', '24px'); s.setProperty('height', '24px'); s.setProperty('margin', '0px'); s.setProperty('padding', '0px');
      s.setProperty('pointer-events', 'none'); s.setProperty('opacity', '0'); s.setProperty('visibility', 'hidden');
      s.setProperty('will-change', 'transform, opacity'); s.setProperty('transform-origin', '12px 12px');
      s.setProperty('contain', 'strict'); s.setProperty('user-select', 'none');
      const svg = el('svg', { viewBox: '0 0 24 24', width: '24', height: '24', 'aria-hidden': 'true', focusable: 'false' });
      svg.style.setProperty('display', 'block'); svg.style.setProperty('overflow', 'visible'); svg.style.setProperty('pointer-events', 'none');
      const parts = [];
      if (kind === 'heart') {
        parts.push(el('path', { d: HEART, fill: '#000', 'fill-opacity': '0.13', transform: 'translate(0 0.9)' }, svg));   // soft contact shade
        parts.push(el('path', { d: HEART, fill: '#e8698b', stroke: '#fff', 'stroke-opacity': '0.55', 'stroke-width': '1.3', 'stroke-linejoin': 'round' }, svg));
        parts.push(el('path', { d: LOBE, fill: '#c94a70', 'fill-opacity': '0.45' }, svg));                                 // shade lobe
        el('ellipse', { cx: '7.6', cy: '7.4', rx: '2.4', ry: '1.6', transform: 'rotate(-35 7.6 7.4)', fill: '#fff', 'fill-opacity': '0.5' }, svg);
      } else {
        parts.push(el('path', { d: ZPATH, fill: 'none', stroke: '#000', 'stroke-opacity': '0', 'stroke-width': '5.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, svg)); // under-stroke (dark pages)
        parts.push(el('path', { d: ZPATH, fill: 'none', stroke: '#6f7f99', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, svg));
      }
      w.appendChild(svg);
      return { w, s, parts, pal: '', kind, live: false, shown: false, t: 0, life: 1, x: 0, y: 0, k: 1, ph: 0, dir: 1, fade: 0, red: false,
        lastTf: '', lastOp: '' };
    }
    function paint(p, which) {
      const c = PAL[which], k = p.parts;
      if (p.kind === 'heart') {
        k[0].setAttribute('fill-opacity', c.drop); k[1].setAttribute('fill', c.heart); k[1].setAttribute('stroke-opacity', c.rimA);
        k[2].setAttribute('fill', c.shade);
      } else { k[0].setAttribute('stroke', c.halo); k[0].setAttribute('stroke-opacity', c.haloA); k[1].setAttribute('stroke', c.z); }
      p.pal = which;
    }
    function count(kind) { let n = 0; for (let i = 0; i < pool.length; i++) { const p = pool[i]; if (p.live && (!kind || p.kind === kind)) n++; } return n; }
    function nodesOf(kind) { let n = 0; for (let i = 0; i < pool.length; i++) if (pool[i].kind === kind) n++; return n; }
    function take(kind) {
      for (let i = 0; i < pool.length; i++) { const p = pool[i]; if (!p.live && p.kind === kind) return p; }
      if (!layer || !doc || nodesOf(kind) >= (kind === 'heart' ? H.max : Z.max)) return null;
      const p = makeNode(kind); layer.appendChild(p.w); pool.push(p); return p;
    }
    function hide(p) {
      p.live = false;
      if (p.shown) { p.s.setProperty('opacity', '0'); p.s.setProperty('visibility', 'hidden'); p.shown = false; writes += 2; }
      p.lastOp = '0';
    }
    function hideAll() { for (let i = 0; i < pool.length; i++) if (pool[i].live) hide(pool[i]); }

    function spawn(kind, ctx, red) {
      const p = take(kind); if (!p) return;
      const c = ctx.pxPerCm;
      p.live = true; p.t = 0; p.fade = 0; p.ph = rnd() * 6.283; p.dir = ctx.side < 0 ? -1 : 1; p.red = red;
      if (kind === 'heart') {
        const crown = ctx.crown;
        p.life = red ? RM.heartLife : H.life;
        const cm = Math.max(H.minSize, H.size[0] + rnd() * (H.size[1] - H.size[0]));
        p.k = cm * c / HUNITS;
        const away = fin(ctx.cursorX) ? (crown.x >= ctx.cursorX ? 1 : -1) * H.away : 0;
        p.x = crown.x + ((rnd() * 2 - 1) * H.xJit + away) * c;
        p.y = crown.y - (H.up + (red ? RM.heartUp : 0)) * c;
      } else {
        p.life = red ? RM.zLife : Z.life;
        p.k = 1;
        p.x = ctx.head.x + p.dir * Z.side * c;
        p.y = Math.min(ctx.head.y - Z.up * c, ctx.crown && fin(ctx.crown.y) ? ctx.crown.y - Z.upCrown * c : Infinity) - (red ? RM.zUp : 0) * c;
      }
      if (!pal) pal = backdrop(doc, p.x, p.y - (kind === 'heart' ? H.rise : Z.rise) * c * 0.5, host());   // where the glyph will be seen
      if (p.pal !== pal) paint(p, pal);
      p.s.setProperty('visibility', 'visible'); p.shown = true; writes++;
      p.lastTf = ''; p.lastOp = '';
      spawned++;
      last.kind = kind; last.x = p.x; last.y = p.y; last.t = simT; hasLast = true;
    }

    function place(p, ctx) {
      const c = ctx.pxPerCm, u = Math.min(1, p.t / p.life);
      let x = p.x, y = p.y, sc, rot = 0, a;
      if (p.kind === 'heart') {
        if (p.red) { sc = p.k; a = H.alpha * sstep(0, 0.2, u) * (1 - sstep(0.6, 1, u)); }
        else {
          y -= ease(u) * H.rise * c;
          const sw = Math.sin(p.ph + p.t * H.swayHz * 6.283);
          x += sw * H.sway * c; rot = sw * H.tilt;
          sc = p.k * (0.55 + 0.45 * ease(Math.min(1, p.t / H.grow)));
          a = H.alpha * Math.min(1, p.t / H.fadeIn) * (1 - sstep(H.fadeFrom, 1, u));
        }
      } else {
        const g = Z.size[0] + (Z.size[1] - Z.size[0]) * (p.red ? 0.5 : ease(u));
        sc = g * c / ZUNITS;
        if (p.red) a = Z.alpha * sstep(0, 0.15, u) * (1 - sstep(0.75, 1, u));
        else {
          y -= ease(u) * Z.rise * c;
          x += p.dir * (u * Z.drift + Math.sin(p.ph + p.t * Z.wobHz * 6.283) * Z.wob) * c;
          rot = p.dir * (Z.rot[0] + (Z.rot[1] - Z.rot[0]) * u);
          a = Z.alpha * sstep(0, Z.fadeIn / Z.life, u) * (1 - sstep(Z.fadeFrom, 1, u));
        }
      }
      if (p.fade > 0) a *= Math.max(0, 1 - p.fade / OUT);
      const half = 12 * sc;
      if (fin(ctx.vw)) x = Math.min(Math.max(x, half + 1), ctx.vw - half - 1);
      if (fin(ctx.minY)) y = Math.max(y, ctx.minY + half);
      const tf = p.red
        ? `translate3d(${(x - 12).toFixed(1)}px, ${(y - 12).toFixed(1)}px, 0px) scale(${sc.toFixed(4)})`
        : `translate3d(${(x - 12).toFixed(2)}px, ${(y - 12).toFixed(2)}px, 0px) rotate(${rot.toFixed(2)}deg) scale(${sc.toFixed(4)})`;
      const op = a.toFixed(3);
      if (tf !== p.lastTf) { p.s.setProperty('transform', tf); p.lastTf = tf; writes++; }
      if (op !== p.lastOp) { p.s.setProperty('opacity', op); p.lastOp = op; writes++; }
    }

    function tick(dt, ctx) {
      writes = 0;
      if (disposed || !ctx) return;
      dt = fin(dt) ? Math.min(Math.max(dt, 0), 0.25) : 0;
      simT += dt;
      const red = !!ctx.reduced;
      if (reducedNow !== null && red !== reducedNow) { hideAll(); hT = zT = -1; }   // live switch: clear, no mid-flight jump
      reducedNow = red;
      const okPos = fin(ctx.pxPerCm) && ctx.pxPerCm > 0;
      const purring = enabled && !ctx.suppress && !!ctx.purr && okPos && !!ctx.crown && fin(ctx.crown.x) && fin(ctx.crown.y);
      const asleep = enabled && !ctx.suppress && !!ctx.asleep && !purring && okPos && !!ctx.head && fin(ctx.head.x) && fin(ctx.head.y);
      if (!purring && !asleep && !count()) pal = '';                // episode over: re-sample next time
      // hearts: first 0.5 s after purr on, then every 1.15 ± 0.25 s (reduced: 2.6 s), ≤ 3 alive (reduced ≤ 1)
      if (purring) {
        if (hT < 0) hT = H.first;
        hT -= dt;
        if (hT <= 1e-9) {
          if (count('heart') < (red ? RM.max : H.max)) spawn('heart', ctx, red);
          hT += red ? RM.heartEvery : H.every + (rnd() * 2 - 1) * H.jitter;
          if (hT < 0) hT = 0.05;
        }
      } else hT = -1;
      // z's: first 1.5 s after sleep starts, then one per exhale (≥ 1.2 s apart; fallback timer 2.5 s); reduced: every 4.8 s
      if (asleep) {
        zGap += dt;
        if (zT < 0) { zT = Z.first; zFallback = 0; }
        let fire = false;
        if (zT > 0) { zT -= dt; if (zT <= 1e-9) { fire = true; zT = 0; } }
        else if (red) { zFallback += dt; if (zFallback >= RM.zEvery) fire = true; }
        else {
          zFallback += dt;
          if (ctx.exhale) { if (zGap >= Z.minGap) fire = true; else zPend = true; }   // an exhale too soon after the
          if (zPend && zGap >= Z.minGap) fire = true;                                  // last z rides it 1.2 s late
          if (zFallback >= Z.fallback) fire = true;
        }
        if (fire) {
          if (count('z') < (red ? RM.max : Z.max)) spawn('z', ctx, red);
          zGap = 0; zFallback = 0; zPend = false;
        }
      } else { zT = -1; zGap = 0; zFallback = 0; zPend = false; }
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (!p.live) continue;
        p.t += dt;
        if (p.kind === 'z' && !asleep) p.fade += dt;                        // woke / suppressed / disabled: quick fade
        if (p.kind === 'heart' && (!enabled || ctx.suppress)) p.fade += dt;  // purr off alone: hearts finish their life
        if (p.t >= p.life || p.fade >= OUT) { hide(p); continue; }
        place(p, ctx);
      }
    }

    return {
      tick,
      setEnabled(b) { enabled = !!b; if (!enabled) { hideAll(); hT = zT = -1; pal = ''; } },
      clear() { hideAll(); hT = zT = -1; },
      info() {
        return { stub: false, enabled, palette: pal, alive: count(), hearts: count('heart'), zs: count('z'), nodes: pool.length,
          spawned, writes, last: hasLast ? { kind: last.kind, x: last.x, y: last.y, t: last.t } : null };
      },
      dispose() {
        disposed = true;
        for (let i = 0; i < pool.length; i++) { try { pool[i].w.remove(); } catch (_) { /* ignore */ } }
        pool.length = 0;
      },
    };
  }

  MK.Effects = { create, H, Z, RM, PAL };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
