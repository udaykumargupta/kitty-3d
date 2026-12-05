// dev: load demo/viewer.html for every coat x quality, report GL errors and page errors.
import { launch, fileUrl } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const V = fileUrl(path.join(HERE, '..', 'demo/viewer.html'));
const coats = ['ginger', 'brown-tabby', 'calico', 'white', 'black', 'tuxedo', 'siamese', 'silver-tabby'];
const qs = (process.argv[2] || 'hero,high,medium,low').split(',');
const poses = (process.argv[3] || 'stand').split(',');
const b = await launch();
let bad = 0;
try {
  for (const q of qs) for (const pose of poses) for (const coat of coats) {
    const p = await b.newPage(`${V}?coat=${coat}&quality=${q}&pose=${pose}&w=400&h=300&dpr=2&ui=0&freeze=1`, { width: 400, height: 300, dpr: 2 });
    try {
      await p.waitFor('window.viewer && window.viewer.ready', { timeout: 20000 }).catch(() => {});
      const r = await p.eval(`(()=>{const gl=document.getElementById('c').getContext('webgl2');window.viewer.render();const e=[];let x;while((x=gl.getError())!==0&&e.length<8)e.push(x);const s=window.viewer.view.stats();return {e, lost: gl.isContextLost(), tri:s.triangles, strands:s.strands};})()`);
      const errs = p.errors.map((e) => e.text).concat(p.console.filter((c) => c.type === 'error' || /GL_|WebGL/.test(c.text)).map((c) => c.text));
      const ok = !r.e.length && !r.lost && !errs.length;
      if (!ok) bad++;
      console.log(`${ok ? 'ok ' : 'BAD'} ${q} ${pose} ${coat} glErr=${JSON.stringify(r.e)} tri=${r.tri} strands=${r.strands} ${errs.slice(0, 3).join(' | ')}`);
    } finally { await p.close(); }
  }
} finally { await b.close(); }
console.log(bad ? `FAIL ${bad}` : 'ALL OK');
