// tools/motion-homet.mjs — [motion M2, AN7] the verify2 homeT sweep (5 widths x 5 home fractions x N seeds, App-like bounds
// [13, vw-13], home clamped to [21, vw-21]) plus idle time (root speed < 1 cm/s between the rise and the final face) and
// the longest still stretch. usage: node tools/motion-homet.mjs [N=40] [--json=out.json]
import { loadMK } from './motion-load.mjs';
import { writeFileSync } from 'node:fs';
const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const POS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const MK = loadMK(); const DT = 1 / 60; const N = +(POS[0] || 40);
const rows = [];
for (const px of [600, 700, 900, 1280, 1600]) for (const fr of [0, 0.5, 0.8, 0.95, 1]) for (let s = 1; s <= N; s++) {
  const vw = px / 9.6, minX = 13, maxX = vw - 13, homeX = Math.max(21, Math.min(vw - 21, fr * vw)); const seed = (s * 2654435761) >>> 0;
  const a = MK.Animator.create({ seed: s }); a.setBounds(minX, maxX); a.setPosition(homeX, 0); a.request('sit'); for (let i = 0; i < 200; i++) a.update(DT);
  let res = null; const t0 = a.time; a.request('wander', { homeX, seed, duration: 10, lookAt: [homeX, 14, 18] }).then((r) => { res = r; });
  let far = 0, idle = 0, still = 0, stillMax = 0, px0 = a.position.x;
  for (let f = 0; f < 1300 && !res; f++) {
    a.update(DT); await null; far = Math.max(far, Math.abs(a.position.x - homeX));
    const t = a.time - t0, v = Math.abs(a.position.x - px0) / DT; px0 = a.position.x;
    const w = a.debug.wander, active = t > 1.0 && (!(w && w.homeT > 0) || t < w.homeT);   // between the rise and the arrival
    if (active) { if (v < 1) { idle += DT; still += DT; stillMax = Math.max(stillMax, still); } else still = 0; }
  }
  const w = a.debug.wander; rows.push({ px, fr, s, homeT: w && w.homeT, doneT: +(a.time - t0).toFixed(2), res, far: +far.toFixed(1), err: Math.abs(a.position.x - homeX), idle: +idle.toFixed(2), stillMax: +stillMax.toFixed(2), tpl: MK.Animator.planWander({ homeX, minX, maxX, seed, duration: 10 }).template });
}
const h = rows.map((r) => r.homeT).filter((x) => x != null).sort((x, y) => x - y);
const out = rows.filter((r) => !(r.homeT >= 9.5 && r.homeT <= 10.5)), out2 = rows.filter((r) => !(r.homeT >= 9.0 && r.homeT <= 11.5));
const sum = { n: rows.length, notDone: rows.filter((r) => r.res !== 'done').length, homeTmin: h[0], p5: h[Math.floor(h.length * 0.05)], p50: h[Math.floor(h.length / 2)], p95: h[Math.floor(h.length * 0.95)], max: h[h.length - 1],
  outside95_105: out.length, outside90_115: out2.length, doneAfterMax: +Math.max(...rows.map((r) => r.doneT - r.homeT)).toFixed(2), errMax: +Math.max(...rows.map((r) => r.err)).toFixed(3), farMin: Math.min(...rows.map((r) => r.far)),
  idleMax: Math.max(...rows.map((r) => r.idle)), idleOver2: rows.filter((r) => r.idle > 2.0).length, stillMax: Math.max(...rows.map((r) => r.stillMax)), stillOver12: rows.filter((r) => r.stillMax > 1.2).length };
const byPx = {}; for (const r of rows) { const b = byPx[r.px] || (byPx[r.px] = { idleMax: 0, stillMax: 0, out: 0 }); b.idleMax = Math.max(b.idleMax, r.idle); b.stillMax = Math.max(b.stillMax, r.stillMax); if (!(r.homeT >= 9.5 && r.homeT <= 10.5)) b.out++; }
console.log(JSON.stringify(sum)); console.log('byWidth', JSON.stringify(byPx));
console.log('worst', JSON.stringify(out.sort((x, y) => Math.abs(y.homeT - 10) - Math.abs(x.homeT - 10)).slice(0, 12).map((r) => [r.px, r.fr, r.s, r.homeT && +r.homeT.toFixed(2), r.tpl, r.far])));
if (ARGS.json) writeFileSync(ARGS.json, JSON.stringify({ summary: sum, byPx, rows }, null, 1));
