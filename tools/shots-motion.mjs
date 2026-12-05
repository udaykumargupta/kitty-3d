// tools/shots-motion.mjs — [motion] filmstrips of every motion sequence + the numeric motion report.
// usage: node tools/shots-motion.mjs <round-name> [seq1,seq2,...] [--no-report]
// writes artifacts/motion/<round>/<seq>.png and artifacts/motion/<round>/report.json
import { launch, fileUrl } from './chrome.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runReport } from './motion-report.mjs';

const round = process.argv[2] || 'dev';
const only = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3].split(',') : null;
const outDir = path.join('artifacts', 'motion', round);
mkdirSync(outDir, { recursive: true });
const ALL = ['walk', 'trot', 'walkFront', 'sitdown', 'standup', 'sitFront', 'loafsleep', 'groom', 'stretch', 'pounce', 'carried', 'drop', 'enter', 'pet', 'meow', 'batknead', 'turn'];
const seqs = only || ALL;

const browser = await launch();
const shots = {};
try {
  const page = await browser.newPage(fileUrl('demo/motion.html') + '?freeze=1', { width: 1700, height: 1400, dpr: 1 });
  await page.waitFor('window.lab && window.lab.ready', { timeout: 20000 });
  const renderer = await page.eval('lab.info().renderer');
  console.log('renderer:', renderer);
  for (const s of seqs) {
    const t0 = Date.now();
    const res = await page.eval(`lab.shoot(${JSON.stringify(s)}).then((r) => JSON.stringify(r))`, { timeout: 120000 });
    const r = JSON.parse(res);
    const file = path.join(outDir, `${s}.png`);
    await page.screenshot(file, { clip: { x: 0, y: 0, width: r.width, height: r.height } });
    shots[s] = { file, frames: r.frames };
    console.log(s.padEnd(10), file, `${Date.now() - t0} ms`, r.frames.map((f) => f.state).join(' '));
  }
  const probs = page.extensionProblems ? page.extensionProblems() : [];
  if (probs.length) console.log('page problems:', probs);
} finally {
  await browser.close();
}
let report = null;
if (!process.argv.includes('--no-report')) {
  report = runReport();
  console.log(JSON.stringify(report.summary, null, 1));
}
writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ round, shots, report }, null, 1));
