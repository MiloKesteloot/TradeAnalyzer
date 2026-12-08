// Sectors tab. Its one card so far: biotech sources, collected by scripts/fetch_biotech.py.

import { showVersion } from './version.js';

const $ = id => document.getElementById(id);
const PAGE = 'sectors';
const KINDS = { all: 'All', filing: 'Filings', trial: 'Trials', paper: 'Papers' };
const state = { kind: 'all', company: '' };
let data = null;

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ghost = text => `<span class="sk-text">${text}</span>`;
// "2026-12-07" -> "Dec 7, 2026", like dates elsewhere on the site
const day = iso => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return y && m && d ? new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US',
    { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '';
};

// ------------------------------------------------------------ settings
const saved = () => { try { return sessionStorage.getItem('state:' + PAGE) || ''; } catch { return ''; } };
const save = s => { try { sessionStorage.setItem('state:' + PAGE, s); } catch { /* private mode */ } };

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1) || saved());
  state.kind = Object.hasOwn(KINDS, p.get('k')) ? p.get('k') : 'all';
  const c = p.get('c') || '';
  state.company = data.companies.some(x => x.ticker === c) ? c : '';
}

function writeHash() {
  const p = new URLSearchParams({ k: state.kind });
  if (state.company) p.set('c', state.company);
  history.replaceState(null, '', '#' + p);
  save(p.toString());
}

// ------------------------------------------------------------ render
const kpis = values => ['Companies', 'Filings', 'Trials', 'Papers']
  .map((label, i) => `<div><dt>${label}</dt><dd>${values[i]}</dd></div>`).join('');

const row = (date, tick, body) =>
  `<li><span class="bio-date">${date}</span><span class="bio-tick">${tick}</span><span>${body}</span></li>`;

function skeletons() {
  $('kpis').innerHTML = kpis(Array(4).fill(ghost('000')));
  $('asof').innerHTML = ghost('Sources collected Dec 7, 2026');
  $('list').innerHTML = row(ghost('Dec 7, 2026'), ghost('MRNA'),
    `${ghost('A placeholder title for a source')}<span class="bio-detail">${ghost('Filed with the SEC')}</span>`).repeat(12);
}

function render() {
  const items = data.items.filter(x =>
    (state.kind === 'all' || x.kind === state.kind) && (!state.company || x.ticker === state.company));
  const count = k => data.items.filter(x => x.kind === k && (!state.company || x.ticker === state.company)).length;
  $('kpis').innerHTML = kpis([state.company ? 1 : data.companies.length, count('filing'), count('trial'), count('paper')]);
  for (const b of $('kind').querySelectorAll('button')) b.classList.toggle('on', b.dataset.k === state.kind);
  $('company').value = state.company;
  $('list').innerHTML = items.map(x => {
    const title = /^https:\/\//.test(x.url)
      ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title);
    return row(esc(day(x.date)), esc(x.ticker), `${title}<span class="bio-detail">${esc(x.detail)}</span>`);
  }).join('') || '<li class="bio-empty">Nothing matches these choices.</li>';
  writeHash();
}

// ------------------------------------------------------------ boot
async function boot() {
  skeletons();
  document.documentElement.classList.remove('booting');
  showVersion($('version'));
  try {
    const r = await fetch('data/biotech/sources.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
  } catch {
    $('kpis').innerHTML = kpis(['–', '–', '–', '–']);
    $('asof').textContent = '';
    $('list').innerHTML = '<li class="bio-empty">No sources yet. Run <code>scripts/fetch_biotech.py</code> to collect them (see README.md).</li>';
    return;
  }
  $('asof').textContent = `Sources collected ${day(data.collected)}`;
  $('company').innerHTML = '<option value="">All companies</option>' +
    data.companies.map(c => `<option value="${esc(c.ticker)}">${esc(c.name)}</option>`).join('');
  $('kind').addEventListener('click', e => {
    const k = e.target.dataset?.k;
    if (k) { state.kind = k; render(); }
  });
  $('company').addEventListener('change', () => { state.company = $('company').value; render(); });
  window.addEventListener('hashchange', () => { readHash(); render(); });
  readHash();
  render();
}

boot();
