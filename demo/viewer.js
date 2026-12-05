// demo/viewer.js — [model] model + fur + coat viewer (orbit camera, pose presets, coat/quality/page pickers).
//
// URL params (all optional):
//   coat, pose, quality, bg (white|dark|checker|article|dark-article), debug (0|1|2), freeze=1 (render once, no rAF),
//   yaw, pitch (degrees), dist (cm), target=x,y,z, fov (degrees), framing=default (use the KittenView default framing),
//   w, h (canvas CSS size; default = window), x, y (canvas CSS position), dpr (override), ui=0, ground=lift (cm)
// window.viewer = { view, pose, setPose(name), render(), info(), ready }
(function () {
  'use strict';
  const MK = globalThis.MochiKitten;
  const Q = new URLSearchParams(location.search);
  const num = (k, d) => (Q.has(k) && Q.get(k) !== '' && Number.isFinite(Number(Q.get(k))) ? Number(Q.get(k)) : d);
  const canvas = document.getElementById('c');
  const ui = {
    coat: document.getElementById('coat'), pose: document.getElementById('pose'), quality: document.getElementById('quality'),
    bg: document.getElementById('bg'), debug: document.getElementById('debug'), reset: document.getElementById('reset'),
    stats: document.getElementById('stats'),
  };
  if (Q.get('ui') === '0') document.body.classList.add('noui');

  const state = {
    coat: Q.get('coat') || 'ginger',
    poseName: Q.get('pose') || 'stand',
    quality: Q.get('quality') || 'high',
    bg: Q.get('bg') || 'white',
    debug: num('debug', 0),
    freeze: Q.get('freeze') === '1',
    framing: Q.get('framing') === 'default',
    cam: {
      yaw: num('yaw', 28), pitch: num('pitch', 8), dist: num('dist', 78),
      target: (Q.get('target') || '0,10.5,-3').split(',').map(Number), fov: num('fov', 20),
    },
  };
  const DEFAULT_CAM = JSON.parse(JSON.stringify(state.cam));

  function layout() {
    const w = num('w', 0) || window.innerWidth;
    const h = num('h', 0) || window.innerHeight;
    const dpr = num('dpr', window.devicePixelRatio || 1);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const x = num('x', Q.has('w') ? (window.innerWidth - w) / 2 : 0);
    const y = num('y', Q.has('h') ? window.innerHeight - h : 0);
    canvas.style.transform = `translate(${x}px, ${y}px)`;
    return { w, h, dpr };
  }

  let view;
  try {
    view = MK.KittenView.create(canvas, { coat: state.coat, quality: state.quality });
  } catch (e) {
    document.body.textContent = `KittenView failed: ${e.message} (${e.code || ''})`;
    throw e;
  }
  const L = layout();
  view.resize(L.w, L.h, L.dpr);
  view.setDebug(state.debug);

  // UI
  for (const c of MK.Coats.list) ui.coat.add(new Option(c.name, c.id));
  for (const n of globalThis.MochiModelPoses.names) ui.pose.add(new Option(n, n));
  ui.coat.value = state.coat; ui.pose.value = state.poseName; ui.quality.value = state.quality; ui.bg.value = state.bg;
  ui.debug.value = String(state.debug);

  function applyBg() {
    document.body.className = document.body.className.replace(/\bbg-\S+/g, '').trim();
    document.body.classList.add(`bg-${state.bg}`);
    if (Q.get('ui') === '0') document.body.classList.add('noui');
    document.getElementById('article').hidden = !/article/.test(state.bg);
  }
  applyBg();

  let pose;
  function setPose(name) {
    state.poseName = name;
    pose = globalThis.MochiModelPoses.build(name);
    globalThis.MochiModelPoses.ground(pose, name === 'dangle' ? num('ground', 2.5) : num('ground', 0));
    view.setPose(pose);
    view.setGround(0);
  }
  setPose(state.poseName);

  function applyCamera() {
    if (state.framing) { view.setCamera(null); return; }
    view.setCamera({
      yaw: state.cam.yaw * Math.PI / 180, pitch: state.cam.pitch * Math.PI / 180, dist: state.cam.dist,
      target: state.cam.target, fov: state.cam.fov,
    });
  }
  applyCamera();

  let dirty = true;
  let frames = 0;
  function render() {
    view.render();
    frames++;
    const s = view.stats();
    ui.stats.textContent = `${s.triangles.toLocaleString()} tris · ${s.shells} shells · dpr ${s.dpr} · ${s.drawCalls} draws${s.gpuMs ? ` · gpu ${s.gpuMs.toFixed(2)} ms` : ''}`;
  }
  function loop() {
    if (dirty || view.timer.enabled) { render(); dirty = false; }
    requestAnimationFrame(loop);
  }
  if (state.freeze) render();
  else requestAnimationFrame(loop);

  // interaction: orbit / zoom
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw: state.cam.yaw, pitch: state.cam.pitch }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    state.cam.yaw = drag.yaw - (e.clientX - drag.x) * 0.4;
    state.cam.pitch = Math.max(-60, Math.min(80, drag.pitch + (e.clientY - drag.y) * 0.3));
    state.framing = false;
    applyCamera(); dirty = true;
  });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.cam.dist = Math.max(12, Math.min(220, state.cam.dist * Math.exp(e.deltaY * 0.001)));
    state.framing = false;
    applyCamera(); dirty = true;
  }, { passive: false });
  window.addEventListener('resize', () => { const l = layout(); view.resize(l.w, l.h, l.dpr); dirty = true; });
  ui.coat.addEventListener('change', () => { view.setCoat(ui.coat.value); dirty = true; });
  ui.pose.addEventListener('change', () => { setPose(ui.pose.value); dirty = true; });
  ui.quality.addEventListener('change', () => { view.setQuality(ui.quality.value); const l = layout(); view.resize(l.w, l.h, l.dpr); dirty = true; });
  ui.bg.addEventListener('change', () => { state.bg = ui.bg.value; applyBg(); dirty = true; });
  ui.debug.addEventListener('change', () => { view.setDebug(Number(ui.debug.value)); dirty = true; });
  ui.reset.addEventListener('click', () => { state.cam = JSON.parse(JSON.stringify(DEFAULT_CAM)); state.framing = false; applyCamera(); dirty = true; });

  globalThis.viewer = {
    view,
    get pose() { return pose; },
    setPose(name) { setPose(name); dirty = true; if (state.freeze) render(); },
    setCoat(id) { view.setCoat(id); dirty = true; if (state.freeze) render(); },
    render,
    frames: () => frames,
    info: () => ({ ...view.stats(), pose: state.poseName, coat: view.coat.id, canvas: [canvas.width, canvas.height], live: view.liveObjects() }),
    ready: true,
  };
})();
