// Small canvas charts: price history (+ range overview), holding-period
// charts, and the risk/reward scatter. Hand-rolled to keep the page
// dependency-free and fast.

import { fmtMoney, fmtPct } from './format.js';
import { drawShimmer, startShimmer, wiggle } from './skeleton.js';

export const COLORS = {
  asset: '#338ced',
  bench: '#9aa3ad',
  top: '#00a888',
  ex: '#e76624',
  accent: '#e0b351',
  grid: '#1e232a',
  axis: '#7b8490',
  text: '#e3e6ea',
  faint: '#4c545f',
};
const MONO = '11px "IBM Plex Mono", ui-monospace, monospace';
const SANS = '11px "IBM Plex Sans", system-ui, sans-serif';

// ---------------------------------------------------------------- tooltip
const tip = document.getElementById('tip');
export function showTip(html, x, y) { placeTip(tip, html, x, y); }

/** Show a tooltip element (any .tip) next to a point, kept inside the window. */
export function placeTip(tip, html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let left = x + 16, top = y + 16;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 16;
  if (top + r.height > window.innerHeight - 8) top = y - r.height - 16;
  tip.style.left = Math.max(8, left) + 'px';
  tip.style.top = Math.max(8, top) + 'px';
}
export function hideTip() { tip.hidden = true; }

// ---------------------------------------------------------------- helpers
/**
 * Call clear() when the pointer leaves the canvas. On touch screens the browser fires
 * pointerleave the moment the finger lifts, which would hide a tapped tooltip at once
 * (and forget the tapped dot before its click arrives). So for touch, clear on the next
 * tap somewhere else, or when the page scrolls, instead.
 */
function clearOnLeave(canvas, clear) {
  let touched = false;
  canvas.addEventListener('pointerdown', e => { touched = e.pointerType === 'touch'; });
  canvas.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') clear(); });
  document.addEventListener('pointerdown', e => {
    if (touched && !canvas.contains(e.target)) { touched = false; clear(); }
  });
  window.addEventListener('scroll', () => { if (touched) { touched = false; clear(); } }, { passive: true });
}

function setup(canvas, height) {
  const w = canvas.parentElement.clientWidth;
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = w + 'px';
  canvas.style.height = height + 'px';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h: height };
}

function niceLinear(min, max, count = 5) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= count) || mag * 10;
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

function niceLog(min, max) {
  const out = [];
  const lo = Math.floor(Math.log10(min)), hi = Math.ceil(Math.log10(max));
  const mults = hi - lo > 3 ? [1] : hi - lo > 1 ? [1, 2, 5] : [1, 1.5, 2, 3, 5, 7];
  for (let e = lo; e <= hi; e++) for (const m of mults) {
    const v = m * Math.pow(10, e);
    if (v >= min && v <= max) out.push(v);
  }
  return out;
}

function majorTicks(view, i0, i1, max = 10) {
  return view.ticks(i0, i1, max).filter(t => !t.minor);
}

// ------------------------------------------------------------ skeletons
// A chart's loading placeholder: the same canvas size and margins as the real
// chart, with its gridlines and a soft made-up shape in
// the plot area, plus a shimmer. Call set() to replace it with the real thing.
function skeletonMixin(cls) {
  cls.prototype.skeleton = function () {
    this.d = null;
    // restart rather than keep going: the size may have changed since (the shared clock keeps the sweep smooth)
    if (this.skel) { this.skel.stop(); this.skel = null; }
    const { height, M, shape } = this.skeletonSpec();
    const { ctx, w, h } = setup(this.canvas, height);
    const pw = w - M.l - M.r, ph = h - M.t - M.b;
    this.skel = startShimmer(t => {
      ctx.clearRect(0, 0, w, h);
      // gridlines only; the axis labels pop in with the data
      for (let k = 0; k <= 4 && shape !== 'strip'; k++) {
        const y = Math.round(M.t + ph * k / 4) + 0.5;
        ctx.strokeStyle = COLORS.grid;
        ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(w - M.r, y); ctx.stroke();
      }
      ctx.save();
      ctx.beginPath(); ctx.rect(M.l, M.t, pw, ph); ctx.clip();
      if (shape === 'line' || shape === 'band') {
        const yAt = f => M.t + ph * (0.2 + 0.6 * (1 - wiggle(f)));
        if (shape === 'band') {
          ctx.beginPath();
          for (let x = 0; x <= pw; x += 4) ctx.lineTo(M.l + x, yAt(x / pw) - ph * 0.16);
          for (let x = pw; x >= 0; x -= 4) ctx.lineTo(M.l + x, yAt(x / pw) + ph * 0.16);
          ctx.fillStyle = 'rgba(255,255,255,0.035)';
          ctx.fill();
        }
        ctx.beginPath();
        for (let x = 0; x <= pw; x += 3) ctx.lineTo(M.l + x, yAt(x / pw));
        ctx.strokeStyle = '#262c34'; ctx.lineWidth = 2; ctx.lineJoin = 'round';
        ctx.stroke(); ctx.lineWidth = 1;
      } else if (shape === 'dots') {
        ctx.fillStyle = '#20262d';
        for (let k = 0; k < 40; k++) {
          const fx = ((k * 0.618) % 1), fy = wiggle(k * 0.37) * 0.8 + 0.1 - fx * 0.25;
          ctx.beginPath(); ctx.arc(M.l + (0.08 + fx * 0.84) * pw, M.t + (1 - fy) * ph, 3.5, 0, Math.PI * 2); ctx.fill();
        }
      } else if (shape === 'strip') {
        ctx.fillStyle = '#13171b'; ctx.fillRect(M.l, M.t, pw, ph);
      }
      drawShimmer(ctx, M.l, M.t, pw, ph, t);
      ctx.restore();
    });
  };
  cls.prototype.stopSkeleton = function () {
    if (this.skel) { this.skel.stop(); this.skel = null; }
  };
}

function hgrid(ctx, M, w, ys, fmt, yOf, emphasize) {
  ctx.font = MONO;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const v of ys) {
    const y = Math.round(yOf(v)) + 0.5;
    ctx.strokeStyle = emphasize && emphasize(v) ? '#3a414b' : COLORS.grid;
    ctx.beginPath(); ctx.moveTo(M.l, y); ctx.lineTo(w - M.r, y); ctx.stroke();
    ctx.fillStyle = COLORS.axis;
    ctx.fillText(fmt(v), M.l - 8, y);
  }
}

function xlabels(ctx, ticks, xOf, y) {
  ctx.font = MONO;
  ctx.fillStyle = COLORS.axis;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of ticks) ctx.fillText(t.label, xOf(t.i ?? t.v), y);
}

function polyline(ctx, pts, color, width = 2, dash = []) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.setLineDash(dash);
  ctx.beginPath();
  let pen = false;
  for (const [x, y] of pts) {
    if (!Number.isFinite(y)) { pen = false; continue; }
    if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
  }
  ctx.stroke();
  ctx.restore();
}

// ------------------------------------------------------------ price chart
// Shows what $1,000 put in on the buy date would be worth over time.
// Click once to choose a buy date, click again to choose a sell date.
// Drag to zoom.
const PRICE_M = { l: 64, r: 16, t: 14, b: 26 };
export class PriceChart {
  constructor(canvas, { onRange, onPick, onHoverDate }) {
    this.canvas = canvas;
    this.onRange = onRange;
    this.onPick = onPick;
    this.onHoverDate = onHoverDate;
    this.d = null;
    this.drag = null;
    this.hoverI = null;
    canvas.addEventListener('pointerdown', e => {
      if (!this.d) return;
      canvas.setPointerCapture(e.pointerId);
      this.drag = { x0: this._x(e), x1: this._x(e) };
    });
    canvas.addEventListener('pointermove', e => {
      if (!this.d) return;
      const x = this._x(e);
      if (this.drag) {
        this.drag.x1 = x;
        if (Math.abs(this.drag.x1 - this.drag.x0) > 8) { hideTip(); this.draw(); }
        return;
      }
      const i = this._iOf(x);
      if (i == null) { this._leave(); return; }
      this.hoverI = i;
      this.onHoverDate(i);
      this.draw();
      this._tip(i, e);
    });
    canvas.addEventListener('pointerup', () => {
      if (!this.drag) return;
      const { x0, x1 } = this.drag;
      this.drag = null;
      if (Math.abs(x1 - x0) > 8) {
        const a = this._iOf(Math.min(x0, x1), true), b = this._iOf(Math.max(x0, x1), true);
        if (b - a >= 20) this.onRange(a, b);
      } else {
        const i = this._iOf(x1);
        if (i != null) this.onPick(this._firstValid(i));
      }
      this.draw();
    });
    // a touch that turned into a page scroll: forget the half-started drag
    canvas.addEventListener('pointercancel', () => { this.drag = null; this.draw(); });
    clearOnLeave(canvas, () => this._leave());
  }

  _leave() { this.hoverI = null; hideTip(); this.onHoverDate(null); this.draw(); }
  _x(e) { return e.clientX - this.canvas.getBoundingClientRect().left; }
  _iOf(x, clamp) {
    const { i0, i1 } = this.d;
    const M = this.M;
    let f = (x - M.l) / (this.w - M.l - M.r);
    if (!clamp && (f < 0 || f > 1)) return null;
    f = Math.max(0, Math.min(1, f));
    return Math.round(i0 + f * (i1 - i0));
  }
  _firstValid(i) {
    const A = this.d.A;
    while (i < this.d.i1 && !(A[i] > 0)) i++;
    return i;
  }

  /**
   * d: { i0, i1, A, B, aName, bName,
   *      buy, sell   : the chosen trade (sell may be null while picking),
   *      hover       : {i,j} trade hovered in the triangle, or null }
   */
  set(d) { this.stopSkeleton(); this.d = d; this.draw(); }
  skeletonSpec() { return { height: 240, M: PRICE_M, shape: 'line' }; }

  /** The trade to show: triangle hover wins, then the chosen trade. */
  _trade() {
    const d = this.d;
    if (d.hover) return { buy: d.hover.i, sell: d.hover.j, pending: false };
    if (d.buy != null) {
      const pendingSell = d.sell == null && this.hoverI != null && this.hoverI > d.buy ? this.hoverI : null;
      return { buy: d.buy, sell: d.sell ?? pendingSell, pending: d.sell == null };
    }
    return null;
  }

  draw() {
    const d = this.d;
    if (!d) return;
    const { ctx, w, h } = setup(this.canvas, 240);
    const M = (this.M = PRICE_M);
    this.w = w;
    const { i0, i1, A, B, view } = d;
    const tr = this._trade();
    const first = arr => { for (let i = i0; i <= i1; i++) if (arr[i] > 0) return i; return i0; };
    const baseI = tr && A[tr.buy] > 0 ? tr.buy : first(A);
    this.baseI = baseI;
    const a0 = A[baseI];
    const b0 = B ? (B[baseI] > 0 ? B[baseI] : B[first(B)]) : NaN;
    const va = i => 1000 * A[i] / a0, vb = i => 1000 * B[i] / b0;
    let lo = Infinity, hi = -Infinity;
    for (let i = i0; i <= i1; i++) {
      for (const v of [va(i), B ? vb(i) : NaN]) if (v > 0) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    if (!(hi > lo)) { hi = lo * 1.1 || 1100; lo = lo * 0.9 || 900; }
    const pad = Math.pow(hi / lo, 0.06);
    lo /= pad; hi *= pad;
    const xOf = i => M.l + (i - i0) / Math.max(1, i1 - i0) * (w - M.l - M.r);
    const yOf = v => M.t + (1 - Math.log(v / lo) / Math.log(hi / lo)) * (h - M.t - M.b);
    this.xOf = xOf; this.yOf = yOf; this.va = va; this.vb = vb;

    hgrid(ctx, M, w, niceLog(lo, hi), fmtMoney, yOf);
    xlabels(ctx, majorTicks(view, i0, i1, Math.max(3, Math.floor((w - M.l - M.r) / 90))), xOf, h - M.b + 8);

    // the $1,000 starting line
    const y1000 = Math.round(yOf(1000)) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(224,179,81,0.35)'; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(M.l, y1000); ctx.lineTo(w - M.r, y1000); ctx.stroke();
    ctx.restore();

    // held period
    const hs = tr ? tr.buy : null, he = tr ? (tr.sell ?? i1) : null;
    if (tr) {
      ctx.fillStyle = 'rgba(224,179,81,0.07)';
      ctx.fillRect(xOf(hs), M.t, xOf(he) - xOf(hs), h - M.t - M.b);
    }

    // lines: dim outside the held period, bright inside
    const step = Math.max(1, Math.floor((i1 - i0) / (w * 1.5)));
    const pts = (f, a, b) => {
      const out = [];
      for (let i = a; i <= b; i += step) out.push([xOf(i), f(i) > 0 ? yOf(f(i)) : NaN]);
      out.push([xOf(b), f(b) > 0 ? yOf(f(b)) : NaN]);
      return out;
    };
    const dimA = 'rgba(51,140,237,0.35)', dimB = 'rgba(154,163,173,0.35)';
    if (tr) {
      if (B) {
        polyline(ctx, pts(vb, i0, i1), dimB, 1.5, [4, 3]);
        polyline(ctx, pts(vb, hs, he), COLORS.bench, 1.5, [4, 3]);
      }
      polyline(ctx, pts(va, i0, i1), dimA, 1.5);
      polyline(ctx, pts(va, hs, he), COLORS.asset, 2);
    } else {
      if (B) polyline(ctx, pts(vb, i0, i1), COLORS.bench, 1.5, [4, 3]);
      polyline(ctx, pts(va, i0, i1), COLORS.asset, 2);
    }

    // buy / sell markers
    if (tr) {
      const marks = [[tr.buy, 'BUY']];
      if (tr.sell != null) marks.push([tr.sell, tr.pending ? 'SELL?' : 'SELL']);
      for (const [i, label] of marks) {
        const x = xOf(i), y = yOf(va(i));
        ctx.strokeStyle = 'rgba(224,179,81,0.6)';
        ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, h - M.b); ctx.stroke();
        if (Number.isFinite(y)) {
          ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = COLORS.accent; ctx.fill();
          ctx.strokeStyle = '#0c0e11'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
        }
        ctx.font = MONO; ctx.fillStyle = COLORS.accent;
        const isBuy = label === 'BUY';
        ctx.textAlign = isBuy ? 'right' : 'left'; ctx.textBaseline = 'top';
        ctx.fillText(label, x + (isBuy ? -5 : 5), M.t + 2);
      }
    }

    if (this.hoverI != null && !this.drag) {
      const x = xOf(this.hoverI);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, h - M.b); ctx.stroke();
      const v = va(this.hoverI);
      if (v > 0) {
        ctx.beginPath(); ctx.arc(x, yOf(v), 4, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.asset; ctx.fill();
        ctx.strokeStyle = '#0c0e11'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
      }
    }
    if (this.drag && Math.abs(this.drag.x1 - this.drag.x0) > 8) {
      const a = Math.min(this.drag.x0, this.drag.x1), b = Math.max(this.drag.x0, this.drag.x1);
      ctx.fillStyle = 'rgba(224,179,81,0.12)';
      ctx.fillRect(a, M.t, b - a, h - M.t - M.b);
      ctx.strokeStyle = 'rgba(224,179,81,0.6)';
      ctx.strokeRect(a + 0.5, M.t + 0.5, b - a, h - M.t - M.b);
    }
  }

  _tip(i, e) {
    const d = this.d;
    const fmt = (k, long) => d.view.fmt(k, long);
    const rows = [`<div class="tip-h">${fmt(i, true)}</div>`];
    const va = this.va(i);
    const pct = v => fmtPct(v / 1000 - 1);
    if (va > 0) rows.push(`<div class="tip-r"><i style="background:${COLORS.asset}"></i>${d.aName}<b>${fmtMoney(va)} <span style="color:var(--text-3)">${pct(va)}</span></b></div>`);
    if (d.B) {
      const vb = this.vb(i);
      if (vb > 0) rows.push(`<div class="tip-r"><i class="dash" style="border-color:${COLORS.bench}"></i>${d.bName}<b>${fmtMoney(vb)} <span style="color:var(--text-3)">${pct(vb)}</span></b></div>`);
    }
    const startNote = `$1,000 put in on ${fmt(this.baseI, d.view.intraday)}`;
    let note;
    if (d.buy != null && d.sell == null && !d.hover) {
      note = i > d.buy ? `If you'd sold here. ${startNote}. Click to sell here.` : `Before your buy date. Click to buy here instead.`;
    } else if (d.buy == null) {
      note = `${startNote}. Click to buy here.`;
    } else {
      note = `${startNote}. Click to start a new trade here.`;
    }
    rows.push(`<div class="tip-note">${note}</div>`);
    showTip(rows.join(''), e.clientX, e.clientY);
  }
}

// ---------------------------------------------------------- range overview
const OVERVIEW_M = { l: 64, r: 16, t: 4, b: 16 };
export class Overview {
  constructor(canvas, { onRange, onReset }) {
    this.canvas = canvas;
    this.onRange = onRange;
    this.drag = null;
    canvas.addEventListener('pointerdown', e => {
      if (!this.d) return;
      canvas.setPointerCapture(e.pointerId);
      const x = this._x(e);
      const bx0 = this.xOf(this.d.i0), bx1 = this.xOf(this.d.i1);
      if (x > bx0 + 4 && x < bx1 - 4) this.drag = { move: true, start: x, a: this.d.i0, b: this.d.i1 };
      else this.drag = { move: false, x0: x, x1: x };
    });
    canvas.addEventListener('pointermove', e => {
      if (!this.d) return;
      const x = this._x(e);
      if (!this.drag) {
        const bx0 = this.xOf(this.d.i0), bx1 = this.xOf(this.d.i1);
        canvas.style.cursor = x > bx0 + 4 && x < bx1 - 4 ? 'grab' : 'crosshair';
        return;
      }
      if (this.drag.move) {
        const di = Math.round((x - this.drag.start) / this.pxPer);
        const len = this.drag.b - this.drag.a;
        let a = Math.max(this.d.lo, Math.min(this.d.hi - len, this.drag.a + di));
        this.d.i0 = a; this.d.i1 = a + len;
      } else this.drag.x1 = x;
      this.draw();
    });
    canvas.addEventListener('pointerup', () => {
      if (!this.drag) return;
      if (this.drag.move) this.onRange(this.d.i0, this.d.i1);
      else {
        const a = this._i(Math.min(this.drag.x0, this.drag.x1)), b = this._i(Math.max(this.drag.x0, this.drag.x1));
        if (b - a >= 20) this.onRange(a, b);
      }
      this.drag = null;
      this.draw();
    });
    // a touch that turned into a page scroll: put the window back where it was
    canvas.addEventListener('pointercancel', () => {
      if (this.drag && this.drag.move) { this.d.i0 = this.drag.a; this.d.i1 = this.drag.b; }
      this.drag = null;
      this.draw();
    });
    canvas.addEventListener('dblclick', () => onReset());
  }
  _x(e) { return e.clientX - this.canvas.getBoundingClientRect().left; }
  _i(x) {
    const f = Math.max(0, Math.min(1, (x - this.M.l) / (this.w - this.M.l - this.M.r)));
    return Math.round(this.d.lo + f * (this.d.hi - this.d.lo));
  }

  /** d: { lo, hi (full extent), i0, i1 (window), A, view } */
  set(d) { this.stopSkeleton(); this.d = { ...d }; this.draw(); }
  skeletonSpec() { return { height: 46, M: OVERVIEW_M, shape: 'strip' }; }

  draw() {
    const d = this.d;
    if (!d) return;
    const { ctx, w, h } = setup(this.canvas, 46);
    const M = (this.M = OVERVIEW_M);
    this.w = w;
    this.xOf = i => M.l + (i - d.lo) / Math.max(1, d.hi - d.lo) * (w - M.l - M.r);
    this.pxPer = (w - M.l - M.r) / Math.max(1, d.hi - d.lo);
    let lo = Infinity, hi = -Infinity;
    for (let i = d.lo; i <= d.hi; i++) if (d.A[i] > 0) { lo = Math.min(lo, d.A[i]); hi = Math.max(hi, d.A[i]); }
    const yOf = v => M.t + (1 - Math.log(v / lo) / Math.log(hi / lo || 2)) * (h - M.t - M.b);
    ctx.fillStyle = '#101317';
    ctx.fillRect(M.l, M.t, w - M.l - M.r, h - M.t - M.b);
    const step = Math.max(1, Math.floor((d.hi - d.lo) / w));
    const pts = [];
    for (let i = d.lo; i <= d.hi; i += step) pts.push([this.xOf(i), d.A[i] > 0 ? yOf(d.A[i]) : NaN]);
    polyline(ctx, pts, '#5b6470', 1);
    ctx.font = '10px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = COLORS.faint; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    for (const t of majorTicks(d.view, d.lo, d.hi, Math.max(3, Math.floor((w - M.l - M.r) / 70)))) ctx.fillText(t.label, this.xOf(t.i), h - M.b + 3);
    // window
    let a = this.xOf(d.i0), b = this.xOf(d.i1);
    if (this.drag && !this.drag.move) { a = Math.min(this.drag.x0, this.drag.x1); b = Math.max(this.drag.x0, this.drag.x1); }
    ctx.fillStyle = 'rgba(12,14,17,0.65)';
    ctx.fillRect(M.l, M.t, a - M.l, h - M.t - M.b);
    ctx.fillRect(b, M.t, w - M.r - b, h - M.t - M.b);
    ctx.strokeStyle = COLORS.accent;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(a) + 0.5, M.t + 0.5, Math.max(1, b - a - 1), h - M.t - M.b - 1);
  }
}

// -------------------------------------------------------- holding charts
// holding periods are in slots of the current view (trading days on the daily view)
/** Shortest hold the per-year spread chart shows: 3 months. Shorter holds give silly per-year numbers. */
export const spreadMinHold = view => 63 * view.perDay;
const HOLD_M = { l: 52, r: 14, t: 12, b: 26 };

class HoldBase {
  constructor(canvas, { onHold }) {
    this.canvas = canvas;
    this.onHold = onHold;
    canvas.addEventListener('pointermove', e => this._move(e));
    canvas.addEventListener('pointerdown', e => this._move(e)); // taps on touch screens
    clearOnLeave(canvas, () => { this.hoverH = null; hideTip(); this.onHold(null); this.draw(); });
  }
  set(d) { this.stopSkeleton(); this.d = d; this.draw(); }
  skeletonSpec() { return { height: 200, M: HOLD_M, shape: this instanceof SpreadChart ? 'band' : 'line' }; }
  _rows() { return this.d.rows; }
  _move(e) {
    if (!this.d || !this.xOf) return;
    const x = e.clientX - this.canvas.getBoundingClientRect().left;
    const rows = this._rows();
    if (!rows.length) return;
    let best = rows[0], bd = Infinity;
    for (const r of rows) { const dd = Math.abs(this.xOf(r.h) - x); if (dd < bd) { bd = dd; best = r; } }
    if (bd > 30) { this.hoverH = null; hideTip(); this.onHold(null); this.draw(); return; }
    this.hoverH = best.h;
    this.onHold(best.h);
    this.draw();
    showTip(this.tipHtml(best), e.clientX, e.clientY);
  }
  frame(height, ys, yFmt, hmin, emph) {
    const { ctx, w, h } = setup(this.canvas, height);
    const M = HOLD_M;
    const hmax = this.d.maxH;
    const lx0 = Math.log(hmin), lx1 = Math.log(Math.max(hmin + 1, hmax));
    this.xOf = v => M.l + (Math.log(v) - lx0) / (lx1 - lx0) * (w - M.l - M.r);
    this.yOf = v => M.t + (1 - (v - ys.lo) / (ys.hi - ys.lo)) * (h - M.t - M.b);
    hgrid(ctx, M, w, ys.ticks, yFmt, this.yOf, emph);
    xlabels(ctx, this.d.view.holdTicks().filter(t => t.v >= hmin && t.v <= hmax).map(t => ({ v: t.v, label: t.label })), this.xOf, h - M.b + 8);
    if (this.hoverH) {
      const x = this.xOf(this.hoverH);
      ctx.strokeStyle = 'rgba(224,179,81,0.6)';
      ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, h - M.b); ctx.stroke();
    }
    return { ctx, w, h, M };
  }
}

/** % of buy dates that ended up positive, by holding period. */
export class WinChart extends HoldBase {
  draw() {
    if (!this.d) return;
    const { ctx } = this.frame(200, { lo: 0, hi: 1, ticks: [0, 0.25, 0.5, 0.75, 1] },
      v => Math.round(v * 100) + '%', 1, v => v === 0.5);
    const { rows, bench } = this.d;
    if (bench) polyline(ctx, bench.map(r => [this.xOf(r.h), this.yOf(r.win)]), COLORS.bench, 1.5, [4, 3]);
    polyline(ctx, rows.map(r => [this.xOf(r.h), this.yOf(r.win)]), COLORS.asset, 2);
    if (this.hoverH) {
      const r = rows.find(r => r.h === this.hoverH);
      if (r) {
        ctx.beginPath(); ctx.arc(this.xOf(r.h), this.yOf(r.win), 4, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.asset; ctx.fill(); ctx.strokeStyle = '#0c0e11'; ctx.lineWidth = 2; ctx.stroke();
      }
    }
  }
  tipHtml(r) {
    const d = this.d;
    const b = d.bench && d.bench.find(x => x.h === r.h);
    const verb = d.relative ? `beat ${d.bName}` : 'made money';
    return `<div class="tip-h">Held ${d.view.fmtHold(r.h)}</div>
      <div class="tip-r"><i style="background:${COLORS.asset}"></i>${d.aName} ${verb}<b>${Math.round(r.win * 100)}%</b></div>
      ${b ? `<div class="tip-r"><i class="dash" style="border-color:${COLORS.bench}"></i>${d.bName} made money<b>${Math.round(b.win * 100)}%</b></div>` : ''}
      <div class="tip-note">of the ${r.count.toLocaleString()} possible buy days</div>`;
  }
}

/** Range of yearly returns by holding period: 10th–90th percentile band + median. */
export class SpreadChart extends HoldBase {
  _rows() { return this.d.rows.filter(r => r.h >= spreadMinHold(this.d.view)); }
  draw() {
    if (!this.d) return;
    const minH = spreadMinHold(this.d.view);
    const rows = this._rows();
    const bench = this.d.bench ? this.d.bench.filter(r => r.h >= minH) : null;
    let lo = 0, hi = 0.1;
    for (const r of rows) { lo = Math.min(lo, r.p10); hi = Math.max(hi, r.p90); }
    lo = Math.max(lo, -0.9); hi = Math.min(hi, 3);
    const ticks = niceLinear(lo, hi, 5);
    const ys = { lo: Math.min(lo, ticks[0]), hi: Math.max(hi, ticks[ticks.length - 1]), ticks };
    const { ctx, w, h } = this.frame(200, ys, v => fmtPct(v, 0), minH, v => v === 0);
    if (!rows.length) {
      ctx.font = SANS; ctx.fillStyle = COLORS.axis; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('Pick a window longer than 3 months to see yearly growth by holding time.', (w + HOLD_M.l) / 2, h / 2 - 6);
      return;
    }
    ctx.beginPath();
    rows.forEach((r, k) => { const x = this.xOf(r.h), y = this.yOf(Math.min(ys.hi, r.p90)); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    for (let k = rows.length - 1; k >= 0; k--) ctx.lineTo(this.xOf(rows[k].h), this.yOf(Math.max(ys.lo, rows[k].p10)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(51,140,237,0.18)';
    ctx.fill();
    if (bench) polyline(ctx, bench.map(r => [this.xOf(r.h), this.yOf(r.p50)]), COLORS.bench, 1.5, [4, 3]);
    polyline(ctx, rows.map(r => [this.xOf(r.h), this.yOf(r.p50)]), COLORS.asset, 2);
  }
  tipHtml(r) {
    const d = this.d;
    const b = d.bench && d.bench.find(x => x.h === r.h);
    const lbl = d.relative ? `vs ${d.bName}, per year` : 'per year';
    return `<div class="tip-h">Held ${d.view.fmtHold(r.h)} · ${lbl}</div>
      <div class="tip-r">Typical (median)<b>${fmtPct(r.p50)}</b></div>
      <div class="tip-r">Unlucky (bottom 10%)<b>${fmtPct(r.p10)}</b></div>
      <div class="tip-r">Lucky (top 10%)<b>${fmtPct(r.p90)}</b></div>
      ${b ? `<div class="tip-r"><i class="dash" style="border-color:${COLORS.bench}"></i>${d.bName} typical<b>${fmtPct(b.p50)}</b></div>` : ''}`;
  }
}

// ---------------------------------------------------------- risk/reward
const SCATTER_M = { l: 56, r: 20, t: 14, b: 38 };
export class Scatter {
  constructor(canvas, { onPick }) {
    this.canvas = canvas;
    this.onPick = onPick;
    canvas.addEventListener('pointermove', e => this._move(e));
    canvas.addEventListener('pointerdown', e => { this.pointerType = e.pointerType; this._move(e); });
    clearOnLeave(canvas, () => { this.hover = null; this.tapped = null; hideTip(); this.draw(); });
    canvas.addEventListener('click', () => {
      if (!this.hover || !this.hover.key) return;
      // on touch, the first tap shows the numbers; a second tap on the same dot opens it
      if (this.pointerType !== 'mouse' && this.tapped !== this.hover) { this.tapped = this.hover; return; }
      this.onPick(this.hover.key);
    });
  }
  /** d: { points:[{x,y,label,kind,key,n}], curves:{top:[], ex:[]}, selectedN } */
  set(d) { this.stopSkeleton(); this.d = d; this.draw(); }
  skeletonSpec() { return { height: 380, M: SCATTER_M, shape: 'dots' }; }

  draw() {
    const d = this.d;
    if (!d) return;
    const { ctx, w, h } = setup(this.canvas, 380);
    const M = SCATTER_M;
    this.xOf = null;
    const all = [...d.points, ...d.curves.top, ...d.curves.ex];
    if (d.message || !all.length) {
      ctx.font = SANS; ctx.fillStyle = COLORS.axis; ctx.textAlign = 'center';
      ctx.fillText(d.message || 'Not enough history in this date range.', w / 2, h / 2);
      return;
    }
    const xs = all.map(p => p.x), ysv = all.map(p => p.y);
    const xt = niceLinear(0, Math.max(...xs) * 1.05, 6);
    const ymin = Math.min(0, ...ysv), ymax = Math.max(...ysv);
    const yt = niceLinear(ymin - (ymax - ymin) * 0.05, ymax + (ymax - ymin) * 0.08, 6);
    const X = { lo: 0, hi: xt[xt.length - 1] };
    const Y = { lo: Math.min(yt[0], ymin), hi: Math.max(yt[yt.length - 1], ymax) };
    const xOf = v => M.l + (v - X.lo) / (X.hi - X.lo) * (w - M.l - M.r);
    const yOf = v => M.t + (1 - (v - Y.lo) / (Y.hi - Y.lo)) * (h - M.t - M.b);
    this.xOf = xOf; this.yOf = yOf;

    hgrid(ctx, M, w, yt, v => fmtPct(v, 0), yOf, v => v === 0);
    ctx.font = MONO; ctx.fillStyle = COLORS.axis; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of xt) ctx.fillText(Math.round(v * 100) + '%', xOf(v), h - M.b + 8);
    ctx.font = SANS; ctx.fillStyle = '#9aa3ad';
    ctx.textAlign = 'right';
    ctx.fillText('BUMPINESS (how much it swings around, per year) →', w - M.r, h - 14);
    ctx.save(); ctx.translate(12, M.t); ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillText('AVERAGE GROWTH PER YEAR →', 0, 0); ctx.restore();

    // universe stocks (faint)
    for (const p of d.points.filter(p => p.kind === 'stock')) {
      ctx.beginPath(); ctx.arc(xOf(p.x), yOf(p.y), 3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(123,132,144,0.35)'; ctx.fill();
    }
    // Labels are placed without overlapping each other or leaving the plot: each tries the
    // right of its dot, then left, above, below, and is dropped if none fits (the dot still has
    // its tooltip). The selected stock goes first so it always gets one.
    const taken = [];
    const fits = r => r.x0 >= M.l && r.x1 <= w - 2 && r.y0 >= M.t - 6 && r.y1 <= h - M.b - 2 &&
      !taken.some(t => r.x0 < t.x1 && r.x1 > t.x0 && r.y0 < t.y1 && r.y1 > t.y0);
    const place = (text, x, y, gap) => {
      const tw = ctx.measureText(text).width, th = 12;
      for (const [lx, ly, align] of [[x + gap, y, 'left'], [x - gap, y, 'right'], [x, y - gap - 4, 'center'], [x, y + gap + 4, 'center']]) {
        const x0 = align === 'left' ? lx : align === 'right' ? lx - tw : lx - tw / 2;
        const r = { x0: x0 - 2, x1: x0 + tw + 2, y0: ly - th / 2, y1: ly + th / 2 };
        if (!fits(r)) continue;
        taken.push(r);
        ctx.textAlign = align; ctx.textBaseline = 'middle';
        ctx.fillText(text, lx, ly);
        return;
      }
    };
    const asset = d.points.find(p => p.kind === 'asset');
    if (asset) taken.push({ x0: xOf(asset.x) - 10, x1: xOf(asset.x) + 10, y0: yOf(asset.y) - 10, y1: yOf(asset.y) + 10 });

    // curves
    for (const [name, color] of [['ex', COLORS.ex], ['top', COLORS.top]]) {
      const c = d.curves[name];
      if (!c.length) continue;
      polyline(ctx, c.map(p => [xOf(p.x), yOf(p.y)]), color, 1.5);
      for (const p of c) {
        const sel = p.n === d.selectedN;
        if (!sel && ![1, 5, 10, 20, 40].includes(p.n)) continue;
        ctx.beginPath(); ctx.arc(xOf(p.x), yOf(p.y), sel ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
        ctx.strokeStyle = '#0c0e11'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
      }
    }
    // benchmarks + asset (dots first, so labels are drawn over every dot)
    const marks = d.points.filter(p => p.kind !== 'stock');
    for (const p of marks) {
      const isA = p.kind === 'asset';
      const x = xOf(p.x), y = yOf(p.y);
      ctx.beginPath(); ctx.arc(x, y, isA ? 6 : 4, 0, Math.PI * 2);
      ctx.fillStyle = isA ? COLORS.asset : '#c9ced6'; ctx.fill();
      ctx.strokeStyle = '#0c0e11'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
      if (isA) { ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.strokeStyle = COLORS.asset; ctx.stroke(); }
    }
    // labels: the stock first, then the N numbers on the curves, then indexes and funds
    if (asset) {
      ctx.font = '600 11px "IBM Plex Sans", system-ui, sans-serif'; ctx.fillStyle = COLORS.text;
      place(asset.label, xOf(asset.x), yOf(asset.y), 13);
    }
    ctx.font = MONO;
    for (const name of ['top', 'ex']) for (const p of d.curves[name]) {
      const sel = p.n === d.selectedN;
      if (!sel && ![1, 5, 10, 20, 40].includes(p.n)) continue;
      ctx.fillStyle = sel ? COLORS.text : '#9aa3ad';
      place(String(p.n), xOf(p.x), yOf(p.y), sel ? 10 : 7);
    }
    ctx.font = SANS; ctx.fillStyle = '#9aa3ad';
    for (const p of marks) if (p.kind !== 'asset') place(p.label, xOf(p.x), yOf(p.y), 8);
    if (this.hover) {
      ctx.beginPath(); ctx.arc(xOf(this.hover.x), yOf(this.hover.y), 8, 0, Math.PI * 2);
      ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  _move(e) {
    if (!this.d || !this.xOf) return;
    const r = this.canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const cands = [...this.d.points, ...this.d.curves.top, ...this.d.curves.ex];
    let best = null, bd = 14 * 14;
    for (const p of cands) {
      const dx = this.xOf(p.x) - mx, dy = this.yOf(p.y) - my;
      const dd = dx * dx + dy * dy;
      if (dd < bd) { bd = dd; best = p; }
    }
    if (best !== this.hover) { this.hover = best; this.draw(); }
    this.canvas.style.cursor = best && best.key ? 'pointer' : 'default';
    if (!best) { hideTip(); return; }
    showTip(`<div class="tip-h">${best.label}</div>
      <div class="tip-r">Average growth / year<b>${fmtPct(best.y)}</b></div>
      <div class="tip-r">Bumpiness<b>${Math.round(best.x * 100)}%</b></div>
      <div class="tip-r">Worst drop from a high<b>${fmtPct(best.dd)}</b></div>
      ${best.key ? `<div class="tip-note">${this.pointerType && this.pointerType !== 'mouse' ? 'tap again' : 'click'} to view its triangle</div>` : ''}`, e.clientX, e.clientY);
  }
}


for (const cls of [PriceChart, Overview, WinChart, SpreadChart, Scatter]) skeletonMixin(cls);
