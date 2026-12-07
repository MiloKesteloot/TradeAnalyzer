// The buy-date × sell-date heatmap.
//   x axis: day you bought (left → right = earlier → later)
//   y axis: day you sold   (bottom → top = earlier → later)
// Only cells with sell > buy exist, so the filled area is the upper-left
// triangle; the diagonal is "sold right after buying".

import { getScale, lutIndex, toT } from './colors.js';
import { PER_YEAR } from './data.js';
import { timeTicks } from './format.js';

const M = { l: 58, r: 12, t: 14, b: 40 };
const FONT = '11px "IBM Plex Mono", ui-monospace, monospace';

export class Triangle {
  constructor(canvas, { onHover, onClick, maxSize }) {
    this.canvas = canvas;
    this.maxSize = maxSize || (() => 680);
    this.ctx = canvas.getContext('2d');
    this.heat = document.createElement('canvas');
    this.onHover = onHover;
    this.onClick = onClick;
    this.p = null;
    this.hover = null;
    this.pin = null;
    this.buy = null;
    this.ext = null;
    this.holdHighlight = null;
    canvas.addEventListener('pointermove', e => this._move(e));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.onHover(null, null); this.drawOverlay(); });
    canvas.addEventListener('click', e => {
      const c = this._cellAt(e);
      this.onClick(c);
    });
  }

  layout() {
    const wrap = this.canvas.parentElement;
    const w = wrap.clientWidth;
    const S = Math.max(200, Math.min(w - M.l - M.r, this.maxSize()));
    const cw = S + M.l + M.r, ch = S + M.t + M.b;
    const dpr = window.devicePixelRatio || 1;
    this.dpr = dpr;
    this.S = S;
    this.canvas.style.width = cw + 'px';
    this.canvas.style.height = ch + 'px';
    this.canvas.width = Math.round(cw * dpr);
    this.canvas.height = Math.round(ch * dpr);
    const hs = Math.round(S * dpr);
    this.heat.width = hs;
    this.heat.height = hs;
  }

  /**
   * p: { i0, i1, cell(i,j)->value, domain {neg, pos}, band (simple return), scale name, guides }
   */
  render(p) {
    this.p = p;
    const hs = this.heat.width;
    const hctx = this.heat.getContext('2d');
    const img = hctx.createImageData(hs, hs);
    const px32 = new Uint32Array(img.data.buffer);
    const { lut, flat } = getScale(p.scale);
    const n = p.i1 - p.i0 + 1;
    const upT = Math.log(1 + p.band), dnT = Math.log(1 - Math.min(0.99, p.band));
    const colIdx = new Int32Array(hs);
    for (let x = 0; x < hs; x++) colIdx[x] = p.i0 + Math.floor(x * n / hs);
    for (let y = 0; y < hs; y++) {
      const j = p.i0 + Math.floor((hs - 1 - y) * n / hs);
      const row = y * hs;
      for (let x = 0; x < hs; x++) {
        const i = colIdx[x];
        if (j <= i) break; // rest of the row is the impossible half
        const v = p.cell(i, j);
        if (v !== v) continue; // NaN: no data
        if (v < upT && v > dnT) { px32[row + x] = flat; continue; }
        px32[row + x] = lut[lutIndex(toT(v, p.domain))];
      }
    }
    hctx.putImageData(img, 0, 0);
    this.drawOverlay();
  }

  // ---- geometry -----------------------------------------------------------
  xOf(i) { const p = this.p; return M.l + (i - p.i0 + 0.5) / (p.i1 - p.i0 + 1) * this.S; }
  yOf(j) { const p = this.p; return M.t + this.S - (j - p.i0 + 0.5) / (p.i1 - p.i0 + 1) * this.S; }

  _cellAt(e) {
    if (!this.p) return null;
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left - M.l, y = e.clientY - r.top - M.t;
    if (x < 0 || y < 0 || x >= this.S || y >= this.S) return null;
    const n = this.p.i1 - this.p.i0 + 1;
    const i = this.p.i0 + Math.floor(x / this.S * n);
    const j = this.p.i0 + Math.floor((this.S - y) / this.S * n);
    if (j <= i) return null;
    return { i, j };
  }

  _move(e) {
    const c = this._cellAt(e);
    const same = c && this.hover && c.i === this.hover.i && c.j === this.hover.j;
    if (same || (!c && !this.hover)) return;
    this.hover = c;
    this.onHover(c, e);
    this.drawOverlay();
  }

  setPin(c) { this.pin = c; this.drawOverlay(); }
  /** A buy date chosen on the price chart, waiting for a sell date. */
  setBuy(i) { this.buy = i; this.drawOverlay(); }
  /** A trade hovered somewhere else (e.g. the price chart). */
  setExternal(c) { this.ext = c; this.drawOverlay(); }
  setHoldHighlight(h) { this.holdHighlight = h; this.drawOverlay(); }

  // ---- overlay ------------------------------------------------------------
  drawOverlay() {
    const p = this.p;
    if (!p) return;
    const ctx = this.ctx, dpr = this.dpr, S = this.S;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // impossible half: faint hatch
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(M.l, M.t + S); ctx.lineTo(M.l + S, M.t); ctx.lineTo(M.l + S, M.t + S); ctx.closePath();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    for (let k = -S; k < S * 2; k += 7) {
      ctx.beginPath(); ctx.moveTo(M.l + k, M.t + S); ctx.lineTo(M.l + k + S, M.t); ctx.stroke();
    }
    ctx.restore();

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.heat, M.l, M.t, S, S);

    // frame + diagonal
    ctx.strokeStyle = '#2d333c';
    ctx.lineWidth = 1;
    ctx.strokeRect(M.l + 0.5, M.t + 0.5, S - 1, S - 1);
    ctx.beginPath(); ctx.moveTo(M.l, M.t + S); ctx.lineTo(M.l + S, M.t);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.stroke();

    this._axes();
    if (p.guides) this._guides();

    // label in the impossible half
    ctx.save();
    ctx.translate(M.l + S * 0.7, M.t + S * 0.7);
    ctx.rotate(-Math.PI / 4);
    ctx.font = '12px "IBM Plex Sans", system-ui, sans-serif';
    ctx.fillStyle = '#4c545f';
    ctx.textAlign = 'center';
    ctx.fillText('can’t sell before you buy', 0, 0);
    ctx.restore();

    if (this.holdHighlight) this._holdLine(this.holdHighlight, '#e0b351', true);
    if (this.buy != null) this._buyColumn(this.buy);
    if (this.pin) this._marker(this.pin, true);
    if (this.ext && !this.hover) this._marker(this.ext, false);
    if (this.hover) this._marker(this.hover, false);
  }

  _axes() {
    const ctx = this.ctx, S = this.S;
    ctx.font = FONT;
    ctx.fillStyle = '#7b8490';
    ctx.strokeStyle = '#2d333c';
    for (const t of timeTicks(this.p.i0, this.p.i1, 12)) {
      const x = this.xOf(t.i), y = this.yOf(t.i);
      const len = t.minor ? 2 : 4;
      ctx.beginPath(); ctx.moveTo(x, M.t + S); ctx.lineTo(x, M.t + S + len); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(M.l - len, y); ctx.lineTo(M.l, y); ctx.stroke();
      if (t.minor) continue;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(t.label, x, M.t + S + 7);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(t.label, M.l - 7, y);
    }
    ctx.font = '11px "IBM Plex Sans", system-ui, sans-serif';
    ctx.fillStyle = '#9aa3ad';
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillText('BUY DATE →', M.l + S, M.t + S + 24);
    ctx.save();
    ctx.translate(3, M.t);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillText('SELL DATE →', 0, 0);
    ctx.restore();
  }

  _guides() {
    const n = this.p.i1 - this.p.i0 + 1;
    const opts = [[0.25, '3mo'], [0.5, '6mo'], [1, '1y'], [2, '2y'], [5, '5y'], [10, '10y'], [20, '20y'], [30, '30y']]
      .filter(([y]) => y * PER_YEAR < n * 0.9 && y * PER_YEAR > n * 0.04);
    const pick = opts.length > 3 ? opts.filter((_, k) => k % 2 === opts.length % 2) : opts;
    for (const [y, label] of pick) this._holdLine(Math.round(y * PER_YEAR), 'rgba(255,255,255,0.85)', false, `${label} hold`);
  }

  _holdLine(h, color, strong, label) {
    const p = this.p, ctx = this.ctx;
    if (h >= p.i1 - p.i0) return;
    const xa = this.xOf(p.i0), ya = this.yOf(p.i0 + h);
    const xb = this.xOf(p.i1 - h), yb = this.yOf(p.i1);
    const dash = strong ? [] : [6, 4];
    ctx.save();
    ctx.lineCap = 'butt';
    // dark outline first so the line reads on pale green as well as on dark cells
    ctx.strokeStyle = 'rgba(12,14,17,0.7)';
    ctx.lineWidth = strong ? 4 : 3.5;
    ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(xa, ya); ctx.lineTo(xb, yb); ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = strong ? 2 : 1.5;
    ctx.beginPath(); ctx.moveTo(xa, ya); ctx.lineTo(xb, yb); ctx.stroke();
    if (label) {
      ctx.setLineDash([]);
      ctx.translate(xb, yb);
      ctx.rotate(-Math.PI / 4);
      ctx.font = '500 10.5px "IBM Plex Mono", ui-monospace, monospace';
      const tw = ctx.measureText(label).width;
      // label sits on a dark tag, just below the line's top end
      ctx.fillStyle = 'rgba(12,14,17,0.85)';
      ctx.beginPath();
      ctx.roundRect(-tw - 14, 3, tw + 8, 15, 3);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(label, -10, 11);
    }
    ctx.restore();
  }

  _buyColumn(i) {
    const p = this.p, ctx = this.ctx;
    if (i < p.i0 || i >= p.i1) return;
    const x = this.xOf(i);
    const n = p.i1 - p.i0 + 1;
    const wpx = Math.max(3, this.S / n);
    ctx.save();
    ctx.fillStyle = 'rgba(224,179,81,0.18)';
    ctx.fillRect(x - wpx / 2, M.t, wpx, this.yOf(i) - M.t);
    ctx.strokeStyle = 'rgba(224,179,81,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - wpx / 2 - 0.5, M.t + 0.5, wpx + 1, this.yOf(i) - M.t);
    // label
    ctx.font = '11px "IBM Plex Sans", system-ui, sans-serif';
    const label = 'every sell date for this buy';
    const tw = ctx.measureText(label).width;
    const right = x + 8 + tw < M.l + this.S;
    const ly = M.t + 14;
    ctx.fillStyle = 'rgba(12,14,17,0.85)';
    ctx.fillRect(right ? x + 6 : x - 10 - tw, ly - 9, tw + 6, 17);
    ctx.fillStyle = '#e0b351';
    ctx.textAlign = right ? 'left' : 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(label, right ? x + 9 : x - 7, ly);
    // dot on the diagonal = the buy moment itself
    ctx.beginPath(); ctx.arc(x, this.yOf(i), 4, 0, Math.PI * 2);
    ctx.fillStyle = '#e0b351'; ctx.fill();
    ctx.restore();
  }

  _marker(c, pinned) {
    const ctx = this.ctx, S = this.S;
    const x = this.xOf(c.i), y = this.yOf(c.j);
    ctx.save();
    ctx.strokeStyle = pinned ? 'rgba(224,179,81,0.9)' : 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1;
    ctx.setLineDash(pinned ? [] : [2, 3]);
    // read-off lines: down to the buy date, left to the sell date
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, M.t + S + 4); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(M.l - 4, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(x, y, pinned ? 5 : 4, 0, Math.PI * 2);
    ctx.fillStyle = pinned ? '#e0b351' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#0c0e11'; ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
  }
}
