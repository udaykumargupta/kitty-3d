#!/usr/bin/env node
// tools/bg-unit.mjs — unit tests for extension/background.js install/update handling (Node vm + fake chrome).
//   node tools/bg-unit.mjs        exit code 0 = all passed
// Covers the Kitty 3D rename: on update, a pet still called by the old default name "Mochi" becomes "Kitty";
// a name the user chose is kept; a fresh install gets the new default.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** chrome.* stub: storage.local is real (in memory, deep copies, change events); every other call resolves. */
function fakeChrome() {
  const data = new Map();
  const changeListeners = new Set();
  const events = {};
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const stub = (name) => new Proxy(function () {}, {
    get(_t, k) {
      if (k === 'then') return undefined;
      if (k === 'addListener') return (f) => { (events[name] || (events[name] = [])).push(f); };
      if (k === 'removeListener' || k === 'hasListener') return () => false;
      return stub(`${name}.${String(k)}`);
    },
    apply() { return Promise.resolve(/\.(query|getAll|executeScript)$/.test(name) ? [] : {}); },
  });
  const chrome = stub('chrome');
  const storage = {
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
        if (Object.keys(changes).length) setTimeout(() => changeListeners.forEach((l) => l(changes, 'local')), 0);
      },
    },
    session: { get: async () => ({}), set: async () => {} },
    onChanged: { addListener: (l) => changeListeners.add(l), removeListener: (l) => changeListeners.delete(l) },
  };
  return new Proxy(chrome, { get: (t, k) => (k === 'storage' ? storage : k === '__data' ? data : k === '__events' ? events : t[k]) });
}

function loadBackground(chrome) {
  const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, URL, chrome });
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f }); };
  vm.runInContext(readFileSync(path.join(EXT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  return ctx;
}

let fails = 0;
function ok(cond, msg) { if (!cond) fails++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); }

async function scenario(stored, reason, field = 'name') {
  const chrome = fakeChrome();
  if (stored !== undefined) chrome.__data.set('settings', stored);
  loadBackground(chrome);
  await sleep(30);
  for (const l of chrome.__events['chrome.runtime.onInstalled'] || []) l({ reason });
  await sleep(120);
  return (chrome.__data.get('settings') || {})[field];
}

ok(await scenario(undefined, 'install') === 'Kitty', 'fresh install: the pet is called "Kitty" by default');
ok(await scenario({ enabled: true, name: 'Mochi' }, 'update') === 'Kitty', 'update: the old default name "Mochi" becomes "Kitty"');
ok(await scenario({ enabled: true, name: 'Bean' }, 'update') === 'Bean', 'update: a name the user chose ("Bean") is kept');
ok(await scenario({ enabled: true, name: 'Mochi' }, 'chrome_update') === 'Mochi', 'browser update (not an extension update): nothing is renamed');

// "Walk all over the page" (ROAM-DESIGN 3.1): the stored settings get pageWalk on install/update; a stored choice is kept
ok(await scenario(undefined, 'install', 'pageWalk') === true, 'fresh install: pageWalk written as true');
ok(await scenario({ enabled: true, roam: false }, 'update', 'pageWalk') === true, 'update from a version without pageWalk: written as true');
ok(await scenario({ enabled: true, pageWalk: false }, 'update', 'pageWalk') === false, 'update: a stored pageWalk:false is kept');

console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
