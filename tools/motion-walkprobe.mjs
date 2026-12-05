// tools/motion-walkprobe.mjs — [motion M2] cruise-walk numbers from anim.debug.walk (10 seeds) + reach-guard drop stats.
// usage: node tools/motion-walkprobe.mjs [--speed=12.5] [--json=out.json]
import { loadMK } from './motion-load.mjs';
import { writeFileSync } from 'node:fs';
const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const MK = loadMK();
if (ARGS.tune) Object.assign(MK.Animator.TUNE, JSON.parse(ARGS.tune));
const dt = 1 / 60;
const res = [];
for (let seed = 1; seed <= 10; seed++) {
  const a = MK.Animator.create({ seed }); a.setBounds(-400, 400); a.setPosition(0, 0); a.debug.lifeScale = 0;
  a.update(dt);
  a.request('walkTo', { x: 300, face: false, ...(ARGS.speed ? { speed: +ARGS.speed } : {}) });
  const acc = []; let dropFrames = 0, frames = 0, dropMax = 0; let last = a.debug.walk.n;
  for (let f = 0; f < 60 * 5; f++) {
    a.update(dt);
    if (f > 60) {
      frames++;
      // drop: the reach guard's current lowering (approx via dropMax reset trick)
      const d = a.debug.walk.n !== last ? a.debug.walk.drop : null;
      if (d !== null) { last = a.debug.walk.n; acc.push(JSON.parse(JSON.stringify(a.debug.walk))); }
    }
  }
  const w = acc.slice(1);
  const avg = (k) => w.reduce((s, x) => s + k(x), 0) / Math.max(1, w.length);
  const mx = (k) => w.reduce((s, x) => Math.max(s, k(x)), 0);
  res.push({ seed, cycles: w.length, speed: avg((x) => x.speed), freq: avg((x) => x.freq), stride: avg((x) => x.stride), pelvis: avg((x) => x.ride.pelvis), shoulder: avg((x) => x.ride.shoulder), dropMax: mx((x) => x.drop), dropCycles: w.filter((x) => x.drop > 0.0005).length / Math.max(1, w.length), foreExt: [avg((x) => x.foreExt[0]), avg((x) => x.foreExt[1])], foreExtMax: mx((x) => Math.max(x.foreExt[0], x.foreExt[1])), liftF: avg((x) => x.liftF), liftH: avg((x) => x.liftH) });
  void dropFrames; void dropMax;
}
const f = (v) => (typeof v === 'number' ? +v.toFixed(3) : Array.isArray(v) ? v.map(f) : v);
for (const r of res) console.log(JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, f(v)]))));
const mean = (k) => res.reduce((s, r) => s + r[k], 0) / res.length;
const sum = { pelvis: mean('pelvis'), shoulder: mean('shoulder'), dropMax: Math.max(...res.map((r) => r.dropMax)), dropCycles: mean('dropCycles'), stride: mean('stride'), freq: mean('freq'), liftF: mean('liftF'), liftH: mean('liftH'), foreExtMax: Math.max(...res.map((r) => r.foreExtMax)), foreExtMean: res.reduce((s, r) => s + r.foreExt[0] + r.foreExt[1], 0) / (2 * res.length) };
console.log('SUMMARY', JSON.stringify(Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, f(v)]))));
if (ARGS.json) writeFileSync(ARGS.json, JSON.stringify({ seeds: res, summary: sum }, null, 1));
