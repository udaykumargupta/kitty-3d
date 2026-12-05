// app/overlay.js — MK.Overlay: the one <mochi-kitten> host, its closed shadow root, the canvas and the effects layer
// (SPEC §3.4). Styles only through CSSOM (no style attribute strings, no <style>), so strict-CSP pages work.
//
//   const ov = MK.Overlay.create({ sizeK })
//   ov.host, ov.canvas, ov.fx
//   ov.metrics() → { vw, vh, dpr, W, H, pxPerCm, groundY, vwCm }      (fresh values; cheap)
//   ov.setSize(sizeK)                                                  canvas css size (384×240 · k)
//   ov.place(left, top)                                                translate3d, device-px snapped, written on change
//   ov.left / ov.top                                                   last placed (snapped) values
//   ov.setInteractive(on)                                              pointer-events auto|none + cursor (grab when on)
//   ov.setCursor('grab' | 'grabbing')                                  [M3] the cursor shown while interactive (carry)
//   ov.setState(s)                                                     data-state, written on change
//   ov.fade(to, seconds)                                               opacity transition
//   ov.dispose()                                                       removes the host (idempotent)
(function (MK) {
  'use strict';

  const BASE_W = 384;
  const BASE_H = 240;

  function create(opts) {
    const doc = document;
    const host = doc.createElement('mochi-kitten');
    host.setAttribute('aria-hidden', 'true');
    const hs = host.style;
    hs.setProperty('all', 'initial');
    hs.setProperty('position', 'fixed');
    hs.setProperty('inset', '0px auto auto 0px');
    hs.setProperty('width', '0px');
    hs.setProperty('height', '0px');
    hs.setProperty('z-index', '2147483647');
    hs.setProperty('pointer-events', 'none');
    hs.setProperty('contain', 'layout style');
    hs.setProperty('display', 'block');

    const root = host.attachShadow({ mode: 'closed' });
    const canvas = doc.createElement('canvas');
    const cs = canvas.style;
    cs.setProperty('position', 'absolute');
    cs.setProperty('left', '0px');
    cs.setProperty('top', '0px');
    cs.setProperty('display', 'block');
    cs.setProperty('pointer-events', 'none');
    cs.setProperty('touch-action', 'none');
    cs.setProperty('user-select', 'none');
    cs.setProperty('-webkit-user-select', 'none');
    cs.setProperty('will-change', 'transform');
    cs.setProperty('opacity', '0');
    cs.setProperty('transition', 'opacity 0.4s ease');
    cs.setProperty('margin', '0px');
    cs.setProperty('padding', '0px');
    cs.setProperty('border', '0px none');
    const fx = doc.createElement('div');
    const fs = fx.style;
    fs.setProperty('position', 'absolute');
    fs.setProperty('left', '0px');
    fs.setProperty('top', '0px');
    fs.setProperty('width', '0px');
    fs.setProperty('height', '0px');
    fs.setProperty('pointer-events', 'none');
    root.appendChild(canvas);
    root.appendChild(fx);
    doc.documentElement.appendChild(host);

    let sizeK = (opts && opts.sizeK) || 1;
    let W = Math.round(BASE_W * sizeK), H = Math.round(BASE_H * sizeK);
    let left = NaN, top = NaN, interactive = null, stateAttr = null, disposed = false, opacity = 0;
    let cursorKind = 'grab', cursorShown = null;   // [M3] grab over the kitten, grabbing while carried (SPEC §3.4)
    function showCursor() {
      const c = interactive ? cursorKind : 'default';
      if (c === cursorShown) return;
      cursorShown = c;
      cs.setProperty('cursor', c);
    }

    function setSize(k) {
      sizeK = k > 0 ? k : 1;
      W = Math.round(BASE_W * sizeK);
      H = Math.round(BASE_H * sizeK);
      cs.setProperty('width', W + 'px');
      cs.setProperty('height', H + 'px');
      left = NaN; top = NaN;
    }
    setSize(sizeK);

    function metrics(out) {
      out = out || {};
      const de = doc.documentElement;
      const vw = (de && de.clientWidth) || window.innerWidth || 1;
      const vh = (de && de.clientHeight) || window.innerHeight || 1;
      out.vw = vw; out.vh = vh;
      out.dpr = window.devicePixelRatio || 1;
      out.W = W; out.H = H;
      out.pxPerCm = H / 25;
      out.groundY = H * 21 / 25;
      out.vwCm = vw / out.pxPerCm;
      return out;
    }

    const api = {
      host, canvas, fx,
      get left() { return left; },
      get top() { return top; },
      get W() { return W; },
      get H() { return H; },
      get opacity() { return opacity; },
      metrics,
      setSize,
      place(l, t) {
        const d = window.devicePixelRatio || 1;
        l = Math.round(l * d) / d;
        t = Math.round(t * d) / d;
        if (l === left && t === top) return;
        left = l; top = t;
        cs.setProperty('transform', `translate3d(${l}px, ${t}px, 0px)`);
      },
      setInteractive(on) {
        on = !!on;
        if (on === interactive) return;
        interactive = on;
        cs.setProperty('pointer-events', on ? 'auto' : 'none');
        showCursor();
      },
      setCursor(kind) {
        cursorKind = kind === 'grabbing' ? 'grabbing' : 'grab';
        showCursor();
      },
      get cursor() { return interactive ? cursorKind : 'default'; },
      get interactive() { return !!interactive; },
      setState(s) {
        if (s === stateAttr || disposed) return;
        stateAttr = s;
        host.setAttribute('data-state', s);
      },
      fade(to, seconds) {
        opacity = to;
        cs.setProperty('transition', `opacity ${Math.max(0, seconds || 0)}s ease`);
        cs.setProperty('opacity', String(to));
      },
      setVisible(v) { cs.setProperty('visibility', v ? 'visible' : 'hidden'); },
      dispose() {
        if (disposed) return;
        disposed = true;
        try { host.remove(); } catch (_) { /* ignore */ }
      },
    };
    return api;
  }

  MK.Overlay = { create, BASE_W, BASE_H };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
