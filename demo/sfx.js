// demo/sfx.js — dev-only bench for MK.Sound and MK.Effects: buttons for a human listener / viewer, plus helpers used
// by tools/sfx-unit.mjs (window.__snd, window.__render, window.__recreate).
(function () {
  'use strict';
  const MK = globalThis.MochiKitten;
  let snd = MK.Sound.create({ enabled: true, seed: 1 });
  window.__snd = () => snd;
  window.__recreate = (en, seed) => { try { snd.dispose(); } catch (_) { /* ignore */ } snd = MK.Sound.create({ enabled: en !== false, seed: seed || 1 }); return true; };
  function b64(f32) {
    const u = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  window.__render = async (kind, seed, opts) => {
    const t = performance.now();
    const f = await MK.Sound.render(kind, seed, opts);
    return { data: b64(f), sr: f.sr, nodes: f.nodes, info: f.info, t0: f.t0, renderMs: +(performance.now() - t).toFixed(1) };
  };
  const $ = (id) => document.getElementById(id);
  if (!$('dbg')) return;
  document.addEventListener('pointerdown', () => snd.unlock(), true);
  document.querySelectorAll('button[data-k]').forEach((b) => b.addEventListener('click', () => snd.mew(b.dataset.k, { level: 1 })));
  $('thump').addEventListener('click', () => snd.thump(1));
  // a stand-in for the animator's breath clock while purring (exhale 0.78 s, inhale 0.58 s)
  let breathT = 0, breathOut = true, purring = false;
  $('purr').addEventListener('click', (e) => {
    purring = e.currentTarget.getAttribute('aria-pressed') !== 'true';
    e.currentTarget.setAttribute('aria-pressed', String(purring));
    snd.purr(purring, 0.35 + 0.65 * +$('lvl').value); breathT = 0; breathOut = true;
  });
  $('en').addEventListener('change', (e) => snd.setEnabled(e.currentTarget.checked));
  $('cancel').addEventListener('click', () => snd.cancel());
  $('hide').addEventListener('click', () => { snd.suspend(); setTimeout(() => snd.resume(), 2000); });
  // effects: the crown follows a slow figure-eight inside the stage box
  const stage = $('stage'), fx = MK.Effects.create({ layer: stage, enabled: true, seed: 7 });
  const tog = (id) => $(id).addEventListener('click', (e) => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', String(on)); });
  tog('hearts'); tog('zs');
  $('fxen').addEventListener('change', (e) => fx.setEnabled(e.currentTarget.checked));
  const ctx = { crown: { x: 0, y: 0 }, head: { x: 0, y: 0 }, side: 1, pxPerCm: 9.6, purr: false, level: 0.8, asleep: false, exhale: false,
    suppress: false, reduced: false, minY: 2, vw: 0 };
  let last = performance.now(), t = 0, fxBreath = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; t += dt;
    const w = stage.clientWidth, h = stage.clientHeight;
    ctx.crown.x = w / 2 + Math.sin(t * 0.3) * w * 0.25; ctx.crown.y = h - 40;
    ctx.head.x = ctx.crown.x; ctx.head.y = ctx.crown.y + 8; ctx.vw = w;
    $('crown').style.left = ctx.crown.x + 'px'; $('crown').style.top = ctx.crown.y + 'px';
    ctx.purr = $('hearts').getAttribute('aria-pressed') === 'true';
    ctx.asleep = $('zs').getAttribute('aria-pressed') === 'true';
    ctx.reduced = $('red').checked;
    fxBreath += dt; ctx.exhale = false; if (fxBreath >= 2.4) { fxBreath = 0; ctx.exhale = true; }
    fx.tick(dt, ctx);
    if (purring) {
      breathT -= dt;
      if (breathT <= 0) { const d = breathOut ? 0.78 : 0.58; snd.purrBreath(breathOut ? 'out' : 'in', d, 0.35 + 0.65 * +$('lvl').value); breathT += d; breathOut = !breathOut; }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  setInterval(() => { const d = snd.debug(); d.calls = d.calls.slice(-4); $('dbg').textContent = JSON.stringify({ sound: d, fx: fx.info() }, null, 1); }, 300);
})();
