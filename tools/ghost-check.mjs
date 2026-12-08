// Check that a page's loading placeholders have the same layout as the loaded page, so
// nothing jumps when the data arrives.
//
//   node tools/ghost-check.mjs <page> [--hash "a=TSLA"] [--width 1400] [--height 1000]
//                              [--select "main > *, .card, .card-h, h1, h2, canvas, footer"] [--tolerance 1]
//
// Loads the page twice: once with every data download held forever (so it stays on its
// placeholders) and once normally. Compares the position and size of the selected elements
// and lists any that moved. Widths are only compared for containers (main's children, cards,
// canvases): a heading or label is allowed to be wider or narrower than its placeholder
// text, as long as nothing around it moves. Screenshots of both are saved in tools/out/ghost-check/.
// Exits with code 1 if anything moved by more than --tolerance pixels.

import path from 'node:path';
import { serve, chrome, sleep, args, OUT } from './lib.mjs';

const a = args();
const page = a._[0] || 'index.html';
const select = a.select || 'main > *, .card, .card-h, h1, h2, canvas, footer';
const tol = +(a.tolerance ?? 1);
const WIDTH_FOR = 'main > *, .card, canvas';
const out = path.join(OUT, 'ghost-check');
const server = await serve();
const url = server.url + page + (a.hash ? '#' + a.hash : '');

// any fetch of data/ never answers, so the page stays on its placeholders
const HOLD = `(() => { const f = window.fetch; window.fetch = (u, o) =>
  String(u).includes('data/') ? new Promise(() => {}) : f(u, o); })();`;

const measure = `[...document.querySelectorAll(${JSON.stringify(select)})].map((e, n) => {
  const b = e.getBoundingClientRect();
  const name = e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).join('.') : '');
  return { name: name + ' [' + n + ']', x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height, cw: e.matches(${JSON.stringify(WIDTH_FOR)}) };
})`;

async function snapshot(hold, file) {
  const c = await chrome({ width: +(a.width || 1400), height: +(a.height || 1000) });
  if (hold) await c.send('Page.addScriptToEvaluateOnNewDocument', { source: HOLD });
  await c.send('Page.navigate', { url });
  await sleep(hold ? 2000 : 5000);
  await c.eval('document.fonts.ready.then(() => 0)');
  const boxes = await c.eval(measure);
  const booting = await c.eval(`document.documentElement.classList.contains('booting')`);
  await c.screenshot(path.join(out, file));
  c.close();
  return { boxes, booting };
}

const ghost = await snapshot(true, 'placeholders.png');
const real = await snapshot(false, 'loaded.png');
server.close();

if (ghost.booting) console.log('! The page still has the "booting" class while loading: it shows nothing until the 3 s fallback.');
if (ghost.boxes.length !== real.boxes.length) {
  console.log(`! Different number of matching elements: ${ghost.boxes.length} while loading, ${real.boxes.length} loaded.`);
}
let moved = 0;
for (let i = 0; i < Math.min(ghost.boxes.length, real.boxes.length); i++) {
  const g = ghost.boxes[i], r = real.boxes[i];
  const d = ['x', 'y', 'w', 'h'].filter(k => (k !== 'w' || r.cw) && Math.abs(g[k] - r[k]) > tol);
  if (!d.length) continue;
  moved++;
  console.log(`${r.name}: ` + d.map(k => `${k} ${Math.round(g[k])} -> ${Math.round(r[k])}`).join(', '));
}
console.log(moved ? `${moved} element(s) moved.` : `No layout change (${real.boxes.length} elements checked).`);
console.log(`Screenshots: ${out}`);
process.exit(moved || ghost.booting ? 1 : 0);
