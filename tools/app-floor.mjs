// tools/app-floor.mjs — how much of the kitten the viewport's bottom edge hides (dev only, M2 app evidence).
// The SPEC §3.4 floor line sits exactly on the viewport bottom (canvas top = vh − H·21/25). This scans the page canvas
// with view.hitTest (2 px grid) in the settled sit and over a click-wander, and reports the kitten's lowest opaque
// row below the viewport bottom (css px) and the share of the kitten's rows that are hidden.
//   node tools/app-floor.mjs [--width=1280] [--seed=3] [--out=…json]
import fs from 'node:fs';
import { openPage, closePage, args, animHash } from './app-lib.mjs';

const A = args();
const width = +(A.width || 1280), seed = +(A.seed || 3);
const SCAN = `globalThis.__fl = () => { const D = MochiKitten.debug, i = D.info(), vh = innerHeight;
  let top = null, low = null;
  for (let y = 0; y < i.canvas.height; y += 2) { let hit = false;
    for (let x = 0; x < i.canvas.width; x += 2) if (D.view.hitTest(x, y)) { hit = true; break; }
    if (hit) { if (top === null) top = y; low = y; } }
  if (top === null) return null;
  const pTop = i.canvas.y + top, pLow = i.canvas.y + low;
  return { below: +(pLow - vh).toFixed(1), heightPx: pLow - pTop, hiddenFrac: +Math.max(0, (pLow - vh) / (pLow - pTop)).toFixed(3), state: i.anim.state }; }; true`;

const ctx = await openPage({ width, frac: 0.5 });
const out = { animatorHash: await animHash(), width };
try {
  await ctx.ext(SCAN);
  out.sit = await ctx.ext('__fl()');
  await ctx.ext(`(() => { const D = MochiKitten.debug; D.seed(${seed}); D.hover(); D.clock.step(1/60, { render: 'none' }); D.click(); return true; })()`);
  const walk = [];
  for (let k = 0; k < 40; k++) {
    const r = await ctx.ext(`(() => { const D = MochiKitten.debug; D.clock.step(0.25, { render: 'none' }); const i = D.info(); return i.wander.active ? __fl() : null; })()`);
    if (r && r.state === 'walk') walk.push(r);
  }
  const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  out.walk = { samples: walk.length, belowMedPx: med(walk.map((w) => w.below)), hiddenFracMed: med(walk.map((w) => w.hiddenFrac)), heightMedPx: med(walk.map((w) => w.heightPx)) };
} finally { await closePage(ctx); }
console.log(JSON.stringify(out, null, 1));
if (A.out) fs.writeFileSync(A.out, JSON.stringify(out, null, 1));
