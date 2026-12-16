#!/usr/bin/env node
// tools/e2e.mjs — Mochi end-to-end scenarios (SPEC §4.3), driven through tools/chrome.mjs.
//
//   node tools/e2e.mjs                       --mode=shell (default)
//   node tools/e2e.mjs --mode=full
//   node tools/e2e.mjs --only=popup,reload-extension [--keep] [--headful] [--list]
//   node tools/e2e.mjs --only=click-meow --any-mode     harness self-test: run a scenario outside its modes
//
// Modes
//   shell  Copies extension/ to artifacts/e2e/tmp/ext-shell and replaces every MK.HEAVY_SCRIPTS file except
//          engine/math.js and kitten/skeleton.js with stubs. app/main.js becomes a fake MK.App implementing the
//          SPEC §3.4 API: one <mochi-kitten> host with a closed shadow root, a canvas sized per the size setting
//          whose ground point sits on the floor line, a small solid-colour "kitten" painted on it, update /
//          unmount / info, and the pointer policy for its own rect. This tests the shell on its own.
//   full   Uses extension/ as is and adds the interaction scenarios (click → meow, drag → carried → land with the
//          position saved, stroking the head → purr). Anything that needs the real MK.App reports `pending`
//          while the heavy scripts are still placeholders.
//
// Output: a pass/fail table on stdout, artifacts/e2e/summary.json (the latest run; summary-<mode>.json keeps the
// latest complete run of each mode) and screenshots in artifacts/e2e/<mode>/. Exit code 1 if any scenario
// failed (pending/skip do not fail the run).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { launch, serve } from './chrome.mjs';
import { run as runSettingsUnit } from './shell-unit.mjs';
import { registerM2 } from './app-e2e-m2.mjs';
import { registerM3 } from './app-e2e-m3.mjs';
import { registerPage } from './app-e2e-page.mjs';
import { registerHover } from './app-e2e-hover.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));
const MODE = ARGS.mode === 'full' ? 'full' : 'shell';
if (ARGS.mode && !['shell', 'full'].includes(ARGS.mode)) {
  console.error(`unknown --mode=${ARGS.mode} (shell | full)`);
  process.exit(2);
}
const OUT = path.join(ROOT, 'artifacts', 'e2e');
const SHOTS = path.join(OUT, MODE);
const TMP = path.join(OUT, 'tmp');
const VIEW = { width: 1280, height: 800, dpr: 1 };
const SCENARIO_TIMEOUT_MS = 90000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.setMaxListeners(100); // tools/chrome.mjs adds one process 'exit' listener per launched browser

// ------------------------------------------------------------------ extension under test

function loadHeavyList() {
  const ctx = vm.createContext({});
  ctx.globalThis = ctx;
  vm.runInContext(readFileSync(path.join(ROOT, 'extension/shared/settings.js'), 'utf8'), ctx);
  return Array.from(ctx.MochiKitten.HEAVY_SCRIPTS);
}
const HEAVY = loadHeavyList();
const KEEP_REAL = new Set(['engine/math.js', 'kitten/skeleton.js']);

/** Stub module for every heavy file except math/skeleton/main: records its load order. */
const stubFor = (rel) => `// ${rel} — e2e shell stub written by tools/e2e.mjs (not the real module).
(function (MK) {
  'use strict';
  (MK.stubLoadOrder = MK.stubLoadOrder || []).push(${JSON.stringify(rel)});
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
`;

/**
 * The fake MK.App (SPEC §3.4) used in --mode=shell. Serialised with Function#toString into app/main.js,
 * so it must be self-contained.
 */
function stubAppModule(MK) {
  'use strict';
  (MK.stubLoadOrder = MK.stubLoadOrder || []).push('app/main.js');
  const BASE_W = 384;
  const BASE_H = 240;
  const GROUND = 21 / 25; // stage (0,0,0) projects to cssHeight * 21/25 (SPEC §3.2)
  const SIZE_K = { small: 0.75, medium: 1, large: 1.35 };
  const stats = { mounts: 0, unmounts: 0, liveListeners: 0 };
  let current = null;

  function coatColor(id) {
    const c = (MK.COATS || []).find((x) => x.id === id);
    return c ? c.swatch[0] : '#d9853b';
  }

  function mount(opts) {
    opts = opts || {};
    if (current) current.unmount({ animate: false });
    let settings = Object.assign({}, opts.settings || {});
    const onPositionChange = typeof opts.onPositionChange === 'function' ? opts.onPositionChange : function () {};
    let posX = opts.position && typeof opts.position.x === 'number' ? opts.position.x : 0.8;
    const facing = opts.position && typeof opts.position.facing === 'number' ? opts.position.facing : 0;
    let state = '';
    let alive = true;
    let leaving = null;
    let stateTimer = 0;
    let over = false;
    let downAt = null;
    let carrying = false;
    let strokeDist = 0;
    let lastStroke = null;
    let purrTimer = 0;
    stats.mounts++;

    const host = document.createElement('mochi-kitten');
    host.setAttribute('aria-hidden', 'true');
    const hs = host.style;
    hs.all = 'initial';
    hs.position = 'fixed';
    hs.inset = '0 auto auto 0';
    hs.width = '0px';
    hs.height = '0px';
    hs.zIndex = '2147483647';
    hs.pointerEvents = 'none';
    hs.contain = 'layout style';
    const root = host.attachShadow({ mode: 'closed' });
    const canvas = document.createElement('canvas');
    const cs = canvas.style;
    cs.position = 'absolute';
    cs.left = '0px';
    cs.top = '0px';
    cs.display = 'block';
    cs.pointerEvents = 'none';
    const effects = document.createElement('div');
    effects.style.position = 'absolute';
    effects.style.pointerEvents = 'none';
    root.append(canvas, effects);
    document.documentElement.appendChild(host);

    let w = 0;
    let h = 0;
    let left = 0;
    let top = 0;
    const setState = (s) => {
      if (s === state) return;
      state = s;
      host.setAttribute('data-state', s);
    };
    const bodyRect = () => {
      const kw = w * 0.3;
      const kh = h * 0.42;
      return { x: (w - kw) / 2, y: h * GROUND - kh, w: kw, h: kh };
    };
    function layout() {
      const k = SIZE_K[settings.size] || 1;
      w = Math.round(BASE_W * k);
      h = Math.round(BASE_H * k);
      const de = document.documentElement;
      const vw = de.clientWidth || innerWidth;
      const floor = de.clientHeight || innerHeight;
      const dpr = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      cs.width = w + 'px';
      cs.height = h + 'px';
      const cx = Math.max(w * 0.2, Math.min(vw - w * 0.2, posX * vw));
      left = Math.round(cx - w / 2);
      top = Math.round(floor - h * GROUND);
      cs.transform = 'translate3d(' + left + 'px,' + top + 'px,0)';
      const g = canvas.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const b = bodyRect();
      g.fillStyle = coatColor(settings.coat);
      g.beginPath();
      g.roundRect(b.x, b.y, b.w, b.h, Math.min(b.w, b.h) * 0.3);
      g.fill();
    }
    function inside(x, y) {
      const b = bodyRect();
      const lx = x - left;
      const ly = y - top;
      return lx >= b.x && lx <= b.x + b.w && ly >= b.y && ly <= b.y + b.h;
    }
    function onMove(e) {
      if (downAt) {
        // press + move > 5 px = carry; the kitten follows the pointer along the floor
        if (!carrying && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) {
          carrying = true;
          setState('carried');
        }
        if (carrying) {
          posX = e.clientX / (document.documentElement.clientWidth || innerWidth);
          layout();
        }
        return;
      }
      const now = inside(e.clientX, e.clientY);
      if (now !== over) {
        over = now;
        cs.pointerEvents = now ? 'auto' : 'none';
        cs.cursor = now ? 'grab' : '';
      }
      // stroking without a button: accumulate distance, purr while it keeps going
      if (now && !e.buttons) {
        if (lastStroke && e.timeStamp - lastStroke.t < 250) strokeDist += Math.hypot(e.clientX - lastStroke.x, e.clientY - lastStroke.y);
        lastStroke = { x: e.clientX, y: e.clientY, t: e.timeStamp };
        if (strokeDist > 160) setState('purr');
        clearTimeout(purrTimer);
        purrTimer = setTimeout(() => { strokeDist = 0; if (alive && state === 'purr') setState('sit'); }, 1000);
      }
    }
    function onDown(e) {
      downAt = { x: e.clientX, y: e.clientY };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    }
    function onUp(e) {
      clearTimeout(stateTimer);
      if (carrying) {
        carrying = false;
        setState('fall');
        stateTimer = setTimeout(() => {
          if (!alive) return;
          setState('land');
          stateTimer = setTimeout(() => { if (alive) setState('sit'); }, 350);
        }, 150);
        onPositionChange({ x: posX, facing });
      } else if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) <= 5) {
        setState('meow');
        stateTimer = setTimeout(() => { if (alive) setState('sit'); }, 700);
      }
      downAt = null;
    }
    addEventListener('pointermove', onMove, { capture: true, passive: true });
    addEventListener('resize', layout);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    stats.liveListeners += 2;
    layout();
    setState('enter');
    stateTimer = setTimeout(() => { if (alive) setState('sit'); }, 300);

    function teardown() {
      if (!alive) return;
      alive = false;
      clearTimeout(stateTimer);
      clearTimeout(purrTimer);
      removeEventListener('pointermove', onMove, { capture: true });
      removeEventListener('resize', layout);
      stats.liveListeners -= 2;
      host.remove();
      stats.unmounts++;
      if (current === handle) current = null;
    }
    function info() {
      const b = bodyRect();
      return {
        state,
        mounted: alive,
        canvas: { x: left, y: top, width: w, height: h },
        head: { x: left + b.x + b.w / 2, y: top + b.y + b.h * 0.25 },
        body: { x: left + b.x + b.w / 2, y: top + b.y + b.h * 0.62 },
        fps: 60,
        quality: settings.quality === 'auto' ? 'high' : settings.quality,
      };
    }
    function request(action, o) {
      if (action === 'moveTo' && o && typeof o.x === 'number') {
        posX = Math.max(0, Math.min(1, o.x));
        layout();
        onPositionChange({ x: posX, facing });
      } else if (action === 'meow') {
        setState('meow');
      }
      return Promise.resolve('done');
    }
    const handle = {
      update(next) {
        settings = Object.assign({}, settings, next || {});
        if (alive) layout();
      },
      unmount(o) {
        if (leaving) return leaving;
        const animate = !!(o && o.animate);
        leaving = new Promise((resolve) => {
          if (!animate) { teardown(); resolve(); return; }
          setState('exit');
          setTimeout(() => { teardown(); resolve(); }, 600);
        });
        return leaving;
      },
      info,
    };
    current = handle;
    MK.debug = { info, request, animator: null, view: null, stub: true };
    return Promise.resolve(handle);
  }

  MK.App = { mount, stub: true, stats, get current() { return current; } };
}

function prepareExtension() {
  if (MODE === 'full') return path.join(ROOT, 'extension');
  const dir = path.join(TMP, 'ext-shell');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  cpSync(path.join(ROOT, 'extension'), dir, { recursive: true, filter: (src) => !path.basename(src).startsWith('.') });
  for (const rel of HEAVY) {
    if (KEEP_REAL.has(rel)) continue;
    const body = rel === 'app/main.js'
      ? `// app/main.js — e2e shell stub written by tools/e2e.mjs: a fake MK.App (SPEC §3.4), not the real app.\n(${stubAppModule.toString()})(globalThis.MochiKitten = globalThis.MochiKitten || {});\n`
      : stubFor(rel);
    writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

// ------------------------------------------------------------------ test pages

const ARTICLE = `
  <h1>The quiet art of the afternoon nap</h1>
  <p>Kittens sleep up to twenty hours a day. Most of that is light sleep: ears still swivel toward sounds,
  whiskers twitch, and a single opened eye can follow a moving shadow across the floor.</p>
  <p>When they wake, the routine is always the same: a long front stretch with the rump in the air, a yawn
  that shows every tiny tooth, a quick lick of a paw, and then off to see what changed while they slept.</p>
  <p>Petting is best done slowly, from the forehead back over the head, following the fur. Many kittens lean
  into the hand, close their eyes halfway and start to purr.</p>`;

const PAGE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mochi e2e page</title>
<style>
  body { margin: 0; font: 17px/1.6 Georgia, serif; color: #222; background: #fff; }
  main { max-width: 680px; margin: 40px auto 400px; padding: 0 24px; }
  #strip { position: fixed; left: 0; right: 0; bottom: 0; height: 300px; background: #fff; z-index: 1;
           border-top: 1px dashed #ddd; }
  #strip span { position: absolute; left: 24px; top: 12px; font: 13px system-ui; color: #999; pointer-events: none; }
</style></head><body><main>${ARTICLE}</main>
<div id="strip"><span>click target strip (counts clicks)</span></div>
<script>
  window.__stripClicks = [];
  document.getElementById('strip').addEventListener('click', (e) => window.__stripClicks.push([e.clientX, e.clientY]));
</script></body></html>`;

const STRICT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Strict CSP</title></head>
<body><main><h1>Strict CSP page</h1><p>default-src 'none'; style-src 'none'; script-src 'none'</p>${ARTICLE}</main></body></html>`;

// M3 carry-over-text: selectable text right where the kitten sits and is carried (no click strip on top)
const CARRYTEXT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mochi carry over text</title>
<style>body { margin: 0; font: 19px/1.7 Georgia, serif; color: #222; background: #fff; } main { padding: 24px 40px; }</style></head>
<body><main>${ARTICLE}${ARTICLE}${ARTICLE}${ARTICLE}</main></body></html>`;

const ROUTES = {
  '/page': { body: PAGE_HTML },
  '/carrytext': { body: CARRYTEXT_HTML },
  '/strict': {
    headers: { 'content-security-policy': "default-src 'none'; style-src 'none'; script-src 'none'" },
    body: STRICT_HTML,
  },
  '/frame': { body: '<!doctype html><title>frames</title><h1>Top</h1><iframe src="/inner" width="400" height="200"></iframe>' },
  '/inner': { body: '<!doctype html><title>inner</title><p>inner frame</p>' },
  '/svg': { headers: { 'content-type': 'image/svg+xml' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="80" fill="#e08a3c"/></svg>' },
  '/text': { headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Plain text document.\n' },
  '/xml': { headers: { 'content-type': 'application/xml' }, body: '<?xml version="1.0"?><cats><cat name="Mochi"/></cats>' },
};

// ------------------------------------------------------------------ PNG decoding (for pixel checks)

function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error('only 8-bit non-interlaced PNGs are supported');
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error(`unsupported PNG colour type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rgba = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      rgba[o] = cur[x * bpp];
      rgba[o + 1] = cur[x * bpp + 1];
      rgba[o + 2] = cur[x * bpp + 2];
      rgba[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    prev = cur;
  }
  return { width, height, rgba };
}

/** Fraction of pixels that differ from the page background colour by more than `tol` in any channel. */
function coverage(png, bg = [255, 255, 255], tol = 24) {
  let n = 0;
  const { rgba } = png;
  for (let i = 0; i < rgba.length; i += 4) {
    if (Math.abs(rgba[i] - bg[0]) > tol || Math.abs(rgba[i + 1] - bg[1]) > tol || Math.abs(rgba[i + 2] - bg[2]) > tol) n++;
  }
  return n / (png.width * png.height);
}

// ------------------------------------------------------------------ harness

class Pending extends Error {}
/** [roam] a scenario whose feature is not wired yet: reported 'skip' with the reason (never FAIL). */
class Skip extends Error {}

async function poll(fn, { timeout = 5000, interval = 80, what = 'condition' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return { value: last, ms: Date.now() - t0 };
    } catch (e) {
      last = `error: ${e.message}`;
    }
    await sleep(interval);
  }
  throw new Error(`timed out after ${timeout} ms waiting for ${what} (last: ${JSON.stringify(last)})`);
}

function describeRemote(a) {
  if (a.type === 'string') return a.value;
  if (a.value !== undefined) return JSON.stringify(a.value);
  return a.description || `[${a.type}]`;
}

/** Everything one scenario needs: browsers, pages, evaluation helpers, checks, screenshots. */
class T {
  constructor(run, scenario) {
    this.run = run;
    this.scenario = scenario;
    this.browsers = [];
    this.pages = [];
    this.checks = [];
    this.notes = {};
    this.shots = [];
    this.swProblems = [];
  }

  async browser({ extension = true } = {}) {
    const b = await launch({ extension: extension ? this.run.extDir : null, headless: !ARGS.headful, windowSize: [VIEW.width, VIEW.height] });
    this.browsers.push(b);
    // service-worker errors/warnings (captured once a session to the worker is attached by extEval)
    b.conn.on((msg) => {
      if (!b._swSession || msg.sessionId !== b._swSession) return;
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails || {};
        this.swProblems.push({ world: 'service-worker', type: 'exception', text: (d.exception && d.exception.description) || d.text });
      } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(msg.params.type)) {
        this.swProblems.push({ world: 'service-worker', type: msg.params.type, text: (msg.params.args || []).map(describeRemote).join(' ') });
      }
    });
    if (extension) await this.ready(b);
    return b;
  }

  /** Waits until the worker is up and onInstalled has written the settings. */
  async ready(b) {
    await poll(async () => {
      try {
        return await b.extEval('chrome.storage.local.get("settings").then((v) => !!v.settings)', { timeout: 2500 });
      } catch (e) {
        b._swSession = null; // a dead worker session never answers: force tools/chrome.mjs to re-attach
        throw e;
      }
    }, { timeout: 12000, what: 'default settings written by onInstalled' });
  }

  async swTargetIds(b) {
    const { targetInfos } = await b.conn.send('Target.getTargets');
    const prefix = `chrome-extension://${b.extensionId}/`;
    return targetInfos.filter((x) => x.type === 'service_worker' && x.url.startsWith(prefix)).map((x) => x.targetId);
  }

  /** (Re)load the extension folder and attach the harness to the NEW service worker, not the dying old one. */
  async reloadExtension(b) {
    const before = new Set(await this.swTargetIds(b));
    await b.loadExtension(this.run.extDir);
    const r = await poll(async () => (await this.swTargetIds(b)).find((id) => !before.has(id)), { timeout: 10000, what: 'the reloaded extension\'s new service worker' });
    const { sessionId } = await b.conn.send('Target.attachToTarget', { targetId: r.value, flatten: true });
    await b.conn.send('Runtime.enable', {}, sessionId).catch(() => {});
    b._swSession = sessionId; // tools/chrome.mjs extEval() uses this session
    await this.ready(b);
  }

  async page(b, route, opts = {}) {
    const url = /^[a-z-]+:/.test(route) ? route : `${this.run.server.url}${route}`;
    const p = await b.newPage(url, { ...VIEW, ...opts });
    this.pages.push(p);
    return p;
  }

  /** Isolated worlds of our extension in the page's main frame, oldest first. */
  extWorlds(page) {
    const name = page.browser.extensionName;
    return [...page.contexts.values()]
      .filter((c) => c.auxData && c.auxData.type === 'isolated' && c.auxData.frameId === page.mainFrameId && c.name === name)
      .sort((a, b) => a.id - b.id);
  }

  /** Evaluate in the NEWEST content-script world (after an extension reload the orphaned old world lingers). */
  async ext(page, expression, { world = 'newest', timeout = 8000 } = {}) {
    const deadline = Date.now() + timeout;
    let ctx = null;
    for (;;) {
      const worlds = this.extWorlds(page);
      ctx = world === 'oldest' ? worlds[0] : worlds[worlds.length - 1];
      if (ctx || Date.now() > deadline) break;
      await sleep(80);
    }
    if (!ctx) throw new Error('our content-script world does not exist in this page');
    const r = await page.send('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true }, timeout);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`ext eval failed: ${(d.exception && d.exception.description) || d.text}`);
    }
    return r.result.value;
  }

  async boot(page) {
    return this.ext(page, 'globalThis.MochiKitten && MochiKitten.boot ? ({ ...MochiKitten.boot }) : null');
  }

  async hosts(page) {
    return page.eval('document.querySelectorAll("mochi-kitten").length');
  }

  async info(page) {
    return this.ext(page, 'MochiKitten.App && MochiKitten.App.current ? MochiKitten.App.current.info() : null');
  }

  /** Wait for MK.boot to settle on 'mounted'; in full mode a missing MK.App makes the scenario pending. */
  async mounted(page, timeout = 5000) {
    const r = await poll(async () => {
      const b = await this.boot(page);
      return b && (b.state === 'mounted' || b.state === 'error') ? b : null;
    }, { timeout, what: 'MK.boot.state mounted' });
    if (r.value.state === 'error') {
      if (MODE === 'full' && /MK\.App|engine/.test(r.value.error || '')) {
        this.run.appMissing = r.value.error;
        throw new Pending(`MK.App not available yet (${r.value.error})`);
      }
      throw new Error(`boot error: ${r.value.error}`);
    }
    await poll(async () => (await this.hosts(page)) >= 1, { timeout: 2000, what: '<mochi-kitten> host' });
    return r.ms;
  }

  async settings(b) {
    return b.extEval('chrome.storage.local.get(null)');
  }

  /**
   * A tab opened in the BACKGROUND (document.visibilityState === 'hidden') via raw CDP, since tools/chrome.mjs
   * always opens foreground tabs. Returns { eval(expr, world), activate(), targetId }.
   */
  async backgroundTab(b, route) {
    const url = `${this.run.server.url}${route}`;
    const { targetId } = await b.conn.send('Target.createTarget', { url, background: true });
    const { sessionId } = await b.conn.send('Target.attachToTarget', { targetId, flatten: true });
    const contexts = new Map();
    let mainFrame = null;
    b.conn.on((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.executionContextCreated') contexts.set(m.params.context.id, m.params.context);
      else if (m.method === 'Runtime.executionContextDestroyed') contexts.delete(m.params.executionContextId);
      else if (m.method === 'Runtime.executionContextsCleared') contexts.clear();
    });
    await b.conn.send('Page.enable', {}, sessionId);
    await b.conn.send('Runtime.enable', {}, sessionId);
    mainFrame = (await b.conn.send('Page.getFrameTree', {}, sessionId)).frameTree.frame.id;
    const name = b.extensionName;
    const tab = {
      targetId,
      async eval(expression, world = 'main') {
        const params = { expression, returnByValue: true, awaitPromise: true };
        if (world === 'extension') {
          const ctx = [...contexts.values()].filter((c) => c.auxData && c.auxData.type === 'isolated' && c.auxData.frameId === mainFrame && c.name === name).pop();
          if (!ctx) throw new Error('no content-script world yet');
          params.contextId = ctx.id;
        }
        const r = await b.conn.send('Runtime.evaluate', params, sessionId);
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
        return r.result.value;
      },
      activate: () => b.conn.send('Target.activateTarget', { targetId }),
      screenshot: async (file) => {
        const { data } = await b.conn.send('Page.captureScreenshot', { format: 'png' }, sessionId);
        writeFileSync(file, Buffer.from(data, 'base64'));
      },
    };
    return tab;
  }

  async save(b, patch) {
    // [roam] every pre-roam scenario pins pageWalk:false (the new switch defaults ON); page-* scenarios (opts.page)
    // keep the default unless they set pageWalk themselves (ROAM-DESIGN 5.1 / 5.4)
    if (!this.scenario.page && patch && typeof patch === 'object' && !('pageWalk' in patch)) patch = { ...patch, pageWalk: false };
    return b.extEval(`MochiKitten.settings.save(${JSON.stringify(patch)})`);
  }

  check(cond, msg, detail) {
    this.checks.push({ ok: !!cond, msg, ...(detail !== undefined ? { detail } : {}) });
    if (!cond) throw new Error(`${msg}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
  }

  note(k, v) { this.notes[k] = v; }

  /** poll() that is also recorded as a check (with how long it took). */
  async until(fn, opts = {}) {
    try {
      const r = await poll(fn, opts);
      this.checks.push({ ok: true, msg: opts.what || 'condition', ms: r.ms });
      return r;
    } catch (e) {
      this.checks.push({ ok: false, msg: opts.what || 'condition', detail: e.message });
      throw e;
    }
  }

  pending(reason) { throw new Pending(reason); }

  skip(reason) { throw new Skip(reason); }

  async shot(page, suffix = '', opts = {}) {
    const file = path.join(SHOTS, `${this.scenario.n.toString().padStart(2, '0')}-${this.scenario.id}${suffix ? `-${suffix}` : ''}.png`);
    const buf = await page.screenshot(file, opts);
    this.shots.push(path.relative(ROOT, file));
    return buf;
  }

  problems() {
    const out = [...this.swProblems];
    for (const p of this.pages) {
      const pr = p.extensionProblems();
      for (const e of pr.errors) out.push({ world: e.world, type: 'exception', text: e.text, url: e.url });
      for (const c of pr.console) out.push({ world: c.world, type: c.type, text: c.text, url: c.url });
    }
    return out;
  }

  async close() {
    for (const b of this.browsers) await b.close().catch(() => {});
  }
}

// ------------------------------------------------------------------ scenarios

/** Full mode: wait until the arriving kitten is on screen and has stopped walking (canvas x steady for 0.6 s). */
async function settled(t, p, timeout = 12000) {
  if (MODE === 'shell') return t.info(p);
  let lastX = null;
  let since = Date.now();
  const r = await t.until(async () => {
    const i = await t.info(p);
    if (!i) return null;
    const c = i.canvas;
    // [M4 §3.14] still walking in from the edge (placement mode 'edge'): not settled yet
    if (i.behaviour === 'enter' || (i.edge && i.edge.mode)) { lastX = null; return null; }
    const vw = i.bounds && i.bounds.vwCm > 0 && i.bounds.pxX > 0 ? i.bounds.vwCm * i.bounds.pxX : VIEW.width;   // [M4] pages of any width
    const onScreen = c.x >= -c.width * 0.05 && c.x + c.width <= vw + c.width * 0.05;
    if (lastX === null || Math.abs(c.x - lastX) > 0.5) { lastX = c.x; since = Date.now(); return null; }
    return onScreen && Date.now() - since > 600 ? i : null;
  }, { timeout, interval: 100, what: 'kitten arrived and settled on screen' });
  return r.value;
}

const ALWAYS = ['shell', 'full'];
const SCENARIOS = [];
const scenario = (id, title, modes, fn, opts = {}) => SCENARIOS.push({ id, title, modes, fn, n: SCENARIOS.length + 1, timeoutMs: opts.timeoutMs || SCENARIO_TIMEOUT_MS, page: !!opts.page });

scenario('settings-unit', 'shared/settings.js unit tests (normalize, queue, onChange, positions)', ALWAYS, async (t) => {
  const quiet = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  let res;
  try { res = await runSettingsUnit(); } finally { console.log = quiet; }
  t.note('tests', res.results.length);
  t.check(res.fails === 0, `${res.results.length - res.fails}/${res.results.length} settings unit tests pass`, res.fails ? lines.filter((l) => l.startsWith('FAIL')) : undefined);
});

scenario('off-by-default', 'Off by default: no host, no heavy scripts, grey "napping" toolbar state', ALWAYS, async (t) => {
  const b = await t.browser();
  const s = (await t.settings(b)).settings;
  t.check(s && s.enabled === false && s.coat === 'ginger' && s.size === 'medium', 'defaults written on install (enabled:false)', s);
  const p = await t.page(b, '/page');
  await sleep(1500);
  t.check((await t.hosts(p)) === 0, 'no <mochi-kitten> host');
  const boot = await t.boot(p);
  t.check(boot && boot.state === 'idle' && boot.injections === 0, 'MK.boot idle, heavy scripts never injected', boot);
  t.check(await t.ext(p, 'typeof MochiKitten.App === "undefined" && typeof MochiKitten.math === "undefined"'), 'no heavy code in the page while off');
  const title = await b.extEval('chrome.action.getTitle({})');
  t.check(/napping/.test(title), 'toolbar title says napping', title);
  await t.shot(p);
  // Chrome's own view of the extension: manifest errors, install warnings, runtime errors
  const mgr = await t.page(b, 'chrome://extensions/');
  const item = await t.until(() => mgr.eval(`(() => {
    const m = document.querySelector('extensions-manager');
    const list = m && m.shadowRoot.querySelector('extensions-item-list');
    const it = list && [...list.shadowRoot.querySelectorAll('extensions-item')].find((i) => i.data && i.data.id === ${JSON.stringify(b.extensionId)});
    return it ? { state: it.data.state, manifestErrors: it.data.manifestErrors.length, installWarnings: it.data.installWarnings.length, runtimeErrors: it.data.runtimeErrors.length } : null;
  })()`), { timeout: 4000, what: 'chrome://extensions lists Mochi' });
  t.note('chromeExtensionsPage', item.value);
  t.check(item.value.state === 'ENABLED' && item.value.manifestErrors === 0 && item.value.installWarnings === 0 && item.value.runtimeErrors === 0,
    'chrome://extensions: enabled, no manifest errors, install warnings or runtime errors', item.value);
});

scenario('enable-mounts', 'Enabling via storage mounts within 3 s (host contract, canvas framing, toolbar)', ALWAYS, async (t) => {
  const b = await t.browser();
  const p = await t.page(b, '/page');
  await t.until(async () => (await t.boot(p))?.state === 'idle', { what: 'boot idle' });
  const t0 = Date.now();
  await t.save(b, { enabled: true });
  await t.until(async () => (await t.hosts(p)) === 1 || (await t.boot(p)).state === 'error', { timeout: 3000, what: 'host within 3 s' });
  await t.mounted(p, 100); // turns a missing MK.App into `pending` in full mode
  const ms = Date.now() - t0;
  t.note('mountMs', ms);
  t.check(ms <= 3000, `mounted in ${ms} ms (≤ 3000)`);
  const host = await p.eval(`(() => {
    const h = document.querySelector('mochi-kitten'); const cs = getComputedStyle(h);
    return { parentIsRoot: h.parentNode === document.documentElement, shadowRoot: h.shadowRoot, ariaHidden: h.getAttribute('aria-hidden'),
      position: cs.position, pointerEvents: cs.pointerEvents, zIndex: cs.zIndex, width: cs.width, height: cs.height, styleAttr: h.getAttribute('style') };
  })()`);
  t.check(host.parentIsRoot, 'host appended to <html>');
  t.check(host.shadowRoot === null, 'shadow root is closed (page cannot reach it)');
  t.check(host.ariaHidden === 'true', 'aria-hidden="true"');
  t.check(host.position === 'fixed' && host.pointerEvents === 'none' && host.zIndex === '2147483647', 'host is fixed, pointer-events:none, z-index max', host);
  const boot = await t.boot(p);
  t.check(boot.state === 'mounted' && boot.injections === 1, 'MK.boot mounted after exactly one heavy injection', boot);
  const info = await t.info(p);
  t.note('info', info);
  t.check(info && info.mounted === true, 'App.current.info().mounted');
  // SPEC §3.4: medium 384×240 "tune if needed, keep aspect 1.6"; small ×0.75, large ×1.35
  t.check(Math.abs(info.canvas.width / info.canvas.height - 1.6) < 0.02 && info.canvas.width >= 300 && info.canvas.width <= 480, 'medium canvas keeps aspect 1.6 (384×240 nominal)', info.canvas);
  if (MODE === 'shell') t.check(Math.abs(info.canvas.width - 384) <= 1 && Math.abs(info.canvas.height - 240) <= 1, 'stub canvas is exactly 384×240', info.canvas);
  const floor = await p.eval('document.documentElement.clientHeight');
  const ground = info.canvas.y + (info.canvas.height * 21) / 25;
  const lift = (info.placement && info.placement.floorLiftPx) || 0;   // [M2 repair] the App lifts the floor line 1 cm
  t.check(Math.abs(ground - (floor - lift)) <= 2, 'canvas ground point sits on the floor line (clientHeight - floor lift)', { ground, floor, lift });
  if (MODE === 'shell') {
    const order = await t.ext(p, 'MochiKitten.stubLoadOrder');
    const expected = HEAVY.filter((f) => !KEEP_REAL.has(f));
    t.check(JSON.stringify(order) === JSON.stringify(expected), 'background injected every heavy script, in MK.HEAVY_SCRIPTS order', order);
    t.check(await t.ext(p, '!!(MochiKitten.math && MochiKitten.Skeleton)'), 'real engine/math.js + kitten/skeleton.js injected too');
  }
  const title = await t.until(async () => { const x = await b.extEval('chrome.action.getTitle({})'); return /is here/.test(x) && x; }, { timeout: 2000, what: 'toolbar title "is here"' });
  t.note('title', title.value);
  const tabId = await b.extEval(`chrome.tabs.query({}).then((ts) => ts.find((x) => (x.url || '').endsWith('/page')).id)`);
  const pong = await b.extEval(`chrome.tabs.sendMessage(${tabId}, { type: 'mochi:ping' }, { frameId: 0 })`);
  t.check(pong && pong.alive === true && pong.mounted === true, 'background → content mochi:ping answers { alive: true, mounted: true }', pong);
  await t.save(b, { size: 'large', coat: 'tuxedo' });
  const big = await t.until(async () => { const i = await t.info(p); return i && Math.abs(i.canvas.width - info.canvas.width * 1.35) <= 2 && i; }, { timeout: 2000, what: 'live size update to large (×1.35)' });
  t.check(Math.abs(big.value.canvas.height - info.canvas.height * 1.35) <= 2, 'live update: large canvas is 1.35× medium', big.value.canvas);
  t.check((await t.boot(p)).injections === 1 && (await t.hosts(p)) === 1, 'settings update did not remount or re-inject');
  await t.shot(p);
});

scenario('popup', 'Popup page: toggle, coat, size, switches, name, keyboard, live external changes, light/dark', ALWAYS, async (t) => {
  const b = await t.browser();
  const web = await t.page(b, '/page');
  const tabId = await b.extEval(`chrome.tabs.query({}).then((ts) => ts.find((x) => (x.url || '').endsWith('/page')).id)`);
  const pop = await t.page(b, `chrome-extension://${b.extensionId}/popup/popup.html`, { width: 320, height: 600, dpr: 2 });
  const scheme = async (value) => {
    await pop.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  };
  const settle = () => sleep(350); // let switch/segment colour transitions finish before a screenshot
  await scheme('light'); // do not inherit the OS theme
  await sleep(300);
  const st = () => t.settings(b).then((v) => v.settings);
  const rectOf = (sel) => pop.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`);
  const clickSel = async (sel) => { const r = await rectOf(sel); await pop.mouse.click(r.x, r.y); };
  const key = async (k, code, vk) => {
    await pop.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
    await pop.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  };

  const dom = await pop.eval(`({
    coats: document.querySelectorAll('input[name=coat]').length,
    coatLabels: [...document.querySelectorAll('input[name=coat]')].map((i) => i.getAttribute('aria-label')),
    sizes: [...document.querySelectorAll('input[name=size]')].map((i) => i.value),
    qualities: [...document.querySelectorAll('input[name=quality]')].map((i) => i.value),
    hero: (() => { const r = document.getElementById('hero').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })(),
    tip: document.getElementById('tip').textContent.replace(/\\s+/g, ' ').trim(),
    tipLines: (() => { const e = document.getElementById('tip'); const lh = parseFloat(getComputedStyle(e).lineHeight) || (parseFloat(getComputedStyle(e).fontSize) * 1.2); const pad = parseFloat(getComputedStyle(e).paddingTop) + parseFloat(getComputedStyle(e).paddingBottom); return Math.round((e.clientHeight - pad) / lh); })(),
    tipClipped: (() => { const e = document.getElementById('tip'); return e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1; })(),
    status: document.getElementById('status-text').textContent,
    hideDisabled: document.getElementById('hide').disabled,
    hideNote: document.getElementById('hide-note').textContent,
    rows: Object.fromEntries(['sound', 'roam', 'pagewalk', 'effects'].map((id) => { const r = document.getElementById(id) && document.getElementById(id).closest('.row'); return [id, r ? r.textContent.replace(/\\s+/g, ' ').trim() : null]; })),
    // [M4] v1 hid these three switches; version 2 shows them: a laid-out, unhidden row with a visible switch
    shown: Object.fromEntries(['sound', 'roam', 'pagewalk', 'effects'].map((id) => { const i = document.getElementById(id), r = i && i.closest('.row'), tr = i && i.parentElement.querySelector('.track');
      const ok = (e) => !!e && !e.closest('[hidden]') && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().height > 8;
      return [id, ok(r) && ok(tr)]; })),
    body: document.body.textContent,
    // [roam] the "Walk all over the page" switch: right after "Roam freely", ON by default, described by its sub-note
    pagewalk: (() => { const i = document.getElementById('pagewalk'), r = i && i.closest('.row'), roam = document.getElementById('roam'), rr = roam && roam.closest('.row');
      return i ? { checked: i.checked, role: i.getAttribute('role'), described: i.getAttribute('aria-describedby'), note: (document.getElementById('pagewalk-note') || {}).textContent || null,
        afterRoam: !!(rr && r && rr.nextElementSibling === r), label: r ? (r.querySelector('.row-label') || {}).textContent || null : null } : null; })(),
    unlabelled: [...document.querySelectorAll('input')].filter((i) => !(i.labels && i.labels.length) && !i.getAttribute('aria-label') && !i.getAttribute('aria-labelledby')).map((i) => i.id || i.name),
    height: Math.ceil(document.documentElement.getBoundingClientRect().height),
    width: Math.ceil(document.documentElement.getBoundingClientRect().width),
  })`);
  t.note('dom', dom);
  t.check(await pop.eval("document.querySelector('section.coats').hidden && document.querySelector('section.coats').getBoundingClientRect().height === 0"), 'one kitten: the coat picker is hidden');
  t.check(dom.sizes.join() === 'small,medium,large' && dom.qualities.join() === 'auto,high,low', 'size S/M/L and quality Auto/High/Low controls');
  t.check(dom.hero[0] === 320 && dom.hero[1] >= 140 && dom.hero[1] <= 160, '#hero card ~320×150', dom.hero);
  t.check(dom.shown.sound && dom.shown.roam && dom.shown.effects, 'M4: the Sound, Roam freely and Cute effects switches are visible (v1 hid them)', dom.shown);
  // [roam] ROAM-DESIGN 3.1: the new switch row (title, sub-note, a11y, placement, ON by default from onInstalled defaults)
  t.check(!!dom.pagewalk && dom.shown.pagewalk, '[roam] the "Walk all over the page" switch is visible', { pagewalk: dom.pagewalk, shown: dom.shown.pagewalk });
  t.check(dom.pagewalk.label === 'Walk all over the page' && dom.pagewalk.note === 'Explores the page; click it to call it home', '[roam] pagewalk title + sub-note copy', dom.pagewalk);
  t.check(dom.pagewalk.role === 'switch' && dom.pagewalk.described === 'pagewalk-note' && dom.pagewalk.afterRoam, '[roam] pagewalk is a switch described by its note, in the row after "Roam freely"', dom.pagewalk);
  t.check(dom.pagewalk.checked === true && (await st()).pageWalk === true, '[roam] pageWalk is ON by default (stored default + switch checked)', { checked: dom.pagewalk.checked, stored: (await st()).pageWalk });
  // M3 copy (brief §1.7, APP-MAIN): "Mochi is off", switch sub-notes, tip with "drag to carry" behind a constant (lead flips
  // it at INTEG once drag-carry-land passes). Until APP-MAIN publishes it the M2 copy is checked and, in full mode, the
  // scenario ends `pending` (needs unmet: popup M3 copy); shell mode stays the M2 regression check.
  const m3 = dom.status === 'Kitty is off';
  t.note('m3Copy', m3);
  if (m3) {
    t.check(/^Stroke the head to pet · click for a little walk · rest the pointer for a trick( · drag to carry)?( · (Alt\+Shift\+K|⌥⇧K))?$/.test(dom.tip), 'M3 tip line (pet · walk · trick [· drag to carry] [· Alt+Shift+K or ⌥⇧K])', dom.tip);
    t.note('dragToCarryInTip', /drag to carry/.test(dom.tip));
    t.check(/Mews when clicked, purrs when petted/.test(dom.rows.sound || ''), 'Sound sub-note "Mews when clicked, purrs when petted"', dom.rows.sound);
    t.check(/Strolls and naps along the bottom/.test(dom.rows.roam || ''), 'Roam sub-note "Strolls and naps along the bottom"', dom.rows.roam);
    t.check(/Hearts when purring, z.s when asleep/.test(dom.rows.effects || ''), 'Cute effects sub-note "Hearts when purring, z\'s when asleep"', dom.rows.effects);
    t.check(!/meow/i.test(dom.body), 'no "meow" anywhere in the popup');
    t.check(!/napping/i.test(dom.body), 'no "napping" anywhere in the popup (clashes with real sleep)');
  } else {
    t.check(/Stroke the head to pet · click for a little walk · rest the pointer for a trick/.test(dom.tip) && !/meow|carry/i.test(dom.tip), 'tip line present (M2: click walk + hover trick, no meow, no carry until it ships)', dom.tip);
    t.check(dom.status === 'Kitty is napping', 'status "Kitty is napping" while off (M2 copy)', dom.status);
  }
  t.check(dom.tipLines >= 1 && dom.tipLines <= 2 && !dom.tipClipped, 'tip fits on <= 2 lines without clipping', { lines: dom.tipLines, clipped: dom.tipClipped });
  t.check(dom.hideDisabled && dom.hideNote.length > 0, 'hide row disabled with an explanation on a non-web page', dom.hideNote);
  t.check(dom.unlabelled.length === 0, 'every input has an accessible label', dom.unlabelled);
  t.check(dom.width === 320 && dom.height <= 600, 'popup is 320 px wide and fits Chrome\'s 600 px popup height', { width: dom.width, height: dom.height });
  await settle();
  await t.shot(pop, 'light-off');

  await clickSel('.switch-big');
  await t.until(async () => (await st()).enabled === true, { timeout: 1500, what: 'enabled:true after clicking the big switch' });
  await t.until(async () => (await pop.eval('document.getElementById("status-text").textContent')) === 'Kitty is here', { timeout: 1500, what: 'status "Kitty is here"' });
  await clickSel('input[name=size][value=large] + span');
  await t.until(async () => (await st()).size === 'large', { timeout: 1500, what: 'size large saved' });
  await clickSel('#sound');
  await t.until(async () => (await st()).sound === false, { timeout: 1500, what: 'sound off saved' });
  await clickSel('#roam');
  await t.until(async () => (await st()).roam === false, { timeout: 1500, what: 'roam off saved' });
  await clickSel('#pagewalk');
  await t.until(async () => (await st()).pageWalk === false, { timeout: 1500, what: '[roam] pageWalk off saved' });
  t.check((await st()).roam === false, '[roam] the pagewalk switch leaves "Roam freely" alone (independent keys)');
  await clickSel('#effects');
  await t.until(async () => (await st()).effects === false, { timeout: 1500, what: 'effects off saved' });
  await clickSel('#advanced summary');
  await clickSel('input[name=quality][value=low] + span');
  await t.until(async () => (await st()).quality === 'low', { timeout: 1500, what: 'quality low saved' });
  // name: select all, type, debounce-save
  await pop.eval('(() => { const n = document.getElementById("name"); n.focus(); n.select(); return true; })()');
  await pop.send('Input.insertText', { text: 'Bean' });
  await t.until(async () => (await st()).name === 'Bean', { timeout: 2000, what: 'name Bean saved while typing' });
  await key('Enter', 'Enter', 13);
  await t.until(async () => (await pop.eval('document.getElementById("status-text").textContent')) === 'Bean is here', { timeout: 1500, what: 'status uses the new name' });
  // keyboard: arrow keys move within the size radio group
  await pop.eval('document.querySelector("input[name=size]:checked").focus()');
  await key('ArrowLeft', 'ArrowLeft', 37);
  await t.until(async () => (await st()).size === 'medium', { timeout: 1500, what: 'ArrowLeft in the size group selects medium' });
  const focusVisible = await pop.eval('document.activeElement.matches(":focus-visible")');
  t.check(focusVisible, 'keyboard focus is :focus-visible (ring shown)');
  await settle();
  await t.shot(pop, 'light-edited');

  // changes made elsewhere show up live
  await t.save(b, { coat: 'calico', enabled: false, size: 'small' });
  await t.until(async () => pop.eval(`!document.getElementById('enabled').checked
    && document.querySelector('input[name=size][value=small]').checked && document.getElementById('status-text').textContent === ${JSON.stringify(m3 ? 'Bean is off' : 'Bean is napping')}`), { timeout: 2000, what: 'popup reflects external storage changes' });
  t.check(true, 'popup reflects changes made elsewhere (enabled, size, status)');
  await t.save(b, { pageWalk: true });
  await t.until(async () => pop.eval("document.getElementById('pagewalk').checked === true"), { timeout: 2000, what: '[roam] popup reflects an external pageWalk:true' });
  await t.save(b, { pageWalk: false });
  await t.until(async () => pop.eval("document.getElementById('pagewalk').checked === false"), { timeout: 2000, what: '[roam] popup reflects an external pageWalk:false' });

  // hide-on-site row against a real tab (?tab=<id> stands in for "the tab the popup was opened over")
  await pop.goto(`chrome-extension://${b.extensionId}/popup/popup.html?tab=${tabId}`);
  await sleep(250);
  const hideLabel = await pop.eval('document.getElementById("hide-row").textContent.replace(/\\s+/g, " ").trim()');
  t.check(/Hide on 127\.0\.0\.1/.test(hideLabel) && !(await pop.eval('document.getElementById("hide").disabled')), 'hide row names the page host and is enabled', hideLabel);
  await clickSel('#hide');
  await t.until(async () => JSON.stringify((await st()).hiddenSites) === '["127.0.0.1"]', { timeout: 1500, what: 'hiddenSites ["127.0.0.1"]' });
  await clickSel('#hide');
  await t.until(async () => (await st()).hiddenSites.length === 0, { timeout: 1500, what: 'hiddenSites cleared again' });
  await scheme('dark');
  await t.save(b, { enabled: true });
  await clickSel('#hide');
  await t.until(async () => (await pop.eval('document.getElementById("status-text").textContent')) === 'Bean is away from this site', { timeout: 1500, what: 'status "away from this site" while on and hidden here' });
  await settle();
  await t.shot(pop, 'dark-hidden-here');
  await clickSel('#hide');
  await t.until(async () => (await pop.eval('document.getElementById("status-text").textContent')) === 'Bean is here', { timeout: 1500, what: 'status back to "is here"' });
  await settle();
  await t.shot(pop, 'dark-on');
  await scheme('light');
  await settle();
  await t.shot(pop, 'light-on');
  // [M4 §1.7] "<name> is asleep here": the page's kitten answers mochi:ping with behaviour 'asleep' (full mode: real App)
  if (MODE === 'full') {
    await t.mounted(web, 8000);
    // the un-hide above remounts the kitten (the old one walks off first): wait for the new one, settled at home
    await t.until(async () => t.ext(web, '!!(MochiKitten.debug && MochiKitten.App.current && MochiKitten.debug.brain.behaviour === "home" && !MochiKitten.debug.anim.busy)'), { timeout: 12000, what: 'the remounted kitten is home' });
    const can = await t.ext(web, 'typeof MochiKitten.debug === "object" && !!MochiKitten.debug && typeof MochiKitten.App.current.status === "function" && MochiKitten.debug.anim.supports("sleep")');
    if (!can) t.pending('needs unmet: handle.status() / sleep kind (asleep-here line)');
    const slept = await t.ext(web, `(() => { const D = MochiKitten.debug; D.clock.manual(true); D.brain.request('quiet', { t: 45, far: 10 }); D.brain.request('sleep');
      for (let i = 0; i < 60 * 45 && D.brain.label !== 'sleep'; i++) D.clock.step(1 / 60, { render: 'none' }); D.clock.step(1, { render: 'none' }); return D.brain.label; })()`, { timeout: 60000 });
    t.check(slept === 'sleep', 'the page kitten is asleep (debug sleep request)', slept);
    const pong = await b.extEval(`chrome.tabs.sendMessage(${tabId}, { type: 'mochi:ping' }, { frameId: 0 })`);
    t.check(pong && pong.behaviour === 'asleep' && pong.asleep === true, 'mochi:ping answers behaviour "asleep"', pong);
    await t.until(async () => (await pop.eval('document.getElementById("status-text").textContent')) === 'Bean is asleep here', { timeout: 2500, what: 'status "Bean is asleep here"' });
    await settle();
    await t.shot(pop, 'light-asleep-here');
    await t.ext(web, `(() => { const D = MochiKitten.debug; D.brain.request('wake', { mode: 'full' }); for (let i = 0; i < 60 * 12 && D.brain.behaviour !== 'home'; i++) D.clock.step(1 / 60, { render: 'none' }); return D.brain.behaviour; })()`, { timeout: 60000 });
    await t.until(async () => (await pop.eval('document.getElementById("status-text").textContent')) === 'Bean is here', { timeout: 2500, what: 'status back to "Bean is here" after waking' });
    const pong2 = await b.extEval(`chrome.tabs.sendMessage(${tabId}, { type: 'mochi:ping' }, { frameId: 0 })`);
    t.check(pong2 && pong2.behaviour !== 'asleep' && pong2.asleep === false, 'awake: mochi:ping behaviour is not "asleep"', pong2);
  }
  await web.close();
  if (!m3 && MODE === 'full') t.pending('needs unmet: popup M3 copy ("Mochi is off", switch sub-notes; APP-MAIN) — the M2 popup checks passed');
});

scenario('strict-csp', 'Strict-CSP page renders the kitten (non-transparent pixels where the canvas is)', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/strict');
  await t.mounted(p, 6000);
  await sleep(400);
  const info = await settled(t, p);
  t.note('canvas', info && info.canvas);
  const vw = VIEW.width;
  const vh = VIEW.height;
  const c = info.canvas;
  const clip = { x: Math.max(0, c.x), y: Math.max(0, c.y), width: Math.min(vw, c.x + c.width) - Math.max(0, c.x), height: Math.min(vh, c.y + c.height) - Math.max(0, c.y) };
  const buf = await t.shot(p, 'canvas', { clip });
  const cov = coverage(decodePng(buf));
  t.note('coverage', +cov.toFixed(4));
  t.check(cov >= 0.02, `kitten pixels cover ${(cov * 100).toFixed(1)}% of the canvas box (≥ 2%)`);
  const csp = p.console.filter((m) => /Content Security Policy|Refused to/i.test(m.text));
  t.check(csp.length === 0, 'no CSP violations', csp.slice(0, 3));
  const styled = await p.eval('document.querySelector("mochi-kitten").getAttribute("style")');
  t.note('hostStyleAttr', styled);
  await t.shot(p);
});

scenario('hide-on-site', 'Hide on this site: kitten leaves that host only, returns when un-hidden', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const a = await t.page(b, '/page');
  const other = await t.page(b, `${t.run.server.url.replace('127.0.0.1', 'localhost')}/page`);
  await t.mounted(a);
  await t.mounted(other);
  const t0 = Date.now();
  await t.save(b, { hiddenSites: ['127.0.0.1'] });
  await t.until(async () => (await t.hosts(a)) === 0, { timeout: 4000, what: 'host removed on the hidden site' });
  t.note('leaveMs', Date.now() - t0);
  t.check((await t.boot(a)).state === 'idle', 'boot idle on the hidden site');
  t.check((await t.hosts(other)) === 1, 'kitten stays on other sites (localhost)');
  await t.shot(a, 'hidden');
  await t.save(b, { hiddenSites: [] });
  await t.until(async () => (await t.hosts(a)) === 1, { timeout: 4000, what: 'kitten back after un-hiding' });
  t.check((await t.boot(a)).injections === 1, 'came back without re-injecting heavy scripts');
  await t.mounted(a);
  await t.shot(a, 'back');
});

scenario('disable-unmounts', 'Disabling unmounts and removes the host within 4 s', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/page');
  await t.mounted(p);
  if (MODE === 'full') await sleep(1500);
  const t0 = Date.now();
  await t.save(b, { enabled: false });
  await t.until(async () => (await t.hosts(p)) === 0, { timeout: 4000, what: 'host removed within 4 s' });
  const ms = Date.now() - t0;
  t.note('unmountMs', ms);
  await t.until(async () => (await t.boot(p)).state === 'idle', { timeout: 3000, what: 'boot idle' });
  t.check(await t.ext(p, 'MochiKitten.App.current === null'), 'MK.App.current is null after unmount');
  const title = await t.until(async () => { const x = await b.extEval('chrome.action.getTitle({})'); return /napping/.test(x) && x; }, { timeout: 2000, what: 'toolbar napping' });
  t.note('title', title.value);
  await t.shot(p);
});

scenario('pre-existing-tabs', 'Tabs opened before install get the kitten (onInstalled injects boot)', ALWAYS, async (t) => {
  const b = await t.browser({ extension: false });
  const p = await t.page(b, '/page');
  const p2 = await t.page(b, '/strict');
  await b.loadExtension(t.run.extDir);
  await t.ready(b);
  await t.save(b, { enabled: true });
  await t.mounted(p, 8000);
  await t.mounted(p2, 8000);
  t.check((await t.hosts(p)) === 1 && (await t.hosts(p2)) === 1, 'exactly one kitten in each pre-existing tab');
  await t.shot(p);
});

// Note: in this CDP-driven Chrome for Testing, chrome.runtime.reload() unloads an extension that was loaded with
// Extensions.loadUnpacked and never brings it back (verified with a minimal extension too), so reload/update is
// exercised by loading the same folder again — exactly what "update" means for an unpacked extension.
scenario('reload-extension', 'Extension reload/update twice: still exactly one working kitten', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/page');
  await t.mounted(p);
  let worlds = 1;
  for (const how of ['reload #1', 'reload #2']) {
    await t.reloadExtension(b);
    await t.until(() => t.extWorlds(p).length > worlds, { timeout: 8000, what: `a new content-script world after ${how}` });
    worlds = t.extWorlds(p).length;
    await t.mounted(p, 8000);
    const fresh = await t.boot(p);
    t.check(fresh.state === 'mounted' && fresh.injections === 1, `${how}: new boot mounted after re-injecting heavy scripts once`, fresh);
    const old = await t.ext(p, 'MochiKitten.boot ? MochiKitten.boot.retired : "no boot"', { world: 'oldest' });
    t.check(old === 'takeover' || old === 'orphaned', `${how}: the orphaned instance retired`, old);
    // exactly one host, and it stays that way
    for (let i = 0; i < 8; i++) {
      t.check((await t.hosts(p)) === 1, `${how}: exactly one <mochi-kitten> (sample ${i + 1}/8)`);
      await sleep(150);
    }
  }
  t.note('worlds', worlds);
  await t.shot(p, 'after-reloads');
  // the surviving instance is the one in charge
  await t.save(b, { enabled: false });
  await t.until(async () => (await t.hosts(p)) === 0, { timeout: 4000, what: 'host removed by the new instance after disabling' });
  await t.save(b, { enabled: true });
  await t.mounted(p);
  t.check((await t.hosts(p)) === 1 && (await t.boot(p)).injections === 1, 'toggle after reload: one kitten, still one injection in this lifetime');
});

scenario('background-tab', 'A tab opened in the background waits: no heavy scripts or WebGL until it is shown', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const front = await t.page(b, '/strict');
  const bg = await t.backgroundTab(b, '/page');
  await t.until(async () => (await bg.eval('document.readyState')) === 'complete', { timeout: 5000, what: 'background tab loaded' });
  t.check((await bg.eval('document.visibilityState')) === 'hidden', 'the tab really is hidden');
  const boot = await t.until(() => bg.eval('globalThis.MochiKitten && MochiKitten.boot ? ({ ...MochiKitten.boot }) : null', 'extension'), { timeout: 5000, what: 'boot ran in the hidden tab' });
  await sleep(1500);
  const waiting = await bg.eval('({ ...MochiKitten.boot, app: typeof MochiKitten.App, hosts: document.querySelectorAll("mochi-kitten").length })', 'extension');
  t.note('whileHidden', waiting);
  t.check(boot.value && waiting.injections === 0 && waiting.app === 'undefined' && waiting.hosts === 0, 'hidden tab: no heavy injection, no MK.App, no host', waiting);
  const t0 = Date.now();
  await bg.activate();
  const shown = await t.until(async () => {
    const st = await bg.eval('({ ...MochiKitten.boot })', 'extension');
    return st.state === 'mounted' || st.state === 'error' ? st : null;
  }, { timeout: 5000, what: 'boot reacts once the tab is shown' });
  if (shown.value.state === 'error') {
    if (MODE === 'full' && /MK\.App|engine/.test(shown.value.error || '')) {
      t.run.appMissing = shown.value.error;
      t.pending(`MK.App not available yet (${shown.value.error})`);
    }
    throw new Error(`boot error after showing the tab: ${shown.value.error}`);
  }
  await t.until(async () => (await bg.eval('document.querySelectorAll("mochi-kitten").length')) === 1, { timeout: 3000, what: 'kitten mounts once the tab is shown' });
  t.note('mountAfterShowMs', Date.now() - t0);
  t.check(shown.value.injections === 1, 'heavy scripts injected only after the tab was shown');
  // hide it again (bring the other tab forward), then turn Mochi off: no leave animation in a hidden tab
  await front.send('Page.bringToFront');
  await b.conn.send('Target.activateTarget', { targetId: front.targetId });
  await sleep(300);
  const vis = await bg.eval('document.visibilityState');
  t.note('visibilityAfterSwitch', vis);
  if (vis === 'hidden') {
    const t1 = Date.now();
    await t.save(b, { enabled: false });
    await t.until(async () => (await bg.eval('document.querySelectorAll("mochi-kitten").length')) === 0, { timeout: 2000, what: 'hidden tab: host removed when turned off' });
    t.note('hiddenUnmountMs', Date.now() - t1);
    t.check(Date.now() - t1 < 1500, 'removed without waiting for a leave animation');
  }
  await t.shot(front);
});

scenario('extension-removed', 'Extension removed (orphaned, no successor): the kitten leaves on its own, no errors', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/page');
  await t.mounted(p);
  if (MODE === 'full') await sleep(1500);
  const t0 = Date.now();
  await b.conn.send('Extensions.uninstall', { id: b.extensionId });
  await t.until(async () => (await t.hosts(p)) === 0, { timeout: 7000, what: 'orphaned kitten leaves (host removed)' });
  t.note('leaveMs', Date.now() - t0);
  const old = await t.ext(p, '({ ...MochiKitten.boot })');
  t.check(old.retired === 'orphaned' && old.state === 'idle', 'the orphaned boot retired itself', old);
  t.check(await t.ext(p, 'MochiKitten.App.current === null'), 'its App was unmounted (GL/listeners freed)');
  await t.shot(p);
});

scenario('click-through', 'Page clicks pass through the empty parts of the canvas box', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/page');
  await t.mounted(p);
  const info = await settled(t, p);
  const c = info.canvas;
  const candidates = [];
  for (const fy of [0.06, 0.2, 0.35]) for (const fx of [0.04, 0.96, 0.12, 0.88]) candidates.push([Math.round(c.x + c.width * fx), Math.round(c.y + c.height * fy)]);
  let pt = null;
  for (const [x, y] of candidates) {
    if (x <= 2 || x >= VIEW.width - 2 || y <= 2 || y >= VIEW.height - 2) continue;
    // with the real renderer, make sure the point is really empty (posed bone capsules), not a raised tail
    const hit = await t.ext(p, `(() => { const v = MochiKitten.debug && MochiKitten.debug.view; return v && v.hitTest ? v.hitTest(${x - c.x}, ${y - c.y}) : null; })()`);
    if (!hit) { pt = [x, y]; break; }
  }
  t.check(!!pt, 'an empty point inside the canvas box is on screen', c);
  const before = await p.eval('window.__stripClicks.length');
  const elAt = await p.eval(`document.elementFromPoint(${pt[0]}, ${pt[1]}).id`);
  t.check(elAt === 'strip', 'elementFromPoint inside the empty canvas area is the page element', elAt);
  await p.mouse.move(pt[0], pt[1], { steps: 4 });
  await sleep(120);
  await p.mouse.click(pt[0], pt[1]);
  await sleep(150);
  t.check((await p.eval('window.__stripClicks.length')) === before + 1, 'the page received the click through the canvas box');
  // over the kitten itself the canvas takes the pointer (page element does not get the click)
  const k = (await t.info(p)).body;
  await p.mouse.move(k.x, k.y, { steps: 6, delay: 16 });
  await sleep(150);
  const n1 = await p.eval('window.__stripClicks.length');
  await p.mouse.click(k.x, k.y);
  await sleep(200);
  t.check((await p.eval('window.__stripClicks.length')) === n1, 'a click on the kitten is not delivered to the page element below');
  await p.mouse.move(pt[0], pt[1], { steps: 6, delay: 16 });
  await sleep(150);
  await p.mouse.click(pt[0], pt[1]);
  await sleep(150);
  t.check((await p.eval('window.__stripClicks.length')) === n1 + 1, 'after leaving the kitten, empty areas pass clicks through again');
  await t.shot(p);
});

scenario('frames-and-documents', 'Only the top frame of HTML documents boots (iframes, SVG, XML, text skipped)', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/frame');
  await t.until(async () => ['mounted', 'error'].includes((await t.boot(p)).state), { timeout: 5000, what: 'top-frame boot settles' });
  const name = b.extensionName;
  const frameWorlds = [...p.contexts.values()].filter((c) => c.auxData && c.auxData.type === 'isolated' && c.name === name && c.auxData.frameId !== p.mainFrameId);
  t.check(frameWorlds.length === 0, 'content script not injected into child frames');
  t.check((await p.eval('document.querySelector("iframe").contentDocument.querySelectorAll("mochi-kitten").length')) === 0, 'no kitten inside the iframe');
  for (const route of ['/svg', '/xml', '/text']) {
    const d = await t.page(b, route);
    await sleep(1200);
    const ran = await t.ext(d, 'typeof MochiKitten.settings === "object"', { timeout: 1500 }).catch(() => false);
    const booted = await t.ext(d, 'typeof MochiKitten.boot !== "undefined"', { timeout: 1500 }).catch(() => false);
    const hosts = await d.eval('document.querySelectorAll("mochi-kitten").length').catch(() => -1);
    t.note(route, { contentScriptRan: ran, booted, hosts });
    t.check(!booted && hosts === 0, `${route}: boot skipped, no host`, { ran, booted, hosts });
  }
  await t.mounted(p); // needs the kitten itself (pending in full mode while MK.App is a placeholder)
  t.check((await t.hosts(p)) === 1, 'top frame has exactly one kitten');
  await t.shot(p);
});

scenario('double-injection', 'Injecting the boot script again (even twice at once) leaves exactly one kitten', ALWAYS, async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/page');
  await t.mounted(p);
  const tabId = await b.extEval(`chrome.tabs.query({}).then((ts) => ts.find((x) => (x.url || '').endsWith('/page')).id)`);
  const inject = `chrome.scripting.executeScript({ target: { tabId: ${tabId} }, files: ['shared/settings.js', 'content/boot.js'] }).then(() => true)`;
  await b.extEval(inject);
  await t.mounted(p);
  await sleep(600);
  t.check((await t.hosts(p)) === 1, 'one kitten after a second injection');
  await b.extEval(`Promise.all([${inject}, ${inject}]).then(() => true)`);
  await sleep(300);
  await t.mounted(p);
  for (let i = 0; i < 6; i++) {
    t.check((await t.hosts(p)) === 1, `one kitten after two concurrent injections (sample ${i + 1}/6)`);
    await sleep(150);
  }
  t.check((await t.boot(p)).state === 'mounted', 'the newest boot owns the kitten');
  await t.save(b, { enabled: false });
  await t.until(async () => (await t.hosts(p)) === 0, { timeout: 4000, what: 'host removed after disabling' });
  await sleep(500);
  t.check((await t.hosts(p)) === 0, 'no stale instance re-mounts');
});

scenario('command-toggle', 'Alt+Shift+K equivalent (toggle-mochi command handler) turns the kitten on and off', ALWAYS, async (t) => {
  const b = await t.browser();
  const cmds = await b.extEval('chrome.commands.getAll()');
  const cmd = cmds.find((c) => c.name === 'toggle-mochi');
  t.note('command', cmd);
  t.check(cmd && cmd.shortcut, 'toggle-mochi command has a default shortcut', cmd);
  const p = await t.page(b, '/page');
  const title = () => b.extEval('chrome.action.getTitle({})');
  await b.extEval('MochiKitten.background.onCommand("toggle-mochi")');
  await t.until(async () => (await t.settings(b)).settings.enabled === true, { timeout: 2000, what: 'enabled after the command' });
  await t.until(async () => /is here/.test(await title()), { timeout: 2000, what: 'toolbar "is here" after the command' });
  await b.extEval('MochiKitten.background.onCommand("toggle-mochi")');
  await t.until(async () => (await t.settings(b)).settings.enabled === false, { timeout: 2000, what: 'disabled after the second command' });
  await t.until(async () => /napping/.test(await title()), { timeout: 2000, what: 'toolbar "napping" after the second command' });
  t.check(true, 'command flips settings.enabled both ways and the toolbar follows');
  await b.extEval('MochiKitten.background.onCommand("toggle-mochi")');
  await t.mounted(p, 4000); // the kitten itself (pending in full mode while MK.App is a placeholder)
  await t.shot(p, 'on');
  await b.extEval('MochiKitten.background.onCommand("toggle-mochi")');
  await t.until(async () => (await t.hosts(p)) === 0, { timeout: 4000, what: 'host removed after toggling off' });
});

scenario('position-saved', 'onPositionChange is saved (debounced) and restored on the next mount', ['shell'], async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true });
  const p = await t.page(b, '/page');
  await t.mounted(p);
  await t.ext(p, 'MochiKitten.debug.request("moveTo", { x: 0.31 }).then(() => MochiKitten.debug.request("moveTo", { x: 0.3 }))');
  const saved = await t.until(async () => { const s = await t.settings(b); return s.kittenPos && Math.abs(s.kittenPos.x - 0.3) < 1e-6 && s.kittenPos; }, { timeout: 2500, what: 'kittenPos saved' });
  t.note('saved', saved.value);
  await p.reload();
  await t.mounted(p);
  const info = await t.info(p);
  const centre = info.canvas.x + info.canvas.width / 2;
  t.check(Math.abs(centre - 0.3 * VIEW.width) <= 2, 'next mount receives the saved position', { centre, expected: 0.3 * VIEW.width });
});

// --- interaction scenarios (full mode only; they need the real kitten)

async function stateRecorder(t, p) {
  await p.eval(`(() => {
    window.__mkStates = [];
    const h = document.querySelector('mochi-kitten');
    const push = () => { const s = h.getAttribute('data-state'); if (s && window.__mkStates[window.__mkStates.length - 1] !== s) window.__mkStates.push(s); };
    push();
    new MutationObserver(push).observe(h, { attributes: true, attributeFilter: ['data-state'] });
    return true;
  })()`);
  return {
    states: () => p.eval('window.__mkStates.slice()'),
    async waitFor(re, timeout, what) {
      return t.until(async () => {
        const s = await p.eval('window.__mkStates.slice()');
        const i = await t.info(p).catch(() => null);
        return s.some((x) => re.test(x)) || (i && re.test(i.state)) ? s : null;
      }, { timeout, interval: 60, what });
    },
  };
}
async function kittenReady(t, p) {
  await t.mounted(p, 6000);
  if (!(await t.ext(p, 'typeof MochiKitten.debug === "object" && MochiKitten.debug !== null'))) t.pending('MK.debug test hook missing');
  if (MODE === 'shell') await sleep(400);
  return settled(t, p); // arrival walk finished, kitten sitting still on screen
}

// Motion M3 (APP-E2E): the three M1-pending scenarios are un-pended; their bodies live in tools/app-e2e-m3.mjs (manual
// clock, needs-guarded: pending while sound / carry / pet are not built, brief §4).
let M3 = null;   // set by registerM3() below; the bodies run after registration
scenario('click-meow', 'Click on the kitten → wander ≤ 0.4 s + one mew/meow at the mouth event (sound off: mouth only)', ['full'], (t) => M3.clickMeow(t));

scenario('drag-carry-land', 'Drag → carried → fall/land → sit, scruff follows, drop position saved, one thump', ['full'], (t) => M3.dragCarryLand(t));

scenario('pet-purr', 'Stroking the head (no button) → purr, hearts, purr sound; leaves purr 0.8-1.4 s after', ['full'], (t) => M3.petPurr(t));

// ------------------------------------------------------------------ Motion M1 (click → wander, hover → action)

/** Main-world recorder: data-state history with page-clock timestamps, and the time of the last pointermove. */
async function motionRecorder(t, p) {
  await p.eval(`(() => {
    window.__mkLog = []; window.__mkLastMove = performance.now();
    const h = document.querySelector('mochi-kitten');
    const push = () => { const s = h.getAttribute('data-state'); const L = window.__mkLog; if (s && (!L.length || L[L.length - 1][0] !== s)) L.push([s, performance.now()]); };
    push();
    new MutationObserver(push).observe(h, { attributes: true, attributeFilter: ['data-state'] });
    addEventListener('pointermove', () => { window.__mkLastMove = performance.now(); }, true);
    return true;
  })()`);
  return {
    log: () => p.eval('window.__mkLog.slice()'),
    lastMove: () => p.eval('window.__mkLastMove'),
    now: () => p.eval('performance.now()'),
  };
}
const isHover = (s) => /^hover-/.test(s);
/** Point the mouse at the kitten's body (fresh info), arriving in `steps` small moves; returns the point. */
async function onKitten(t, p, steps = 8) {
  const k = (await t.info(p)).body;
  await p.mouse.move(k.x, k.y, { steps, delay: 16 });
  return k;
}
/** Wait until the kitten is back to plain 'home' (no action, no wander). */
async function homeAgain(t, p, timeout, what) {
  return t.until(async () => { const i = await t.info(p); return i && i.behaviour === 'home' && !i.hover.action && !i.wander.active && !i.settling && !i.anim.busy ? i : null; }, { timeout, interval: 100, what });
}
const CALM_KINDS = ['headTilt', 'slowBlink', 'knead', 'groom', 'pawLifts'];

scenario('hover-action', 'Hover (no button) → a playful action after the dwell; next hover → a different one; click wins', ['full'], async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true, roam: false });
  const p = await t.page(b, '/page');
  const info = await kittenReady(t, p);
  await t.ext(p, 'MochiKitten.debug.seed(7)');
  const allowed = await t.ext(p, 'MochiKitten.debug.brain.actions()');
  t.note('actions', allowed);
  if (allowed.length < 2) t.pending('the animator exposes < 2 hover actions');
  const rec = await motionRecorder(t, p);
  const strip0 = await p.eval('window.__stripClicks.length');
  const away = { x: Math.round(info.body.x), y: Math.max(20, Math.round(info.canvas.y - 120)) };
  await p.mouse.move(away.x, away.y);
  // A. rest on the kitten → one action after the dwell
  await onKitten(t, p);
  const r1 = await t.until(async () => (await rec.log()).find((x) => isHover(x[0])) || null, { timeout: 3000, interval: 50, what: 'a hover-* state after resting on the kitten' });
  const dwellMs = r1.value[1] - (await rec.lastMove());
  t.note('dwellMs', Math.round(dwellMs));
  t.check(dwellMs >= 400, `the action started ${Math.round(dwellMs)} ms after the last pointer move (dwell ≥ 0.40 s)`);
  t.check(dwellMs <= 1500, `… and promptly (${Math.round(dwellMs)} ms ≤ 1500 ms on this loaded machine; strict 0.70 s in app-unit)`);
  const a1 = r1.value[0].slice(6);
  t.check(allowed.includes(a1), `first action "${a1}" is a supported hover kind`, allowed);
  if (allowed.includes('dance')) t.check(a1 === 'dance', 'the first hover after mount is the dance', a1);
  await sleep(500);
  await t.shot(p, 'hover-1');
  // [hover] the pointer keeps resting: the continuous hover loop goes on (2.1.1: ≤ 2 calm extras; lead decision 2)
  await sleep(9000);
  const afterRest = (await rec.log()).filter((x) => isHover(x[0]) && x[0] !== 'hover-beat' && x[1] > r1.value[1]);
  t.note('extras', afterRest.map((x) => x[0]));
  t.check(afterRest.length >= 1 && allowed.includes(afterRest[0][0].slice(6)), `still pointer: the loop goes on (${afterRest.length} more action(s) in 9 s)`, afterRest.map((x) => x[0]));
  t.check(afterRest.every((x, i) => x[0] !== (i ? afterRest[i - 1][0] : r1.value[0])), 'no action twice in a row', afterRest.map((x) => x[0]));
  let prev = (afterRest.length ? afterRest[afterRest.length - 1][0] : r1.value[0]).slice(6);
  // B. leave and come back (twice): each new hover → a different action than the one before
  const kinds = [a1];
  for (let k = 0; k < 2; k++) {
    await p.mouse.move(away.x, away.y, { steps: 6, delay: 16 });   // [hover] leave first: the loop ends after the running action
    await homeAgain(t, p, 7000, 'idle after leaving');
    await sleep(400);
    t.check((await t.info(p)).hover.over === false, 'pointer off the kitten → hover.over false');
    const tRet = await rec.now();
    await onKitten(t, p);
    const r = await t.until(async () => (await rec.log()).find((x) => isHover(x[0]) && x[1] > tRet) || null, { timeout: 3000, interval: 50, what: `hover action after return #${k + 1}` });
    const a = r.value[0].slice(6);
    t.check(a !== prev, `return #${k + 1}: "${a}" differs from the previous action "${prev}"`);
    kinds.push(a);
    prev = a;
    if (k === 0) await t.shot(p, 'hover-2');
  }
  t.note('kinds', kinds);
  t.check((await p.eval('window.__stripClicks.length')) === strip0, 'hovering delivered no click to the page');
  // C. a click during a hover action wins
  await p.mouse.move(away.x, away.y, { steps: 6, delay: 16 });   // [hover] leave first (the loop ends), then home
  await homeAgain(t, p, 7000, 'idle before the click-wins hover');
  await sleep(400);
  const tRet = await rec.now();
  await onKitten(t, p);
  const r4 = await t.until(async () => (await rec.log()).find((x) => isHover(x[0]) && x[1] > tRet) || null, { timeout: 3000, interval: 50, what: 'a hover action to interrupt' });
  await sleep(300);
  const k4 = await onKitten(t, p, 2);
  await sleep(120);
  await p.mouse.click(k4.x, k4.y);
  const w = await t.until(async () => (await rec.log()).find((x) => x[0] === 'wander' && x[1] > r4.value[1]) || null, { timeout: 1500, interval: 40, what: 'wander after a click during the hover action' });
  t.note('clickToWanderMs', Math.round(w.value[1] - r4.value[1] - 300));
  const between = (await rec.log()).filter((x) => x[1] > r4.value[1] && x[1] < w.value[1]);
  t.check(!between.some((x) => isHover(x[0])), 'no other hover action between the interrupted one and the wander', between);
  const last = await t.until(async () => { const i = await t.info(p); return i.hover.last && i.hover.last.kind === r4.value[0].slice(6) ? i.hover.last : null; }, { timeout: 2000, what: 'interrupted hover action reported' });
  t.check(last.value.result === 'interrupted', 'the hover action promise resolved "interrupted"', last.value);
  await sleep(1500);
  await t.shot(p, 'click-wins');
  await homeAgain(t, p, 18000, 'the wander after click-wins ended at home');
  t.check(t.problems().length === 0, 'no extension problems', t.problems());
});

scenario('click-wander', 'Click the kitten → ~10 s random walk that stays on screen, back to its exact spot, settles', ['full'], async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true, roam: false });
  const p = await t.page(b, '/page');
  const info = await kittenReady(t, p);
  await t.ext(p, 'MochiKitten.debug.seed(11)');
  const rec = await motionRecorder(t, p);
  const pos0 = (await t.settings(b)).kittenPos || null;
  const home = (await t.info(p)).home;
  const vw = await p.eval('document.documentElement.clientWidth');
  const ppc = info.canvas.height / 25;
  const x0 = info.canvas.x;
  const strip0 = await p.eval('window.__stripClicks.length');
  await t.shot(p, 'start');
  async function clickAndSample(seconds, label) {
    const k = await onKitten(t, p);
    await sleep(150); // below the 0.45 s dwell: an approach-and-click stays a click
    const tc = await rec.now();
    const t0 = Date.now();
    await p.mouse.click(k.x, k.y);
    const w = await t.until(async () => (await rec.log()).find((x) => x[0] === 'wander' && x[1] >= tc - 5) || null, { timeout: 1000, interval: 40, what: `${label}: data-state "wander" after the click` });
    const before = (await rec.log()).filter((x) => x[1] >= tc - 5 && x[1] < w.value[1]);
    t.check(!before.some((x) => isHover(x[0])), `${label}: no hover action before the wander`, before);
    const samples = [];
    let midShot = false;
    while (Date.now() - t0 < seconds * 1000) {
      const s = await t.ext(p, '(() => { const i = MochiKitten.App.current.info(); const e = MochiKitten.debug.animator.extents(); return { i, e }; })()');
      s.t = (Date.now() - t0) / 1000;
      samples.push(s);
      if (!midShot && s.t > 4.5) { midShot = true; if (label === 'run 1') await t.shot(p, 'mid'); }
      if (s.i.behaviour === 'home' && s.i.wander.last) break;
      await sleep(100);
    }
    return { samples, t0 };
  }
  // A + B + C: the first wander
  const { samples } = await clickAndSample(20, 'run 1');
  const last = samples[samples.length - 1].i;
  t.check(last.behaviour === 'home' && last.wander.last, 'the wander ended (back to home behaviour) within 20 s', { behaviour: last.behaviour, t: samples[samples.length - 1].t });
  const W = last.wander.last;
  t.note('wander', W);
  // M2: the kitten's page x (placement.pageX; the canvas follows a lazy camera and is clamped to the viewport)
  const kpx = (s) => (s.i.placement ? s.i.placement.pageX : s.i.canvas.x + s.i.canvas.width / 2);
  const maxDx = Math.max(...samples.map((s) => Math.abs(kpx(s) - kpx(samples[0]))));
  t.check(maxDx >= 15 * ppc, `the kitten walked away: max |Δx| ${maxDx.toFixed(0)} px ≥ 15 cm`, maxDx);
  const early = samples.filter((s) => s.t < 8);
  const walking = early.filter((s) => /^(walk|trot)$/.test(s.i.anim.state)).length / Math.max(1, early.length);
  t.note('walkingShare', +walking.toFixed(2));
  t.check(walking >= 0.4, `it walked (walk/trot in ${(walking * 100).toFixed(0)} % of the first 8 s)`);
  let turns = 0, lastDir = 0;
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i].i.anim.x - samples[i - 1].i.anim.x;
    if (Math.abs(d) < 0.3) continue;
    const dir = Math.sign(d);
    if (lastDir && dir !== lastDir) turns++;
    lastDir = dir;
  }
  t.check(turns >= 1, `the path changes direction (${turns} reversal(s))`);
  // M2: the kitten's page x is placement.pageX (x page scale bounds.pxX at the paws, + offsets); M1 fallback x * H/25
  const kx = (s, ex) => (s.i.placement ? s.i.placement.pageX + ex * (s.i.bounds.pxX || ppc) : (s.i.anim.x + ex) * ppc);
  const off = samples.filter((s) => kx(s, s.e.minX) < -1 || kx(s, s.e.maxX) > vw + 1);
  t.check(off.length === 0, 'the kitten (animator extents) stays inside the viewport in every sample', off.slice(0, 3).map((s) => ({ x: s.i.anim.x, e: s.e })));
  t.check(W.minLeft >= -1 && W.maxRight <= vw + 1, `… and in every frame (app-tracked ${W.minLeft.toFixed(0)}..${W.maxRight.toFixed(0)} px of ${vw})`);
  const box = samples.filter((s) => s.e.minX < -20 || s.e.maxX > 20 || s.e.minY < -4 || s.e.maxY > 21);
  t.check(box.length === 0, 'animator extents inside the SPEC stage box (|x| ≤ 20, −4 ≤ y ≤ 21)', box.slice(0, 3).map((s) => s.e));
  t.check(Number.isFinite(W.homeT) && W.homeT >= 9.0 && W.homeT <= 11.5, `back home at ${Number(W.homeT).toFixed(2)} s after the click (9.0-11.5 s real clock)`);
  if (W.mode === 'animator') t.check(W.doneT <= W.homeT + 1.8 + 0.3, `settled ${(W.doneT - W.homeT).toFixed(2)} s after arriving (≤ 1.8 s)`);
  else t.note('doneTNote', `fallback wander (animator has no "wander" yet): doneT ${W.doneT.toFixed(2)} s not checked`);
  t.check(W.result === 'done' && W.homeErrCm <= 0.5, `home error ${W.homeErrCm.toFixed(2)} cm (≤ 0.5)`);
  t.check(W.facingErrDeg <= 5, `faces the viewer again (${W.facingErrDeg.toFixed(1)}° ≤ 5°)`);
  await homeAgain(t, p, 6000, 'sitting at home');
  let fin = await t.info(p);
  // M4 fix pass: the canvas follows a lazy camera; on a loaded real clock it may need a few more frames to settle (run-3 flake: 6.0 px)
  for (let k = 0; k < 20 && Math.abs(fin.canvas.x - x0) > 5; k++) { await sleep(100); fin = await t.info(p); }
  t.check(Math.abs(fin.canvas.x - x0) <= 5, `canvas back at its spot (|Δx| ${Math.abs(fin.canvas.x - x0).toFixed(1)} px ≤ 5)`);
  t.check(Math.abs(fin.home.x - home.x) < 1e-6, 'home unchanged');
  t.check((await p.eval('window.__stripClicks.length')) === strip0, 'the click on the kitten did not reach the page');
  t.check(JSON.stringify((await t.settings(b)).kittenPos || null) === JSON.stringify(pos0), 'the saved position is not rewritten by a wander');
  await t.shot(p, 'home');
  // D. a second click → a different path (A6: two root traces differ by ≥ 5 cm somewhere)
  const run2 = await clickAndSample(20, 'run 2');
  const at = (arr, tt) => { let best = arr[0]; for (const s of arr) if (Math.abs(s.t - tt) < Math.abs(best.t - tt)) best = s; return best.i.anim.x; };
  let diff = 0, n = 0;
  for (let tt = 0.5; tt <= 10; tt += 0.25) { diff = Math.max(diff, Math.abs(at(samples, tt) - at(run2.samples, tt))); n++; }
  t.note('pathDiffCm', +diff.toFixed(1));
  t.check(diff >= 5, `the second wander takes a different path (max |Δx| between the two root traces = ${diff.toFixed(1)} cm ≥ 5, A6)`);
  t.check(t.problems().length === 0, 'no extension problems', t.problems());
});

scenario('click-wander-reduced', 'prefers-reduced-motion: a click → calm in-place look-about (no walk); calm hover actions only', ['full'], async (t) => {
  const b = await t.browser();
  const p = await t.page(b, '/page');
  await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await t.save(b, { enabled: true, roam: false });
  const info = await kittenReady(t, p);
  t.check((await t.info(p)).reduced === true, 'the App sees prefers-reduced-motion: reduce');
  const rec = await motionRecorder(t, p);
  const x0 = info.canvas.x;
  const k = await onKitten(t, p);
  await sleep(150);
  const tc = await rec.now();
  await p.mouse.click(k.x, k.y);
  await t.until(async () => (await rec.log()).find((x) => x[0] === 'wander' && x[1] >= tc - 5) || null, { timeout: 1000, interval: 40, what: 'wander label after the click' });
  let maxDx = 0;
  const t0 = Date.now();
  let end = null;
  while (Date.now() - t0 < 6000) {
    const i = await t.info(p);
    maxDx = Math.max(maxDx, Math.abs(i.canvas.x - x0));
    if (i.behaviour === 'home' && i.wander.last) { end = i; break; }
    await sleep(100);
  }
  t.check(!!end, 'the reduced wander ended within 6 s');
  t.note('reducedWander', end && end.wander.last);
  t.check(end && end.wander.last.doneT <= 3.8, `… after ${end ? end.wander.last.doneT.toFixed(2) : '?'} s (≤ 3.5 s + slack)`);
  t.check(maxDx <= 5, `no walk: max |Δcanvas.x| ${maxDx.toFixed(1)} px ≤ 5 (0.5 cm)`);
  await t.shot(p, 'after-click');
  // hover → a calm kind only (pointer must really move off and back after the click)
  await p.mouse.move(k.x, Math.max(20, info.canvas.y - 120), { steps: 6, delay: 16 });
  await sleep(400);
  const tr = await rec.now();
  await onKitten(t, p);
  const r = await t.until(async () => (await rec.log()).find((x) => isHover(x[0]) && x[1] > tr) || null, { timeout: 3000, interval: 50, what: 'a hover action in reduced motion' });
  const kind = r.value[0].slice(6);
  // [HOVER integ] the calm, reduced-ok kinds of the hover loop (brain HOVER_META: headRub, loafPurr, sniffUp joined) + 2.1.1's bat
  t.check(['headTilt', 'slowBlink', 'groom', 'knead', 'bat', 'headRub', 'loafPurr', 'sniffUp'].includes(kind), `reduced-motion hover action "${kind}" is a calm kind`);
  t.check(t.problems().length === 0, 'no extension problems', t.problems());
});

scenario('drag-no-click', 'Press on the kitten and move > 5 px: not a click (no wander), nothing reaches the page', ['full'], async (t) => {
  const b = await t.browser();
  await t.save(b, { enabled: true, roam: false });
  const p = await t.page(b, '/page');
  await kittenReady(t, p);
  const rec = await motionRecorder(t, p);
  const strip0 = await p.eval('window.__stripClicks.length');
  await p.eval(`(() => { window.__pgDown = 0; window.__pgClick = 0; window.__pgT = []; document.addEventListener('mousedown', (e) => { window.__pgDown++; window.__pgT.push(['down', e.target.nodeName]); }); document.addEventListener('click', (e) => { window.__pgClick++; window.__pgT.push(['click', e.target.nodeName]); }); return true; })()`);
  const i0 = await t.info(p);
  const k = await onKitten(t, p);
  await sleep(150);
  const t0 = await rec.now();
  await p.mouse.down(k.x, k.y);
  await p.mouse.move(k.x - 40, k.y - 10, { steps: 10, delay: 16 });
  await sleep(600); // pressed and resting: the dwell is frozen while a button is down
  await p.mouse.up(k.x - 40, k.y - 10);
  await sleep(1000);
  // M3: press + move > 5 px is now a carry (40 px): wait for the drop to settle at home again (≤ 5 s)
  const carried = (await rec.log()).some((x) => x[0] === 'carried' && x[1] >= t0);
  if (carried) await homeAgain(t, p, 5000, 'carried 40 px → dropped → home again');
  const after = (await rec.log()).filter((x) => x[1] >= t0);
  t.note('labels', after);
  t.check(!after.some((x) => x[0] === 'wander'), 'no wander after a drag', after);
  t.check(!after.some((x) => isHover(x[0])), 'no hover action while the button was pressed (or after the drop)', after);
  t.check((await p.eval('window.__stripClicks.length')) === strip0, 'the page got no click');
  const pg = await p.eval('({ down: window.__pgDown, click: window.__pgClick, targets: window.__pgT })');
  const dragEnd = await t.ext(p, '(() => { const I = MochiKitten.debug.input, f = I && typeof I.debug === "function" ? I.debug().features : null; return Array.isArray(f) ? f.includes("drag-end") : !!(f && f["drag-end"]); })()');
  t.note('page', { ...pg, dragEnd });
  // M3: with the carry input built (feature 'drag-end'), not even a document-level click listener may fire after the drag
  if (dragEnd) t.check(pg.click === 0, 'no page click listener fired (document level)', pg);
  const i1 = await t.info(p);
  const movedPx = Math.abs(i1.home.x - i0.home.x) * i1.bounds.pxPerCm;
  t.note('home', { before: i0.home, after: i1.home, movedPx: Math.round(movedPx * 10) / 10, carried });
  t.check(movedPx < 60, `home moved < 60 px (${movedPx.toFixed(1)} px)`);
  t.check(t.problems().length === 0, 'no extension problems', t.problems());
});

scenario('hover-blur-return', 'Pointer on the kitten, window loses focus and comes back without a real mouse move: no hover action', ['full'], async (t) => {
  // Headless Chrome cannot hide and re-show a foreground tab, so the tab switch is simulated with the window 'blur'
  // event (what alt-tab / a tab switch sends) plus Chrome's same-position "fake" mouse move on return.
  const b = await t.browser();
  await t.save(b, { enabled: true, roam: false });
  const p = await t.page(b, '/page');
  await kittenReady(t, p);
  const rec = await motionRecorder(t, p);
  const k = await onKitten(t, p);
  await sleep(150); // below the dwell
  const t0 = await rec.now();
  await p.eval('window.dispatchEvent(new Event("blur")), true');
  await sleep(800);
  t.check((await t.info(p)).hover.over === false, 'blur → hover.over false');
  await p.eval('window.dispatchEvent(new Event("focus")), true');
  await p.mouse.move(k.x, k.y); // same coordinates: not a real move
  await sleep(2000);
  const after = (await rec.log()).filter((x) => x[1] >= t0);
  t.check(!after.some((x) => isHover(x[0])), 'no hover action without a real pointer move after the window came back', after);
  // a real move re-arms it
  await p.mouse.move(k.x + 15, k.y, { steps: 3, delay: 16 });
  await t.until(async () => (await rec.log()).some((x) => isHover(x[0]) && x[1] >= t0), { timeout: 3000, interval: 50, what: 'a real move onto the kitten arms the hover again' });
  t.check(t.problems().length === 0, 'no extension problems', t.problems());
});

// --- Motion M2 scenarios (full mode): tools/app-e2e-m2.mjs
registerM2({ scenario, kittenReady, ARGS });
// --- Motion M3 scenarios (full mode): tools/app-e2e-m3.mjs (+ tools/sfx-e2e.mjs); `needs` → pending (brief §4)
M3 = registerM3({ scenario, kittenReady, ARGS });
// --- [roam] "Walk all over the page" scenarios (full mode): tools/app-e2e-page.mjs (ROAM-DESIGN 5.4); skip while unwired
registerPage({ scenario, ARGS, MODE, VIEW, sleep });
registerHover({ scenario });   // [hover] continuous hover loop (tools/app-e2e-hover.mjs)

// ------------------------------------------------------------------ runner

function table(results) {
  const rows = [['#', 'scenario', 'result', 'time', 'details']];
  for (const r of results) {
    const timing = ['mountMs', 'unmountMs', 'leaveMs'].filter((k) => r.notes && r.notes[k] !== undefined).map((k) => `${k.replace('Ms', '')} ${r.notes[k]} ms`);
    const detail = r.status === 'pass'
      ? [`${r.checks} checks`, ...timing, ...(r.problems.length ? [`${r.problems.length} problems`] : [])].join(', ')
      : (r.error || '').split('\n')[0];
    rows.push([String(r.n), r.id, r.status.toUpperCase(), `${(r.ms / 1000).toFixed(1)}s`, detail.slice(0, 110)]);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r, j) => {
    const line = r.map((c, i) => (i === 4 ? c : c.padEnd(w[i]))).join('  ');
    return j === 0 ? `${line}\n${w.map((x, i) => '-'.repeat(i === 4 ? 40 : x)).join('  ')}` : line;
  }).join('\n');
}

async function main() {
  if (ARGS.list) {
    for (const s of SCENARIOS) console.log(`${String(s.n).padStart(2)}  ${s.id.padEnd(22)} [${s.modes.join('/')}]  ${s.title}`);
    return 0;
  }
  const only = typeof ARGS.only === 'string' ? new Set(ARGS.only.split(',')) : null;
  if (!only) rmSync(SHOTS, { recursive: true, force: true }); // a full run starts from a clean screenshot folder
  mkdirSync(SHOTS, { recursive: true });
  const extDir = prepareExtension();
  const server = await serve(OUT, { routes: ROUTES });
  const run = { mode: MODE, extDir, server, appMissing: null };
  const results = [];
  const started = Date.now();
  let chrome = '';
  const stop = async () => { await server.close().catch(() => {}); };
  process.once('SIGINT', () => { stop().then(() => process.exit(130)); });
  try {
    for (const s of SCENARIOS) {
      if (only && !only.has(s.id)) continue;
      const r = { n: s.n, id: s.id, title: s.title, status: 'pass', ms: 0, checks: 0, error: null, notes: {}, shots: [], problems: [] };
      if (!s.modes.includes(MODE) && !ARGS['any-mode']) {
        r.status = 'skip';
        r.error = `runs in --mode=${s.modes.join('/')} only`;
        results.push(r);
        continue;
      }
      const t = new T(run, s);
      const t0 = Date.now();
      process.stdout.write(`… ${s.id}\r`);
      try {
        await Promise.race([
          s.fn(t),
          sleep(s.timeoutMs).then(() => { throw new Error(`scenario timed out after ${s.timeoutMs / 1000} s`); }),
        ]);
      } catch (e) {
        if (e instanceof Pending) { r.status = 'pending'; r.error = e.message; } else if (e instanceof Skip) { r.status = 'skip'; r.error = e.message; } else { r.status = 'fail'; r.error = e.message; }
      } finally {
        r.problems = t.problems();
        if (!chrome && t.browsers[0]) chrome = (await t.browsers[0].version().catch(() => ({}))).product || '';
        await t.close();
      }
      r.ms = Date.now() - t0;
      r.checks = t.checks.length;
      r.checkList = t.checks;
      r.notes = t.notes;
      r.shots = t.shots;
      results.push(r);
      console.log(`${r.status === 'pass' ? 'PASS' : r.status.toUpperCase()}  ${s.id} (${(r.ms / 1000).toFixed(1)}s)${r.error ? ` — ${r.error.split('\n')[0]}` : ''}`);
    }

    // aggregate: no extension errors/warnings in any scenario
    if (!only || only.has('no-errors')) {
      const all = results.flatMap((r) => r.problems.map((p) => ({ scenario: r.id, ...p })));
      // while the heavy scripts are placeholders (full mode), boot's one "engine missing" error per page is expected
      const expected = (p) => run.appMissing && /MK\.App\) is not available/.test(p.text);
      const real = all.filter((p) => !expected(p));
      const r = { n: SCENARIOS.length + 1, id: 'no-errors', title: 'No extension errors or warnings in any scenario (pages, popup, service worker)', status: 'pass', ms: 0, checks: 1, error: null, notes: { problems: all.slice(0, 30), expectedWhileAppMissing: all.length - real.length }, shots: [], problems: [] };
      if (real.length) {
        r.status = 'fail';
        r.error = `${real.length} problem(s): ${real.slice(0, 3).map((p) => `[${p.scenario}/${p.world}] ${p.text}`).join(' | ')}`;
      } else if (all.length) {
        r.status = 'pending';
        r.error = `only the expected "MK.App is not available" errors (${all.length}) — re-run when the heavy scripts land`;
      }
      results.push(r);
    }
  } finally {
    await stop();
    if (MODE === 'shell' && !ARGS.keep) rmSync(TMP, { recursive: true, force: true });
  }

  const counts = results.reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {});
  const summary = {
    mode: MODE,
    extensionDir: path.relative(ROOT, extDir),
    chrome,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    counts,
    appMissing: run.appMissing,
    results: results.map(({ problems, ...r }) => ({ ...r, problems })),
  };
  mkdirSync(OUT, { recursive: true });
  summary.partial = !!(only || ARGS['any-mode']);
  writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2)); // always: the latest run
  // summary-<mode>.json: the latest COMPLETE run of that mode (subset runs do not overwrite it)
  if (!summary.partial) writeFileSync(path.join(OUT, `summary-${MODE}.json`), JSON.stringify(summary, null, 2));
  console.log(`\nMochi e2e — mode=${MODE} — ${chrome}\n`);
  console.log(table(results));
  console.log(`\n${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')} · ${(summary.durationMs / 1000).toFixed(1)} s · artifacts/e2e/summary.json`);
  return counts.fail ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
