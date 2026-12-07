import * as D from './data.js';
import { PER_YEAR } from './data.js';
import { Triangle } from './triangle.js';
import { PriceChart, Overview, WinChart, SpreadChart, Scatter, COLORS, showTip, hideTip } from './charts.js';
import { makeCellFn, seriesStats, byHold, triangleSummary, autoDomain } from './stats.js';
import { drawLegend } from './legend.js';
import { createPicker, defaultGroups, loadCachedAV } from './picker.js';
import { topLevels, exLevels, topNames, NMAX } from './portfolio.js';
import { fmtDate, fmtPct, fmtGain, fmtMoney, fmtHold, fmtCap, fmtYear } from './format.js';

const $ = id => document.getElementById(id);

const state = {
  asset: 'AAPL',
  bench: 'SPX',
  metric: 'total',     // 'total' | 'annual'
  relative: false,     // color by beating the benchmark
  span: 10,            // date-range preset in years (0 = everything)
  range: null,         // custom [i0, i1] from dragging on the chart; overrides span
  band: 2,             // percent treated as flat
  contrast: 0,         // log2 multiplier on color intensity
  guides: true,
  cb: false,
  topN: 10,
  weighting: 'cap',
  pin: null,           // chosen trade {i: buy day, j: sell day}
  buy: null,           // buy day chosen on the price chart, waiting for a sell date
};

let cur = null;      // everything computed for the current view
let hoverCell = null; // trade under the mouse in the triangle
let extCell = null;
let picker = null;   // trade under the mouse on the price chart (while picking a sell date)

// ------------------------------------------------------------ virtual series
D.registerVirtual('@top',
  () => ({
    name: `Top ${state.topN} only`,
    kind: 'custom',
    desc: `Only the ${state.topN} biggest companies in the S&P 500, re-checked daily` +
      (state.weighting === 'equal' ? ', with equal money in each.' : ', weighted by size.') + ' Estimated.',
  }),
  () => topLevels(state.topN, state.weighting));
D.registerVirtual('@ex',
  () => ({
    name: `S&P ${500 - state.topN}`,
    kind: 'custom',
    desc: `The S&P 500 with its ${state.topN} biggest ${state.topN === 1 ? 'company' : 'companies'} removed. Estimated.`,
  }),
  () => exLevels(state.topN));

const nameOf = k => D.meta(k).name;

// ------------------------------------------------------------ URL state
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('a')) state.asset = p.get('a');
  if (p.get('b')) state.bench = p.get('b');
  if (p.get('m') === 'annual') state.metric = 'annual';
  if (p.get('rel') === '1') state.relative = true;
  if (p.get('n')) state.topN = Math.max(1, Math.min(NMAX, +p.get('n') || 10));
  if (p.get('w') === 'equal') state.weighting = 'equal';
  if (p.get('r')) {
    const [a, b] = p.get('r').split('_');
    if (a && b) state.range = [D.indexOf(a), D.indexOf(b)];
  }
  if (p.get('y') != null) state.span = Math.max(0, +p.get('y') || 0);
}
function writeHash() {
  const p = new URLSearchParams();
  p.set('a', state.asset);
  p.set('b', state.bench);
  if (state.metric !== 'total') p.set('m', state.metric);
  if (state.relative) p.set('rel', '1');
  if (state.topN !== 10) p.set('n', state.topN);
  if (state.weighting !== 'cap') p.set('w', state.weighting);
  if (state.span !== 10) p.set('y', state.span);
  if (state.range) {
    const iso = i => D.dateOf(i).toISOString().slice(0, 10);
    p.set('r', iso(state.range[0]) + '_' + iso(state.range[1]));
  }
  history.replaceState(null, '', '#' + p.toString());
}

// ------------------------------------------------------------ window
function computeWindow() {
  const A = D.levels(state.asset);
  let [lo, hi] = D.validRange(A);
  if (state.relative) {
    const [blo, bhi] = D.validRange(D.levels(state.bench));
    if (Math.min(hi, bhi) - Math.max(lo, blo) >= 60) { lo = Math.max(lo, blo); hi = Math.min(hi, bhi); }
  }
  let i0 = lo, i1 = hi;
  if (state.range) {
    i0 = Math.max(lo, state.range[0]);
    i1 = Math.min(hi, state.range[1]);
    if (i1 - i0 < 20) { i0 = lo; i1 = hi; }
  } else if (state.span) {
    i0 = Math.max(lo, hi - Math.round(state.span * PER_YEAR));
  }
  return { lo, hi, i0, i1 };
}

// ------------------------------------------------------------ main update
const tri = new Triangle($('tri'), {
  onHover: (c, e) => {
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
  onRange: (a, b) => setRange([a, b]),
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
const overview = new Overview($('overview'), { onRange: (a, b) => setRange([a, b]), onReset: () => setRange(null) });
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

function setAsset(k) {
  if (!D.has(k)) return;
  state.asset = k;
  state.pin = null;
  state.buy = null;
  if (k === state.bench) state.relative = false;
  update();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function update() {
  const W = computeWindow();
  const { i0, i1 } = W;
  const L = D.logLevels(state.asset);
  const LB = D.logLevels(state.bench);
  const rel = state.relative && state.bench !== state.asset;
  const cell = makeCellFn(L, LB, state.metric, rel);
  const pair = rel ? (i, j) => (L[j] - L[i]) - (LB[j] - LB[i]) : (i, j) => L[j] - L[i];
  const auto = autoDomain(cell, i0, i1, state.metric);
  const k = Math.pow(2, -state.contrast);
  const domain = { pos: auto.pos * k, neg: auto.neg * k };
  if (state.pin && (state.pin.i < i0 || state.pin.j > i1)) state.pin = null;
  if (state.buy != null && (state.buy < i0 || state.buy >= i1)) state.buy = null;

  cur = { ...W, L, LB, rel, cell, pair, domain };
  cur.summary = triangleSummary(pair, i0, i1, state.metric);

  tri.setPin(state.pin);
  tri.setBuy(state.buy);
  tri.render({
    i0, i1, cell, domain,
    band: state.band / 100,
    scale: state.cb ? 'colorblind' : 'classic',
    guides: state.guides,
  });

  syncControls();
  renderTitle();
  renderLegend();
  renderReadout();
  renderPrice();
  renderHold();
  renderRisk();
  writeHash();
}

// ------------------------------------------------------------ title + kpis
function renderTitle() {
  const m = D.meta(state.asset);
  $('assetTicker').textContent = state.asset.startsWith('@') ? 'CUSTOM PORTFOLIO'
    : m.kind === 'bench' ? 'INDEX / FUND' : state.asset;
  $('assetName').textContent = m.name;
  let blurb = m.desc || '';
  if (!blurb && m.k) {
    const c = D.latestCap(state.asset);
    blurb = `Estimated company size today: ${fmtCap(c)}. Data since ${fmtYear(m.s)}.`;
  } else if (!blurb) blurb = `Data since ${fmtYear(m.s)}.`;
  $('assetBlurb').textContent = blurb;
  document.title = `${m.name} · TradeAnalyzer`;

  const { i0, i1 } = cur;
  const s = seriesStats(D.levels(state.asset), i0, i1);
  const sb = state.bench !== state.asset ? seriesStats(D.levels(state.bench), i0, i1) : null;
  const k = [];
  if (s) {
    k.push(['Held the whole range', `<span class="${s.total >= 0 ? 'up' : 'down'}">${fmtGain(s.total)}</span>`]);
    k.push(['Per year', fmtPct(s.cagr)]);
    k.push(['Worst drop', `<span class="down">${fmtPct(s.maxDD, 0)}</span>`]);
    if (sb) k.push([`${nameOf(state.bench)} / yr`, fmtPct(sb.cagr)]);
  }
  $('kpis').innerHTML = k.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
}

// ------------------------------------------------------------ legend
function renderLegend() {
  drawLegend({ bar: $('legendBar'), ticks: $('legendTicks'), cap: $('legendCap') }, {
    domain: cur.domain,
    colorblind: state.cb,
    band: state.band,
    relative: cur.rel,
    metric: state.metric,
    benchName: nameOf(state.bench),
  });
}

// ------------------------------------------------------------ readout
function tradeNumbers(i, j) {
  const A = D.levels(state.asset), B = D.levels(state.bench);
  const g = A[j] / A[i];
  const gb = B[j] / B[i];
  const years = (j - i) / PER_YEAR;
  let peak = A[i], dd = 0;
  for (let k = i; k <= j; k++) { if (A[k] > peak) peak = A[k]; dd = Math.min(dd, A[k] / peak - 1); }
  return {
    g, gb, years,
    total: g - 1,
    annual: Math.pow(g, 1 / years) - 1,
    btotal: gb - 1,
    bannual: Math.pow(gb, 1 / years) - 1,
    dd,
  };
}

function triTip(c) {
  const t = tradeNumbers(c.i, c.j);
  const cls = t.total >= 0 ? 'up' : 'down';
  const hasB = state.bench !== state.asset && Number.isFinite(t.gb);
  return `<div class="tip-h">Buy ${fmtDate(c.i)} → sell ${fmtDate(c.j)}</div>
    <div class="tip-big ${cls}">${fmtGain(t.total)}</div>
    <div class="tip-r">Per year<b>${fmtPct(t.annual)}</b></div>
    <div class="tip-r">$1,000 became<b>${fmtMoney(1000 * t.g)}</b></div>
    ${hasB ? `<div class="tip-r">${nameOf(state.bench)}, same dates<b>${fmtGain(t.btotal)}</b></div>` : ''}
    <div class="tip-note">held ${fmtHold(c.j - c.i)} · click to pin</div>`;
}

function renderReadout() {
  const el = $('readout');
  const c = hoverCell || extCell || state.pin;
  const bname = nameOf(state.bench);
  const howto = `<div class="ro-howto">Every dot in the triangle is one trade. <b>Left-to-right</b> is when you bought,
    <b>bottom-to-top</b> is when you sold. <span class="up">Green</span> made money, <span class="down">red</span> lost it.
    Or click a buy date on the <b>Growth of $1,000</b> chart below, then a sell date.</div>`;
  const wireButtons = () => {
    el.querySelectorAll('[data-pin]').forEach(b => b.addEventListener('click', () => {
      const [i, j] = b.dataset.pin.split(',').map(Number);
      selectTrade({ i, j });
    }));
    el.querySelectorAll('[data-clear]').forEach(b => b.addEventListener('click', () => selectTrade(null)));
  };
  if (!c && state.buy != null) {
    const A = D.levels(state.asset);
    const last = cur.i1;
    const g = A[last] / A[state.buy];
    el.innerHTML = `
      <div class="ro-label">Bought ${fmtDate(state.buy, true)}<span class="pinned-tag">PICK A SELL DATE</span></div>
      <div class="ro-sub" style="margin-top:8px">Now click a later date on the price chart, or a spot in the highlighted
        column of the triangle. Each spot in that column is the same buy with a different sell date.</div>
      <div class="ro-rows">
        <div class="ro-row">Held until ${fmtDate(last)}<b class="${g >= 1 ? 'up' : 'down'}">${fmtMoney(1000 * g)}</b></div>
        <div class="ro-row">Total gain<b>${fmtPct(g - 1)}</b></div>
      </div>
      <div class="ro-hint"><button class="ro-link" data-clear>Cancel</button></div>`;
    wireButtons();
    return;
  }
  if (!c) {
    const s = cur.summary;
    const annual = state.metric === 'annual';
    const fmtBest = v => annual ? fmtPct(Math.exp(v) - 1) + '/yr' : fmtGain(Math.exp(v) - 1);
    const verb = cur.rel ? `beat ${bname}` : 'made money';
    el.innerHTML = `
      ${howto}
      <div class="ro-label">All ${s.count.toLocaleString()} buy/sell pairs in this range</div>
      <div class="ro-big ${s.share >= 0.5 ? 'up' : 'down'}">${Math.round(s.share * 100)}%</div>
      <div class="ro-sub">of them ${verb}${cur.rel ? '' : ' (dividends reinvested)'}.</div>
      <div class="ro-rows">
        ${s.bi >= 0 ? `<div class="ro-label">Best trade${annual ? ' (held 1 year or more)' : ''}${cur.rel ? ' vs ' + bname : ''}</div>
        <button class="ro-link" data-pin="${s.bi},${s.bj}">Buy <b>${fmtDate(s.bi)}</b> → sell <b>${fmtDate(s.bj)}</b>: <b class="up">${fmtBest(s.best)}</b></button>` : ''}
        ${s.wi >= 0 ? `<div class="ro-label" style="margin-top:6px">Worst trade${annual ? ' (held 1 year or more)' : ''}</div>
        <button class="ro-link" data-pin="${s.wi},${s.wj}">Buy <b>${fmtDate(s.wi)}</b> → sell <b>${fmtDate(s.wj)}</b>: <b class="down">${fmtBest(s.worst)}</b></button>` : ''}
      </div>`;
    wireButtons();
    return;
  }
  const t = tradeNumbers(c.i, c.j);
  const hasB = state.bench !== state.asset && Number.isFinite(t.gb);
  const diff = 1000 * (t.g - t.gb);
  el.innerHTML = `
    <div class="ro-label">Buy ${fmtDate(c.i, true)} → sell ${fmtDate(c.j, true)}${c === state.pin && !hoverCell ? '<span class="pinned-tag">SELECTED</span>' : ''}</div>
    <div class="ro-big ${t.total >= 0 ? 'up' : 'down'}">${fmtMoney(1000 * t.g)}</div>
    <div class="ro-sub">is what $1,000 became after ${fmtHold(c.j - c.i)}.</div>
    <div class="ro-rows">
      <div class="ro-row">Total gain<b class="${t.total >= 0 ? 'up' : 'down'}">${fmtPct(t.total)}</b></div>
      <div class="ro-row">Per year<b>${fmtPct(t.annual)}</b></div>
      <div class="ro-row">Worst drop while holding<b class="down">${fmtPct(t.dd, 0)}</b></div>
      ${hasB ? `
      <div class="ro-row">${bname}, same dates<b>${fmtMoney(1000 * t.gb)}</b></div>
      <div class="ro-row">${bname} per year<b>${fmtPct(t.bannual)}</b></div>
      <div class="ro-row">${diff >= 0 ? 'Ahead of' : 'Behind'} ${bname} by<b class="${diff >= 0 ? 'up' : 'down'}">${fmtMoney(Math.abs(diff))}</b></div>` : ''}
    </div>
    ${c === state.pin && !hoverCell ? '<div class="ro-hint"><button class="ro-link" data-clear>Clear this trade</button> (or press Esc)</div>' : ''}`;
  wireButtons();
}

// ------------------------------------------------------------ price chart
function renderPrice() {
  const { i0, i1, lo, hi } = cur;
  const showB = state.bench !== state.asset;
  priceChart.set({
    i0, i1,
    A: D.levels(state.asset),
    B: showB ? D.levels(state.bench) : null,
    aName: nameOf(state.asset),
    bName: nameOf(state.bench),
    buy: state.pin ? state.pin.i : state.buy,
    sell: state.pin ? state.pin.j : null,
    hover: hoverCell,
  });
  overview.set({ lo, hi, i0, i1, A: D.levels(state.asset) });
  $('priceKey').innerHTML =
    `<span><i style="background:${COLORS.asset}"></i>${nameOf(state.asset)}</span>` +
    (showB ? `<span><i class="dash" style="border-color:${COLORS.bench}"></i>${nameOf(state.bench)}</span>` : '');
}

// ------------------------------------------------------------ holding charts
function renderHold() {
  const { i0, i1, LB, pair, rel } = cur;
  const rows = byHold(pair, i0, i1);
  const showB = !rel && state.bench !== state.asset;
  const bench = showB ? byHold((i, j) => LB[j] - LB[i], i0, i1) : null;
  const aName = nameOf(state.asset), bName = nameOf(state.bench);
  const d = { rows, bench, maxH: i1 - i0, aName, bName, relative: rel };
  winChart.set(d);
  spreadChart.set(d);

  $('winTitle').textContent = rel ? `How often did it beat ${bName}?` : 'How often did you make money?';
  $('spreadTitle').textContent = rel ? `By how much per year, vs ${bName}?` : 'How much, per year?';
  const key = `<span><i style="background:${COLORS.asset}"></i>${aName}</span>` +
    (showB ? `<span><i class="dash" style="border-color:${COLORS.bench}"></i>${bName}</span>` : '');
  $('winKey').innerHTML = key;
  $('spreadKey').innerHTML = key +
    `<span><i class="band" style="background:rgba(51,140,237,0.3)"></i>middle 80%</span>`;

  // plain-language takeaways
  const at = h => rows.reduce((b, r) => Math.abs(r.h - h) < Math.abs(b.h - h) ? r : b, rows[0]);
  if (!rows.length) { $('winTake').textContent = ''; $('spreadTake').textContent = ''; return; }
  const verb = rel ? `beat ${bName}` : 'made money';
  const short = at(1);
  const sure = rows.find(r => r.h >= 20 && rows.filter(x => x.h >= r.h).every(x => x.win >= 0.9));
  const coin = short.win > 0.4 && short.win < 0.6 ? ', close to a coin flip' : '';
  let w = `Held for a single day, it ${verb} <b>${Math.round(short.win * 100)}%</b> of the time${coin}. `;
  if (sure) w += `Held <b>${fmtHold(sure.h)}</b> or longer, it ${verb} at least <b>90%</b> of the time.`;
  else {
    const last = rows[rows.length - 1];
    w += `Even the longest holds in this range only ${verb} <b>${Math.round(last.win * 100)}%</b> of the time.`;
  }
  $('winTake').innerHTML = w;

  const yr = rows.find(r => r.h >= PER_YEAR);
  const long = rows.filter(r => r.h >= 63).slice(-1)[0];
  if (yr && long && long.h > yr.h * 2) {
    $('spreadTake').innerHTML = `Held 1 year, most outcomes landed between <b>${fmtPct(yr.p10, 0)}</b> and <b>${fmtPct(yr.p90, 0)}</b>. ` +
      `Held ${fmtHold(long.h)}, between <b>${fmtPct(long.p10, 0)}</b> and <b>${fmtPct(long.p90, 0)}</b> per year. Longer holds narrow the range.`;
  } else $('spreadTake').textContent = '';
}

// ------------------------------------------------------------ risk / reward
function renderRisk() {
  const { i0, i1 } = cur;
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
      const p = pt(k, 'bench', m.name, D.levels(k));
      if (p) points.push(p); else missing.push(`${m.name} (from ${fmtYear(m.s)})`);
    } else if (m.k) {
      const p = pt(k, 'stock', m.name, D.levels(k));
      if (p) points.push(p);
    }
  }
  const a = pt(state.asset, 'asset', nameOf(state.asset), D.levels(state.asset));
  if (a) points.push(a);

  const curves = { top: [], ex: [] };
  for (let N = 1; N <= NMAX; N++) {
    const t = seriesStats(topLevels(N, state.weighting), i0, i1);
    if (t) curves.top.push({ x: t.vol, y: t.cagr, dd: t.maxDD, n: N, label: `Top ${N} only`, key: `@top:${N}` });
    const e = seriesStats(exLevels(N), i0, i1);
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
    !['SPXEW', state.bench, state.asset].includes('SPXEW') ? ['SPXEW', null] : null,
    !['CASH', state.bench, state.asset].includes('CASH') ? ['CASH', null] : null,
  ].filter(Boolean);
  const head = `<tr><th>Investment</th><th>Growth / year</th><th>Bumpiness</th><th>Worst drop</th><th>$10,000 became</th></tr>`;
  const body = rows.map(([k, color]) => {
    const s = seriesStats(D.levels(k), i0, i1);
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
  document.querySelectorAll('#metric button').forEach(b => b.classList.toggle('on', b.dataset.m === state.metric));
  document.querySelectorAll('#weighting button').forEach(b => b.classList.toggle('on', b.dataset.w === state.weighting));
  $('bench').value = state.bench;
  $('benchDesc').textContent = D.meta(state.bench).desc || '';
  $('relative').checked = state.relative;
  $('relative').disabled = state.bench === state.asset;
  $('band').value = state.band;
  $('bandVal').textContent = `±${state.band}%${state.metric === 'annual' ? ' per year' : ''}`;
  $('contrast').value = state.contrast;
  $('guides').checked = state.guides;
  $('cb').checked = state.cb;
  $('topN').value = state.topN;
  const { lo, hi, i0, i1 } = cur;
  document.querySelectorAll('#ranges button').forEach(b => {
    const y = +b.dataset.y;
    // a stock with less history than the preset is really showing "All"
    const eff = state.span && hi - lo >= state.span * PER_YEAR * 0.98 ? state.span : 0;
    b.classList.toggle('on', !state.range && eff === y);
    b.disabled = y > 0 && hi - lo < y * PER_YEAR * 0.98;
    b.style.opacity = b.disabled ? 0.35 : '';
  });
  picker.sync();
  $('navCompare').href = `compare.html#s=${encodeURIComponent([state.asset, state.bench].join(','))}`;
}

function wireControls() {
  const benchSel = $('bench');
  const opts = D.allKeys().filter(k => D.meta(k).kind === 'bench');
  benchSel.innerHTML = opts.map(k => `<option value="${k}">${D.meta(k).name}</option>`).join('') +
    `<option value="@top">Top N only (custom)</option><option value="@ex">S&amp;P 500 without top N (custom)</option>`;
  benchSel.addEventListener('change', () => { state.bench = benchSel.value; update(); });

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
  let t;
  const debounced = fn => { clearTimeout(t); t = setTimeout(fn, 30); };
  $('band').addEventListener('input', e => { state.band = +e.target.value; debounced(update); });
  $('contrast').addEventListener('input', e => { state.contrast = +e.target.value; debounced(update); });
  $('topN').addEventListener('input', e => { state.topN = +e.target.value; $('topNVal').textContent = state.topN; debounced(update); });
  $('ranges').addEventListener('click', e => {
    const y = e.target.dataset.y; if (y == null) return;
    state.span = +y;
    setRange(null);
  });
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
  try {
    await D.loadData();
  } catch (e) {
    document.querySelector('main').innerHTML = `<div class="error">Couldn't load price data. ${e.message}</div>`;
    return;
  }
  readHash();
  if (!D.has(state.asset) && !loadCachedAV(state.asset)) state.asset = 'AAPL';
  if (!D.has(state.bench)) state.bench = 'SPX';
  const gen = D.generated();
  $('asof').textContent = `Prices through ${fmtDate(D.size() - 1, true)}`;
  $('genStamp').textContent = `Last refresh: ${gen}.`;
  wireControls();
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
