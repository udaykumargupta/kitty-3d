// background.js — Mochi's service worker (classic script, MV3).
//
// Jobs:
//   * inject the heavy kitten scripts into a tab when its content script asks ({ type: 'mochi:inject' })
//   * flip settings.enabled on the `toggle-mochi` command (Alt+Shift+K)
//   * keep the toolbar icon/title in sync with settings.enabled (colour = on, grey = off)
//   * on install/update (and whenever the extension is freshly loaded, e.g. re-enabled), make sure every
//     already-open web tab runs the small boot content script
//
// The worker sleeps whenever it likes: every listener is registered synchronously at top level and no
// state lives only in globals (settings are read from chrome.storage each time).
importScripts('shared/settings.js');

(function (MK) {
  'use strict';

  const ICON_SIZES = [16, 32, 48, 128];
  const BOOT_FILES = ['shared/settings.js', 'content/boot.js'];
  const TAB_PATTERNS = ['http://*/*', 'https://*/*', 'file:///*'];
  const LOAD_FLAG = 'mochiLoadedAt'; // chrome.storage.session: cleared on browser restart / extension reload / disable

  const iconPaths = (on) => {
    const out = {};
    for (const s of ICON_SIZES) out[s] = `icons/icon-${on ? '' : 'off-'}${s}.png`;
    return out;
  };

  const errText = (e) => String((e && e.message) || e || 'unknown error');

  /** Run an async job; report only unexpected failures. */
  function run(job) {
    return Promise.resolve().then(job).catch((e) => console.error('[Mochi]', errText(e)));
  }

  // ------------------------------------------------------------------ toolbar icon + title

  async function shortcut() {
    try {
      const cmds = await chrome.commands.getAll();
      const c = cmds.find((x) => x.name === 'toggle-mochi');
      return (c && c.shortcut) || '';
    } catch (_) {
      return '';
    }
  }

  async function syncAction(settings) {
    const s = settings ? MK.settings.normalize(settings) : await MK.settings.load();
    const keys = await shortcut();
    const status = s.enabled ? `${s.name} is here` : `${s.name} is napping`;
    const title = keys ? `${status} · ${keys} to turn ${s.enabled ? 'off' : 'on'}` : status;
    await Promise.all([
      chrome.action.setIcon({ path: iconPaths(s.enabled) }),
      chrome.action.setTitle({ title }),
    ]);
    return { enabled: s.enabled, title };
  }

  // ------------------------------------------------------------------ boot script in already-open tabs

  async function pingTab(tabId) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'mochi:ping' }, { frameId: 0 });
      return !!(res && res.alive);
    } catch (_) {
      return false; // no live boot there (never injected, or orphaned by a reload)
    }
  }

  /** Inject the boot content script into every loaded web tab that has no live boot. Resolves to the count. */
  async function bootExistingTabs() {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: TAB_PATTERNS });
    } catch (_) {
      return 0;
    }
    let injected = 0;
    await Promise.all(tabs.map(async (tab) => {
      // Tabs still loading get the manifest content script on their own; discarded tabs cannot run scripts.
      if (tab.id == null || tab.discarded || tab.status !== 'complete') return;
      if (await pingTab(tab.id)) return;
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: BOOT_FILES });
        injected++;
      } catch (_) {
        // restricted page, no file-URL access, tab closed meanwhile… nothing to do
      }
    }));
    return injected;
  }

  let bootingTabs = null; // de-dupes onInstalled + fresh-load within one worker lifetime
  function ensureTabsBooted() {
    if (!bootingTabs) bootingTabs = bootExistingTabs();
    return bootingTabs;
  }

  /** Once per extension load (install, update, reload, re-enable, browser start): icon + existing tabs. */
  async function onFreshLoad() {
    let fresh = true;
    try {
      const got = await chrome.storage.session.get(LOAD_FLAG);
      fresh = !(got && got[LOAD_FLAG]);
      if (fresh) await chrome.storage.session.set({ [LOAD_FLAG]: Date.now() });
    } catch (_) {
      fresh = true;
    }
    if (!fresh) return;
    await syncAction();
    await ensureTabsBooted();
  }

  // ------------------------------------------------------------------ heavy-script injection

  function injectHeavy(sender) {
    if (!sender || sender.id !== chrome.runtime.id || !sender.tab || sender.tab.id == null) {
      return Promise.reject(new Error('mochi:inject must come from a tab content script'));
    }
    const target = { tabId: sender.tab.id };
    // documentIds pins the injection to the exact document that asked (no race with a navigation).
    if (sender.documentId) target.documentIds = [sender.documentId];
    else target.frameIds = [sender.frameId || 0];
    return chrome.scripting.executeScript({ target, files: MK.HEAVY_SCRIPTS.slice() });
  }

  function onMessage(msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'mochi:inject') {
      injectHeavy(sender).then(
        () => sendResponse({ ok: true }),
        (e) => sendResponse({ ok: false, error: errText(e) }),
      );
      return true; // async response
    }
    return false;
  }

  // ------------------------------------------------------------------ commands

  function toggle() {
    return MK.settings.save((s) => ({ enabled: !s.enabled }));
  }

  function onCommand(command) {
    if (command === 'toggle-mochi') return run(toggle);
    return Promise.resolve();
  }

  // ------------------------------------------------------------------ listeners (synchronous, top level)

  chrome.runtime.onInstalled.addListener((details) => {
    const reason = details && details.reason;
    run(async () => {
      await MK.settings.save({}); // writes the defaults when missing, normalizes what is stored
      // [Kitty 3D] the pet's old default name moves to the new default; a name the user chose is kept
      if (reason === 'update') await MK.settings.save((s) => (s.name === 'Mochi' ? { name: 'Kitty' } : {}));
      await syncAction();
      if (reason === 'install' || reason === 'update') await ensureTabsBooted();
    });
  });

  chrome.runtime.onStartup.addListener(() => { run(() => syncAction()); });

  chrome.runtime.onMessage.addListener(onMessage);

  chrome.commands.onCommand.addListener((command) => { onCommand(command); });

  MK.settings.onChange((next, prev) => {
    if (next.enabled !== prev.enabled || next.name !== prev.name) run(() => syncAction(next));
  });

  run(onFreshLoad);

  // Test/debug hook (service-worker global only; nothing here is reachable from web pages).
  MK.background = Object.freeze({ toggle, onCommand, syncAction, bootExistingTabs: ensureTabsBooted, pingTab });
})(globalThis.MochiKitten);
