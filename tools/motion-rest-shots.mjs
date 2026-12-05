// tools/motion-rest-shots.mjs — [motion M3, A-REST] small stills of the rest pack with the real fur renderer
// (demo/motion.html lab, life frozen, fixed dt 1/60). usage: node tools/motion-rest-shots.mjs <outDir> <shot>[,<shot>...]
//   [--w=360 --h=240] [--cols=4] [--frames=t1,t2,...]
//   shots: <seq>:<cam>  seq = loaf | sleep | wakeA | wakeF | stir | doze ; cam = front34 | front | page | side | top
import { launch, fileUrl } from './chrome.mjs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const POS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const OUT = path.resolve(POS[0] || 'artifacts/motion-rest-shots');
const SHOTS = (POS[1] || 'sleep:front34').split(',');
const FRAMES = ARGS.frames ? JSON.stringify(String(ARGS.frames).split(',').map(Number)) : '[1, 6, 12, 16.5, 17.5, 18.5, 19.5, 20.5, 21.5, 23, 27, 31.5]';
const W = +(ARGS.w || 360), H = +(ARGS.h || 240), COLS = +(ARGS.cols || 4);
mkdirSync(OUT, { recursive: true });
const DEFS = `(() => {
  const DT = 1 / 60, adv = (a, s) => { for (let i = 0; i < Math.round(s / DT); i++) a.update(DT); };
  const CAMS = {
    front34: { yaw: 0.62, pitch: 0.16, dist: 55, target: [0, 4.5, 0], fov: 20 },
    front: { yaw: 0, pitch: 0.12, dist: 55, target: [0, 4.5, 0], fov: 20 },
    side: { yaw: Math.PI / 2, pitch: 0.1, dist: 55, target: [0, 4.5, 0], fov: 20 },
    top: { yaw: 0.3, pitch: 1.0, dist: 60, target: [0, 3, 0], fov: 20 },
    page: { yaw: 0, pitch: 10 * Math.PI / 180, dist: 68.3, target: [0, 6.5, 0], fov: 20 },
  };
  window.__mkRest = (name, seed) => {
    const [seq, camName] = name.split(':'), cam = CAMS[camName || 'front34'];
    const base = (a) => { a.setBounds(-45, 45); a.setPosition(0, 0); a.debug.lifeScale = 0; a.request('sit'); adv(a, 2.5); };
    if (seq === 'loaf') return { title: 'sit -> loaf', cam, follow: true, cx: 0, setup(a) { base(a); a.request('loaf'); }, T: 3, frames: [0.3, 0.6, 0.9, 1.2, 1.5, 1.9, 2.5, 3.0] };
    if (seq === 'sleep') return { title: 'sleep', cam, follow: true, cx: 0, setup(a) { base(a); a.request('sleep', { seed }); }, T: 32, frames: null };
    if (seq === 'doze') return { title: 'doze (reduced)', cam, follow: true, cx: 0, setup(a) { base(a); a.request('sleep'); }, T: 32, frames: null };
    if (seq === 'wakeA' || seq === 'wakeF' || seq === 'stir') return { title: seq, cam, follow: true, cx: 0,
      setup(a) { base(a); a.request('sleep'); adv(a, 34); a.request('wake', { mode: seq === 'stir' ? 'stir' : seq === 'wakeA' ? 'approach' : 'full' }); }, T: 9, frames: [0.2, 0.5, 1.0, 1.6, 2.4, 3.2, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0] };
    throw new Error('unknown ' + name);
  };
  return 1;
})()`;
const browser = await launch();
try {
  for (const name of SHOTS) {
    const reduced = name.startsWith('doze');
    const page = await browser.newPage(fileUrl('demo/motion.html') + '?freeze=1' + (reduced ? '&reduced=1' : ''), { width: Math.max(1200, COLS * W), height: 1000, dpr: 1 });
    try {
      await page.waitFor('window.lab && window.lab.ready', { timeout: 30000 });
      await page.eval(DEFS);
      await page.eval("(() => { const c = document.getElementById('trails'); if (c) { c.checked = false; c.dispatchEvent(new Event('change')); } return 1; })()");
      const r = JSON.parse(await page.eval(`(async () => {
        const spec = window.__mkRest(${JSON.stringify(name)}, 3);
        if (!spec.frames) spec.frames = ${FRAMES};
        lab.SEQUENCES.__cur = spec;
        const r = await lab.shoot('__cur', { cols: ${COLS}, cellW: ${W}, cellH: ${H} });
        return JSON.stringify(r);
      })()`, { timeout: 600000 }));
      const file = path.join(OUT, name.replace(/:/g, '-') + '.png');
      await page.screenshot(file, { clip: { x: 0, y: 0, width: r.width, height: r.height } });
      console.log(name, '->', file, r.frames.map((f) => `${f.t}:${f.state}`).join(' '));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
