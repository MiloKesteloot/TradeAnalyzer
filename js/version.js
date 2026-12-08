// Which version of the site this is: the commit GitHub Pages built it from and
// when, read from version.json (filled in by GitHub Pages on every push).

const REPO = 'https://github.com/MiloKesteloot/TradeAnalyzer';

/** Fill an element with e.g. "Version a1b2c3d, published Dec 7, 2026, 3:42 PM". */
export async function showVersion(el) {
  if (!el) return;
  let v = null;
  try {
    const r = await fetch('version.json', { cache: 'no-cache' });
    if (r.ok) {
      const text = await r.text();
      // served without GitHub Pages' processing: still the template, with its "---" header
      if (!text.trimStart().startsWith('---')) v = JSON.parse(text);
    }
  } catch { /* offline or missing: say nothing */ }
  if (v && /^[0-9a-f]{7,40}$/.test(v.commit)) {
    const short = v.commit.slice(0, 7);
    const when = new Date(v.built);
    const date = Number.isNaN(when.getTime()) ? '' : `, published ${when.toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    })}`;
    el.innerHTML = `Version <a href="${REPO}/commit/${v.commit}" target="_blank" rel="noopener">${short}</a>${date}.`;
  } else if (location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname)) {
    el.textContent = 'Local copy (not a published version).';
  }
}
