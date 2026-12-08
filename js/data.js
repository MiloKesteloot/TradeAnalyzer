// Data loading and access. Every series is aligned to one trading-day grid:
// index i = the i-th weekday (Mon–Fri) since the start date. Market holidays
// repeat the previous day's value. Missing days are NaN.
//
// data/daily/index.json lists every series (name, kind, start, latest size)
// without prices. Each series' prices are in data/daily/<KEY>.json and are
// fetched only when something needs them (ensure), so the page can draw the
// stock on screen without waiting for all ~100 histories.

let DB = null;
let START_MS = 0;
let SIZE = 0;
let LOG_SCALE = 10000;
let K_STEP = 10;
/** Grid slots per year (weekdays). Updated from the data file on load. */
export let PER_YEAR = 261;

const DAY = 86400000;
const cache = new Map();
const virtual = new Map(); // key -> { meta(), levels(), needs() }
const pending = new Map(); // key -> promise for its price file

export async function loadData() {
  const res = await fetch('data/daily/index.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Could not load the price list (${res.status})`);
  DB = await res.json();
  const [y, m, d] = DB.start.split('-').map(Number);
  START_MS = Date.UTC(y, m - 1, d);
  SIZE = DB.days;
  PER_YEAR = DB.perYear || 261;
  LOG_SCALE = DB.logScale || 10000;
  K_STEP = DB.kStep || 10;
  return DB;
}

/** Number of grid slots (trading days) in the data. */
export const size = () => SIZE;
export const generated = () => DB.generated;

export function dateOf(i) {
  const w = Math.floor(i / 5);
  return new Date(START_MS + (w * 7 + (i - w * 5)) * DAY);
}

/** Grid slot for a JS Date or 'YYYY-MM-DD' (weekends map to the Friday before). */
export function indexOf(date) {
  const d = typeof date === 'string' ? new Date(date + 'T00:00:00Z') : date;
  const days = Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - START_MS) / DAY);
  const w = Math.floor(days / 7);
  return w * 5 + Math.min(days - w * 7, 4);
}

export function meta(key) {
  if (virtual.has(key)) return virtual.get(key).meta();
  return DB.series[key];
}

export function has(key) {
  return virtual.has(key) || !!DB.series[key];
}

/** A series computed from others; needs() lists the keys it is built from. */
export function registerVirtual(key, metaFn, levelsFn, needs = () => []) {
  virtual.set(key, { meta: metaFn, levels: levelsFn, needs });
}

/** The stored series behind these keys (virtual ones expanded into what they're built from). */
function stored(keys) {
  const out = new Set();
  const walk = k => {
    if (virtual.has(k)) virtual.get(k).needs().forEach(walk);
    else if (DB.series[k]) out.add(k);
  };
  keys.forEach(walk);
  return [...out];
}

const hasPrices = k => !!(DB.series[k].d || DB.series[k].a);

/** True when every key's prices are in memory (levels() would be real, not blank). */
export function loaded(keys) {
  return stored(keys).every(hasPrices);
}

/** Download whatever these keys still need. Resolves when all of it is in memory. */
export function ensure(keys) {
  return Promise.all(stored(keys).filter(k => !hasPrices(k)).map(k => {
    if (!pending.has(k)) {
      const p = fetch(`data/daily/${encodeURIComponent(k)}.json`, { cache: 'no-cache' })
        .then(r => {
          if (!r.ok) throw new Error(`Could not load prices for ${k} (${r.status})`);
          return r.json();
        })
        .then(raw => {
          Object.assign(DB.series[k], raw);
          cache.delete(k); cache.delete('log:' + k); cache.delete('cap:' + k);
        })
        .finally(() => pending.delete(k));
      pending.set(k, p);
    }
    return pending.get(k);
  }));
}

/** Add a series fetched at runtime (e.g. from Alpha Vantage): { s, a: [prices] }. */
export function addSeries(key, entry) {
  DB.series[key] = entry;
  cache.delete(key);
  cache.delete('log:' + key);
}

function expand(raw) {
  const out = new Float64Array(SIZE).fill(NaN);
  if (raw.d) {
    // compact form: first log-price (scaled int), then daily differences
    let cum = 0;
    for (let k = 0; k < raw.d.length && raw.s + k < SIZE; k++) {
      cum += raw.d[k];
      out[raw.s + k] = Math.exp(cum / LOG_SCALE);
    }
  } else if (raw.a) {
    for (let k = 0; k < raw.a.length && raw.s + k < SIZE; k++) {
      const v = raw.a[k];
      if (v != null && v > 0) out[raw.s + k] = v;
    }
  }
  return out;
}

/** Price-like levels (dividends reinvested) aligned to the grid. All NaN until loaded. */
export function levels(key) {
  if (virtual.has(key)) return virtual.get(key).levels();
  if (!hasPrices(key)) return new Float64Array(SIZE).fill(NaN);
  let v = cache.get(key);
  if (!v) {
    v = expand(DB.series[key]);
    cache.set(key, v);
  }
  return v;
}

/** Natural log of levels (what the heatmap actually uses). */
export function logLevels(key) {
  const ck = 'log:' + key;
  let v = cache.get(ck);
  if (!v || virtual.has(key) || !hasPrices(key)) {
    const L = levels(key);
    v = new Float64Array(L.length);
    for (let i = 0; i < L.length; i++) v[i] = Math.log(L[i]);
    if (!virtual.has(key) && hasPrices(key)) cache.set(ck, v);
  }
  return v;
}

/** Estimated company size in $billions aligned to the grid (universe stocks only). */
export function caps(key) {
  const ck = 'cap:' + key;
  let v = cache.get(ck);
  if (!v) {
    const raw = DB.series[key];
    if (!hasPrices(key)) return new Float64Array(SIZE).fill(NaN);
    const L = levels(key);
    v = new Float64Array(SIZE).fill(NaN);
    if (raw.k) {
      for (let i = raw.s; i < SIZE; i++) {
        const f = raw.k[Math.floor((i - raw.s) / K_STEP)];
        if (f > 0 && L[i] > 0) v[i] = L[i] * f;
      }
    }
    cache.set(ck, v);
  }
  return v;
}

/** Latest estimated size in $billions, or 0 (from the index, so no prices needed). */
export function latestCap(key) {
  const m = DB.series[key];
  return (m && m.cap) || 0;
}

export function validRange(arr) {
  let a = 0, b = arr.length - 1;
  while (a < arr.length && !Number.isFinite(arr[a])) a++;
  while (b > a && !Number.isFinite(arr[b])) b--;
  return [a, b];
}

export function allKeys() {
  return Object.keys(DB.series);
}

/** Companies with size estimates: the ones the top-N portfolios are built from. */
export function universeKeys() {
  return Object.keys(DB.series).filter(k => DB.series[k].cap);
}
