import { PER_YEAR } from './data.js';

// Number crunching shared by the charts. All "values" are log returns, so
// adding/subtracting them is the same as multiplying/dividing growth.

/** Value of a cell: buy on day i, sell on day j. NaN when unavailable. */
export function makeCellFn(L, LB, mode, relative) {
  if (relative) {
    return mode === 'annual'
      ? (i, j) => ((L[j] - L[i]) - (LB[j] - LB[i])) * PER_YEAR / (j - i)
      : (i, j) => (L[j] - L[i]) - (LB[j] - LB[i]);
  }
  return mode === 'annual'
    ? (i, j) => (L[j] - L[i]) * PER_YEAR / (j - i)
    : (i, j) => L[j] - L[i];
}

/** Does a series cover the whole window? */
export function covers(L, i0, i1) {
  return Number.isFinite(L[i0]) && Number.isFinite(L[i1]);
}

/** Headline numbers for one series over a window. */
export function seriesStats(levels, i0, i1) {
  const p0 = levels[i0], p1 = levels[i1];
  if (!(p0 > 0 && p1 > 0) || i1 <= i0) return null;
  const years = (i1 - i0) / PER_YEAR;
  const growth = p1 / p0;
  let sum = 0, sum2 = 0, n = 0, peak = p0, maxDD = 0, ddPeak = i0, ddStart = i0, ddEnd = i0;
  let prev = p0;
  for (let i = i0 + 1; i <= i1; i++) {
    const p = levels[i];
    if (!(p > 0)) continue;
    const r = Math.log(p / prev);
    sum += r; sum2 += r * r; n++;
    prev = p;
    if (p > peak) { peak = p; ddPeak = i; }
    const dd = p / peak - 1;
    if (dd < maxDD) { maxDD = dd; ddStart = ddPeak; ddEnd = i; }
  }
  const mean = sum / n;
  const vol = Math.sqrt(Math.max(0, sum2 / n - mean * mean)) * Math.sqrt(PER_YEAR);
  return {
    growth,
    total: growth - 1,
    cagr: Math.pow(growth, 1 / years) - 1,
    vol,
    maxDD,
    ddStart,
    ddEnd,
  };
}

/** Holding periods (in trading days) to summarize, roughly evenly spaced on a log scale. */
export function holdSteps(n) {
  const out = new Set();
  const maxH = n - 1;
  for (let k = 0; k <= 70; k++) {
    const h = Math.round(Math.exp(Math.log(maxH) * k / 70));
    if (h >= 1 && h <= maxH) out.add(h);
  }
  return [...out].sort((a, b) => a - b);
}

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * For each holding period: how often it ended up positive, and the spread of
 * yearly outcomes. `pair(i, j)` returns a log return (total, not annualized).
 */
export function byHold(pair, i0, i1) {
  const n = i1 - i0 + 1;
  const rows = [];
  for (const h of holdSteps(n)) {
    const vals = [];
    let pos = 0;
    for (let i = i0; i + h <= i1; i++) {
      const v = pair(i, i + h);
      if (!Number.isFinite(v)) continue;
      vals.push(v);
      if (v > 0) pos++;
    }
    if (vals.length < 3) continue;
    vals.sort((a, b) => a - b);
    const ann = v => Math.exp(v * PER_YEAR / h) - 1;
    rows.push({
      h,
      count: vals.length,
      win: pos / vals.length,
      p10: ann(quantile(vals, 0.1)),
      p50: ann(quantile(vals, 0.5)),
      p90: ann(quantile(vals, 0.9)),
      worst: ann(vals[0]),
      best: ann(vals[vals.length - 1]),
    });
  }
  return rows;
}

/**
 * Whole-triangle summary: share of positive cells, best and worst trades.
 * In 'annual' mode best/worst only consider holds of at least a year
 * (shorter holds produce silly annualized numbers).
 */
export function triangleSummary(pair, i0, i1, mode) {
  const minHold = mode === 'annual' ? PER_YEAR : 1;
  let pos = 0, cnt = 0;
  let best = -Infinity, bi = -1, bj = -1, worst = Infinity, wi = -1, wj = -1;
  // stride keeps this fast on long histories without changing the answer much
  const n = i1 - i0 + 1;
  const stride = Math.max(1, Math.ceil(n / 1400));
  for (let i = i0; i < i1; i += stride) {
    for (let j = i + 1; j <= i1; j += stride) {
      const v = pair(i, j);
      if (!Number.isFinite(v)) continue;
      cnt++;
      if (v > 0) pos++;
      if (j - i < minHold) continue;
      const s = mode === 'annual' ? v * PER_YEAR / (j - i) : v;
      if (s > best) { best = s; bi = i; bj = j; }
      if (s < worst) { worst = s; wi = i; wj = j; }
    }
  }
  return { share: cnt ? pos / cnt : NaN, count: cnt, best, bi, bj, worst, wi, wj };
}

/** Random sample of cell values, split into gains and (absolute) losses. */
export function domainSamples(cell, i0, i1, mode, target = 20000) {
  const n = i1 - i0 + 1;
  const minHold = mode === 'annual' ? Math.min(Math.round(PER_YEAR / 2), Math.floor(n / 4)) : 1;
  const pos = [], neg = [];
  let seed = 12345;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < target * 2 && pos.length + neg.length < target; k++) {
    const a = i0 + Math.floor(rnd() * n), b = i0 + Math.floor(rnd() * n);
    const i = Math.min(a, b), j = Math.max(a, b);
    if (j - i < minHold) continue;
    const v = cell(i, j);
    if (!Number.isFinite(v)) continue;
    if (v >= 0) pos.push(v); else neg.push(-v);
  }
  return { pos, neg };
}

/** Pick color ranges for gains and losses: a high percentile of each over random cells. */
export function autoDomain(cell, i0, i1, mode) {
  return domainFrom(domainSamples(cell, i0, i1, mode));
}

/** Color ranges from samples (several panels' samples can be pooled to share one scale). */
export function domainFrom({ pos, neg }) {
  const q = a => { a.sort((x, y) => x - y); return Math.max(0.02, quantile(a, 0.92)); };
  const dp = pos.length >= 30 ? q(pos) : null;
  const dn = neg.length >= 30 ? q(neg) : null;
  // if one side barely exists, borrow a sensible range so its few cells still read clearly
  return { pos: dp ?? Math.min(dn ?? 1, Math.log(2)), neg: dn ?? Math.min(dp ?? 1, Math.log(2)) };
}
