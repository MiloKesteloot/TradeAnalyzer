// Synthetic portfolios built from the "universe" of big US companies:
//   top N  : the N biggest S&P 500 companies each day (by size or equal slices)
//   ex N   : the S&P 500 with those N removed (estimated)
//
// Estimating "S&P 500 without its top N" needs the total size of the S&P 500.
// The index level times a constant ("divisor") approximates that. S&P adjusts
// the divisor over time, so this is an estimate, and the UI says so.

import { levels, caps, universeKeys, meta, size } from './data.js';

export const NMAX = 40;

/** The stored series these portfolios are computed from (for data.ensure). */
export const portfolioNeeds = () => [...universeKeys(), '_GSPC', 'SPX'];
export const DIVISOR_B = 8.6; // total S&P 500 size in $B ≈ index level × 8.6

let members = null; // per day: array of {k, cap, r} sorted by cap desc
const built = new Map(); // weighting -> {top: Float64Array[], ex: Float64Array[]}

function buildMembers() {
  const W = size();
  const keys = universeKeys();
  const A = keys.map(k => levels(k));
  const C = keys.map(k => caps(k));
  const SP = keys.map(k => meta(k).sp || 0);
  const gspc = levels('_GSPC');
  members = new Array(W);
  for (let t = 0; t < W - 1; t++) {
    const m = [];
    // sanity limit: no single company has ever been close to 30% of the index
    const maxCap = 0.3 * gspc[t] * DIVISOR_B;
    for (let u = 0; u < keys.length; u++) {
      if (SP[u] > t) continue;
      const c = C[u][t], a0 = A[u][t], a1 = A[u][t + 1];
      if (!(c > 0 && a0 > 0 && a1 > 0)) continue;
      if (maxCap > 0 && c > maxCap) continue;
      m.push({ k: keys[u], cap: c, r: a1 / a0 - 1 });
    }
    m.sort((x, y) => y.cap - x.cap);
    members[t] = m.length > NMAX ? m.slice(0, NMAX) : m; // nothing needs more than the top NMAX
  }
}

function build(weighting) {
  if (!members) buildMembers();
  const W = size();
  const spx = levels('SPX');
  const gspc = levels('_GSPC');
  const top = [], ex = [];
  for (let N = 0; N <= NMAX; N++) {
    top.push(new Float64Array(W).fill(NaN));
    ex.push(new Float64Array(W).fill(NaN));
  }
  for (let t = 0; t < W - 1; t++) {
    const m = members[t];
    const spxR = spx[t + 1] / spx[t] - 1;
    const total = gspc[t] * DIVISOR_B;
    let cumCap = 0, cumCapR = 0, cumR = 0;
    for (let N = 1; N <= NMAX; N++) {
      if (N > m.length) break;
      const x = m[N - 1];
      cumCap += x.cap; cumCapR += x.cap * x.r; cumR += x.r;
      const capR = cumCapR / cumCap;
      const rTop = weighting === 'equal' ? cumR / N : capR;
      const T = top[N];
      if (!(T[t] > 0)) T[t] = 100;
      T[t + 1] = T[t] * (1 + rTop);

      if (Number.isFinite(spxR) && total > 0) {
        const w = Math.min(0.85, cumCap / total);
        const rEx = (spxR - w * capR) / (1 - w);
        const E = ex[N];
        if (!(E[t] > 0)) E[t] = 100;
        E[t + 1] = E[t] * (1 + rEx);
      }
    }
  }
  const res = { top, ex };
  built.set(weighting, res);
  return res;
}

export function topLevels(N, weighting = 'cap') {
  return (built.get(weighting) || build(weighting)).top[N];
}

export function exLevels(N) {
  return (built.get('cap') || build('cap')).ex[N];
}

/** The N biggest companies on day t, with their share of the S&P 500. */
export function topNames(t, N) {
  if (!members) buildMembers();
  const m = members[Math.min(t, members.length - 2)] || [];
  const total = levels('_GSPC')[t] * DIVISOR_B;
  return m.slice(0, N).map(x => ({ key: x.k, name: meta(x.k).name, cap: x.cap, share: x.cap / total }));
}
