#!/usr/bin/env node
// tools/ref-compare.mjs — reference-matched comparison sheets (REALISM.md section 5).
//
// For every entry of tools/ref-cameras.json it renders the kitten in demo/viewer.html with the stored coat, pose
// preset, camera, root yaw, canvas size and a neutral backdrop close to the reference's tone, and writes
//   <outDir>/<id>.png        reference | render, side by side at the same height
//   <outDir>/<id>-clay.png   reference | clay render | black silhouette over the reference (proportion check)
//   <outDir>/contact.png     all pairs in one sheet (and contact-clay.png with --clay)
// Sheets are composed by Chrome itself (no external tools). Reference images are only displayed next to the
// renders; nothing from them reaches the extension.
//
// Usage: node tools/ref-compare.mjs <outDir> [--quality=high|hero|medium] [--clay] [--only=side,face]
//                                   [--tree=<project root>] [--height=560]
//   --tree   render another checkout of the project (its demo/viewer.html and its tools/ref-cameras.json if present)
//   --clay   also write the clay/silhouette versions
import { launch, fileUrl } from './chrome.mjs';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const ARGS = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return [m[1], m[2] === undefined ? true : m[2]];
}));
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(HERE, '..', 'artifacts', 'ref-compare'));
const TREE = path.resolve(ARGS.tree || path.join(HERE, '..'));
const QUALITY = ARGS.quality || 'high';
const CLAY = !!ARGS.clay;
const HEIGHT = Number(ARGS.height || 560);
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',')) : null;
const camFile = existsSync(path.join(TREE, 'tools/ref-cameras.json')) ? path.join(TREE, 'tools/ref-cameras.json') : path.join(HERE, 'ref-cameras.json');
const CFG = JSON.parse(readFileSync(camFile, 'utf8'));
let REF_DIR = path.resolve(TREE, CFG.referenceDir || 'reference');
// a --tree without its own reference/ falls back to this project's reference/
if (!existsSync(REF_DIR)) REF_DIR = path.resolve(HERE, '..', CFG.referenceDir || 'reference');
const VIEWER = fileUrl(path.join(TREE, 'demo/viewer.html'));
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Render one entry; returns the PNG path. mode: 'shade' | 'clay'. */
async function render(browser, e, mode) {
  const [w, h] = e.canvas;
  const q = new URLSearchParams({
    ui: '0', freeze: '1', coat: e.coat, pose: e.pose, quality: QUALITY, bg: 'white', debug: mode === 'clay' ? '1' : '0',
    yaw: String(e.camera.yaw), pitch: String(e.camera.pitch), dist: String(e.camera.dist), target: e.camera.target.join(','),
    fov: String(e.camera.fov), w: String(w), h: String(h), dpr: String(e.dpr || 2),
  });
  const page = await browser.newPage(`${VIEWER}?${q}`, { width: w, height: h, dpr: 1 });
  try {
    await page.waitFor('window.viewer && window.viewer.ready', { timeout: 30000 });
    const info = await page.eval(`(() => {
      const MK = globalThis.MochiKitten, v = window.viewer;
      document.body.style.background = ${JSON.stringify(e.backdrop || '#d8d4cf')};
      const p = v.pose;
      const yaw = ${Number(e.rootYaw || 0)} * Math.PI / 180;
      p.rot.set(MK.math.quat.setAxisAngle([0, 0, 0, 1], [0, 1, 0], yaw), 0);
      v.view.setPose(p);
      v.render();
      return { errors: v.view.gl.getError(), stats: v.view.stats() };
    })()`);
    await sleep(150);
    const file = path.join(OUT, `_r-${e.id}-${mode}.png`);
    await page.screenshot(file);
    if (mode === 'clay') {
      // transparent copy for the silhouette overlay
      await page.eval(`document.body.style.background = 'transparent'; document.documentElement.style.background = 'transparent'; window.viewer.render()`);
      await sleep(100);
      await page.screenshot(file.replace('.png', '-alpha.png'), { transparent: true });
    }
    const errs = page.errors.map((x) => x.text);
    if (errs.length || info.errors) console.log(`[ref-compare] ${e.id}/${mode}: page errors`, errs, 'gl', info.errors);
    return file;
  } finally {
    await page.close();
  }
}

/** Compose images side by side at the same height (Chrome renders the sheet). */
async function compose(browser, outFile, items, title) {
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#2b2b2b;font:13px system-ui,sans-serif;color:#eee}
    .row{display:inline-flex;gap:6px;padding:6px;align-items:flex-start}
    figure{margin:0;position:relative}
    img{height:${HEIGHT}px;width:auto;display:block}
    .ov{position:absolute;left:0;top:0;opacity:0.5}
    figcaption{padding:3px 2px}
    h1{font-size:13px;font-weight:600;margin:6px 8px 0}
  </style><h1>${title}</h1><div class="row">${items.map((it) => it.overlay
    ? `<figure><img src="${fileUrl(it.under)}"><img class="ov" style="filter:brightness(0)" src="${fileUrl(it.overlay)}"><figcaption>${it.caption}</figcaption></figure>`
    : `<figure><img src="${fileUrl(it.file)}"${it.clip ? '' : ''}><figcaption>${it.caption}</figcaption></figure>`).join('')}</div>`;
  const tmp = path.join(OUT, `_sheet.html`);
  writeFileSync(tmp, html);
  const page = await browser.newPage(fileUrl(tmp), { width: 2400, height: HEIGHT + 60, dpr: 1 });
  try {
    await sleep(200);
    const size = await page.eval(`(() => { const r = document.querySelector('.row').getBoundingClientRect(); return [Math.ceil(r.right) + 6, Math.ceil(r.bottom) + 2]; })()`);
    await page.screenshot(outFile, { clip: { x: 0, y: 0, width: size[0], height: size[1] } });
  } finally {
    await page.close();
    rmSync(tmp, { force: true });
  }
}

/** Crop the reference (if the entry asks for it) into a temp PNG rendered by Chrome; returns a path. */
async function refImage(browser, e) {
  const src = path.join(REF_DIR, e.reference);
  if (!existsSync(src)) throw new Error(`reference missing: ${src}`);
  if (!e.crop) return src;
  const [x, y, w, h] = e.crop;
  const tmp = path.join(OUT, `_crop.html`);
  writeFileSync(tmp, `<!doctype html><style>body{margin:0}div{width:${w}px;height:${h}px;overflow:hidden;position:relative}
    img{position:absolute;left:${-x}px;top:${-y}px}</style><div><img src="${fileUrl(src)}"></div>`);
  const page = await browser.newPage(fileUrl(tmp), { width: w, height: h, dpr: 1 });
  try {
    await sleep(150);
    const file = path.join(OUT, `_ref-${e.id}.png`);
    await page.screenshot(file, { clip: { x: 0, y: 0, width: w, height: h } });
    return file;
  } finally {
    await page.close();
    rmSync(tmp, { force: true });
  }
}

const browser = await launch();
const made = [];
try {
  for (const e of CFG.entries) {
    if (ONLY && !ONLY.has(e.id)) continue;
    const ref = await refImage(browser, e);
    const shade = await render(browser, e, 'shade');
    const file = path.join(OUT, `${e.id}.png`);
    await compose(browser, file, [
      { file: ref, caption: `reference: ${e.reference}` },
      { file: shade, caption: `render: ${e.coat} / ${e.pose} / ${QUALITY}` },
    ], `${e.id} — ${e.note || ''}`);
    made.push({ id: e.id, file, ref, shade });
    if (CLAY) {
      const clay = await render(browser, e, 'clay');
      const cf = path.join(OUT, `${e.id}-clay.png`);
      await compose(browser, cf, [
        { file: ref, caption: 'reference' },
        { file: clay, caption: 'clay' },
        { under: ref, overlay: clay.replace('.png', '-alpha.png'), caption: 'silhouette over reference (50%)' },
      ], `${e.id} — clay / silhouette`);
      made.push({ id: `${e.id}-clay`, file: cf });
    }
    console.log(`[ref-compare] ${e.id} done`);
  }
  // contact sheet of the main pairs
  const pairs = made.filter((m) => m.shade);
  if (pairs.length > 1) {
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#2b2b2b}
      .g{display:inline-grid;grid-template-columns:repeat(2,auto);gap:6px;padding:6px}img{height:300px;width:auto;display:block}</style>
      <div class="g">${pairs.map((m) => `<img src="${fileUrl(m.file)}">`).join('')}</div>`;
    const tmp = path.join(OUT, '_contact.html');
    writeFileSync(tmp, html);
    const page = await browser.newPage(fileUrl(tmp), { width: 2600, height: 2000, dpr: 1 });
    try {
      await sleep(300);
      const size = await page.eval(`(() => { const r = document.querySelector('.g').getBoundingClientRect(); return [Math.ceil(r.right), Math.ceil(r.bottom)]; })()`);
      await page.screenshot(path.join(OUT, 'contact.png'), { clip: { x: 0, y: 0, width: size[0], height: size[1] } });
    } finally {
      await page.close();
      rmSync(tmp, { force: true });
    }
  }
} finally {
  await browser.close();
}
for (const f of readdirSync(OUT)) if (f.startsWith('_')) rmSync(path.join(OUT, f), { force: true });
console.log(`[ref-compare] wrote ${made.length} sheets to ${path.relative(process.cwd(), OUT) || '.'}`);
