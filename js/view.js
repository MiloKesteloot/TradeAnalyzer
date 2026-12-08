// A "view" is one timeline the charts draw on: daily, hourly, 5-minute or
// 1-minute. It hands out price arrays aligned to its slots, plus everything
// that depends on the slot size: dates, axis ticks, hold-length labels.
//
// Daily data is always loaded. Intraday data lives in one small file per
// series (data/intraday/KEY.json) and is fetched only when a short window
// needs it. Intraday series are lined up on a shared clock (the S&P's bars),
// so every series in an intraday view has the same slots.

import * as D from './data.js';

export const RES = {
  day: { perDay: 1, minutes: 390, label: 'daily' },
  '1h': { perDay: 7, minutes: 60, label: 'hourly' },
  '5m': { perDay: 78, minutes: 5, label: '5-minute' },
  '1m': { perDay: 390, minutes: 1, label: '1-minute' },
};
const SESSIONS_PER_YEAR = 252;
const FINEST_FIRST = ['1m', '5m', '1h'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ------------------------------------------------------------ intraday files
let index = { keys: {}, logScale: 100000, clock: 'SPX' };
const files = new Map(); // key -> { promise, data }

export async function loadIntradayIndex() {
  try {
    const r = await fetch('data/intraday/index.json', { cache: 'no-cache' });
    if (r.ok) index = await r.json();
  } catch { /* no intraday data: daily views only */ }
}

export const hasIntraday = (key, res) => {
  const f = files.get(key);
  return !!(index.keys[key] && index.keys[key].includes(res)) && !(f && f.failed);
};

function decode(raw) {
  const n = raw.d.length;
  const t = new Float64Array(n), v = new Float64Array(n);
  let tm = raw.t0 * 1000, cum = 0;
  for (let k = 0; k < n; k++) {
    if (k > 0) tm += raw.dt[k - 1] * 60000;
    cum += raw.d[k];
    t[k] = tm;
    v[k] = Math.exp(cum / index.logScale);
  }
  return { t, v };
}

/** Start loading a series' intraday file (no-op if loaded or unavailable). */
export function loadIntraday(key) {
  if (!index.keys[key]) return Promise.resolve(null);
  let f = files.get(key);
  if (!f) {
    f = { data: null };
    f.promise = fetch(`data/intraday/${encodeURIComponent(key)}.json`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (j) { f.data = {}; for (const res of Object.keys(j)) f.data[res] = decode(j[res]); }
        return f.data;
      })
      .catch(() => null)
      .then(d => { if (!d) f.failed = true; return d; });
    files.set(key, f);
  }
  return f.promise;
}

const loaded = key => { const f = files.get(key); return !!(f && f.data); };

// ------------------------------------------------------------ calendar parts
// Everything is labeled in New York time, where US markets trade.
const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
});
function nyParts(ms) {
  const o = {};
  for (const p of nyFmt.formatToParts(ms)) o[p.type] = p.value;
  const y = +o.year, mo = +o.month - 1, d = +o.day;
  return { y, mo, d, min: (+o.hour % 24) * 60 + +o.minute, day: Math.floor(Date.UTC(y, mo, d) / 86400000) };
}
function utcParts(ms) {
  const t = new Date(ms);
  const y = t.getUTCFullYear(), mo = t.getUTCMonth(), d = t.getUTCDate();
  return { y, mo, d, min: 960, day: Math.floor(Date.UTC(y, mo, d) / 86400000) };
}

// ------------------------------------------------------------ views
const views = new Map();

/** The view for a resolution. Intraday views need the clock (S&P) file loaded. */
export function getView(res) {
  if (views.has(res)) return views.get(res);
  const v = res === 'day' ? makeDayView() : makeIntradayView(res);
  if (v) { withInflation(v); views.set(res, v); }
  return v;
}

// ------------------------------------------------------------ inflation
// Optional: show prices in today's dollars, by dividing out US consumer prices
// (monthly CPI, smoothly interpolated). Every chart reads prices through a view,
// so wrapping the views' levels() covers everything at once.
let cpi = null;      // { t: month midpoints (ms), lv: ln(CPI) }
let real = false;
let realGen = 0;     // bumped on every switch, so cached arrays get rebuilt

export async function loadCpi() {
  try {
    const r = await fetch('data/cpi.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const j = await r.json();
    const [y, m] = j.start.split('-').map(Number);
    cpi = {
      t: Float64Array.from(j.v, (_, k) => Date.UTC(y, m - 1 + k, 15)),
      lv: Float64Array.from(j.v, Math.log),
    };
  } catch { /* no CPI file: the option stays off */ }
}
export const cpiAvailable = () => !!cpi;
export const isReal = () => real;
export function setReal(on) {
  on = !!on && !!cpi;
  if (on !== real) { real = on; realGen++; }
}

/** ln(CPI) at time ms: interpolated between months, extended past the last month at its recent pace. */
function lnCpiAt(ms) {
  const { t, lv } = cpi, n = t.length;
  if (ms <= t[0]) return lv[0];
  if (ms >= t[n - 1]) {
    const k = Math.max(0, n - 13);
    const perMs = (lv[n - 1] - lv[k]) / (t[n - 1] - t[k]);
    return lv[n - 1] + perMs * (ms - t[n - 1]);
  }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= ms) lo = mid; else hi = mid; }
  const f = (ms - t[lo]) / (t[hi] - t[lo]);
  return lv[lo] + f * (lv[hi] - lv[lo]);
}

function withInflation(v) {
  const nomLevels = v.levels, nomLog = v.logLevels;
  const memo = new Map(); // key -> { src, gen, lev, log }
  let logDefl = null, deflGen = -1;
  // ln(today's CPI / CPI at slot i), with "today" = the last day of price data
  const deflator = () => {
    if (deflGen !== realGen) {
      const base = lnCpiAt(D.dateOf(D.size() - 1).getTime());
      logDefl = new Float64Array(v.n);
      for (let i = 0; i < v.n; i++) logDefl[i] = base - lnCpiAt(v.time(i));
      deflGen = realGen;
    }
    return logDefl;
  };
  const entry = key => {
    const src = nomLevels(key);
    let e = memo.get(key);
    if (!e || e.src !== src || e.gen !== realGen) {
      const d = deflator();
      const lev = new Float64Array(src.length);
      for (let i = 0; i < src.length; i++) lev[i] = src[i] * Math.exp(d[i]);
      e = { src, gen: realGen, lev, log: null };
      memo.set(key, e);
    }
    return e;
  };
  /** Any price array on this view's slots, inflation-adjusted when that's switched on. */
  v.adjust = src => {
    if (!real) return src;
    const d = deflator(), lev = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) lev[i] = src[i] * Math.exp(d[i]);
    return lev;
  };
  v.levels = key => (real ? entry(key).lev : nomLevels(key));
  v.logLevels = key => {
    if (!real) return nomLog(key);
    const e = entry(key);
    return e.log || (e.log = e.lev.map(Math.log));
  };
}

function common(res, n, timeOf, partsOf) {
  const r = RES[res];
  const perYear = res === 'day' ? D.PER_YEAR : r.perDay * SESSIONS_PER_YEAR;
  const partsCache = new Array(n);
  const parts = i => partsCache[i] || (partsCache[i] = partsOf(i));
  return {
    res, n, perDay: r.perDay, perYear, intraday: res !== 'day',
    time: timeOf,
    parts,
    /** Last slot at or before time ms (or the first slot). */
    indexAt(ms) {
      let lo = 0, hi = n - 1;
      if (timeOf(0) > ms) return 0;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (timeOf(mid) <= ms) lo = mid; else hi = mid - 1; }
      return lo;
    },
    fmt(i, long = false) {
      const p = parts(i);
      if (res === 'day') return long ? `${MON[p.mo]} ${p.d}, ${p.y}` : `${MON[p.mo]} ${p.y}`;
      const h = Math.floor(p.min / 60), m = p.min % 60;
      const clock = `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
      return long ? `${MON[p.mo]} ${p.d}, ${p.y}, ${clock}` : `${MON[p.mo]} ${p.d}, ${clock}`;
    },
    fmtHold(h) { return fmtHold(h, this); },
    holdTicks() { return holdTicks(this); },
    guides(span) { return guides(span, this); },
    ticks(i0, i1, max = 9) { return ticks(i0, i1, max, this); },
  };
}

function makeDayView() {
  const v = common('day', D.size(), i => D.dateOf(i).getTime(), i => utcParts(D.dateOf(i).getTime()));
  v.levels = key => D.levels(key);
  v.logLevels = key => D.logLevels(key);
  v.has = () => true;
  return v;
}

function makeIntradayView(res) {
  const clockFile = files.get(index.clock);
  const clock = clockFile && clockFile.data && clockFile.data[res];
  if (!clock) return null;
  const T = clock.t;
  const v = common(res, T.length, i => T[i], i => nyParts(T[i]));
  const cache = new Map();
  v.has = key => hasIntraday(key, res) && loaded(key);
  const levels = key => {
    let a = cache.get(key);
    if (a) return a;
    a = new Float64Array(T.length).fill(NaN);
    const f = files.get(key);
    const s = f && f.data && f.data[res];
    if (!s) return a; // not loaded (yet): don't cache the empty array
    {
      // forward-fill the series onto the clock's slots
      let k = -1;
      for (let i = 0; i < T.length; i++) {
        while (k + 1 < s.t.length && s.t[k + 1] <= T[i]) k++;
        if (k >= 0) a[i] = s.v[k];
      }
    }
    cache.set(key, a);
    return a;
  };
  v.levels = levels;
  v.logLevels = key => {
    const ck = 'log:' + key;
    let a = cache.get(ck);
    if (!a) { const L = levels(key); a = L.map(Math.log); cache.set(ck, a); }
    return a;
  };
  return v;
}

// ------------------------------------------------------------ choosing a view
/**
 * Date-range presets. Intraday presets count trading sessions back from the
 * latest data; longer ones count years on the daily grid.
 */
export const SPANS = {
  '1d': { res: '1m', sessions: 1, label: '1D' },
  '1w': { res: '5m', sessions: 5, label: '1W' },
  '1mo': { res: '5m', sessions: 21, label: '1M' },
  '6mo': { res: '1h', sessions: 126, label: '6M' },
  '1y': { res: '1h', sessions: 252, label: '1Y' },
  '2y': { years: 2, label: '2Y' },
  '5y': { years: 5, label: '5Y' },
  '10y': { years: 10, label: '10Y' },
  '20y': { years: 20, label: '20Y' },
  all: { years: 0, label: 'All' },
};

/**
 * Decide the view and window for some series.
 *   keys: series that must have data (asset, plus benchmark if comparing)
 *   span: a SPANS key, or null when `range` [t0, t1] (ms) is given
 *   latestDay: last daily slot to anchor presets on (defaults to the first key's)
 * Returns { view, i0, i1, wantRes, loading } where `loading` means a finer
 * view is being fetched and this is a stand-in.
 */
export function pickView(keys, { span, range, union = false }) {
  const day = getView('day');
  const want = wantedRes(keys, span, range);
  if (want !== 'day') {
    const ready = loaded(index.clock) && keys.every(loaded);
    if (ready) {
      const v = getView(want);
      if (v) return { ...windowIn(v, keys, span, range, union), view: v, wantRes: want, loading: false };
    }
    // stand-in: the same dates on the daily grid while the finer data loads
    const out = { ...windowIn(day, keys, span, range, union), view: day, wantRes: want, loading: true };
    out.promise = Promise.all([index.clock, ...keys].map(loadIntraday));
    return out;
  }
  return { ...windowIn(day, keys, span, range, union), view: day, wantRes: 'day', loading: false };
}

/**
 * Whether a range preset can be shown for this key: with its intraday detail,
 * or else from daily prices (a week or more has enough days to be worth it).
 */
export function spanAvailable(key, span) {
  const s = SPANS[span];
  return !s.res || (hasIntraday(key, s.res) && hasIntraday(index.clock, s.res)) || s.sessions >= 5;
}

/** [first, last] slot with data for a series in a view. */
export function extent(v, key) {
  const L = v.levels(key);
  let a = 0, b = L.length - 1;
  while (a < L.length && !Number.isFinite(L[a])) a++;
  while (b > a && !Number.isFinite(L[b])) b--;
  return a < L.length ? [a, b] : null;
}

/** When the intraday files were downloaded (ms). */
function dataTime() {
  const g = index.generated && Date.parse(index.generated.replace(' UTC', 'Z').replace(' ', 'T'));
  return Number.isFinite(g) ? g : Date.now();
}

function wantedRes(keys, span, range) {
  const intradayOk = res => keys.every(k => hasIntraday(k, res)) && hasIntraday(index.clock, res);
  if (span) {
    const s = SPANS[span];
    return s.res && intradayOk(s.res) ? s.res : 'day';
  }
  if (!range) return 'day';
  // custom range: finest resolution whose data reaches back far enough
  const [t0, t1] = range;
  const days = (t1 - t0) / 86400000;
  for (const res of FINEST_FIRST) {
    if (!intradayOk(res)) continue;
    const reach = { '1m': 8, '5m': 58, '1h': 690 }[res];
    const oldest = dataTime() - reach * 86400000;
    if (t0 >= oldest && days <= reach) return res;
  }
  return 'day';
}

/**
 * Window [i0, i1] in a view. The extent [lo, hi] is where every key has data,
 * or with `union`, where any key does (compare page: panels share dates even
 * when one stock is younger).
 */
function windowIn(v, keys, span, range, union) {
  let lo = union ? v.n - 1 : 0, hi = union ? 0 : v.n - 1;
  for (const k of keys) {
    const e = extent(v, k);
    if (!e) continue;
    if (union) { lo = Math.min(lo, e[0]); hi = Math.max(hi, e[1]); } else { lo = Math.max(lo, e[0]); hi = Math.min(hi, e[1]); }
  }
  if (hi <= lo) { lo = 0; hi = v.n - 1; }
  let i0 = lo, i1 = hi;
  if (range) {
    // daily slots are stamped at midnight UTC: compare whole days
    const r0 = v.intraday ? range[0] : Math.floor(range[0] / 86400000) * 86400000;
    i0 = Math.max(lo, v.indexAt(r0));
    i1 = Math.min(hi, v.indexAt(range[1]));
    if (v.time(i0) < r0 && i0 < hi) i0++;
  } else if (span) {
    const s = SPANS[span];
    // a fixed number of years keeps its dates even for a younger stock: the
    // time before it listed is left blank, so its age is plain to see
    if (s.years) i0 = Math.max(0, hi - Math.round(s.years * v.perYear));
    else if (s.sessions) {
      // count real trading days back (half days have fewer bars)
      // (like the year presets, this keeps its dates even for a younger stock)
      let days = 0, i = hi, prev = null;
      while (i > 0) {
        const d = v.parts(i).day;
        if (d !== prev) { days++; prev = d; if (days > s.sessions) { i++; break; } }
        i--;
      }
      i0 = Math.max(0, i);
      if (!v.intraday) i0 = Math.max(0, hi - s.sessions);
    }
  }
  if (i1 - i0 < 2) i0 = Math.max(lo, i1 - 2);
  return { lo, hi, i0, i1 };
}

/**
 * The "flat" band (in %) for a window n slots long. Prices wander about with
 * the square root of time, so a ±2% band that suits a year swamps a single
 * day: shrink it for windows under a year (1D ≈ ±0.13%, 1M ≈ ±0.6%).
 */
export function flatBand(pct, view, n) {
  const b = pct * Math.min(1, Math.sqrt(n / view.perYear));
  return b >= 1 ? b : +b.toPrecision(2);
}

// ------------------------------------------------------------ labels
function fmtHold(h, v) {
  if (v.intraday && h < v.perDay * 0.9) { // a 6.4-hour hold is "a trading day"
    const m = h * RES[v.res].minutes;
    if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
    const hr = m / 60;
    return `${Number.isInteger(hr) ? hr : hr.toFixed(1)} hour${hr === 1 ? '' : 's'}`;
  }
  const d = h / v.perDay; // trading days
  if (d < 1.5) return '1 trading day';
  if (d < 5) return `${Math.round(d)} trading days`;
  if (d < 22) { const w = Math.round(d / 5); return `${w} week${w === 1 ? '' : 's'}`; }
  const months = Math.round(h * 12 / v.perYear);
  if (months < 24) return `${months} months`;
  const y = h / v.perYear;
  return `${y < 10 ? y.toFixed(1) : Math.round(y)} years`;
}

function holdTicks(v) {
  const out = [];
  if (v.intraday) {
    for (const [m, label] of [[1, '1m'], [5, '5m'], [15, '15m'], [60, '1h']]) {
      const h = m / RES[v.res].minutes;
      if (Number.isInteger(h) && h >= 1 && h < v.perDay) out.push({ v: h, label });
    }
  }
  const pd = v.perDay;
  out.push({ v: pd, label: '1d' }, { v: 5 * pd, label: '1w' }, { v: 21 * pd, label: '1mo' }, { v: 63 * pd, label: '3mo' });
  for (const y of [1, 2, 5, 10, 20, 30]) out.push({ v: Math.round(y * v.perYear), label: `${y}y` });
  return out;
}

/** Holding-time guide lines for a window `span` slots long: [[slots, label]]. */
function guides(span, v) {
  const pd = v.perDay;
  const opts = [];
  if (v.intraday) {
    const h1 = 60 / RES[v.res].minutes;
    if (h1 >= 1) opts.push([Math.round(h1), '1h']);
  }
  opts.push([pd, '1d'], [5 * pd, '1w'], [21 * pd, '1mo'], [63 * pd, '3mo'], [126 * pd, '6mo']);
  for (const y of [1, 2, 5, 10, 20, 30]) opts.push([Math.round(y * v.perYear), `${y}y`]);
  const fit = opts.filter(([h]) => h < span * 0.9 && h > span * 0.04);
  return fit.length > 3 ? fit.filter((_, k) => k % 2 === fit.length % 2) : fit;
}

// ------------------------------------------------------------ axis ticks
const LEVELS = [
  { id: '15m', minutes: 15 }, { id: '30m', minutes: 30 }, { id: '1h', minutes: 60 }, { id: '2h', minutes: 120 },
  { id: 'day', key: p => p.day },
  { id: 'week', key: p => Math.floor((p.day + 3) / 7) },
  { id: 'month', key: p => p.y * 12 + p.mo },
  { id: 'quarter', key: p => p.y * 4 + Math.floor(p.mo / 3) },
  { id: 'year', key: p => p.y },
  { id: '2y', key: p => Math.floor(p.y / 2) },
  { id: '5y', key: p => Math.floor(p.y / 5) },
  { id: '10y', key: p => Math.floor(p.y / 10) },
];
const levelKey = (lv, p) => (lv.minutes ? p.day * 10000 + Math.floor(p.min / lv.minutes) : lv.key(p));

function boundaries(lv, i0, i1, v) {
  const out = [];
  let prev = i0 > 0 ? levelKey(lv, v.parts(i0 - 1)) : null;
  for (let i = i0; i <= i1; i++) {
    const k = levelKey(lv, v.parts(i));
    if (prev !== null && k !== prev) out.push(i);
    prev = k;
  }
  return out;
}

function tickLabel(lv, i, v, prevI) {
  const p = v.parts(i);
  if (lv.minutes) {
    if (prevI == null || v.parts(prevI).day !== p.day) return `${DOW[new Date(p.day * 86400000).getUTCDay()]} ${p.d}`;
    const h = Math.floor(p.min / 60), m = p.min % 60;
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`;
  }
  if (lv.id === 'day') return `${MON[p.mo]} ${p.d}`;
  if (lv.id === 'week') return `${MON[p.mo]} ${p.d}`;
  if (lv.id === 'month' || lv.id === 'quarter') return p.mo === 0 ? String(p.y) : MON[p.mo];
  return String(p.y);
}

function ticks(i0, i1, max, v) {
  // long daily windows: skip straight to coarse levels (cheap and plenty)
  const usable = LEVELS.filter(lv => !(lv.minutes && !v.intraday));
  // estimate counts from time span first, then verify
  for (let k = 0; k < usable.length; k++) {
    const lv = usable[k];
    const b = boundaries(lv, i0, i1, v).filter(i => i > i0); // a tick on the corner collides with the other axis
    if (b.length > max) continue;
    const out = b.map((i, n) => ({ i, label: tickLabel(lv, i, v, n ? b[n - 1] : null) }));
    // minor ticks from the next finer level, if not too dense
    if (k > 0) {
      const finer = boundaries(usable[k - 1], i0, i1, v);
      if (finer.length <= max * 5) {
        const major = new Set(b);
        for (const i of finer) if (!major.has(i)) out.push({ i, label: '', minor: true });
      }
    }
    return out;
  }
  return [];
}
