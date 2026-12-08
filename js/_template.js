// Starter for a new tab (see _template.html and CLAUDE.md, "Adding a tab").
// The example shows one stock's last 10 years: a few numbers and a price line.
// It walks through every pattern a page here follows:
//   1. draw loading placeholders at the final size, then drop the "booting" class
//   2. load the small price index, then only the series this page shows (D.ensure)
//   3. keep settings in the URL hash and in sessionStorage, so the tab comes back as it was left
//   4. fill in the version footer
// Replace the example content; keep the structure.

import * as D from './data.js';
import { seriesStats } from './stats.js';
import { fmtDate, fmtGain, fmtPct } from './format.js';
import { startShimmer, drawShimmer, wiggle } from './skeleton.js';
import { showVersion } from './version.js';

const $ = id => document.getElementById(id);
const PAGE = 'template'; // rename: settings are saved per page as sessionStorage "state:<PAGE>"
const CHART_H = 260;

const state = {
  asset: 'AAPL',
};

// ------------------------------------------------------------ URL state
const saved = () => { try { return sessionStorage.getItem('state:' + PAGE) || ''; } catch { return ''; } };
const save = hash => { try { sessionStorage.setItem('state:' + PAGE, hash); } catch { /* private mode */ } };

function readHash() {
  // no settings in the link (e.g. arriving from the nav): pick up where this tab left off
  const p = new URLSearchParams(location.hash.slice(1) || saved());
  const a = (p.get('a') || '').toUpperCase();
  if (a && D.has(a)) state.asset = a;
}

function writeHash() {
  const p = new URLSearchParams({ a: state.asset });
  history.replaceState(null, '', '#' + p.toString());
  save(p.toString());
}

// ------------------------------------------------------------ chart
// A canvas sized to its container's width. The skeleton and the real chart share it,
// so the placeholder has exactly the loaded chart's size.
function setupCanvas(canvas) {
  const w = canvas.parentElement.clientWidth;
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = w + 'px';
  canvas.style.height = CHART_H + 'px';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(CHART_H * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h: CHART_H };
}

let shimmer = null;

function chartSkeleton() {
  const canvas = $('chart');
  shimmer = startShimmer(t => {
    const { ctx, w, h } = setupCanvas(canvas);
    ctx.strokeStyle = '#252b33';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 4) {
      const y = h * (0.85 - 0.6 * wiggle(x / w));
      x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
    drawShimmer(ctx, 0, 0, w, h, t);
  });
}

function drawChart(levels, i0, i1) {
  if (shimmer) { shimmer.stop(); shimmer = null; }
  const { ctx, w, h } = setupCanvas($('chart'));
  let lo = Infinity, hi = -Infinity;
  for (let i = i0; i <= i1; i++) if (levels[i] > 0) { lo = Math.min(lo, levels[i]); hi = Math.max(hi, levels[i]); }
  const x = i => (i - i0) / (i1 - i0) * w;
  const y = v => h - 8 - (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo) || 1) * (h - 16);
  ctx.strokeStyle = '#338ced';
  ctx.lineWidth = 2;
  ctx.beginPath();
  let started = false;
  for (let i = i0; i <= i1; i++) {
    if (!(levels[i] > 0)) continue;
    started ? ctx.lineTo(x(i), y(levels[i])) : ctx.moveTo(x(i), y(levels[i]));
    started = true;
  }
  ctx.stroke();
}

// ------------------------------------------------------------ render
// Placeholder text: real words of about the loaded length inside .sk-text, so each line
// keeps its exact loaded height and the page doesn't move when the data lands.
const ghost = text => `<span class="sk-text">${text}</span>`;
const LABELS = ['Held 10 years', 'Per year', 'Worst drop'];

function skeletons() {
  $('ticker').innerHTML = ghost('AAPL');
  $('name').innerHTML = ghost('Loading prices');
  $('kpis').innerHTML = LABELS.map(a => `<div><dt>${a}</dt><dd>${ghost('+00.0%')}</dd></div>`).join('');
  $('asof').innerHTML = ghost('Prices through Dec 7, 2026');
  chartSkeleton();
}

let reqId = 0;

function update() {
  const id = ++reqId;
  // only this page's series are downloaded; redraw when they land (unless something newer ran)
  if (!D.loaded([state.asset])) {
    D.ensure([state.asset]).then(() => { if (id === reqId) update(); },
      e => { if (id === reqId) $('name').textContent = `Couldn’t load prices. ${e.message}`; });
    return;
  }
  const levels = D.levels(state.asset);
  const [first, last] = D.validRange(levels);
  const i1 = last, i0 = Math.max(first, i1 - 10 * D.PER_YEAR);
  const s = seriesStats(levels, i0, i1);

  $('ticker').textContent = state.asset;
  $('name').textContent = D.meta(state.asset).name;
  document.title = `${D.meta(state.asset).name} · New tab · TradeAnalyzer`;
  $('kpis').innerHTML = s ? [
    [LABELS[0], `<span class="${s.total >= 0 ? 'up' : 'down'}">${fmtGain(s.total)}</span>`],
    [LABELS[1], fmtPct(s.cagr)],
    [LABELS[2], `<span class="down">${fmtPct(s.maxDD, 0)}</span>`],
  ].map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('') : '';
  drawChart(levels, i0, i1);
  writeHash();
}

// ------------------------------------------------------------ boot
async function boot() {
  skeletons();
  // placeholders are up at full size: let the browser show the page
  document.documentElement.classList.remove('booting');
  showVersion($('version'));
  try {
    await D.loadData(); // the small index: names and kinds of every series, no prices
  } catch (e) {
    document.querySelector('main').innerHTML = `<div class="error">Couldn't load price data. ${e.message}</div>`;
    return;
  }
  readHash();
  $('asof').textContent = `Prices through ${fmtDate(D.size() - 1, true)}`;
  window.addEventListener('hashchange', () => { readHash(); update(); });
  let rt;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(update, 120); });
  await document.fonts.ready.catch(() => {});
  update();
}

boot();
