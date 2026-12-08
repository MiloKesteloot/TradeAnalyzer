// Fast check without a browser: runs a page's script in Node against a fake, permissive DOM
// and prints any error plus the text the script put on the page. Catches broken imports,
// typos and crashes in a second. It does not draw or lay anything out; use frames.mjs or
// ghost-check.mjs to look at the real page.
//
//   node tools/smoke.mjs <script> [hash]
//   e.g. node tools/smoke.mjs js/main.js "a=TSLA&y=5y"
//        node tools/smoke.mjs js/compare.js

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';

const [entry = 'js/main.js', hash = ''] = process.argv.slice(2);

// An object that accepts any property access or call, so DOM and canvas code runs without a browser.
function anything(name = 'x') {
  const fn = function () { return anything(name + '()'); };
  return new Proxy(fn, {
    get(t, p) {
      if (p === Symbol.toPrimitive) return () => 300;
      if (p === 'then') return undefined;
      if (p === Symbol.iterator) return function* () {};
      if (p in t) return t[p];
      if (p === 'length') return 0;
      return (t[p] = anything(name + '.' + String(p)));
    },
    set(t, p, v) { t[p] = v; if (p === 'innerHTML' || p === 'textContent') t.shown = v; return true; },
    apply() { return anything(name + '()'); },
    construct() { return anything('new ' + name); },
  });
}

const els = {};
const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.document = anything('document');
document.getElementById = id => (els[id] ||= Object.assign(anything('#' + id), { id, clientWidth: 600, hidden: false }));
document.querySelector = s => anything('qs(' + s + ')');
document.querySelectorAll = () => [];
document.createElement = t => anything('<' + t + '>');
document.fonts = { ready: Promise.resolve() };
document.activeElement = null;
globalThis.window = globalThis;
Object.assign(window, { innerHeight: 950, innerWidth: 1600, devicePixelRatio: 1, addEventListener() {}, scrollTo() {} });
globalThis.location = { hash: hash ? '#' + hash : '', protocol: 'http:', hostname: 'smoke-test' };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.history = { replaceState() {} };
globalThis.localStorage = store();
globalThis.sessionStorage = store();
globalThis.ImageData = class {};
// data files come straight from the repo
globalThis.fetch = async p => {
  const f = path.join(ROOT, String(p).split(/[?#]/)[0]);
  if (!fs.existsSync(f)) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  const body = fs.readFileSync(f, 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body };
};

process.on('unhandledRejection', e => { console.log('UNHANDLED:', e && e.stack || e); process.exitCode = 1; });
try {
  await import(pathToFileURL(path.join(ROOT, entry)).href);
  await new Promise(r => setTimeout(r, 3000));
  const strip = h => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [id, el] of Object.entries(els)) {
    if (typeof el.shown === 'string') console.log(id.padEnd(14), '|', strip(el.shown).slice(0, 200));
  }
} catch (e) {
  console.log('THROWN:', e.stack);
  process.exitCode = 1;
}
