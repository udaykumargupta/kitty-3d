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
//   pagewalk=1        [roam] "Walk all over the page" ON (default OFF here so app-* tools keep today's kitten)
//   box=1             [roam] draw the roam box, the bottom drop band and the root page point (MK.debug.page())
//   action=page       [roam] start a page roam right after the mount (brain.request('page', { mode: 'start' }))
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
    pageWalk: q.get('pagewalk') === '1',   // [roam] explicit: the settings default is ON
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
    else if (action === 'page') pageRequest('start');
    if (q.has('t')) MK.debug.clock.step(num('t', 0), { fps: 60 });
    else if (manual) MK.debug.clock.step(1 / 60);
    if (q.get('panel') === '0') panel.classList.add('hidden');
    else buildPanel();
    if (q.get('box') === '1') boxOverlay();
    return handle;
  }

  // [roam] page-roam helpers (no-ops while the feature is not wired: MK.debug.page / brain 'page')
  const pageInfo = () => { try { return MK.debug && typeof MK.debug.page === 'function' ? MK.debug.page() : null; } catch (_) { return null; } };
  function pageRequest(mode) {
    try { return MK.debug && MK.debug.brain && MK.debug.brain.request('page', { mode }); } catch (e) { console.warn('[playground] page request', e); return false; }
  }
  PG.page = pageInfo;
  PG.pageRequest = pageRequest;
  PG.setPageWalk = (on) => { settings.pageWalk = !!on; if (PG.handle) PG.handle.update({ pageWalk: !!on }); return settings.pageWalk; };

  /** Fixed overlay (pointer-events none, under the kitten): roam box, bottom drop band, root point, eye trail. */
  function boxOverlay() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'roambox');
    const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
    const band = mk('rect', { class: 'band' });
    const box = mk('rect', { class: 'box' });
    const trail = mk('polyline', { class: 'trail' });
    const dot = mk('circle', { class: 'dot', r: 4 });
    document.body.appendChild(svg);
    const pts = [];
    const draw = () => {
      const P = pageInfo();
      if (P && P.box) {
        const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
        svg.setAttribute('width', vw); svg.setAttribute('height', vh);
        box.setAttribute('x', P.box.l); box.setAttribute('y', P.box.t);
        box.setAttribute('width', Math.max(0, P.box.r - P.box.l)); box.setAttribute('height', Math.max(0, P.box.b - P.box.t));
        if (Number.isFinite(P.bandTop)) { band.setAttribute('x', 0); band.setAttribute('y', P.bandTop); band.setAttribute('width', vw); band.setAttribute('height', Math.max(0, vh - P.bandTop)); }
        if (P.root) {
          dot.setAttribute('cx', P.root[0]); dot.setAttribute('cy', P.root[1]);
          const l = pts[pts.length - 1];
          if (!l || Math.hypot(l[0] - P.root[0], l[1] - P.root[1]) > 3) { pts.push([+P.root[0].toFixed(1), +P.root[1].toFixed(1)]); if (pts.length > 600) pts.shift(); trail.setAttribute('points', pts.map((x) => x.join(',')).join(' ')); }
        }
      }
      requestAnimationFrame(draw);
    };
    draw();
    return svg;
  }

  function button(label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', fn);
    panel.appendChild(b);
  }

  function pageLine() {
    const P = pageInfo();
    if (!P) return `page    (not wired) pageWalk=${settings.pageWalk}`;
    const f = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '-');
    return [`page    ${P.on ? 'on' : 'off'} ${P.phase || '-'} ${P.label || ''} cam t=${f(P.t, 2)}`,
      P.root ? `  root  ${f(P.root[0])},${f(P.root[1])} px  eye ${P.eye ? `${f(P.eye[0], 1)},${f(P.eye[1], 1)} cm` : '-'}` : '',
      `  rest  ${f(P.restLeft, 1)} s  first ${f(P.firstIn, 1)} s  zone ${P.lastZone || '-'}`].join('\n');
  }

  function buildPanel() {
    const pre = document.createElement('pre');
    button('Wander', () => MK.debug.request('wander'));
    button('Page walk', () => PG.setPageWalk(!settings.pageWalk));   // [roam] toggles the pageWalk setting
    button('Roam now', () => pageRequest('start'));
    button('Call home', () => pageRequest('home'));
    button('Box', () => { const e = document.querySelector('svg.roambox'); if (e) e.remove(); else boxOverlay(); });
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
          pageLine(),
        ].join('\n');
      }
      requestAnimationFrame(show);
    };
    show();
  }

  PG.ready = start().catch((e) => { console.error('[playground]', e); throw e; });
})();
