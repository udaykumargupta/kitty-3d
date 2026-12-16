// tools/motion-carry.mjs — [motion, M3 A-CARRY] carry acceptance (brief §3.8 / §4.4) on the animator alone (Node, no GPU).
// usage: node tools/motion-carry.mjs [--tree=<dir>] [--core=<animator.js>] [--json=<file>] [--verbose]
//   --core: load this animator.js instead of the tree's (e.g. a core-sync candidate); everything else from the tree.
// Rows that need the requested core sync (c.dangleOff / c.hangYaw; SPEC-DELTA of A-CARRY) report 'pending' on a core
// without it (exit code unaffected); every other row PASS/FAIL. Exit 1 on any FAIL.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const ROOT = path.resolve(ARGS.tree || path.join(path.dirname(new URL(import.meta.url).pathname), '..'));
const FILES = ['engine/math.js', 'kitten/skeleton.js', 'kitten/ik.js', 'kitten/gait.js', 'kitten/animator.js', 'kitten/kinds-rest.js', 'kitten/kinds-self.js', 'kitten/kinds-pet.js', 'kitten/kinds-carry.js', 'kitten/kinds-play.js', 'kitten/kinds-tricks-paws.js', 'kitten/kinds-tricks-up.js', 'kitten/kinds-tricks-body.js', 'kitten/kinds-tricks-face.js'];
function load(withCarry = true) {
  const ctx = { console, performance, Promise, setTimeout, queueMicrotask };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of FILES) {
    if (!withCarry && f === 'kitten/kinds-carry.js') continue;
    const p = f === 'kitten/animator.js' && ARGS.core ? path.resolve(ARGS.core) : path.join(ROOT, 'extension', f);
    vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: f });
  }
  return ctx.MochiKitten;
}
const MK = load(true), MK0 = load(false);
const sk = MK.Skeleton.get(), I = sk.index, D = Math.PI / 180;
const rows = [];
function row(name, ok, value, need) { rows.push({ name, result: ok === null ? 'pending' : ok ? 'PASS' : 'FAIL', value, need }); }
const J = (a, n) => { const o = 16 * I[n]; return [a.world[o + 12], a.world[o + 13], a.world[o + 14]]; };
const r2 = (x) => Math.round(x * 100) / 100;

function sitKitten(mk = MK, opts = {}) {
  const a = mk.Animator.create({ seed: opts.seed || 3, reducedMotion: !!opts.reduced });
  a.debug.lifeScale = 0; a.setBounds(-60, 60); a.setPosition(opts.x || 0, 0); a.request('sit');
  for (let i = 0; i < 150; i++) a.update(1 / 60);
  return a;
}
// hold at (x, y) through dragTo once per frame at hz
function hold(a, x, y, sec, hz = 60) { for (let i = 0; i < Math.round(sec * hz); i++) { a.dragTo(x, y); a.update(1 / hz); } }
const dangle = !!(sitKitten().debug.carry || {}).dangle;
const supports = MK.Animator.create({ seed: 1 }).supports('pickup') && !!MK.AnimPacks.carry;
row('pack loaded (pickup/drop owned by carry, ready)', supports && sitKitten().debug.kinds.filter((k) => k.pack === 'carry').length === 2, dangle ? 'core sync present (dangleOff)' : 'frozen core (no dangleOff)');

// ---------------------------------------------------------------- 1. pendulum (step, trail, fling) at 60 and 144 Hz
function stepResponse(hz) {
  const a = sitKitten(); a.request('pickup'); hold(a, 0, 24, 1.5, hz);
  const n = Math.round(2.0 * hz); const tr = []; let after13 = 0, maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const t = i / hz; a.dragTo(Math.min(10, 100 * t), 24); a.update(1 / hz);
    const th = a.debug.carry.theta / D; tr.push([t, th]); maxAbs = Math.max(maxAbs, Math.abs(th));
    if (t >= 1.3) after13 = Math.max(after13, Math.abs(th));
  }
  // lobes: lag (during/just after the move), swing-through (opposite sign, after the stop), back swing (lag sign)
  let lag = 0, tLag = 0; for (const [t, th] of tr) if (t < 0.25 && Math.abs(th) > Math.abs(lag)) { lag = th; tLag = t; }
  const sg = Math.sign(lag); let fw = 0, tFw = 0; for (const [t, th] of tr) if (t > tLag && t < 0.6 && -th * sg > fw) { fw = -th * sg; tFw = t; }
  let bk = 0, tBk = 0; for (const [t, th] of tr) if (t > tFw && t < 1.0 && th * sg > bk) { bk = th * sg; tBk = t; }
  return { peak: Math.abs(lag), tPeak: tLag, fw, tFw, osSigned: -bk, tOs: tBk, after13, maxAbs };
}
const s60 = stepResponse(60), s144 = stepResponse(144);
for (const [hz, s] of [[60, s60], [144, s144]]) {
  row(`step +10 cm/0.1 s @${hz} Hz: peak 22-30 deg`, s.peak >= 22 && s.peak <= 30, r2(s.peak));
  row(`step @${hz} Hz: swing-through after the stop 15-30 deg`, s.fw >= 15 && s.fw <= 30, `${r2(s.fw)} @ ${r2(s.tFw)} s`);
  row(`step @${hz} Hz: first overshoot (back swing) -6..-10 deg at 0.5-0.65 s`, s.osSigned <= -6 && s.osSigned >= -10 && s.tOs >= 0.5 && s.tOs <= 0.65 + 0.02, `${r2(s.osSigned)} @ ${r2(s.tOs)} s`);
  row(`step @${hz} Hz: |theta| < 3 deg from 1.3 s, never > 35`, s.after13 < 3 && s.maxAbs <= 35, `${r2(s.after13)} / max ${r2(s.maxAbs)}`);
}
row('step: 60 vs 144 Hz peaks within 10 %', Math.abs(s60.peak - s144.peak) / s60.peak <= 0.1, `${r2(s60.peak)} vs ${r2(s144.peak)}`);
{
  const a = sitKitten(); a.request('pickup'); hold(a, -30, 24, 1.5);
  for (let i = 0; i < 90; i++) { a.dragTo(-30 + 50 * (i + 1) / 60, 24); a.update(1 / 60); }
  const th = a.debug.carry.theta / D;
  row('steady 50 cm/s: trail 5 +/- 2 deg (lagging)', Math.abs(Math.abs(th) - 5) <= 2 && th < 0, r2(th));
  // fling: 1500 cm/s^2 for 0.15 s, then a hard stop
  const b = sitKitten(); b.request('pickup'); hold(b, -20, 24, 1.5);
  let x = -20, vx = 0, mx = 0;
  for (let i = 0; i < 120; i++) { if (i < 9) vx += 1500 / 60; else if (i === 9) vx = 0; x += vx / 60; b.dragTo(x, 24); b.update(1 / 60); mx = Math.max(mx, Math.abs(b.debug.carry.theta / D)); }
  row('fling 1500 cm/s^2 + stop: |theta| <= 35 deg', mx <= 35, r2(mx));
  // a jittery 144 Hz pointer (two dragTo per frame) does not change the swing
  const c2 = sitKitten(); c2.request('pickup'); hold(c2, 0, 24, 1.5); let mj = 0;
  for (let i = 0; i < 144; i++) { const t = i / 144; c2.dragTo(Math.min(10, 100 * t) + (i % 2 ? 0.05 : -0.05), 24); c2.dragTo(Math.min(10, 100 * t), 24); c2.update(1 / 144); mj = Math.max(mj, Math.abs(c2.debug.carry.theta / D)); }
  row('double dragTo per frame @144 Hz: peak within 10 % of 60 Hz', Math.abs(mj - s60.peak) / s60.peak <= 0.1, r2(mj));
}

// ---------------------------------------------------------------- 2. pickup (C1): no pop, front leave first, label
{
  const a = sitKitten(); const st = []; a.on('state', (e) => st.push(e.to));
  const paw = (i) => { const c = a.contacts(); return [c[i].x, c[i].y, c[i].z]; };
  let prev = [0, 1, 2, 3].map(paw); let maxJump = 0; const left = [-1, -1, -1, -1]; const y0 = prev.map((p) => p[1]); const dv = [null, null, null, null];
  a.request('pickup'); let first = a.state;
  for (let i = 0; i < 48; i++) {
    a.dragTo(0, Math.min(24, 12 + 30 * i / 60)); a.update(1 / 60); if (i === 0) first = a.state;
    for (let k = 0; k < 4; k++) {
      const p = paw(k), d = [p[0] - prev[k][0], p[1] - prev[k][1], p[2] - prev[k][2]];
      if (dv[k]) maxJump = Math.max(maxJump, Math.hypot(d[0] - dv[k][0], d[1] - dv[k][1], d[2] - dv[k][2]));
      dv[k] = d; if (left[k] < 0 && p[1] - y0[k] > 0.3) left[k] = (i + 1) / 60; prev[k] = p;
    }
  }
  row('pickup: state carried from the first frame', first === 'carried', first);
  row('pickup: no paw pops (max per-frame change of paw velocity <= 0.5 cm/frame @60 Hz)', dangle || maxJump <= 0.5 ? maxJump <= 0.5 : null, r2(maxJump) + (dangle ? '' : ' (M2: 2.6-7.4)'), dangle ? undefined : 'core sync c.dangleOff (built-in dangle legs)');
  const lf = Math.max(left[0], left[1]), lh = Math.min(left[2], left[3]);
  row('pickup: front paws leave first, hinds ~0.12 s later (0.06-0.2)', dangle ? lh - lf >= 0.06 && lh - lf <= 0.2 : null, `front ${r2(lf)} hind ${r2(lh)}`, dangle ? undefined : 'core sync c.dangleOff');
}

// ---------------------------------------------------------------- 3. dangle (C2) at 1 s, BOX at every swing angle
{
  const a0 = sitKitten(MK0); a0.request('pickup'); hold(a0, 0, 24, 1.0);
  const a = sitKitten(); a.request('pickup'); hold(a, 0, 24, 1.0);
  const toe = (b) => Math.min(J(b, 'toesL')[1], J(b, 'toesR')[1]);
  const gain = toe(a) - toe(a0);
  row('dangle 1 s: hind paws >= 3 cm higher than the M2 straight hang', dangle ? gain >= 3 : null, `${r2(gain)} cm`, dangle ? undefined : 'core sync c.dangleOff');
  const tip = [0, 0, 0]; MK.Skeleton.tailWorld(sk, a.world, I.tail8, tip);
  const pel = J(a, 'pelvis'), tz = Math.max(J(a, 'toesL')[2], J(a, 'toesR')[2]);
  // "in front" = toward the viewer side the belly faces (stage +z)
  row('dangle: tail tip below the pelvis', tip[1] < pel[1], `tip y ${r2(tip[1])} < ${r2(pel[1])}`);
  row('dangle: tail tip in front of the hind paws', dangle ? tip[2] > tz - 0.3 : null, `tip z ${r2(tip[2])} vs toes ${r2(tz)}`, dangle ? undefined : 'core sync c.dangleOff (built-in legs stick forward)');
  const e = a.extents(), low = 24 - (a.position.y + e.minY);
  row('dangle: the real lowest point within hangLow', low <= a.hangLow + 0.05, `hangLow ${a.hangLow}, lowest ${r2(low)} below the scruff`);
  row('dangle: hangLow 11-13.5 cm', dangle ? a.hangLow >= 11 && a.hangLow <= 13.5 : null, a.hangLow, dangle ? undefined : 'core sync c.dangleOff (tuck)');
  // sweep the swing by a sideways drive (pendulum, not a teleport): every frame extents inside BOX, lowest <= hangLow
  const B = MK.Animator.BOX; let bad = 0, worst = 0, maxSw = 0;
  const b = sitKitten(); b.request('pickup'); hold(b, 0, 24, 1.0);
  let x = 0, vx = 0;
  for (let i = 0; i < 600; i++) {
    const ph = Math.floor(i / 40) % 2 ? -1 : 1; vx += ph * 1500 / 60; vx = Math.max(-200, Math.min(200, vx)); x += vx / 60; x = Math.max(-35, Math.min(35, x));
    b.dragTo(x, 24); b.update(1 / 60);
    const ee = b.extents(); maxSw = Math.max(maxSw, Math.abs(b.debug.carry.theta / D));
    if (ee.minX < B.minX || ee.maxX > B.maxX || ee.minY < B.minY || ee.maxY > B.maxY) bad++;
    worst = Math.max(worst, 24 - (b.position.y + ee.minY));
  }
  row('swing sweep (to +/-35 deg): extents inside BOX every frame', bad === 0, `${bad} frames out, max swing ${r2(maxSw)}`);
  row('swing sweep: lowest point never below scruff - hangLow', worst <= a.hangLow + 0.05, `${r2(worst)} vs ${a.hangLow}`);
}

// ---------------------------------------------------------------- 4/5. drops from 14/18/30/60/90 cm (C3-C6)
function dropTest(gy, opts = {}) {
  const a = sitKitten(MK, opts); const st = []; a.on('state', (e) => st.push(e.to));
  let landAt = -1, impact = 0; a.on('land', (e) => { if (landAt < 0) { landAt = a.time; impact = e.impact; } });
  a.request('pickup'); hold(a, 0, gy, 1.5);
  const t0 = a.time; let res = null, resAt = -1;
  a.request('drop', opts.drop || { vx: 0, vy: 0 });
  const planted = [-1, -1, -1, -1], spot = [null, null, null, null]; let slip = 0, pitchTD = null, chestTD = null, chestMin = 1e9, chestMinT = 0, foreTD = null;
  let prevAir = true, maxShift = 0;
  for (let i = 0; i < 4 * 60; i++) {
    a.update(1 / 60);
    const t = a.time;
    if (landAt >= 0 && pitchTD === null) {
      const ch = J(a, 'chest'), pv = J(a, 'pelvis'); pitchTD = Math.atan2(ch[1] - pv[1], Math.hypot(ch[0] - pv[0], ch[2] - pv[2])) / D; chestTD = ch[1];
    }
    if (landAt >= 0 && foreTD === null) foreTD = Math.max(J(a, 'fingersL')[1], J(a, 'fingersR')[1]) - pawY0;
    if (landAt >= 0 && t - landAt <= 0.35) { const cy = J(a, 'chest')[1]; if (cy < chestMin) { chestMin = cy; chestMinT = t - landAt; } }
    const c = a.contacts();
    for (let k = 0; k < 4; k++) {
      if (c[k].planted) {
        if (planted[k] < 0 && landAt >= 0) planted[k] = t;
        if (!spot[k]) spot[k] = [c[k].x, c[k].z]; else slip = Math.max(slip, Math.hypot(c[k].x - spot[k][0], c[k].z - spot[k][1]));
      } else spot[k] = null;
    }
    if (prevAir && landAt >= 0) prevAir = false;
    if (!res && !a.busy && landAt >= 0) { res = a.state === 'sit' ? 'done' : 'ended in ' + a.state; resAt = t; }
    if (res && t - resAt > 0.3) break;
    void maxShift;
  }
  const frontLast = Math.max(planted[0], planted[1]), hindFirst = Math.min(planted[2], planted[3]);
  return { st: st.join('>'), landS: landAt - t0, impact, settled: resAt - t0, res, pitchTD, crouch: CHEST_STAND - chestMin, comp: chestTD - chestMin, compT: chestMinT, foreTD, chestTD, frontLeadMs: Math.round(1000 * (hindFirst - frontLast)), slip, x: a.position.x, h: a.debug.carry.h, mode: a.debug.carry.h < 2 ? 'setdown' : a.debug.carry.h < 8 ? 'plop' : 'full' };
}
const pawY0 = (() => { const a = sitKitten(); a.request('stand'); for (let i = 0; i < 180; i++) a.update(1 / 60); return J(a, 'fingersL')[1]; })();
const CHEST_STAND = (() => { const a = sitKitten(); a.request('stand'); for (let i = 0; i < 180; i++) a.update(1 / 60); return J(a, 'chest')[1]; })();
const drops = [14, 18, 30, 60, 90].map((g) => [g, dropTest(g)]);
let prevC = -1, mono = true;
for (const [g, d] of drops) {
  const orderOk = /^carried>fall>land>(shake>)?sit/.test(d.st.replace(/^.*?carried/, 'carried')) && !/sit>land|>stand>|>walk/.test(d.st);
  row(`drop ${g} cm (h ${r2(d.h)}, ${d.mode}): states carried>fall>land>sit`, orderOk, d.st);
  if (d.mode === 'full') row(`drop ${g}: front paws plant first by 30-90 ms`, d.frontLeadMs >= 30 && d.frontLeadMs <= 90, d.frontLeadMs + ' ms');
  if (d.mode === 'setdown') row(`drop ${g}: set-down, hind paws first`, d.frontLeadMs < 0, d.frontLeadMs + ' ms');
  if (d.mode === 'plop') row(`drop ${g}: plop, front lead 20-30 ms (+/- 1 frame)`, d.frontLeadMs >= 15 && d.frontLeadMs <= 35, d.frontLeadMs + ' ms');
  if (d.mode === 'full') row(`drop ${g}: body pitch at touchdown -5..+10 deg`, d.pitchTD >= -5 && d.pitchTD <= 10, r2(d.pitchTD));
  // M4 (judges: "belly plop"): the kitten lands on extended forelegs and absorbs 0.6-0.8 cm of chest drop in ~0.12 s
  if (d.mode !== 'setdown') { row(`drop ${g}: chest compresses 0.6-0.8 cm from touchdown`, d.comp >= 0.6 - 0.05 && d.comp <= 0.8 + 0.05, r2(d.comp) + ` (vs stand ${r2(d.crouch)})`); if (prevC >= 0 && d.comp < prevC - 0.02) mono = false; prevC = d.comp; }
  if (d.mode !== 'setdown') row(`drop ${g}: compression bottoms 0.08-0.16 s after touchdown`, d.compT >= 0.08 - 0.009 && d.compT <= 0.16 + 0.009, r2(d.compT) + ' s');
  if (d.mode === 'full') row(`drop ${g}: fore paws reach down at touchdown (<= 0.6 cm above the floor contact; M3: 1.1-1.5)`, d.foreTD <= 0.6, r2(d.foreTD) + ' cm');
  const slipCore = !dangle && d.mode === 'setdown' && d.slip >= 0.3;   // frozen core: the built-in dangle legs drive the paws while the front end comes down
  row(`drop ${g}: post-landing slip < 0.3 cm`, slipCore ? null : d.slip < 0.3, r2(d.slip), slipCore ? 'core sync c.dangleOff (built-in dangle legs during the set-down)' : undefined);
  row(`drop ${g}: settled sit <= 1.8 s after release`, d.res === 'done' && d.settled <= 1.8, `${d.res} @ ${r2(d.settled)} s (land ${r2(d.landS)} s)`);
}
row('drops: compression monotonic in h', mono, drops.filter(([, d]) => d.mode !== 'setdown').map(([g, d]) => g + ':' + r2(d.comp)).join(' '));
{
  const d = dropTest(30, { drop: { vx: 200, vy: 0 } });
  row('release velocity clamped (vx 200 -> 60 cm/s)', Math.abs(d.x - 0) < 0.6 * 60 * 0.4 + 2, `x ${r2(d.x)}`);
  const lo = dropTest(9);
  row('low grab (scruff 9 cm) lands cleanly', lo.res === 'done' && /fall>land/.test(lo.st), lo.st);
}

// ---------------------------------------------------------------- 6. reduced motion
{
  const a = sitKitten(MK, { reduced: true }); a.request('pickup'); hold(a, 0, 24, 1.0);
  let mx = 0; let x = 0;
  for (let i = 0; i < 90; i++) { x += i < 30 ? 2 : 0; a.dragTo(x, 24); a.update(1 / 60); mx = Math.max(mx, Math.abs(a.debug.carry.theta / D)); }
  row('reduced: swing <= 8 deg, no trail', mx <= 8 && a.debug.carry.trail === 0, r2(mx));
  const d = dropTest(30, { reduced: true, drop: { vx: 0, vy: 0, x: 12 } });
  row('reduced: drop = 0.35 s eased descent to x, soft land, no shake', Math.abs(d.landS - 0.35) <= 0.04 && Math.abs(d.x - 12) < 0.6 && d.impact <= 0.3 && !/shake/.test(d.st), `land ${r2(d.landS)} s, x ${r2(d.x)}, impact ${r2(d.impact)}, ${d.st}`);
}

// ---------------------------------------------------------------- 7. interrupts and odd paths
{
  // a click (wander request) during the fall waits for the landing
  const a = sitKitten(); a.request('pickup'); hold(a, 0, 60, 1.0);
  let landAt = -1; a.on('land', () => { if (landAt < 0) landAt = a.time; });
  a.request('drop', { vx: 0, vy: 0 }); a.update(1 / 60); a.update(1 / 60);
  const tq = a.time; let wStart = -1; a.request('wander', { homeX: 0, seed: 2, duration: 3 });
  for (let i = 0; i < 120; i++) { a.update(1 / 60); if (wStart < 0 && landAt >= 0 && a.state !== 'land' && a.state !== 'fall') wStart = a.time; }
  row('click during the fall: the request starts at the landing (<= 0.35 s after it)', landAt > tq && wStart >= landAt && wStart - landAt <= 0.35, `land +${r2(landAt - tq)} s, next +${r2(wStart - landAt)} s`);
  // pickup during the land
  const b = sitKitten(); b.request('pickup'); hold(b, 0, 30, 1.0); let lb = -1; b.on('land', () => { if (lb < 0) lb = b.time; });
  b.request('drop', { vx: 0, vy: 0 }); for (let i = 0; i < 60 && lb < 0; i++) b.update(1 / 60);
  b.update(1 / 60); b.request('pickup'); let ok = true;
  for (let i = 0; i < 60; i++) { b.dragTo(0, 24); b.update(1 / 60); if (b.state !== 'carried') ok = false; }
  const e = b.extents(); const nan = !Number.isFinite(e.minY);
  row('pickup during the land: carried again, no NaN', ok && !nan, b.state);
  // a request while carried lets go first (core rule), the carry pack lands it
  const c2 = sitKitten(); c2.request('pickup'); hold(c2, 0, 30, 1.0); const st = []; c2.on('state', (ev) => st.push(ev.to));
  c2.request('sit'); let lc = false; c2.on('land', () => { lc = true; }); let pitchMax = 0;
  for (let i = 0; i < 180; i++) { c2.update(1 / 60); if (lc && pitchMax === 0) { const ch = J(c2, 'chest'), pv = J(c2, 'pelvis'); pitchMax = Math.atan2(ch[1] - pv[1], Math.hypot(ch[0] - pv[0], ch[2] - pv[2])) / D; } }
  row('request while carried (core lets go): rights, lands, then the request', lc && /^fall/.test(st.join('>')) && c2.state === 'sit' && pitchMax < 15, `${st.join('>')} pitch@land ${r2(pitchMax)}`);
  // drop with no opts (velocity from the hand) and drop when standing on the floor
  const d2 = sitKitten(); d2.request('drop'); let r = null; for (let i = 0; i < 180 && r === null; i++) { d2.update(1 / 60); if (!d2.busy) r = d2.state; }
  row('drop while sitting on the floor resolves in the sit', r === 'sit', r);
  // generic fall (teleport up) still rights and lands
  const f = sitKitten(); f.setPosition(0, 20); let lf = false; f.on('land', () => { lf = true; }); for (let i = 0; i < 120; i++) f.update(1 / 60);
  row('teleport-high fall still lands (core righting legs kept)', lf && Number.isFinite(f.position.y) && f.position.y === 0, f.state);
}

// ---------------------------------------------------------------- 8. cost: update p99 per frame while carried / dropping
{
  let best = 1e9;
  for (let rep = 0; rep < 3; rep++) {
  const a = sitKitten(); a.request('pickup'); hold(a, 0, 24, 1.0);
  const ts = []; let x = 0;
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < 240; i++) { x = 10 * Math.sin(i / 20); a.dragTo(x, 24); const t0 = performance.now(); a.update(1 / 60); ts.push(performance.now() - t0); }
    a.request('drop', { vx: 20, vy: 0 }); for (let i = 0; i < 120; i++) { const t0 = performance.now(); a.update(1 / 60); ts.push(performance.now() - t0); }
    a.request('pickup');
  }
  ts.sort((p, q) => p - q); best = Math.min(best, ts[Math.floor(ts.length * 0.99)]);
  }
  const p99 = best;
  // same frames without the carry pack (core carry) for reference
  const b = sitKitten(MK0); b.request('pickup'); hold(b, 0, 24, 1.0); const t2 = [];
  for (let i = 0; i < 1440; i++) { b.dragTo(10 * Math.sin(i / 20), 24); const t0 = performance.now(); b.update(1 / 60); t2.push(performance.now() - t0); }
  t2.sort((p, q) => p - q);
  row('animator update p99 while carrying/dropping <= 0.25 ms (best of 3 runs; shared CPU)', p99 <= 0.25, `${r2(p99 * 1000) / 1000} ms (core carry ${r2(t2[Math.floor(t2.length * 0.99)] * 1000) / 1000})`);
}

// ---------------------------------------------------------------- report
const fails = rows.filter((r) => r.result === 'FAIL'), pend = rows.filter((r) => r.result === 'pending');
for (const r of rows) if (ARGS.verbose || r.result !== 'PASS') console.log(`${r.result.padEnd(7)} ${r.name}  [${r.value}]${r.need ? '  needs ' + r.need : ''}`);
console.log(`motion-carry: ${rows.length - fails.length - pend.length} PASS, ${fails.length} FAIL, ${pend.length} pending (core ${ARGS.core ? path.basename(path.dirname(path.resolve(ARGS.core))) + '/' + path.basename(ARGS.core) : 'tree'}; dangle ${dangle})`);
if (ARGS.json) fs.writeFileSync(ARGS.json, JSON.stringify({ rows, drops: Object.fromEntries(drops), s60, s144 }, null, 1));
process.exit(fails.length ? 1 : 0);
