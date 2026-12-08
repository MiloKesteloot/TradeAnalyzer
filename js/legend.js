// The color legend under a triangle: a gradient bar with labeled ticks.

import { getScale, lutIndex, toT, fromT } from './colors.js';
import { fmtPct } from './format.js';

function valueLabel(v) {
  const r = Math.exp(v) - 1;
  if (r >= 9) return `${Math.round(1 + r).toLocaleString('en-US')}×`;
  return fmtPct(r, Math.abs(r) >= 1 ? 0 : Math.abs(r) < 0.1 ? 1 : 0);
}

/**
 * els: { bar: <canvas>, ticks: element, cap: element|null }
 * o:   { domain {neg,pos}, colorblind, band (percent), relative, metric, real, benchName }
 */
export function drawLegend(els, o) {
  const cv = els.bar;
  const w = cv.parentElement.clientWidth;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(10 * dpr);
  const ctx = cv.getContext('2d');
  const sc = getScale(o.colorblind ? 'colorblind' : 'classic');
  const d = o.domain;
  const band = o.band / 100;
  const upT = Math.log(1 + band), dnT = Math.log(1 - band);
  for (let x = 0; x < cv.width; x++) {
    const tp = x / (cv.width - 1) * 2 - 1;
    const v = fromT(tp, d);
    ctx.fillStyle = v < upT && v > dnT ? sc.flatCss : sc.css[lutIndex(tp)];
    ctx.fillRect(x, 0, 1, cv.height);
  }
  const ticks = [-d.neg, -d.neg / 2, 0, d.pos / 2, d.pos];
  els.ticks.innerHTML = ticks.map((v, k) => {
    let label = v === 0 ? (o.relative ? 'same' : '0%') : valueLabel(v);
    if (k === 0) label = '≤ ' + label;
    if (k === 4) label = '≥ ' + label;
    return `<span style="left:${(toT(v, d) + 1) / 2 * 100}%">${label}</span>`;
  }).join('');
  if (els.cap) {
    const what = o.metric === 'annual' ? 'Gain per year' : 'Total gain';
    els.cap.textContent = o.relative
      ? `${what} compared with ${o.benchName}. Green = beat it, red = trailed it.`
      : `${what}${o.real ? ' after inflation' : ''}, buy to sell, dividends reinvested.` + (o.band ? ` Gray = within ±${o.band}%.` : '');
  }
}
