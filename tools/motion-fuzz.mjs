// tools/motion-fuzz.mjs — [motion] G3: N simulated minutes of random requests (incl. wander/walkPath/hover kinds, junk
// options, bounds/home changes, look targets) on the animator alone: no NaN, no stage-box violation outside carry/fall,
// every promise settles, never stuck busy (a final 'sit' resolves 'done'). G2: update() time percentiles + heap growth.
// usage: node --expose-gc tools/motion-fuzz.mjs [--minutes=10] [--seed=4321] [--core-only] [--kinds=a,b] [--tree=<dir>] [--kinds-dir=<dir>] [--verbose] [--trace=<file>]
//
// M3 B0 (TOOLS): data-driven.
//  - Scripts: every file of shared/settings.js HEAVY_SCRIPTS, in order (new pack files are picked up without a list edit).
//  - Kinds: the descriptor files tools/kinds/*.json (core, rest, self, pet, carry, play, then any other file A-Z).
//    core.json is the M2 fuzz list in its M2 order (an entry with fuzzWeight w appears w times in a row; default 1;
//    fuzzWeight 0 = not fuzzed). Core entries are ALWAYS requested, supported or not (rejection of unsupported/junk
//    kinds is part of the test) and use the M2 option generator, so with empty packs the random stream, and hence the
//    result, equals the M2 tool's.
//    Pack entries are requested only while anim.supports(kind) (otherwise reported under "pending"); their options come
//    from the descriptor's opts (one generator picked per request; literal values or {"$rand": [lo, hi]}, or
//    {"$int": [lo, hi]}, or {"$pick": [...]}) with p 0.1 the M2 junk object instead; "pre" requests run first, each
//    for its "run" seconds (default 2); the kind is then held for a random part of its "run" (p 0.35) or 0.1-3.6 s.
//  - anim.debug.kinds (when SEAM's loader is in): a ready pack kind with no descriptor is fuzzed with weight 1 and the M2
//    option generator and listed under "undescribed"; core kinds missing from core.json are listed under "unfuzzed".
//  --core-only: core.json only (the M2 baseline run). --kinds=a,b: pack descriptor kinds restricted to these names.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ARGS = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v === undefined ? true : v]; }));
const MIN = +(ARGS.minutes || 10), DT = 1 / 60;

// ---------------------------------------------------------------- loading (HEAVY_SCRIPTS) + descriptors
// --tree=<dir>: load extension/ from another tree (e.g. a frozen M2 snapshot); descriptors always come from this tree
export function loadHeavy(tree = ARGS.tree ? path.resolve(String(ARGS.tree)) : ROOT) {
  const ctx = { console, performance, Promise, setTimeout, queueMicrotask };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const run = (f) => vm.runInContext(fs.readFileSync(path.join(tree, 'extension', f), 'utf8'), ctx, { filename: f });
  run('shared/settings.js');
  const list = Array.from(ctx.MochiKitten.HEAVY_SCRIPTS || []);
  for (const f of list) run(f);
  return { MK: ctx.MochiKitten, scripts: list };
}
const PACK_ORDER = ['core', 'rest', 'self', 'pet', 'carry', 'play'];
// --kinds-dir=<dir>: read the descriptors from another folder (tool tests)
export function readDescriptors(dir = ARGS['kinds-dir'] ? path.resolve(String(ARGS['kinds-dir'])) : path.join(ROOT, 'tools', 'kinds')) {
  const out = [], errors = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch (e) { errors.push('no tools/kinds: ' + e.message); }
  files.sort((a, b) => { const ia = PACK_ORDER.indexOf(a), ib = PACK_ORDER.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b); });
  for (const f of files) {
    let arr;
    try { arr = JSON.parse(fs.readFileSync(path.join(dir, f + '.json'), 'utf8')); } catch (e) { errors.push(f + '.json: ' + e.message); continue; }
    if (!Array.isArray(arr)) { errors.push(f + '.json: not an array'); continue; }
    arr.forEach((e, i) => { if (!e || typeof e.kind !== 'string') errors.push(`${f}.json[${i}]: no kind`); else out.push(Object.assign({ file: f }, e)); });
  }
  return { entries: out, errors };
}
// option generator: literal, {"$rand":[lo,hi]}, {"$int":[lo,hi]}, {"$pick":[...]}, nested objects/arrays
export function genOpts(g, r) {
  if (Array.isArray(g)) return g.map((v) => genOpts(v, r));
  if (g && typeof g === 'object') {
    if (Array.isArray(g.$rand)) return g.$rand[0] + r() * (g.$rand[1] - g.$rand[0]);
    if (Array.isArray(g.$int)) return g.$int[0] + Math.floor(r() * (g.$int[1] - g.$int[0] + 1));
    if (Array.isArray(g.$pick)) return genOpts(g.$pick[Math.floor(r() * g.$pick.length)], r);
    const o = {}; for (const k of Object.keys(g)) o[k] = genOpts(g[k], r); return o;
  }
  return g;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) await main();

async function main() {
  const { MK, scripts } = loadHeavy();
  const { entries, errors } = readDescriptors();
  const a = MK.Animator.create({ seed: 77 });
  const r = MK.math.rng(+(ARGS.seed || 4321));
  const only = ARGS.kinds ? new Set(String(ARGS.kinds).split(',')) : null;
  const dk = a.debug && Array.isArray(a.debug.kinds) ? a.debug.kinds : null;   // [{ name, pack, ready }] once SEAM's loader is in
  // the weighted pick list: [{ kind, e (descriptor or null = M2 generator) }]
  const LIST = [], pending = [], described = new Set();
  for (const e of entries) {
    described.add(e.kind);
    const w = e.fuzzWeight === undefined ? 1 : Math.max(0, Math.floor(+e.fuzzWeight || 0));
    if (e.file === 'core') { for (let i = 0; i < w; i++) LIST.push({ kind: e.kind, e: null }); continue; }
    if (ARGS['core-only'] || (only && !only.has(e.kind))) continue;
    if (!a.supports(e.kind)) { pending.push(e.file + ':' + e.kind); continue; }
    for (let i = 0; i < w; i++) LIST.push({ kind: e.kind, e });
  }
  const undescribed = [], unfuzzed = [];
  if (dk && !ARGS['core-only']) {
    for (const k of dk) {
      if (described.has(k.name)) continue;
      if (k.pack && k.pack !== 'core') { if (k.ready && !only) { LIST.push({ kind: k.name, e: null }); undescribed.push(k.pack + ':' + k.name); } }
      else unfuzzed.push(k.name);
    }
  }
  const junk = [NaN, Infinity, -Infinity, undefined, null, 1e9, -1e9, 'x'];
  const val = (s, c = 0) => (r() < 0.06 ? junk[Math.floor(r() * junk.length)] : c + (r() - 0.5) * s);
  const m2Opts = () => ({ x: val(100, 60), y: val(20, 10), homeX: val(100, 60), seed: Math.floor(r() * 1e6), duration: r() < 0.1 ? val(30) : 10, look: r() < 0.5 ? [val(100, 60), val(20, 10), 18] : undefined,
    points: r() < 0.9 ? [[val(100, 60), 0], [val(100, 60), 0]] : 'junk', dur: val(3), lookAt: [val(100, 60), 12, 18], kind: 'mew' });
  a.setBounds(13, 120); a.setPosition(60, 0);
  let nan = 0, box = 0, frames = 0, requested = 0, settled = 0, t = 0, next = 0;
  const B = a.BOX, times = [], boxBy = {}, nanBy = {}, boxKind = {};
  const counts = {}, queue = [];
  let curKind = 'sit';
  const TR = ARGS.trace ? [] : null;   // --trace=<file>: requests + a pose line every 10 frames (to diff two trees)
  const req = (k, o) => { counts[k] = (counts[k] || 0) + 1; curKind = k; if (TR) TR.push(`${frames} req ${k} ${JSON.stringify(o)}`); a.request(k, o).then(() => { settled++; }); requested++; };
  while (t < MIN * 60) {
    if (t >= next) {
      if (queue.length) { const q = queue.shift(); req(q.kind, q.o); next = t + q.hold; }
      else {
        const pick = LIST[Math.floor(r() * LIST.length)], k = pick.kind, e = pick.e;
        if (!e) {   // M2 path: identical random stream to the M2 tool
          const o = m2Opts();
          req(k, r() < 0.04 ? undefined : o);
          next = t + (k === 'wander' && r() < 0.6 ? 6 + r() * 8 : 0.1 + r() * 3.5);
        } else {
          const gens = Array.isArray(e.opts) && e.opts.length ? e.opts : [{}];
          const mk = () => (r() < 0.1 ? m2Opts() : genOpts(gens[Math.floor(r() * gens.length)], r));
          for (const p of Array.isArray(e.pre) ? e.pre : []) if (p && typeof p.request === 'string') queue.push({ kind: p.request, o: p.opts ? genOpts(p.opts, r) : undefined, hold: +p.run > 0 ? +p.run : 2 });
          const run = +e.run > 0 ? +e.run : 4;
          const hold = r() < 0.35 ? run * (0.3 + 0.7 * r()) : 0.1 + r() * 3.5;
          queue.push({ kind: k, o: mk(), hold });
          const q = queue.shift(); req(q.kind, q.o); next = t + q.hold;
        }
      }
    }
    if (r() < 0.004) a.setBounds(val(60, 15), val(60, 110));
    if (r() < 0.004) a.setBounds(13, 120);
    if (r() < 0.004) a.setHome(val(100, 60));
    if (r() < 0.01) a.setLookTarget(r() < 0.3 ? null : [val(100, 60), val(30, 10), 18]);
    if (r() < 0.05) a.dragTo(val(100, 60), val(30, 15));
    const t0 = performance.now();
    a.update(r() < 0.01 ? val(0.2, 0.02) : DT);
    times.push(performance.now() - t0);
    t += DT; frames++;
    const p = a.pose;
    let bad = false; for (const v of p.rot) if (!Number.isFinite(v)) { bad = true; break; } for (const v of p.pos) if (!Number.isFinite(v)) { bad = true; break; }
    if (bad) { nan++; nanBy[curKind] = (nanBy[curKind] || 0) + 1; }
    const st = a.state;
    if (st !== 'carried' && st !== 'fall' && st !== 'land') { const e = a.extents(); if (e.minX < B.minX || e.maxX > B.maxX || e.minY < B.minY || e.maxY > B.maxY) { box++; if (TR) TR.push(`${frames} BOX ${st} ${e.minX.toFixed(2)} ${e.maxX.toFixed(2)} ${e.minY.toFixed(2)} ${e.maxY.toFixed(2)}`); boxBy[st] = [+(e.minX).toFixed(1), +(e.maxX).toFixed(1), +(e.minY).toFixed(1), +(e.maxY).toFixed(1)]; boxKind[curKind] = (boxKind[curKind] || 0) + 1; } }
    if (TR && frames >= +(ARGS['trace-from'] || 1e12) && frames <= +(ARGS['trace-to'] || 0)) { const e = a.extents(), R = a.debug.R; TR.push(`${frames} F ${st} busy=${a.busy} post=${a.posture} x=${a.position.x.toFixed(3)} y=${a.position.y.toFixed(3)} ext=${e.minX.toFixed(2)},${e.maxX.toFixed(2)},${e.minY.toFixed(2)},${e.maxY.toFixed(2)} carried=${R.carried} air=${R.air} drop=${R.dropping}`); }
    if (TR && frames % 10 === 0) { const W = a.world; let h = 0; for (let i = 0; i < W.length; i++) h = (h * 31 + Math.round(W[i] * 1e4)) | 0; TR.push(`${frames} ${st} x=${a.position.x.toFixed(4)} y=${a.position.y.toFixed(4)} h=${h}`); }
    if (frames % 60 === 0) await null;   // let promises settle
  }
  a.setBounds(13, 120);
  let finalRes = null; a.request('sit').then((x) => { finalRes = x; });
  for (let i = 0; i < 60 * 12 && !finalRes; i++) { a.update(DT); await null; }
  await null;
  times.sort((x, y) => x - y);
  const q = (f) => +times[Math.min(times.length - 1, Math.floor(f * times.length))].toFixed(4);
  // heap growth over 3000 updates while wandering
  const b = MK.Animator.create({ seed: 5 }); b.setBounds(13, 120); b.setPosition(60, 0); b.request('wander', { homeX: 60, seed: 3 });
  for (let i = 0; i < 120; i++) b.update(DT);
  // repair: warm up first (JIT code + first-request caches count as heap), then average 4 windows of 3000 updates
  for (let i = 0; i < 3000; i++) { b.update(DT); if (i % 600 === 599) b.request('wander', { homeX: 60, seed: 7 + i }); }
  let h0 = 0, h1 = 0;
  if (global.gc) { global.gc(); h0 = process.memoryUsage().heapUsed; }
  for (let i = 0; i < 12000; i++) { b.update(DT); if (i % 600 === 599) b.request('wander', { homeX: 60, seed: i }); }
  if (global.gc) { global.gc(); h1 = process.memoryUsage().heapUsed; h1 = h0 + (h1 - h0) / 4; }
  const out = { minutes: MIN, frames, requested, settled, nanFrames: nan, boxViolations: box, boxBy, finalSit: finalRes, busyAfter: a.busy, state: a.state,
    updateMs: { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) }, heapGrowthKBper3000: global.gc ? +((h1 - h0) / 1024).toFixed(1) : 'run with --expose-gc', counts };
  // M3 additions (after the M2 fields so the M2 prefix of the line stays comparable)
  out.m3 = { scripts: scripts.length, kindsSource: dk ? 'anim.debug.kinds + descriptors' : 'descriptors (no anim.debug.kinds yet)', listSize: LIST.length, pending, undescribed, unfuzzed, descriptorErrors: errors, nanByKind: nanBy, boxByKind: boxKind };
  console.log(JSON.stringify(out));
  if (TR) fs.writeFileSync(String(ARGS.trace), TR.join('\n') + '\n');
  if (ARGS.verbose && pending.length) console.error('pending (supports() false):', pending.join(' '));
  if (errors.length) console.error('descriptor errors:', errors.join('; '));
  const fail = nan || box || finalRes !== 'done' || a.busy || settled < requested - 1 || errors.length > 0;   // a broken descriptor file fails the run
  process.exit(fail ? 1 : 0);
}
