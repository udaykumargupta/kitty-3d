// demo/motion.js — [motion] gait/posture lab. Renders MK.Animator on the real furry kitten (MK.KittenView) or, if
// that is unavailable, as shaded capsules; draws a ground grid, foot-contact markers and foot trails on a 2D
// overlay (positions from view.project / our own projection).
// URL: ?seed=1&action=walkTo&x=40&gait=walk&t=3&freeze=1&view=side|front|three-quarter|top&render=fur|capsule|both
//      ?action=wander&seed=3&minX=-45&maxX=45 (motion-m1 click → wander), ?action=dance (hover actions: dance, pawLifts, …)
// window.lab = { anim, view, reset(seed), request(a, o), step(sec), render(), setView(name), shoot(name) → strip size,
//                SEQUENCES, info() }
(function () {
  'use strict';
  const MK = globalThis.MochiKitten;
  const S = MK.Skeleton;
  const Q = new URLSearchParams(location.search);
  const sk = S.get();
  const I = sk.index;
  const DT = 1 / 60;
  const PAWS = [I.fingersL, I.fingersR, I.toesL, I.toesR];
  const PAWCOL = ['#e0602a', '#2a8be0', '#e0a82a', '#2ac0a0'];

  const glc = document.getElementById('gl');
  const ov = document.getElementById('ov');
  const ctx = ov.getContext('2d');
  const VIEWS = {
    side: { yaw: 0, pitch: 0.1, dist: 78, target: [-2, 9, 0], fov: 20 },
    front: { yaw: Math.PI / 2, pitch: 0.1, dist: 78, target: [0, 9, 0], fov: 20 },
    'three-quarter': { yaw: 0.65, pitch: 0.16, dist: 72, target: [0, 10, 0], fov: 20 },
    top: { yaw: 0.3, pitch: 1.0, dist: 120, target: [0, 4, 0], fov: 20 },
  };
  const st = {
    seed: +(Q.get('seed') || 1), view: Q.get('view') || 'side', render: Q.get('render') || 'fur',
    trails: true, follow: true, cx: 0, speed: 1, paused: false, look: false, pet: false, mouse: null,
    cam: null, coat: Q.get('coat') || 'ginger', bg: Q.get('bg') || null,
  };
  let view = null;
  try {
    if (MK.KittenView && MK.KittenView.supported() && MK.MeshData) view = MK.KittenView.create(glc, { coat: st.coat, quality: 'high' });
  } catch (e) { console.warn('[Mochi] lab: KittenView unavailable, using capsules', e); view = null; }
  if (!view && st.render !== 'capsule') st.render = 'capsule';

  let anim, simTime = 0, events = [];
  const trail = [[], [], [], []];
  const contacts = [];
  const rpose = S.createPose(sk);
  const W = new Float32Array(16 * sk.count);

  function reset(seed) {
    st.seed = seed == null ? st.seed : seed;
    anim = MK.Animator.create({ seed: st.seed, reducedMotion: Q.get('reduced') === '1' });
    anim.setBounds(Q.has('minX') ? +Q.get('minX') : -45, Q.has('maxX') ? +Q.get('maxX') : 45);   // wander needs real bounds
    anim.setPosition(0, 0);
    simTime = 0; events = [];
    for (const t of trail) t.length = 0;
    contacts.length = 0;
    anim.on('footstep', (e) => { events.push({ t: simTime, e: 'footstep', leg: e.leg }); });
    anim.on('land', (e) => { events.push({ t: simTime, e: 'land', impact: e.impact }); });
    anim.on('mouth', (e) => { events.push({ t: simTime, e: 'mouth', kind: e.kind }); });
    anim.on('state', (e) => { events.push({ t: simTime, e: 'state', from: e.from, to: e.to }); });
    lab.anim = anim;
    return anim;
  }

  function stepSim(sec) {
    const n = Math.round(sec / DT);
    for (let i = 0; i < n; i++) {
      if (st.look && st.mouse) anim.setLookTarget(st.mouse);
      anim.setPetting(st.pet ? 0.8 : 0);
      anim.update(DT);
      simTime += DT;
      recordTrails();
    }
  }
  function recordTrails() {
    const w = anim.world;
    for (let i = 0; i < 4; i++) {
      const o = 16 * PAWS[i];
      const tr = trail[i];
      tr.push(w[o + 12], w[o + 13], w[o + 14], anim.gait.legs[i].planted ? 1 : 0);
      if (tr.length > 4 * 240) tr.splice(0, 4);
    }
  }

  // ---------------------------------------------------------------- camera / projection
  function camera() { return st.cam || VIEWS[st.view] || VIEWS.side; }
  function applyCamera() { if (view) view.setCamera(camera()); }
  // own projection (capsule mode without KittenView) — same parametrisation as view.setCamera
  function project(p, out) {
    if (view) { const r = view.project(p); out[0] = r[0]; out[1] = r[1]; out[2] = r[2]; return out; }
    const c = camera();
    const cw = ov.clientWidth, ch = ov.clientHeight;
    const ex = c.target[0] + c.dist * Math.cos(c.pitch) * Math.sin(c.yaw);
    const ey = c.target[1] + c.dist * Math.sin(c.pitch);
    const ez = c.target[2] + c.dist * Math.cos(c.pitch) * Math.cos(c.yaw);
    // camera basis
    let fx = c.target[0] - ex, fy = c.target[1] - ey, fz = c.target[2] - ez;
    const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
    let rx = -fz, rz = fx; const rl = Math.hypot(rx, rz); rx /= rl; rz /= rl;
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
    const dx = p[0] - ex, dy = p[1] - ey, dz = p[2] - ez;
    const zc = dx * fx + dy * fy + dz * fz;
    const xc = dx * rx + dz * rz, yc = dx * ux + dy * uy + dz * uz;
    const f = (ch / 2) / Math.tan(c.fov * Math.PI / 360);
    out[0] = cw / 2 + xc / zc * f; out[1] = ch / 2 - yc / zc * f; out[2] = zc;
    return out;
  }

  // ---------------------------------------------------------------- rendering
  function offsetX() { return st.follow ? anim.position.x : st.cx; }
  function render() {
    const ox = offsetX();
    S.copyPose(rpose, anim.pose);
    rpose.pos[0] -= ox;
    if (view) {
      applyCamera();
      view.setPose(rpose);
      view.setGround(0);
      if (st.render !== 'capsule') view.render();
      else clearGL();
    }
    drawOverlay(ox);
  }
  function clearGL() {
    const gl = view && view.gl;
    if (gl) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
  }
  const pa = [0, 0, 0], pb = [0, 0, 0], v3 = [0, 0, 0];
  function drawOverlay(ox) {
    const cw = ov.clientWidth, ch = ov.clientHeight, dpr = window.devicePixelRatio || 1;
    if (ov.width !== Math.round(cw * dpr)) { ov.width = Math.round(cw * dpr); ov.height = Math.round(ch * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    // ground grid (5 cm), scrolls with the kitten in follow mode
    ctx.lineWidth = 1;
    const g0 = Math.floor((ox - 60) / 5) * 5;
    for (let x = g0; x <= ox + 60; x += 5) {
      project([x - ox, 0, -15], pa); project([x - ox, 0, 15], pb);
      ctx.strokeStyle = x % 25 === 0 ? 'rgba(90,70,50,0.35)' : 'rgba(90,70,50,0.13)';
      ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
    }
    for (let z = -15; z <= 15; z += 5) {
      project([-60, 0, z], pa); project([60, 0, z], pb);
      ctx.strokeStyle = z === 0 ? 'rgba(90,70,50,0.35)' : 'rgba(90,70,50,0.13)';
      ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
    }
    if (st.render !== 'fur') drawCapsules(ox);
    // foot trails + contact markers
    if (st.trails) {
      for (let i = 0; i < 4; i++) {
        const tr = trail[i];
        ctx.strokeStyle = PAWCOL[i]; ctx.lineWidth = 1.2; ctx.globalAlpha = 0.6;
        ctx.beginPath();
        for (let k = 0; k < tr.length; k += 4) {
          project([tr[k] - ox, tr[k + 1], tr[k + 2]], pa);
          if (k === 0) ctx.moveTo(pa[0], pa[1]); else ctx.lineTo(pa[0], pa[1]);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        // planted footprints (dots where stance happened)
        ctx.fillStyle = PAWCOL[i];
        for (let k = 0; k < tr.length; k += 16) {
          if (tr[k + 3]) { project([tr[k] - ox, 0.02, tr[k + 2]], pa); ctx.globalAlpha = 0.35; ctx.fillRect(pa[0] - 1.5, pa[1] - 1.5, 3, 3); }
        }
        ctx.globalAlpha = 1;
      }
    }
    const w = anim.world;
    for (let i = 0; i < 4; i++) {
      const o = 16 * PAWS[i];
      const L = anim.gait.legs[i];
      project([w[o + 12] - ox, w[o + 13], w[o + 14]], pa);
      ctx.beginPath(); ctx.arc(pa[0], pa[1], L.planted && w[o + 13] < 1.0 ? 4.5 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = L.planted && w[o + 13] < 1.0 ? PAWCOL[i] : 'rgba(255,255,255,0.9)';
      ctx.strokeStyle = PAWCOL[i]; ctx.lineWidth = 1.5;
      ctx.fill(); ctx.stroke();
    }
  }
  function drawCapsules(ox) {
    const w = anim.world;
    const items = [];
    for (let i = 1; i < sk.count; i++) {
      if (/^(lid|tongue)/.test(sk.names[i])) continue;
      const a = [w[16 * i + 12] - ox, w[16 * i + 13], w[16 * i + 14]];
      S.tailWorld(sk, w, i, v3);
      const b = [v3[0] - ox, v3[1], v3[2]];
      const A = project(a, [0, 0, 0]), B = project(b, [0, 0, 0]);
      const r = Math.max(0.35, sk.radius[i] * 0.75);
      const px = (ov.clientHeight / 2) / Math.tan(camera().fov * Math.PI / 360) / Math.max(1, (A[2] + B[2]) / 2);
      items.push({ A, B, z: (A[2] + B[2]) / 2, rp: r * px, side: sk.side[i] });
    }
    items.sort((p, q) => q.z - p.z);
    ctx.lineCap = 'round';
    for (const it of items) {
      const shade = it.side < 0 ? 0.78 : it.side > 0 ? 1 : 0.9;
      ctx.strokeStyle = `rgba(${Math.round(205 * shade)},${Math.round(140 * shade)},${Math.round(95 * shade)},0.85)`;
      ctx.lineWidth = Math.max(1.5, it.rp * 2);
      ctx.beginPath(); ctx.moveTo(it.A[0], it.A[1]); ctx.lineTo(it.B[0], it.B[1]); ctx.stroke();
      ctx.strokeStyle = 'rgba(60,40,25,0.5)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(it.A[0], it.A[1]); ctx.lineTo(it.B[0], it.B[1]); ctx.stroke();
    }
  }

  // ---------------------------------------------------------------- layout & loop
  function layout() {
    const r = glc.getBoundingClientRect();
    if (view) view.resize(Math.max(1, r.width), Math.max(1, r.height), window.devicePixelRatio || 1);
  }
  let last = 0;
  function loop(ts) {
    const dt = last ? Math.min(0.05, (ts - last) / 1000) : DT;
    last = ts;
    if (!st.paused) stepSim(dt * st.speed);
    render();
    info();
    requestAnimationFrame(loop);
  }
  function info() {
    const el = document.getElementById('info');
    if (!el) return;
    el.textContent = `t=${simTime.toFixed(2)}s · ${anim.state} · x=${anim.position.x.toFixed(1)} y=${anim.position.y.toFixed(1)} · facing ${(anim.facing * 180 / Math.PI).toFixed(0)}° · gait ${anim.gait.gaitName} ${anim.gait.freq.toFixed(2)} Hz`;
  }

  // ---------------------------------------------------------------- filmstrips
  // Each sequence: setup(a) at t=0, optional script [[time, fn]], frames: array of times or a fn(a) → times,
  // cam (view name or camera object), follow (bool) or cx.
  const SEQUENCES = {
    walk: {
      title: 'Walk — one cycle (side)', cam: 'side', follow: true,
      setup(a) { a.setPosition(-60, 0); a.request('walkTo', { x: 120 }); },
      frames(a) { stepTo(2.6); const T = 1 / a.gait.freq; return range(8, (k) => 2.6 + k * T / 8); },
    },
    trot: {
      title: 'Trot — one cycle (side)', cam: 'side', follow: true,
      setup(a) { a.setPosition(-60, 0); a.request('walkTo', { x: 300, gait: 'trot' }); },
      frames(a) { stepTo(2.0); const T = 1 / a.gait.freq; return range(8, (k) => 2.0 + k * T / 8); },
    },
    walkFront: {
      title: 'Walk — three-quarter view', cam: 'three-quarter', follow: true,
      setup(a) { a.setPosition(-60, 0); a.request('walkTo', { x: 120 }); },
      frames(a) { stepTo(2.6); const T = 1 / a.gait.freq; return range(4, (k) => 2.6 + k * T / 4); },
    },
    sitdown: {
      title: 'Sit down (from stand, facing right)', cam: 'side', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('walkTo', { x: 4, face: false }); },
      script: [[1.2, (a) => a.request('sit')]],
      frames: [1.2, 1.4, 1.6, 1.8, 2.0, 2.25, 2.5, 3.0],
    },
    standup: {
      title: 'Stand up (from sit)', cam: 'side', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('walkTo', { x: 4, face: false }); },
      script: [[1.0, (a) => a.request('sit')], [3.5, (a) => a.request('stand')]],
      frames: [3.5, 3.65, 3.8, 3.95, 4.1, 4.3, 4.6, 5.0],
    },
    sitFront: {
      title: 'Sit (facing the viewer) + idle life', cam: 'side', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('sit'); },
      frames: [2, 3, 4, 5],
    },
    loafsleep: {
      title: 'Loaf → sleep (three-quarter)', cam: 'three-quarter', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('sleep'); },
      frames: [0.3, 0.8, 1.4, 2.2, 3.4, 4.4, 5.2, 7.0],
    },
    groom: {
      title: 'Groom (three-quarter)', cam: 'three-quarter', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('groom'); },
      frames: [0.4, 1.2, 1.7, 2.0, 2.6, 3.3, 4.0, 4.9],
    },
    stretch: {
      title: 'Stretch + yawn (side, facing right)', cam: 'side', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('walkTo', { x: 4, face: false }); },
      script: [[1.0, (a) => a.request('stretch')]],
      frames: [1.0, 1.5, 2.0, 2.5, 2.9, 3.3, 3.9, 4.6],
    },
    pounce: {
      title: 'Crouch → wiggle → pounce → land (side, fixed camera)', cam: { yaw: 0, pitch: 0.1, dist: 150, target: [12, 9, 0], fov: 20 }, follow: false, cx: 0,
      setup(a) { a.setPosition(-10, 0); a.request('walkTo', { x: -8, face: false }); },
      script: [[0.9, (a) => a.request('pounce', { x: 25 })]],
      frames(a) { return [1.0, 1.5, 2.0, 0, 0, 0, 0, 0]; },
      dynamic: true,
    },
    carried: {
      title: 'Carried by the scruff, swinging (drag left/right)', cam: { yaw: 0.25, pitch: 0.08, dist: 150, target: [0, 18, 0], fov: 20 }, follow: false, cx: 0,
      setup(a) { a.setPosition(0, 0); a.request('pickup'); },
      script: range(120, (k) => [0.1 + k / 60, (a) => a.dragTo(Math.sin((0.1 + k / 60) * 4.0) * 12 * Math.min(1, k / 30), 30)]),
      frames: [0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4],
    },
    drop: {
      title: 'Drop → fall → land → sit', cam: { yaw: 0.25, pitch: 0.08, dist: 150, target: [0, 15, 0], fov: 20 }, follow: false, cx: 0,
      setup(a) { a.setPosition(0, 0); a.request('pickup'); },
      script: [[0.2, (a) => a.dragTo(0, 34)], [0.8, (a) => a.request('drop')]],
      frames: [0.75, 0.85, 0.95, 1.02, 1.1, 1.25, 1.6, 2.6],
    },
    enter: {
      title: 'Enter from the left, settle, face the viewer', cam: { yaw: 0, pitch: 0.1, dist: 190, target: [-25, 10, 0], fov: 20 }, follow: false, cx: 0,
      setup(a) { a.request('enter', { fromX: -70, toX: 0 }); },
      frames: [0.2, 0.8, 1.4, 2.0, 2.6, 3.2, 4.0, 5.0],
    },
    pet: {
      title: 'Petting response (sitting): lean, eyes half closed, kneading', cam: 'three-quarter', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('sit'); },
      script: [[1.5, () => { st.pet = true; }]],
      frames: [1.4, 2.2, 3.0, 4.0, 5.6, 6.0, 6.4, 6.8],
    },
    meow: {
      title: 'Meow · mew · trill · slow blink · shake', cam: 'three-quarter', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('sit'); },
      script: [[1.5, (a) => a.request('meow', { kind: 'meow' })], [2.6, (a) => a.request('meow', { kind: 'trill' })], [3.4, (a) => a.request('slowBlink')], [5.2, (a) => a.request('shake')]],
      frames: [1.75, 1.9, 2.75, 3.95, 4.3, 5.35, 5.45, 5.6],
    },
    batknead: {
      title: 'Bat (standing) · knead (sitting)', cam: 'three-quarter', follow: true,
      setup(a) { a.setPosition(0, 0); },
      script: [[0.6, (a) => a.request('bat', { x: 8, y: 12 })], [1.8, (a) => a.request('knead')]],
      frames: [0.75, 0.9, 1.0, 1.15, 3.4, 3.7, 4.0, 4.3],
    },
    turn: {
      title: 'Turn in place by stepping (top)', cam: 'top', follow: true,
      setup(a) { a.setPosition(0, 0); a.request('walkTo', { x: -30 }); },
      frames: [0.1, 0.35, 0.6, 0.85, 1.1, 1.4, 1.8, 2.4],
    },
  };
  function range(n, f) { const r = []; for (let i = 0; i < n; i++) r.push(f(i)); return r; }
  let script = [];
  function stepTo(t) {
    while (simTime < t - 1e-6) {
      while (script.length && script[0][0] <= simTime + 1e-6) script.shift()[1](anim);
      stepSim(DT);
    }
  }

  const strip = document.getElementById('strip');
  async function shoot(name, opts = {}) {
    const seq = SEQUENCES[name];
    if (!seq) throw new Error('no sequence ' + name);
    const cols = opts.cols || 4, cw = opts.cellW || 420, chh = opts.cellH || 300;
    document.body.classList.add('strip-mode');
    // the GL/overlay canvases are rendered off-screen at cell size, then copied into the strip
    const stage = document.getElementById('stage');
    stage.style.display = 'block'; stage.style.position = 'fixed'; stage.style.left = '-5000px'; stage.style.top = '0';
    stage.style.width = cw + 'px'; stage.style.height = chh + 'px';
    layout();
    st.pet = false;
    reset(opts.seed || st.seed);
    st.cam = typeof seq.cam === 'string' ? VIEWS[seq.cam] : seq.cam;
    st.follow = seq.follow !== false; st.cx = seq.cx || 0;
    script = (seq.script || []).slice().sort((p, q) => p[0] - q[0]);
    seq.setup(anim);
    let frames = typeof seq.frames === 'function' ? seq.frames(anim) : seq.frames;
    if (name === 'pounce') {
      // sample the interesting moments: wiggle, launch, apex, front paws touch, absorb, recover
      const tl = []; let tLaunch = 0, tLand = 0;
      const save = { simTime };
      stepTo(0.9);
      while (simTime < 6) { stepTo(simTime + DT); if (!tLaunch && anim.state === 'pounce' && anim.position.y > 0.05) tLaunch = simTime; if (tLaunch && !tLand && anim.position.y <= 0 && simTime > tLaunch + 0.05) { tLand = simTime; break; } }
      reset(opts.seed || st.seed); script = (seq.script || []).slice(); seq.setup(anim);
      const air = tLand - tLaunch;
      frames = [1.0, tLaunch - 0.35, tLaunch - 0.02, tLaunch + air * 0.3, tLaunch + air * 0.6, tLand - 0.01, tLand + 0.12, tLand + 0.8];
      void save; void tl;
    }
    const rows = Math.ceil(frames.length / cols);
    const dpr = window.devicePixelRatio || 1;
    strip.hidden = false;
    strip.width = Math.round(cols * cw * dpr); strip.height = Math.round((rows * chh + 34) * dpr);
    strip.style.width = cols * cw + 'px'; strip.style.height = rows * chh + 34 + 'px';
    const sc = strip.getContext('2d');
    sc.setTransform(dpr, 0, 0, dpr, 0, 0);
    sc.fillStyle = st.bg === 'dark' ? '#1d1b19' : '#f6f3ee'; sc.fillRect(0, 0, cols * cw, rows * chh + 34);
    sc.fillStyle = st.bg === 'dark' ? '#eee' : '#2b2622'; sc.font = '600 16px system-ui, sans-serif';
    sc.fillText(seq.title + (opts.suffix || ''), 10, 22);
    const log = [];
    for (let k = 0; k < frames.length; k++) {
      stepTo(frames[k]);
      render();
      const x = (k % cols) * cw, y = 34 + Math.floor(k / cols) * chh;
      sc.drawImage(glc, x, y, cw, chh);
      sc.drawImage(ov, x, y, cw, chh);
      sc.strokeStyle = 'rgba(0,0,0,0.12)'; sc.strokeRect(x + 0.5, y + 0.5, cw - 1, chh - 1);
      sc.fillStyle = 'rgba(43,38,34,0.85)'; sc.font = '12px system-ui, sans-serif';
      sc.fillText(`t=${simTime.toFixed(2)}s  ${anim.state}`, x + 8, y + 16);
      log.push({ t: +simTime.toFixed(3), state: anim.state, x: +anim.position.x.toFixed(2), y: +anim.position.y.toFixed(2) });
      await new Promise((r) => setTimeout(r, 0));
    }
    return { width: cols * cw, height: rows * chh + 34, frames: log, events: events.slice(0, 200) };
  }

  // ---------------------------------------------------------------- UI
  const lab = {
    anim: null, get view() { return view; }, reset, request: (a, o) => anim.request(a, o), step: stepSim, render, shoot, SEQUENCES,
    setView(name) { st.view = name; st.cam = null; }, info: () => ({ state: anim.state, t: simTime, x: anim.position.x, renderer: view ? 'KittenView' : 'capsules' }),
    st,
  };
  window.lab = lab;
  reset(st.seed);
  layout();
  window.addEventListener('resize', layout);

  const acts = document.getElementById('actions');
  const ACTIONS = [
    ['sit'], ['stand'], ['loaf'], ['sleep'], ['wake'], ['groom'], ['stretch'], ['yawn'], ['knead'], ['slowBlink'], ['shake'],
    ['meow', { kind: 'meow' }, 'meow'], ['meow', { kind: 'mew' }, 'mew'], ['meow', { kind: 'trill' }, 'trill'],
    ['walkTo', () => ({ x: anim.position.x + (anim.position.x > 0 ? -40 : 40) }), 'walk ±40'],
    ['walkTo', () => ({ x: anim.position.x + (anim.position.x > 0 ? -70 : 70), gait: 'trot' }), 'trot ±70'],
    ['crouch'], ['pounce', () => ({ x: anim.position.x + 30 * (Math.sin(anim.facing) >= 0 ? 1 : -1) })],
    ['bat', () => ({ x: anim.position.x + 8, y: 12 })], ['pickup'], ['drop'],
    ['enter', () => ({ fromX: -60, toX: 0 })], ['exit', () => ({ toX: 70 })],
    // motion-m1: click → wander (home = where it is now), hover actions
    ['wander', () => ({ homeX: anim.position.x, seed: Math.floor(Math.random() * 1e6), lookAt: [anim.position.x + 6, 14, 18] }), 'wander (click)'],
    ['dance', () => ({ look: [anim.position.x + 6, 12, 18] })], ['pawLifts'], ['headTilt', () => ({ look: [anim.position.x + 6, 12, 18] })],
    ['bat', () => ({ look: [anim.position.x + 6, 10, 18] })], ['perk'], ['sniff'], ['lookAround'], ['lookAbout'],
  ];
  for (const [a, o, label] of ACTIONS) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label || a;
    b.addEventListener('click', () => { const op = typeof o === 'function' ? o() : o; anim.request(a, op); });
    acts.appendChild(b);
  }
  const $ = (id) => document.getElementById(id);
  $('view').value = st.view; $('render').value = st.render;
  $('view').addEventListener('change', (e) => { st.view = e.target.value; st.cam = null; });
  $('render').addEventListener('change', (e) => { st.render = e.target.value; });
  $('speed').addEventListener('change', (e) => { st.speed = +e.target.value; });
  $('trails').addEventListener('change', (e) => { st.trails = e.target.checked; });
  $('look').addEventListener('change', (e) => { st.look = e.target.checked; if (!st.look) anim.setLookTarget(null); });
  $('pet').addEventListener('change', (e) => { st.pet = e.target.checked; });
  $('pause').addEventListener('click', () => { st.paused = !st.paused; $('pause').textContent = st.paused ? 'Play' : 'Pause'; });
  ov.parentElement.addEventListener('pointermove', (e) => {
    // map the cursor onto the plane z = 0 in front of the kitten (rough: screen → stage via the projection of two points)
    const r = ov.getBoundingClientRect();
    const a0 = project([0, 0, 0], [0, 0, 0]), a1 = project([10, 10, 0], [0, 0, 0]);
    const sx = 10 / (a1[0] - a0[0]), sy = 10 / (a1[1] - a0[1]);
    st.mouse = [anim.position.x + (e.clientX - r.left - a0[0]) * sx, (e.clientY - r.top - a0[1]) * sy, 20];
  });
  // dragging on the stage while carried
  let dragging = false;
  ov.parentElement.addEventListener('pointerdown', () => { dragging = true; });
  window.addEventListener('pointerup', () => { dragging = false; });
  ov.parentElement.addEventListener('pointermove', () => { if (dragging && st.mouse) anim.dragTo(st.mouse[0], Math.max(18, st.mouse[1])); });
  $('scrub').addEventListener('input', (e) => {
    // scrub = re-simulate from 0 to a fraction of the elapsed time (deterministic)
    const tEnd = simTime * +e.target.value;
    const keep = st.seed; reset(keep); stepSim(tEnd); st.paused = true; $('pause').textContent = 'Play';
  });

  // automation: ?action=&t=&freeze=1
  const act = Q.get('action');
  if (act) {
    const o = {};
    for (const k of ['x', 'y', 'fromX', 'toX', 'homeX', 'seed', 'duration']) if (Q.has(k)) o[k] = +Q.get(k);
    if (act === 'wander' && !Q.has('homeX')) o.homeX = 0;
    if (Q.has('gait')) o.gait = Q.get('gait');
    if (Q.has('kind')) o.kind = Q.get('kind');
    anim.request(act, o);
  }
  const tq = +(Q.get('t') || 0);
  if (tq > 0) stepSim(tq);
  if (Q.get('freeze') === '1') { render(); info(); }
  else requestAnimationFrame(loop);
  lab.ready = true;
})();
