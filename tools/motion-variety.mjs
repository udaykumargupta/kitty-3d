// usage: node tools/motion-variety.mjs  — A6 path variety of MK.Animator.planWander with the App's real root bounds
// (EK from extension/app/main.js) for edge and middle homes at several viewport widths. Pure planner check (no animation).
import { loadMK } from './motion-load.mjs';
import { readFileSync } from 'node:fs';
const MK = loadMK();
const src = readFileSync(new URL('../extension/app/main.js', import.meta.url), 'utf8');
const EK = Number((src.match(/\bEK\s*=\s*([\d.]+)/) || [])[1] || 12);
const PXCM = 9.6;
let fails = 0;
for (const vw of [1600, 1280, 900, 700, 600]) for (const frac of [0.05, 0.3, 0.5, 0.8, 0.95]) {
  const vwCm = vw / PXCM, minX = EK + 1, maxX = vwCm - EK - 1, homeX = minX + (maxX - minX) * frac;
  const combos = new Set(), traces = [];
  for (let seed = 1; seed <= 10; seed++) {
    const p = MK.Animator.planWander({ homeX, minX, maxX, seed, duration: 10 });
    combos.add(`${p.template}/${p.side}/${p.pauses.length}`);
    traces.push(p.points.map((q) => q[0]));
  }
  // simulated root traces x(t) every 0.25 s (what the e2e A6 check compares): min over consecutive seeds of max |Δx|
  const S = [];
  for (let seed = 1; seed <= 10; seed++) {
    const an = MK.Animator.create({ seed: 100 + seed });
    an.setBounds(minX, maxX); an.setPosition(homeX, 0); an.request('sit');
    for (let i = 0; i < 120; i++) an.update(1 / 60);
    an.request('wander', { homeX, seed, duration: 10 });
    const tr = [];
    for (let i = 1; i <= 600; i++) { an.update(1 / 60); if (i % 15 === 0) tr.push(an.position.x); }
    S.push(tr);
  }
  let minPair = 1e9, close = 0, pairs = 0;
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) { let m = 0; for (let k = 0; k < S[i].length; k++) m = Math.max(m, Math.abs(S[i][k] - S[j][k])); minPair = Math.min(minPair, m); pairs++; if (m < 5) close++; }
  const closeFrac = close / pairs;
  const edge = frac <= 0.05 || frac >= 0.95;
  const ok = closeFrac <= 0.05 && (combos.size >= 6 || ((edge || vw <= 700) && combos.size >= 4));
  if (!ok) fails++;
  console.log(`vw ${vw} frac ${frac}: combos ${combos.size} [${[...combos].join(' ')}] pairs < 5 cm apart ${close}/${pairs} (min ${minPair.toFixed(1)} cm) ${ok ? 'ok' : 'FAIL'}`);
}
console.log(`EK=${EK}`, fails ? `FAIL ${fails}` : 'ALL OK');
process.exit(fails ? 1 : 0);
