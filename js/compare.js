// Compare view: three simplified triangles side by side, each with its own picker.
// Hovering one panel shows the same trade in all of them.

import * as D from './data.js';
import { PER_YEAR } from './data.js';
import { Triangle } from './triangle.js';
import { makeCellFn, seriesStats, triangleSummary, domainSamples, domainFrom } from './stats.js';
import { createPicker, defaultGroups, loadCachedAV } from './picker.js';
import { drawLegend } from './legend.js';
import { topLevels, exLevels } from './portfolio.js';
import { showTip, hideTip } from './charts.js';
import { fmtDate, fmtPct, fmtGain, fmtHold, fmtYear } from './format.js';

const $ = id => document.getElementById(id);
const DEFAULTS = ['SPX', 'AAPL', 'INTC'];
const PANELS = 3;

// A few fixed custom portfolios (the full view has a slider for N).
const CUSTOM = [];
for (const [key, name, desc, fn] of [
  ['@top:1', 'Biggest company only', 'Whichever S&P 500 company is biggest that day. Estimated.', () => topLevels(1, 'cap')],
  ['@top:10', 'Top 10 only', 'Only the 10 biggest S&P 500 companies, weighted by size. Estimated.', () => topLevels(10, 'cap')],
  ['@ex:1', 'S&P 499', 'The S&P 500 minus its single biggest company. Estimated.', () => exLevels(1)],
  ['@ex:10', 'S&P 490', 'The S&P 500 minus its 10 biggest companies. Estimated.', () => exLevels(10)],
]) {
  D.registerVirtual(key, () => ({ name, kind: 'custom', desc }), fn);
  CUSTOM.push(key);
}

const state = {
  keys: [...DEFAULTS],
  metric: 'total',
  relative: false,
  bench: 'SPX',
  span: 10,       // years shown (0 = all)
  align: true,    // same dates in every panel
  shared: true,   // same color scale in every panel
  band: 2,
  pin: null,
};

const panels = [];
const nameOf = k => D.meta(k).name;
const isRel = k => state.relative && k !== state.bench;

// ------------------------------------------------------------ URL state
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('s')) {
    const ks = p.get('s').split(',').filter(k => D.has(k) || loadCachedAV(k));
    const rest = DEFAULTS.filter(k => !ks.includes(k));
    state.keys = [...ks, ...rest].slice(0, PANELS);
  }
  if (p.get('m') === 'annual') state.metric = 'annual';
  if (p.get('rel') === '1') state.relative = true;
  if (p.get('b') && D.has(p.get('b'))) state.bench = p.get('b');
  if (p.get('y') != null) state.span = Math.max(0, +p.get('y') || 0);
  if (p.get('align') === '0') state.align = false;
  if (p.get('shared') === '0') state.shared = false;
}
function writeHash() {
  const p = new URLSearchParams();
  p.set('s', state.keys.join(','));
  if (state.metric !== 'total') p.set('m', state.metric);
  if (state.relative) p.set('rel', '1');
  if (state.bench !== 'SPX') p.set('b', state.bench);
  if (state.span !== 10) p.set('y', state.span);
  if (!state.align) p.set('align', '0');
  if (!state.shared) p.set('shared', '0');
  history.replaceState(null, '', '#' + p.toString());
}

/** Link to the full single view for a key. */
function fullViewHref(k) {
  const m = /^@(top|ex):(\d+)$/.exec(k);
  const p = new URLSearchParams();
  if (m) { p.set('a', '@' + m[1]); p.set('n', m[2]); } else p.set('a', k);
  p.set('b', state.bench);
  if (state.metric !== 'total') p.set('m', state.metric);
  if (state.relative) p.set('rel', '1');
  return 'index.html#' + p.toString();
}

// ------------------------------------------------------------ panels
// one row of panels: let them grow up to what fits vertically
const maxSize = () => Math.max(300, Math.min(900, window.innerHeight - 250));

function buildPanels() {
  const grid = $('cgrid');
  for (let idx = 0; idx < PANELS; idx++) {
    const el = document.createElement('div');
    el.className = 'card cpanel';
    el.innerHTML = `
      <div class="cp-h">
        <div class="picker">
          <input type="text" autocomplete="off" spellcheck="false" placeholder="Search a stock or index…" aria-label="Stock or index for panel ${idx + 1}">
          <div class="picker-menu" role="listbox" hidden></div>
        </div>
        <a class="cp-open" title="Open in the full view">Full view ↗</a>
      </div>
      <div class="cp-stats"></div>
      <div class="tri-wrap"><canvas></canvas></div>
      <div class="legend cp-legend" hidden>
        <div class="legend-bar"><canvas height="10"></canvas></div>
        <div class="legend-ticks"></div>
      </div>`;
    grid.appendChild(el);
    const p = { idx, el };
    p.tri = new Triangle(el.querySelector('.tri-wrap canvas'), {
      maxSize,
      onHover: (c, e) => onHover(p, c, e),
      onClick: c => onClick(c),
    });
    p.picker = createPicker(el.querySelector('.picker'), {
      groups: () => defaultGroups(CUSTOM),
      onChoose: k => { state.keys[idx] = k; update(); },
      current: () => state.keys[idx],
    });
    panels.push(p);
  }
}

// ------------------------------------------------------------ update
function update() {
  const LB = D.logLevels(state.bench);
  const [blo, bhi] = D.validRange(D.levels(state.bench));
  const ranges = state.keys.map(k => {
    let [lo, hi] = D.validRange(D.levels(k));
    if (isRel(k) && Math.min(hi, bhi) - Math.max(lo, blo) >= 60) { lo = Math.max(lo, blo); hi = Math.min(hi, bhi); }
    return [lo, hi];
  });

  let common = null;
  if (state.align) {
    const i1 = Math.max(...ranges.map(r => r[1]));
    const i0 = state.span ? Math.max(0, i1 - Math.round(state.span * PER_YEAR)) : Math.min(...ranges.map(r => r[0]));
    common = [i0, i1];
  }

  for (const p of panels) {
    const k = state.keys[p.idx];
    const [lo, hi] = ranges[p.idx];
    let i0, i1;
    if (common) [i0, i1] = common;
    else { i1 = hi; i0 = state.span ? Math.max(lo, hi - Math.round(state.span * PER_YEAR)) : lo; }
    const L = D.logLevels(k);
    const rel = isRel(k);
    Object.assign(p, { key: k, lo, hi, i0, i1, L, rel });
    p.cell = makeCellFn(L, LB, state.metric, rel);
    p.pair = rel ? (i, j) => (L[j] - L[i]) - (LB[j] - LB[i]) : (i, j) => L[j] - L[i];
    p.samples = domainSamples(p.cell, i0, i1, state.metric, 8000);
  }

  const pooled = state.shared
    ? domainFrom({ pos: panels.flatMap(p => p.samples.pos), neg: panels.flatMap(p => p.samples.neg) })
    : null;

  if (state.pin && panels.every(p => state.pin.i < p.i0 || state.pin.j > p.i1)) state.pin = null;

  for (const p of panels) {
    p.domain = pooled || domainFrom(p.samples);
    p.tri.setPin(state.pin);
    p.tri.setExternal(null);
    p.tri.render({
      i0: p.i0, i1: p.i1, cell: p.cell, domain: p.domain,
      band: state.band / 100, scale: 'classic', guides: true,
    });
    p.summary = triangleSummary(p.pair, Math.max(p.i0, p.lo), Math.min(p.i1, p.hi), state.metric);
    p.el.querySelector('.cp-open').href = fullViewHref(p.key);
    p.picker.sync();
    const lg = p.el.querySelector('.cp-legend');
    lg.hidden = !!pooled;
    if (!pooled) {
      drawLegend({ bar: lg.querySelector('canvas'), ticks: lg.querySelector('.legend-ticks') }, legendOpts(p.domain, p.rel));
    }
  }
  $('sharedLegend').hidden = !pooled;
  if (pooled) drawLegend({ bar: $('legendBar'), ticks: $('legendTicks') }, legendOpts(pooled, state.relative));

  renderStats();
  syncControls();
  writeHash();
}

function legendOpts(domain, relative) {
  return { domain, colorblind: false, band: state.band, relative, metric: state.metric, benchName: nameOf(state.bench) };
}

// ------------------------------------------------------------ numbers
/** Result of one trade for one panel, as a simple return (NaN if no data). */
function tradeValue(p, i, j) {
  const A = D.levels(p.key);
  if (!(A[i] > 0 && A[j] > 0) || j <= i) return NaN;
  let g = A[j] / A[i];
  if (p.rel) {
    const B = D.levels(state.bench);
    if (!(B[i] > 0 && B[j] > 0)) return NaN;
    g /= B[j] / B[i];
  }
  return state.metric === 'annual' ? Math.pow(g, PER_YEAR / (j - i)) - 1 : g - 1;
}

function fmtValue(r) {
  if (!Number.isFinite(r)) return '<span class="muted-v">no data</span>';
  const cls = r >= 0 ? 'up' : 'down';
  const txt = state.metric === 'annual' ? fmtPct(r) + '/yr' : fmtGain(r);
  return `<span class="${cls}">${txt}</span>`;
}

function renderStats() {
  for (const p of panels) {
    const lo = Math.max(p.i0, p.lo), hi = Math.min(p.i1, p.hi);
    const s = hi > lo ? seriesStats(D.levels(p.key), lo, hi) : null;
    const parts = [];
    if (!s) parts.push('No data in this date range.');
    else {
      const verb = p.rel ? `beat ${nameOf(state.bench)}` : 'made money';
      parts.push(`Held throughout: <b class="${s.total >= 0 ? 'up' : 'down'}">${fmtGain(s.total)}</b> (<b>${fmtPct(s.cagr)}</b>/yr)`);
      parts.push(`<b>${Math.round(p.summary.share * 100)}%</b> of trades ${verb}`);
      if (state.align && p.lo > p.i0) parts.push(`data starts ${fmtYear(p.lo)}`);
    }
    let pinLine = '';
    if (state.pin) {
      const { i, j } = state.pin;
      pinLine = `<div class="cp-pin">Selected trade: ${fmtValue(tradeValue(p, i, j))}</div>`;
    }
    p.el.querySelector('.cp-stats').innerHTML = `<div>${parts.join(' · ')}</div>${pinLine}`;
  }
}

// ------------------------------------------------------------ linked hover
function onHover(src, c, e) {
  for (const q of panels) {
    if (q === src) continue;
    q.tri.setExternal(c && c.i >= q.i0 && c.j <= q.i1 ? c : null);
  }
  if (!c) { hideTip(); return; }
  const rows = panels.map(q => {
    const name = nameOf(q.key);
    const nm = q === src ? `<span style="color:var(--text)">${name}</span>` : name;
    return `<div class="tip-r">${nm}<b>${fmtValue(tradeValue(q, c.i, c.j))}</b></div>`;
  }).join('');
  const what = state.metric === 'annual' ? 'per year' : 'total';
  const rel = state.relative ? `, vs ${nameOf(state.bench)}` : '';
  showTip(`<div class="tip-h">Buy ${fmtDate(c.i)} → sell ${fmtDate(c.j)}</div>${rows}
    <div class="tip-note">held ${fmtHold(c.j - c.i)} · ${what}${rel} · click to select</div>`, e.clientX, e.clientY);
}

function onClick(c) {
  const same = c && state.pin && c.i === state.pin.i && c.j === state.pin.j;
  state.pin = same ? null : c;
  for (const p of panels) p.tri.setPin(state.pin && state.pin.i >= p.i0 && state.pin.j <= p.i1 ? state.pin : null);
  renderStats();
}

// ------------------------------------------------------------ controls
function syncControls() {
  document.querySelectorAll('#metric button').forEach(b => b.classList.toggle('on', b.dataset.m === state.metric));
  document.querySelectorAll('#ranges button').forEach(b => b.classList.toggle('on', +b.dataset.y === state.span));
  $('relative').checked = state.relative;
  $('bench').value = state.bench;
  $('align').checked = state.align;
  $('shared').checked = state.shared;
  $('navExplore').href = fullViewHref(state.keys[1] || state.keys[0]);
}

function wireControls() {
  const benchSel = $('bench');
  benchSel.innerHTML = D.allKeys().filter(k => D.meta(k).kind === 'bench')
    .map(k => `<option value="${k}">${nameOf(k)}</option>`).join('');
  benchSel.addEventListener('change', () => { state.bench = benchSel.value; update(); });
  $('relative').addEventListener('change', e => { state.relative = e.target.checked; update(); });
  $('align').addEventListener('change', e => { state.align = e.target.checked; state.pin = null; update(); });
  $('shared').addEventListener('change', e => { state.shared = e.target.checked; update(); });
  $('metric').addEventListener('click', e => { const m = e.target.dataset.m; if (m) { state.metric = m; update(); } });
  $('ranges').addEventListener('click', e => {
    const y = e.target.dataset.y; if (y == null) return;
    state.span = +y; state.pin = null; update();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.pin) onClick(null); });
  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { panels.forEach(p => p.tri.layout()); update(); }, 120);
  });
}

// ------------------------------------------------------------ boot
async function boot() {
  try {
    await D.loadData();
  } catch (e) {
    document.querySelector('main').innerHTML = `<div class="error">Couldn't load price data. ${e.message}</div>`;
    return;
  }
  readHash();
  $('asof').textContent = `Prices through ${fmtDate(D.size() - 1, true)}`;
  buildPanels();
  wireControls();
  await document.fonts.ready.catch(() => {});
  panels.forEach(p => p.tri.layout());
  update();
}

boot();
