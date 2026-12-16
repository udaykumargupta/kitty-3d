// shared/settings.js — Mochi's settings model, shared by every extension context.
//
// Loaded as a classic script by: the background service worker (importScripts), the popup (<script>),
// the content script (before content/boot.js) and the demo shim. It only defines things at load time;
// `chrome.storage` is looked up lazily on each call, so the file is safe to load anywhere (and calls
// reject cleanly in an orphaned content script whose extension context was invalidated).
//
// Storage layout (chrome.storage.local):
//   settings  : the normalized settings object (MK.DEFAULT_SETTINGS shape)
//   kittenPos : { x: 0..1 (fraction of viewport width), facing: yaw radians } | absent
(function (MK) {
  'use strict';

  const SETTINGS_KEY = 'settings';
  const POSITION_KEY = 'kittenPos';

  const SIZES = Object.freeze({ small: 0.75, medium: 1, large: 1.35 });
  const QUALITIES = Object.freeze(['auto', 'high', 'medium', 'low']);
  const NAME_MAX = 24;
  const SITES_MAX = 1000;

  // The 8 coats of SPEC §3.7, in order. `swatch` is [main, secondary] for the popup's two-tone circle;
  // `patch` (calico only) is an optional third colour.
  const COATS = Object.freeze([
    { id: 'ginger', name: 'Ginger tabby', swatch: ['#D9853B', '#F5E1C6'] },
    { id: 'brown-tabby', name: 'Brown tabby', swatch: ['#8B7259', '#2F2722'] },
    { id: 'silver-tabby', name: 'Silver tabby', swatch: ['#CDD1D5', '#4A4F56'] },
    { id: 'black', name: 'Black', swatch: ['#1E1B19', '#54443A'] },
    { id: 'white', name: 'White', swatch: ['#F8F6F2', '#EDBDB8'] },
    { id: 'tuxedo', name: 'Tuxedo', swatch: ['#1F1C1B', '#F6F3EE'] },
    { id: 'calico', name: 'Calico', swatch: ['#F6F1EA', '#D9853B'], patch: '#2B2725' },
    { id: 'siamese', name: 'Siamese', swatch: ['#EFE4D2', '#4B3B31'] },
  ].map((c) => Object.freeze({ ...c, swatch: Object.freeze(c.swatch.slice()) })));
  const COAT_IDS = COATS.map((c) => c.id);

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    coat: 'ginger',
    size: 'medium',
    sound: true,
    roam: true,
    pageWalk: true,
    effects: true,
    quality: 'auto',
    name: 'Kitty',
    hiddenSites: Object.freeze([]),
  });

  // Injected (in this order) into a page only when the kitten is on. Paths are relative to extension/.
  const HEAVY_SCRIPTS = Object.freeze([
    'engine/math.js', 'kitten/skeleton.js', 'engine/gl.js', 'engine/shaders.js', 'engine/renderer.js',
    'kitten/coats.js', 'kitten/mesh-data.js', 'kitten/model.js', 'kitten/ik.js', 'kitten/gait.js',
    'kitten/animator.js', 'kitten/kinds-rest.js', 'kitten/kinds-self.js', 'kitten/kinds-pet.js', 'kitten/kinds-carry.js',
    'kitten/kinds-play.js',
    'kitten/kinds-tricks-paws.js', 'kitten/kinds-tricks-up.js', 'kitten/kinds-tricks-body.js', 'kitten/kinds-tricks-face.js',
    'kitten/sound.js', 'app/overlay.js', 'app/effects.js', 'app/interaction.js',
    'app/brain.js', 'app/main.js',
  ]);

  // ------------------------------------------------------------------ validation

  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const bool = (v, d) => (typeof v === 'boolean' ? v : d);

  // control characters, zero-width/bidi formatting marks, line/paragraph separators, BOM
  const invisibleChar = (c) => c <= 0x1f || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f)
    || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff;

  function cleanName(v) {
    if (typeof v !== 'string') return DEFAULT_SETTINGS.name;
    // whitespace (tabs, newlines, separators) → single spaces; drop the remaining control/format characters;
    // cap by code points (never split a surrogate pair)
    const s = Array.from(v.replace(/\s+/g, ' ')).filter((ch) => !invisibleChar(ch.codePointAt(0))).join('')
      .replace(/ {2,}/g, ' ').trim();
    const capped = Array.from(s).slice(0, NAME_MAX).join('').trim();
    return capped || DEFAULT_SETTINGS.name;
  }

  /**
   * Canonical key for a site: lower-case hostname without a trailing dot or a leading "www.".
   * Local files share the single key "file://". Returns '' for anything that is not a usable host.
   */
  function siteKey(hostname) {
    if (typeof hostname !== 'string') return '';
    let h = hostname.trim().toLowerCase();
    if (h === 'file://' || h === 'file:') return 'file://';
    if (h.endsWith('.')) h = h.slice(0, -1);
    if (h.startsWith('www.') && h.length > 4) h = h.slice(4);
    if (!h || h.length > 253 || !/^[a-z0-9.\-_:[\]]+$/.test(h)) return '';
    return h;
  }

  /** Site key for a URL (string or URL): http(s) → hostname key, file → "file://", other schemes → ''. */
  function siteKeyForUrl(url) {
    let u;
    try { u = url instanceof URL ? url : new URL(String(url)); } catch (_) { return ''; }
    if (u.protocol === 'file:') return 'file://';
    if (u.protocol === 'http:' || u.protocol === 'https:') return siteKey(u.hostname);
    return '';
  }

  function cleanSites(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    const seen = new Set();
    for (const entry of v) {
      const k = siteKey(entry);
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
        if (out.length >= SITES_MAX) break;
      }
    }
    return out;
  }

  /** Any value → a complete, valid settings object (unknown/invalid fields fall back to the defaults). */
  function normalize(obj) {
    const src = obj && typeof obj === 'object' ? obj : {};
    const d = DEFAULT_SETTINGS;
    return {
      enabled: bool(src.enabled, d.enabled),
      coat: COAT_IDS.includes(src.coat) ? src.coat : d.coat,
      size: typeof src.size === 'string' && hasOwn(SIZES, src.size) ? src.size : d.size,
      sound: bool(src.sound, d.sound),
      roam: bool(src.roam, d.roam),
      pageWalk: bool(src.pageWalk, d.pageWalk),
      effects: bool(src.effects, d.effects),
      quality: QUALITIES.includes(src.quality) ? src.quality : d.quality,
      name: cleanName(src.name),
      hiddenSites: cleanSites(src.hiddenSites),
    };
  }

  /** { x: 0..1, facing } | null. */
  function normalizePosition(p) {
    if (!p || typeof p !== 'object') return null;
    const x = typeof p.x === 'number' ? p.x : NaN;
    if (!Number.isFinite(x)) return null;
    let facing = typeof p.facing === 'number' && Number.isFinite(p.facing) ? p.facing : 0;
    facing = Math.atan2(Math.sin(facing), Math.cos(facing)); // wrap to (-PI, PI]
    return { x: Math.min(1, Math.max(0, x)), facing };
  }

  function isHiddenOn(settings, hostname) {
    const k = siteKey(hostname);
    if (!k || !settings || !Array.isArray(settings.hiddenSites)) return false;
    return settings.hiddenSites.includes(k);
  }

  // ------------------------------------------------------------------ storage

  function area() {
    // Throws (→ the caller's promise rejects) when the extension context is gone.
    const c = globalThis.chrome;
    if (!c || !c.storage || !c.storage.local) throw new Error('chrome.storage is not available (extension context invalidated?)');
    return c.storage.local;
  }

  async function load() {
    const got = await area().get(SETTINGS_KEY);
    return normalize(got && got[SETTINGS_KEY]);
  }

  // Saves are serialised per context so quick successive edits (popup clicks, toggles) never lose updates.
  let queue = Promise.resolve();

  /**
   * Merge `partial` into the stored settings, normalize and write. `partial` may also be a function
   * (current settings) => partial, which is applied atomically within this context. Resolves to the saved settings.
   */
  function save(partial) {
    const run = async () => {
      const cur = await load();
      const patch = typeof partial === 'function' ? partial(cur) : partial;
      const next = normalize(Object.assign({}, cur, patch && typeof patch === 'object' ? patch : {}));
      await area().set({ [SETTINGS_KEY]: next });
      return next;
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  /** cb(next, prev) on every change of the stored settings (from any context). Returns unsubscribe(). */
  function onChange(cb) {
    const listener = (changes, areaName) => {
      if (areaName !== 'local' || !changes || !hasOwn(changes, SETTINGS_KEY)) return;
      const ch = changes[SETTINGS_KEY];
      cb(normalize(ch.newValue), normalize(ch.oldValue));
    };
    try {
      globalThis.chrome.storage.onChanged.addListener(listener);
    } catch (_) {
      return () => {};
    }
    return () => {
      try { globalThis.chrome.storage.onChanged.removeListener(listener); } catch (_) { /* context gone */ }
    };
  }

  /** [M4 §3.15] cb(nextPos, prevPos) when the saved spot changes (from any tab; normalized, null when removed).
   *  Returns unsubscribe(). */
  function onPositionChanged(cb) {
    const listener = (changes, areaName) => {
      if (areaName !== 'local' || !changes || !hasOwn(changes, POSITION_KEY)) return;
      const ch = changes[POSITION_KEY];
      cb(normalizePosition(ch.newValue), normalizePosition(ch.oldValue));
    };
    try {
      globalThis.chrome.storage.onChanged.addListener(listener);
    } catch (_) {
      return () => {};
    }
    return () => {
      try { globalThis.chrome.storage.onChanged.removeListener(listener); } catch (_) { /* context gone */ }
    };
  }

  async function loadPosition() {
    const got = await area().get(POSITION_KEY);
    return normalizePosition(got && got[POSITION_KEY]);
  }

  async function savePosition(pos) {
    const p = normalizePosition(pos);
    if (!p) return null;
    await area().set({ [POSITION_KEY]: p });
    return p;
  }

  MK.SETTINGS_KEY = SETTINGS_KEY;
  MK.POSITION_KEY = POSITION_KEY;
  MK.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  MK.SIZES = SIZES;
  MK.QUALITIES = QUALITIES;
  MK.COATS = COATS;
  MK.HEAVY_SCRIPTS = HEAVY_SCRIPTS;
  MK.settings = Object.freeze({
    load, save, onChange, onPositionChanged, loadPosition, savePosition, isHiddenOn, normalize,
    normalizePosition, siteKey, siteKeyForUrl, NAME_MAX,
  });
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
