// kitten/coats.js — the 8 coats of SPEC §3.7 as render parameters (owner: [model]).
//
// MK.Coats.get(id) → {
//   id, name,
//   colors: { base, stripe, light, patchA, patchB, point, nose, pad, ear, tip, irisIn, irisOut, whisker } (sRGB hex),
//   params: { stripes, spotThreshold, patches, points, agouti, dorsal, faceMarks, gloss, legRings, tailRings,
//             spotSoftness, creamVentral, tipAmount, darkWhiskers },
//   ubo: Float32Array(64)   // 16 vec4 in linear RGB, the layout of the `Coat` uniform block in engine/shaders.js
// }
// Unknown ids fall back to 'ginger'. Patterns themselves are procedural in bind-pose space (see shaders.js).
(function (MK) {
  'use strict';

  const DEFS = [
    {
      id: 'ginger', name: 'Ginger tabby',
      colors: {
        base: '#f6c0a2', stripe: '#ec7c4c', light: '#fff5f2', patchA: '#f5b794', patchB: '#8e4f2a',
        point: '#8e4f2a', nose: '#f0a39b', pad: '#dc9590',   /* [push-r11 face] nose #c08377 -> brick pink (read candy pink) */ ear: '#e8a48c', tip: '#fff7f3',
        irisIn: '#3a2c26', irisOut: '#120d0b', whisker: '#f7f4ee',
      },
      params: { stripes: 1, spotThreshold: 0.8, patches: 0, points: 0, agouti: 0, dorsal: 0.65, faceMarks: 1.3,
        gloss: 0.12, legRings: 0.82, tailRings: 0.62, spotSoftness: 0.24, creamVentral: 1, tipAmount: 0.3, darkWhiskers: 0,
        pawWhite: 0.35, bibWidth: 0.72, bodyStripes: 0.8 },   // [push-r6 body] body bars / rings ~25 % softer (1.05/1.05/0.8: bold orange-red bars next to the photos)   // [push-r4 body] darker rust stripes, readable bars and leg rings (photo: red-orange bars on cream)   // [push-r2 body] soft, broken kitten stripes (no tiger bands)
    },
    {
      id: 'brown-tabby', name: 'Brown tabby',
      colors: {
        base: '#524c44', stripe: '#0b0a09', light: '#e4dcd0', patchA: '#574330', patchB: '#141110',   // [push-r12 body] cooler grey ground (reference grey-black, read warm olive-taupe)   // [push-r11 body] darker ground, blacker bars (reference: near-black barred back)
        point: '#1a1511', nose: '#3e2824', pad: '#3a2c26', ear: '#c99a8c', tip: '#9f9786',   // [push-r13 repair] tip #aaa59a -> #9f9786, base #4f4c46 -> #524c44: less salt speckle, a touch warmer   [push-r13 body] darker, colder ground (#655e53/#bfb8a8 read flat mid-grey)   // [push-r12 body] cooler grey-cream ticking
        irisIn: '#a3a88f', irisOut: '#5d6f67', whisker: '#f4f1ea',
      },
      params: { stripes: 1, spotThreshold: 0.8, patches: 0, points: 0, agouti: 1, dorsal: 1, faceMarks: 1.7,
        gloss: 0.1, legRings: 1.8, tailRings: 1, spotSoftness: 0.12, creamVentral: 1, tipAmount: 0.4, darkWhiskers: 0.15,
        pawWhite: 0.2, bodyStripes: 1.4, saddle: 1 },   // [push-r9 body] warmer agouti ground/tips (#5e5142/#b3a083 read olive-grey); saddle bars sharpened in shaders.js (reference contrast)   // [push-r6 body] warmer, lighter agouti ground (#524b41/#a99d85 read flat grey) and stronger flank bars / leg rings   // [push-r3 body] cooler grey-beige agouti head, near-black ticked saddle (reference)   // [push-r2 body] warm brown agouti sampled from the references; dark tabby legs (no socks)
    },
    {
      id: 'silver-tabby', name: 'Silver tabby',
      colors: {
        base: '#8c9196', stripe: '#232427', light: '#e4e6e7', patchA: '#8c9196', patchB: '#26272a',
        point: '#26272a', nose: '#c98b86', pad: '#3b3638', ear: '#d5a5a0', tip: '#c9ccce',
        irisIn: '#aeb6a2', irisOut: '#71878c', whisker: '#f7f7f5',
      },
      params: { stripes: 1, spotThreshold: 0.86, patches: 0, points: 0, agouti: 0.55, dorsal: 1, faceMarks: 1,
        gloss: 0.14, legRings: 1, tailRings: 1, spotSoftness: 0.12, creamVentral: 0.5, tipAmount: 0.3, darkWhiskers: 0.1,
        pawWhite: 0.2, bodyStripes: 1.7 },   // [push-r3 body] pale silver ground with bold black bars (was near-white)
    },
    {
      id: 'black', name: 'Black',
      colors: {
        base: '#1d1a1a', stripe: '#100f0f', light: '#1d1a1a', patchA: '#1d1a1a', patchB: '#1d1a1a',   // [push-r11 face] #211b16 -> neutral #1e1c1c (read chocolate-brown); [push-r10 face] #1a1511 -> #211b16: head planes read at page size
        point: '#1d1a1a', nose: '#33292a', pad: '#2a2422', ear: '#574846', tip: '#2e2a29',   // [push-r11 face] tip #4a3324 -> #2e2a29 (reddish tips made the coat brown)
        irisIn: '#a5aa9c', irisOut: '#687a86', whisker: '#d8d4cc',   // [push-r11 repair] #b3b18a/#67766a -> grey-olive with a blue-grey rim (olive-yellow read adult);   // [push-r11 face] warmer grey-olive iris (kitten, not adult gold): separates the eyes from the dark face (was #a2a99a/#6b7c86);   // [push-r5 face] pale whiskers (dark ones vanished on the black face)
      },
      params: { stripes: 0.07, spotThreshold: 1.2, patches: 0, points: 0, agouti: 0, dorsal: 0, faceMarks: 0.1,
        gloss: 0.45, legRings: 0.1, tailRings: 0.1, spotSoftness: 0.1, creamVentral: 0, tipAmount: 0.4, darkWhiskers: 0.3 },
    },
    {
      id: 'white', name: 'White',
      colors: {
        base: '#eceeed', stripe: '#e8e9e7', light: '#f3f4f2', patchA: '#eceeed', patchB: '#eceeed',
        point: '#eceeed', nose: '#e5a39b', pad: '#e2a09a', ear: '#e3aba2', tip: '#ffffff',
        irisIn: '#a9c3dc', irisOut: '#5b81aa', whisker: '#fbfaf8',
      },
      params: { stripes: 0, spotThreshold: 1.2, patches: 0, points: 0, agouti: 0, dorsal: 0, faceMarks: 0,
        gloss: 0.08, legRings: 0, tailRings: 0, spotSoftness: 0.1, creamVentral: 0, tipAmount: 0.3, darkWhiskers: 0 },
    },
    {
      id: 'tuxedo', name: 'Tuxedo',
      colors: {
        base: '#15120f', stripe: '#100d0b', light: '#f6f3ee', patchA: '#15120f', patchB: '#15120f',
        point: '#15120f', nose: '#c48585', pad: '#dd9d9b', ear: '#5c4845', tip: '#42301f',
        irisIn: '#a4ab9c', irisOut: '#6a7b86', whisker: '#f8f6f2',
      },
      params: { stripes: 0.05, spotThreshold: 0.69, patches: 0, points: 0, agouti: 0, dorsal: 0, faceMarks: 0,
        gloss: 0.4, legRings: 0, tailRings: 0, spotSoftness: 0.05, creamVentral: 0, tipAmount: 0.35, darkWhiskers: 0 },
    },
    {
      id: 'calico', name: 'Calico',
      colors: {
        base: '#eef0ef', stripe: '#b07446', light: '#f3f3f1', patchA: '#d9a272', patchB: '#3c3b3f',
        point: '#3c3b3f', nose: '#e2a097', pad: '#dc9994', ear: '#dca59b', tip: '#fff8ee',
        irisIn: '#7f91a8', irisOut: '#34476b', whisker: '#f8f6f2',
      },
      params: { stripes: 0.25, spotThreshold: 0.43, patches: 1, points: 0, agouti: 0, dorsal: 0, faceMarks: 0.2,
        gloss: 0.15, legRings: 0.2, tailRings: 0.3, spotSoftness: 0.06, creamVentral: 0, tipAmount: 0.25, darkWhiskers: 0 },
    },
    {
      id: 'siamese', name: 'Siamese',
      colors: {
        base: '#ede0ca', stripe: '#4a392e', light: '#f6eedf', patchA: '#ede0ca', patchB: '#4a392e',
        point: '#5a4335', nose: '#3e322e', pad: '#3c302b', ear: '#57453d', tip: '#fbf5ea',
        irisIn: '#a9cdee', irisOut: '#4d86c6', whisker: '#f6f2ea',
      },
      params: { stripes: 0, spotThreshold: 1.2, patches: 0, points: 1, agouti: 0, dorsal: 0, faceMarks: 0,
        gloss: 0.18, legRings: 0, tailRings: 0, spotSoftness: 0.1, creamVentral: 0, tipAmount: 0.25, darkWhiskers: 0 },
    },
  ];

  const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  function hexLinear(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [toLinear(((v >> 16) & 255) / 255), toLinear(((v >> 8) & 255) / 255), toLinear((v & 255) / 255)];
  }

  // Order of colours in the Coat UBO (must match engine/shaders.js).
  const COLOR_ORDER = ['base', 'stripe', 'light', 'patchA', 'patchB', 'point', 'nose', 'pad', 'ear', 'tip', 'irisIn', 'irisOut', 'whisker'];

  function build(def) {
    const ubo = new Float32Array(64);
    COLOR_ORDER.forEach((k, i) => {
      const c = hexLinear(def.colors[k]);
      ubo.set(c, 4 * i);
      ubo[4 * i + 3] = 1;
    });
    const p = def.params;
    ubo[4 * 9 + 3] = p.tipAmount;
    ubo[4 * 12 + 3] = p.darkWhiskers;
    ubo[4 * 7 + 3] = p.pawWhite ?? 1;   // [push-r1 body] 1 = full white socks; < 1 = cream toes, leg rings run to the wrist
    ubo[4 * 8 + 3] = p.bibWidth ?? 1;   // [push-r1 body] width scale of the chest bib ellipsoid
    ubo[4 * 0 + 3] = p.saddle ?? 0;   // [push-r3 body] dark agouti saddle on the back and flanks
    ubo[4 * 3 + 3] = p.bodyStripes ?? 1;   // [push-r2 body] strength of the torso bars / dorsal stripe (face marks unaffected)
    ubo.set([p.stripes, p.spotThreshold, p.patches, p.points], 4 * 13);
    ubo.set([p.agouti, p.dorsal, p.faceMarks, p.gloss], 4 * 14);
    ubo.set([p.legRings, p.tailRings, p.spotSoftness, p.creamVentral], 4 * 15);
    return Object.freeze({ id: def.id, name: def.name, colors: Object.freeze({ ...def.colors }), params: Object.freeze({ ...p }), ubo });
  }

  const BUILT = new Map();
  function get(id) {
    const def = DEFS.find((d) => d.id === id) || DEFS[0];
    if (!BUILT.has(def.id)) BUILT.set(def.id, build(def));
    return BUILT.get(def.id);
  }

  MK.Coats = {
    ids: DEFS.map((d) => d.id),
    list: DEFS.map((d) => ({ id: d.id, name: d.name })),
    get,
    has: (id) => DEFS.some((d) => d.id === id),
    DEFAULT: 'ginger',
  };
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
