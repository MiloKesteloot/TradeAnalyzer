import { dateOf, indexOf, PER_YEAR } from './data.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtDate(i, withDay = false) {
  const d = dateOf(i);
  const m = MONTHS[d.getUTCMonth()];
  return withDay ? `${m} ${d.getUTCDate()}, ${d.getUTCFullYear()}` : `${m} ${d.getUTCFullYear()}`;
}

export function fmtYear(i) {
  return String(dateOf(i).getUTCFullYear());
}

/** r is a simple return (0.25 = +25%). */
export function fmtPct(r, digits) {
  if (!Number.isFinite(r)) return '–';
  const p = r * 100;
  const a = Math.abs(p);
  const d = digits ?? (a >= 100 ? 0 : a >= 10 ? 1 : 1);
  const s = a.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  return (p > 0 ? '+' : p < 0 ? '−' : '') + s + '%';
}

/** A return written for humans: big gains as multiples. */
export function fmtGain(r) {
  if (!Number.isFinite(r)) return '–';
  if (r >= 9) {
    const x = 1 + r;
    return `${x >= 100 ? Math.round(x).toLocaleString('en-US') : x.toFixed(1)}× your money`;
  }
  return fmtPct(r);
}

export function fmtMoney(x) {
  if (!Number.isFinite(x)) return '–';
  const a = Math.abs(x);
  if (a >= 1e9) return '$' + (x / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return '$' + (x / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
  if (a >= 1e5) return '$' + Math.round(x / 1e3).toLocaleString('en-US') + 'k';
  return '$' + Math.round(x).toLocaleString('en-US');
}

export function fmtCap(b) {
  if (!Number.isFinite(b)) return '–';
  return b >= 1000 ? `$${(b / 1000).toFixed(2)}T` : `$${Math.round(b)}B`;
}

/** A holding period given in trading days. */
export function fmtHold(d) {
  if (d < 5) return `${d} trading day${d === 1 ? '' : 's'}`;
  if (d < 22) { const w = Math.round(d / 5); return `${w} week${w === 1 ? '' : 's'}`; }
  const months = Math.round(d * 12 / PER_YEAR);
  if (months < 24) return `${months} months`;
  const y = d / PER_YEAR;
  return `${y < 10 ? y.toFixed(1) : Math.round(y)} years`;
}

/**
 * Date axis ticks for grid slots i0..i1. Long ranges get year labels; ranges
 * up to ~3.5 years get month labels (every 1–6 months) plus unlabeled monthly
 * minor ticks. Returns [{ i, label, minor }].
 */
export function timeTicks(i0, i1, maxCount = 9) {
  const y0 = dateOf(i0).getUTCFullYear(), y1 = dateOf(i1).getUTCFullYear();
  const yrs = (i1 - i0) / PER_YEAR;
  const out = [];
  const at = (y, m) => indexOf(new Date(Date.UTC(y, m, 1)));
  if (yrs > 3.5) {
    const step = [1, 2, 5, 10].find(s => (y1 - y0 + 1) / s <= maxCount) || 10;
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const i = at(y, 0);
      if (i >= i0 && i <= i1) out.push({ i, label: String(y) });
    }
    return out;
  }
  const months = Math.round(yrs * 12) + 1;
  const step = [1, 2, 3, 6].find(s => months / s <= maxCount) || 6;
  for (let y = y0; y <= y1; y++) for (let m = 0; m < 12; m++) {
    const i = at(y, m);
    if (i < i0 || i > i1) continue;
    if (m % step === 0) out.push({ i, label: m === 0 ? String(y) : MONTHS[m] });
    else out.push({ i, label: '', minor: true });
  }
  return out;
}
