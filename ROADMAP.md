# Biotech research roadmap

Goal: a report on which biotech companies look worth investigating, with checkable reasons for and against.
It can't reliably predict stock prices.

## Done

- [x] Collect SEC filings, clinical trials and papers for 10 companies (`scripts/fetch_biotech.py`)
- [x] Biotech card on the Sectors tab, with filters by company and kind of source
- [x] Plain-language 8-K titles
- [x] Paper dates that are no longer in the future

## 1. Trustworthy collection

- [ ] Spot-check items per company for wrong matches and missing subsidiaries
- [ ] Keep history: today each company keeps only the newest 25 per kind
- [ ] Remember when each item was first seen, and mark what's new
- [ ] Handle items shared by several companies
- [ ] Add company press releases, news and FDA announcements

Done when: a spot check of 50 items finds no wrong company.

## 2. Read the documents

- [ ] Download the text behind each item (today we save only titles and links)
- [ ] Summarize with a language model: what happened, who it affects, good or bad or unclear
- [ ] Save the supporting quote, and check in code that it appears in the source
- [ ] Choose a model, set a spending limit, keep the API key out of the repo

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
