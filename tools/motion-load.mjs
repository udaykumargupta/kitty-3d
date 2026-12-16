// tools/motion-load.mjs — [motion] dev helper: loads the classic extension scripts into a Node vm context.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export function loadMK(files = ['engine/math.js', 'kitten/skeleton.js', 'kitten/ik.js', 'kitten/gait.js', 'kitten/animator.js', 'kitten/kinds-rest.js', 'kitten/kinds-self.js', 'kitten/kinds-pet.js', 'kitten/kinds-carry.js', 'kitten/kinds-play.js', 'kitten/kinds-tricks-paws.js', 'kitten/kinds-tricks-up.js', 'kitten/kinds-tricks-body.js', 'kitten/kinds-tricks-face.js']) {
  const ctx = { console, performance, Promise, setTimeout, queueMicrotask };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, 'extension', f), 'utf8'), ctx, { filename: f });
  return ctx.MochiKitten;
}
