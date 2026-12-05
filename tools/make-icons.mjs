#!/usr/bin/env node
// tools/make-icons.mjs — draws Mochi's toolbar/extension icons as SVG and rasterises them with
// tools/chrome.mjs (page sized to the icon, dpr 1, transparent background).
//
//   node tools/make-icons.mjs            → extension/icons/icon-{16,32,48,128}.png        (ginger, awake = "on")
//                                          extension/icons/icon-off-{16,32,48,128}.png    (grey, asleep  = "off")
//                                          artifacts/shell/icons-preview.png               (contact sheet to eyeball)
//   node tools/make-icons.mjs --svg      → also writes the SVG sources next to the preview
//
// Each size has its own level of detail: 16 px is drawn on its own 16-unit grid so it stays crisp;
// 32/48 drop whiskers and fine stripes; 128 gets the full drawing.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'extension', 'icons');
const ART_DIR = path.join(ROOT, 'artifacts', 'shell');
const SIZES = [16, 32, 48, 128];

// ------------------------------------------------------------------ palette

const ON = {   // [v2 face] the peach kitten: pale peach fur, soft orange stripes, dark button eyes, pink nose
  furLight: '#fbd9bd',
  fur: '#f4b88e',
  furDark: '#e3925f',
  edge: '#c8784a',
  stripe: '#e48552',
  cream: '#fff5ee',
  innerEar: '#f5b3aa',
  innerEarDeep: '#df8f86',
  nose: '#f09ca0',
  noseLight: '#f8c3c3',
  noseEdge: '#c97277',
  irisIn: '#3a2c27',
  irisMid: '#241a17',
  irisOut: '#140e0c',
  limbal: '#0b0807',
  rim: '#1c1410',
  pupil: '#080605',
  mouth: '#b86565',
  whisker: '#fffaf5',
  shine: '#ffffff',
};

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** Grey "off" palette: luminance-preserving greys, flattened toward a mid grey so it reads as inactive. */
function greyPalette(p) {
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    const [r, g, b] = hexToRgb(v);
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const t = k === 'shine' || k === 'whisker' ? 0 : 0.3;
    const g2 = y + (150 - y) * t;
    out[k] = toHex(g2, g2, g2 + 2);
  }
  return out;
}
const OFF = greyPalette(ON);

// ------------------------------------------------------------------ drawing

const mirror = (d) => d.replace(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g, (_, x, y) => `${+(128 - +x).toFixed(2)} ${y}`);
const f = (n) => +n.toFixed(2);

/** Almond eye outline centred on (cx, cy); side = -1 for the viewer-left eye, +1 for the right one. */
function almond(cx, cy, side, s = 1) {
  // outer corner sits a little higher than the inner (nose-side) corner, like a real cat eye
  const pts = [[-11.7, -1.4], [-8.2, -12.9], [7.6, -12.3], [11.1, 1.6], [7.4, 11.6], [-8.8, 11.2]];
  const p = pts.map(([x, y]) => [f(cx + (side < 0 ? x : -x) * s), f(cy + y * s)]);
  return `M ${p[0][0]} ${p[0][1]} C ${p[1][0]} ${p[1][1]} ${p[2][0]} ${p[2][1]} ${p[3][0]} ${p[3][1]} C ${p[4][0]} ${p[4][1]} ${p[5][0]} ${p[5][1]} ${p[0][0]} ${p[0][1]} Z`;
}

/** Full/mid/low detail kitten head in a 128-unit box. */
function head128(P, level, awake) {
  const full = level === 'full';
  const low = level === 'low';
  const k = full ? 1 : level === 'mid' ? 1.55 : 2.3; // stroke scale so lines survive downsampling

  const earL = 'M 14 72 C 11 54 12 31 20.5 12.5 C 22 9.2 25.6 8.6 28.2 10.6 C 39.5 19.5 50.5 28.5 58.5 35 Z';
  const innerEarL = 'M 23.4 60 C 22.2 45 23 31.5 27 21 C 35.2 27.5 43.4 34.5 49.6 40 C 39.4 44 29.8 51 23.4 60 Z';
  const headPath = 'M 64 29 C 46.5 29 31.5 34.5 23 46.5 C 14.5 58.5 10 71.5 11.5 84 C 13.5 100 31.5 113.5 64 116.5 C 96.5 113.5 114.5 100 116.5 84 C 118 71.5 113.5 58.5 105 46.5 C 96.5 34.5 81.5 29 64 29 Z';
  // cheek fluff breaking the outline, like a real kitten's
  const tuftL = 'M 13 78.5 C 9.4 80.5 7 83 5.6 86 C 8.6 85.1 11 85.1 12.8 85.9 C 10.4 88.5 9 91.5 8.8 94.5 C 11.4 92.5 14 91.5 16.6 91.5 Z';

  const eyes = [];
  for (const [cx, side] of [[44, -1], [84, 1]]) {
    const cy = 74;
    const outline = almond(cx, cy, side);
    if (!awake) {
      // asleep: the closed lid is a soft, slightly smiling line with a hint of lashes
      const ox = cx + side * -11.4;
      const ix = cx + side * 10.8;
      eyes.push(`<path d="M ${f(ox)} ${cy - 1.6} C ${f(cx + side * -5)} ${cy + 5.6} ${f(cx + side * 5)} ${cy + 5.8} ${f(ix)} ${cy + 1.2}" fill="none" stroke="${P.rim}" stroke-width="${f(2.2 * Math.min(k, 1.8))}" stroke-linecap="round"/>`);
      continue;
    }
    const id = side < 0 ? 'L' : 'R';
    eyes.push(`<clipPath id="eye${id}"><path d="${outline}"/></clipPath>`);
    eyes.push(`<path d="${outline}" fill="url(#iris)"/>`);
    eyes.push(`<g clip-path="url(#eye${id})">`);
    if (full) {
      // radial iris fibres + darker limbal ring
      const fib = [];
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2 + (side < 0 ? 0 : 0.11);
        const r0 = 5.2;
        const r1 = 10.4 + (i % 3) * 0.6;
        fib.push(`M ${f(cx + Math.cos(a) * r0)} ${f(cy + 0.6 + Math.sin(a) * r0)} L ${f(cx + Math.cos(a) * r1)} ${f(cy + 0.6 + Math.sin(a) * r1)}`);
      }
      eyes.push(`<path d="${fib.join(' ')}" stroke="${P.limbal}" stroke-opacity="0.22" stroke-width="0.7" fill="none"/>`);
      eyes.push(`<circle cx="${cx}" cy="${cy + 0.6}" r="11.6" fill="none" stroke="${P.limbal}" stroke-opacity="0.55" stroke-width="2.4"/>`);
    }
    eyes.push(`<ellipse cx="${cx}" cy="${cy + 0.4}" rx="${low ? 4.8 : 4.4}" ry="${low ? 8.6 : 8.4}" fill="${P.pupil}"/>`);
    eyes.push(`<rect x="${cx - 14}" y="${cy - 13}" width="28" height="11" fill="url(#lidShade)"/>`);
    if (full) eyes.push(`<ellipse cx="${cx + 2}" cy="${cy - 4.4}" rx="6.4" ry="3.6" fill="url(#cornea)"/>`);
    eyes.push('</g>');
    eyes.push(`<path d="${outline}" fill="none" stroke="${P.rim}" stroke-width="${f(1.5 * k)}" stroke-linejoin="round"/>`);
    eyes.push(`<circle cx="${cx + 3.4}" cy="${cy - 4.2}" r="${low ? 2.6 : full ? 1.9 : 2.2}" fill="${P.shine}" fill-opacity="0.95"/>`);
  }

  const stripes = [];
  const centerStripe = 'M 62.4 33.5 C 62.9 41 63.2 47.5 64 55 C 64.8 47.5 65.1 41 65.6 33.5 Z';
  const flankL = 'M 51.6 36 C 53.8 41.8 55.4 47.4 57 53 C 56.9 47 56.2 41.4 54.8 35.5 Z';
  const outerL = 'M 40.5 42 C 44.2 45.8 47 49.8 49.2 54.6 C 48 49.2 45.8 45 43.2 41 Z';
  const cheekL1 = 'M 31 79.6 C 25 80 19.4 81.6 14.4 84.6 C 19.8 83.6 25.2 83 30.8 82.5 Z';
  const cheekL2 = 'M 33.4 88.6 C 28.2 90 23.6 92.4 19.6 95.8 C 24.4 93.8 28.8 92.4 33.8 91.5 Z';
  stripes.push(centerStripe, flankL, mirror(flankL));
  if (!low) stripes.push(outerL, mirror(outerL), cheekL1, mirror(cheekL1));
  if (full) stripes.push(cheekL2, mirror(cheekL2));

  const whiskers = full ? [
    'M 51 96.2 C 39 93.4 27 92.4 14.5 93.4',
    'M 51.4 99 C 39 98.8 27 99.8 14.4 102.6',
    'M 52.2 101.6 C 41.4 103.4 31 106.6 21.6 111.2',
  ].flatMap((d) => [d, mirror(d)]) : [];

  return `
  <defs>
    <radialGradient id="furG" cx="42%" cy="36%" r="74%">
      <stop offset="0" stop-color="${P.furLight}"/>
      <stop offset="0.58" stop-color="${P.fur}"/>
      <stop offset="1" stop-color="${P.furDark}"/>
    </radialGradient>
    <linearGradient id="earG" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${P.fur}"/>
      <stop offset="1" stop-color="${P.furDark}"/>
    </linearGradient>
    <linearGradient id="innerEarG" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${P.innerEarDeep}"/>
      <stop offset="1" stop-color="${P.innerEar}"/>
    </linearGradient>
    <radialGradient id="iris" cx="50%" cy="56%" r="58%">
      <stop offset="0" stop-color="${P.irisIn}"/>
      <stop offset="0.5" stop-color="${P.irisMid}"/>
      <stop offset="1" stop-color="${P.irisOut}"/>
    </radialGradient>
    <linearGradient id="lidShade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="cornea" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#fff" stop-opacity="0.42"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="creamG" cx="50%" cy="50%" r="50%">
      <stop offset="0.5" stop-color="${P.cream}"/>
      <stop offset="1" stop-color="${P.cream}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="noseG" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${P.noseLight}"/>
      <stop offset="1" stop-color="${P.nose}"/>
    </linearGradient>
    ${full ? '<filter id="soft" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="0.55"/></filter>' : ''}
  </defs>
  <path d="${earL}" fill="url(#earG)" stroke="${P.edge}" stroke-opacity="0.3" stroke-width="${k}"/>
  <path d="${mirror(earL)}" fill="url(#earG)" stroke="${P.edge}" stroke-opacity="0.3" stroke-width="${k}"/>
  <path d="${innerEarL}" fill="url(#innerEarG)"/>
  <path d="${mirror(innerEarL)}" fill="url(#innerEarG)"/>
  ${full ? `<path d="M 26 57 C 26.5 49 28 42 31 35 M 30 58 C 32 51 34.5 45.5 38 40 M 102 57 C 101.5 49 100 42 97 35 M 98 58 C 96 51 93.5 45.5 90 40" fill="none" stroke="${P.cream}" stroke-opacity="0.8" stroke-width="1.1" stroke-linecap="round"/>` : ''}
  <path d="${tuftL}" fill="${P.fur}"/>
  <path d="${mirror(tuftL)}" fill="${P.fur}"/>
  <path d="${headPath}" fill="url(#furG)" stroke="${P.edge}" stroke-opacity="0.28" stroke-width="${k}"/>
  <g fill="${P.stripe}" fill-opacity="${low ? 0.62 : full ? 0.5 : 0.55}"${full ? ' filter="url(#soft)"' : ''}>
    ${stripes.map((d) => `<path d="${d}"/>`).join('')}
  </g>
  <ellipse cx="64" cy="71" rx="8.5" ry="12.5" fill="${P.furLight}" fill-opacity="0.3"/>
  <ellipse cx="55.4" cy="97.5" rx="12" ry="9" fill="url(#creamG)"/>
  <ellipse cx="72.6" cy="97.5" rx="12" ry="9" fill="url(#creamG)"/>
  <ellipse cx="64" cy="107.6" rx="13.5" ry="8.2" fill="url(#creamG)"/>
  ${eyes.join('\n  ')}
  <path d="M 58.6 87.4 C 59.2 85.6 68.8 85.6 69.4 87.4 C 69.8 89.8 66.3 92.8 64 93.8 C 61.7 92.8 58.2 89.8 58.6 87.4 Z" fill="url(#noseG)" stroke="${P.noseEdge}" stroke-opacity="0.45" stroke-width="${f(0.8 * k)}"/>
  ${low ? '' : `<path d="M 64 93.8 L 64 97.6 M 64 97.6 C 62.4 100.2 59.2 100.8 57.2 99.2 M 64 97.6 C 65.6 100.2 68.8 100.8 70.8 99.2" fill="none" stroke="${P.mouth}" stroke-opacity="${full ? 0.6 : 0.7}" stroke-width="${f(1.1 * k)}" stroke-linecap="round" stroke-linejoin="round"/>`}
  ${whiskers.length ? `<g fill="none" stroke="${P.whisker}" stroke-opacity="0.78" stroke-width="0.75" stroke-linecap="round">${whiskers.map((d) => `<path d="${d}"/>`).join('')}</g>` : ''}`;
}

/** Hand-tuned 16-unit drawing for the 16 px icon (eyes and nose sit on whole pixels). */
function head16(P, awake) {
  const eyes = awake
    ? `<ellipse cx="5" cy="9.3" rx="1.08" ry="1.32" fill="${P.rim}"/>
       <ellipse cx="11" cy="9.3" rx="1.08" ry="1.32" fill="${P.rim}"/>`
    : `<path d="M 3.8 9 Q 5 10.3 6.2 9 M 9.8 9 Q 11 10.3 12.2 9" fill="none" stroke="${P.rim}" stroke-width="1" stroke-linecap="round"/>`;
  return `
  <defs>
    <radialGradient id="f16" cx="40%" cy="35%" r="75%">
      <stop offset="0" stop-color="${P.furLight}"/>
      <stop offset="0.6" stop-color="${P.fur}"/>
      <stop offset="1" stop-color="${P.furDark}"/>
    </radialGradient>
  </defs>
  <path d="M 1.3 9 L 2.3 1.3 C 2.4 0.9 2.8 0.8 3.1 1 L 7.4 4.3 Z" fill="${P.fur}" stroke="${P.edge}" stroke-opacity="0.55" stroke-width="0.5" stroke-linejoin="round"/>
  <path d="M 14.7 9 L 13.7 1.3 C 13.6 0.9 13.2 0.8 12.9 1 L 8.6 4.3 Z" fill="${P.fur}" stroke="${P.edge}" stroke-opacity="0.55" stroke-width="0.5" stroke-linejoin="round"/>
  <path d="M 2.9 6.4 L 3.3 2.8 L 5.9 4.8 Z" fill="${P.innerEar}"/>
  <path d="M 13.1 6.4 L 12.7 2.8 L 10.1 4.8 Z" fill="${P.innerEar}"/>
  <path d="M 8 3.7 C 12.3 3.7 15 6.3 15 9.7 C 15 12.9 12.1 15 8 15 C 3.9 15 1 12.9 1 9.7 C 1 6.3 3.7 3.7 8 3.7 Z" fill="url(#f16)" stroke="${P.edge}" stroke-opacity="0.6" stroke-width="0.55"/>
  <path d="M 7.5 4.2 L 8.5 4.2 L 8.25 6.4 L 7.75 6.4 Z" fill="${P.stripe}" fill-opacity="0.6"/>
  <ellipse cx="8" cy="12.8" rx="2.7" ry="1.8" fill="${P.cream}"/>
  ${eyes}
  <path d="M 7.1 11.1 L 8.9 11.1 L 8 12.1 Z" fill="${P.nose}"/>`;
}

function iconSvg(size, off) {
  const P = off ? OFF : ON;
  if (size <= 20) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">${head16(P, !off)}</svg>`;
  }
  const level = size >= 96 ? 'full' : size >= 40 ? 'mid' : 'low';
  // a hair of padding so the ear tips and cheek tufts never touch the edge
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 1 128 126">${head128(P, level, !off)}</svg>`;
}

// ------------------------------------------------------------------ render

async function main() {
  const writeSvg = process.argv.includes('--svg');
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(ART_DIR, { recursive: true });
  const browser = await launch();
  const written = [];
  const checks = [];
  let failures = 0;
  try {
    const page = await browser.newPage('about:blank', { width: 128, height: 128, dpr: 1 });
    for (const off of [false, true]) {
      for (const size of SIZES) {
        const svg = iconSvg(size, off);
        await page.setViewport({ width: size, height: size, dpr: 1 });
        await page.eval(`(() => {
          document.documentElement.innerHTML = '<head></head><body></body>';
          for (const el of [document.documentElement, document.body]) {
            el.style.margin = '0'; el.style.padding = '0'; el.style.background = 'transparent'; el.style.overflow = 'hidden';
          }
          document.body.innerHTML = ${JSON.stringify(svg)};
          const s = document.querySelector('svg'); s.style.display = 'block';
          return document.querySelector('svg').getBoundingClientRect().width;
        })()`);
        const name = `icon-${off ? 'off-' : ''}${size}.png`;
        const out = path.join(OUT_DIR, name);
        await page.screenshot(out, { transparent: true, clip: { x: 0, y: 0, width: size, height: size } });
        written.push(path.relative(ROOT, out));
        if (writeSvg) writeFileSync(path.join(ART_DIR, name.replace('.png', '.svg')), svg);
      }
    }

    // Self-check: exact size, fully transparent corners, and a sensible amount of kitten in the frame.
    const { readFileSync: readPng } = await import('node:fs');
    for (const rel of written) {
      const url = `data:image/png;base64,${readPng(path.join(ROOT, rel)).toString('base64')}`;
      const r = await page.eval(`(async () => {
        const img = new Image(); img.src = ${JSON.stringify(url)}; await img.decode();
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const a = (x, y) => d[(y * c.width + x) * 4 + 3];
        let opaque = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 200) opaque++;
        return { w: c.width, h: c.height, corners: [a(0, 0), a(c.width - 1, 0), a(0, c.height - 1), a(c.width - 1, c.height - 1)], coverage: opaque / (c.width * c.height) };
      })()`);
      const size = Number(/(\d+)\.png$/.exec(rel)[1]);
      const ok = r.w === size && r.h === size && r.corners.every((v) => v === 0) && r.coverage > 0.4 && r.coverage < 0.95;
      checks.push({ icon: rel, ok, ...r, coverage: +r.coverage.toFixed(3) });
      if (!ok) failures++;
    }

    // Contact sheet: every icon at 1× on light, toolbar-grey and dark backgrounds, plus 6× pixel zooms.
    const sheet = previewHtml();
    await page.setViewport({ width: 1240, height: 560, dpr: 2 });
    await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(sheet)}`);
    // data: pages cannot load file:// images, so inline the PNGs we just wrote
    const { readFileSync } = await import('node:fs');
    const imgs = {};
    for (const rel of written) imgs[path.basename(rel)] = `data:image/png;base64,${readFileSync(path.join(ROOT, rel)).toString('base64')}`;
    await page.eval(`(() => { const m = ${JSON.stringify(imgs)}; for (const img of document.querySelectorAll('img[data-src]')) img.src = m[img.dataset.src]; return true; })()`);
    await page.eval('Promise.all([...document.images].map((i) => i.decode().catch(() => null))).then(() => true)');
    const preview = path.join(ART_DIR, 'icons-preview.png');
    await page.screenshot(preview);
    written.push(path.relative(ROOT, preview));
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify({ ok: failures === 0, written, checks }, null, 2));
  if (failures) process.exitCode = 1;
}

function previewHtml() {
  const bgs = [['#ffffff', 'white'], ['#f1f3f4', 'toolbar light'], ['#35363a', 'toolbar dark'], ['#202124', 'dark']];
  const row = (off) => bgs.map(([bg, label]) => `
    <div class="cell" style="background:${bg};color:${bg === '#ffffff' || bg === '#f1f3f4' ? '#555' : '#bbb'}">
      <div class="lab">${label}${off ? ' · off' : ''}</div>
      <div class="icons">${SIZES.map((s) => `<img data-src="icon-${off ? 'off-' : ''}${s}.png" width="${s}" height="${s}">`).join('')}</div>
    </div>`).join('');
  const zoom = (off) => [16, 32].map((s) => `<img class="px" data-src="icon-${off ? 'off-' : ''}${s}.png" width="${s * (s === 16 ? 6 : 3)}" height="${s * (s === 16 ? 6 : 3)}">`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:16px;font:12px system-ui;background:#e9e5e1}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:8px}
    .cell{border-radius:8px;padding:10px}
    .lab{margin-bottom:8px}
    .icons{display:flex;align-items:flex-end;gap:12px}
    .zoom{display:flex;gap:16px;align-items:flex-end;background:#fff;border-radius:8px;padding:12px;margin-top:8px}
    .px{image-rendering:pixelated;background:repeating-conic-gradient(#eee 0 25%,#fff 0 50%) 0 0/12px 12px}
  </style>
  <div class="grid">${row(false)}</div>
  <div class="grid">${row(true)}</div>
  <div class="zoom">${zoom(false)}${zoom(true)}</div>`;
}

main().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
