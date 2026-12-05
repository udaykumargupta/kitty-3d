#!/usr/bin/env node
// tools/shell-shots.mjs — [shell] dev tool: screenshots of the real popup page in light and dark mode.
//
//   node tools/shell-shots.mjs            → artifacts/shell/popup-*.png (+ a JSON line with the page heights)
//
// The popup is opened as a tab (chrome-extension://<id>/popup/popup.html) at 320 px wide. With
// ?tab=<id> it treats a served web page as "the current page", so the hide-on-site row is live.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, serve } from './chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'artifacts', 'shell');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const srv = await serve(OUT, { routes: { '/article': { body: '<!doctype html><title>Article</title><h1>Hello</h1>' } } });
  const browser = await launch({ extension: path.join(ROOT, 'extension') });
  const report = [];
  try {
    const id = browser.extensionId;
    await browser.extEval('MochiKitten.settings.save({})');
    const web = await browser.newPage(`${srv.url.replace('127.0.0.1', 'localhost')}/article`, { width: 900, height: 600 });
    const tabId = await browser.extEval(`chrome.tabs.query({}).then((ts) => ts.find((t) => (t.url || '').includes('/article')).id)`);
    const popupUrl = (q = '') => `chrome-extension://${id}/popup/popup.html${q}`;
    const page = await browser.newPage(popupUrl(`?tab=${tabId}`), { width: 320, height: 600, dpr: 2 });

    const shoot = async (name) => {
      await sleep(350);
      const h = await page.eval('Math.ceil(document.documentElement.getBoundingClientRect().height)');
      await page.setViewport({ width: 320, height: Math.max(h, 100), dpr: 2 });
      await sleep(120);
      const file = path.join(OUT, `popup-${name}.png`);
      await page.screenshot(file);
      await page.setViewport({ width: 320, height: 600, dpr: 2 });
      report.push({ name, height: h, file: path.relative(ROOT, file) });
    };

    for (const scheme of ['light', 'dark']) {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await browser.extEval(`MochiKitten.settings.save({ enabled: false, coat: 'ginger', size: 'medium', hiddenSites: [] })`);
      await shoot(`${scheme}-off`);
      await browser.extEval(`MochiKitten.settings.save({ enabled: true, coat: 'calico', size: 'large', sound: false })`);
      await shoot(`${scheme}-on`);
      await page.eval(`document.getElementById('advanced').open = true`);
      await page.eval(`document.getElementById('quality').querySelector('input[value=high]').focus()`);
      await shoot(`${scheme}-advanced`);
      await page.eval(`document.getElementById('advanced').open = false; document.activeElement.blur()`);
      await browser.extEval(`MochiKitten.settings.save({ hiddenSites: ['localhost'] })`);
      await shoot(`${scheme}-hidden-here`);
      await browser.extEval(`MochiKitten.settings.save({ hiddenSites: [], sound: true, coat: 'ginger', size: 'medium' })`);
    }

    // A popup opened over a non-web page: hide row disabled with an explanation.
    await page.goto(popupUrl());
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await shoot('light-browser-page');
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await shoot('dark-browser-page');

    // Keyboard focus ring check: tab through the first few controls.
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await page.eval('document.body.focus()');
    for (let i = 0; i < 3; i++) await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }).then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }));
    await shoot('light-focus');
    report.push({ focused: await page.eval('document.activeElement && (document.activeElement.id || document.activeElement.name || document.activeElement.tagName)') });
    report.push({ problems: page.extensionProblems() });
    await web.close();
  } finally {
    await browser.close();
    await srv.close();
  }
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
