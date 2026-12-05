#!/usr/bin/env node
// tools/app-cpu.mjs — G2: the App's own CPU per frame (frameStep minus anim.update and the renderer's draw), on the real
// extension page at dpr 2 with the manual clock, during a click-wander and the hover kinds. Reports mean / p99 / max ms.
//   node tools/app-cpu.mjs [--width=1280] [--out=artifacts/motion-m2/app/cpu.json]
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { openPage, closePage, ROOT, args, animHash } from './app-lib.mjs';

const A = args();
const OUT = path.resolve(ROOT, A.out || 'artifacts/motion-m2/app/cpu.json');
const ctx = await openPage({ width: +(A.width || 1280), frac: 0.5 });
let res;
try {
  res = await ctx.ext(`(async () => {
    const D = MochiKitten.debug, a = D.animator; D.clock.manual(true);
    let animMs = 0; const u = a.update.bind(a); a.update = (dt) => { const t0 = performance.now(); const r = u(dt); animMs += performance.now() - t0; return r; };
    const rows = [];
    const run = (n) => { for (let f = 0; f < n; f++) { animMs = 0; const t0 = performance.now(); D.clock.step(1/60, { render: 'none' }); rows.push(performance.now() - t0 - animMs); } };
    D.hover(); D.clock.step(1/60, { render: 'none' }); D.click();
    for (let k = 0; k < 40; k++) { run(20); await 0; }
    for (const kind of MochiKitten.Animator.HOVER_KINDS.filter((k) => a.supports(k))) { D.request('hover', { kind }); for (let k = 0; k < 10; k++) { run(20); await 0; } }
    a.update = u;
    rows.sort((x, y) => x - y);
    return { frames: rows.length, meanMs: rows.reduce((s, x) => s + x, 0) / rows.length, p50Ms: rows[Math.floor(rows.length * 0.5)], p99Ms: rows[Math.floor(rows.length * 0.99)], maxMs: rows[rows.length - 1] };
  })()`, { timeout: 120000 });
} finally { await closePage(ctx); }
res.animatorHash = await animHash();
for (const k of ['meanMs', 'p50Ms', 'p99Ms', 'maxMs']) res[k] = +res[k].toFixed(4);
res.G2app = res.p99Ms <= 0.1 ? 'PASS' : 'FAIL';
console.log(JSON.stringify(res));
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(res, null, 1));
