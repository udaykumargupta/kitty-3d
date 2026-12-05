// tools/motion-readability.mjs — [motion M2, AN0/AN4/AN6] page-scale readability of every hover kind + the cruise walk.
// Renders demo/motion.html's real fur kitten at the DEFAULT PAGE FRAMING (canvas 384x240 css, dpr 2, default camera
// = view.setCamera(null), root-stripped pose like the page canvas that follows the kitten), life frozen
// (anim.debug.lifeScale = 0), and measures the quantities of artifacts/motion-m2/plan/readability-thresholds.json.
// usage: node tools/motion-readability.mjs <outDir> [--kinds=dance,bat,...|all] [--seeds=1-10|1,3] [--strips=page,close,dark] [--kinds-dir=<dir>] [--mask-every=6]
//        [--walk] [--json=<file>] [--thr=<thresholds.json>] [--dev (play kinds before ready)]
//
// Definitions (css px at the page framing; "sit" = the same run's settled home sit right before the request):
//   liftPx(paw)      = projY(paw.x, 0, paw.z) - projY(paw)             (height above the floor point under it, in px)
//   pawToMouthCm     = min 3D distance of the active fore paw (fingers joint) to the mouth (midpoint of chin tip and nose tip)
//   pawLiftPx        = max over the action of liftPx - liftPx in the sit (knead, pawLifts: max over the fore paws)
//   pawAboveFloorPx  = max liftPx of the active fore paw (bat, groom)
//   pawOutsideSitSilhouettePx = max over frames of the horizontal distance of the active paw joint beyond the
//                      rendered sit silhouette (alpha mask of the home-sit render, same row); 0 if inside
//   strikes/licks/presses/lifts = hysteresis peak counts (prominence given per kind below)
//   strikeOutS       = 15-90 % rise time of each strike's fast rise (from where the paw speed last exceeded 0.5 px/frame)
//   vis              = fraction of the active phase's frames (active paw lift > 50 % of its max) in which
//                      view.hitTest at the projected paw returns a bone of the same leg
//   archCm           = max over frames of spine2's height above the shoulder(upperArm)-hip(thigh) joint line (world cm)
//   foreExtMin       = median min(L,R) fore extension (shoulder->wrist / (l1+l2)) over arch frames (>= 80 % of max) with all paws planted
//   rootRisePx       = max projected rise of the root; allPawsAirS = longest run with no paw planted and root y > 0.05
//   lateralPerHopPx  = min over hops of |root dx| * pxPerCm between take-off and landing
//   silhouetteHeightGainPx = max over frames of (floor - topmost projected body point) minus the sit's
//   headRollDeg      = max |roll of the head's lateral axis vs the horizontal| minus the sit's
//   chestDropPx      = max projected drop of the front of the thorax (neck joint) vs the sit; rumpAboveChestCm = max(pelvis y - chest y) (world cm)
//   forePawForwardPx = max 2D projected displacement of a fore paw vs the sit
//   holdS            = longest run with chestDrop >= 85 % of its max (stretch)
//   walk bellyGapPx  = side-on cruise walk, page framing: alpha-mask column midway between the fore and hind paw
//                      pairs, floor row minus the lowest opaque pixel above it (mean over sampled frames)
//
// M3 B0 (TOOLS): data-driven. Kinds and threshold rows come from the descriptor files tools/kinds/*.json (the M2 rows
// live unchanged in core.json; the M2 thresholds file is only read with --thr=<file>, as a cross-check).
//   row = { metric, min? | max? | in?: [lo, hi], tol?, each?, at?: s | window?: [t0, t1], agg?: max|min|mean|median|range|final }
//   - A row with no at/window/agg on a core kind uses the M2 kind-specific value above when the M2 code computes one for
//     that kind (bat/groom pawAboveFloorPx = the ACTIVE fore paw, etc.); everything else uses the metric table below.
//   - at = the value at that time (s after the main request, after any "pre" requests); window = [t0, t1] s, agg over
//     it (default max over the whole run). tol widens in/min/max; each = every element of an array metric must pass.
//   Metric table (css px at the page framing unless named otherwise; "vs sit" = minus the same run's settled home sit):
//     eyeAperturePx      max over the eyes of projected eye height (2 x lid-bone length along the head's up axis) x
//                        (1 - renderer lid closure smoothstep(0.15, 0.9, (upperLidAngle - lowerLidAngle) / 1.36)) - a
//                        model of the rendered opening (0 when the shader closes the lids), not a pixel count
//     lidClosure         that closure (0 open .. 1 shut), min over the eyes
//     mouthOpenPx        projected chin-tip to nose-tip distance vs sit      jawRad   animator jaw parameter (rad)
//     chinDropPx         chin tip (jaw tail) projected drop vs sit (+ = lower on screen)
//     pawAboveFloorPx    max over the four paws of the height above the floor point under it (generic; see above)
//     silhouetteHeightPx alpha-mask height floor row - top opaque row (sampled every --mask-every frames, default 6 =
//                        10 fps; joint projection fallback when no mask was sampled)
//     silhouetteWidthPx  widest alpha-mask row (sampled like the height)
//     earTipTravelPx     max over the ears of the ear-tip displacement vs sit;  earTipYPx  mean ear-tip row (use agg range)
//     rumpAboveWithersPx scapula joint row - pelvis joint row (+ = rump higher than the withers)
//     headDropPx         head joint drop vs sit;  headYPx  head joint row (use agg range for nods)
//     rootRisePx         root height above its floor point;  chestDropPx  neck joint drop vs sit
//     pelvisXPx          pelvis column, root-stripped (agg range = swing);  tailTipTravelPx  tail tip displacement vs sit
//     bodyRollDeg        |roll of the hip line| (deg);  pawsUpPx  max paw lift (= M2 roll pawsUpPx)
//   M4 (A-PLAY) wiggle-window metrics: whole-run values computed over the frames whose play phase (anim.debug.play.phase,
//   recorded as ex.php) is in row.phase (default ['wiggle']); all frames when the kind reports no such phase. They replace
//   M2's buttWiggleAmpPx, which took pelvis.x over every frame (the 4 cm hop alone gave 27 px):
//     rumpSwayPx         half the peak-to-peak of the pelvis column (root-stripped) in the window (±px; ≥ 5 = 10 px p-p)
//     tailTipSwayPx      peak-to-peak of the tail tip column in the window
//     foreHopPx          max fore-paw lift above its floor point minus the sit's (whole run)
//     allPawsAirS        longest run of frames with no paw planted and root y > 0.05 cm (whole run, s)
//     pounceForwardPx    max 2D displacement of a fore paw vs the sit (whole run)
//     crouchDropPx       = chestDropPx (neck joint drop vs the sit)
//   Kinds whose descriptor comes from a pack file run __rdRunD: opts = the entry's "readabilityOpts" or its first "opts"
//   generator (resolved with the seed), "pre" requests first, then always "run" s of frames (durS = when the task
//   stopped being busy, or "run"; a kind that resolves early shows its follow-up idle in the later frames),
//   life frozen unless "readabilityLife" (0..1). A pack kind with supports() false is reported "pending" (not run).
import { launch, fileUrl } from './chrome.mjs';
import { writeFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const POS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const OUT = path.resolve(POS[0] || 'artifacts/motion-m2/anim/readability');
mkdirSync(OUT, { recursive: true });
const THR = ARGS.thr ? JSON.parse(readFileSync(ARGS.thr, 'utf8')) : { pxPerCm: 9.6, kinds: {} };   // 9.6 css px per cm at the default page framing
// descriptors: tools/kinds/*.json (core, rest, self, pet, carry, play, then others A-Z); --kinds-dir=<dir> for tool tests
const KDIR = ARGS['kinds-dir'] ? path.resolve(String(ARGS['kinds-dir'])) : new URL('./kinds/', import.meta.url).pathname;
const PACK_ORDER = ['core', 'rest', 'self', 'pet', 'carry', 'play'];
const DESC = [], DERR = [];
for (const f of readdirSync(KDIR).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5)).sort((a, b) => { const ia = PACK_ORDER.indexOf(a), ib = PACK_ORDER.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b); })) {
  let arr; try { arr = JSON.parse(readFileSync(path.join(KDIR, f + '.json'), 'utf8')); } catch (e) { DERR.push(f + '.json: ' + e.message); continue; }
  if (!Array.isArray(arr)) { DERR.push(f + '.json: not an array'); continue; }
  for (const e of arr) if (e && typeof e.kind === 'string' && Array.isArray(e.readability) && e.readability.length) DESC.push(Object.assign({ file: f }, e));
}
// --thr given: its kinds table replaces the core rows (the M2 cross-check); pack rows are unaffected
if (ARGS.thr) for (const d of DESC) if (d.file === 'core' && THR.kinds[d.kind]) d.thr = THR.kinds[d.kind];
const ALLK = [...new Set(DESC.map((d) => d.kind))];   // M4: a pack row overrides the core row of the same kind (run once)
const KINDS = !ARGS.kinds || ARGS.kinds === 'all' ? ALLK : ARGS.kinds === 'none' ? [] : ARGS.kinds.split(',');
const MASK_EVERY = ARGS['mask-every'] !== undefined ? +ARGS['mask-every'] : 6;
const parseSeeds = (s) => { if (!s) return [1, 2, 3, 4, 5]; if (s.includes('-')) { const [a, b] = s.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); } return s.split(',').map(Number); };
const SEEDS = parseSeeds(ARGS.seeds);
const STRIPS = ARGS.strips ? String(ARGS.strips).split(',') : [];

const PAGE_JS = `
(() => {
  const MK = MochiKitten, S = MK.Skeleton, sk = S.get(), I = sk.index, DT = 1 / 60;
  const view = lab.view, glc = document.getElementById('gl');
  const stage = document.getElementById('stage');
  stage.style.display = 'block'; stage.style.position = 'fixed'; stage.style.left = '0px'; stage.style.top = '0px';
  stage.style.width = '384px'; stage.style.height = '240px';
  window.dispatchEvent(new Event('resize'));
  const rpose = S.createPose(sk);
  const PTS = ['pelvis', 'spine2', 'chest', 'scapulaL', 'head', 'eyeL', 'eyeR', 'upperArmL', 'upperArmR', 'handL', 'handR', 'fingersL', 'fingersR', 'thighL', 'thighR', 'footL', 'footR', 'toesL', 'toesR', 'tail1', 'tail4', 'neck'];
  const TIPS = ['earL', 'earR', 'jaw', 'head'];   // bone tails (ear tips, mouth)
  const PAWB = ['fingersL', 'fingersR', 'toesL', 'toesR'];
  const LEGSET = [['handL', 'fingersL', 'forearmL'], ['handR', 'fingersR', 'forearmR'], ['footL', 'toesL', 'shinL'], ['footR', 'toesR', 'shinR']];
  const CAM = { close: { yaw: 0.62, pitch: 0.14, dist: 55, target: [0, 5.5, 0], fov: 20 }, side: { yaw: Math.PI / 2, pitch: 0.1, dist: 55, target: [0, 5.5, 0], fov: 20 } };
  const tv = [0, 0, 0];
  function poseIn(a) { S.copyPose(rpose, a.pose); rpose.pos[0] -= a.position.x; view.setPose(rpose); view.setGround(0); }
  function proj(x, y, z) { const r = view.project([x, y, z]); return [r[0], r[1]]; }
  function frame(a, ox, hit) {
    const W = a.world, o = {}, g = MK.IK.legIndex(sk);
    o.t = a.time; o.x = a.position.x; o.y = a.position.y; o.yaw = a.facing; o.st = a.state;
    o.p = {}; o.w = {};
    for (const n of PTS) { const k = 16 * I[n]; o.p[n] = proj(W[k + 12] - ox, W[k + 13], W[k + 14]); o.w[n] = [W[k + 12] - ox, W[k + 13], W[k + 14]]; }
    for (const n of TIPS) { S.tailWorld(sk, W, I[n], tv); o.p[n + 'Tip'] = proj(tv[0] - ox, tv[1], tv[2]); o.w[n + 'Tip'] = [tv[0] - ox, tv[1], tv[2]]; }
    o.floor = PAWB.map((n) => { const k = 16 * I[n]; return proj(W[k + 12] - ox, 0, W[k + 14])[1]; });
    o.rootP = proj(a.position.x - ox, a.position.y, 0)[1]; o.root0 = proj(a.position.x - ox, 0, 0)[1];
    const c = a.contacts(); o.pl = c.map((q) => (q.planted ? 1 : 0));
    o.ext = [0, 1, 2, 3].map((i) => { const u = 16 * g[i].upper, d = 16 * (i === 0 ? I.handL : i === 1 ? I.handR : i === 2 ? I.footL : I.footR); return Math.hypot(W[u + 12] - W[d + 12], W[u + 13] - W[d + 13], W[u + 14] - W[d + 14]) / (g[i].l1 + g[i].l2); });
    const h = 16 * I.head; o.roll = Math.asin(Math.max(-1, Math.min(1, W[h + 1]))) * 180 / Math.PI;
    o.lid = a.debug.cur[a.debug.P.lidU];
    o.ex = extras(a, ox);
    if (hit) { o.hn = []; o.vis = PAWB.map((n, i) => { const q = o.p[n]; const r = view.hitTest(q[0], q[1]); const nm = r && (r.bone || r.name); o.hn.push(nm || '-'); return nm && LEGSET[i].includes(nm) ? 1 : 0; }); }
    return o;
  }
  // M3 (TOOLS) extras for the metric table; stored as o.ex, never in o.p/o.x (the M2 topY/metrics read those)
  const lidLen = {};
  function lidAngle(a, nm) { const q = a.pose.rot, k = 4 * I[nm]; return 2 * Math.atan2(q[k], q[k + 3]); }
  function extras(a, ox) {
    const W = a.world, x = {};
    let ap = 0, cl = 1;
    for (const s of ['L', 'R']) {
      // the renderer's own lid-closure term (shaders.js: smoothstep(0.15, 0.9, (upper - lower) / 1.36)) times the projected eye height
      const c = Math.min(1, Math.max(0, ((lidAngle(a, 'lidUpper' + s) - lidAngle(a, 'lidLower' + s)) / 1.36 - 0.15) / 0.75)), cs = c * c * (3 - 2 * c);
      const e = 16 * I['eye' + s], h = 16 * I.head;
      if (!lidLen[s]) { S.tailWorld(sk, W, I['lidUpper' + s], tv); lidLen[s] = Math.hypot(tv[0] - W[16 * I['lidUpper' + s] + 12], tv[1] - W[16 * I['lidUpper' + s] + 13], tv[2] - W[16 * I['lidUpper' + s] + 14]); }
      const r = lidLen[s], ux = W[h + 4] * r, uy = W[h + 5] * r, uz = W[h + 6] * r;
      const p1 = proj(W[e + 12] - ox + ux, W[e + 13] + uy, W[e + 14] + uz), p2 = proj(W[e + 12] - ox - ux, W[e + 13] - uy, W[e + 14] - uz);
      const hpx = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
      ap = Math.max(ap, hpx * (1 - cs)); cl = Math.min(cl, cs);
    }
    x.eyeAp = ap; x.lidCl = cl;
    const pd = a.debug.play; x.php = pd && pd.kind ? pd.phase : '';   // M4 (A-PLAY): the running play kind's phase (wiggle windows)
    S.tailWorld(sk, W, I.tail4, tv); x.tailTip = proj(tv[0] - ox, tv[1], tv[2]);
    x.jaw = a.debug.cur[a.debug.P.jaw];
    return x;
  }
  function maskTopWidth() {
    const c = document.createElement('canvas'); c.width = 384; c.height = 240; const x = c.getContext('2d');
    x.drawImage(glc, 0, 0, 384, 240); const d = x.getImageData(0, 0, 384, 240).data; let top = -1, wid = 0, bot = -1;
    for (let y = 0; y < 240; y++) { let a = -1, b = -1; for (let i = 0; i < 384; i++) if (d[4 * (y * 384 + i) + 3] > 128) { if (a < 0) a = i; b = i; } if (a >= 0) { if (top < 0) top = y; bot = y; wid = Math.max(wid, b - a + 1); } }
    return [top, wid, bot];
  }
  function mask() {
    const c = document.createElement('canvas'); c.width = 384; c.height = 240; const x = c.getContext('2d');
    x.drawImage(glc, 0, 0, 384, 240); const d = x.getImageData(0, 0, 384, 240).data; const rows = [];
    for (let y = 0; y < 240; y++) { let a = -1, b = -1; for (let i = 0; i < 384; i++) if (d[4 * (y * 384 + i) + 3] > 128) { if (a < 0) a = i; b = i; } rows.push([a, b]); }
    return rows;
  }
  function colLowest(xc) {
    const c = document.createElement('canvas'); c.width = 384; c.height = 240; const x = c.getContext('2d');
    x.drawImage(glc, 0, 0, 384, 240); const d = x.getImageData(Math.round(xc), 0, 1, 240).data; const ys = [];
    for (let y = 0; y < 240; y++) if (d[4 * y + 3] > 128) ys.push(y);
    return ys;
  }
  function setup(seed, opts) {
    const a = lab.reset(seed); a.setBounds(-45, 45); a.setPosition(0, 0); a.debug.lifeScale = 0;
    if (opts && opts.reduced) {}
    a.request('sit'); for (let i = 0; i < 150; i++) a.update(DT);
    return a;
  }
  // run one hover kind; returns frames + resolve info
  window.__rdRun = (kind, seed) => {
    view.setCamera(null);
    const a = setup(seed);
    poseIn(a); view.render(); const sitMask = mask(); const sit = frame(a, a.position.x, false);
    let res = null; const t0 = a.time;
    a.request(kind, { look: [5, 12, 18], seed, x: 6, y: 10 }).then((r) => { res = [r, a.time - t0]; });
    const fr = [];
    for (let i = 0; i < 60 * 8; i++) {
      a.update(DT); poseIn(a); fr.push(frame(a, a.position.x, true));
      if (i > 2 && !a.busy) break;   // the promise resolves asynchronously; busy is synchronous
    }
    return { sit, sitMask, frames: fr, end: { x: a.position.x, yaw: a.facing, posture: a.posture, state: a.state } };
  };
  // M3 (TOOLS): descriptor runner. pre = [{ request, opts, run }]; frames start at the main request; maskEvery > 0
  // renders every maskEvery-th frame and stores the alpha-mask top row / width (ex.top, ex.wid, ex.bot) for the mask metrics
  window.__rdRunD = (kind, seed, opts, pre, runS, life, maskEvery) => {
    view.setCamera(null);
    const a = setup(seed);
    poseIn(a); view.render(); const sitMask = mask(); const sit = frame(a, a.position.x, false); { const m = maskTopWidth(); sit.ex.top = m[0]; sit.ex.wid = m[1]; sit.ex.bot = m[2]; }
    a.debug.lifeScale = life;
    for (const p of pre || []) { a.request(p.request, p.opts); const n = Math.round(60 * (p.run > 0 ? p.run : 2)); for (let i = 0; i < n; i++) a.update(DT); }
    let res = null; const t0 = a.time;
    a.request(kind, opts).then((r) => { res = [r, a.time - t0]; });
    const fr = [], N = Math.round(60 * runS); let doneAt = -1;
    for (let i = 0; i < N; i++) {
      a.update(DT); poseIn(a);
      const f = frame(a, a.position.x, false);
      if (maskEvery > 0 && i % maskEvery === 0) { view.render(); const m = maskTopWidth(); f.ex.top = m[0]; f.ex.wid = m[1]; f.ex.bot = m[2]; }
      fr.push(f);
      if (doneAt < 0 && i > 2 && !a.busy) doneAt = i + 1;   // pack kinds run the full "run" s; durS = when the task stopped being busy
    }
    return { sit, sitMask, frames: fr, doneAt, end: { x: a.position.x, yaw: a.facing, posture: a.posture, state: a.state } };
  };
  window.__rdStrip = (kind, seed, mode, n, T, opts, pre) => {
    const cam = mode === 'close' ? CAM.close : null; view.setCamera(cam);
    const a = setup(seed); const bg = mode === 'dark' ? '#1d1b19' : '#f6f3ee';
    for (const p of pre || []) { a.request(p.request, p.opts); const m = Math.round(60 * (p.run > 0 ? p.run : 2)); for (let i = 0; i < m; i++) a.update(DT); }
    a.request(kind, opts === undefined ? { look: [5, 12, 18], seed, x: 6, y: 10 } : opts);
    const cols = 4, rows = Math.ceil(n / cols), cv = document.createElement('canvas'); cv.width = cols * 384; cv.height = rows * 240 + 24;
    const x = cv.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, cv.width, cv.height);
    x.fillStyle = mode === 'dark' ? '#eee' : '#2b2622'; x.font = '600 14px system-ui'; x.fillText(kind + ' seed ' + seed + ' (' + (mode === 'close' ? 'close 3/4' : 'page framing 384x240, 1x css') + ')', 8, 17);
    let t = 0;
    for (let k = 0; k < n; k++) {
      const tt = (k + 0.5) * T / n; while (t < tt) { a.update(DT); t += DT; }
      poseIn(a); view.render();
      const cx = (k % cols) * 384, cy = 24 + Math.floor(k / cols) * 240;
      x.drawImage(glc, cx, cy, 384, 240); x.strokeStyle = 'rgba(128,128,128,.3)'; x.strokeRect(cx + 0.5, cy + 0.5, 383, 239);
      x.fillStyle = mode === 'dark' ? '#ccc' : '#555'; x.font = '11px system-ui'; x.fillText(t.toFixed(2) + 's ' + a.state, cx + 6, cy + 14);
    }
    view.setCamera(null);
    return cv.toDataURL('image/png');
  };
  // cruise walk side-on at the page framing: belly gap + filmstrip
  window.__rdWalk = (seed, wantStrip) => {
    view.setCamera(null);
    const a = lab.reset(seed); a.setBounds(-400, 400); a.setPosition(0, 0); a.debug.lifeScale = 0;
    a.request('walkTo', { x: 300, face: false });
    for (let i = 0; i < 90; i++) a.update(DT);
    const gaps = []; const cols = 4, n = 8; const cv = document.createElement('canvas'); cv.width = cols * 384; cv.height = 2 * 240 + 24;
    const x = cv.getContext('2d'); x.fillStyle = '#f6f3ee'; x.fillRect(0, 0, cv.width, cv.height); x.fillStyle = '#2b2622'; x.font = '600 14px system-ui'; x.fillText('cruise walk seed ' + seed + ' (page framing, 1x css)', 8, 17);
    for (let k = 0; k < 24; k++) {
      for (let i = 0; i < 5; i++) a.update(DT);
      poseIn(a); view.render();
      const W = a.world, ox = a.position.x;
      const fx = 0.5 * (W[16 * I.fingersL + 12] + W[16 * I.fingersR + 12]) - ox, hx = 0.5 * (W[16 * I.toesL + 12] + W[16 * I.toesR + 12]) - ox;
      const mid = 0.5 * (proj(fx, 0, 0)[0] + proj(hx, 0, 0)[0]); const floorY = proj(0.5 * (fx + hx), 0, 0)[1];
      const ys = colLowest(mid).filter((y) => y < floorY - 1);
      // lowest opaque run above the floor that belongs to the body: the topmost run's bottom edge
      let bottom = -1; for (let j = 0; j < ys.length; j++) { if (j > 0 && ys[j] !== ys[j - 1] + 1) break; bottom = ys[j]; }
      gaps.push(bottom >= 0 ? floorY - bottom : null);
      if (wantStrip && k < n) { const cx = (k % cols) * 384, cy = 24 + Math.floor(k / cols) * 240; x.drawImage(glc, cx, cy, 384, 240); x.strokeStyle = 'rgba(0,0,0,.15)'; x.beginPath(); x.moveTo(cx + mid, cy); x.lineTo(cx + mid, cy + 240); x.stroke(); }
    }
    return { gaps, walk: JSON.parse(JSON.stringify(a.debug.walk)), strip: wantStrip ? cv.toDataURL('image/png') : null };
  };
  return 1;
})()`;

// ---------------------------------------------------------------- metrics (node side)
const PX = THR.pxPerCm;
function peaks(arr, prom) {
  let n = 0, hi = false, mn = Infinity, mx = -Infinity; const at = [];
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!hi) { if (v < mn) mn = v; if (v > mn + prom) { hi = true; mx = v; n++; at.push(i); } }
    else { if (v > mx) { mx = v; at[at.length - 1] = i; } if (v < mx - prom) { hi = false; mn = v; } }
  }
  return { n, at };
}
const lift = (f, k) => f.floor[k] - f.p[['fingersL', 'fingersR', 'toesL', 'toesR'][k]][1];
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function longestRun(fr, pred) { let best = 0, run = 0; for (const f of fr) { if (pred(f)) { run++; if (run > best) best = run; } else run = 0; } return best / 60; }
function activeFore(r) { const m = [0, 1].map((k) => Math.max(...r.frames.map((f) => lift(f, k)))); return m[0] >= m[1] ? 0 : 1; }
const HITS = {};
function visOf(r, k) { const mx = Math.max(...r.frames.map((f) => lift(f, k))), base = lift(r.sit, k); const act = r.frames.filter((f) => lift(f, k) - base > 0.5 * (mx - base)); for (const f of act) if (!f.vis[k]) HITS[f.hn[k]] = (HITS[f.hn[k]] || 0) + 1; return act.length ? act.reduce((s, f) => s + f.vis[k], 0) / act.length : 0; }
function topY(f) { return Math.min(...Object.values(f.p).map((q) => q[1])); }

function metrics(kind, r) {
  const F = r.frames, sit = r.sit, m = { durS: +(F.length / 60).toFixed(2), endDx: +r.end.x.toFixed(2), endYawDeg: +(r.end.yaw * 180 / Math.PI).toFixed(1), endPosture: r.end.posture };
  const fore = activeFore(r), fn = fore === 0 ? 'fingersL' : 'fingersR';
  if (kind === 'dance' || kind === 'pounceInPlace') {
    m.rootRisePx = Math.max(...F.map((f) => f.root0 - f.rootP));
    m.allPawsAirS = longestRun(F, (f) => f.pl.every((v) => !v) && f.y > 0.05);
    const hops = []; let t0 = -1;
    F.forEach((f, i) => { const air = f.y > 0.05; if (air && t0 < 0) t0 = i; if (!air && t0 >= 0) { hops.push({ dx: Math.abs(f.x - F[t0].x) * PX, yaw: Math.abs(F[t0].yaw) * 180 / Math.PI, dz: 0 }); t0 = -1; } });
    const side = hops.filter((h) => h.dx > 0.3 * PX); m.hops = hops.length; m.pronks = hops.length - side.length; m.lateralPerHopPx = side.length ? Math.min(...side.map((h) => h.dx)) : 0;
    m.yawAtHopDeg = hops.length ? [Math.min(...hops.map((h) => h.yaw)), Math.max(...hops.map((h) => h.yaw))] : null;
    const arch = (f) => { const S = f.w.upperArmL, H = f.w.thighL, M = f.w.spine2; const sx = S[0] - H[0], sy = S[1] - H[1], sz = S[2] - H[2]; const L2 = sx * sx + sy * sy + sz * sz || 1; const t = ((M[0] - H[0]) * sx + (M[1] - H[1]) * sy + (M[2] - H[2]) * sz) / L2; return M[1] - (H[1] + t * sy); };
    const ar = F.map(arch); m.archCm = Math.max(...ar); m.archSitCm = arch(sit);
    const amax = m.archCm; const peakF = F.filter((f, i) => ar[i] >= 0.8 * amax && f.y < 0.05);
    // stilt legs: the MEDIAN fore extension over arch frames with every paw planted (between hops; the take-off crouch and
    // landing absorb are excluded by design) — reported as foreExtMin for the thresholds file; p10 for information
    const fe = peakF.filter((f) => f.pl.every((v) => v)).map((f) => Math.min(f.ext[0], f.ext[1])).sort((a, b) => a - b);
    m.foreExtMin = fe.length ? fe[Math.floor(fe.length / 2)] : 0; m.foreExtP10 = fe.length ? fe[Math.floor(fe.length * 0.1)] : 0;
    m.silhouetteHeightGainPx = Math.max(...F.map((f) => f.root0 - topY(f))) - (sit.root0 - topY(sit));
    if (kind === 'pounceInPlace') {
      m.crouchDropPx = Math.max(...F.map((f) => f.p.chest[1] - sit.p.chest[1]));
      m.pounceForwardPx = Math.max(...F.map((f) => Math.max(d2(f.p.fingersL, sit.p.fingersL), d2(f.p.fingersR, sit.p.fingersR))));
      const sway = F.map((f) => f.p.pelvis[0]); m.buttWiggleAmpPx = (Math.max(...sway) - Math.min(...sway)) / 2;
    }
  }
  if (kind === 'bat' || kind === 'groom') {
    m.activePaw = fn; m.pawAboveFloorPx = Math.max(...F.map((f) => lift(f, fore)));
    m.vis = visOf(r, fore);
  }
  if (kind === 'bat') {
    let out = 0;
    for (const f of F) { const q = f.p[fn]; const row = r.sitMask[Math.max(0, Math.min(239, Math.round(q[1])))]; if (row[0] < 0) { out = Math.max(out, 30); continue; } const o = Math.max(row[0] - q[0], q[0] - row[1], 0); if (o > out) out = o; }
    m.pawOutsideSitSilhouettePx = out;
    const ex = F.map((f) => d2(f.p[fn], sit.p[fn]) + lift(f, fore) * 0.0);
    const pk = peaks(ex, 1.5 * PX); m.strikes = pk.n; if (ARGS.series) console.log('series', ex.map((v) => v.toFixed(0)).join(' '), 'peaks', pk.at.join(','));
    // outward time: from the last local minimum before each peak to the peak
    // strike out time = 15 %..90 % rise time of each peak above its preceding local minimum
    m.strikeOutS = pk.at.map((i) => { let j = i; while (j > 0 && ex[j - 1] > ex[i] - 3) j--; while (j > 0 && ex[j - 1] < ex[j] - 0.5) j--; const lo = ex[j], hi = ex[i]; let b = i; while (b > j && ex[b - 1] >= lo + 0.9 * (hi - lo)) b--; let a = b; while (a > j && ex[a - 1] >= lo + 0.15 * (hi - lo)) a--; return +((b - a + 1) / 60).toFixed(3); });
  }
  if (kind === 'groom') {
    const mouth = (f) => [0, 1, 2].map((k) => 0.5 * (f.w.jawTip[k] + f.w.headTip[k]));   // mouth = midway between the chin tip and the nose tip
    const dm = F.map((f) => d3(f.w[fn], mouth(f))); m.pawToMouthCm = Math.min(...dm);
    const near = F.map((f, i) => (dm[i] < 1.5 ? -dm[i] : -1.5));   // licks: head nods onto the paw while it is within 1.5 cm of the mouth
    const lk = peaks(near, 0.25); m.licks = lk.n; if (ARGS.series) console.log('dist', dm.map((v) => v.toFixed(2)).join(' '));
    m.lickHz = lk.at.length > 1 ? (lk.at.length - 1) / ((lk.at[lk.at.length - 1] - lk.at[0]) / 60) : 0;
    const eye = F.map((f) => Math.min(f.p.eyeL[1], f.p.eyeR[1]) - f.p[fn][1]);
    m.wipePawPastEyeLinePx = Math.max(...eye);
    m.wipes = peaks(eye, 10).n;
  }
  if (kind === 'stretch') {
    const cd = F.map((f) => f.p.neck[1] - sit.p.neck[1]); m.chestDropPx = Math.max(...cd);   // chest = front of the thorax (neck joint)
    m.rumpAboveChestCm = Math.max(...F.map((f) => f.w.pelvis[1] - f.w.chest[1]));
    m.forePawForwardPx = Math.max(...F.map((f) => Math.max(d2(f.p.fingersL, sit.p.fingersL), d2(f.p.fingersR, sit.p.fingersR))));
    const hold = F.filter((f, i) => cd[i] >= 0.85 * m.chestDropPx);
    m.hindExtMin = hold.length ? Math.min(...hold.map((f) => Math.min(f.ext[2], f.ext[3]))) : 0;
    let best = 0, run = 0; for (const v of cd) { if (v >= 0.85 * m.chestDropPx) { run++; best = Math.max(best, run); } else run = 0; } m.holdS = best / 60;
  }
  if (kind === 'knead' || kind === 'pawLifts') {
    const l = [0, 1].map((k) => F.map((f) => lift(f, k) - lift(sit, k)));
    m.pawLiftPx = Math.max(...l[0], ...l[1]);
    const c = kind === 'knead' ? 'presses' : 'lifts'; m[c] = peaks(l[0], 0.5 * PX).n + peaks(l[1], 0.5 * PX).n;
    const cx = F.map((f) => f.p.chest[0]), cy = F.map((f) => f.p.chest[1]);
    if (kind === 'knead') m.bodyRockPx = Math.max((Math.max(...cx) - Math.min(...cx)) / 2, (Math.max(...cy) - Math.min(...cy)) / 2);
    else m.chestBobPx = Math.max(...cy) - Math.min(...cy);
    const k = Math.max(...l[0]) >= Math.max(...l[1]) ? 0 : 1; m.vis = visOf(r, k);
  }
  if (kind === 'headTilt') {
    m.headRollDeg = Math.max(...F.map((f) => Math.abs(f.roll - sit.roll)));
    m.earTipMovePx = Math.max(...F.map((f) => Math.max(d2(f.p.earLTip, sit.p.earLTip), d2(f.p.earRTip, sit.p.earRTip))));
  }
  if (kind === 'slowBlink') { m.lidClose = Math.max(...F.map((f) => f.lid)); m.headDipPx = Math.max(...F.map((f) => f.p.head[1] - sit.p.head[1])); }
  if (kind === 'wiggle') {
    const sway = F.map((f) => f.p.pelvis[0]); m.rumpSwayPx = (Math.max(...sway) - Math.min(...sway)) / 2;
    m.foreHopPx = Math.max(...F.map((f) => Math.max(lift(f, 0) - lift(sit, 0), lift(f, 1) - lift(sit, 1))));
  }
  if (kind === 'roll') {
    m.bodyRollDeg = Math.max(...F.map((f) => { const a = f.w.thighL, b = f.w.thighR; return Math.abs(Math.atan2(a[1] - b[1], Math.hypot(a[0] - b[0], a[2] - b[2]))) * 180 / Math.PI; }));
    m.pawsUpPx = Math.max(...F.map((f) => Math.max(lift(f, 0), lift(f, 1), lift(f, 2), lift(f, 3))));
  }
  for (const k of Object.keys(m)) if (typeof m[k] === 'number') m[k] = +m[k].toFixed(3);
  return m;
}
function check(kind, m) {   // M2 thresholds-object check (only with --thr; kept verbatim for the cross-check)
  const t = THR.kinds[kind]; if (!t) return [];
  const fails = [];
  for (const [k, v] of Object.entries(t)) {
    if (k === 'durS') { if (!(m.durS >= v[0] - 0.05 && m.durS <= v[1] + 0.05)) fails.push(`durS ${m.durS} not in ${v}`); continue; }
    if (k === 'yawSideOnDeg') { if (!m.yawAtHopDeg || m.yawAtHopDeg[0] < v[0] || m.yawAtHopDeg[1] > v[1]) fails.push(`yawAtHop ${JSON.stringify(m.yawAtHopDeg)} not in ${v}`); continue; }
    if (k === 'strikeOutS') { if (!m.strikeOutS || m.strikeOutS.some((s) => s < v[0] - 0.02 || s > v[1] + 0.02)) fails.push(`strikeOutS ${JSON.stringify(m.strikeOutS)} not in ${v}`); continue; }
    if (k === 'pawToMouthCm') { if (!(m.pawToMouthCm <= v)) fails.push(`pawToMouthCm ${m.pawToMouthCm} > ${v}`); continue; }   // a maximum
    const mv = m[k];
    if (mv === undefined) { fails.push(`${k} not measured`); continue; }
    if (Array.isArray(v)) { if (mv < v[0] || mv > v[1]) fails.push(`${k} ${mv} not in ${v}`); } else if (mv < v) fails.push(`${k} ${mv} < ${v}`);
  }
  return fails;
}

// ---------------------------------------------------------------- M3 metric table (per frame; null = not available)
const ear2 = (f, sit) => Math.max(d2(f.p.earLTip, sit.p.earLTip), d2(f.p.earRTip, sit.p.earRTip));
const MT = {
  eyeAperturePx: (f) => f.ex.eyeAp,
  lidClosure: (f) => f.ex.lidCl,
  jawRad: (f) => f.ex.jaw,
  mouthOpenPx: (f, sit) => d2(f.p.jawTip, f.p.headTip) - d2(sit.p.jawTip, sit.p.headTip),
  chinDropPx: (f, sit) => f.p.jawTip[1] - sit.p.jawTip[1],
  pawAboveFloorPx: (f) => Math.max(lift(f, 0), lift(f, 1), lift(f, 2), lift(f, 3)),
  pawsUpPx: (f) => Math.max(lift(f, 0), lift(f, 1), lift(f, 2), lift(f, 3)),
  silhouetteHeightPx: (f) => (f.ex.top !== undefined ? (f.ex.top >= 0 ? f.root0 - f.ex.top : 0) : f.root0 - topY(f)),
  silhouetteWidthPx: (f) => (f.ex.wid !== undefined ? f.ex.wid : null),
  earTipTravelPx: ear2,
  earTipYPx: (f) => 0.5 * (f.p.earLTip[1] + f.p.earRTip[1]),
  rumpAboveWithersPx: (f) => f.p.scapulaL[1] - f.p.pelvis[1],
  headDropPx: (f, sit) => f.p.head[1] - sit.p.head[1],
  headYPx: (f) => f.p.head[1],
  rootRisePx: (f) => f.root0 - f.rootP,
  chestDropPx: (f, sit) => f.p.neck[1] - sit.p.neck[1],
  pelvisXPx: (f) => f.p.pelvis[0],
  tailTipTravelPx: (f, sit) => d2(f.ex.tailTip, sit.ex.tailTip),
  bodyRollDeg: (f) => { const a = f.w.thighL, b = f.w.thighR; return Math.abs(Math.atan2(a[1] - b[1], Math.hypot(a[0] - b[0], a[2] - b[2]))) * 180 / Math.PI; },
};
MT.crouchDropPx = MT.chestDropPx;
const MASKM = new Set(['silhouetteHeightPx', 'silhouetteWidthPx']);
const WM = {   // M4 (A-PLAY) window metrics: (frames in the window, all frames, sit) → value
  rumpSwayPx: (w) => { const v = w.map((f) => f.p.pelvis[0]); return v.length ? (Math.max(...v) - Math.min(...v)) / 2 : null; },
  tailTipSwayPx: (w) => { const v = w.map((f) => f.ex.tailTip[0]); return v.length ? Math.max(...v) - Math.min(...v) : null; },
  foreHopPx: (w, F, sit) => Math.max(...F.map((f) => Math.max(lift(f, 0) - lift(sit, 0), lift(f, 1) - lift(sit, 1)))),
  allPawsAirS: (w, F) => longestRun(F, (f) => f.pl.every((v) => !v) && f.y > 0.05),
  pounceForwardPx: (w, F, sit) => Math.max(...F.map((f) => Math.max(d2(f.p.fingersL, sit.p.fingersL), d2(f.p.fingersR, sit.p.fingersR)))),
};
function aggregate(vals, agg) {
  const v = vals.filter((x) => x !== null && x !== undefined && Number.isFinite(x)); if (!v.length) return null;
  if (agg === 'min') return Math.min(...v); if (agg === 'mean') return v.reduce((s, x) => s + x, 0) / v.length;
  if (agg === 'median') { const q = v.slice().sort((a, b) => a - b); return q[Math.floor(q.length / 2)]; }
  if (agg === 'range') return Math.max(...v) - Math.min(...v); if (agg === 'final') return v[v.length - 1];
  return Math.max(...v);
}
function rowValue(row, r, m) {
  const generic = row.at !== undefined || row.window || row.agg;
  if (!generic && m && m[row.metric] !== undefined) return m[row.metric];
  if (row.metric === 'durS') return m ? m.durS : +((r.doneAt > 0 ? r.doneAt : r.frames.length) / 60).toFixed(2);
  const F = r.frames;
  if (WM[row.metric] && !generic) {
    const ph = Array.isArray(row.phase) ? row.phase : row.phase ? [row.phase] : ['wiggle'];
    let w = F.filter((f) => f.ex && ph.includes(f.ex.php)); if (!w.length) w = F;
    return WM[row.metric](w, F, r.sit);
  }
  const fn = MT[row.metric]; if (!fn) return undefined;
  if (row.at !== undefined) {
    let i = Math.max(0, Math.min(F.length - 1, Math.round(60 * row.at) - 1));
    if (MASKM.has(row.metric)) { let best = -1; for (let j = 0; j < F.length; j++) if (F[j].ex.top !== undefined && (best < 0 || Math.abs(j - i) < Math.abs(best - i))) best = j; if (best >= 0) i = best; }
    if (60 * row.at > F.length + 1) return null;   // the run ended (task resolved) before "at"
    return fn(F[i], r.sit);
  }
  const w = row.window || [0, Infinity]; const lo = Math.max(0, Math.round(60 * w[0])), hi = Math.min(F.length, Math.round(60 * w[1]));
  const sel = []; for (let i = lo; i < hi; i++) { if (MASKM.has(row.metric) && F[i].ex.top === undefined) continue; sel.push(fn(F[i], r.sit)); }
  return aggregate(sel, row.agg || 'max');
}
function checkRows(rows, r, m) {
  const fails = [], vals = {};
  for (const row of rows) {
    const key = row.metric + (row.at !== undefined ? '@' + row.at : row.window ? '@' + row.window.join('-') : '') + (row.agg ? ':' + row.agg : '');
    let v = rowValue(row, r, m); if (typeof v === 'number') v = +v.toFixed(3);
    vals[key] = v; const tol = +row.tol || 0;
    if (v === undefined) { fails.push(`${key} not measured`); continue; }
    if (v === null) { fails.push(`${key} not available`); continue; }
    const one = (x) => (row.in ? x >= row.in[0] - tol && x <= row.in[1] + tol : true) && (row.min !== undefined ? x >= row.min - tol : true) && (row.max !== undefined ? x <= row.max + tol : true);
    const ok = Array.isArray(v) ? (row.each ? v.every(one) : false) : one(v);
    if (!ok) fails.push(`${key} ${JSON.stringify(v)} not ${row.in ? 'in ' + row.in : ''}${row.min !== undefined ? ' >= ' + row.min : ''}${row.max !== undefined ? ' <= ' + row.max : ''}`);
  }
  return { fails, vals };
}
// seeded option generator (same grammar as motion-fuzz: literal, $rand, $int, $pick)
function rngOf(seed) { let x = (seed * 2654435761) >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
function genOpts(g, r) {
  if (Array.isArray(g)) return g.map((v) => genOpts(v, r));
  if (g && typeof g === 'object') {
    if (Array.isArray(g.$rand)) return g.$rand[0] + r() * (g.$rand[1] - g.$rand[0]);
    if (Array.isArray(g.$int)) return g.$int[0] + Math.floor(r() * (g.$int[1] - g.$int[0] + 1));
    if (Array.isArray(g.$pick)) return genOpts(g.$pick[Math.floor(r() * g.$pick.length)], r);
    const o = {}; for (const k of Object.keys(g)) o[k] = genOpts(g[k], r); return o;
  }
  return g;
}

const browser = await launch();
const report = { kinds: {}, walk: null, pending: [], descriptorErrors: DERR };
try {
  const page = await browser.newPage(fileUrl('demo/motion.html') + '?freeze=1', { width: 1600, height: 900, dpr: 2 });
  await page.waitFor('window.lab && window.lab.ready', { timeout: 30000 });
  if (ARGS.dev) await page.eval('MochiKitten.__playDev = true, lab.reset(), 1');   // M4 (A-PLAY): run play kinds before they are ready (lab only)
  await page.eval(PAGE_JS);
  if (ARGS.tune) await page.eval(`Object.assign(MochiKitten.Animator.TUNE, ${ARGS.tune}), 1`);
  for (const kind of KINDS) {
    const d = DESC.find((x) => x.kind === kind && x.file !== 'core') || DESC.find((x) => x.kind === kind);
    if (!d) { console.log(kind, 'no descriptor with readability rows - skipped'); continue; }
    const sup = await page.eval(`lab.anim.supports(${JSON.stringify(kind)})`);
    const isCore = d.file === 'core';
    if (!sup && !isCore) { report.pending.push(d.file + ':' + kind); console.log(kind, `(${d.file}) pending: supports() false`); continue; }
    const needMask = d.readability.some((row) => MASKM.has(row.metric) && (row.at !== undefined || row.window || row.agg || !isCore));
    const rows = [];
    for (const seed of SEEDS) {
      let r, m = null, opts, pre;
      if (isCore && !needMask) {
        r = JSON.parse(await page.eval(`JSON.stringify(window.__rdRun(${JSON.stringify(kind)}, ${seed}))`, { timeout: 120000 }));
        m = metrics(kind, r);
      } else {
        const rr = rngOf(seed);
        const g = d.readabilityOpts !== undefined ? d.readabilityOpts : Array.isArray(d.opts) && d.opts.length ? d.opts[0] : isCore ? { look: [5, 12, 18], seed, x: 6, y: 10 } : {};
        opts = genOpts(g, rr); pre = (d.pre || []).map((p) => ({ request: p.request, opts: p.opts ? genOpts(p.opts, rr) : undefined, run: +p.run || 2 }));
        const runS = +d.run > 0 ? +d.run : 8;
        r = JSON.parse(await page.eval(`JSON.stringify(window.__rdRunD(${JSON.stringify(kind)}, ${seed}, ${JSON.stringify(opts)}, ${JSON.stringify(pre)}, ${runS}, ${+d.readabilityLife || 0}, ${needMask ? MASK_EVERY : 0}))`, { timeout: 300000 }));
        if (isCore) m = metrics(kind, r);
      }
      const c = d.thr ? { fails: check(kind, m), vals: {} } : checkRows(d.readability, r, m);
      const out = { seed, pass: c.fails.length === 0, fails: c.fails, vals: c.vals, m, end: r.end };
      rows.push(out);
      console.log(kind, 's' + seed, sup ? '' : '(supports=false)', c.fails.length ? 'FAIL ' + c.fails.join('; ') : 'PASS', JSON.stringify(m || c.vals));
    }
    report.kinds[kind] = { file: d.file, supports: sup, pass: rows.filter((x) => x.pass).length, n: rows.length, rows };
    for (const mode of STRIPS) {
      const T = Math.min(isCore ? 6 : 60, Math.max(...rows.map((x) => (x.m ? x.m.durS : x.end ? 0 : 0) || +d.run || 6)) + 0.3);
      const so = isCore ? '' : `, ${JSON.stringify(genOpts(d.readabilityOpts !== undefined ? d.readabilityOpts : (d.opts || [{}])[0], rngOf(SEEDS[0])))}, ${JSON.stringify((d.pre || []).map((p) => ({ request: p.request, opts: p.opts, run: +p.run || 2 })))}`;
      const url = await page.eval(`window.__rdStrip(${JSON.stringify(kind)}, ${SEEDS[0]}, ${JSON.stringify(mode)}, 12, ${T}${so})`, { timeout: 300000 });
      const f = path.join(OUT, `${kind}-${mode}-s${SEEDS[0]}.png`); writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); console.log('  strip', f);
    }
  }
  if (ARGS.walk) {
    const ws = [];
    for (const seed of SEEDS.slice(0, 3)) {
      const r = JSON.parse(await page.eval(`JSON.stringify(window.__rdWalk(${seed}, ${seed === SEEDS[0]}))`, { timeout: 120000 }));
      const g = r.gaps.filter((x) => x !== null); const mean = g.reduce((s, x) => s + x, 0) / Math.max(1, g.length);
      ws.push({ seed, bellyGapPx: +mean.toFixed(2), min: Math.min(...g), max: Math.max(...g), walk: r.walk });
      if (r.strip) { const f = path.join(OUT, `walk-page-s${seed}.png`); writeFileSync(f, Buffer.from(r.strip.split(',')[1], 'base64')); console.log('  strip', f); }
      console.log('walk s' + seed, 'bellyGapPx', mean.toFixed(2), JSON.stringify(r.walk));
    }
    report.walk = { seeds: ws, bellyGapPx: +(ws.reduce((s, x) => s + x.bellyGapPx, 0) / ws.length).toFixed(2) };
    console.log('WALK bellyGapPx mean', report.walk.bellyGapPx);
  }
} finally { await browser.close(); }
if (ARGS.hits) console.log('occluders', JSON.stringify(HITS));
for (const [k, v] of Object.entries(report.kinds)) console.log('SUMMARY', k, `${v.pass}/${v.n}`, v.supports ? '' : '(not supported)', v.file);
for (const k of report.pending) console.log('SUMMARY', k, 'pending');
if (DERR.length) console.log('DESCRIPTOR ERRORS', DERR.join('; '));
writeFileSync(ARGS.json || path.join(OUT, 'readability.json'), JSON.stringify(report, null, 1));
// repair2: a FAIL row of an M3+ (pack) kind fails the run (it used to exit 0 with FAIL rows printed). Core (M2) rows
// must stay unchanged, not pass (M2 groom is 0/5 by baseline): they are listed and gate only with --strict.
const packFail = Object.entries(report.kinds).filter(([, v]) => v.file !== 'core' && v.pass < v.n).map(([k, v]) => `${k} ${v.pass}/${v.n}`);
const coreFail = Object.entries(report.kinds).filter(([, v]) => v.file === 'core' && v.pass < v.n).map(([k, v]) => `${k} ${v.pass}/${v.n}`);
if (coreFail.length) console.log('M2 baseline rows failing (not gating; --strict gates them):', coreFail.join(', '));
if (packFail.length) console.log('GATE FAIL (pack kinds):', packFail.join(', '));
if (DERR.length || packFail.length || (ARGS.strict && coreFail.length)) process.exitCode = 1;
