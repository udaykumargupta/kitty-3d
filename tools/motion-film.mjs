// tools/motion-film.mjs — [motion] deterministic filmstrips / frame dumps with the real fur renderer (demo/motion.html lab).
// usage: node tools/motion-film.mjs <outDir> <seq>[,<seq>...] [--frames] [--fps=30] [--w=480 --h=300] [--cols=4]
//   seq names: walkSide walk34 cycleSide cycle34 sitStand turnFace
//              wander:<seed>[:side|34|wide|wide34|page]  (full click-wander-return; default side; page = the page
//              camera following the kitten like the real page canvas does)
//              (close / close34 = follow close-ups)
//              hover:<kind>[:front|34|side|page|roam]   (every hover action from the home sit; page = 10 deg, roam = 30 deg)
//   --T=<s>: hover film length (default 5.6); --dev: MochiKitten.__tricksDev (tricks kinds not yet READY)
//   [hover2 fix] --hf: anim.setHoverFace(true) first (the hover loop's face); --seed=<n> (default 3); kind cue-<name>:
//   anim.lifeCue(<name>) from the sit (cue-look = the loop's 'just looking at you' beat)
//   --frames: also write every frame (1/fps s apart) as PNG into <outDir>/<seq>/ for ffmpeg.
// Fixed dt 1/60, fixed seeds; no project files are written.
import { launch, fileUrl } from './chrome.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const POS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const OUT = path.resolve(POS[0] || 'artifacts/motion-film');
const SEQS = (POS[1] || 'walkSide').split(',');
const W = +(ARGS.w || 480), H = +(ARGS.h || 300), COLS = +(ARGS.cols || 4), FPS = +(ARGS.fps || 30);
mkdirSync(OUT, { recursive: true });

// sequences: built inside the page from a spec (cam, follow, setup, script, frames)
const DEFS = `
(() => {
  const DT = 1/60;
  const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  window.__log = [];
  const adv = (a, sec) => { for (let i = 0; i < Math.round(sec / DT); i++) a.update(DT); };
  // issue the next request whenever the animator is idle (hooked into update, so lab.step and lab.shoot agree)
  function chain(a, steps) {
    let k = 0; const u = a.update;
    a.update = (dt) => { if (k < steps.length && !a.busy) { const s = steps[k++]; a.request(s[0], s[1]); window.__log.push([+a.time.toFixed(2), s[0]]); } return u(dt); };
  }
  // camera yaw 0 looks at the kitten's face when it faces the viewer (= the page camera); a kitten walking along x
  // is then seen in profile
  const CAMS = {
    side: { yaw: 0, pitch: 0.1, dist: 105, target: [0, 6, 0], fov: 20 },
    side34: { yaw: 0.62, pitch: 0.16, dist: 105, target: [0, 6, 0], fov: 20 },
    wide: { yaw: 0, pitch: 0.08, dist: 175, target: [0, 5, 0], fov: 20 },
    wide34: { yaw: 0.5, pitch: 0.14, dist: 175, target: [0, 5, 0], fov: 20 },
    close: { yaw: 0, pitch: 0.1, dist: 55, target: [0, 5.5, 0], fov: 20 },
    close34: { yaw: 0.62, pitch: 0.14, dist: 55, target: [0, 5.5, 0], fov: 20 },
    profile: { yaw: Math.PI / 2, pitch: 0.1, dist: 55, target: [0, 5.5, 0], fov: 20 },
    front: { yaw: 0, pitch: 0.1, dist: 55, target: [0, 6, 0], fov: 20 },
    front34: { yaw: 0.62, pitch: 0.14, dist: 55, target: [0, 6, 0], fov: 20 },
    page: { yaw: 0, pitch: 10 * Math.PI / 180, dist: 68.3, target: [0, 6.5, 0], fov: 20 },
    roam: { yaw: 0, pitch: 30 * Math.PI / 180, dist: 68.3, target: [0, 6.5, 0], fov: 20 },
  };

  const S = lab.SEQUENCES;
  window.__mkSeq = (name) => {
    const [base, arg, camName] = name.split(':');
    if (base === 'walkSide' || base === 'walk34') return { title: 'sit -> walkTo +30 -> walkTo 0 -> sit', cam: base === 'walkSide' ? CAMS.side : CAMS.side34, follow: false, cx: 15,
      setup(a) { a.setPosition(0, 0); a.request('sit'); adv(a, 2); chain(a, [['walkTo', { x: 30, face: false }], ['walkTo', { x: 0 }], ['sit']]); }, T: 11 };
    if (base === 'cycleSide' || base === 'cycle34') return { title: 'walk cycle (follow)', cam: base === 'cycleSide' ? CAMS.close : CAMS.close34, follow: true,
      setup(a) { a.setBounds(-400, 400); a.setPosition(0, 0); a.request('walkTo', { x: 300, face: false }); adv(a, 2); }, T: 1 / 2.25, t0: 0 };
    if (base === 'sitStand') return { title: 'sit -> stand -> sit (profile)', cam: CAMS.profile, follow: true,
      setup(a) { a.setPosition(0, 0); a.request('sit'); adv(a, 2.5); chain(a, [['stand'], ['sit']]); }, T: 4.5 };
    if (base === 'turnFace') return { title: 'walk -> stop -> face viewer -> sit (3/4)', cam: CAMS.close34, follow: true,
      setup(a) { a.setPosition(0, 0); a.request('sit'); adv(a, 2); chain(a, [['walkTo', { x: 12 }], ['sit']]); }, T: 6 };
    if (base === 'wander') {
      const seed = +arg || 1, cam = camName === 'close' ? CAMS.close : camName === 'close34' ? CAMS.close34 : camName === '34' ? CAMS.side34 : camName === 'page' ? CAMS.page : camName === 'wide' ? CAMS.wide : camName === 'wide34' ? CAMS.wide34 : CAMS.side;
      return { title: 'wander seed ' + seed + ' (home 0, bounds -45..45)', cam, follow: camName === 'page' || camName === 'close' || camName === 'close34', cx: 0,
        setup(a) { a.setBounds(-45, 45); a.setPosition(0, 0); a.request('sit'); adv(a, 2.5); a.request('wander', { homeX: 0, seed, duration: 10, lookAt: [6, 14, 18] }).then((r) => window.__log.push(['wander', r, +a.time.toFixed(2)])); },
        T: 12.5 };
    }
    if (base === 'hover') {
      const kind = arg, cam = camName === 'roam' ? CAMS.roam : camName === 'page' ? CAMS.page : camName === 'side' ? CAMS.profile : camName === 'front' ? CAMS.front : CAMS.front34;
      return { title: 'hover: ' + kind, cam, follow: false, cx: 0,
        setup(a) { a.setBounds(-45, 45); a.setPosition(0, 0); a.request('sit'); adv(a, 2.5); ${ARGS.hf ? "if (a.setHoverFace) a.setHoverFace(true);" : ''}
          if (kind.startsWith('cue-')) { a.lifeCue(kind.slice(4), 1); return; }
          a.request(kind, { look: [5, 12, 18], seed: ${+(ARGS.seed || 3)}, x: 6, y: 10 }).then((r) => window.__log.push([kind, r, +a.time.toFixed(2)])); },
        T: ${+(ARGS.T || 5.6)} };
    }
    throw new Error('unknown seq ' + name);
  };
  return 1;
})()`;

const browser = await launch();
const summary = {};
try {
  const page = await browser.newPage(fileUrl('demo/motion.html') + '?freeze=1', { width: Math.max(1600, COLS * W), height: 1400, dpr: 1 });
  await page.waitFor('window.lab && window.lab.ready', { timeout: 30000 });
  if (ARGS.dev) await page.eval('MochiKitten.__tricksDev = true; 1');   // --dev: tricks kinds still READY false
  await page.eval(DEFS);
  if (ARGS.tune) await page.eval(`Object.assign(MochiKitten.Animator.TUNE, ${ARGS.tune}), 1`);
  await page.eval("(() => { const c = document.getElementById('trails'); c.checked = false; c.dispatchEvent(new Event('change')); return 1; })()");
  for (const name of SEQS) {
    const safe = name.replace(/[:]/g, '-');
    const t0 = Date.now();
    // strip: 12-16 frames across the sequence
    const r = JSON.parse(await page.eval(`(async () => {
      const spec = window.__mkSeq(${JSON.stringify(name)});
      const n = spec.T < 1 ? 12 : spec.T > 8 ? 16 : 12;
      const t0 = spec.t0 || 0;
      spec.frames = Array.from({ length: n }, (_, i) => t0 + (spec.T < 1 ? i * spec.T / n : 0.1 + i * (spec.T - 0.2) / (n - 1)));
      lab.SEQUENCES.__cur = spec; window.__log = [];
      const r = await lab.shoot('__cur', { cols: ${COLS}, cellW: ${W}, cellH: ${H} });
      return JSON.stringify({ ...r, log: window.__log });
    })()`, { timeout: 600000 }));
    const file = path.join(OUT, `${safe}.png`);
    await page.screenshot(file, { clip: { x: 0, y: 0, width: r.width, height: r.height } });
    summary[name] = { strip: file, frames: r.frames.map((f) => `${f.t}:${f.state}:${f.x}`).join(' '), log: r.log };
    console.log(name, '->', file, Date.now() - t0, 'ms');
    if (ARGS.frames) {
      const dir = path.join(OUT, safe); mkdirSync(dir, { recursive: true });
      // re-run the same deterministic sequence, grabbing the GL canvas every 1/FPS s
      await page.eval(`(() => { const spec = window.__mkSeq(${JSON.stringify(name)}); lab.SEQUENCES.__cur = spec; spec.frames = [0]; return 1; })()`);
      const n = Math.round((JSON.parse(await page.eval(`JSON.stringify({T: lab.SEQUENCES.__cur.T})`)).T) * FPS);
      await page.eval(`(async () => { await lab.shoot('__cur', { cols: 1, cellW: ${W}, cellH: ${H} }); return 1; })()`, { timeout: 120000 });
      for (let i = 0; i < n; i++) {
        const url = await page.eval(`(() => { lab.step(${1 / FPS}); lab.render(); const c = document.createElement('canvas'); c.width = ${W}; c.height = ${H}; const x = c.getContext('2d'); x.fillStyle = '#f6f3ee'; x.fillRect(0, 0, ${W}, ${H}); x.drawImage(document.getElementById('gl'), 0, 0, ${W}, ${H}); x.drawImage(document.getElementById('ov'), 0, 0, ${W}, ${H}); x.fillStyle = 'rgba(43,38,34,.8)'; x.font = '12px system-ui'; x.fillText(lab.info().t.toFixed(2) + 's ' + lab.anim.state, 8, 16); return c.toDataURL('image/png'); })()`);
        writeFileSync(path.join(dir, `f${String(i).padStart(4, '0')}.png`), Buffer.from(url.split(',')[1], 'base64'));
      }
      summary[name].frameDir = dir;
      console.log('  frames', n, dir);
    }
  }
} finally { await browser.close(); }
writeFileSync(path.join(OUT, 'film-log.json'), JSON.stringify(summary, null, 1));
