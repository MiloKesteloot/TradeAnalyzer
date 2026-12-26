// Research page (local only, see _research.html). Shows data/biotech/research/report.json, made by
// scripts/research.py. The verdict and our estimate come from there; the only math done here is
// priceAssumes(), so the slider can answer "what if the drug is worth more or less?".

import { showVersion } from './version.js';

const $ = id => document.getElementById(id);
const PAGE = 'research';
const state = { id: '', value: null }; // value: the slider's, in $ millions; null = the report's own
let data = null;

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ghost = text => `<span class="sk-text">${text}</span>`;
const pct = p => `${Math.round(p * 100)}%`;
const money = m => m >= 1000 ? `$${(m / 1000).toFixed(m < 10000 ? 1 : 0)} billion` : `$${Math.round(m)} million`;

// the slider is logarithmic: $100 million to $50 billion
const LO = Math.log(100), HI = Math.log(50000);
const toValue = pos => Number(Math.exp(LO + (HI - LO) * pos / 100).toPrecision(2));
const toPos = value => Math.round((Math.log(value) - LO) / (HI - LO) * 100);
const EXAMPLE = 2000; // where the slider starts when theses.json has no value yet

// ------------------------------------------------------------ settings
const saved = () => { try { return sessionStorage.getItem('state:' + PAGE) || ''; } catch { return ''; } };
const save = s => { try { sessionStorage.setItem('state:' + PAGE, s); } catch { /* private mode */ } };

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1) || saved());
  state.id = data.reports.some(r => r.id === p.get('t')) ? p.get('t') : data.reports[0].id;
  const v = +p.get('v');
  state.value = v >= 100 && v <= 50000 ? v : null;
}

function writeHash() {
  const p = new URLSearchParams({ t: state.id });
  if (state.value) p.set('v', state.value);
  history.replaceState(null, '', '#' + p);
  save(p.toString());
}

// ------------------------------------------------------------ render
const LABELS = ['Price assumes', 'Our estimate', 'History’s average', 'Difference'];
const kpis = v => LABELS.map((l, i) => `<div><dt>${l}</dt><dd>${v[i]}</dd></div>`).join('');

/** The chance of approval at which today's price is exactly fair. Same formula as priced_in() in research.py. */
const priceAssumes = (r, value) => (r.market_value + r.debt - r.cash - (r.other ?? 0) * 1e6) / (value * 1e6);

function bar(assumed, ours, past) {
  const at = p => Math.max(0, Math.min(1, p)) * 100;
  const mark = (cls, p) => `<i class="${cls}" style="left:${at(p)}%"></i>`;
  const text = (cls, p, label) => {
    const edge = at(p) < 12 ? 'at-start' : at(p) > 88 ? 'at-end' : '';
    return `<span class="${cls} ${edge}" style="left:${at(p)}%">${label}</span>`;
  };
  return mark('past', past) + mark('price', assumed) + mark('', ours)
    + text('up-top', assumed, 'Price assumes') + text('below', ours, 'Our estimate');
}

function claims(list) {
  return list.map(e => {
    const link = /^https:\/\//.test(e.url) ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.source)}</a>` : esc(e.source);
    const who = e.origin === 'company' ? 'from the company or a partner' : 'independent of the company';
    const old = e.counted === false ? ' · from before this stage, so already part of history’s average' : '';
    return `<li>${esc(e.claim)}<q>${esc(e.quote)}</q><small>${link}, ${esc(e.date)} · ${who}${old}</small></li>`;
  }).join('') || '<li class="rs-empty">None found in the documents read so far.</li>';
}

function how(r) {
  const rows = [];
  if (r.ours != null) {
    rows.push(`Drugs in ${esc(r.stage)} were approved ${pct(r.history)} of the time (2011–2020, all diseases together).`
      + ` The evidence moved this drug’s estimate to ${pct(r.ours)}.`);
    rows.push(`At $${r.price} a share (${esc(r.price_date)}), the company is valued at ${money(r.market_value / 1e6)}. `
      + `It had ${money(r.cash / 1e6)} in cash and ${r.debt ? money(r.debt / 1e6) : 'no reported long-term'} debt on ${esc(r.finances_as_of)}.`);
  }
  if (r.since) rows.push(`This stage began ${esc(r.since)} (from ${esc(r.since_from)}). Evidence from before then got the drug here, `
    + `so history’s average already includes it${r.before_stage ? `: ${r.before_stage} of the claims below are shown but not counted` : ''}.`);
  else if (r.stage_key) rows.push('When this stage began is unknown, so no evidence is counted. Set stage_since in theses.json.');
  rows.push(`${r.read} of ${r.documents} documents read. ${r.rejected} ${r.rejected === 1 ? 'claim was' : 'claims were'} thrown out for not matching the source.`);
  if (r.stale.length) rows.push(`The last download failed for: ${esc(r.stale.join(', '))}. Older data is shown.`);
  const t = data.record;
  rows.push(t.results
    ? `Track record: ${t.results} results so far. Average miss ${t.ours.toFixed(2)}, against ${t.history.toFixed(2)} for history’s average alone (lower is better).`
    : 'Track record: no results yet, so these estimates are untested.');
  return rows.map(x => `<li>${x}</li>`).join('');
}

function render() {
  const r = data.reports.find(x => x.id === state.id);
  const own = r.value?.mid;
  const value = state.value ?? own ?? EXAMPLE;
  $('pick').value = r.id;
  $('drug').textContent = `${r.drug} (${r.ticker})`;
  $('about').textContent = [r.condition, r.stage].filter(Boolean).join(' · ');
  $('headline').textContent = r.headline;
  $('explain').textContent = r.explain;
  $('worth').textContent = money(value);
  $('value').value = toPos(value);
  $('value').disabled = r.ours == null;

  if (r.ours == null) {
    $('kpis').innerHTML = kpis(['–', '–', '–', '–']);
    $('bar').innerHTML = '';
  } else {
    const a = priceAssumes(r, value), gap = Math.round(r.ours * 100) - Math.round(a * 100);
    const shown = a > 1 ? 'Over 100%' : a < 0 ? 'Under 0%' : pct(a);
    $('kpis').innerHTML = kpis([shown, pct(r.ours), pct(r.history), a > 1 || a < 0 ? '–' : `${gap > 0 ? '+' : ''}${gap} points`]);
    $('bar').innerHTML = bar(a, r.ours, r.history);
  }
  const notes = [];
  if (r.ours != null) {
    if (state.value && state.value !== own) notes.push('Moving the slider changes “Price assumes”, not the verdict above.');
    else if (!own) notes.push(`${money(EXAMPLE)} is only a starting point for the slider, not an estimate.`);
    if (r.other == null) notes.push('The rest of the company is counted as worth nothing until you enter other_value, so “Price assumes” is too high.');
    if (priceAssumes(r, value) > 1) notes.push('Over 100% means this drug alone can’t justify the price at that value.');
    if (priceAssumes(r, value) < 0) notes.push('Under 0% means the company is priced below its cash and other business.');
  }
  if (r.note) notes.push(r.note);
  $('note').textContent = notes.join(' ');

  $('for').innerHTML = claims(r.evidence.filter(e => e.direction === 'for'));
  $('against').innerHTML = claims(r.evidence.filter(e => e.direction === 'against'));
  $('checks').innerHTML = r.checks.map(([ok, name, detail]) =>
    `<li><b class="${ok ? '' : 'no'}">${ok ? 'Pass' : 'Fail'}</b> · ${esc(name)}<small>${esc(detail)}</small></li>`).join('')
    || '<li class="rs-empty">Nothing to check until the data is collected.</li>';
  $('wrong').innerHTML = (r.wrong_if ?? []).map(x => `<li>${esc(x)}</li>`).join('')
    || '<li class="rs-empty">Nothing written down yet. Add it to wrong_if in theses.json.</li>';
  $('how').innerHTML = how(r);
  writeHash();
}

function skeletons() {
  const row = `<li>${ghost('A placeholder claim about this drug')}<small>${ghost('Source, 2026')}</small></li>`;
  $('pick').innerHTML = '<option>Loading…</option>';
  $('asof').innerHTML = ghost('Report made 2026-12-23');
  $('drug').innerHTML = ghost('Drug name (TICK)');
  $('about').innerHTML = ghost('Condition · Phase 3');
  $('headline').innerHTML = ghost('The verdict on this drug');
  $('explain').innerHTML = ghost('One sentence about what the verdict means.');
  $('kpis').innerHTML = kpis(Array(4).fill(ghost('00%')));
  $('worth').innerHTML = ghost('$2.0 billion');
  $('value').disabled = true;
  $('note').innerHTML = ghost('A note about this drug.');
  for (const id of ['for', 'against', 'checks', 'wrong', 'how']) $(id).innerHTML = row.repeat(3);
}

function empty() {
  $('pick').innerHTML = '<option>No reports yet</option>';
  for (const id of ['asof', 'drug', 'about', 'note', 'worth']) $(id).textContent = '';
  $('drug').textContent = 'No reports yet';
  $('headline').textContent = 'Nothing collected';
  $('explain').innerHTML = 'Run <code>scripts/research.py</code> first. The top of that file explains how.';
  $('worth').textContent = '–';
  $('kpis').innerHTML = kpis(['–', '–', '–', '–']);
  for (const id of ['for', 'against', 'checks', 'wrong', 'how']) $(id).innerHTML = '';
}

// ------------------------------------------------------------ boot
async function boot() {
  skeletons();
  document.documentElement.classList.remove('booting');
  showVersion($('version'));
  try {
    const res = await fetch('data/biotech/research/report.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    data = await res.json();
    if (!data.reports.length) throw new Error('empty');
  } catch { empty(); return; }
  $('asof').textContent = `Report made ${data.made}`;
  $('pick').innerHTML = data.reports.map(r => `<option value="${esc(r.id)}">${esc(r.drug)} (${esc(r.ticker)})</option>`).join('');
  $('pick').addEventListener('change', () => { state.id = $('pick').value; state.value = null; render(); });
  $('value').addEventListener('input', () => { state.value = toValue(+$('value').value); render(); });
  window.addEventListener('hashchange', () => { readHash(); render(); });
  readHash();
  render();
}

boot();
