#!/usr/bin/env node
// tools/sample-ref-colors.mjs — [look-dev B] numeric coat-colour sampling from the reference photos (REALISM §4 Coats).
//
// Reads crop regions of the reference PNGs (decoded here with node:zlib, no dependencies), converts to linear RGB and
// prints robust statistics (luminance percentiles -> mean colour of the pixels around that percentile) as sRGB hex.
// The printed numbers were copied into extension/kitten/coats.js by hand. Nothing from the images reaches the extension.
//
// Usage: node tools/sample-ref-colors.mjs [--refs=<reference dir>]
import { readFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = process.argv.find((a) => a.startsWith('--refs='));
let REF = arg ? arg.slice(7) : path.resolve(HERE, '../reference');
if (!existsSync(REF)) REF = path.resolve(HERE, '../../../reference');

function decodePNG(file) {
  const b = readFileSync(file);
  let o = 8, w = 0, h = 0, depth = 0, ctype = 0; const idat = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8), d = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ctype = d[9]; }
    else if (type === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  if (depth !== 8 || ![2, 6].includes(ctype)) throw new Error(`${file}: unsupported PNG (depth ${depth}, type ${ctype})`);
  const bpp = ctype === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(w * h * bpp);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0, up = y ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      px[y * stride + x] = v & 255;
    }
  }
  return { w, h, bpp, px };
}
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const srgb = (c) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
const hex = (rgb) => '#' + rgb.map((c) => srgb(Math.min(1, Math.max(0, c))).toString(16).padStart(2, '0')).join('');

/** Mean linear colour of the pixels whose luminance lies within ±band of percentile p (0..1). */
function sample(img, [x0, y0, w, h], p, band = 0.1) {
  const all = [];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    const i = (y * img.w + x) * img.bpp, c = [lin(img.px[i]), lin(img.px[i + 1]), lin(img.px[i + 2])];
    all.push({ c, l: 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] });
  }
  all.sort((a, b) => a.l - b.l);
  const lo = Math.floor(Math.max(0, p - band) * (all.length - 1)), hi = Math.ceil(Math.min(1, p + band) * (all.length - 1));
  const m = [0, 0, 0];
  for (let i = lo; i <= hi; i++) for (let k = 0; k < 3; k++) m[k] += all[i].c[k] / (hi - lo + 1);
  return m;
}

// [file, region x,y,w,h in reference pixels, percentile, label]
const JOBS = {
  ginger: [
    ['user/ginger-walking-toward.png', [205, 160, 80, 45], 0.2, 'stripe (forehead p20)'],
    ['user/ginger-walking-toward.png', [205, 160, 80, 45], 0.75, 'base (forehead p75)'],
    ['user/ginger-walking-toward.png', [310, 255, 30, 25], 0.6, 'base cheek'],
    ['user/ginger-walking-toward.png', [150, 400, 60, 40], 0.25, 'leg stripe (p25)'],
    ['user/ginger-walking-toward.png', [190, 320, 30, 40], 0.75, 'light (chest p75)'],
    ['user/ginger-walking-toward.png', [232, 300, 40, 18], 0.7, 'light (muzzle p70)'],
    ['user/ginger-walking-toward.png', [248, 292, 18, 10], 0.5, 'nose'],
    ['user/ginger-walking-toward.png', [298, 241, 20, 18], 0.75, 'iris R (p75: outside pupil)'],
    ['user/ginger-walking-toward.png', [198, 236, 26, 24], 0.7, 'iris L (p70)'],
    ['user/ginger-walking-toward.png', [310, 110, 40, 50], 0.5, 'inner ear'],
  ],
  'brown-tabby': [
    ['user/brown-tabby-looking-up.png', [330, 320, 150, 80], 0.12, 'stripe (back p12)'],
    ['user/brown-tabby-looking-up.png', [330, 320, 150, 80], 0.7, 'base (back p70)'],
    ['user/brown-tabby-looking-up.png', [140, 340, 80, 50], 0.7, 'base head (p70)'],
    ['user/brown-tabby-looking-up.png', [125, 515, 50, 45], 0.75, 'light (chest p75)'],
    ['user/brown-tabby-looking-up.png', [110, 410, 28, 26], 0.75, 'iris L (p75)'],
    ['user/brown-tabby-looking-up.png', [150, 458, 20, 14], 0.4, 'nose'],
  ],
  calico: [
    ['user/calico-lying-toe-beans.png', [260, 260, 120, 80], 0.6, 'white body (p60)'],
    ['user/calico-lying-toe-beans.png', [650, 300, 70, 50], 0.4, 'grey patch (p40)'],
    ['user/calico-lying-toe-beans.png', [585, 360, 40, 30], 0.6, 'cream/orange patch'],
    ['user/calico-lying-toe-beans.png', [490, 370, 40, 40], 0.85, 'iris (p85)'],
    ['user/calico-lying-toe-beans.png', [488, 485, 30, 20], 0.5, 'nose'],
    ['user/calico-lying-toe-beans.png', [50, 70, 80, 80], 0.35, 'toe beans (p35)'],
    ['user/calico-lying-toe-beans.png', [520, 180, 50, 50], 0.45, 'inner ear'],
  ],
  white: [
    ['user/calico-lying-toe-beans.png', [230, 240, 160, 110], 0.55, 'white fur mid (p55)'],
    ['user/calico-lying-toe-beans.png', [230, 240, 160, 110], 0.15, 'white fur shadow (p15)'],
  ],
};

for (const [coat, jobs] of Object.entries(JOBS)) {
  console.log(`\n${coat}`);
  for (const [f, r, p, label] of jobs) {
    const img = decodePNG(path.join(REF, f));
    const m = sample(img, r, p);
    console.log(`  ${label.padEnd(30)} ${hex(m)}  lin(${m.map((v) => v.toFixed(3)).join(', ')})`);
  }
}
