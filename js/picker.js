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
      keys: D.allKeys().filter(k => D.meta(k).kind === 'stock' && !D.meta(k).av).sort((a, b) => {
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

const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const avKey = () => localStorage.getItem('avKey') || '';
const TICKER_RE = /^[A-Z0-9.\-^]{1,10}$/;

/**
 * root: element containing an <input> and a .picker-menu
 * groups(): [{title, keys}], onChoose(key), current(): key shown when idle
 */
export function createPicker(root, { groups, onChoose, current }) {
  const input = root.querySelector('input');
  const menu = root.querySelector('.picker-menu');
  let flat = [], active = 0;
  let loading = null;        // text being looked up on Alpha Vantage
  let status = '';           // what that lookup is doing right now
  const failed = new Map();  // text -> error message

  const avRow = (text, label, note = '') => {
    const k = 'AV:' + text;
    const shown = loading === text ? status : failed.get(text);
    const tick = TICKER_RE.test(text.toUpperCase()) ? text.toUpperCase() : '';
    const row = `<div class="pm-item${failed.has(text) && loading !== text ? ' failed' : ''}" data-k="${esc(k)}" data-idx="${flat.length}">` +
      `<span class="t">${esc(tick)}</span><span class="n">${esc(shown || label)}</span><span class="y">${esc(note)}</span></div>`;
    flat.push(k);
    return row;
  };

  const render = () => {
    const q = input.value.trim().toLowerCase();
    const parts = [];
    flat = [];
    // stocks loaded from Alpha Vantage before, kept in this browser: free and instant to open
    const mine = savedAV().filter(e => !q || e.ticker.toLowerCase().includes(q) || e.name.toLowerCase().includes(q));
    if (mine.length) {
      parts.push(`<div class="pm-group">Saved from Alpha Vantage</div>`);
      for (const e of mine) {
        const k = 'AV:' + e.ticker;
        parts.push(`<div class="pm-item" data-k="${esc(k)}" data-idx="${flat.length}"><span class="t">${esc(e.ticker)}</span>` +
          `<span class="n">${esc(e.name)}</span><span class="y">${esc(ago(e.t))}</span></div>`);
        flat.push(k);
      }
    }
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
    // not built in: offer to look the text up on Alpha Vantage when chosen (nothing is
    // asked while typing: the free tier only allows 25 requests a day)
    const text = input.value.trim();
    if (text && text.length <= 40 && !D.has(text.toUpperCase()) && !mine.some(e => e.ticker === text.toUpperCase())) {
      parts.push(`<div class="pm-group">Not listed</div>`);
      parts.push(avRow(text, 'Load from Alpha Vantage…', avKey() ? '' : 'needs a free key'));
    }
    menu.innerHTML = parts.join('') || '<div class="pm-group">No matches</div>';
    active = Math.max(0, Math.min(active, flat.length - 1));
    highlight();
  };
  const highlight = () => {
    menu.querySelectorAll('.pm-item').forEach(el => el.classList.toggle('active', +el.dataset.idx === active));
    const el = menu.querySelector('.pm-item.active');
    if (el) el.scrollIntoView({ block: 'nearest' });
  };
  const sync = () => { if (document.activeElement !== input) input.value = labelFor(current()); };
  const close = () => { menu.hidden = true; input.blur(); };

  const choose = async k => {
    if (!k.startsWith('AV:')) { close(); onChoose(k); return; }
    const text = k.slice(3);
    const cached = text.toUpperCase();
    if (TICKER_RE.test(cached) && loadCachedAV(cached)) { close(); onChoose(cached); return; }
    const key = avKey();
    if (!key) { close(); openAV(text, onChoose); return; } // first time: ask for a key
    // with a saved key, load right here in the menu
    if (loading) return;
    loading = text;
    failed.delete(text);
    const show = msg => { status = msg; render(); };
    try {
      const ticker = await loadFromAV(text, key, show);
      loading = null;
      close();
      onChoose(ticker);
    } catch (e) {
      loading = null;
      failed.set(text, e.message);
      if (e.badKey) { close(); openAV(text, onChoose, e.message); return; }
      render();
    }
  };
  input.addEventListener('focus', () => { input.value = ''; active = 0; render(); menu.hidden = false; });
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('blur', () => setTimeout(() => { menu.hidden = true; sync(); }, 150));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { active = Math.min(flat.length - 1, active + 1); highlight(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); highlight(); e.preventDefault(); }
    else if (e.key === 'Enter' && flat[active]) { e.preventDefault(); choose(flat[active]); }
    else if (e.key === 'Escape') input.blur();
  });
  menu.addEventListener('mousedown', e => {
    const it = e.target.closest('.pm-item');
    if (it) { e.preventDefault(); choose(it.dataset.k); }
  });
  return { sync };
}

// ------------------------------------------------------------ Alpha Vantage
// The free tier has weekly prices for a stock's whole history and daily prices
// for about the last 100 trading days. The site uses daily where it has them
// and fills the days between weekly prices by smooth (log-linear) interpolation.
function avToSeries(ticker, pts, name, fetched) {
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
  D.addSeries(ticker, {
    name: name || ticker, kind: 'stock', s, a,
    desc: `Loaded from Alpha Vantage. Data since ${fmtYear(s)}.`,
    av: { fetched: fetched || 0, last: pts[pts.length - 1][0] }, // when it was downloaded, and its last price's slot
  });
}

async function avQuery(params, key) {
  const r = await fetch('https://www.alphavantage.co/query?' + new URLSearchParams({ ...params, apikey: key }));
  return r.json();
}

/** A readable error for an Alpha Vantage reply that has no data. */
function avError(j, ticker) {
  const msg = j['Error Message'];
  if (msg && /apikey/i.test(msg)) return Object.assign(new Error('Alpha Vantage didn’t accept that key.'), { badKey: true });
  if (msg) return Object.assign(new Error(`Alpha Vantage doesn’t know “${ticker}”.`), { notFound: true });
  return new Error(j['Note'] || j['Information'] || 'No data returned.');
}

/**
 * Weekly (dividend- and split-adjusted) history, with the recent stretch
 * replaced by daily closes. Daily closes from the free tier are not adjusted,
 * so they are scaled to match the weekly series where the two overlap, and
 * dropped if the overlap disagrees (a recent split).
 */
function splice(weekly, daily) {
  const w = Object.entries(weekly).map(([d, v]) => [d, +v['5. adjusted close']]).filter(([, v]) => v > 0).sort();
  if (!daily) return w;
  const dl = Object.entries(daily).map(([d, v]) => [d, +v['4. close']]).filter(([, v]) => v > 0).sort();
  if (!dl.length) return w;
  const byDay = new Map(dl);
  const ratios = w.filter(([d]) => byDay.has(d)).map(([d, v]) => v / byDay.get(d));
  let f = 1;
  if (ratios.length) {
    if (Math.max(...ratios) / Math.min(...ratios) > 1.1) return w.length >= 3 ? w : dl; // a split in the daily stretch
    f = ratios[0];
  }
  const first = dl[0][0];
  return [...w.filter(([d]) => d < first), ...dl.map(([d, v]) => [d, v * f])];
}

/** Download a ticker from Alpha Vantage, remember it in this browser, and add it to the data. */
/** The company's name, via Alpha Vantage's search (one request). Empty if it can't be found. */
async function avName(ticker, key) {
  try {
    const j = await avQuery({ function: 'SYMBOL_SEARCH', keywords: ticker }, key);
    const m = (j.bestMatches || []).find(r => r['1. symbol'] === ticker);
    return m ? m['2. name'] : '';
  } catch { return ''; }
}

/**
 * Load what someone typed: first as a ticker, and if Alpha Vantage doesn't know
 * that ticker, by one name search, taking the best match. Returns the ticker.
 * show(text) reports progress.
 */
export async function loadFromAV(text, key, show = () => {}) {
  const t = text.trim().toUpperCase();
  if (TICKER_RE.test(t)) {
    if (loadCachedAV(t)) return t;
    show('Loading…');
    try { await fetchAV(t, key); return t; } catch (e) { if (!e.notFound) throw e; }
  }
  show('Not a ticker, searching by name…');
  const j = await avQuery({ function: 'SYMBOL_SEARCH', keywords: text.trim() }, key);
  if (!j.bestMatches) throw avError(j, text);
  const best = j.bestMatches
    .map(m => ({ symbol: m['1. symbol'], name: m['2. name'], us: m['4. region'] === 'United States', equity: m['3. type'] === 'Equity' }))
    .filter(m => TICKER_RE.test(m.symbol))
    .sort((a, b) => (b.us - a.us) || (b.equity - a.equity))[0]; // keeps Alpha Vantage's order otherwise
  if (!best) throw new Error(`Nothing on Alpha Vantage matches “${text.trim()}”.`);
  if (D.has(best.symbol) || loadCachedAV(best.symbol)) return best.symbol;
  show(`Loading ${best.symbol} (${best.name})…`);
  await fetchAV(best.symbol, key, best.name);
  return best.symbol;
}

export async function fetchAV(ticker, key, knownName = '') {
  const wj = await avQuery({ function: 'TIME_SERIES_WEEKLY_ADJUSTED', symbol: ticker }, key);
  const weekly = wj['Weekly Adjusted Time Series'];
  if (!weekly) throw avError(wj, ticker);
  let daily = null;
  try { daily = (await avQuery({ function: 'TIME_SERIES_DAILY', symbol: ticker }, key))['Time Series (Daily)'] || null; } catch { /* weekly only */ }
  const pts = splice(weekly, daily).filter(([d]) => { const i = D.indexOf(d); return i >= 0 && i < D.size(); });
  if (pts.length < 3) throw new Error(`Only ${pts.length} price${pts.length === 1 ? '' : 's'} so far. Try again in a few days.`);
  const name = knownName || await avName(ticker, key);
  const fetched = Date.now();
  localStorage.setItem('av:' + ticker, JSON.stringify({ pts, name, t: fetched }));
  avToSeries(ticker, pts.map(([d, v]) => [D.indexOf(d), v]), name, fetched);
}

// ------------------------------------------------------------ saved copies
// Every ticker loaded from Alpha Vantage is kept in this browser (localStorage),
// so opening it again is instant and free. A saved copy is refreshed in the
// background when it is over STALE old *and* stops before the site's newest
// day: if it already reaches the newest day there's nothing new to get.
const STALE = 5 * 3600e3;
const listeners = new Set();
const refreshing = new Map(); // ticker -> promise

/** Called with a ticker when a refresh has brought in new prices. */
export function onAVUpdate(fn) { listeners.add(fn); }

/** Saved tickers, newest first: [{ ticker, name, t }]. */
export function savedAV() {
  const out = [];
  try {
    for (let k = 0; k < localStorage.length; k++) {
      const key = localStorage.key(k);
      if (!key.startsWith('av:')) continue;
      const c = JSON.parse(localStorage.getItem(key) || 'null');
      if (c && c.pts) out.push({ ticker: key.slice(3), name: c.name || key.slice(3), t: c.t || 0 });
    }
  } catch { /* storage unavailable */ }
  return out.sort((a, b) => b.t - a.t);
}

/** "3 hours ago" */
export function ago(t) {
  if (!t) return 'a while ago';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** Download a saved ticker again (2 requests; the name is already known). */
export function refreshAV(ticker) {
  if (refreshing.has(ticker)) return refreshing.get(ticker);
  const key = avKey();
  if (!key) return Promise.reject(new Error('Needs an Alpha Vantage key.'));
  const m = D.has(ticker) ? D.meta(ticker) : null;
  const p = fetchAV(ticker, key, m ? m.name : '').then(
    () => { refreshing.delete(ticker); for (const fn of listeners) fn(ticker); },
    e => { refreshing.delete(ticker); throw e; });
  refreshing.set(ticker, p);
  return p;
}
export const isRefreshing = ticker => refreshing.has(ticker);

/** Restore a ticker previously loaded from Alpha Vantage in this browser. */
export function loadCachedAV(ticker) {
  if (D.has(ticker)) return true;
  try {
    const c = JSON.parse(localStorage.getItem('av:' + ticker) || 'null');
    if (!c) return false;
    const pts = c.pts.map(([d, v]) => [D.indexOf(d), v]).filter(([i]) => i >= 0 && i < D.size());
    if (pts.length < 2) return false;
    avToSeries(ticker, pts, c.name, c.t);
    const behind = pts[pts.length - 1][0] < D.size() - 1;
    if (behind && Date.now() - (c.t || 0) > STALE && avKey()) refreshAV(ticker).catch(() => { /* keep the saved copy */ });
    return true;
  } catch { return false; }
}

/** Ask for a key (needs the #avDialog markup on the page), then load. Calls done(ticker) once loaded. */
export function openAV(text, done, message = '') {
  const ticker = text.trim().toUpperCase();
  if (TICKER_RE.test(ticker) && loadCachedAV(ticker)) { done(ticker); return; }
  const $ = id => document.getElementById(id);
  const dlg = $('avDialog');
  $('avTicker').textContent = text.trim();
  $('avKey').value = avKey();
  $('avStatus').textContent = message;
  dlg.showModal();
  const go = async () => {
    const key = $('avKey').value.trim();
    if (!key) { $('avStatus').textContent = 'Paste a key first.'; return; }
    localStorage.setItem('avKey', key);
    try {
      const loaded = await loadFromAV(text, key, msg => { $('avStatus').textContent = msg; });
      dlg.close();
      done(loaded);
    } catch (err) {
      $('avStatus').textContent = err.message;
    }
  };
  $('avGo').onclick = e => { e.preventDefault(); go(); };
  // Enter in the key box loads (the form's first button is Cancel, which Enter would otherwise press)
  $('avKey').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
}
