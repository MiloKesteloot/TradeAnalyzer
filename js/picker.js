// Searchable stock/index picker, plus on-demand loading of unlisted tickers
// from Alpha Vantage. Used by both the single view and the compare view.

import * as D from './data.js';
import { fmtYear } from './format.js';

/** Default groups: indexes, the given custom portfolios, then stocks by size. */
export function defaultGroups(customKeys) {
  return [
    { title: 'Indexes & funds', keys: D.allKeys().filter(k => D.meta(k).kind === 'bench') },
    { title: 'Build your own', keys: customKeys.filter(k => D.has(k)) },
    {
      title: 'Stocks',
      keys: D.allKeys().filter(k => D.meta(k).kind === 'stock').sort((a, b) => {
        return D.latestCap(b) - D.latestCap(a);
      }),
    },
  ];
}

/** Text shown in the input when it isn't focused. */
export function labelFor(k) {
  const m = D.meta(k);
  return k.startsWith('@') || m.kind === 'bench' ? m.name : `${k}  ·  ${m.name}`;
}

/**
 * root: element containing an <input> and a .picker-menu
 * groups(): [{title, keys}], onChoose(key), current(): key shown when idle
 */
export function createPicker(root, { groups, onChoose, current }) {
  const input = root.querySelector('input');
  const menu = root.querySelector('.picker-menu');
  let flat = [], active = 0;

  const render = () => {
    const q = input.value.trim().toLowerCase();
    const parts = [];
    flat = [];
    for (const g of groups()) {
      const ks = g.keys.filter(k => !q || k.toLowerCase().includes(q) || D.meta(k).name.toLowerCase().includes(q));
      if (!ks.length) continue;
      parts.push(`<div class="pm-group">${g.title}</div>`);
      for (const k of ks) {
        const m = D.meta(k);
        const tick = k.startsWith('@') || m.kind === 'bench' ? '' : k;
        const since = k.startsWith('@') ? 'est.' : `${fmtYear(m.s)}–`;
        parts.push(`<div class="pm-item" data-k="${k}" data-idx="${flat.length}"><span class="t">${tick}</span><span class="n">${m.name}</span><span class="y">${since}</span></div>`);
        flat.push(k);
      }
    }
    const raw = input.value.trim().toUpperCase();
    if (raw && /^[A-Z0-9.\-^]{1,10}$/.test(raw) && !D.has(raw)) {
      parts.push(`<div class="pm-group">Not listed</div>`);
      parts.push(`<div class="pm-item" data-k="AV:${raw}" data-idx="${flat.length}"><span class="t">${raw}</span><span class="n">Load from Alpha Vantage…</span><span class="y"></span></div>`);
      flat.push('AV:' + raw);
    }
    menu.innerHTML = parts.join('') || '<div class="pm-group">No matches</div>';
    active = Math.min(active, flat.length - 1);
    highlight();
  };
  const highlight = () => {
    menu.querySelectorAll('.pm-item').forEach(el => el.classList.toggle('active', +el.dataset.idx === active));
    const el = menu.querySelector('.pm-item.active');
    if (el) el.scrollIntoView({ block: 'nearest' });
  };
  const sync = () => { if (document.activeElement !== input) input.value = labelFor(current()); };
  const choose = k => {
    menu.hidden = true;
    input.blur();
    if (k.startsWith('AV:')) openAV(k.slice(3), onChoose);
    else onChoose(k);
  };
  input.addEventListener('focus', () => { input.value = ''; active = 0; render(); menu.hidden = false; });
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('blur', () => setTimeout(() => { menu.hidden = true; sync(); }, 150));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { active = Math.min(flat.length - 1, active + 1); highlight(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); highlight(); e.preventDefault(); }
    else if (e.key === 'Enter' && flat[active]) choose(flat[active]);
    else if (e.key === 'Escape') input.blur();
  });
  menu.addEventListener('mousedown', e => {
    const it = e.target.closest('.pm-item');
    if (it) { e.preventDefault(); choose(it.dataset.k); }
  });
  return { sync };
}

// ------------------------------------------------------------ Alpha Vantage
// Alpha Vantage's free tier only has weekly prices, so fill the days in
// between by smooth (log-linear) interpolation.
function avToSeries(ticker, pts) {
  pts.sort((a, b) => a[0] - b[0]);
  const s = pts[0][0];
  const a = [];
  let k = 0;
  for (let i = s; i < D.size(); i++) {
    while (k + 1 < pts.length && pts[k + 1][0] <= i) k++;
    const [i0, v0] = pts[k];
    const next = pts[k + 1];
    if (!next || i === i0) { a.push(v0); continue; }
    const t = (i - i0) / (next[0] - i0);
    a.push(Math.exp(Math.log(v0) + (Math.log(next[1]) - Math.log(v0)) * t));
  }
  D.addSeries(ticker, { name: ticker, kind: 'stock', s, a, desc: `Loaded from Alpha Vantage. Data since ${fmtYear(s)}.` });
}

/** Restore a ticker previously loaded from Alpha Vantage in this browser. */
export function loadCachedAV(ticker) {
  try {
    const c = JSON.parse(localStorage.getItem('av:' + ticker) || 'null');
    if (!c) return false;
    avToSeries(ticker, c.pts.map(([d, v]) => [D.indexOf(d), v]));
    return true;
  } catch { return false; }
}

/** Needs the #avDialog markup on the page. Calls done(ticker) once loaded. */
export function openAV(ticker, done) {
  if (loadCachedAV(ticker)) { done(ticker); return; }
  const $ = id => document.getElementById(id);
  const dlg = $('avDialog');
  $('avTicker').textContent = ticker;
  $('avKey').value = localStorage.getItem('avKey') || '';
  $('avStatus').textContent = '';
  dlg.showModal();
  $('avGo').onclick = async e => {
    e.preventDefault();
    const key = $('avKey').value.trim();
    if (!key) { $('avStatus').textContent = 'Paste a key first.'; return; }
    localStorage.setItem('avKey', key);
    $('avStatus').textContent = 'Loading…';
    try {
      const url = `https://www.alphavantage.co/query?function=TIME_SERIES_WEEKLY_ADJUSTED&symbol=${encodeURIComponent(ticker)}&apikey=${encodeURIComponent(key)}`;
      const j = await (await fetch(url)).json();
      const ts = j['Weekly Adjusted Time Series'];
      if (!ts) throw new Error(j['Error Message'] ? `Alpha Vantage doesn't know "${ticker}".` : (j['Note'] || j['Information'] || 'No data returned.'));
      const raw = Object.entries(ts).map(([d, v]) => [d, +v['5. adjusted close']]).filter(([, v]) => v > 0);
      const pts = raw.map(([d, v]) => [D.indexOf(d), v]).filter(([i]) => i >= 0);
      if (pts.length < 20) throw new Error('Not enough history.');
      localStorage.setItem('av:' + ticker, JSON.stringify({ pts: raw }));
      avToSeries(ticker, pts);
      dlg.close();
      done(ticker);
    } catch (err) {
      $('avStatus').textContent = err.message;
    }
  };
}
