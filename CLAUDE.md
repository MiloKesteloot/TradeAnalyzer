# TradeAnalyzer

A static site (GitHub Pages) about stock returns. **Explore** (`index.html`, `js/main.js`) shows one stock's every buy date × sell date as a colored triangle, plus charts. **Compare** (`compare.html`, `js/compare.js`) shows three triangles side by side. New tabs go after these two; the first is **Sectors** (`sectors.html`, `js/sectors.js`, `css/sectors.css`), a reading list of biotech filings, trials and papers (plan in ROADMAP.md). README.md has the user-facing details: data sources, caveats, Alpha Vantage.

## Ground rules

- **No build step, no dependencies.** Plain HTML, CSS and native ES modules, served as files. No npm packages, bundlers, frameworks or CDNs. Charts are hand-drawn on `<canvas>`.
- **Explore and Compare are finished.** Don't change their behavior or look unless asked. The exception is the nav bar, which every page repeats (see "Adding a tab").
- **Most of `js/` and all of `css/style.css` are shared.** A change there affects every page. Prefer a new module or new CSS rules scoped to your page (e.g. a class on its `<main>`). If you must touch a shared file, check Explore and Compare afterward (see "Checking your work").
- Write UI text in plain language for non-experts: "Worst drop", not "max drawdown". Keep the dark, quiet visual style. Reuse the existing classes (`card`, `card-h`, `sub`, `kpis`, `seg`, `check`, `hint`, `up`/`down`) and colors (CSS variables in `style.css`, `COLORS` in `js/charts.js`).

## Running it

```sh
python -m http.server      # then open http://localhost:8000
```

Pages don't work from `file://`. The footer says "Local copy" when served locally; on GitHub Pages it shows the commit it was built from.

## Adding a tab

Start from the template: copy `_template.html` and `js/_template.js`, drop the underscores and rename them (e.g. `dividends.html` + `js/dividends.js`), then replace the example content. The leading underscore only keeps the template itself off the published site (Jekyll skips `_` files).

The template already does everything below. Keep all of it in a new page:

1. **Nav:** add the new page's link to the `<nav class="nav">` in **every** page (`index.html`, `compare.html`, the other new tabs and `_template.html`), in the same order: Explore, Compare, then the new tabs. The current page's link gets `class="on"`.
2. **Loading placeholders ("ghost loading").** The page must never show its bare HTML or jump when data arrives:
   - `<html class="booting">` hides `<main>` (with a 3-second fallback). The script draws placeholders, then removes `booting`.
   - The page script is `<script type="module" ... blocking="render">`, followed by a `<link rel="modulepreload">` for **every** module it imports, directly or through other modules. Otherwise they download one after another.
   - Placeholders must take up exactly the loaded size:
     - **Text:** real words of about the right length inside `<span class="sk-text">` (keeps the line height).
     - **Swatches and boxes:** `.sk-fill`.
     - **Canvases:** draw at the final size with a shimmer (`startShimmer`/`drawShimmer`/`wiggle` from `js/skeleton.js`). The existing charts and `Triangle` each have a `skeleton()` method.
   - Check with `node tools/ghost-check.mjs <page>` (below).
3. **Stale-cache repair:** copy the inline `<script>` from the top of `_template.html`'s `<head>` unchanged. After a push, browsers can briefly mix cached old modules with new ones. This script re-downloads them and reloads once.
4. **Data:** call `D.loadData()` once (a small index: every series' name, kind, start, latest company size; no prices). Before using any prices, `await D.ensure([...keys])`, or check `D.loaded(keys)` and redraw when `ensure` resolves. `D.levels(key)` returns all-NaN for series that aren't loaded yet. Never load every series up front; the whole point is a fast first view. Virtual series (`@top`, `@ex`, Compare's custom portfolios) list what they need in `registerVirtual`, so `ensure` handles them too.
5. **Settings memory:** keep the page's settings in the URL hash and in `sessionStorage` under `state:<page>`. When the hash is empty, restore from sessionStorage, so switching tabs and back returns to where the user left off.
6. **Version footer:** `<footer><span id="version"></span></footer>` and `showVersion($('version'))` from `js/version.js`.
7. **Page-level elements some modules expect:**
   - **Tooltips:** `js/charts.js` (`showTip`) needs `<div id="tip" class="tip" hidden></div>` in the body.
   - **Stock search box:** `createPicker` from `js/picker.js` needs the `#avDialog` `<dialog>` markup. Copy it from `compare.html`.

## Code map

| File | What it does |
|---|---|
| `js/data.js` | Daily prices on one trading-day grid (slot `i` = i-th weekday since 1984-12-31). `loadData`, `ensure`, `loaded`, `levels`, `meta`, `allKeys`, `dateOf`/`indexOf`, `PER_YEAR`. |
| `js/view.js` | "Views": daily vs. intraday (hourly / 5-min / 1-min) time axes, date-range presets (`SPANS`, `pickView`), inflation adjustment (`setReal`). |
| `js/stats.js` | Returns math: `seriesStats` (total, per year, volatility, worst drop), triangle cell functions, holding-period summaries. |
| `js/format.js` | Number and date formatting (`fmtPct`, `fmtGain`, `fmtMoney`, `fmtDate`, …). |
| `js/triangle.js` | The buy × sell triangle canvas (`Triangle`). |
| `js/charts.js` | Price chart, overview strip, holding-period charts, risk scatter, tooltip. |
| `js/legend.js`, `js/colors.js` | Color scales and the legend bar. |
| `js/picker.js` | The stock search box, including loading tickers from Alpha Vantage (user's own API key, kept in localStorage). |
| `js/portfolio.js` | Estimated "top N biggest companies" and "S&P 500 without its top N" portfolios. |
| `js/skeleton.js` | Shimmer helpers for loading placeholders. |
| `js/version.js` | Footer version line, from `version.json` (filled in by GitHub Pages; that's why there is no `.nojekyll`). |
| `js/sectors.js` | The Sectors tab: biotech sources from `data/biotech/sources.json`. |
| `scripts/fetch_biotech.py` | Regenerates `data/biotech/sources.json` (needs `SEC_CONTACT` for filings). |
| `_research.html`, `js/_research.js`, `css/_research.css` | Research page. **Local only on purpose** (see ROADMAP.md, step 6): the underscore keeps it off the published site, so no other page links to it. |
| `scripts/research.py` | Research pipeline: collect, read (Gemini extracts quotes), report (all math, in code), and discover (findings from everything in `sources.json`, checked, grouped into events and graded in code, for review; its library of documents is `discover.db`, SQLite). Rules and weights are in `RULES` at the top. Output in `data/biotech/research/`, which git ignores. |
| `scripts/fetch_data.py` | Regenerates the price data in `data/` from Yahoo Finance, SEC EDGAR and FRED. Standard library only. Big diffs; coordinate before running it. |

Data on disk:

- `data/daily/index.json` plus one `data/daily/<KEY>.json` per series (compact: first log-price, then day-to-day differences).
- `data/intraday/<KEY>.json`: finer prices for short ranges, loaded lazily by `view.js`.
- `data/cpi.json`: monthly CPI.
- `data/biotech/sources.json`: the Sectors tab's sources.

## Checking your work

The site has no test suite (`scripts/research.py` does: `python3 scripts/test_research.py`). Use these (Node 22+ and Google Chrome; set `CHROME=` if Chrome isn't found). Output goes to `tools/out/`, which git ignores.

- `node tools/smoke.mjs js/<page>.js ["hash"]`: runs a page's script in Node against a fake DOM in about a second. Prints crashes and the text each element ended up with. Run it after every change.
- `node tools/ghost-check.mjs <page>.html [--hash "..."]`: loads the page with data held back (placeholders) and normally, then reports any element that moved or resized. Exit code 1 if something jumped. Run it on new pages, and on `index.html` and `compare.html` after touching shared code.
- `node tools/frames.mjs <page>.html [--hash "..."] [--cpu 4] [--net 190000]`: saves every frame painted while loading, plus `final.png`. Look at them (open the PNGs) to see what a visitor sees: no blank frames, no bare HTML, no jumps.

A change isn't done until the smoke test is clean, the ghost check passes, and you have looked at a screenshot of the finished page.
