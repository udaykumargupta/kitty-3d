// popup/popup.js — the toolbar popup. Every control writes through MK.settings; changes made elsewhere
// (another window, the keyboard shortcut, a content script) are mirrored live via MK.settings.onChange.
//
// Dev/test aid: popup.html?tab=<tabId> treats that tab as "the current page" (for the hide-on-site row)
// when the popup is opened as a regular tab instead of from the toolbar.
(function (MK) {
  'use strict';

  const S = MK.settings;
  // [M3 §1.7] "drag to carry" shows in the tip only once the e2e drag-carry-land passes (flipped at INTEG)
  const SHOW_CARRY_TIP = true;   // INTEG M3: flipped after e2e drag-carry-land passed (2026-12-05)
  const $ = (id) => document.getElementById(id);
  const el = {
    body: document.body,
    enabled: $('enabled'),
    name: $('name'),
    status: $('status-text'),
    coats: $('coats'),
    coatName: $('coat-name'),
    sound: $('sound'),
    roam: $('roam'),
    pageWalk: $('pagewalk'),
    effects: $('effects'),
    hide: $('hide'),
    hideRow: $('hide-row'),
    hideHost: $('hide-host'),
    hideNote: $('hide-note'),
    tipKeys: $('tip-keys'),
    tipCarry: $('tip-carry'),
    shortcut: $('shortcut'),
    heroArt: $('hero-art'),
  };

  let current = S.normalize(null);
  let site = { key: '', label: '', tabId: 0 }; // the page the popup was opened over
  let asleepHere = false;             // [M4 §1.7] the kitten on that page is asleep (its mochi:ping behaviour)
  const PING_MS = 1500;
  let nameTimer = 0;

  const coatById = (id) => MK.COATS.find((c) => c.id === id) || MK.COATS[0];
  const errText = (e) => String((e && e.message) || e || 'unknown error');

  // ------------------------------------------------------------------ build

  function buildCoats() {
    const frag = document.createDocumentFragment();
    for (const coat of MK.COATS) {
      const label = document.createElement('label');
      label.className = 'coat';
      label.title = coat.name;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'coat';
      input.value = coat.id;
      input.setAttribute('aria-label', coat.name);
      const swatch = document.createElement('span');
      swatch.className = coat.patch ? 'swatch tri' : 'swatch';
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.setProperty('--a', coat.swatch[0]);
      swatch.style.setProperty('--b', coat.swatch[1]);
      if (coat.patch) swatch.style.setProperty('--c', coat.patch);
      label.append(input, swatch);
      frag.append(label);
    }
    el.coats.append(frag);
  }

  // ------------------------------------------------------------------ render

  function setRadio(name, value) {
    for (const input of document.querySelectorAll(`input[type="radio"][name="${name}"]`)) {
      input.checked = input.value === value;
    }
  }

  function render(s) {
    current = s;
    const hiddenHere = !!site.key && S.isHiddenOn(s, site.key);
    el.enabled.checked = s.enabled;
    setRadio('coat', s.coat);
    el.coatName.textContent = coatById(s.coat).name;
    setRadio('size', s.size);
    setRadio('quality', s.quality);
    el.sound.checked = s.sound;
    el.roam.checked = s.roam;
    el.pageWalk.checked = s.pageWalk;
    el.effects.checked = s.effects;
    el.hide.checked = hiddenHere;
    if (document.activeElement !== el.name) el.name.value = s.name;
    el.body.classList.toggle('on', s.enabled);
    // placeholder art until the live preview lands: awake when on, curled up asleep when off
    const art = s.enabled && !(asleepHere && !hiddenHere) ? '../icons/icon-128.png' : '../icons/icon-off-128.png';   // [M4] asleep here: the sleeping art
    if (el.heroArt && el.heroArt.getAttribute('src') !== art) el.heroArt.setAttribute('src', art);
    el.body.classList.toggle('away', s.enabled && hiddenHere);
    el.status.textContent = !s.enabled
      ? `${s.name} is off`
      : hiddenHere ? `${s.name} is away from this site` : asleepHere ? `${s.name} is asleep here` : `${s.name} is here`;
    el.body.classList.toggle('asleep', s.enabled && !hiddenHere && asleepHere);
    document.title = s.name;
  }

  function renderSite() {
    const ok = !!site.key;
    el.hide.disabled = !ok;
    el.hideRow.classList.toggle('unavailable', !ok);
    el.hideHost.textContent = ok ? site.label : 'this page';
    el.hideRow.title = ok ? `Hide ${current.name} on ${site.label}` : '';
    el.hideNote.hidden = ok;
    el.hideNote.textContent = ok ? '' : 'Not available on browser pages';
    if (ok) el.hide.removeAttribute('aria-describedby');
    else el.hide.setAttribute('aria-describedby', 'hide-note');
  }

  // ------------------------------------------------------------------ write

  function save(patch) {
    return S.save(patch).catch((e) => {
      console.error('[Mochi] could not save settings:', errText(e));
      S.load().then(render, () => {});
    });
  }

  function wire() {
    el.enabled.addEventListener('change', () => save({ enabled: el.enabled.checked }));
    el.sound.addEventListener('change', () => save({ sound: el.sound.checked }));
    el.roam.addEventListener('change', () => save({ roam: el.roam.checked }));
    el.pageWalk.addEventListener('change', () => save({ pageWalk: el.pageWalk.checked }));
    el.effects.addEventListener('change', () => save({ effects: el.effects.checked }));

    el.coats.addEventListener('change', (e) => {
      const t = e.target;
      if (t && t.name === 'coat' && t.checked) {
        el.coatName.textContent = coatById(t.value).name;
        save({ coat: t.value });
      }
    });
    for (const name of ['size', 'quality']) {
      $(name).addEventListener('change', (e) => {
        const t = e.target;
        if (t && t.name === name && t.checked) save({ [name]: t.value });
      });
    }

    el.hide.addEventListener('change', () => {
      if (!site.key) return;
      const hide = el.hide.checked;
      const key = site.key;
      save((s) => {
        const list = s.hiddenSites.filter((h) => h !== key);
        if (hide) list.push(key);
        return { hiddenSites: list };
      });
    });

    // Name: saved while typing (debounced; the popup can close at any moment), normalized on commit.
    el.name.addEventListener('input', () => {
      clearTimeout(nameTimer);
      const v = el.name.value;
      if (!v.trim()) return;
      nameTimer = setTimeout(() => save({ name: v }), 300);
    });
    el.name.addEventListener('change', () => {
      clearTimeout(nameTimer);
      save({ name: el.name.value }).then(() => {
        if (document.activeElement !== el.name) el.name.value = current.name;
      });
    });
    el.name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.name.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        clearTimeout(nameTimer);
        el.name.value = current.name;
        el.name.blur();
      }
    });
    el.name.addEventListener('blur', () => {
      if (!el.name.value.trim()) el.name.value = current.name;
    });
  }

  // ------------------------------------------------------------------ context

  async function detectSite() {
    let tab = null;
    try {
      const forced = Number(new URLSearchParams(location.search).get('tab'));
      if (forced) tab = await chrome.tabs.get(forced);
      else [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (_) {
      tab = null;
    }
    const key = S.siteKeyForUrl((tab && (tab.url || tab.pendingUrl)) || '');
    return { key, label: key === 'file://' ? 'local files' : key, tabId: (tab && tab.id) || 0 };
  }

  /** [M4 §1.7] ask the page's kitten what it is doing (content boot answers mochi:ping with a behaviour field) */
  async function pingKitten() {
    let res = null;
    if (site.tabId) {
      try { res = await chrome.tabs.sendMessage(site.tabId, { type: 'mochi:ping' }, { frameId: 0 }); } catch (_) { res = null; }
    }
    const now = !!(res && (res.behaviour === 'asleep' || res.asleep === true));
    if (now !== asleepHere) { asleepHere = now; render(current); }
  }

  async function showShortcut() {
    try {
      const cmds = await chrome.commands.getAll();
      const c = cmds.find((x) => x.name === 'toggle-mochi');
      if (c && c.shortcut) {
        el.shortcut.textContent = c.shortcut;
        el.tipKeys.hidden = false;
      } else {
        el.tipKeys.hidden = true;
      }
    } catch (_) { /* keep the default text */ }
  }

  async function init() {
    if (el.tipCarry) { el.tipCarry.textContent = SHOW_CARRY_TIP ? ' · drag to carry' : ''; el.tipCarry.hidden = !SHOW_CARRY_TIP; }
    buildCoats();
    wire();
    let changed = false;
    S.onChange((next) => { changed = true; render(next); });
    const [s, where] = await Promise.all([
      S.load().catch((e) => { console.error('[Mochi] could not read settings:', errText(e)); return S.normalize(null); }),
      detectSite(),
      showShortcut(),
    ]);
    site = where;
    renderSite();
    if (!changed) render(s);
    else render(current);
    pingKitten();
    setInterval(pingKitten, PING_MS);   // live while the popup is open (it closes with the page)
    // enable transitions only after the first real render (no switch animation on open)
    requestAnimationFrame(() => requestAnimationFrame(() => el.body.classList.remove('preload')));
  }

  init();
})(globalThis.MochiKitten = globalThis.MochiKitten || {});
