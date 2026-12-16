#!/usr/bin/env node
// tools/shell-unit.mjs — [shell] unit tests for extension/shared/settings.js (Node vm + fake chrome.storage).
//   node tools/shell-unit.mjs        exit code 0 = all passed
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal chrome.storage.local + onChanged with Chrome's semantics (deep copies, events only on real changes). */
function fakeChrome() {
  const data = new Map();
  const listeners = new Set();
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    data,
    storage: {
      local: {
        async get(keys) {
          await tick();
          const out = {};
          const list = keys == null ? [...data.keys()] : Array.isArray(keys) ? keys : [keys];
          for (const k of list) if (data.has(k)) out[k] = clone(data.get(k));
          return out;
        },
        async set(obj) {
          await tick();
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            const old = data.get(k);
            if (JSON.stringify(old) !== JSON.stringify(v)) changes[k] = { oldValue: clone(old), newValue: clone(v) };
            data.set(k, clone(v));
          }
          if (Object.keys(changes).length) setTimeout(() => listeners.forEach((l) => l(changes, 'local')), 0);
        },
      },
      onChanged: { addListener: (l) => listeners.add(l), removeListener: (l) => listeners.delete(l) },
    },
    listenerCount: () => listeners.size,
  };
}

function loadSettings(chrome) {
  const ctx = vm.createContext({ console, setTimeout, URL });
  ctx.globalThis = ctx;
  if (chrome) ctx.chrome = chrome;
  const file = path.join(ROOT, 'extension/shared/settings.js');
  vm.runInContext(readFileSync(file, 'utf8'), ctx, { filename: file });
  return ctx.MochiKitten;
}

let fails = 0;
const results = [];
function ok(cond, msg) {
  results.push({ ok: !!cond, msg });
  if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  fails = 0;
  // --- loads with no chrome at all (demo/shim contexts) and defines everything without side effects
  const bare = loadSettings(null);
  ok(bare.SETTINGS_KEY === 'settings' && bare.POSITION_KEY === 'kittenPos', 'storage keys');
  ok(eq(bare.DEFAULT_SETTINGS, { enabled: false, coat: 'ginger', size: 'medium', sound: true, roam: true, pageWalk: true, effects: true, quality: 'auto', name: 'Kitty', hiddenSites: [] }), 'DEFAULT_SETTINGS matches SPEC 3.6 (+ pageWalk, ROAM-DESIGN 3.1)');
  ok(Object.isFrozen(bare.DEFAULT_SETTINGS), 'defaults are frozen');
  ok(eq(bare.SIZES, { small: 0.75, medium: 1, large: 1.35 }), 'SIZES');
  ok(eq(bare.COATS.map((c) => c.id), ['ginger', 'brown-tabby', 'silver-tabby', 'black', 'white', 'tuxedo', 'calico', 'siamese']), 'COATS ids in SPEC 3.7 order');
  ok(bare.COATS.every((c) => typeof c.name === 'string' && c.swatch.length === 2 && c.swatch.every((h) => /^#[0-9a-f]{6}$/i.test(h))), 'every coat has a name and a two-tone swatch');
  ok(eq(bare.HEAVY_SCRIPTS, ['engine/math.js', 'kitten/skeleton.js', 'engine/gl.js', 'engine/shaders.js', 'engine/renderer.js', 'kitten/coats.js', 'kitten/mesh-data.js', 'kitten/model.js', 'kitten/ik.js', 'kitten/gait.js', 'kitten/animator.js', 'kitten/kinds-rest.js', 'kitten/kinds-self.js', 'kitten/kinds-pet.js', 'kitten/kinds-carry.js', 'kitten/kinds-play.js', 'kitten/kinds-tricks-paws.js', 'kitten/kinds-tricks-up.js', 'kitten/kinds-tricks-body.js', 'kitten/kinds-tricks-face.js', 'kitten/sound.js', 'app/overlay.js', 'app/effects.js', 'app/interaction.js', 'app/brain.js', 'app/main.js']), 'HEAVY_SCRIPTS = SPEC 2.1 order');
  let threw = null;
  try { await bare.settings.load(); } catch (e) { threw = e; }
  ok(threw && /not available/.test(threw.message), 'load() rejects cleanly without chrome.storage (orphaned context)');

  // --- normalize
  const S = bare.settings;
  ok(eq(S.normalize(null), { ...bare.DEFAULT_SETTINGS, hiddenSites: [] }), 'normalize(null) = defaults');
  const n = S.normalize({ enabled: 'yes', coat: 'tiger', size: 'huge', sound: false, roam: 0, effects: true, quality: 'ultra', name: 42, hiddenSites: 'x', extra: 1 });
  ok(n.enabled === false && n.coat === 'ginger' && n.size === 'medium' && n.sound === false && n.roam === true && n.quality === 'auto' && n.name === 'Kitty' && eq(n.hiddenSites, []), 'normalize: invalid fields fall back field by field');
  ok(!('extra' in n), 'normalize drops unknown fields');
  ok(n.pageWalk === true && S.normalize({}).pageWalk === true, 'pageWalk: missing -> true (old stored settings get the new default)');
  ok(S.normalize({ pageWalk: false }).pageWalk === false && S.normalize({ pageWalk: true }).pageWalk === true, 'pageWalk: booleans kept');
  ok(S.normalize({ pageWalk: 0 }).pageWalk === true && S.normalize({ pageWalk: 'false' }).pageWalk === true && S.normalize({ pageWalk: null }).pageWalk === true, 'pageWalk: non-booleans rejected (default)');
  ok(S.normalize({ roam: false, pageWalk: true }).roam === false && S.normalize({ roam: true, pageWalk: false }).roam === true, 'pageWalk independent of roam');
  ok(S.normalize({ coat: 'calico', size: 'large', quality: 'low' }).coat === 'calico' && S.normalize({ size: 'large' }).size === 'large', 'normalize keeps valid values');
  ok(S.normalize({ size: 'toString' }).size === 'medium' && S.normalize({ size: '__proto__' }).size === 'medium', 'normalize: prototype keys are not sizes');
  ok(S.normalize({ quality: 'medium' }).quality === 'medium', 'normalize accepts renderer quality medium');
  const ctl = [0x2028, 0x200b, 0x202e, 0xfeff, 0x07].map((c) => String.fromCodePoint(c)).join('');
  ok(S.normalize({ name: `  Bean${ctl}  the\tcat ` }).name === 'Bean the cat', 'name: strips control/format chars, collapses spaces');
  ok(S.normalize({ name: '   ' }).name === 'Kitty', 'name: blank → default');
  ok(Array.from(S.normalize({ name: '😺'.repeat(40) }).name).length === 24, 'name: capped at 24 code points (no split surrogates)');
  ok(eq(S.normalize({ hiddenSites: ['WWW.Example.com.', 'example.com', 'News.Example.com', 'file://', 'bad host!', 42, '', '[::1]'] }).hiddenSites, ['example.com', 'news.example.com', 'file://', '[::1]']), 'hiddenSites: canonical, deduped, invalid dropped');
  ok(S.normalize({ hiddenSites: Array.from({ length: 1500 }, (_, i) => `s${i}.com`) }).hiddenSites.length === 1000, 'hiddenSites capped');

  // --- site keys / isHiddenOn
  ok(S.siteKey('www.example.com') === 'example.com' && S.siteKey('www.') === 'www' && S.siteKey('') === '' && S.siteKey('a b') === '', 'siteKey');
  ok(S.siteKeyForUrl('https://www.Example.com/a?b') === 'example.com' && S.siteKeyForUrl('file:///Users/x.html') === 'file://'
    && S.siteKeyForUrl('chrome://extensions') === '' && S.siteKeyForUrl('not a url') === '', 'siteKeyForUrl');
  const hs = S.normalize({ hiddenSites: ['example.com', 'file://'] });
  ok(S.isHiddenOn(hs, 'www.example.com') && S.isHiddenOn(hs, 'EXAMPLE.com') && !S.isHiddenOn(hs, 'mail.example.com') && S.isHiddenOn(hs, 'file://') && !S.isHiddenOn(hs, ''), 'isHiddenOn: exact host (www-insensitive), file key');

  // --- positions
  const np = S.normalizePosition({ x: 1.7, facing: 7 });
  ok(np.x === 1 && Math.abs(np.facing - (7 - 2 * Math.PI)) < 1e-9, 'position: x clamped, facing wrapped');
  ok(S.normalizePosition({ x: 'a' }) === null && S.normalizePosition(null) === null && eq(S.normalizePosition({ x: 0.2 }), { x: 0.2, facing: 0 }), 'position: invalid → null, facing defaults to 0');

  // --- storage round trips with a fake chrome
  const chrome = fakeChrome();
  const MK = loadSettings(chrome);
  ok(eq(await MK.settings.load(), MK.settings.normalize(null)), 'load() with empty storage = defaults');
  chrome.data.set('settings', { enabled: true, coat: 'nope', hiddenSites: ['WWW.A.com'] });
  const l = await MK.settings.load();
  ok(l.enabled === true && l.coat === 'ginger' && eq(l.hiddenSites, ['a.com']), 'load() merges defaults and validates');

  const seen = [];
  const off = MK.settings.onChange((next, prev) => seen.push([prev.coat, next.coat]));
  // queued saves from one context never lose updates
  await Promise.all([MK.settings.save({ coat: 'tuxedo' }), MK.settings.save({ size: 'small' }), MK.settings.save((s) => ({ hiddenSites: [...s.hiddenSites, 'b.com'] }))]);
  const after = chrome.data.get('settings');
  ok(after.coat === 'tuxedo' && after.size === 'small' && eq(after.hiddenSites, ['a.com', 'b.com']) && after.enabled === true, 'concurrent save() calls are serialised (no lost update)');
  const t = await MK.settings.save((s) => ({ enabled: !s.enabled }));
  ok(t.enabled === false && chrome.data.get('settings').enabled === false, 'save(fn) toggles atomically and resolves to the saved settings');
  await sleep(20);
  ok(seen.length >= 1 && seen.some(([p, nx]) => p === 'ginger' && nx === 'tuxedo'), 'onChange(next, prev) delivers normalized values');
  off();
  ok(chrome.listenerCount() === 0, 'unsubscribe removes the listener');
  const beforeCount = seen.length;
  await MK.settings.save({ coat: 'black' });
  await sleep(20);
  ok(seen.length === beforeCount, 'no callbacks after unsubscribe');
  const sp = await MK.settings.savePosition({ x: 0.42, facing: 1 });
  ok(eq(sp, { x: 0.42, facing: 1 }) && eq(await MK.settings.loadPosition(), { x: 0.42, facing: 1 }), 'savePosition/loadPosition round trip');
  ok((await MK.settings.savePosition({ x: NaN })) === null && eq(chrome.data.get('kittenPos'), { x: 0.42, facing: 1 }), 'invalid positions are not written');
  // a failing save does not wedge the queue
  const brokenSet = chrome.storage.local.set;
  chrome.storage.local.set = async () => { throw new Error('quota'); };
  let failed = false;
  try { await MK.settings.save({ coat: 'white' }); } catch (_) { failed = true; }
  chrome.storage.local.set = brokenSet;
  const recovered = await MK.settings.save({ coat: 'white' });
  ok(failed && recovered.coat === 'white', 'a rejected save rejects its caller and the queue keeps working');

  console.log(fails ? `${fails} FAILURES` : 'ALL OK');
  return { fails, results };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) run().then(({ fails: f }) => process.exit(f ? 1 : 0), (e) => { console.error(e); process.exit(1); });
