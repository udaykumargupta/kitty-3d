// tools/motion-perf.mjs — [motion] G1: GPU time of the page canvas (384x240 css, dpr 2) per quality for animator poses:
// the home sit, a walking side-on pose (mid-wander), a U-turn pose and the dance arch. Timer-query minimum + median over
// N frames, measured twice per pose (the machine may be busy: judge by the minimum). Also the JS cost of
// anim.update() + view.setPose(). usage: node tools/motion-perf.mjs [--frames=300] [--passes=5] [--quality=medium,high,low]
// M2 (AN8): the poses are interleaved within each pass (sit, walk, U-turn, dance, stretch, bat, pounce, ...), so a busy
// machine slows every pose of a pass alike; per pose: min over passes, median of the per-pass minima, and per-pass delta vs the sit.
import { launch, fileUrl } from './chrome.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const N = +(ARGS.frames || 300), PASSES = +(ARGS.passes || 5), QUALS = String(ARGS.quality || 'medium,high,low').split(',');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = ['kitten/ik.js', 'kitten/gait.js', 'kitten/animator.js', 'kitten/kinds-rest.js', 'kitten/kinds-self.js', 'kitten/kinds-pet.js', 'kitten/kinds-carry.js', 'kitten/kinds-play.js', 'kitten/kinds-tricks-paws.js', 'kitten/kinds-tricks-up.js', 'kitten/kinds-tricks-body.js', 'kitten/kinds-tricks-face.js'].map((f) => readFileSync(path.join(ROOT, 'extension', f), 'utf8')).join('\n;\n');

const browser = await launch();
const out = {};
try {
  for (const quality of QUALS) {
    const page = await browser.newPage(fileUrl('demo/viewer.html') + '?' + new URLSearchParams({ ui: '0', freeze: '1', coat: 'ginger', pose: 'sit', framing: 'default', w: 384, h: 240, bg: 'article', quality }), { width: 960, height: 600, dpr: 2 });
    try {
      await page.waitFor('window.viewer && window.viewer.ready', { timeout: 20000 });
      await page.eval(`(() => { if (!window.MochiKitten.Animator) (0, eval)(${JSON.stringify(SRC)}); return !!window.MochiKitten.Animator; })()`);
      out[quality] = await page.eval(`(async () => {
        const MK = window.MochiKitten, S = MK.Skeleton, v = window.viewer.view;
        const DT = 1 / 60, adv = (a, s) => { for (let i = 0; i < Math.round(s / DT); i++) a.update(DT); };
        const grab = (a) => { const p = S.createPose(S.get()); S.copyPose(p, a.pose); p.pos[0] = 0; return p; };
        const poses = {};
        let a = MK.Animator.create({ seed: 3 }); a.setBounds(-60, 60); a.setPosition(0, 0); a.request('sit'); adv(a, 3); poses.sit = grab(a);
        a.request('wander', { homeX: 0, seed: 1, duration: 10 }); adv(a, 2.5); poses.walkSide = grab(a);
        // U-turn: advance until the wander reports a turn and the body faces the viewer within 30°
        for (let i = 0; i < 600 && !(a.state === 'turn' && Math.abs(a.facing) < 0.5); i++) a.update(DT); poses.uturn = grab(a);
        a = MK.Animator.create({ seed: 3 }); a.setBounds(-60, 60); a.setPosition(0, 0); a.request('sit'); adv(a, 3); a.request('dance', { seed: 1 }); adv(a, 1.4); poses.danceArch = grab(a);
        const kindPose = (kind, sec, nm) => { const b = MK.Animator.create({ seed: 3 }); b.setBounds(-60, 60); b.setPosition(0, 0); b.request('sit'); adv(b, 3); if (!b.supports || b.supports(kind)) { b.request(kind, { seed: 1, side: 1 }); adv(b, sec); poses[nm] = grab(b); } };
        kindPose('stretch', 1.6, 'stretchBow'); kindPose('bat', 1.2, 'batRear'); kindPose('pounceInPlace', 1.5, 'pounceCrouch'); kindPose('groom', 1.5, 'groomLick');
        // JS cost: update + setPose while wandering
        a = MK.Animator.create({ seed: 4 }); a.setBounds(-60, 60); a.setPosition(0, 0); a.request('wander', { homeX: 0, seed: 2 });
        const js = []; for (let i = 0; i < 600; i++) { const t0 = performance.now(); const p = a.update(DT); v.setPose(p); js.push(performance.now() - t0); }
        js.sort((x, y) => x - y);
        const res = { canvas: [v.canvas.width, v.canvas.height], jsUpdateSetPoseMs: { p50: +js[300].toFixed(3), p99: +js[594].toFixed(3) }, poses: {} };
        const med = (q) => { const s = q.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
        const names = Object.keys(poses), per = {};
        for (const n of names) per[n] = [];
        for (let pass = 0; pass < ${PASSES}; pass++) for (const name of names) {
          v.setPose(poses[name]); v.gpuTimer(true);
          const g = [];
          for (let i = 0; i < ${N} + 10; i++) { v.render(); await new Promise((r) => requestAnimationFrame(r)); if (i >= 10 && v.timer.last != null) g.push(v.timer.last); }
          v.gpuTimer(false);
          per[name].push({ min: +Math.min(...g).toFixed(3), median: +med(g).toFixed(3), n: g.length });
        }
        for (const name of names) {
          const mins = per[name].map((r) => r.min);
          res.poses[name] = { min: +Math.min(...mins).toFixed(3), medOfMins: +med(mins).toFixed(3), dSitPerPass: mins.map((m, k) => +(m - per.sit[k].min).toFixed(3)), passes: per[name] };
        }
        return res;
      })()`, { timeout: 600000 });
      console.log(quality, JSON.stringify(out[quality]));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
