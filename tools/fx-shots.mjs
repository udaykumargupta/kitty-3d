#!/usr/bin/env node
// tools/fx-shots.mjs — DEV ONLY. Renders of MK.Effects over the real kitten (demo/playground.html, the real MK.App on
// the manual clock): 2× close-up crops on a light and a dark page, with and without reduced motion, while petted
// (hearts) and asleep (z's, needs the rest pack's `sleep`). Writes to --out (default artifacts/fx-shots/):
//   <scene>-f<i>.png   2× crops (280 × 220 css around the head)      <scene>-sheet.png  the frames side by side
//   <scene>-page.png   one full viewport at dpr 1 (page size)          log.json           per frame: particles, state, contrast
//   node tools/fx-shots.mjs [--only=pet-light,...] [--out=DIR]
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, fileUrl } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FF = '/opt/homebrew/bin/ffmpeg';
const A = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const OUT = A.out ? path.resolve(String(A.out)) : path.join(ROOT, 'artifacts/fx-shots');
const only = A.only ? String(A.only).split(',') : null;
mkdirSync(OUT, { recursive: true });

const SCENES = [
  { name: 'pet-light', mode: 'pet' }, { name: 'pet-dark', mode: 'pet', dark: true }, { name: 'pet-reduced', mode: 'pet', reduced: true },
  { name: 'sleep-light', mode: 'sleep' }, { name: 'sleep-dark', mode: 'sleep', dark: true }, { name: 'sleep-reduced', mode: 'sleep', reduced: true },
];
const FRAMES = { pet: [1.2, 1.7, 2.3, 3.0], sleep: [2.0, 3.0, 4.4, 6.0] };   // s after purr on / after 'sleep'

const lum = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => +((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2);

async function scene(browser, sc, log) {
  const q = `panel=0&freeze=1&x=0.6&seed=7${sc.dark ? '&dark=1' : ''}`;
  const page = await browser.newPage('about:blank', { width: 1100, height: 700, dpr: 2 });
  try {
    if (sc.reduced) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.goto(fileUrl(path.join(ROOT, 'demo/playground.html')) + '?' + q);
    await page.waitFor('globalThis.MochiKitten && MochiKitten.debug && MochiKitten.debug.clock', { timeout: 15000 });
    await page.eval('MochiKitten.debug.clock.manual(true); MochiKitten.debug.clock.step(3.0, { render: "none" }); true');
    await new Promise((r) => setTimeout(r, 1500));   // the host's mount fade-in runs on the real clock   // past the mount fade-in
    let t0 = 0;
    if (sc.mode === 'sleep') {
      const ok = await page.eval('MochiKitten.debug.anim.supports("sleep")');
      if (!ok) { log[sc.name] = { pending: "the rest pack's 'sleep' is not ready" }; console.log(`${sc.name}: pending (sleep not supported)`); return; }
      const r = await page.eval(`(() => { const D = MochiKitten.debug, f = D.brain && D.brain.info ? D.brain.info().features : null;
        const viaBrain = Array.isArray(f) ? f.includes('brain-sleep') || f.includes('sleep') : !!(f && (f['brain-sleep'] || f.sleep));
        if (viaBrain) D.brain.request('sleep', { skipLoaf: true }); else D.request('sleep', { skipLoaf: true }); let t = 0;
        for (let i = 0; i < 2400 && D.anim.state !== 'sleep'; i++) { D.clock.step(0.05, { render: 'none' }); t += 0.05; } return { t, state: D.anim.state }; })()`, { timeout: 60000 });
      if (r.state !== 'sleep') { log[sc.name] = { pending: `never reached sleep (${r.state})` }; return; }
    }
    const frames = [];
    for (let i = 0; i < FRAMES[sc.mode].length; i++) {
      const target = FRAMES[sc.mode][i], dt = target - t0; t0 = target;
      const st = await page.eval(`(() => { const D = MochiKitten.debug, n = Math.round(${dt} * 60);
        for (let k = 0; k < n; k++) { if (${sc.mode === 'pet'}) D.anim.setPetting(0.8); D.clock.step(1 / 60, { render: k === n - 1 ? 'each' : 'none' }); }
        const inf = D.info(), L = D.overlay.fx, parts = [...L.children].filter((e) => e.style.visibility === 'visible' && +e.style.opacity > 0.02)
          .map((e) => { const r = e.getBoundingClientRect(); return { kind: e.firstChild.children.length > 2 ? 'heart' : 'z', x: +(r.x + r.width / 2).toFixed(1), y: +(r.y + r.height / 2).toFixed(1), w: +r.width.toFixed(1), op: +e.style.opacity }; });
        return { state: D.anim.state, head: inf.head, canvas: inf.canvas, fx: D.effects.info(), parts }; })()`, { timeout: 30000 });
      const clip = { x: Math.max(0, Math.round(st.head.x - 140)), y: Math.max(0, Math.round(st.head.y - (sc.mode === 'sleep' ? 170 : 150))), width: 280, height: 220 };
      const file = path.join(OUT, `${sc.name}-f${i}.png`);
      await page.screenshot(file, { clip });
      frames.push({ t: target, ...st, clip, file: path.basename(file) });
    }
    // page-size frame (dpr 1)
    await page.setViewport({ width: 1100, height: 700, dpr: 1 });
    await page.eval('MochiKitten.debug.clock.step(1 / 60, { render: "each" }); true');
    await page.screenshot(path.join(OUT, `${sc.name}-page.png`));
    const bg = sc.dark ? [0x16, 0x18, 0x1c] : [255, 255, 255];
    const pal = frames[frames.length - 1].fx.palette || (sc.dark ? 'dark' : 'light');
    const col = { light: { heart: [0xe8, 0x69, 0x8b], z: [0x6f, 0x7f, 0x99] }, dark: { heart: [0xf2, 0x84, 0x9f], z: [0xb9, 0xc5, 0xd9] } }[pal];
    const glyph = sc.mode === 'pet' ? col.heart : col.z;
    log[sc.name] = { palette: pal, contrast: ratio(lum(...glyph), lum(...bg)), frames };
    console.log(`${sc.name}: palette ${pal}, contrast ${log[sc.name].contrast}, particles per frame ${frames.map((f) => f.parts.length).join('/')}, states ${[...new Set(frames.map((f) => f.state))].join(',')}`);
    if (existsSync(FF)) execFileSync(FF, ['-y', '-v', 'error', ...frames.flatMap((f) => ['-i', path.join(OUT, f.file)]), '-filter_complex', `hstack=inputs=${frames.length}`, path.join(OUT, `${sc.name}-sheet.png`)]);
  } finally { await page.close(); }
}

const browser = await launch();
const log = {};
try {
  for (const sc of SCENES) if (!only || only.includes(sc.name)) await scene(browser, sc, log);
} finally { await browser.close(); }
writeFileSync(path.join(OUT, 'log.json'), JSON.stringify(log, null, 1));
console.log('->', OUT);
