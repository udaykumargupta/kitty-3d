#!/usr/bin/env node
// tools/chrome.mjs — zero-dependency driver for Chrome for Testing over the DevTools pipe.
//
// Used by every dev script in this repo (screenshots, e2e tests, icon rendering).
// It launches a throwaway Chrome profile, can load the unpacked extension, open pages,
// evaluate JS in the page's main world or in the extension's content-script world,
// send real mouse input, and capture PNG screenshots.
//
// Library:
//   import { launch, serve, fileUrl } from './chrome.mjs';
//   const browser = await launch({ extension: 'extension' });        // extension dir is optional
//   const page = await browser.newPage(url, { width: 1280, height: 800, dpr: 2 });
//   await page.eval('document.title');                                  // main world
//   await page.eval('MochiKitten.debug.info()', { world: 'extension' }); // content-script world
//   await page.waitFor('document.querySelector("mochi-kitten")');
//   await page.mouse.click(400, 300);
//   await page.screenshot('artifacts/x.png', { clip: { x, y, width, height } });
//   await browser.extEval('chrome.storage.local.get(null)');            // extension service worker
//   await browser.close();
//
// CLI:
//   node tools/chrome.mjs shot <url|file> <out.png> [--size=1280x800] [--dpr=2] [--wait=1500]
//                         [--ext=extension] [--eval=<js run in page before shot>] [--clip=x,y,w,h]
//                         [--transparent] [--headful]
//   node tools/chrome.mjs selftest
//
// Env: CHROME_PATH overrides the browser binary.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CHROME_PATH = process.env.CHROME_PATH || findChrome();

function findChrome() {
  const candidates = [
    path.join(os.homedir(), 'Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  return candidates.find((p) => existsSync(p)) || candidates[0];
}

/** Unpacked-extension id Chrome derives from the absolute path (used as a fallback). */
export function extensionIdFromPath(dir) {
  const hex = createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** file:// URL for a local path (relative paths resolve against cwd). */
export function fileUrl(p) {
  return pathToFileURL(path.resolve(p)).href;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Connection {
  constructor(writable, readable) {
    this.w = writable;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.buf = '';
    this.decoder = new StringDecoder('utf8');
    this.closed = false;
    readable.on('data', (chunk) => this._onData(chunk));
    readable.on('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error(`Chrome closed before replying to ${p.method}`));
      this.pending.clear();
    });
  }

  _onData(chunk) {
    this.buf += this.decoder.write(chunk);
    let i;
    while ((i = this.buf.indexOf('\0')) >= 0) {
      const raw = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      let msg;
      try { msg = JSON.parse(raw); } catch { continue; }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(Object.assign(new Error(`${p.method}: ${msg.error.message}${msg.error.data ? ' — ' + msg.error.data : ''}`), { cdp: msg.error }));
        else p.resolve(msg.result);
      } else {
        for (const l of this.listeners) {
          try { l(msg); } catch (e) { console.error('[chrome.mjs] listener error', e); }
        }
      }
    }
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error(`Chrome is closed (${method})`));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, method, timer });
      this.w.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/**
 * Launch a throwaway Chrome for Testing instance.
 * @param {object} [opts]
 * @param {boolean} [opts.headless=true]
 * @param {string|null} [opts.extension]  unpacked extension dir to load right after start
 * @param {number[]} [opts.windowSize=[1280,800]]
 * @param {string[]} [opts.args]  extra Chrome flags
 */
export async function launch(opts = {}) {
  const { headless = true, extension = null, windowSize = [1280, 800], args = [] } = opts;
  if (!existsSync(CHROME_PATH)) throw new Error(`Chrome not found at ${CHROME_PATH} (set CHROME_PATH)`);
  const profile = mkdtempSync(path.join(os.tmpdir(), 'mochi-chrome-'));
  const chromeArgs = [
    (headless || process.env.MOCHI_HEADFUL !== '1') ? '--headless' : null,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-default-apps',
    '--disable-search-engine-choice-screen',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    `--window-size=${windowSize[0]},${windowSize[1]}`,
    ...args,
    'about:blank',
  ].filter(Boolean);
  const proc = spawn(CHROME_PATH, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-20000); });
  const conn = new Connection(proc.stdio[3], proc.stdio[4]);
  const killSync = () => { try { proc.kill('SIGKILL'); } catch {} };
  process.once('exit', killSync);

  const browser = new Browser(conn, proc, profile, killSync, () => stderr);
  try {
    await conn.send('Browser.getVersion', {}, undefined, 20000);
    await conn.send('Target.setDiscoverTargets', { discover: true });
    if (extension) await browser.loadExtension(extension);
  } catch (e) {
    await browser.close();
    throw new Error(`${e.message}\n--- chrome stderr tail ---\n${stderr.slice(-3000)}`);
  }
  return browser;
}

class Browser {
  constructor(conn, proc, profile, killSync, getStderr) {
    this.conn = conn;
    this.proc = proc;
    this.profile = profile;
    this._killSync = killSync;
    this.stderr = getStderr;
    this.extensionId = null;
    this.extensionName = null;
    this.extensionDir = null;
    this.pages = new Set();
    this._swSession = null;
    this._extPage = null;
  }

  async version() {
    return this.conn.send('Browser.getVersion');
  }

  /** Load (or reload) an unpacked extension. Returns its id. */
  async loadExtension(dir) {
    const abs = realpathSync(path.resolve(dir));
    const res = await this.conn.send('Extensions.loadUnpacked', { path: abs });
    this.extensionId = res.id || extensionIdFromPath(abs);
    this.extensionDir = abs;
    try {
      const manifest = JSON.parse(readFileSync(path.join(abs, 'manifest.json'), 'utf8'));
      this.extensionName = manifest.name;
      // [i18n] "__MSG_key__" names resolve from the default locale (the browser here runs in English)
      const mm = /^__MSG_(\w+)__$/.exec(manifest.name || '');
      if (mm && manifest.default_locale) {
        const msgs = JSON.parse(readFileSync(path.join(abs, '_locales', manifest.default_locale, 'messages.json'), 'utf8'));
        const key = Object.keys(msgs).find((k) => k.toLowerCase() === mm[1].toLowerCase());
        if (key) this.extensionName = msgs[key].message;
      }
    } catch { this.extensionName = null; }
    this._swSession = null;
    return this.extensionId;
  }

  /** Open a new tab. Waits for the load event unless url is about:blank. */
  async newPage(url = 'about:blank', { width = 1280, height = 800, dpr = 1, timeout = 20000, waitUntil = 'load' } = {}) {
    const { targetId } = await this.conn.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.conn.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, targetId, sessionId);
    this.pages.add(page);
    await page._init({ width, height, dpr });
    if (url && url !== 'about:blank') await page.goto(url, { timeout, waitUntil });
    return page;
  }

  /** Evaluate JS in the extension's background service worker (awaits promises, returns by value). */
  async extEval(expression, { timeout = 15000 } = {}) {
    if (!this.extensionId) throw new Error('No extension loaded');
    const session = await this._serviceWorkerSession(timeout);
    const r = await this.conn.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session, timeout);
    if (r.exceptionDetails) throw new Error(`extEval failed: ${describeException(r.exceptionDetails)}`);
    return r.result.value;
  }

  async _serviceWorkerSession(timeout) {
    if (this._swSession) return this._swSession;
    const prefix = `chrome-extension://${this.extensionId}/`;
    const deadline = Date.now() + timeout;
    let woke = false;
    while (Date.now() < deadline) {
      const { targetInfos } = await this.conn.send('Target.getTargets');
      const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(prefix));
      if (sw) {
        const { sessionId } = await this.conn.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
        await this.conn.send('Runtime.enable', {}, sessionId).catch(() => {});
        this._swSession = sessionId;
        const off = this.conn.on((msg) => {
          if (msg.method === 'Target.detachedFromTarget' && msg.params.sessionId === sessionId) {
            this._swSession = null;
            off();
          }
        });
        return sessionId;
      }
      if (!woke) {
        // Service workers sleep when idle; opening an extension page wakes the worker.
        woke = true;
        const manifestUrl = `${prefix}manifest.json`;
        const tmp = await this.newPage(manifestUrl, { waitUntil: 'none' }).catch(() => null);
        if (tmp) setTimeout(() => tmp.close().catch(() => {}), 1500);
      }
      await sleep(150);
    }
    throw new Error('Extension service worker not found (does the manifest declare background.service_worker?)');
  }

  async close() {
    for (const p of this.pages) await p.close().catch(() => {});
    try { await this.conn.send('Browser.close', {}, undefined, 3000); } catch {}
    await Promise.race([new Promise((r) => this.proc.once('exit', r)), sleep(2000)]);
    this._killSync();
    try { rmSync(this.profile, { recursive: true, force: true }); } catch {}
  }
}

function describeException(d) {
  const ex = d.exception;
  return (ex && (ex.description || ex.value)) || d.text || JSON.stringify(d);
}

function remoteArgToText(a) {
  if (a.type === 'string') return a.value;
  if (a.value !== undefined) return JSON.stringify(a.value);
  if (a.unserializableValue) return a.unserializableValue;
  return a.description || `[${a.type}]`;
}

class Page {
  constructor(browser, targetId, sessionId) {
    this.browser = browser;
    this.conn = browser.conn;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.contexts = new Map(); // executionContextId -> context description
    this.console = []; // { world, type, text, url }
    this.errors = []; // { world, text, url }
    this.mainFrameId = null;
    this._loadWaiters = [];
    this._closed = false;
    this.mouse = new Mouse(this);
    this._off = this.conn.on((msg) => this._onEvent(msg));
  }

  send(method, params = {}, timeoutMs) {
    return this.conn.send(method, params, this.sessionId, timeoutMs);
  }

  _worldOf(contextId) {
    const c = this.contexts.get(contextId);
    if (!c) return 'unknown';
    if (c.auxData && c.auxData.type === 'isolated') {
      return this.browser.extensionName && c.name === this.browser.extensionName ? 'extension' : `isolated:${c.name}`;
    }
    return 'main';
  }

  _onEvent(msg) {
    if (msg.sessionId !== this.sessionId) return;
    const p = msg.params || {};
    switch (msg.method) {
      case 'Runtime.executionContextCreated':
        this.contexts.set(p.context.id, p.context);
        break;
      case 'Runtime.executionContextDestroyed':
        this.contexts.delete(p.executionContextId);
        break;
      case 'Runtime.executionContextsCleared':
        this.contexts.clear();
        break;
      case 'Runtime.consoleAPICalled': {
        const frame = p.stackTrace && p.stackTrace.callFrames && p.stackTrace.callFrames[0];
        this.console.push({ world: this._worldOf(p.executionContextId), type: p.type, text: (p.args || []).map(remoteArgToText).join(' '), url: frame ? frame.url : '' });
        break;
      }
      case 'Runtime.exceptionThrown': {
        const d = p.exceptionDetails || {};
        this.errors.push({ world: this._worldOf(d.executionContextId), text: describeException(d), url: d.url || (d.stackTrace && d.stackTrace.callFrames[0] && d.stackTrace.callFrames[0].url) || '' });
        break;
      }
      case 'Log.entryAdded':
        this.console.push({ world: 'browser', type: p.entry.level, text: p.entry.text, url: p.entry.url || '' });
        break;
      case 'Page.loadEventFired': {
        const ws = this._loadWaiters;
        this._loadWaiters = [];
        ws.forEach((w) => w());
        break;
      }
      case 'Page.frameNavigated':
        if (!p.frame.parentId) this.mainFrameId = p.frame.id;
        break;
      default:
    }
  }

  async _init({ width, height, dpr }) {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable').catch(() => {});
    const tree = await this.send('Page.getFrameTree');
    this.mainFrameId = tree.frameTree.frame.id;
    await this.setViewport({ width, height, dpr });
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await this.send('Page.bringToFront').catch(() => {});
  }

  async setViewport({ width = 1280, height = 800, dpr = 1 } = {}) {
    this.viewport = { width, height, dpr };
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
  }

  /** Navigate and wait for the load event (waitUntil: 'load' | 'none'). */
  async goto(url, { timeout = 20000, waitUntil = 'load' } = {}) {
    const loaded = waitUntil === 'load'
      ? new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out loading ${url}`)), timeout);
        this._loadWaiters.push(() => { clearTimeout(t); resolve(); });
      })
      : Promise.resolve();
    const res = await this.send('Page.navigate', { url });
    if (res.errorText) throw new Error(`Navigation to ${url} failed: ${res.errorText}`);
    await loaded;
  }

  async reload({ timeout = 20000 } = {}) {
    const loaded = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timed out reloading')), timeout);
      this._loadWaiters.push(() => { clearTimeout(t); resolve(); });
    });
    await this.send('Page.reload', {});
    await loaded;
  }

  _extensionContextId() {
    for (const [id, c] of this.contexts) {
      if (c.auxData && c.auxData.type === 'isolated' && c.auxData.frameId === this.mainFrameId
        && (!this.browser.extensionName || c.name === this.browser.extensionName)) return id;
    }
    return null;
  }

  /**
   * Evaluate an expression. world: 'main' (page) | 'extension' (our content-script isolated world).
   * Promises are awaited; the result is returned by value (must be JSON-serialisable).
   */
  async eval(expression, { world = 'main', timeout = 15000, userGesture = false } = {}) {
    const params = { expression, returnByValue: true, awaitPromise: true, userGesture };
    if (world === 'extension') {
      const deadline = Date.now() + timeout;
      let id = this._extensionContextId();
      while (!id && Date.now() < deadline) { await sleep(100); id = this._extensionContextId(); }
      if (!id) throw new Error('Extension content-script world not found in this page (did the content script run?)');
      params.contextId = id;
    }
    const r = await this.send('Runtime.evaluate', params, timeout);
    if (r.exceptionDetails) throw new Error(`eval failed (${world}): ${describeException(r.exceptionDetails)}`);
    return r.result.value;
  }

  /** Poll until `expression` is truthy; returns its value. */
  async waitFor(expression, { world = 'main', timeout = 10000, interval = 100 } = {}) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await this.eval(expression, { world, timeout: Math.max(1000, deadline - Date.now()) });
        if (last) return last;
      } catch (e) { last = e.message; }
      await sleep(interval);
    }
    throw new Error(`waitFor timed out after ${timeout}ms: ${expression} (last: ${JSON.stringify(last)})`);
  }

  /** Save a PNG. clip is in CSS px of the viewport. transparent=true renders a transparent page background. */
  async screenshot(outPath, { clip = null, transparent = false } = {}) {
    if (transparent) await this.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    try {
      const params = { format: 'png', captureBeyondViewport: false };
      if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale || 1 };
      const { data } = await this.send('Page.captureScreenshot', params, 30000);
      const buf = Buffer.from(data, 'base64');
      if (outPath) {
        mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
        writeFileSync(outPath, buf);
      }
      return buf;
    } finally {
      if (transparent) await this.send('Emulation.setDefaultBackgroundColorOverride', {}).catch(() => {});
    }
  }

  /** Errors/console lines that came from the extension (its isolated world or chrome-extension:// URLs). */
  extensionProblems() {
    const id = this.browser.extensionId;
    const fromExt = (e) => e.world === 'extension' || (id && (e.url || '').includes(id));
    return {
      errors: this.errors.filter(fromExt),
      console: this.console.filter((c) => fromExt(c) && (c.type === 'error' || c.type === 'warning' || c.type === 'assert')),
    };
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    this._off();
    this.browser.pages.delete(this);
    await this.conn.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
}

class Mouse {
  constructor(page) {
    this.page = page;
    this.x = 0;
    this.y = 0;
    this.buttons = 0;
  }

  async move(x, y, { steps = 1, delay = 0 } = {}) {
    const x0 = this.x;
    const y0 = this.y;
    for (let i = 1; i <= steps; i++) {
      const nx = x0 + ((x - x0) * i) / steps;
      const ny = y0 + ((y - y0) * i) / steps;
      await this.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nx, y: ny, buttons: this.buttons, button: this.buttons ? 'left' : 'none' });
      if (delay) await sleep(delay);
    }
    this.x = x;
    this.y = y;
  }

  async down(x = this.x, y = this.y) {
    if (x !== this.x || y !== this.y) await this.move(x, y);
    this.buttons = 1;
    await this.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  }

  async up(x = this.x, y = this.y) {
    if (x !== this.x || y !== this.y) await this.move(x, y);
    this.buttons = 0;
    await this.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }

  async click(x, y, { delay = 60 } = {}) {
    await this.move(x, y);
    await this.down(x, y);
    await sleep(delay);
    await this.up(x, y);
  }

  async drag(from, to, { steps = 20, delay = 16 } = {}) {
    await this.move(from.x, from.y);
    await this.down(from.x, from.y);
    await this.move(to.x, to.y, { steps, delay });
    await this.up(to.x, to.y);
  }

  /** Move through a list of {x,y} points (e.g. a petting zig-zag). */
  async path(points, { delay = 16 } = {}) {
    for (const p of points) {
      await this.move(p.x, p.y);
      if (delay) await sleep(delay);
    }
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

/**
 * Tiny static HTTP server on 127.0.0.1 (content scripts do not run on file:// pages by default).
 * routes: { '/path': { status?, headers?, body } } take priority over files under root.
 */
export async function serve(root, { routes = {} } = {}) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const route = routes[urlPath];
    if (route) {
      res.writeHead(route.status || 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(route.headers || {}) });
      res.end(route.body || '');
      return;
    }
    let file = path.join(base, urlPath);
    if (!file.startsWith(base)) { res.writeHead(403); res.end(); return; }
    try {
      if (statSync(file).isDirectory()) file = path.join(file, 'index.html');
      const body = readFileSync(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, port, close: () => new Promise((r) => server.close(r)) };
}

// ---------------------------------------------------------------- CLI

function parseFlags(argv) {
  const pos = [];
  const flags = {};
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (m) flags[m[1]] = m[2] === undefined ? true : m[2];
    else pos.push(a);
  }
  return { pos, flags };
}

async function cliShot(pos, flags) {
  const [target, out] = pos;
  if (!target || !out) throw new Error('usage: shot <url|file> <out.png> [--size=WxH] [--dpr=N] [--wait=ms] [--ext=dir] [--eval=js] [--clip=x,y,w,h] [--transparent] [--headful]');
  const [width, height] = String(flags.size || '1280x800').split('x').map(Number);
  const dpr = Number(flags.dpr || 1);
  const url = /^[a-z]+:/.test(target) ? target : fileUrl(target);
  const browser = await launch({ headless: !flags.headful, extension: flags.ext || null });
  try {
    const page = await browser.newPage(url, { width, height, dpr });
    if (flags.eval) await page.eval(String(flags.eval));
    await sleep(Number(flags.wait || 800));
    const clip = flags.clip ? (([x, y, w, h]) => ({ x, y, width: w, height: h }))(String(flags.clip).split(',').map(Number)) : null;
    await page.screenshot(out, { clip, transparent: !!flags.transparent });
    const probs = [...page.errors, ...page.console.filter((c) => c.type === 'error')];
    console.log(JSON.stringify({ ok: true, out, url, errors: probs.slice(0, 20) }, null, 2));
  } finally {
    await browser.close();
  }
}

async function cliSelftest() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'mochi-selftest-'));
  const ext = path.join(tmp, 'ext');
  mkdirSync(ext);
  writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'chrome.mjs selftest', version: '1',
    background: { service_worker: 'sw.js' },
    permissions: ['storage'],
    content_scripts: [{ matches: ['<all_urls>'], js: ['cs.js'], run_at: 'document_idle' }],
  }));
  writeFileSync(path.join(ext, 'sw.js'), 'self.addEventListener("install", () => {});');
  writeFileSync(path.join(ext, 'cs.js'), `
    globalThis.__selftest = { frames: 0, clicks: 0 };
    const c = document.createElement('canvas'); c.width = 120; c.height = 120;
    c.style.cssText = 'position:fixed;left:10px;top:10px;z-index:2147483647';
    document.documentElement.appendChild(c);
    const gl = c.getContext('webgl2');
    globalThis.__selftest.gl = gl ? gl.getParameter(gl.VERSION) : 'none';
    (function tick() { globalThis.__selftest.frames++; if (gl) { gl.clearColor(1, .6, .75, 1); gl.clear(gl.COLOR_BUFFER_BIT); } requestAnimationFrame(tick); })();
    window.addEventListener('pointerdown', () => globalThis.__selftest.clicks++, true);
  `);
  const server = await serve(tmp, {
    routes: { '/strict': { headers: { 'content-security-policy': "default-src 'none'; style-src 'none'; script-src 'none'" }, body: '<!doctype html><title>strict</title><h1>strict csp</h1>' } },
  });
  const browser = await launch({ extension: ext });
  try {
    const page = await browser.newPage(`${server.url}/strict`, { width: 800, height: 600, dpr: 2 });
    await page.waitFor('globalThis.__selftest && globalThis.__selftest.frames > 5', { world: 'extension' });
    await page.mouse.click(400, 300);
    await sleep(100);
    const info = await page.eval('({ ...globalThis.__selftest, vis: document.visibilityState, focus: document.hasFocus(), title: document.title })', { world: 'extension' });
    await browser.extEval('chrome.storage.local.set({ selftest: 42 })');
    const stored = await browser.extEval('chrome.storage.local.get("selftest")');
    const shot = path.join(tmp, 'selftest.png');
    await page.screenshot(shot);
    console.log(JSON.stringify({ ok: true, chrome: (await browser.version()).product, extensionId: browser.extensionId, info, stored, screenshot: shot, errors: page.errors }, null, 2));
  } finally {
    await browser.close();
    await server.close();
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const { pos, flags } = parseFlags(process.argv.slice(2));
  const cmd = pos.shift();
  const run = cmd === 'shot' ? cliShot(pos, flags) : cmd === 'selftest' ? cliSelftest() : Promise.reject(new Error('commands: shot | selftest'));
  run.then(() => process.exit(0), (e) => { console.error(e.stack || e.message); process.exit(1); });
}
