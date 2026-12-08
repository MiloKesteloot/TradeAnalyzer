import * as D from './data.js';
import { Triangle } from './triangle.js';
import { PriceChart, Overview, WinChart, SpreadChart, Scatter, COLORS, showTip, hideTip, spreadMinHold } from './charts.js';
import { makeCellFn, seriesStats, byHold, triangleSummary, autoDomain } from './stats.js';
import { drawLegend } from './legend.js';
import { createPicker, defaultGroups, loadCachedAV, onAVUpdate, refreshAV, isRefreshing, ago } from './picker.js';
import { topLevels, exLevels, topNames, portfolioNeeds, NMAX } from './portfolio.js';
import { fmtDate, fmtPct, fmtGain, fmtMoney, fmtCap, fmtYear } from './format.js';
import { RES, SPANS, flatBand, getView, pickView, spanAvailable, hasIntraday, loadIntraday, loadIntradayIndex, loadCpi, cpiAvailable, setReal } from './view.js';
import { showVersion } from './version.js';

const $ = id => document.getElementById(id);

const state = {
  asset: 'AAPL',
  bench: 'SPX',
  metric: 'total',     // 'total' | 'annual'
  relative: false,     // color by beating the benchmark
  span: '10y',         // date-range preset (a SPANS key)
  range: null,         // custom [t0, t1] in ms, from the date boxes or dragging; overrides span
  band: 2,             // percent treated as flat
  contrast: 0,         // log2 multiplier on color intensity
  guides: true,
  cb: false,
  real: false,         // adjust for inflation (today's dollars)
  topN: 10,
  weighting: 'cap',
  pin: null,           // chosen trade {i: buy day, j: sell day}
  buy: null,           // buy day chosen on the price chart, waiting for a sell date
};

let cur = null;      // everything computed for the current window
let reqId = 0;       // bumps on every update, so late data loads don't redraw stale views
let hoverCell = null; // trade under the mouse in the triangle
let extCell = null;
let picker = null;
let benchPicker = null; // the Benchmark search box   // trade under the mouse on the price chart (while picking a sell date)

// ------------------------------------------------------------ virtual series
D.registerVirtual('@top',
  () => ({
    name: `Top ${state.topN} only`,
    kind: 'custom',
    desc: `Only the ${state.topN} biggest companies in the S&P 500, re-checked daily` +
      (state.weighting === 'equal' ? ', with equal money in each.' : ', weighted by size.') + ' Estimated.',
  }),
  () => topLevels(state.topN, state.weighting), portfolioNeeds);
D.registerVirtual('@ex',
  () => ({
    name: `S&P ${500 - state.topN}`,
    kind: 'custom',
    desc: `The S&P 500 with its ${state.topN} biggest ${state.topN === 1 ? 'company' : 'companies'} removed. Estimated.`,
  }),
  () => exLevels(state.topN), portfolioNeeds);

const nameOf = k => D.meta(k).name;

// ------------------------------------------------------------ URL state
// Each page remembers its last settings for this browser tab, so switching
// between Explore and Compare comes back to where you left off.
const saved = page => { try { return sessionStorage.getItem('state:' + page) || ''; } catch { return ''; } };
const save = (page, hash) => { try { sessionStorage.setItem('state:' + page, hash); } catch { /* private mode */ } };

function readHash() {
  // no settings in the link (e.g. the nav tab): pick up where this tab left off
  const p = new URLSearchParams(location.hash.slice(1) || saved('explore'));
  if (p.get('a')) state.asset = p.get('a');
  if (p.get('b')) state.bench = p.get('b');
  if (p.get('m') === 'annual') state.metric = 'annual';
  if (p.get('rel') === '1') state.relative = true;
  if (p.get('inf') === '1') state.real = true;
  if (p.get('n')) state.topN = Math.max(1, Math.min(NMAX, +p.get('n') || 10));
  if (p.get('w') === 'equal') state.weighting = 'equal';
  if (p.get('r')) {
    const [a, b] = p.get('r').split('_').map(parseStamp);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) state.range = [a, b];
  }
  const y = p.get('y');
  if (y != null) {
    const legacy = { 0: 'all', 2: '2y', 5: '5y', 10: '10y', 20: '20y' }; // older links used years
    state.span = SPANS[y] ? y : legacy[y] || '10y';
  }
}

// Range ends in the URL: a plain date means the whole day (start of day for
// the first, end of day for the second); otherwise a UTC minute.
const DAY = 86400000, END_OF_DAY = DAY - 60000;
function parseStamp(s, k) {
  if (/^\d{4}-\d\d-\d\d$/.test(s)) return Date.parse(s + 'T00:00Z') + (k === 1 ? END_OF_DAY : 0);
  return Date.parse(s.endsWith('Z') ? s : s + 'Z');
}
function stamp(t, k) {
  const whole = k === 0 ? t % DAY === 0 : (t - END_OF_DAY) % DAY === 0;
  const iso = new Date(k === 1 && whole ? t - END_OF_DAY : t).toISOString();
  return whole ? iso.slice(0, 10) : iso.slice(0, 16) + 'Z';
}
function writeHash() {
  const p = new URLSearchParams();
  p.set('a', state.asset);
  p.set('b', state.bench);
  if (state.metric !== 'total') p.set('m', state.metric);
  if (state.relative) p.set('rel', '1');
  if (state.real) p.set('inf', '1');
  if (state.topN !== 10) p.set('n', state.topN);
  if (state.weighting !== 'cap') p.set('w', state.weighting);
  if (state.span !== '10y') p.set('y', state.span);
  if (state.range) p.set('r', stamp(state.range[0], 0) + '_' + stamp(state.range[1], 1));
  history.replaceState(null, '', '#' + p.toString());
  save('explore', p.toString());
}

// ------------------------------------------------------------ main update
const tri = new Triangle($('tri'), {
  onHover: (c, e) => {
    if (!cur || cur.ghost) return;
    hoverCell = c;
    if (c) showTip(triTip(c), e.clientX, e.clientY); else hideTip();
    renderReadout();
    priceChart.set({ ...priceChart.d, hover: c });
  },
  onClick: c => {
    const same = c && state.pin && c.i === state.pin.i && c.j === state.pin.j;
    selectTrade(same ? null : c);
  },
});
const priceChart = new PriceChart($('price'), {
  onRange: (a, b) => setRangeSlots(a, b),
  // first click = buy date, second click (later) = sell date
  onPick: i => {
    if (state.buy != null && i > state.buy) selectTrade({ i: state.buy, j: i });
    else if (state.buy != null && i === state.buy) selectTrade(null);
    else selectTrade(null, i);
  },
  onHoverDate: i => {
    extCell = state.buy != null && i != null && i > state.buy ? { i: state.buy, j: i } : null;
    tri.setExternal(extCell);
    if (state.buy != null) renderReadout();
  },
});

/** Choose a trade (both dates) or just a buy date; keeps every view in sync. */
function selectTrade(pin, buy = null) {
  state.pin = pin;
  state.buy = buy;
  extCell = null;
  tri.setPin(pin);
  tri.setBuy(buy);
  tri.setExternal(null);
  renderReadout();
  renderPrice();
}
const overview = new Overview($('overview'), { onRange: (a, b) => setRangeSlots(a, b), onReset: () => setRange(null) });
const winChart = new WinChart($('win'), { onHold: h => tri.setHoldHighlight(h) });
const spreadChart = new SpreadChart($('spread'), { onHold: h => tri.setHoldHighlight(h) });
const scatter = new Scatter($('scatter'), {
  onPick: k => {
    const m = /^@(top|ex):(\d+)$/.exec(k);
    if (m) { state.topN = +m[2]; setAsset('@' + m[1]); } else setAsset(k);
  },
});

function setRange(r) {
  state.range = r;
  state.pin = null;
  state.buy = null;
  update();
}
/** Zoom to slots a..b of the current view (from dragging on a chart). */
function setRangeSlots(a, b) {
  const v = cur.view;
  setRange([v.time(a), v.intraday ? v.time(b) : v.time(b) + END_OF_DAY]);
}

function setAsset(k) {
  if (!D.has(k)) return;
  state.asset = k;
  state.pin = null;
  state.buy = null;
  if (k === state.bench) state.relative = false;
  update();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

const SHORT = view => 63 * view.perDay; // under ~3 months, "per year" numbers are silly

function update() {
  const id = ++reqId;
  setReal(state.real);
  const again = () => { if (id === reqId) update(); };
  // this stock's and the benchmark's daily prices come first; until they land,
  // keep showing what's there (the loading placeholders, on the first visit)
  const need = [state.asset, state.bench];
  if (!D.loaded(need)) {
    D.ensure(need).then(again, e => { if (id === reqId) loadFailed(e); });
    return;
  }
  const rel = state.relative && state.bench !== state.asset;
  const pv = pickView(rel ? [state.asset, state.bench] : [state.asset],
    { span: state.range ? null : state.span, range: state.range });
  if (pv.loading) pv.promise.then(again);
  const { view, i0, i1 } = pv;
  // the benchmark line is optional at intraday detail: fetch it, redraw when it lands
  if (view.intraday && !rel && state.bench !== state.asset && !view.has(state.bench) && hasIntraday(state.bench, view.res)) {
    loadIntraday(state.bench).then(again);
  }

  // keep a chosen trade when the view's detail changes (stand-in -> fine data)
  if (cur && cur.view !== view) {
    const move = i => view.indexAt(cur.view.time(i));
    if (state.pin) { const p = { i: move(state.pin.i), j: move(state.pin.j) }; state.pin = p.j > p.i ? p : null; }
    if (state.buy != null) state.buy = move(state.buy);
  }
  if (state.pin && (state.pin.i < i0 || state.pin.j > i1)) state.pin = null;
  if (state.buy != null && (state.buy < i0 || state.buy >= i1)) state.buy = null;

  const L = view.logLevels(state.asset);
  const LB = view.logLevels(state.bench);
  // first slot with prices: later than i0 when the stock is younger than the window
  let d0 = i0;
  while (d0 < i1 && !(Number.isFinite(L[d0]) && (!rel || Number.isFinite(LB[d0])))) d0++;
  const short = i1 - d0 < SHORT(view);
  const band = flatBand(state.band, view, i1 - d0 + 1);
  const metric = short ? 'total' : state.metric;
  const benchOk = state.bench !== state.asset && Number.isFinite(LB[d0]) && Number.isFinite(LB[i1]);
  cur = { ...pv, d0, L, LB, rel, metric, short, benchOk, band };

  syncControls();
  renderTitle();
  queueRisk();
  writeHash();

  // a 1-day window shown as 2 daily prices is not worth drawing: show the ghost instead
  if (pv.loading && i1 - i0 < 15) {
    cur.ghost = true;
    skeletons();
    return;
  }
  cur.ghost = false;
  const cell = makeCellFn(L, LB, metric, rel, view.perYear);
  const pair = rel ? (i, j) => (L[j] - L[i]) - (LB[j] - LB[i]) : (i, j) => L[j] - L[i];
  const auto = autoDomain(cell, d0, i1, metric, view.perYear);
  const k = Math.pow(2, -state.contrast);
  const domain = { pos: auto.pos * k, neg: auto.neg * k };
  Object.assign(cur, { cell, pair, domain });
  cur.summary = triangleSummary(pair, d0, i1);

  tri.setPin(state.pin);
  tri.setBuy(state.buy);
  tri.render({
    i0, i1, cell, domain,
    band: band / 100,
    scale: state.cb ? 'colorblind' : 'classic',
    ticks: view.ticks(i0, i1, 12),
    guides: state.guides ? view.guides(i1 - i0 + 1) : [],
    badge: pv.loading ? `Loading ${RES[pv.wantRes].label} detail…` : null,
    start: d0 > i0 ? d0 : null,
    startLabel: `${nameOf(state.asset)} started trading ${view.fmt(d0, true)}`,
  });

  renderKpis();
  renderLegend();
  renderReadout();
  renderPrice();
  renderHold();
}

let booted = false;

/** Loading placeholders, drawn by each chart at its real size and position. */
function skeletons() {
  tri.skeleton();
  priceChart.skeleton();
  overview.skeleton();
  winChart.skeleton();
  spreadChart.skeleton();
  // invisible stand-in text keeps each line at its real height, so nothing shifts on load
  const ghostText = t => `<span class="sk-text">${t}</span>`;
  // same markup as the real "no trade selected" readout, so it is the same height
  $('readout').innerHTML = `
    <div class="ro-label">${ghostText('All 3,402,846 buy/sell pairs in this range')}</div>
    <div class="ro-big">${ghostText('95%')}</div>
    <div class="ro-sub">${ghostText('of them made money (dividends reinvested).')}</div>`;
  const lb = $('legendBar');
  lb.getContext('2d').clearRect(0, 0, lb.width, lb.height);
  lb.closest('.legend').classList.add('ghost');
  $('legendTicks').innerHTML = [0, 25, 50, 75, 100].map(x => `<span style="left:${x}%">${ghostText('+00%')}</span>`).join('');
  if (!booted) {
    $('bandVal').innerHTML = ghostText('±2%');
    $('benchInput').value = 'S&P 500';
    $('benchDesc').innerHTML = ghostText('The 500 biggest US companies, weighted by size, dividends included. The default yardstick.');
  }
  $('kpis').innerHTML = ['Held the whole range', 'Per year', 'Worst drop', 'S&amp;P 500 / yr'].map(a =>
    `<div><dt>${a}</dt><dd>${ghostText(a.startsWith('Held') ? '00.0× your money' : '+00.0%')}</dd></div>`).join('');
  $('legendCap').innerHTML = ghostText('Total gain, buy to sell, dividends reinvested. Gray = within ±2%.');
  // same markup as the real keys (swatch + name), so they wrap the same way
  const key = `<span><i class="sk-fill"></i>${ghostText('Apple')}</span><span><i class="sk-fill"></i>${ghostText('S&amp;P 500')}</span>`;
  $('priceKey').innerHTML = $('winKey').innerHTML = key;
  $('spreadKey').innerHTML = key + `<span><i class="sk-fill band"></i>${ghostText('middle 80%')}</span>`;
  $('winTake').innerHTML = ghostText('Held for 1 trading day, it made money 52% of the time, close to a coin flip. Held 13 months or longer, it made money at least 90% of the time.');
  $('spreadTake').innerHTML = ghostText('Held 1 year, most outcomes landed between +1% and +75%. Held 8.9 years, between +26% and +29% per year. Longer holds narrow the range.');
}

/** The risk section only waits for the first download (later views reuse daily data). */
function riskSkeleton() {
  const g = t => `<span class="sk-text">${t}</span>`;
  scatter.skeleton();
  $('riskSub').innerHTML = g('Dec 2016 – Dec 2026, the same dates as above.');
  $('scatterKey').innerHTML = [['dot', 'Apple'], ['', 'Only the top N biggest'], ['', 'S&amp;P 500 without its top N'],
    ['dot', 'Indexes &amp; funds'], ['dot', 'Single big companies']]
    .map(([cls, t]) => `<span><i class="${cls} sk-fill"></i>${g(t)}</span>`).join('');
  $('riskExplain').innerHTML = g('Green line: own only the N biggest S&amp;P 500 companies, re-checked daily (labels show N). Orange line: the other ~490 companies, i.e. the S&amp;P 500 with the top N removed. At N = 1 it’s the "S&amp;P 499". Higher means faster growth. Further right means a bumpier ride. Click a dot to open its triangle.');
  const items = Array.from({ length: 10 }, () => `<li><span>${g('1. Company name')}</span><span>${g('0.0%')}</span></li>`).join('');
  $('names').innerHTML = [0, 1].map(() => `<div><h4>${g('Biggest 10 in 2016 · share of S&amp;P')}</h4><ol>${items}</ol></div>`).join('');
  const head = `<tr><th>Investment</th><th>Growth / year</th><th>Bumpiness</th><th>Worst drop</th><th>$10,000 became</th></tr>`;
  const row = name => `<tr><td><span class="sw sk-fill"></span>${g(name)}</td><td>${g('+00.0%')}</td><td>${g('00%')}</td>` +
    `<td>${g('−00%')}<span class="muted">${g('2008–2009')}</span></td><td>${g('$00,000')}</td></tr>`;
  const names = ['Apple', 'S&amp;P 500', 'Top 10 only', 'S&amp;P 490', 'S&amp;P 500 equal weight', 'Cash (T-bills)'];
  $('statsTable').innerHTML = `<thead>${head}</thead><tbody>${names.map(row).join('')}</tbody>`;
}

// ------------------------------------------------------------ title + kpis
function loadFailed(e) {
  $('assetName').textContent = 'Couldn’t load prices';
  $('assetBlurb').textContent = `${e.message}. Check your connection and reload the page.`;
}

function renderTitle() {
  const m = D.meta(state.asset);
  $('assetTicker').textContent = state.asset.startsWith('@') ? 'CUSTOM PORTFOLIO'
    : m.kind === 'bench' ? 'INDEX / FUND' : state.asset;
  $('assetName').textContent = m.name;
  let blurb = m.desc || '';
  if (!blurb && m.cap) {
    const c = D.latestCap(state.asset);
    blurb = `Estimated company size today: ${fmtCap(c)}. Data since ${fmtYear(m.s)}.`;
  } else if (!blurb) blurb = `Data since ${fmtYear(m.s)}.`;
  $('assetBlurb').textContent = blurb;
  if (m.av) avBlurb(m);
  document.title = `${m.name} · TradeAnalyzer`;
}

/** For a stock loaded from Alpha Vantage: how fresh the saved copy is, and a way to refresh it. */
function avBlurb(m, status = '') {
  const el = $('assetBlurb');
  const busy = isRefreshing(state.asset);
  el.innerHTML = `Loaded from Alpha Vantage ${ago(m.av.fetched)}, prices through ${fmtDate(m.av.last, true)}. ` +
    (busy ? '<span class="muted">Refreshing…</span>'
      : `<button class="ro-link" id="avRefresh" title="Download the latest prices again (uses 2 of the 25 free daily requests)">Refresh</button>`) +
    (status ? ` <span class="muted">${status}</span>` : '');
  const b = $('avRefresh');
  if (!b) return;
  b.addEventListener('click', () => {
    const k = state.asset;
    refreshAV(k).catch(e => { if (state.asset === k) avBlurb(D.meta(k), e.message); });
    avBlurb(m);
  });
}

function renderKpis() {
  const { i0, d0, i1, view, short } = cur;
  const s = seriesStats(view.levels(state.asset), d0, i1, view.perYear);
  const sb = cur.benchOk ? seriesStats(view.levels(state.bench), d0, i1, view.perYear) : null;
  const k = [];
  if (s) {
    k.push([d0 > i0 ? 'Since it started trading' : 'Held the whole range', `<span class="${s.total >= 0 ? 'up' : 'down'}">${fmtGain(s.total)}</span>`]);
    if (!short) k.push(['Per year', fmtPct(s.cagr)]);
    k.push(['Worst drop', `<span class="down">${fmtPct(s.maxDD, 0)}</span>`]);
    if (sb) k.push(short ? [nameOf(state.bench), fmtGain(sb.total)] : [`${nameOf(state.bench)} / yr`, fmtPct(sb.cagr)]);
  }
  $('kpis').innerHTML = k.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
}

// ------------------------------------------------------------ legend
function renderLegend() {
  $('legendBar').closest('.legend').classList.remove('ghost');
  drawLegend({ bar: $('legendBar'), ticks: $('legendTicks'), cap: $('legendCap') }, {
    domain: cur.domain,
    colorblind: state.cb,
    band: cur.band,
    relative: cur.rel,
    metric: cur.metric,
    real: state.real,
    benchName: nameOf(state.bench),
  });
}

// ------------------------------------------------------------ readout
const F = (i, long) => cur.view.fmt(i, long);
const hold = h => cur.view.fmtHold(h);

function tradeNumbers(i, j) {
  const A = cur.view.levels(state.asset), B = cur.view.levels(state.bench);
  const g = A[j] / A[i];
  const gb = B[j] / B[i];
  const years = (j - i) / cur.view.perYear;
  let peak = A[i], dd = 0;
  for (let k = i; k <= j; k++) { if (A[k] > peak) peak = A[k]; dd = Math.min(dd, A[k] / peak - 1); }
  return {
    g, gb, years,
    total: g - 1,
    annual: Math.pow(g, 1 / years) - 1,
    btotal: gb - 1,
    bannual: Math.pow(gb, 1 / years) - 1,
    dd,
    yearly: j - i >= SHORT(cur.view), // per-year rates for short holds are wild extrapolations
  };
}

function triTip(c) {
  const t = tradeNumbers(c.i, c.j);
  const cls = t.total >= 0 ? 'up' : 'down';
  const hasB = state.bench !== state.asset && Number.isFinite(t.gb);
  return `<div class="tip-h">Buy ${F(c.i)} → sell ${F(c.j)}</div>
    <div class="tip-big ${cls}">${fmtGain(t.total)}</div>
    ${t.yearly ? `<div class="tip-r">Per year<b>${fmtPct(t.annual)}</b></div>` : ''}
    <div class="tip-r">$1,000 became<b>${fmtMoney(1000 * t.g)}</b></div>
    ${hasB ? `<div class="tip-r">${nameOf(state.bench)}, same dates<b>${fmtGain(t.btotal)}</b></div>` : ''}
    <div class="tip-note">held ${hold(c.j - c.i)} · click to pin</div>`;
}

function renderReadout() {
  const el = $('readout');
  if (!cur || cur.ghost) return;
  const c = hoverCell || extCell || state.pin;
  const bname = nameOf(state.bench);
  const wireButtons = () => {
    el.querySelectorAll('[data-pin]').forEach(b => b.addEventListener('click', () => {
      const [i, j] = b.dataset.pin.split(',').map(Number);
      selectTrade({ i, j });
    }));
    el.querySelectorAll('[data-clear]').forEach(b => b.addEventListener('click', () => selectTrade(null)));
  };
  if (!c && state.buy != null) {
    const A = cur.view.levels(state.asset);
    const last = cur.i1;
    const g = A[last] / A[state.buy];
    el.innerHTML = `
      <div class="ro-label">Bought ${F(state.buy, true)}<span class="pinned-tag">PICK A SELL DATE</span></div>
      <div class="ro-sub" style="margin-top:8px">Now click a later date on the price chart, or a spot in the highlighted
        column of the triangle. Each spot in that column is the same buy with a different sell date.</div>
      <div class="ro-rows">
        <div class="ro-row">Held until ${F(last)}<b class="${g >= 1 ? 'up' : 'down'}">${fmtMoney(1000 * g)}</b></div>
        <div class="ro-row">Total gain<b>${fmtPct(g - 1)}</b></div>
      </div>
      <div class="ro-hint"><button class="ro-link" data-clear>Cancel</button></div>`;
    wireButtons();
    return;
  }
  if (!c) {
    const s = cur.summary;
    const verb = cur.rel ? `beat ${bname}` : state.real ? 'beat inflation' : 'made money';
    el.innerHTML = `
      <div class="ro-label">All ${s.count.toLocaleString()} buy/sell pairs in this range</div>
      <div class="ro-big ${s.share >= 0.5 ? 'up' : 'down'}">${Math.round(s.share * 100)}%</div>
      <div class="ro-sub">of them ${verb}${cur.rel ? '' : ' (dividends reinvested)'}.</div>`;
    return;
  }
  const t = tradeNumbers(c.i, c.j);
  const hasB = state.bench !== state.asset && Number.isFinite(t.gb);
  const diff = 1000 * (t.g - t.gb);
  el.innerHTML = `
    <div class="ro-label">Buy ${F(c.i, true)} → sell ${F(c.j, true)}${c === state.pin && !hoverCell ? '<span class="pinned-tag">SELECTED</span>' : ''}</div>
    <div class="ro-big ${t.total >= 0 ? 'up' : 'down'}">${fmtMoney(1000 * t.g)}</div>
    <div class="ro-sub">is what $1,000 became after ${hold(c.j - c.i)}.</div>
    <div class="ro-rows">
      <div class="ro-row">Total gain<b class="${t.total >= 0 ? 'up' : 'down'}">${fmtPct(t.total)}</b></div>
      ${t.yearly ? `<div class="ro-row">Per year<b>${fmtPct(t.annual)}</b></div>` : ''}
      <div class="ro-row">Worst drop while holding<b class="down">${fmtPct(t.dd, 0)}</b></div>
      ${hasB ? `
      <div class="ro-row">${bname}, same dates<b>${fmtMoney(1000 * t.gb)}</b></div>
      ${t.yearly ? `<div class="ro-row">${bname} per year<b>${fmtPct(t.bannual)}</b></div>` : `<div class="ro-row">${bname} total gain<b>${fmtPct(t.btotal)}</b></div>`}
      <div class="ro-row">${diff >= 0 ? 'Ahead of' : 'Behind'} ${bname} by<b class="${diff >= 0 ? 'up' : 'down'}">${fmtMoney(Math.abs(diff))}</b></div>` : ''}
    </div>
    ${c === state.pin && !hoverCell ? '<div class="ro-hint"><button class="ro-link" data-clear>Clear this trade</button> (or press Esc)</div>' : ''}`;
  wireButtons();
}

// ------------------------------------------------------------ price chart
function renderPrice() {
  if (!cur || cur.ghost) return;
  const { i0, i1, lo, hi, view } = cur;
  const showB = cur.benchOk;
  priceChart.set({
    i0, i1, view,
    A: view.levels(state.asset),
    B: showB ? view.levels(state.bench) : null,
    aName: nameOf(state.asset),
    bName: nameOf(state.bench),
    buy: state.pin ? state.pin.i : state.buy,
    sell: state.pin ? state.pin.j : null,
    hover: hoverCell,
  });
  overview.set({ lo, hi, i0, i1, view, A: view.levels(state.asset) });
  $('priceKey').innerHTML =
    `<span><i style="background:${COLORS.asset}"></i>${nameOf(state.asset)}</span>` +
    (showB ? `<span><i class="dash" style="border-color:${COLORS.bench}"></i>${nameOf(state.bench)}</span>` : '');
}

// ------------------------------------------------------------ holding charts
function renderHold() {
  const { d0: i0, i1, LB, pair, rel, view } = cur; // only the dates the stock traded
  const rows = byHold(pair, i0, i1, view.perYear);
  const showB = !rel && cur.benchOk;
  const bench = showB ? byHold((i, j) => LB[j] - LB[i], i0, i1, view.perYear) : null;
  const aName = nameOf(state.asset), bName = nameOf(state.bench);
  const d = { rows, bench, maxH: i1 - i0, aName, bName, relative: rel, view };
  winChart.set(d);
  spreadChart.set(d);

  $('winTitle').textContent = rel ? `How often did it beat ${bName}?` : state.real ? 'How often did you beat inflation?' : 'How often did you make money?';
  $('spreadTitle').textContent = rel ? `By how much per year, vs ${bName}?` : 'How much, per year?';
  const key = `<span><i style="background:${COLORS.asset}"></i>${aName}</span>` +
    (showB ? `<span><i class="dash" style="border-color:${COLORS.bench}"></i>${bName}</span>` : '');
  $('winKey').innerHTML = key;
  $('spreadKey').innerHTML = key +
    `<span><i class="band" style="background:rgba(51,140,237,0.3)"></i>middle 80%</span>`;

  // plain-language takeaways
  const at = h => rows.reduce((b, r) => Math.abs(r.h - h) < Math.abs(b.h - h) ? r : b, rows[0]);
  if (!rows.length) { $('winTake').textContent = ''; $('spreadTake').textContent = ''; return; }
  const verb = rel ? `beat ${bName}` : state.real ? 'beat inflation' : 'made money';
  const short = at(view.perDay > 1 && i1 - i0 < view.perDay * 2 ? 1 : view.perDay);
  const sure = rows.find(r => r.h >= 20 && rows.filter(x => x.h >= r.h).every(x => x.win >= 0.9));
  const coin = short.win > 0.4 && short.win < 0.6 ? ', close to a coin flip' : '';
  let w = `Held for ${view.fmtHold(short.h)}, it ${verb} <b>${Math.round(short.win * 100)}%</b> of the time${coin}. `;
  if (sure) w += `Held <b>${view.fmtHold(sure.h)}</b> or longer, it ${verb} at least <b>90%</b> of the time.`;
  else {
    const last = rows[rows.length - 1];
    if (last.win < 0.9) w += `Even the longest holds in this range only ${verb} <b>${Math.round(last.win * 100)}%</b> of the time.`;
    else w += `Held ${view.fmtHold(last.h)}, the longest possible here, it ${verb} <b>${Math.round(last.win * 100)}%</b> of the time.`;
  }
  $('winTake').innerHTML = w;

  const yr = rows.find(r => r.h >= view.perYear);
  const long = rows.filter(r => r.h >= spreadMinHold(view)).slice(-1)[0];
  if (yr && long && long.h > yr.h * 2) {
    $('spreadTake').innerHTML = `Held 1 year, most outcomes landed between <b>${fmtPct(yr.p10, 0)}</b> and <b>${fmtPct(yr.p90, 0)}</b>. ` +
      `Held ${view.fmtHold(long.h)}, between <b>${fmtPct(long.p10, 0)}</b> and <b>${fmtPct(long.p90, 0)}</b> per year. Longer holds narrow the range.`;
  } else $('spreadTake').textContent = '';
}

// ------------------------------------------------------------ risk / reward
// The risk section sits below the fold and takes a while to compute, so it is
// drawn just after the next paint: the top of the page fills in first.
// It needs every index and big company, which is most of the price data, so it
// downloads them only after the top of the page is showing.
let riskQueued = false;
const riskNeeds = () => [state.asset, state.bench, ...D.allKeys().filter(k => {
  const m = D.meta(k);
  return m.kind === 'bench' || m.kind === 'hidden' || m.cap;
})];
function queueRisk() {
  if (riskQueued) return;
  const need = riskNeeds();
  if (!D.loaded(need)) {
    D.ensure(need).then(queueRisk, e => {
      $('riskSub').textContent = `Couldn't load the prices this section needs. ${e.message}`;
    });
    return;
  }
  riskQueued = true;
  requestAnimationFrame(() => setTimeout(() => { riskQueued = false; renderRisk(); }));
}

function renderRisk() {
  // daily data only: map the window's dates onto the daily grid
  const day = getView('day');
  const i0 = day.indexAt(cur.view.time(cur.i0));
  const i1 = day.indexAt(cur.view.time(cur.i1));
  $('topNVal').textContent = state.topN;
  if (i1 - i0 < 60) {
    scatter.set({ points: [], curves: { top: [], ex: [] }, message: 'Comparing risk and reward needs at least 3 months. Pick 6M or longer.' });
    $('riskSub').textContent = `${fmtDate(i0, true)} – ${fmtDate(i1, true)}.`;
    $('scatterKey').innerHTML = $('names').innerHTML = $('riskExplain').innerHTML = '';
    $('statsTable').innerHTML = '';
    return;
  }
  const pt = (key, kind, label, levels) => {
    const s = seriesStats(levels, i0, i1);
    return s ? { x: s.vol, y: s.cagr, dd: s.maxDD, label, kind, key, s } : null;
  };
  const points = [];
  const missing = [];
  for (const k of D.allKeys()) {
    const m = D.meta(k);
    if (m.kind === 'hidden' || k === state.asset) continue;
    if (m.kind === 'bench') {
      const p = pt(k, 'bench', m.name, day.levels(k));
      if (p) points.push(p); else missing.push(`${m.name} (from ${fmtYear(m.s)})`);
    } else if (m.cap) {
      const p = pt(k, 'stock', m.name, day.levels(k));
      if (p) points.push(p);
    }
  }
  const a = pt(state.asset, 'asset', nameOf(state.asset), day.levels(state.asset));
  if (a) points.push(a);

  const curves = { top: [], ex: [] };
  for (let N = 1; N <= NMAX; N++) {
    const t = seriesStats(day.adjust(topLevels(N, state.weighting)), i0, i1);
    if (t) curves.top.push({ x: t.vol, y: t.cagr, dd: t.maxDD, n: N, label: `Top ${N} only`, key: `@top:${N}` });
    const e = seriesStats(day.adjust(exLevels(N)), i0, i1);
    if (e) curves.ex.push({ x: e.vol, y: e.cagr, dd: e.maxDD, n: N, label: `S&P ${500 - N} (S&P 500 minus top ${N})`, key: `@ex:${N}` });
  }
  scatter.set({ points, curves, selectedN: state.topN });

  $('riskSub').textContent = `${fmtDate(i0)} – ${fmtDate(i1)}, the same dates as above.` +
    (missing.length ? ` Not shown (too little history for this range): ${missing.join(', ')}.` : '');
  $('scatterKey').innerHTML =
    `<span><i class="dot" style="background:${COLORS.asset}"></i>${nameOf(state.asset)}</span>` +
    `<span><i style="background:${COLORS.top}"></i>Only the top N biggest</span>` +
    `<span><i style="background:${COLORS.ex}"></i>S&amp;P 500 without its top N</span>` +
    `<span><i class="dot" style="background:#c9ced6"></i>Indexes &amp; funds</span>` +
    `<span><i class="dot" style="background:rgba(123,132,144,0.5)"></i>Single big companies</span>`;

  $('topNVal').textContent = state.topN;
  const N = state.topN;
  $('riskExplain').innerHTML =
    `<b style="color:var(--top)">Green line</b>: own only the N biggest S&amp;P 500 companies, re-checked daily (labels show N). ` +
    `<b style="color:var(--ex)">Orange line</b>: the other ~${500 - N} companies, i.e. the S&amp;P 500 with the top N removed. At N = 1 it's the "S&amp;P 499". ` +
    `Higher means faster growth. Further right means a bumpier ride. Click a dot to open its triangle.`;

  // top names at start and end of range
  const list = (t, title) => {
    const xs = topNames(t, Math.min(N, 10));
    if (!xs.length) return '';
    const more = N > 10 ? `<li><span>+ ${N - 10} more</span><span></span></li>` : '';
    return `<div><h4>${title}</h4><ol>${xs.map((x, k) =>
      `<li><span>${k + 1}. ${x.name}</span><span>${(x.share * 100).toFixed(1)}%</span></li>`).join('')}${more}</ol></div>`;
  };
  $('names').innerHTML = list(i0, `Biggest ${N} in ${fmtYear(i0)} · share of S&P`) + list(Math.min(i1, D.size() - 2), `Biggest ${N} in ${fmtYear(i1)}`);

  // table
  const rows = [
    [state.asset, COLORS.asset],
    state.bench !== state.asset ? [state.bench, COLORS.bench] : null,
    state.asset !== '@top' ? ['@top', COLORS.top] : null,
    state.asset !== '@ex' ? ['@ex', COLORS.ex] : null,
    D.has('SPXEW') && ![state.bench, state.asset].includes('SPXEW') ? ['SPXEW', null] : null,
    D.has('CASH') && ![state.bench, state.asset].includes('CASH') ? ['CASH', null] : null,
  ].filter(Boolean);
  const head = `<tr><th>Investment</th><th>Growth / year</th><th>Bumpiness</th><th>Worst drop</th><th>$10,000 became</th></tr>`;
  const body = rows.map(([k, color]) => {
    const s = seriesStats(day.levels(k), i0, i1);
    const sw = `<span class="sw" style="background:${color || 'transparent'};${color ? '' : 'border:1px solid #4c545f'}"></span>`;
    if (!s) return `<tr class="na"><td>${sw}${nameOf(k)}</td><td colspan="4">not enough history for this range</td></tr>`;
    return `<tr><td>${sw}${nameOf(k)}</td><td class="${s.cagr >= 0 ? 'up' : 'down'}">${fmtPct(s.cagr)}</td>` +
      `<td>${Math.round(s.vol * 100)}%</td><td>${fmtPct(s.maxDD, 0)}<span class="muted">${fmtYear(s.ddStart)}–${fmtYear(s.ddEnd)}</span></td>` +
      `<td>${fmtMoney(10000 * s.growth)}</td></tr>`;
  }).join('');
  $('statsTable').innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
}

// ------------------------------------------------------------ controls
function syncControls() {
  document.querySelectorAll('#weighting button').forEach(b => b.classList.toggle('on', b.dataset.w === state.weighting));
  benchPicker?.sync();
  $('benchDesc').textContent = D.meta(state.bench).desc ||
    `A single stock as the yardstick: each trade is compared with buying ${nameOf(state.bench)} on the same dates.`;
  $('relative').checked = state.relative;
  $('relative').disabled = state.bench === state.asset;
  $('band').value = state.band;
  $('bandVal').title = cur.band !== state.band ? `±${state.band}% over a year, scaled down for this shorter range` : '';
  $('bandVal').textContent = `±${cur.band}%${cur.metric === 'annual' ? ' per year' : ''}`;
  const annualBtn = document.querySelector('#metric [data-m="annual"]');
  annualBtn.disabled = cur.short;
  annualBtn.title = cur.short ? 'Needs a date range of at least 3 months' : '';
  document.querySelectorAll('#metric button').forEach(b => b.classList.toggle('on', b.dataset.m === cur.metric));
  $('contrast').value = state.contrast;
  $('guides').checked = state.guides;
  $('cb').checked = state.cb;
  $('real').checked = state.real;
  $('real').disabled = !cpiAvailable();
  $('growthTitle').textContent = state.real ? 'Growth of $1,000, in today’s dollars' : 'Growth of $1,000';
  $('topN').value = state.topN;
  // presets longer than the stock's history still work (the time before it listed is blank);
  // only 1D needs minute prices, which not every series has
  document.querySelectorAll('#ranges button').forEach(b => {
    const k = b.dataset.span;
    b.classList.toggle('on', !state.range && state.span === k);
    const ok = spanAvailable(state.asset, k);
    b.disabled = !ok;
    b.title = ok ? '' : 'Needs minute-by-minute prices, which this one doesn’t have';
  });
  // the date boxes always show the current window
  const ymd = i => { const p = cur.view.parts(i); return `${p.y}-${String(p.mo + 1).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };
  const iso = i => D.dateOf(i).toISOString().slice(0, 10);
  for (const [id, i] of [['from', cur.i0], ['to', cur.i1]]) {
    const el = $(id);
    if (document.activeElement !== el) el.value = ymd(i);
    el.min = iso(0); el.max = iso(D.size() - 1);
  }
  $('customRange').classList.toggle('on', !!state.range);
  picker.sync();
  // back to the comparison as it was left; the first time, start it with this stock
  $('navCompare').href = saved('compare') ? 'compare.html#' + saved('compare')
    : `compare.html#s=${encodeURIComponent([state.asset, state.bench].join(','))}${state.real ? '&inf=1' : ''}`;
}

function wireControls() {
  // any stock, index, fund or custom portfolio can be the benchmark
  benchPicker = createPicker($('benchPicker'), {
    groups: () => defaultGroups(['@top', '@ex']),
    onChoose: k => { state.bench = k; update(); },
    current: () => state.bench,
  });

  $('metric').addEventListener('click', e => {
    const m = e.target.dataset.m; if (!m) return;
    state.metric = m; update();
  });
  $('weighting').addEventListener('click', e => {
    const w = e.target.dataset.w; if (!w) return;
    state.weighting = w; update();
  });
  $('relative').addEventListener('change', e => { state.relative = e.target.checked; update(); });
  $('guides').addEventListener('change', e => { state.guides = e.target.checked; update(); });
  $('cb').addEventListener('change', e => { state.cb = e.target.checked; update(); });
  $('real').addEventListener('change', e => { state.real = e.target.checked; update(); });
  let t;
  const debounced = fn => { clearTimeout(t); t = setTimeout(fn, 30); };
  $('band').addEventListener('input', e => { state.band = +e.target.value; debounced(update); });
  $('contrast').addEventListener('input', e => { state.contrast = +e.target.value; debounced(update); });
  $('topN').addEventListener('input', e => { state.topN = +e.target.value; $('topNVal').textContent = state.topN; debounced(update); });
  $('ranges').addEventListener('click', e => {
    const k = e.target.dataset.span; if (!k) return;
    state.span = k;
    setRange(null);
  });
  const applyDates = () => {
    const a = Date.parse($('from').value + 'T00:00Z'), b = Date.parse($('to').value + 'T00:00Z');
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    setRange([Math.min(a, b), Math.max(a, b) + END_OF_DAY]);
  };
  $('from').addEventListener('change', applyDates);
  $('to').addEventListener('change', applyDates);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && (state.pin || state.buy != null)) selectTrade(null);
  });
  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { tri.layout(); update(); }, 120);
  });
}

// ------------------------------------------------------------ boot
async function boot() {
  // ghosts first, at full size, while the price file downloads
  tri.layout();
  skeletons();
  riskSkeleton();
  $('assetTicker').innerHTML = '<span class="sk-text">AAPL</span>';
  $('assetName').innerHTML = '<span class="sk-text">Loading prices</span>';
  $('assetBlurb').innerHTML = '<span class="sk-text">Estimated company size today: $0.00T. Data since 1985.</span>';
  $('asof').innerHTML = '<span class="sk-text">Prices through Dec 7, 2026</span>';
  $('genStamp').innerHTML = '<span class="sk-text">Last refresh: 2026-12-07 23:41 UTC.</span>';
  document.documentElement.classList.remove('booting');
  showVersion($('version'));
  try {
    await Promise.all([D.loadData(), loadIntradayIndex(), loadCpi()]);
  } catch (e) {
    document.querySelector('main').innerHTML = `<div class="error">Couldn't load price data. ${e.message}</div>`;
    return;
  }
  booted = true;
  readHash();
  if (!D.has(state.asset) && !loadCachedAV(state.asset)) state.asset = 'AAPL';
  if (!D.has(state.bench) && !loadCachedAV(state.bench)) state.bench = 'SPX';
  const gen = D.generated();
  $('asof').textContent = `Prices through ${fmtDate(D.size() - 1, true)}`;
  $('genStamp').textContent = `Last refresh: ${gen}.`;
  wireControls();
  // a saved Alpha Vantage stock was refreshed in the background: redraw with the new prices
  onAVUpdate(k => { if (k === state.asset || k === state.bench) update(); });
  picker = createPicker($('picker'), {
    groups: () => defaultGroups(['@top', '@ex']),
    onChoose: setAsset,
    current: () => state.asset,
  });
  await document.fonts.ready.catch(() => {});
  tri.layout();
  update();
}

boot();
