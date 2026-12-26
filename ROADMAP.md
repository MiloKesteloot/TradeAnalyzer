# Biotech research roadmap

Goal: a report on which biotech companies look worth investigating, with checkable reasons for and against.
It can't reliably predict stock prices.

## Done

- [x] Collect SEC filings, clinical trials and papers for 10 companies (`scripts/fetch_biotech.py`)
- [x] Biotech card on the Sectors tab, with filters by company and kind of source
- [x] Plain-language 8-K titles
- [x] Paper dates that are no longer in the future

## Built, but not yet run on live data

`scripts/research.py` and `_research.html` (local only) have a first version of:

- Text of papers and press releases, with claims pulled out by a language model and every quote checked in code
- Cash, spending rate, debt and share price for each covered drug's company
- The chance of approval the price assumes, next to an estimate from history plus evidence
- Reasons for and against, what would prove the view wrong, and "not enough evidence"
- A prediction log, scored against history's average
- Evidence counts only from after the drug's current stage began (older evidence is already in the starting rate), and partners' papers count as the company's own
- Discovery: the text behind every item in `sources.json` (abstracts and trial entries fetched live; 8-K press releases not yet), findings checked against their quotes, grouped into events by shared facts and graded by yes/no checks, for review. A library (SQLite) remembers what was seen, read, and what is too old to count

Tick the matching boxes below once a real run has been checked by hand.

## 1. Trustworthy collection

- [ ] Spot-check items per company for wrong matches and missing subsidiaries
- [ ] Keep history: today each company keeps only the newest 25 per kind (discover's library keeps everything it has seen)
- [ ] Remember when each item was first seen, and mark what's new (done in discover's library; not yet on the Sectors tab)
- [ ] Handle items shared by several companies
- [ ] Add company press releases, news and FDA announcements

Done when: a spot check of 50 items finds no wrong company.

## 2. Read the documents

- [ ] Download the text behind each item (abstracts and trial entries work on live data; 8-K press releases untested)
- [ ] Summarize with a language model: what happened, who it affects, good or bad or unclear
- [ ] Save the supporting quote, and check in code that it appears in the source
- [ ] Choose a model, set a spending limit, keep the API key out of the repo (Gemini 3.8 Flash, $1 per run, key from `GEMINI_API_KEY`; untested live)

Done when: every summary links to a verified quote.

## 3. Company picture

- [ ] Financial health from SEC data: cash, spending rate, revenue, debt
- [ ] Valuation: what the current price already assumes
- [ ] Price history for these companies (the site's price list includes Amgen but not most of the others)
- [ ] Upcoming events: trial readouts and FDA decision dates

## 4. Scoring and report

- [ ] Write down the scoring rules before looking at results
- [ ] Weigh evidence strength, novelty, financial health and valuation
- [ ] Report reasons for, reasons against, and what would prove the view wrong
- [ ] Show "not enough evidence" when that's the case

## 5. Testing

- [ ] Log each view with its date and price, without editing it later
- [ ] Compare with a broad index fund and a biotech index fund over several months (no real money)

## 6. Running and publishing

- [ ] Run the collector on a weekly schedule
- [ ] Add automated tests for the collector
- [ ] Before publishing any scores or picks, check investment adviser rules (this site is public)
