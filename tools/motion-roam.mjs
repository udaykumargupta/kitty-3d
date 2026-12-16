// tools/motion-roam.mjs — [roam] lab gates for page roaming (ROAM-DESIGN 5.2): animator roamPage in node.
// Seeds 1-5 x 150 s roam in the medium 1280 x 800 box (102 x 107 cm), plus home / stop / budget / reduced checks.
// Page drift uses the renderer's page camera math at t = 1 (copied below; tools/motion-roam.mjs --camcheck prints the
// numbers the renderer must match) with the exp1 page model: canvas follows a 2D lazy eye (band 3 cm, lead 1.5 cm),
// minimax parallax correction per axis, planted paws projected through the real view-projection.
// Usage: node tools/motion-roam.mjs [--seeds=1,2,3,4,5] [--secs=150] [--json=out.json] [--quick]
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { loadMK } from './motion-load.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v === undefined ? '1' : v]; }));
const MK = loadMK();
const M4 = MK.math.mat4, DEG = Math.PI / 180, DT = 1 / 60, PI = Math.PI;
const SEEDS = (arg.seeds || (arg.quick ? '1,2' : '1,2,3,4,5')).split(',').map(Number);
const SECS = +(arg.secs || (arg.quick ? 90 : 150));
// medium 1280 x 800 roam box (ROAM-DESIGN 2.3), home at x = 0, stage bounds a bit wider than the box
const BOX = { x0: -51, x1: 51, z0: -117, z1: -10 };
const W = 384, H = 240;

// ---------------------------------------------------------------- page camera (renderer.js _updateCamera, t in [0, 1])
// PAGE_CAMERA as in engine/renderer.js (--fov/--pitch override for experiments only)
const PC = { pitch: +(arg.pitch || 30), fov: +(arg.fov || 8), ground: +(arg.ground || 15) };
export function pageCam(u, w = W, h = H) {
  const t = Math.tan(10 * DEG), ndcY0 = 1 - (2 * 21) / 25, k = 2 / 25, P = 10 * DEG;
  const zc = (Math.cos(P) + Math.sin(P) * ndcY0 * t) / (k * t), yc = ndcY0 * t * zc;
  let eye = [0, zc * Math.sin(P) - yc * Math.cos(P), zc * Math.cos(P) + yc * Math.sin(P)];
  let target = [0, eye[1] - Math.sin(P) * zc, eye[2] - Math.cos(P) * zc], fov = 20 * DEG, near = 20, far = 160;
  if (u > 0) {
    const pitch = (10 + (PC.pitch - 10) * u) * DEG, ground = 21 + (PC.ground - 21) * u, tanH = t + (Math.tan((PC.fov / 2) * DEG) - t) * u, y0 = 1 - (2 * ground) / 25, delta = Math.atan(-y0 * tanH);
    const D0 = Math.hypot(eye[0], eye[1], eye[2]), D = (D0 * t) / tanH;
    eye = [0, D * Math.sin(pitch + delta), D * Math.cos(pitch + delta)];
    const dc = D * Math.cos(delta);
    target = [0, eye[1] - dc * Math.sin(pitch), eye[2] - dc * Math.cos(pitch)];
    fov = 2 * Math.atan(tanH); near = (20 * D) / D0; far = (160 * D) / D0;
  }
  const view = new Float32Array(16), proj = new Float32Array(16), vp = new Float32Array(16);
  M4.lookAt(view, eye, target, [0, 1, 0]); M4.perspective(proj, fov, w / h, near, far); M4.multiply(vp, proj, view);
  const project = (p, out = [0, 0, 0]) => {
    const m = vp, x = p[0], y = p[1], z = p[2];
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13], cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    out[0] = ((cx / cw + 1) / 2) * w; out[1] = ((1 - cy / cw) / 2) * h; out[2] = cw; return out;
  };
  const a = project([-1, 0.5, 0]), b = project([1, 0.5, 0]), c = project([0, 0.5, -1]), d = project([0, 0.5, 1]);
  return { eye, project, kx: (b[0] - a[0]) / 2, ky: (d[1] - c[1]) / 2, origin: project([0, 0, 0]) };
}

function mk(seed, opts) {
  const a = MK.Animator.create({ seed, ...(opts || {}) });
  a.setBounds(-60, 60); a.setPosition(0, 0); a.debug.lifeScale = 1;
  for (let i = 0; i < 120; i++) a.update(DT);
  return a;
}
const wrapA = (x) => { x = (x + PI) % (2 * PI); if (x < 0) x += 2 * PI; return x - PI; };
const q = (arr, p) => { if (!arr.length) return 0; const s = arr.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const inside = (x, z, m) => x >= BOX.x0 - m && x <= BOX.x1 + m && z >= BOX.z0 - m && z <= BOX.z1 + m;
const cellOf = (x, z) => Math.min(2, Math.max(0, Math.floor(((x - BOX.x0) / (BOX.x1 - BOX.x0)) * 3))) + 3 * Math.min(2, Math.max(0, Math.floor(((z - BOX.z0) / (BOX.z1 - BOX.z0)) * 3)));

// ---------------------------------------------------------------- shared per-frame meters
const sk = MK.Skeleton.get(), SI = sk.index, PAWS = ['fingersL', 'fingersR', 'toesL', 'toesR'];
function makeSlip(a) {   // world paw slip while planted (same metric as tools/motion-slip.mjs); .max excludes the final sit
  const anchor = [null, null, null, null]; let max = 0, sit = 0, at = '';
  return {
    frame() {
      const Wd = a.world;
      for (let i = 0; i < 4; i++) {
        const L = a.gait.legs[i], o = 16 * SI[PAWS[i]], w = a.debug.cur[a.debug.P['w' + i]];
        if (L.planted && !a.debug.R.air && !a.debug.R.carried && w < 0.02) {
          if (!anchor[i]) anchor[i] = [Wd[o + 12], Wd[o + 13], Wd[o + 14]];
          else { const d = Math.hypot(Wd[o + 12] - anchor[i][0], Wd[o + 13] - anchor[i][1], Wd[o + 14] - anchor[i][2]); if (a.state === 'sit') sit = Math.max(sit, d); else { if (d > max) at = a.state + ':' + PAWS[i] + '@' + a.time.toFixed(2); max = Math.max(max, d); } }
        } else anchor[i] = null;
      }
    },
    get max() { return max; }, get sit() { return sit; }, get at() { return at; },
  };
}
function makePops(a) {   // pop = second difference per frame (cm) of every bone in the root's yaw frame: a velocity jump
  const n = sk.count; let p1 = new Float64Array(3 * n), p2 = new Float64Array(3 * n), c0 = new Float64Array(3 * n), k = 0, max = 0, at = '';
  return {
    frame(label) {
      const Wd = a.world, R = a.debug.R, c = Math.cos(R.yaw), s = Math.sin(R.yaw);
      for (let i = 1; i < n; i++) { const dx = Wd[16 * i + 12] - R.x, dz = Wd[16 * i + 14] - R.z; c0[3 * i] = c * dx - s * dz; c0[3 * i + 1] = Wd[16 * i + 13] - R.y; c0[3 * i + 2] = s * dx + c * dz; }
      if (k >= 2) for (let i = 1; i < n; i++) {
        const d = Math.hypot(c0[3 * i] - 2 * p1[3 * i] + p2[3 * i], c0[3 * i + 1] - 2 * p1[3 * i + 1] + p2[3 * i + 1], c0[3 * i + 2] - 2 * p1[3 * i + 2] + p2[3 * i + 2]);
        if (d > max) { max = d; at = label + ':' + sk.names[i] + '@' + a.time.toFixed(2); }
      }
      const t = p2; p2 = p1; p1 = c0; c0 = t; k++;
    },
    get max() { return max; }, get at() { return at; },
  };
}
function makeDrift(a, cam, o = {}) {   // exp1 page model at the roam camera
  const band = o.band ?? 3, lead = o.lead ?? 1.5, cont = [];
  let ex = null, ez = 0, cx = 0, cy = 0; const A0 = [null, null, null, null], C0 = [null, null, null, null], td = [null, null, null, null], drifts = []; let worst = 0;
  const pp = [[0, 0], [0, 0], [0, 0], [0, 0]], tmp = [0, 0, 0], pt = [0, 0, 0];
  return {
    frame() {
      const R = a.debug.R;
      const rx = R.x + Math.sin(R.yaw) * lead, rz = R.z + Math.cos(R.yaw) * lead;
      if (ex === null) { ex = rx; ez = rz; }
      const dx = rx - ex, dz = rz - ez, dl = Math.hypot(dx, dz); if (dl > band) { ex += (dx * (dl - band)) / dl; ez += (dz * (dl - band)) / dl; }
      a.contacts(cont);
      for (let k = 0; k < 4; k++) { pt[0] = cont[k].x - ex; pt[1] = cont[k].y; pt[2] = cont[k].z - ez; cam.project(pt, tmp); pp[k][0] = ex * cam.kx + tmp[0]; pp[k][1] = ez * cam.ky + tmp[1]; }
      for (let ax = 0; ax < 2; ax++) {   // minimax per axis like main.js correct()
        let lo = Infinity, hi = -Infinity;
        for (let k = 0; k < 4; k++) if (cont[k].planted && A0[k]) { const e = pp[k][ax] - A0[k][ax] - C0[k][ax]; lo = Math.min(lo, e); hi = Math.max(hi, e); }
        let c = ax ? cy : cx;
        if (hi >= lo) { const mid = -(hi + lo) / 2, slack = Math.max(0, 0.5 - (hi - lo) / 2), lk = 0.5 * DT; let want = c > lk ? c - lk : c < -lk ? c + lk : 0; want = Math.max(mid - slack, Math.min(mid + slack, want)); c += Math.max(-0.08, Math.min(0.08, want - c)); }
        c = Math.max(-2, Math.min(2, c)); if (ax) cy = c; else cx = c;
      }
      for (let k = 0; k < 4; k++) { if (cont[k].planted && !A0[k]) { A0[k] = [pp[k][0], pp[k][1]]; C0[k] = [cx, cy]; } else if (!cont[k].planted) A0[k] = null; }
      for (let k = 0; k < 4; k++) {
        const c = cont[k];
        if (c.planted) { const p = [pp[k][0] + cx, pp[k][1] + cy]; if (!td[k]) { td[k] = p; td[k].m = 0; } else { const d = Math.hypot(p[0] - td[k][0], p[1] - td[k][1]); td[k].m = Math.max(td[k].m, d); worst = Math.max(worst, d); } }
        else if (td[k]) { drifts.push(td[k].m); td[k] = null; }
      }
    },
    result() { return { stances: drifts.length, p50: +q(drifts, 0.5).toFixed(3), p95: +q(drifts, 0.95).toFixed(3), max: +worst.toFixed(3) }; },
  };
}

// ---------------------------------------------------------------- 1) the long roam (per seed)
function roamRun(seed, secs) {
  const a = mk(seed), R = a.debug.R, cam = pageCam(1);
  const evs = []; a.on('roam', (e) => evs.push({ phase: e.phase, kind: e.kind, t: a.time }));
  a.request('roamPage', { box: BOX, seed });
  const slip = makeSlip(a), drift = makeDrift(a, cam, { lead: arg.lead !== undefined ? +arg.lead : 1.5, band: arg.band !== undefined ? +arg.band : 3 }), pops = makePops(a);
  const hb = new Array(12).fill(0); let moving = 0, slow = 0, trot = 0, walkT0 = -1, entered = -1, outBox = 0, outWorst = 0, nan = false;
  let maxRateFast = 0, maxRate = 0, maxAcc = 0, maxJump = 0, prevYaw = R.yaw, prevRate = null, frames = 0;
  const cellsT = new Array(9).fill(-1), rowsT = [-1, -1, -1], colsT = [-1, -1], speeds = [], times = [];
  const pauses = []; let pzOn = null;
  for (let f = 0; f < secs * 60; f++) {
    const t0 = performance.now(); a.update(DT); times.push(performance.now() - t0);
    const t = f * DT, x = R.x, z = R.z;
    if (!Number.isFinite(x + z + R.yaw + R.speed + R.y)) nan = true;
    if (walkT0 < 0 && evs.some((e) => e.phase === 'walk')) walkT0 = t;
    const yr = wrapA(R.yaw - prevYaw) / DT; prevYaw = R.yaw;
    if (walkT0 >= 0) {
      frames++;
      maxJump = Math.max(maxJump, Math.abs(yr * DT));
      maxRate = Math.max(maxRate, Math.abs(yr)); if (R.speed > 8) maxRateFast = Math.max(maxRateFast, Math.abs(yr));
      if (prevRate !== null) maxAcc = Math.max(maxAcc, Math.abs(yr - prevRate) / DT);
      if (R.speed < 2) slow++;
      if (R.speed > 2) { moving++; hb[Math.floor((((R.yaw % (2 * PI)) + 2 * PI) % (2 * PI)) / (PI / 6)) % 12]++; }
      if (a.state === 'trot') trot++;
      speeds.push(R.speed);
    }
    prevRate = yr;
    if (entered < 0 && inside(x, z, 0)) entered = t;
    if (entered >= 0) { const o = Math.max(BOX.x0 - x, x - BOX.x1, BOX.z0 - z, z - BOX.z1, 0); if (o > 0.5) outBox++; outWorst = Math.max(outWorst, o); }
    if (entered >= 0 && inside(x, z, 0)) {
      const c = cellOf(x, z); if (cellsT[c] < 0) cellsT[c] = t - walkT0;
      const r = Math.floor(c / 3), col = x < (BOX.x0 + BOX.x1) / 2 ? 0 : 1;
      if (rowsT[r] < 0) rowsT[r] = t - walkT0; if (colsT[col] < 0) colsT[col] = t - walkT0;
    }
    const pz = a.state === 'sniff' || a.state === 'look';
    if (pz && !pzOn) pzOn = { t0: t, kind: a.state }; else if (!pz && pzOn) { pauses.push({ t: +pzOn.t0.toFixed(2), dur: +(t - pzOn.t0).toFixed(2), kind: pzOn.kind }); pzOn = null; }
    slip.frame(); drift.frame(); const pm0 = pops.max; pops.frame(a.state);
    if (arg.rtrace === String(seed) && Math.abs(a.time - +arg.at) < 0.4) console.log(a.time.toFixed(3), a.state, 'sp', R.speed.toFixed(2), 'yr', R.yawRate.toFixed(2), 'hd', ((R.yaw * 180) / PI).toFixed(0), 'legs', a.gait.legs.map((l) => (l.planted ? 'P' : 'S' + l.u.toFixed(2))).join(','), pops.max > pm0 ? 'POP ' + pops.max.toFixed(2) + ' ' + pops.at : '');
  }
  const walkSecs = secs - Math.max(0, walkT0);
  return {
    seed, walkT0: +walkT0.toFixed(2), entered: +entered.toFixed(2),
    headingsPct: hb.map((v) => +((100 * v) / Math.max(1, moving)).toFixed(1)),
    cellsFirstVisit: cellsT.map((v) => +v.toFixed(1)), rowsFirst: rowsT.map((v) => +v.toFixed(1)), colsFirst: colsT.map((v) => +v.toFixed(1)),
    outOfBoxFrames: outBox, outWorstCm: +outWorst.toFixed(3), slipCm: +slip.max.toFixed(4), drift: drift.result(),
    maxRateFast: +maxRateFast.toFixed(3), maxRate: +maxRate.toFixed(3), maxYawAcc: +maxAcc.toFixed(2), maxYawJump: +maxJump.toFixed(4),
    slowPct: +((100 * slow) / Math.max(1, frames)).toFixed(2), trotPct: +((100 * trot) / Math.max(1, frames)).toFixed(2),
    medianSpeed: +q(speeds, 0.5).toFixed(2), pauses, pauseRatePer20s: +((pauses.length * 20) / walkSecs).toFixed(3),
    events: evs.reduce((m, e) => { const k = e.phase + (e.kind ? ':' + e.kind : ''); m[k] = (m[k] || 0) + 1; return m; }, {}),
    popMax: +pops.max.toFixed(4), popAt: pops.at,
    updP99: +q(times.slice(300), 0.99).toFixed(4), nan,
    dbg: { pauses: a.debug.roam.pauses, uturns: a.debug.roam.uturns, trots: a.debug.roam.trots },
  };
}

// ---------------------------------------------------------------- 2) home mode from random box points
function homeRuns(n, seed) {
  const out = []; const r = MK.math.rng(seed);
  for (let i = 0; i < n; i++) {
    const a = mk(100 + i), R = a.debug.R;
    const x0 = BOX.x0 + 4 + r() * (BOX.x1 - BOX.x0 - 8), z0 = BOX.z0 + 4 + r() * (BOX.z1 - BOX.z0 - 8);
    a.request('stand'); for (let k = 0; k < 60; k++) a.update(DT);
    a.setPosition(x0, 0, z0); R.yaw = wrapA(r() * 2 * PI); a.setPosition(x0, 0, z0);
    a.request('roamPage', { box: BOX, seed: 7 + i });
    for (let k = 0; k < 60 * (2 + 2 * r()); k++) a.update(DT);   // walking when called home
    const hx = Math.round((r() * 2 - 1) * 30), started = [+R.x.toFixed(1), +R.z.toFixed(1)];
    a.request('roamPage', { mode: 'home', x: hx });
    const slip = makeSlip(a), pops = makePops(a), drift = makeDrift(a, pageCam(1));
    let t = 0, outF = 0, worst = 0, done = false;
    for (; t < 20; t += DT) {
      a.update(DT); slip.frame(); const pm0 = pops.max; pops.frame(a.state); drift.frame();
      if (arg.trace === String(i)) console.log(a.time.toFixed(3), a.state, 'sp', R.speed.toFixed(2), 'yr', R.yawRate.toFixed(2), 'x', R.x.toFixed(2), 'z', R.z.toFixed(2), 'legs', a.gait.legs.map((l) => (l.planted ? 'P' : 'S' + l.u.toFixed(2))).join(','), pops.max > pm0 ? 'POP ' + pops.max.toFixed(2) + ' ' + pops.at : '');
      const o = Math.max(BOX.x0 - R.x, R.x - BOX.x1, BOX.z0 - R.z, R.z - 0, 0); if (o > 0.5) outF++; worst = Math.max(worst, o);
      if (!a.debug.task) { done = true; break; }
    }
    out.push({ i, from: [+x0.toFixed(1), +z0.toFixed(1)], startedAt: started, hx, secs: +t.toFixed(2), done, state: a.state, x: +R.x.toFixed(3), z: R.z, yawDeg: +((wrapA(R.yaw) * 180) / PI).toFixed(2), outFrames: outF, outWorst: +worst.toFixed(3), slipCm: +slip.max.toFixed(4), slipAt: slip.at, sitSlipCm: +slip.sit.toFixed(4), zFinal: +a.debug.roam.zFinal.toFixed(3), popMax: +pops.max.toFixed(4), popAt: pops.at, drift: drift.result() });
  }
  return out;
}

// ---------------------------------------------------------------- 3) stop mode (from cruise and from a trot burst)
function stopRuns() {
  const res = [];
  for (const sp of [12, 22]) {
    const a = mk(40 + sp), R = a.debug.R;
    a.setPosition(0, 0, -60);
    a.request('roamPage', { box: BOX, seed: 3, speed: sp > 16 ? 16 : sp });
    for (let k = 0; k < 60 * 5; k++) a.update(DT);
    if (sp > 16) { R.speed = sp; }
    const v0 = R.speed; a.request('roamPage', { mode: 'stop' }); let t = 0, under = -1;
    for (; t < 2; t += DT) { a.update(DT); if (under < 0 && R.speed < 0.5) under = t + DT; if (!a.debug.task) break; }
    res.push({ v0: +v0.toFixed(2), secsToStand: +under.toFixed(3), done: !a.debug.task, state: a.state });
  }
  return res;
}

// ---------------------------------------------------------------- 4) budget: heap growth over 3000 roam updates vs walkTo
function heap() {
  // needs a real gc(): run as a child with --expose-gc (setFlagsFromString after start does not give a working one)
  if (typeof globalThis.gc !== 'function') {
    const r = spawnSync(process.execPath, ['--expose-gc', new URL(import.meta.url).pathname, '--heaponly'], { encoding: 'utf8' });
    try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch (e) { return { error: String(r.stderr || e).slice(0, 300) }; }
  }
  const gc = globalThis.gc;
  const grow = (setup) => {
    const b = mk(9); setup(b); const lt = [10, 15, 20];
    for (let i = 0; i < 600; i++) b.update(DT);
    gc(); gc(); const h0 = process.memoryUsage().heapUsed;
    for (let i = 0; i < 3000; i++) { b.setLookTarget(lt); b.update(DT); }
    gc(); gc(); return process.memoryUsage().heapUsed - h0;   // retained growth (the motion-report / fuzz method)
  };
  const walk = grow((b) => { b.setBounds(-1e4, 1e4); b.request('walkTo', { x: 900 }); });
  const roam = grow((b) => b.request('roamPage', { box: BOX, seed: 2 }));
  return { walkToBytes: walk, roamBytes: roam };
}

// ---------------------------------------------------------------- 5) baseline pop level (shipped wander) for comparison
function popBaseline() {   // shipped locomotion in the same metric: walkTo walk + trot, a wander with its turns and sit
  let max = 0, at = '';
  const run = (setup, secs) => { const a = mk(11), pops = makePops(a); setup(a); for (let k = 0; k < 60 * secs; k++) { a.update(DT); if (k > 2) pops.frame(a.state); } if (pops.max > max) { max = pops.max; at = pops.at; } };
  run((a) => { a.setBounds(-1e4, 1e4); a.request('walkTo', { x: 400 }); }, 15);
  run((a) => { a.setBounds(-1e4, 1e4); a.request('walkTo', { x: 600, gait: 'trot' }); }, 12);
  run((a) => a.request('wander', { homeX: 0, duration: 20, seed: 4 }), 22);
  // today's gait switches: walk -> trot and trot -> walk while moving (walkTo re-requested)
  const sw = (g1, g2, t0) => (a) => { a.setBounds(-1e4, 1e4); a.request('walkTo', { x: 900, gait: g1 }); let n = 0; const u = a.update.bind(a); a.update = (dt) => { if (++n === Math.round(t0 * 60)) a.request('walkTo', { x: 1400, gait: g2 }); return u(dt); }; };
  for (const t0 of [2.0, 2.3, 2.6]) { run(sw('walk', 'trot', t0), 5); run(sw('trot', 'walk', t0), 5); }
  return { popMax: +max.toFixed(4), popAt: at };
}

// ---------------------------------------------------------------- run + gates
if (import.meta.url === `file://${process.argv[1]}`) {
  if (arg.heaponly) { console.log(JSON.stringify(heap())); process.exit(0); }
  if (arg.camcheck) { const c = pageCam(1), c0 = pageCam(0); console.log(JSON.stringify({ t1: { eye: c.eye, kx: c.kx, ky: c.ky, origin: c.origin }, t0: { eye: c0.eye, kx: c0.kx, ky: c0.ky, origin: c0.origin } })); process.exit(0); }
  const t0 = Date.now();
  const roams = SEEDS.map((s) => roamRun(s, SECS));
  const homes = homeRuns(10, 5), stops = stopRuns(), hp = heap(), base = popBaseline();
  const red = MK.Animator.create({ seed: 1, reducedMotion: true });
  const reduced = { supports: red.supports('roamPage'), normal: MK.Animator.create({ seed: 1 }).supports('roamPage') };
  const gates = [];
  const G = (name, ok, detail) => gates.push({ name, ok: !!ok, detail });
  for (const r of roams) {
    const s = 'seed ' + r.seed + ': ';
    G(s + 'headings: every 30 deg bin >= 2 %', r.headingsPct.every((v) => v >= 2), r.headingsPct.join(' '));
    G(s + 'exploration: 9 cells <= ' + SECS + ' s, thirds + halves <= 90 s', r.cellsFirstVisit.every((v) => v >= 0) && r.rowsFirst.every((v) => v >= 0 && v <= 90) && r.colsFirst.every((v) => v >= 0 && v <= 90), JSON.stringify({ cells: r.cellsFirstVisit, rows: r.rowsFirst, cols: r.colsFirst }));
    G(s + 'in bounds (box + 0.5 cm after entry)', r.entered >= 0 && r.outOfBoxFrames === 0, `entered ${r.entered} s, worst ${r.outWorstCm} cm`);
    G(s + 'world paw slip <= 0.05 cm', r.slipCm <= 0.05, r.slipCm + ' cm');
    G(s + 'page drift per stance p95 <= 0.9 px, max <= 1.6 px', r.drift.p95 <= 0.9 && r.drift.max <= 1.6, JSON.stringify(r.drift));
    G(s + 'turn limits (1.3 fast / 2.6 / acc 12 / jump 0.06)', r.maxRateFast <= 1.3 && r.maxRate <= 2.6 && r.maxYawAcc <= 12 && r.maxYawJump <= 0.06, `rateFast ${r.maxRateFast} rate ${r.maxRate} acc ${r.maxYawAcc} jump ${r.maxYawJump}`);
    G(s + 'keeps walking (slow <= 8 %, pauses <= 1/20 s each <= 1.5 s, median 9-14, trot <= 20 %)', r.slowPct <= 8 && r.pauseRatePer20s <= 1 && r.pauses.every((p) => p.dur <= 1.55) && r.medianSpeed >= 9 && r.medianSpeed <= 14 && r.trotPct <= 20, `slow ${r.slowPct}% pauses ${r.pauses.length} (${r.pauseRatePer20s}/20s, max ${Math.max(0, ...r.pauses.map((p) => p.dur))} s) median ${r.medianSpeed} trot ${r.trotPct}%`);
    G(s + 'numerics + update p99 <= 0.25 ms', !r.nan && r.updP99 <= 0.25, `nan ${r.nan} p99 ${r.updP99} ms`);
    G(s + 'no pops (body-frame bone 2nd difference <= 1.3 x shipped walk/trot/switch/wander max)', r.popMax <= base.popMax * 1.3, `${r.popMax} cm at ${r.popAt} (wander ${base.popMax} at ${base.popAt})`);
  }
  for (const h of homes) G(`home #${h.i} from [${h.from}] to x ${h.hx}: sit at (x +-0.5, z 0, yaw +-3) <= 12 s, in corridor, slip <= 0.05 (sit settle <= 0.065: shipped walkPath sit 0.0589), pops`, h.done && h.secs <= 12 && Math.abs(h.x - h.hx) <= 0.5 && h.z === 0 && Math.abs(h.yawDeg) <= 3 && h.state === 'sit' && h.outFrames === 0 && h.slipCm <= 0.05 && h.sitSlipCm <= 0.065 && h.popMax <= base.popMax * 1.3, JSON.stringify(h));
  for (const s of stops) G(`stop from ${s.v0} cm/s: < 0.5 cm/s within 0.6 s`, s.done && s.secsToStand >= 0 && s.secsToStand <= 0.6, JSON.stringify(s));
  G('no retained heap growth (roam <= max(walkTo, 0) + 64 KB over 3000 updates, gc before/after)', hp.roamBytes <= Math.max(0, hp.walkToBytes) + 65536, JSON.stringify(hp));
  G('reduced: supports(roamPage) false (true normally)', reduced.supports === false && reduced.normal === true, JSON.stringify(reduced));
  const fails = gates.filter((g) => !g.ok);
  for (const g of gates) console.log((g.ok ? 'PASS ' : 'FAIL ') + g.name + '  | ' + g.detail);
  console.log(`motion-roam: ${gates.length - fails.length}/${gates.length} pass (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  if (arg.json) fs.writeFileSync(arg.json, JSON.stringify({ roams, homes, stops, heap: hp, popBaseline: base, reduced, gates }, null, 1));
  process.exit(fails.length ? 1 : 0);
}
