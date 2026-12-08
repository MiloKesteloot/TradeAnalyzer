// Compare view: three simplified triangles side by side, each with its own picker.
// Hovering one panel shows the same trade in all of them.

import * as D from './data.js';
import { Triangle } from './triangle.js';
import { makeCellFn, seriesStats, triangleSummary, domainSamples, domainFrom } from './stats.js';
import { createPicker, defaultGroups, loadCachedAV, onAVUpdate } from './picker.js';
import { drawLegend } from './legend.js';
import { topLevels, exLevels, portfolioNeeds } from './portfolio.js';
import { placeTip } from './charts.js';
import { fmtDate, fmtPct, fmtGain } from './format.js';
import { RES, SPANS, flatBand, pickView, spanAvailable, hasIntraday, loadIntradayIndex, loadCpi, cpiAvailable, setReal } from './view.js';
import { showVersion } from './version.js';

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
  D.registerVirtual(key, () => ({ name, kind: 'custom', desc }), fn, portfolioNeeds);
  CUSTOM.push(key);
}

const state = {
  keys: [...DEFAULTS],
  metric: 'total',
  relative: false,
  bench: 'SPX',
  span: '10y',    // a SPANS key
  align: true,    // same dates in every panel
  shared: true,   // same color scale in every panel
  real: false,    // adjust for inflation
  band: 2,
  pin: null,
};

const panels = [];
let benchPicker = null; // the "Compare each to" search box
const nameOf = k => D.meta(k).name;
const isRel = () => state.relative;
// a panel showing the benchmark itself, compared to itself: every trade ties, so it's all gray
const isSelf = p => p.rel && p.key === state.bench;

// ------------------------------------------------------------ URL state
// Each page remembers its last settings for this browser tab, so switching
// between Explore and Compare comes back to where you left off.
const saved = page => { try { return sessionStorage.getItem('state:' + page) || ''; } catch { return ''; } };
const save = (page, hash) => { try { sessionStorage.setItem('state:' + page, hash); } catch { /* private mode */ } };

function readHash() {
  // no settings in the link (e.g. the nav tab): pick up where this tab left off
  const p = new URLSearchParams(location.hash.slice(1) || saved('compare'));
  if (p.get('s')) {
    const ks = p.get('s').split(',').filter(k => D.has(k) || loadCachedAV(k));
    const rest = DEFAULTS.filter(k => !ks.includes(k));
    state.keys = [...ks, ...rest].slice(0, PANELS);
  }
  if (p.get('m') === 'annual') state.metric = 'annual';
  if (p.get('rel') === '1') state.relative = true;
  if (p.get('b') && (D.has(p.get('b')) || loadCachedAV(p.get('b')))) state.bench = p.get('b');
  const y = p.get('y');
  if (y != null) state.span = SPANS[y] ? y : { 0: 'all', 2: '2y', 5: '5y', 10: '10y', 20: '20y' }[y] || '10y';
  if (p.get('align') === '0') state.align = false;
  if (p.get('shared') === '0') state.shared = false;
  if (p.get('inf') === '1') state.real = true;
}
function writeHash() {
  const p = new URLSearchParams();
  p.set('s', state.keys.join(','));
  if (state.metric !== 'total') p.set('m', state.metric);
  if (state.relative) p.set('rel', '1');
  if (state.bench !== 'SPX') p.set('b', state.bench);
  if (state.span !== '10y') p.set('y', state.span);
  if (!state.align) p.set('align', '0');
  if (!state.shared) p.set('shared', '0');
  if (state.real) p.set('inf', '1');
  history.replaceState(null, '', '#' + p.toString());
  save('compare', p.toString());
}

/** Link to the full single view for a key. */
function fullViewHref(k) {
  const m = /^@(top|ex):(\d+)$/.exec(k);
  const p = new URLSearchParams();
  if (m) { p.set('a', '@' + m[1]); p.set('n', m[2]); } else p.set('a', k);
  // Compare's custom portfolios (@top:N, @ex:N) don't exist on Explore: those aren't passed on
  const benchOk = !state.bench.startsWith('@');
  if (benchOk) p.set('b', state.bench);
  if (state.metric !== 'total') p.set('m', state.metric);
  if (state.relative && benchOk) p.set('rel', '1');
  if (state.real) p.set('inf', '1');
  if (state.span !== '10y') p.set('y', state.span);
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
    // each panel has its own hover box, so a hovered trade is labeled in all of them
    p.tip = document.createElement('div');
    p.tip.className = 'tip';
    p.tip.hidden = true;
    document.body.appendChild(p.tip);
    p.tri = new Triangle(el.querySelector('.tri-wrap canvas'), {
      maxSize,
      onHover: (c, e) => onHover(p, c, e),
      onClick: c => onClick(p, c),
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
let reqId = 0;
const SHORT = view => 63 * view.perDay; // under ~3 months, "per year" numbers are silly

function update() {
  const id = ++reqId;
  setReal(state.real);
  const again = () => { if (id === reqId) update(); };
  const needs = k => (isRel() && k !== state.bench ? [k, state.bench] : [k]);
  // each panel's daily prices are downloaded on demand; draw once they're all here
  const want = [...state.keys, state.bench];
  if (!D.loaded(want)) {
    D.ensure(want).then(again, e => {
      if (id === reqId) $('asof').textContent = `Couldn't load prices. ${e.message}`;
    });
    return;
  }

  // Same dates everywhere: one view for all panels, spanning every panel's data.
  // Otherwise each panel picks its own (a stock without fine data stays daily).
  // A panel without the preset's fine data (e.g. one loaded from Alpha Vantage)
  // must not drag the others down to daily: it shows the same dates in daily prices.
  const res = SPANS[state.span].res;
  const hasFine = k => !res || needs(k).every(x => hasIntraday(x, res));
  const fineKeys = [...new Set(state.keys.filter(hasFine).flatMap(needs))];
  const shared = state.align
    ? pickView(fineKeys.length ? fineKeys : [...new Set(state.keys.flatMap(needs))], { span: state.span, union: true })
    : null;
  const sharedRange = shared && [shared.view.time(shared.i0), shared.view.time(shared.i1)];
  for (const p of panels) {
    const k = state.keys[p.idx];
    const pv = !shared ? pickView(needs(k), { span: state.span })
      : hasFine(k) || !fineKeys.length ? shared
      : pickView(needs(k), { range: sharedRange });
    if (pv.loading) pv.promise.then(again);
    const { view, i0, i1 } = pv;
    // this panel's own data extent, within the view
    const L = view.logLevels(k);
    let lo = i0, hi = i1;
    while (lo < i1 && !Number.isFinite(L[lo])) lo++;
    while (hi > lo && !Number.isFinite(L[hi])) hi--;
    const rel = isRel();
    const LB = view.logLevels(state.bench);
    Object.assign(p, { key: k, pv, view, lo, hi, i0, i1, L, rel });
    p.short = i1 - i0 < SHORT(view);
    p.band = flatBand(state.band, view, i1 - i0 + 1);
    p.metric = p.short ? 'total' : state.metric;
    p.ghost = pv.loading && i1 - i0 < 15;
    p.cell = makeCellFn(L, LB, p.metric, rel, view.perYear);
    p.pair = rel ? (i, j) => (L[j] - L[i]) - (LB[j] - LB[i]) : (i, j) => L[j] - L[i];
    p.samples = p.ghost ? { pos: [], neg: [] } : domainSamples(p.cell, i0, i1, p.metric, view.perYear, 8000);
  }

  // a self-compared panel is all zeros: it would squeeze the shared scale and oversaturate the others
  const live = panels.filter(p => !p.ghost && !isSelf(p));
  // the shared scale comes from the panels at the shared detail; a daily stand-in
  // panel (no fine data) uses the same scale but doesn't stretch it
  const pool = shared && live.some(p => p.view === shared.view) ? live.filter(p => p.view === shared.view) : live;
  const pooled = state.shared && pool.length
    ? domainFrom({ pos: pool.flatMap(p => p.samples.pos), neg: pool.flatMap(p => p.samples.neg) })
    : null;

  if (state.pin && !panels.some(p => p.view === state.pin.view)) state.pin = null;

  for (const p of panels) {
    p.el.querySelector('.cp-open').href = fullViewHref(p.key);
    p.picker.sync();
    const lg = p.el.querySelector('.cp-legend');
    if (p.ghost) {
      p.tri.skeleton();
      lg.hidden = true;
      continue;
    }
    p.domain = pooled || (isSelf(p) ? { pos: Math.log(2), neg: Math.log(2) } : domainFrom(p.samples));
    p.tri.setPin(pinIn(p, state.pin));
    p.tri.setExternal(null);
    p.tri.render({
      i0: p.i0, i1: p.i1, cell: p.cell, domain: p.domain,
      band: p.band / 100, scale: 'classic',
      ticks: p.view.ticks(p.i0, p.i1, 8),
      guides: p.view.guides(p.i1 - p.i0 + 1),
      badge: p.pv.loading ? `Loading ${RES[p.pv.wantRes].label} detail…` : null,
    });
    p.summary = triangleSummary(p.pair, Math.max(p.i0, p.lo), Math.min(p.i1, p.hi));
    lg.hidden = !!pooled || isSelf(p); // an all-gray panel needs no color key
    if (!lg.hidden) {
      drawLegend({ bar: lg.querySelector('canvas'), ticks: lg.querySelector('.legend-ticks') }, legendOpts(p.domain, p.rel, p.metric, p.band));
    }
  }
  $('sharedLegend').hidden = !pooled;
  $('sharedLegend').classList.remove('ghost');
  if (pooled) drawLegend({ bar: $('legendBar'), ticks: $('legendTicks') }, legendOpts(pooled, state.relative, live[0].metric, Math.min(...live.map(p => p.band))));

  renderStats();
  syncControls();
  writeHash();
}

// A trade is stored with the view it was picked in; each panel maps it onto
// its own slots by time (panels can have different detail when not aligned).
function cellIn(p, c) {
  if (!c) return null;
  const i = c.view === p.view ? c.i : p.view.indexAt(c.view.time(c.i));
  const j = c.view === p.view ? c.j : p.view.indexAt(c.view.time(c.j));
  return j > i && i >= p.i0 && j <= p.i1 ? { i, j } : null;
}
const pinIn = (p, c) => cellIn(p, c);

function legendOpts(domain, relative, metric, band) {
  return { domain, colorblind: false, band, relative, metric, real: state.real, benchName: nameOf(state.bench) };
}

// ------------------------------------------------------------ numbers
/** Result of one trade for one panel, as a simple return (NaN if no data). */
function tradeValue(p, c) {
  const m = p.ghost ? null : cellIn(p, c);
  if (!m) return NaN;
  const { i, j } = m;
  const A = p.view.levels(p.key);
  if (!(A[i] > 0 && A[j] > 0)) return NaN;
  let g = A[j] / A[i];
  if (p.rel) {
    const B = p.view.levels(state.bench);
    if (!(B[i] > 0 && B[j] > 0)) return NaN;
    g /= B[j] / B[i];
  }
  return p.metric === 'annual' ? Math.pow(g, p.view.perYear / (j - i)) - 1 : g - 1;
}

function fmtValue(r, metric) {
  if (!Number.isFinite(r)) return '<span class="muted-v">no data</span>';
  const cls = r >= 0 ? 'up' : 'down';
  const txt = metric === 'annual' ? fmtPct(r) + '/yr' : fmtGain(r);
  return `<span class="${cls}">${txt}</span>`;
}

function renderStats() {
  for (const p of panels) {
    if (p.ghost) {
      p.el.querySelector('.cp-stats').innerHTML = '<span class="sk" style="width:80%"></span>';
      continue;
    }
    const lo = Math.max(p.i0, p.lo), hi = Math.min(p.i1, p.hi);
    const s = hi > lo ? seriesStats(p.view.levels(p.key), lo, hi, p.view.perYear) : null;
    const parts = [];
    if (!s) parts.push('No data in this date range.');
    else {
      const verb = p.rel ? `beat ${nameOf(state.bench)}` : state.real ? 'beat inflation' : 'made money';
      parts.push(`Held throughout: <b class="${s.total >= 0 ? 'up' : 'down'}">${fmtGain(s.total)}</b>` +
        (p.short ? '' : ` (<b>${fmtPct(s.cagr)}</b>/yr)`));
      parts.push(isSelf(p) ? `This is ${nameOf(state.bench)} itself, so every trade ties`
        : `<b>${Math.round(p.summary.share * 100)}%</b> of trades ${verb}`);
      if (state.align && p.lo > p.i0) parts.push(`data starts ${p.view.fmt(p.lo)}`);
    }
    let pinLine = '';
    if (state.pin) pinLine = `<div class="cp-pin">Selected trade: ${fmtValue(tradeValue(p, state.pin), p.metric)}</div>`;
    p.el.querySelector('.cp-stats').innerHTML = `<div>${parts.join(' · ')}</div>${pinLine}`;
  }
}

// ------------------------------------------------------------ linked hover
// The panel under the mouse gets the full box (every panel's result for this
// trade); the others get a small box at the same trade with their own result.
function onHover(src, c, e) {
  const tc = c && { ...c, view: src.view };
  for (const q of panels) {
    if (q === src || q.ghost) continue;
    q.tri.setExternal(cellIn(q, tc));
  }
  if (!c) { panels.forEach(q => { q.tip.hidden = true; }); return; }
  const rows = panels.map(q => {
    const name = nameOf(q.key);
    const nm = q === src ? `<span style="color:var(--text)">${name}</span>` : name;
    return `<div class="tip-r">${nm}<b>${fmtValue(tradeValue(q, tc), q.metric)}</b></div>`;
  }).join('');
  const what = src.metric === 'annual' ? 'per year' : 'total';
  const rel = state.relative ? `, vs ${nameOf(state.bench)}` : '';
  const dates = (v, a, b) => `Buy ${v.fmt(a)} → sell ${v.fmt(b)}`;
  const head = dates(src.view, c.i, c.j);
  placeTip(src.tip, `<div class="tip-h">${head}</div>${rows}
    <div class="tip-note">held ${src.view.fmtHold(c.j - c.i)} · ${what}${rel} · click to select</div>`, e.clientX, e.clientY);

  for (const q of panels) {
    if (q === src) continue;
    const m = !q.ghost && cellIn(q, tc);
    if (!m) { q.tip.hidden = true; continue; }
    // panels on a different level of detail land on slightly different dates: say which
    const own = dates(q.view, m.i, m.j);
    const r = q.tri.canvas.getBoundingClientRect();
    placeTip(q.tip, (own !== head ? `<div class="tip-h">${own}</div>` : '') +
      `<div class="tip-r">${nameOf(q.key)}<b>${fmtValue(tradeValue(q, tc), q.metric)}</b></div>`,
    r.left + q.tri.xOf(m.i), r.top + q.tri.yOf(m.j));
  }
}

function onClick(src, c) {
  const same = c && state.pin && state.pin.view === src.view && c.i === state.pin.i && c.j === state.pin.j;
  state.pin = same || !c ? null : { ...c, view: src.view };
  for (const p of panels) if (!p.ghost) p.tri.setPin(cellIn(p, state.pin));
  renderStats();
}

// ------------------------------------------------------------ controls
function syncControls() {
  const short = panels.every(p => p.short);
  const annualBtn = document.querySelector('#metric [data-m="annual"]');
  annualBtn.disabled = short;
  annualBtn.title = short ? 'Needs a date range of at least 3 months' : '';
  document.querySelectorAll('#metric button').forEach(b => b.classList.toggle('on', b.dataset.m === (short ? 'total' : state.metric)));
  document.querySelectorAll('#ranges button').forEach(b => {
    const k = b.dataset.span;
    b.classList.toggle('on', k === state.span);
    // fine-detail presets need at least one panel with intraday data
    const ok = state.keys.some(key => spanAvailable(key, k));
    b.disabled = !ok;
    b.title = ok ? '' : 'Needs minute-by-minute prices, which these don’t have';
  });
  $('relative').checked = state.relative;
  benchPicker?.sync();
  $('align').checked = state.align;
  $('shared').checked = state.shared;
  $('real').checked = state.real;
  $('real').disabled = !cpiAvailable();
  // back to Explore as it was left; the first time, open one of these stocks
  $('navExplore').href = saved('explore') ? 'index.html#' + saved('explore') : fullViewHref(state.keys[1] || state.keys[0]);
}

function wireControls() {
  // any stock, index or fund can be the yardstick; picking one turns the comparison on
  benchPicker = createPicker($('benchPicker'), {
    groups: () => defaultGroups(CUSTOM),
    onChoose: k => { state.bench = k; state.relative = true; update(); },
    current: () => state.bench,
  });
  $('relative').addEventListener('change', e => { state.relative = e.target.checked; update(); });
  $('align').addEventListener('change', e => { state.align = e.target.checked; state.pin = null; update(); });
  $('shared').addEventListener('change', e => { state.shared = e.target.checked; update(); });
  $('real').addEventListener('change', e => { state.real = e.target.checked; update(); });
  $('metric').addEventListener('click', e => { const m = e.target.dataset.m; if (m) { state.metric = m; update(); } });
  $('ranges').addEventListener('click', e => {
    const k = e.target.dataset.span; if (!k) return;
    state.span = k; state.pin = null; update();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.pin) onClick(panels[0], null); });
  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { panels.forEach(p => p.tri.layout()); update(); }, 120);
  });
}

// ------------------------------------------------------------ boot
async function boot() {
  // empty panels with ghost triangles, at full size, while the price file downloads
  buildPanels();
  for (const p of panels) {
    p.tri.layout();
    p.tri.skeleton();
    p.el.querySelector('.cp-stats').innerHTML = '<span class="sk" style="width:80%"></span>';
  }
  $('asof').innerHTML = '<span class="sk-text">Prices through Dec 7, 2026</span>';
  // the toolbar at its loaded size, so the panels below don't move when the data lands
  $('benchPicker').querySelector('input').value = 'S&P 500';
  $('align').checked = state.align;
  $('shared').checked = state.shared;
  $('sharedLegend').classList.add('ghost');
  $('legendTicks').innerHTML = [0, 25, 50, 75, 100].map(x => `<span style="left:${x}%"><span class="sk-text">+00%</span></span>`).join('');
  document.documentElement.classList.remove('booting');
  showVersion($('version'));
  try {
    await Promise.all([D.loadData(), loadIntradayIndex(), loadCpi()]);
  } catch (e) {
    document.querySelector('main').innerHTML = `<div class="error">Couldn't load price data. ${e.message}</div>`;
    return;
  }
  readHash();
  onAVUpdate(k => { if (state.keys.includes(k) || k === state.bench) update(); });
  $('asof').textContent = `Prices through ${fmtDate(D.size() - 1, true)}`;
  wireControls();
  await document.fonts.ready.catch(() => {});
  panels.forEach(p => p.tri.layout());
  update();
}

boot();
