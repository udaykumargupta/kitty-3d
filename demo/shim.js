// demo/shim.js — a tiny chrome.* stand-in so the real App runs on a plain page from file:// (dev only, never shipped).
// Fakes chrome.storage.local (in memory, with onChanged) and chrome.runtime (id, getManifest, sendMessage → ok).
// Loaded before extension/shared/settings.js; the playground then loads every MK.HEAVY_SCRIPTS file in order.
(function () {
  'use strict';
  const store = {};
  const changed = new Set();
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const local = {
    get(keys) {
      const out = {};
      const list = keys == null ? Object.keys(store) : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      for (const k of list) if (k in store) out[k] = clone(store[k]);
      return Promise.resolve(out);
    },
    set(obj) {
      const diff = {};
      for (const k of Object.keys(obj)) { diff[k] = { oldValue: clone(store[k]), newValue: clone(obj[k]) }; store[k] = clone(obj[k]); }
      setTimeout(() => changed.forEach((cb) => { try { cb(diff, 'local'); } catch (e) { console.error(e); } }), 0);
      return Promise.resolve();
    },
    remove(keys) { for (const k of [].concat(keys)) delete store[k]; return Promise.resolve(); },
  };
  globalThis.chrome = globalThis.chrome || {};
  globalThis.chrome.storage = { local, onChanged: { addListener: (cb) => changed.add(cb), removeListener: (cb) => changed.delete(cb) } };
  globalThis.chrome.runtime = {
    id: 'playground',
    getManifest: () => ({ version: '0.0.0-playground' }),
    sendMessage: () => Promise.resolve({ ok: true }),
    onMessage: { addListener() {}, removeListener() {} },
  };
})();
