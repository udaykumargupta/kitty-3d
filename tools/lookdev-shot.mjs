#!/usr/bin/env node
// tools/lookdev-shot.mjs — [look-dev B] render one viewer still (dev helper).
// Usage: node tools/lookdev-shot.mjs <out.png> [viewer params as key=value ...] [--look=json] [--eval=js]
//        [--head=yawOff,pitch,dist,fov,up,fwd]  camera aimed at the eye midpoint (+up, +fwd along the head's facing)
//   e.g. node tools/lookdev-shot.mjs /tmp/face.png coat=ginger pose=walkToward quality=hero yaw=0 pitch=5 dist=14 target=0,8.2,5 w=600 h=600
import { launch, fileUrl } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const out = path.resolve(argv[0]);
const kv = Object.fromEntries(argv.slice(1).filter((a) => !a.startsWith('--')).map((a) => a.split(/=(.*)/s).slice(0, 2)));
const flags = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => { const m = /^--([^=]+)=?(.*)$/s.exec(a); return [m[1], m[2]]; }));
const params = new URLSearchParams({ ui: '0', freeze: '1', bg: 'white', dpr: '2', ...kv });
const w = Number(params.get('w') || 800), h = Number(params.get('h') || 600);
const browser = await launch();
try {
  const page = await browser.newPage(`${fileUrl(path.join(HERE, '../demo/viewer.html'))}?${params}`, { width: w, height: h, dpr: 1 });
  await page.waitFor('window.viewer && window.viewer.ready', { timeout: 60000 });
  const info = await page.eval(`(() => { const v = window.viewer;
    ${flags.look ? `v.view.setLook(${flags.look});` : ''}
    ${flags.backdrop ? `document.body.style.background = ${JSON.stringify(flags.backdrop)};` : ''}
    ${flags.head ? `(() => { const [yo, pi, di, fo, up, fw] = [${flags.head}];
      const V = v.view, L = V.boneWorld('eyeL'), R = V.boneWorld('eyeR'), H = V.boneWorld('head');
      const c = [(L[0] + R[0]) / 2, (L[1] + R[1]) / 2, (L[2] + R[2]) / 2], f = [c[0] - H[0], 0, c[2] - H[2]], fl = Math.hypot(f[0], f[2]) || 1;
      const yaw = Math.atan2(f[0] / fl, f[2] / fl) + yo * Math.PI / 180;
      V.setCamera({ yaw, pitch: pi * Math.PI / 180, dist: di, fov: fo, target: [c[0] + f[0] / fl * fw, c[1] + up, c[2] + f[2] / fl * fw] }); })();` : ''}
    ${flags.eval || ''}
    v.render(); return { gl: v.view.gl.getError(), stats: v.view.stats() }; })()`);
  await new Promise((r) => setTimeout(r, 150));
  await page.screenshot(out);
  if (page.errors.length) console.log('page errors', page.errors.map((e) => e.text));
  console.log(JSON.stringify(info));
} finally { await browser.close(); }
