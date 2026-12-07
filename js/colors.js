// Diverging color scales for the triangle, interpolated in OKLab so the
// steps look even. Index 0..LUT_SIZE-1 maps to value -1..+1 (of the domain).

export const LUT_SIZE = 512;

const SCALES = {
  // gains green, losses red: what people expect from finance sites
  classic: {
    flat: '#2a2e35',
    neg: ['#3a3236', '#7c2a31', '#c63b42', '#ff8a85', '#ffd0cd'],
    pos: ['#2f3a35', '#1c6b45', '#26a866', '#5fe39c', '#c8f7dc'],
  },
  // blue/orange: readable with red–green color blindness
  colorblind: {
    flat: '#2a2e35',
    neg: ['#3b342f', '#80421a', '#d9661f', '#ffa56b', '#ffdcc2'],
    pos: ['#2e3540', '#1c4f8c', '#2f7fde', '#7ab6ff', '#d3e7ff'],
  },
};

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toLin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const fromLin = c => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};
function rgbToOklab([r, g, b]) {
  r = toLin(r); g = toLin(g); b = toLin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function ramp(stops, t) {
  const labs = stops.map(s => rgbToOklab(hexToRgb(s)));
  const x = t * (labs.length - 1);
  const k = Math.min(labs.length - 2, Math.floor(x));
  const f = x - k;
  const a = labs[k], b = labs[k + 1];
  return oklabToRgb([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
}

const pack = ([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0; // little-endian RGBA

const cache = {};
export function getScale(name) {
  if (cache[name]) return cache[name];
  const def = SCALES[name];
  const lut = new Uint32Array(LUT_SIZE);
  const css = new Array(LUT_SIZE);
  for (let k = 0; k < LUT_SIZE; k++) {
    const t = (k / (LUT_SIZE - 1)) * 2 - 1;
    const rgb = t < 0 ? ramp(def.neg, -t) : ramp(def.pos, t);
    lut[k] = pack(rgb);
    css[k] = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  }
  const flatRgb = hexToRgb(def.flat);
  return (cache[name] = { lut, css, flat: pack(flatRgb), flatCss: def.flat });
}

/**
 * Value (log return) -> position in [-1, 1]. Gains and losses get their own
 * range (dom.pos / dom.neg): gains can be 100x while losses stop at -100%.
 */
export function toT(v, dom) {
  if (v < 0) { const t = Math.min(1, -v / dom.neg); return -Math.pow(t, 0.85); }
  const t = Math.min(1, v / dom.pos); return Math.pow(t, 0.85);
}
export function fromT(tp, dom) {
  return tp < 0 ? -Math.pow(-tp, 1 / 0.85) * dom.neg : Math.pow(tp, 1 / 0.85) * dom.pos;
}

export function lutIndex(t) {
  const c = t < -1 ? -1 : t > 1 ? 1 : t;
  return Math.round((c + 1) / 2 * (LUT_SIZE - 1));
}
