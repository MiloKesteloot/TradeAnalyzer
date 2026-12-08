// The buy-date × sell-date heatmap.
//   x axis: day you bought (left → right = earlier → later)
//   y axis: day you sold   (bottom → top = earlier → later)
// Only cells with sell > buy exist, so the filled area is the upper-left
// triangle; the diagonal is "sold right after buying".

import { getScale, lutIndex, toT } from './colors.js';
import { drawShimmer, startShimmer } from './skeleton.js';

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
    this.skel = null; // running skeleton animation, if loading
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
    if (this.skel) this.skel.draw(); // resizing cleared the canvas
  }

  /**
   * p: { i0, i1, cell(i,j)->value, domain {neg, pos}, band (simple return), scale name,
   *      ticks [{i, label, minor}], guides [[slots, label]] | null, badge: text | null,
   *      start: first slot with prices if later than i0 (younger stock) | null, startLabel }
   */
  render(p) {
    this.stopSkeleton();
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

    if (p.start != null) this._startNote();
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
    if (p.badge) this._badge(p.badge);
  }

  /**
   * A stock younger than the window: shade the time before it traded, mark its
   * first day, and point out the (possibly tiny) corner that has its trades.
   */
  _startNote() {
    const ctx = this.ctx, S = this.S, p = this.p;
    const n = p.i1 - p.i0 + 1;
    const x0 = M.l + (p.start - p.i0) / n * S; // left edge of the first trading day
    const y0 = M.t + S - (p.start - p.i0) / n * S;
    // the empty part: everything bought before it started trading
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(M.l, M.t + S); ctx.lineTo(M.l, M.t); ctx.lineTo(x0, M.t); ctx.lineTo(x0, y0); ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    ctx.fill();
    ctx.restore();
    // its first day, as a buy date (vertical) and a sell date (horizontal)
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(224,179,81,0.7)';
    ctx.beginPath(); ctx.moveTo(x0, M.t); ctx.lineTo(x0, y0); ctx.stroke();
    ctx.restore();
    // too small to see: ring the corner that has its trades
    const size = M.l + S - x0;
    if (size < 26) {
      const cx = M.l + S - size / 3, cy = M.t + size / 3;
      ctx.strokeStyle = '#e0b351'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx, cy, 11, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1;
    }
    // a note in the empty part, if there's room
    if (x0 - M.l > 170) {
      // middle of the empty area, a third of the way in from the left
      const off = (x0 - M.l) * 0.36;
      const tx = M.l + off, ty = M.t + (S - off) * 0.45;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '500 14px "IBM Plex Sans", system-ui, sans-serif';
      ctx.fillStyle = '#7b8490';
      ctx.fillText('Not trading yet', tx, ty);
      ctx.font = '12px "IBM Plex Sans", system-ui, sans-serif';
      ctx.fillStyle = '#5d6672';
      ctx.fillText(p.startLabel + (size < 0.3 * S ? '  ↗' : ''), tx, ty + 20);
    }
  }

  _axes() {
    const ctx = this.ctx, S = this.S;
    ctx.font = FONT;
    ctx.fillStyle = '#7b8490';
    ctx.strokeStyle = '#2d333c';
    // on a narrow triangle the labels would run together: label every 2nd (3rd…) one instead
    const majors = this.p.ticks.filter(t => !t.minor);
    let gap = Infinity;
    for (let k = 1; k < majors.length; k++) gap = Math.min(gap, this.xOf(majors[k].i) - this.xOf(majors[k - 1].i));
    const need = Math.max(0, ...majors.map(t => ctx.measureText(t.label).width)) + 10;
    const every = gap < need ? Math.ceil(need / gap) : 1;
    let nth = 0;
    for (const t of this.p.ticks) {
      const x = this.xOf(t.i), y = this.yOf(t.i);
      const labeled = !t.minor && nth++ % every === 0;
      const len = labeled ? 4 : 2;
      ctx.beginPath(); ctx.moveTo(x, M.t + S); ctx.lineTo(x, M.t + S + len); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(M.l - len, y); ctx.lineTo(M.l, y); ctx.stroke();
      if (!labeled) continue;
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
    for (const [h, label] of this.p.guides) this._holdLine(h, 'rgba(255,255,255,0.85)', false, `${label} hold`);
  }

  /** Small pill in the empty corner, e.g. "Loading 1-minute detail…". */
  _badge(text) {
    const ctx = this.ctx, S = this.S;
    ctx.save();
    ctx.font = '500 11px "IBM Plex Sans", system-ui, sans-serif';
    const tw = ctx.measureText(text).width;
    const x = M.l + S - tw - 30, y = M.t + S - 34;
    ctx.fillStyle = 'rgba(22,26,31,0.95)';
    ctx.strokeStyle = '#2d333c';
    ctx.beginPath(); ctx.roundRect(x, y, tw + 22, 22, 11); ctx.fill(); ctx.stroke();
    // little spinner dot that pulses with time
    const a = 0.45 + 0.45 * Math.sin(performance.now() / 220);
    ctx.fillStyle = `rgba(224,179,81,${a})`;
    ctx.beginPath(); ctx.arc(x + 10, y + 11, 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#c9ced6';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 17, y + 11.5);
    ctx.restore();
  }

  // ---- loading skeleton -----------------------------------------------------
  // Drawn with the same size and margins as the real chart, so the finished
  // triangle appears exactly where its placeholder was.
  skeleton() {
    this.p = null;
    this.hover = null;
    if (this.skel) { this.skel.draw(); return; } // the canvas may have been resized (and so cleared) since
    this.skel = startShimmer(t => this._skeletonFrame(t));
  }

  stopSkeleton() {
    if (this.skel) { this.skel.stop(); this.skel = null; }
  }

  _skeletonFrame(t) {
    const ctx = this.ctx, dpr = this.dpr, S = this.S;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const tri = () => { ctx.beginPath(); ctx.moveTo(M.l, M.t); ctx.lineTo(M.l, M.t + S); ctx.lineTo(M.l + S, M.t); ctx.closePath(); };
    // the filled half: soft gray blobs, like a blurred preview of a heatmap
    ctx.save();
    tri(); ctx.clip();
    ctx.fillStyle = '#15191e';
    ctx.fillRect(M.l, M.t, S, S);
    const blobs = [[0.18, 0.2, 0.42], [0.45, 0.12, 0.3], [0.12, 0.55, 0.32], [0.35, 0.4, 0.26], [0.62, 0.22, 0.2], [0.25, 0.75, 0.18]];
    for (const [fx, fy, fr] of blobs) {
      const g = ctx.createRadialGradient(M.l + fx * S, M.t + fy * S, 0, M.l + fx * S, M.t + fy * S, fr * S);
      g.addColorStop(0, 'rgba(255,255,255,0.055)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(M.l, M.t, S, S);
    }
    drawShimmer(ctx, M.l, M.t, S, S, t);
    ctx.restore();
    // the impossible half, frame and diagonal: same as the real chart
    ctx.save();
    ctx.beginPath(); ctx.moveTo(M.l, M.t + S); ctx.lineTo(M.l + S, M.t); ctx.lineTo(M.l + S, M.t + S); ctx.closePath(); ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    for (let k = -S; k < S * 2; k += 7) { ctx.beginPath(); ctx.moveTo(M.l + k, M.t + S); ctx.lineTo(M.l + k + S, M.t); ctx.stroke(); }
    ctx.restore();
    ctx.strokeStyle = '#2d333c'; ctx.lineWidth = 1;
    ctx.strokeRect(M.l + 0.5, M.t + 0.5, S - 1, S - 1);
    ctx.font = '11px "IBM Plex Sans", system-ui, sans-serif';
    ctx.fillStyle = '#4c545f';
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillText('BUY DATE →', M.l + S, M.t + S + 24);
    ctx.save(); ctx.translate(3, M.t); ctx.rotate(-Math.PI / 2);
    ctx.fillText('SELL DATE →', 0, 0); ctx.restore();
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
