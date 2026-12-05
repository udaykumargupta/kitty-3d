// content/boot.js — the tiny always-on content script (runs after shared/settings.js).
//
// Runs only in the top frame of HTML documents. It reads the settings and, when the kitten is on (and not
// hidden on this site), asks the background to inject the heavy kitten scripts into this world and mounts
// MK.App. It follows settings changes live (mount / leave / update), saves the dropped position
// (debounced) and exposes MK.boot = { state: 'idle'|'loading'|'mounted'|'error', error, … }.
//
// Lifecycle robustness:
//   * Every boot dispatches the document event `mochi-kitten:takeover` when it starts. Any other instance
//     (an orphan left behind by an extension reload/update, or a duplicate injection into this world)
//     removes every <mochi-kitten> host present at that moment, unmounts without animation and stops
//     listening. The new boot always injects the heavy scripts again, once in its own lifetime.
//   * An instance whose extension context dies without a successor (extension disabled or removed)
//     notices within ~2 s and lets the kitten leave.
//   * The first mount waits until the page is visible (not prerendering), so background tabs never spin
//     up a WebGL context they do not need.
(function (MK) {
  'use strict';

  const TAKEOVER = 'mochi-kitten:takeover';
  const HOST_TAG = 'mochi-kitten';
  const POSITION_DEBOUNCE_MS = 500;
  const ORPHAN_CHECK_MS = 2000;

  function eligibleDocument() {
    try {
      if (window.top !== window) return false;
    } catch (_) {
      return false;
    }
    const root = document.documentElement;
    if (!root || root.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false; // SVG / XML documents
    const type = String(document.contentType || '').toLowerCase();
    return type === 'text/html' || type === 'application/xhtml+xml'; // not text/plain, images, JSON…
  }

  if (!eligibleDocument() || !MK.settings) return;

  const doc = document;
  const errText = (e) => String((e && e.message) || e || 'unknown error');

  let version = '';
  try { version = chrome.runtime.getManifest().version; } catch (_) { /* ignore */ }

  // Public, read-only-by-convention status (content-script world only).
  const status = { state: 'idle', error: null, injections: 0, retired: null, version };

  let retired = false;
  let handle = null;          // live MK.App handle
  let ownHost = null;         // the <mochi-kitten> element our App created
  let heavyLoaded = false;    // heavy scripts injected during THIS boot's lifetime
  let desired = null;         // latest settings
  let working = false;        // the reconcile loop is running
  let wake = null;            // ends a pending wait (settings changed / retired)
  let failedFor = null;       // settings object whose mount failed: no retry until settings change
  let lastPos = null;
  let pendingPos = null;
  let saveTimer = 0;
  let orphanTimer = 0;
  let unsubscribe = null;
  let unsubscribePos = null;   // [M4] saved-spot changes from other tabs
  const reported = new Set(); // each distinct failure is logged once per boot lifetime

  /** Log a real error once (repeat attempts after settings changes stay quiet). */
  function logError(what, e) {
    const key = `${what}: ${errText(e)}`;
    if (reported.has(key)) return;
    reported.add(key);
    console.error(`[Mochi] ${what}:`, errText(e));
  }

  function orphaned() {
    try {
      const c = globalThis.chrome;
      return !(c && c.runtime && c.runtime.id);
    } catch (_) {
      return true;
    }
  }

  function setState(s, err) {
    status.state = s;
    status.error = s === 'error' ? errText(err) : null;
  }

  const siteHost = () => (location.protocol === 'file:' ? 'file://' : location.hostname);
  const wantsKitten = (s) => !!(s && s.enabled && !MK.settings.isHiddenOn(s, siteHost()));
  const showable = () => doc.visibilityState === 'visible' && !doc.prerendering;

  // ------------------------------------------------------------------ hosts

  function allHosts() {
    try { return Array.from(doc.querySelectorAll(HOST_TAG)); } catch (_) { return []; }
  }

  function removeHost(el) {
    try { if (el && el.isConnected) el.remove(); } catch (_) { /* ignore */ }
  }

  function removeStrayHosts() {
    allHosts().forEach(removeHost);
  }

  // ------------------------------------------------------------------ position (debounced save)

  function onPositionChange(pos) {
    const p = MK.settings.normalizePosition(pos);
    if (!p) return;
    lastPos = p;
    pendingPos = p;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushPosition, POSITION_DEBOUNCE_MS);
  }

  function flushPosition() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    const p = pendingPos;
    pendingPos = null;
    if (!p || orphaned()) return;
    MK.settings.savePosition(p).catch(() => { /* storage unavailable: nothing useful to do */ });
  }

  // ------------------------------------------------------------------ heavy scripts + App

  async function injectHeavy() {
    const res = await chrome.runtime.sendMessage({ type: 'mochi:inject' });
    if (!res || !res.ok) throw new Error((res && res.error) || 'the background did not inject the kitten scripts');
  }

  async function safeUnmount(h, animate) {
    if (!h) return;
    try {
      await h.unmount({ animate: !!animate });
    } catch (e) {
      logError('could not remove the kitten cleanly', e);
    }
  }

  async function mountWith(s) {
    setState('loading');
    watchOrphan(true);
    try {
      if (!heavyLoaded) {
        await injectHeavy();
        heavyLoaded = true;
        status.injections++;
      }
      if (retired) return;
      const App = MK.App;
      if (!App || typeof App.mount !== 'function') throw new Error('the kitten engine (MK.App) is not available');
      let pos = null;
      try { pos = await MK.settings.loadPosition(); } catch (_) { pos = null; }
      if (retired) return;
      const before = new Set(allHosts());
      const h = await App.mount({ settings: s, position: pos || lastPos, onPositionChange });
      const mine = allHosts().find((el) => !before.has(el)) || null;
      if (retired || orphaned()) {
        removeHost(mine);
        safeUnmount(h, false);
        if (!retired) retire('orphaned');
        return;
      }
      if (!h || typeof h.unmount !== 'function') throw new Error('MK.App.mount() returned no handle');
      handle = h;
      ownHost = mine;
      setState('mounted');
    } catch (e) {
      if (retired) return;
      if (orphaned()) { retire('orphaned'); return; }
      failedFor = s;
      setState('error', e);
      watchOrphan(false);
      if (!(e && e.code === 'NO_WEBGL2')) logError('could not start the kitten', e);
    }
  }

  function updateWith(s) {
    try {
      handle.update(s);
    } catch (e) {
      logError('could not apply settings', e);
    }
  }

  async function unmountNow(animate) {
    const h = handle;
    const host = ownHost;
    handle = null;
    ownHost = null;
    flushPosition();
    await safeUnmount(h, animate);
    removeHost(host); // safety net: nothing of ours stays behind
    if (!retired && !handle) {
      setState('idle');
      watchOrphan(false);
    }
  }

  // ------------------------------------------------------------------ reconcile loop

  function request(settings) {
    desired = settings;
    if (wake) { const w = wake; wake = null; w(); }
    if (!working) reconcile();
  }

  function waitShowable() {
    return new Promise((resolve) => {
      const done = () => {
        doc.removeEventListener('visibilitychange', check);
        doc.removeEventListener('prerenderingchange', check);
        if (wake === done) wake = null;
        resolve();
      };
      const check = () => { if (showable()) done(); };
      doc.addEventListener('visibilitychange', check);
      doc.addEventListener('prerenderingchange', check);
      wake = done;
    });
  }

  async function reconcile() {
    working = true;
    try {
      for (;;) {
        if (retired) return;
        const s = desired;
        const want = wantsKitten(s);
        if (want && !handle) {
          if (failedFor === s) return; // wait for the next settings change before retrying
          if (!showable()) {
            await waitShowable();
            continue;
          }
          await mountWith(s);
        } else if (!want && handle) {
          await unmountNow(showable());
        } else if (want && handle) {
          updateWith(s);
        } else if (status.state === 'error') {
          setState('idle');
        }
        if (retired || desired === s) return;
      }
    } catch (e) {
      logError('unexpected boot failure', e);
    } finally {
      working = false;
    }
  }

  // ------------------------------------------------------------------ takeover / orphan handling

  function watchOrphan(on) {
    if (on && !orphanTimer) {
      orphanTimer = setInterval(() => { if (orphaned()) retire('orphaned'); }, ORPHAN_CHECK_MS);
    } else if (!on && orphanTimer) {
      clearInterval(orphanTimer);
      orphanTimer = 0;
    }
  }

  function stopListening() {
    doc.removeEventListener('visibilitychange', onVisibility);
    removeEventListener('pagehide', onPageHide);
    removeEventListener('pageshow', onPageShow);
    watchOrphan(false);
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    if (unsubscribePos) { unsubscribePos(); unsubscribePos = null; }
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch (_) { /* context gone */ }
  }

  /**
   * Stop for good. 'takeover': a newer instance is starting — vanish now, no animation.
   * 'orphaned': the extension context is gone (disabled, removed, updated) — the kitten leaves.
   */
  function retire(reason) {
    if (retired) return;
    retired = true;
    status.retired = reason;
    stopListening();
    if (wake) { const w = wake; wake = null; w(); }
    if (orphaned()) { clearTimeout(saveTimer); pendingPos = null; } else flushPosition();
    const h = handle;
    const host = ownHost;
    handle = null;
    ownHost = null;
    setState('idle');
    if (reason === 'takeover') {
      doc.removeEventListener(TAKEOVER, onTakeover);
      safeUnmount(h, false);
      return;
    }
    // Keep hearing takeovers while the kitten walks off, so a successor can clear the stage at once.
    safeUnmount(h, showable()).then(() => {
      removeHost(host);
      doc.removeEventListener(TAKEOVER, onTakeover);
    });
  }

  function onTakeover() {
    // Dispatched by a newer boot before it mounts anything: every host present now is stale.
    removeStrayHosts();
    retire('takeover');
  }

  function onMessage(msg, sender, sendResponse) {
    if (retired || !msg || msg.type !== 'mochi:ping') return false;
    // [M4 §1.7] behaviour for the popup ("Mochi is asleep here"): 'asleep' while the kitten sleeps, else the App's
    // behaviour (null when not mounted or with an App without status())
    let st = null;
    try { st = handle && typeof handle.status === 'function' ? handle.status() : null; } catch (_) { st = null; }
    sendResponse({ alive: true, mounted: !!handle, state: status.state,
      behaviour: st ? (st.asleep ? 'asleep' : st.behaviour) : null, asleep: !!(st && st.asleep) });
    return false;
  }

  function onVisibility() {
    if (orphaned()) retire('orphaned');
  }

  function onPageHide() {
    flushPosition();
  }

  function onPageShow(e) {
    if (orphaned()) { retire('orphaned'); return; }
    if (e && e.persisted) {
      // Back from the back/forward cache: storage events may have been missed while frozen.
      MK.settings.load().then((s) => { if (!retired) request(s); }, () => {});
    }
  }

  async function start() {
    try {
      unsubscribe = MK.settings.onChange((next) => { if (!retired) request(next); });
      // [M4 §3.15] a spot saved in another tab: the next mount uses it; a mounted kitten walks there (App decides)
      if (typeof MK.settings.onPositionChanged === 'function') {
        unsubscribePos = MK.settings.onPositionChanged((pos) => {
          if (retired || !pos || pendingPos) return;   // our own debounced save is newer than this one
          lastPos = pos;
          const h = handle;
          if (h && typeof h.adoptPosition === 'function') { try { h.adoptPosition(pos); } catch (_) { /* ignore */ } }
        });
      }
      const [s, pos] = await Promise.all([MK.settings.load(), MK.settings.loadPosition().catch(() => null)]);
      if (retired) return;
      lastPos = pos;
      if (desired === null) request(s); // a change event may already have delivered newer settings
    } catch (e) {
      if (orphaned()) { retire('orphaned'); return; }
      setState('error', e);
      logError('could not read settings', e);
    }
  }

  // ------------------------------------------------------------------ go

  // Announce first: any older or duplicate instance in any world clears out before we touch anything.
  try { doc.dispatchEvent(new CustomEvent(TAKEOVER)); } catch (_) { /* ignore */ }
  doc.addEventListener(TAKEOVER, onTakeover);
  doc.addEventListener('visibilitychange', onVisibility);
  addEventListener('pagehide', onPageHide);
  addEventListener('pageshow', onPageShow);
  try { chrome.runtime.onMessage.addListener(onMessage); } catch (_) { /* ignore */ }
  MK.boot = status;
  start();
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
