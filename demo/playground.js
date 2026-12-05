// demo/playground.js — runs the real MK.App on a fake article page from file:// (dev only).
//
// URL params:
//   seed=N            animator + brain seed (default 7)
//   x=0..1            home position (default 0.7)
//   size=small|medium|large   coat=<id>   quality=auto|high|medium|low
//   action=wander | hover | hover:<kind>   started after mount (wander/hover go through the brain)
//   t=S               manual clock: step the simulation S seconds after the action, then render (reproducible)
//   freeze=1          manual clock, render once (no live loop)
//   panel=0           hide the debug panel (clean screenshots)
//   dark=1            dark page background
//   footer=0          hide the fixed footer bar and the page button (paws fully visible in recordings)
// window.PG = { handle, ready: Promise, step(s), info() } for tools/app-*.mjs.
(function () {
  'use strict';
  const MK = globalThis.MochiKitten;
  const q = new URLSearchParams(location.search);
  const num = (k, d) => (q.has(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : d);
  const seed = num('seed', 7) >>> 0;
  const settings = MK.settings.normalize({
    enabled: true,
    coat: q.get('coat') || 'ginger',
    size: q.get('size') || 'medium',
    quality: q.get('quality') || 'medium',
    sound: false, roam: false, effects: true,
  });
  if (q.get('dark') === '1') {   // dark=1: a dark page (recordings judge the kitten on both)
    for (const el of [document.documentElement, document.body]) { el.style.background = '#16181c'; el.style.color = '#ddd'; }
  }
  const panel = document.getElementById('panel');
  if (q.get('footer') === '0') {
    for (const sel of ['footer.bar', '#pagebtn']) { const el = document.querySelector(sel); if (el) el.style.display = 'none'; }
  }
  let pageClicks = 0;
  document.addEventListener('click', (e) => {
    if (e.target && (e.target.localName === 'mochi-kitten' || (e.target.closest && e.target.closest('#panel')))) return;
    pageClicks++;
    const el = document.getElementById('pageclicks');
    if (el) el.textContent = String(pageClicks);
  });
  window.__pageClicks = () => pageClicks;

  const PG = { handle: null, info: () => (PG.handle ? PG.handle.info() : null), step: (s) => MK.debug.clock.step(s) };
  window.PG = PG;

  async function start() {
    const handle = await MK.App.mount({ settings, position: { x: num('x', 0.7), facing: 0 }, seed, onPositionChange() {} });
    PG.handle = handle;
    MK.debug.seed(seed);
    const manual = q.has('t') || q.get('freeze') === '1';
    if (manual) MK.debug.clock.manual(true);
    const action = q.get('action');
    if (action === 'wander') MK.debug.request('wander');
    else if (action && action.startsWith('hover')) MK.debug.request('hover', { kind: action.split(':')[1] });
    if (q.has('t')) MK.debug.clock.step(num('t', 0), { fps: 60 });
    else if (manual) MK.debug.clock.step(1 / 60);
    if (q.get('panel') === '0') panel.classList.add('hidden');
    else buildPanel();
    return handle;
  }

  function button(label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', fn);
    panel.appendChild(b);
  }

  function buildPanel() {
    const pre = document.createElement('pre');
    button('Wander', () => MK.debug.request('wander'));
    button('Hover action', () => MK.debug.request('hover'));
    for (const s of ['small', 'medium', 'large']) button(s[0].toUpperCase(), () => PG.handle.update({ size: s }));
    button('Coat', () => {
      const ids = (MK.COATS || []).map((c) => c.id);
      const i = ids.indexOf(settings.coat);
      settings.coat = ids[(i + 1) % ids.length] || 'ginger';
      PG.handle.update({ coat: settings.coat });
    });
    for (const ql of ['high', 'medium', 'low']) button(ql, () => PG.handle.update({ quality: ql }));
    button('Manual', () => MK.debug.clock.manual(!(PG.info().clock.manual)));
    button('Step 1/30', () => MK.debug.clock.step(1 / 30));
    button('Remount', async () => {
      await PG.handle.unmount({ animate: true });
      PG.handle = await MK.App.mount({ settings, position: { x: num('x', 0.7), facing: 0 }, seed: seed + 1 });
    });
    panel.appendChild(pre);
    const show = () => {
      const i = PG.info();
      if (i) {
        pre.textContent = [
          `label   ${i.state}`,
          `anim    ${i.anim.state} x=${i.anim.x.toFixed(1)} yaw=${(i.anim.facing * 57.3).toFixed(0)}° ${i.anim.busy ? 'busy' : ''}`,
          `home    ${i.home.x.toFixed(1)} cm (${i.home.frac.toFixed(2)})`,
          `hover   over=${i.hover.over} dwell=${i.hover.dwell.toFixed(2)} ${i.hover.action || ''} x${i.hover.extras}`,
          `wander  ${i.wander.active ? `${i.wander.t.toFixed(1)} s ${i.wander.phase || ''}` : '-'} ${i.wander.mode || ''}`,
          i.wander.last ? `  last  homeT=${(i.wander.last.homeT ?? NaN).toFixed(2)} done=${i.wander.last.doneT.toFixed(2)} err=${i.wander.last.homeErrCm.toFixed(2)}` : '',
          `fps ${i.fps}  cpu ${i.frame.cpuMs} ms  ${i.quality}`,
        ].join('\n');
      }
      requestAnimationFrame(show);
    };
    show();
  }

  PG.ready = start().catch((e) => { console.error('[playground]', e); throw e; });
})();
