#!/usr/bin/env python3
"""
Collects recent sources about a few biotech companies into data/biotech/sources.json,
which the Biotech card on the Sectors tab (sectors.html) shows.

Sources (free, no API key):
  - SEC EDGAR: company filings (8-K, 10-Q, 10-K and the foreign equivalents)
  - ClinicalTrials.gov: trials where the company is the lead sponsor
  - PubMed: papers with an author affiliated with the company

SEC asks every script to say who is running it, so set your email first:

  SEC_CONTACT=you@example.com python3 scripts/fetch_biotech.py

Without it, SEC filings are skipped. The email is sent to SEC only and is not saved.
If a source fails, what was collected for it last time is kept.
Only the Python standard library is used.
"""
import datetime as dt
import json
import os
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "biotech", "sources.json")
PER_SOURCE = 25  # newest items kept per company per source

# (ticker, display name, sponsor name on ClinicalTrials.gov, PubMed affiliation)
COMPANIES = [
    ("MRNA", "Moderna", "ModernaTX", "Moderna"),
    ("VRTX", "Vertex Pharmaceuticals", "Vertex Pharmaceuticals", "Vertex Pharmaceuticals"),
    ("REGN", "Regeneron", "Regeneron Pharmaceuticals", "Regeneron"),
    ("GILD", "Gilead Sciences", "Gilead Sciences", "Gilead Sciences"),
    ("BIIB", "Biogen", "Biogen", "Biogen"),
    ("AMGN", "Amgen", "Amgen", "Amgen"),
    ("ALNY", "Alnylam", "Alnylam Pharmaceuticals", "Alnylam"),
    ("CRSP", "CRISPR Therapeutics", "CRISPR Therapeutics", "CRISPR Therapeutics"),
    ("BEAM", "Beam Therapeutics", "Beam Therapeutics", "Beam Therapeutics"),
    ("NTLA", "Intellia Therapeutics", "Intellia Therapeutics", "Intellia Therapeutics"),
]

FORMS = {"8-K": "Company announcement", "10-Q": "Quarterly report", "10-K": "Yearly report",
         "6-K": "Company announcement", "20-F": "Yearly report"}

# What the numbered items in an 8-K mean. 9.01 (attached exhibits) is left out on purpose.
ITEMS = {
    "1.01": "Major agreement signed", "1.02": "Major agreement ended", "1.03": "Bankruptcy",
    "1.05": "Cybersecurity incident", "2.01": "Acquisition or sale completed",
    "2.02": "Financial results", "2.03": "New debt", "2.05": "Restructuring or layoffs",
    "2.06": "Asset write-down", "3.01": "Stock listing notice", "3.02": "Private share sale",
    "4.01": "Auditor change", "4.02": "Past financial statements withdrawn",
    "5.02": "Leadership, board or executive pay change", "5.03": "Company rules changed",
    "5.07": "Shareholder vote results", "7.01": "Investor update", "8.01": "Other news",
}


def get_json(url, agent="TradeAnalyzer research script"):
    time.sleep(0.4)  # stay under every service's rate limit
    req = urllib.request.Request(url, headers={"User-Agent": agent})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def query(base, **params):
    return base + "?" + urllib.parse.urlencode(params)


def sec_ciks(agent):
    """Ticker -> SEC company number."""
    rows = get_json("https://www.sec.gov/files/company_tickers.json", agent)
    return {r["ticker"]: int(r["cik_str"]) for r in rows.values()}


def filing_title(form, codes):
    """'2.02,9.01' -> 'Financial results'. Falls back to the kind of form."""
    named = [ITEMS[c] for c in codes.split(",") if c in ITEMS] if form == "8-K" else []
    return "; ".join(named) or FORMS[form]


def filings(cik, agent):
    recent = get_json(f"https://data.sec.gov/submissions/CIK{cik:010d}.json", agent)["filings"]["recent"]
    out = []
    # newest first
    codes = recent.get("items") or [""] * len(recent["form"])
    for form, date, acc, doc, code in zip(recent["form"], recent["filingDate"],
                                          recent["accessionNumber"], recent["primaryDocument"], codes):
        if form not in FORMS:
            continue
        out.append({
            "date": date,
            "title": f"{filing_title(form, code)} ({form})",
            "detail": "Filed with the SEC",
            "url": f"https://www.sec.gov/Archives/edgar/data/{cik}/{acc.replace('-', '')}/{doc}",
        })
        if len(out) == PER_SOURCE:
            break
    return out


def trials(sponsor):
    data = get_json(query("https://clinicaltrials.gov/api/v2/studies", **{
        "query.lead": sponsor, "sort": "LastUpdatePostDate:desc", "pageSize": PER_SOURCE}))
    out = []
    for study in data.get("studies", []):
        p = study["protocolSection"]
        ident, status = p["identificationModule"], p.get("statusModule", {})
        phases = [x.replace("PHASE", "Phase ").replace("EARLY_", "Early ")
                  for x in p.get("designModule", {}).get("phases", []) if x != "NA"]
        state = status.get("overallStatus", "").replace("_", " ").capitalize()
        out.append({
            "date": status.get("lastUpdatePostDateStruct", {}).get("date", ""),
            "title": ident.get("briefTitle", ident["nctId"]),
            "detail": " · ".join(x for x in [" / ".join(phases), state] if x),
            "url": f"https://clinicaltrials.gov/study/{ident['nctId']}",
        })
    return out


def parse_date(text, fmt):
    try:
        return dt.datetime.strptime(text, fmt).date()
    except ValueError:
        return None


def paper_date(r):
    """When the paper first appeared. Journal issue dates can be weeks in the future."""
    online = parse_date(r.get("epubdate", ""), "%Y %b %d")
    seen = [online, parse_date(r.get("sortpubdate", "")[:10], "%Y/%m/%d")]
    seen += [parse_date(h.get("date", "")[:10], "%Y/%m/%d")
             for h in r.get("history", []) if h.get("pubstatus") in ("entrez", "pubmed")]
    first = online or min((d for d in seen if d), default=None)
    return min(first, dt.date.today()).isoformat() if first else ""


def papers(affiliation):
    base = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"
    ids = get_json(query(base + "esearch.fcgi", db="pubmed", term=f'"{affiliation}"[Affiliation]',
                         sort="pub_date", retmax=PER_SOURCE, retmode="json"))["esearchresult"]["idlist"]
    if not ids:
        return []
    result = get_json(query(base + "esummary.fcgi", db="pubmed", id=",".join(ids), retmode="json"))["result"]
    out = []
    for pmid in ids:
        r = result.get(pmid)
        if not r:
            continue
        out.append({
            "date": paper_date(r),
            "title": r.get("title", "Untitled"),
            "detail": r.get("fulljournalname", ""),
            "url": f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/",
        })
    return out


def main():
    try:
        with open(OUT, encoding="utf-8") as f:
            old = json.load(f)["items"]
    except (OSError, ValueError, KeyError):
        old = []

    contact = os.environ.get("SEC_CONTACT", "").strip()
    agent = f"TradeAnalyzer research script {contact}"
    ciks = {}
    if contact:
        try:
            ciks = sec_ciks(agent)
        except Exception as e:
            print(f"SEC company list failed: {e}")
    else:
        print("SEC_CONTACT is not set: skipping SEC filings.")

    items, got = [], 0
    for ticker, name, sponsor, affiliation in COMPANIES:
        jobs = [("trial", lambda: trials(sponsor)), ("paper", lambda: papers(affiliation))]
        if ticker in ciks:
            jobs.insert(0, ("filing", lambda: filings(ciks[ticker], agent)))
        done = set()
        for kind, job in jobs:
            try:
                found = job()
            except Exception as e:  # one bad source shouldn't lose the rest
                print(f"{ticker} {kind}: failed ({e})")
                continue
            done.add(kind)
            got += len(found)
            print(f"{ticker} {kind}: {len(found)}")
            items += [dict(x, ticker=ticker, kind=kind) for x in found]
        items += [x for x in old if x["ticker"] == ticker and x["kind"] not in done]

    if not got:
        raise SystemExit("Nothing was collected, so the saved file was left as it was.")

    items.sort(key=lambda x: x["date"], reverse=True)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({
            "collected": dt.date.today().isoformat(),
            "companies": [{"ticker": c[0], "name": c[1]} for c in COMPANIES],
            "items": items,
        }, f, ensure_ascii=False, indent=1)
    print(f"Saved {len(items)} items to {os.path.relpath(OUT, ROOT)}")


if __name__ == "__main__":
    main()
