#!/usr/bin/env node
// tools/app-leak.mjs — G6: 20 mount/unmount cycles of the real App on demo/playground.html (some mid-wander, some
// mid-hover-action, some animated, some not): afterwards no host, no listeners, no live instances, GL objects freed,
// no console errors. Prints a JSON summary; exit 1 on failure.
// [M3 APP-MAIN] + cycles mid-carry (pickup + pointer held high), mid-sleep (sleep request, asleep or drowsy) and
// mid-purr (petting active at unmount): after each unmount 0 effects nodes in the fx layer (and effects.info().nodes 0
// when the real effects run), AudioContexts closed === created (page-wide constructor count + sound.debug() when real),
// sound nodesLive 0; [M4] + 30 cycles with the arrive / leave walks (mid-enter, arrived, settled), each leave stepped to its
// teardown; at the end page listeners (every add/removeEventListener on window, document and the App's
// elements) back to the count before the first mount. The loop runs with a user gesture so sound may really play.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const b = await launch({});
let ok = false;
try {
  const p = await b.newPage(`${fileUrl(path.join(ROOT, 'demo/playground.html'))}?panel=0&freeze=1`, { width: 1280, height: 800, dpr: 1 });
  await p.eval('window.__errs = []; window.addEventListener("error", (e) => __errs.push(String(e.message))); true');
  // page-wide counters: live event listeners (by target+type+fn+capture) and AudioContext constructions / closes
  await p.eval(`(() => {
    const live = new Map(); let key = 0; const ids = new WeakMap();
    const id = (o) => { if (!ids.has(o)) ids.set(o, ++key); return ids.get(o); };
    const cap = (o) => (typeof o === 'boolean' ? o : !!(o && o.capture));
    const A = EventTarget.prototype.addEventListener, R = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (t, fn, o) { if (fn) live.set(id(this) + '|' + t + '|' + id(fn) + '|' + cap(o), 1); return A.call(this, t, fn, o); };
    EventTarget.prototype.removeEventListener = function (t, fn, o) { if (fn) live.delete(id(this) + '|' + t + '|' + id(fn) + '|' + cap(o)); return R.call(this, t, fn, o); };
    window.__listeners = () => live.size;
    window.__ac = { created: 0, closed: 0 };
    const AC = window.AudioContext;
    if (AC) {
      window.AudioContext = class extends AC { constructor(...a) { super(...a); __ac.created++; } close() { __ac.closed++; return super.close(); } };
    }
    return true;
  })()`);
  await p.waitFor('window.PG && window.PG.handle', { timeout: 20000 });
  const r = await p.eval(`(async () => {
    const MK = MochiKitten, out = [];
    await PG.handle.unmount({ animate: false });
    const listeners0 = window.__listeners();
    const m3 = [];
    const kinds = ['carry', 'sleep', 'purr'];
    for (let i = 0; i < 20; i++) {
      const h = await MK.App.mount({ settings: MK.settings.normalize({ enabled: true, quality: 'medium' }), position: { x: 0.3 + (i % 5) * 0.1 }, seed: i + 1 });
      const view = MK.debug.view;
      MK.debug.clock.manual(true);
      if (i % 3 === 0) { MK.debug.hover(); MK.debug.clock.step(0.02); MK.debug.click(); }
      else if (i % 3 === 1) {   // M2: mid-dance, mid-pounceInPlace (when supported), else the brain's pick
        const want = [undefined, 'dance', 'pounceInPlace', 'roll'][i % 4];
        MK.debug.request('hover', { kind: want && MK.debug.animator.supports(want) ? want : (i % 2 ? 'dance' : undefined) });
      } else if (i % 6 === 2) { MK.debug.hover(); MK.debug.clock.step(0.02); MK.debug.click(); MK.debug.clock.step(3); window.dispatchEvent(new Event('resize')); }
      MK.debug.clock.step(0.5 + (i % 4) * 0.8, { fps: 60 });
      // [M3] every cycle also ends in one of: mid-carry, mid-sleep, mid-purr (round robin)
      const D = MK.debug, kind = kinds[i % 3], fxLayer = D.overlay.fx, snd = D.sound, fx = D.effects;
      D.vocal('meow', 0.8);   // a click voice (real sound plays: the loop runs under a user gesture)
      if (kind === 'carry') {
        const b0 = D.info().head; D.hover(b0.x + 30, b0.y); D.clock.step(1 / 60); D.request('pickup');
        for (let k = 0; k < 30; k++) { D.hover(b0.x + 30 + (k % 2) * 16, b0.y - 8 * k); D.clock.step(1 / 60); }
      } else if (kind === 'sleep') {
        D.request('sleep', { skipLoaf: true, skipCircle: true }); D.clock.step(4);
      } else {
        D.anim.setPetting(0.8); D.clock.step(2.2);
      }
      const at = { kind, state: D.anim.state, carryLive: D.info().carry ? D.info().carry.live : null, purring: D.info().pet ? D.info().pet.purring : null,
        fxNodesBefore: fxLayer ? fxLayer.childElementCount : 0 };
      const live = view.liveObjects ? JSON.stringify(view.liveObjects()) : '';
      await h.unmount({ animate: i % 4 === 0 });
      const sd = snd && typeof snd.debug === 'function' ? snd.debug() : null;
      const fi = fx && typeof fx.info === 'function' ? fx.info() : null;
      at.fxChildren = fxLayer ? fxLayer.childElementCount : 0;
      at.fxNodes = fi && !fi.stub ? fi.nodes : 0;
      at.sound = sd && !sd.stub ? { created: sd.contextsCreated, closed: sd.contextsClosed, nodesLive: sd.nodesLive, state: sd.state } : null;
      await new Promise((r) => setTimeout(r, 80));   // sound fades 30 ms, then close()
      at.ac = { ...window.__ac };
      at.ok = at.fxChildren === 0 && at.fxNodes === 0 && (!at.sound || (at.sound.nodesLive === 0 && at.sound.closed === at.sound.created));
      m3.push(at);
      const after = view.liveObjects ? view.liveObjects() : {};
      const leftGL = Object.values(after).reduce((a, v) => a + (typeof v === 'number' ? v : 0), 0);
      out.push({ i, live, leftGL, hosts: document.querySelectorAll('mochi-kitten').length, current: !!MK.App.current, debug: !!MK.debug });
    }
    // [M4 §3.14] 30 cycles with the walk in / out: unmounted mid-enter, just arrived or settled; the leave walk is stepped
    // on the manual clock until its teardown (offscreen / 2.45 s; the 2.5 s timer would catch a stuck one)
    const edge = [];
    for (let i = 0; i < 30; i++) {
      const h = await MK.App.mount({ settings: MK.settings.normalize({ enabled: true, quality: 'medium' }), position: { x: 0.02 + (i % 10) * 0.106 }, seed: 100 + i });
      const D = MK.debug, view = D.view;
      D.clock.manual(true);
      const inMode = D.info().edge.mode;
      D.clock.step([0.4, 6, 2.2][i % 3], { fps: 60, render: 'none' });
      const pr = h.unmount({ animate: true });
      const L = h.info().edge.leave;
      let n = 0;
      while (h.mounted && n < 200) { D.clock.step(1 / 60, { render: 'none' }); n++; }
      await pr;
      const after = view.liveObjects ? view.liveObjects() : {};
      const leftGL = Object.values(after).reduce((a, v) => a + (typeof v === 'number' ? v : 0), 0);
      edge.push({ i, inMode, how: L ? L.how : 'fade', endT: L ? L.endT : null, frames: n, leftGL, hosts: document.querySelectorAll('mochi-kitten').length, current: !!MK.App.current, debug: !!MK.debug });
      out.push({ i: 100 + i, live: '', leftGL, hosts: edge[i].hosts, current: edge[i].current, debug: edge[i].debug });
    }
    await new Promise((r) => setTimeout(r, 200));
    return { cycles: out, stats: { ...MK.App.stats }, m3, edge, listeners0, listeners1: window.__listeners(), ac: { ...window.__ac } };
  })()`, { timeout: 180000, userGesture: true });
  const errs = (await p.eval('window.__errs')).concat(p.errors.map((e) => e.text), p.console.filter((c) => c.type === 'error').map((c) => c.text));
  const problems = p.extensionProblems ? p.extensionProblems() : null;
  const bad = r.cycles.filter((c) => c.leftGL !== 0 || c.hosts !== 0 || c.current || c.debug);
  const m3bad = r.m3.filter((c) => !c.ok);
  const acOk = r.ac.closed === r.ac.created;
  const lisOk = r.listeners1 === r.listeners0;
  const reached = { carry: r.m3.filter((c) => c.kind === 'carry' && c.state === 'carried').length,
    sleep: r.m3.filter((c) => c.kind === 'sleep' && /sleep|drowsy|loaf|lie/.test(c.state)).length,
    purr: r.m3.filter((c) => c.kind === 'purr' && c.purring).length };
  const walks = { in: r.edge.filter((c) => c.inMode === 'enter').length, out: r.edge.filter((c) => c.how === 'offscreen' || c.how === 'deadline').length,
    fade: r.edge.filter((c) => c.how === 'fade').length, timer: r.edge.filter((c) => c.how === 'timer').length, maxFrames: Math.max(...r.edge.map((c) => c.frames)) };
  ok = bad.length === 0 && r.stats.liveListeners === 0 && r.stats.liveInstances === 0 && errs.length === 0 && m3bad.length === 0 && acOk && lisOk
    && reached.carry > 0 && reached.purr > 0;
  console.log(JSON.stringify({ ok, stats: r.stats, bad, m3bad, reached, walks, audioContexts: r.ac, listeners: { before: r.listeners0, after: r.listeners1 },
    m3: r.m3.map((c) => `${c.kind}:${c.state}${c.sound ? ` snd ${c.sound.created}/${c.sound.closed}/${c.sound.nodesLive}` : ''} fx ${c.fxNodesBefore}→${c.fxChildren}`).join(', '),
    errors: errs, sampleLive: r.cycles[0].live, problems }, null, 1));
} finally {
  await b.close();
}
process.exit(ok ? 0 : 1);
