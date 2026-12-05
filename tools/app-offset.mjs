#!/usr/bin/env node
// tools/app-offset.mjs — M2 P1 check of the renderer image offset (I1: view.setImageOffset / view.imageOffset).
// Renders the default page framing (384x240 css, dpr 2) on demo/viewer.html at offset (0,0) and at shifted offsets and
// checks: (1) the shifted render equals the (0,0) render moved by the same css px (mean |diff| <= 1/255 on the overlap,
// 2 px border ignored); (2) project() moves by exactly the offset (<= 0.01 px); (3) hitTest() at the shifted point of a
// projected bone returns the same bone as at the unshifted point; (4) the offset survives resize(); (5) setCamera() ignores it.
//   node tools/app-offset.mjs [--out=artifacts/motion-m2/app/step-1] [--quality=medium] [--pose=sit]
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const OUT = path.resolve(ROOT, A.out || 'artifacts/motion-m2/app/step-1');
const W = 384, H = 240, DPR = 2;
const url = `${fileUrl(path.join(ROOT, 'demo/viewer.html'))}?coat=ginger&quality=${A.quality || 'medium'}&pose=${A.pose || 'sit'}&w=${W}&h=${H}&dpr=${DPR}&ui=0&freeze=1&framing=default&bg=white`;
const CASES = [[80.5, 0], [-60, 0], [0, 12.5], [-30.5, -8]];   // all whole device px at dpr 2 (so a shifted image is comparable)

const b = await launch();
const res = { url, cases: [], ok: true };
try {
  const p = await b.newPage(url, { width: W, height: H, dpr: DPR });
  await p.waitFor('window.viewer && window.viewer.ready', { timeout: 30000 });
  await p.eval(`(() => {
    const v = window.viewer.view, c = document.getElementById('c');
    const cv = document.createElement('canvas'); cv.width = c.width; cv.height = c.height;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    window.__grab = (dx, dy) => { v.setImageOffset(dx, dy); v.render(); ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(c, 0, 0);
      return ctx.getImageData(0, 0, cv.width, cv.height).data; };
    window.__img0 = window.__grab(0, 0);
    window.__bones = ['head', 'neck', 'spine2', 'pelvis', 'upperarm_l', 'forearm_l', 'thigh_r'].filter((n) => { try { return v.boneWorld(n); } catch (e) { return false; } });
    return true; })()`);
  for (const [dx, dy] of CASES) {
    const r = await p.eval(`(() => {
      const v = window.viewer.view, c = document.getElementById('c'), dx = ${dx}, dy = ${dy}, d = ${DPR};
      v.setImageOffset(0, 0);
      const P0 = window.__bones.map((n) => v.project(v.boneWorld(n)));
      const H0 = P0.map((q) => { const h = v.hitTest(q[0], q[1]); return h && h.bone; });
      const img1 = window.__grab(dx, dy), img0 = window.__img0;
      const P1 = window.__bones.map((n) => v.project(v.boneWorld(n)));
      const H1 = P0.map((q) => { const h = v.hitTest(q[0] + dx, q[1] + dy); return h && h.bone; });
      const W = c.width, H = c.height, sx = Math.round(dx * d), sy = Math.round(dy * d), B = 2 * d;
      let sum = 0, n = 0, mx = 0, big = 0;
      for (let y = B; y < H - B; y++) { const y0 = y - sy; if (y0 < B || y0 >= H - B) continue;
        for (let x = B; x < W - B; x++) { const x0 = x - sx; if (x0 < B || x0 >= W - B) continue;
          const i = (y * W + x) * 4, j = (y0 * W + x0) * 4;
          for (let k = 0; k < 4; k++) { const e = Math.abs(img1[i + k] - img0[j + k]); sum += e; n++; if (e > mx) mx = e; if (e > 8) big++; } } }
      // also: the unshifted render must differ (the offset actually did something)
      let moved = 0; for (let i = 0; i < img0.length; i += 4 * 97) if (img0[i + 3] !== img1[i + 3]) moved++;
      const projErr = Math.max(...P0.map((q, i) => Math.max(Math.abs(P1[i][0] - q[0] - dx), Math.abs(P1[i][1] - q[1] - dy))));
      const hitSame = H0.filter((h, i) => h && h === H1[i]).length, hitTotal = H0.filter(Boolean).length;
      const io = v.imageOffset;
      return { dx, dy, meanDiff255: sum / n, maxDiff: mx, bigFrac: big / n, moved, projErr, hitSame, hitTotal, imageOffset: io };
    })()`);
    r.pass = r.meanDiff255 <= 1 && r.projErr <= 0.01 && r.hitSame === r.hitTotal && r.hitTotal > 0 && r.moved > 0 && r.imageOffset[0] === dx && r.imageOffset[1] === dy;
    if (!r.pass) res.ok = false;
    res.cases.push(r);
    console.log(`${r.pass ? 'ok  ' : 'FAIL'} offset (${dx}, ${dy}) mean|diff| ${r.meanDiff255.toFixed(4)}/255 max ${r.maxDiff} >8: ${(100 * r.bigFrac).toFixed(3)}% projErr ${r.projErr.toExponential(2)} px hit ${r.hitSame}/${r.hitTotal}`);
  }
  // survives resize(); setCamera ignores it; (0,0) restores the first image exactly
  const misc = await p.eval(`(() => {
    const v = window.viewer.view;
    v.setImageOffset(20, 0); const a = v.project([0, 5, 0]);
    v.resize(${W}, ${H}, ${DPR}); const b = v.project([0, 5, 0]);
    v.setCamera({ yaw: 0.4, pitch: 0.15, dist: 70, target: [0, 6, 0], fov: 20 }); const c1 = v.project([0, 5, 0]);
    v.setImageOffset(0, 0); const c0 = v.project([0, 5, 0]);
    v.setCamera(null);
    const img = window.__grab(0, 0), img0 = window.__img0; let same = img.length === img0.length;
    for (let i = 0; same && i < img.length; i++) if (img[i] !== img0[i]) same = false;
    return { survivesResize: Math.abs(a[0] - b[0]) < 1e-6, camIgnores: Math.abs(c1[0] - c0[0]) < 1e-6, zeroIdentical: same };
  })()`);
  res.misc = misc;
  if (!misc.survivesResize || !misc.camIgnores || !misc.zeroIdentical) res.ok = false;
  console.log(`${misc.survivesResize ? 'ok  ' : 'FAIL'} survives resize   ${misc.camIgnores ? 'ok  ' : 'FAIL'} setCamera ignores   ${misc.zeroIdentical ? 'ok  ' : 'FAIL'} (0,0) re-render identical`);
  // evidence image: (0,0) and (80.5,0) side by side
  await p.eval('window.__grab(80.5, 0); true');
  mkdirSync(OUT, { recursive: true });
  await p.screenshot(path.join(OUT, 'offset-80.5.png'));
  await p.eval('window.__grab(0, 0); true');
  await p.screenshot(path.join(OUT, 'offset-0.png'));
  const errs = p.errors.map((e) => e.text);
  res.pageErrors = errs;
  if (errs.length) res.ok = false;
} finally { await b.close(); }
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'app-offset.json'), JSON.stringify(res, null, 1));
console.log(res.ok ? 'ALL OK' : 'FAIL');
process.exit(res.ok ? 0 : 1);
