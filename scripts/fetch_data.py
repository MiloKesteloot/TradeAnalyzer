#!/usr/bin/env python3
"""
Builds data/daily/ (an index plus one file per series) for the static site.

Sources (all free, no API key):
  - Yahoo Finance chart API: daily prices (split-adjusted close and
    dividend-adjusted close), plus split events.
  - Yahoo fundamentals timeseries: latest total share count.
  - SEC EDGAR XBRL API: historical share counts (roughly 2007 onward).
  - FRED (St. Louis Fed): monthly US consumer prices (CPI), for the
    "adjust for inflation" option. Written to data/cpi.json.

Everything is put on a trading-day grid: one slot per weekday (Mon-Fri)
starting at GRID_START. Market holidays repeat the previous day's value.

Prices are stored compactly: for each series, round(ln(price) * 10000) for
the first day, then the day-to-day differences of that number. Company sizes
are stored as a slowly changing factor k (size in $B = price * k), sampled
every K_STEP days.

Run:  python scripts/fetch_data.py
Only the Python standard library is used.
"""
import datetime as dt
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DAILY_DIR = os.path.join(ROOT, "data", "daily")
OUT = os.path.join(DAILY_DIR, "index.json")
INTRADAY_DIR = os.path.join(ROOT, "data", "intraday")
CPI_OUT = os.path.join(ROOT, "data", "cpi.json")
# CPI for all urban consumers, all items, seasonally adjusted (monthly, 1947 onward)
CPI_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL"

# Intraday resolutions: (name, Yahoo interval, how far back Yahoo keeps it)
INTRADAY = [("1m", "1m", "7d"), ("5m", "5m", "60d"), ("1h", "60m", "730d")]
INTRADAY_LOG_SCALE = 100000  # finer than daily: minute moves are tiny
GRID_START = dt.date(1984, 12, 31)  # a Monday
PER_YEAR = 261                        # weekdays per year
LOG_SCALE = 10000                     # price precision: 0.01%
K_STEP = 10                           # company-size factor sampled every 10 days
YAHOO_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
SEC_UA = "TradeAnalyzer open-source data script admin@example.com"

# ---------------------------------------------------------------------------
# Universe: large US companies. These are selectable in the UI *and* are used
# to build the "Top N biggest" / "S&P 500 without its top N" portfolios, so
# the list intentionally includes companies that used to be giants.
# sp = date the company joined the S&P 500 (None = before 1985).
# ---------------------------------------------------------------------------
UNIVERSE = [
    ("AAPL", "Apple", None),
    ("MSFT", "Microsoft", "1994-06-01"),
    ("NVDA", "Nvidia", "2001-11-30"),
    ("AMZN", "Amazon", "2005-11-18"),
    ("GOOGL", "Alphabet (Google)", "2006-04-03"),
    ("META", "Meta (Facebook)", "2013-12-23"),
    ("BRK-B", "Berkshire Hathaway", "2010-02-16"),
    ("TSLA", "Tesla", "2020-12-21"),
    ("AVGO", "Broadcom", "2014-05-08"),
    ("LLY", "Eli Lilly", None),
    ("JPM", "JPMorgan Chase", None),
    ("V", "Visa", "2009-12-21"),
    ("MA", "Mastercard", "2008-07-18"),
    ("UNH", "UnitedHealth", "1994-07-01"),
    ("XOM", "Exxon Mobil", None),
    ("JNJ", "Johnson & Johnson", None),
    ("PG", "Procter & Gamble", None),
    ("HD", "Home Depot", "1988-03-31"),
    ("COST", "Costco", "1993-10-01"),
    ("WMT", "Walmart", None),
    ("ABBV", "AbbVie", "2012-12-31"),
    ("ORCL", "Oracle", "1989-08-01"),
    ("BAC", "Bank of America", None),
    ("KO", "Coca-Cola", None),
    ("NFLX", "Netflix", "2010-12-20"),
    ("CVX", "Chevron", None),
    ("MRK", "Merck", None),
    ("PEP", "PepsiCo", None),
    ("CSCO", "Cisco", "1993-12-01"),
    ("ADBE", "Adobe", "1997-05-05"),
    ("CRM", "Salesforce", "2008-09-15"),
    ("AMD", "AMD", None),
    ("TMO", "Thermo Fisher", None),
    ("MCD", "McDonald's", None),
    ("ABT", "Abbott", None),
    ("DIS", "Disney", None),
    ("WFC", "Wells Fargo", None),
    ("INTC", "Intel", None),
    ("IBM", "IBM", None),
    ("GE", "General Electric", None),
    ("PFE", "Pfizer", None),
    ("T", "AT&T", None),
    ("VZ", "Verizon", None),
    ("C", "Citigroup", None),
    ("AIG", "AIG", None),
    ("MO", "Altria (Philip Morris)", None),
    ("CMCSA", "Comcast", "2002-11-19"),
    ("QCOM", "Qualcomm", "1999-07-22"),
    ("TXN", "Texas Instruments", None),
    ("NKE", "Nike", "1988-11-30"),
    ("MMM", "3M", None),
    ("BA", "Boeing", None),
    ("AMGN", "Amgen", "1992-01-02"),
    ("HON", "Honeywell", None),
    ("PM", "Philip Morris Intl", "2008-03-31"),
    ("GS", "Goldman Sachs", "2002-07-22"),
    ("AXP", "American Express", None),
    ("MS", "Morgan Stanley", "1993-02-01"),
    ("CAT", "Caterpillar", None),
    ("NOW", "ServiceNow", "2019-11-21"),
    ("ISRG", "Intuitive Surgical", "2008-06-02"),
    ("PLTR", "Palantir", "2024-09-23"),
    ("UBER", "Uber", "2023-12-18"),
    ("SBUX", "Starbucks", "2000-06-07"),
    ("F", "Ford", None),
]

# Popular stocks that are fun to look at but not part of the size universe.
EXTRAS = [
    ("GME", "GameStop"), ("AMC", "AMC Entertainment"), ("GM", "General Motors"),
    ("PYPL", "PayPal"), ("SHOP", "Shopify"), ("SNAP", "Snap"),
    ("ABNB", "Airbnb"), ("COIN", "Coinbase"), ("SPOT", "Spotify"),
    ("RBLX", "Roblox"), ("ZM", "Zoom"), ("PTON", "Peloton"),
    ("TSM", "TSMC"), ("BABA", "Alibaba"), ("SONY", "Sony"),
    ("NTDOY", "Nintendo"), ("HOOD", "Robinhood"), ("RIVN", "Rivian"),
    ("NOK", "Nokia"), ("BB", "BlackBerry"), ("ARM", "Arm Holdings"),
    ("MSTR", "MicroStrategy (Strategy)"), ("DELL", "Dell"), ("SMCI", "Super Micro"),
]

# Benchmarks. "desc" is shown in the UI, written for non-finance people.
BENCHMARKS = [
    ("^SP500TR", "SPX", "S&P 500",
     "The 500 biggest US companies, weighted by size, dividends included. The default yardstick."),
    ("QQQ", "NDX", "Nasdaq-100",
     "The 100 biggest non-financial companies on the Nasdaq exchange. Very tech-heavy."),
    ("^IXIC", "IXIC", "Nasdaq Composite",
     "Everything listed on the Nasdaq exchange (~3,000 companies). Price only, no dividends."),
    ("DIA", "DJIA", "Dow Jones 30",
     "30 famous blue-chip companies. Old-school and weighted oddly (by share price)."),
    ("RSP", "SPXEW", "S&P 500 equal weight",
     "Same 500 companies, but each gets an equal slice instead of being weighted by size."),
    ("XLG", "TOP50", "S&P 500 top 50",
     "Just the 50 biggest companies in the S&P 500. A real fund doing the 'top X' idea."),
    ("IWM", "RUT", "Russell 2000",
     "2,000 small US companies."),
    ("VTI", "TOTAL", "Total US market",
     "Basically every public US company, ~3,500 of them."),
    ("EFA", "INTL", "International stocks",
     "Big companies in Europe, Japan, Australia etc. (not the US)."),
    ("VBMFX", "BONDS", "US bonds",
     "Loans to the US government and companies. Usually calmer and slower than stocks."),
    ("GLD", "GOLD", "Gold", "The price of gold."),
]

# Some filers report share counts in a different unit than the ticker we price.
# Berkshire reports in Class A equivalents; one A share = 1,500 B shares. Its
# filings also include raw Class B counts, so only values that look like
# A-equivalents (below max_raw) are kept and converted.
SHARE_UNITS = {"BRK-B": {"mult": 1500, "max_raw": 5e6}}

S_AND_P_PRICE = "^GSPC"   # price-only index level, used to estimate total S&P size
TBILL = "^IRX"            # 13-week Treasury bill yield, turned into a "cash" index


def http_json(url, ua, tries=4):
    last = None
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 404:
                return None
            time.sleep(1.5 * (k + 1))
        except Exception as e:  # network hiccup
            last = e
            time.sleep(1.5 * (k + 1))
    print(f"  ! failed {url}: {last}", file=sys.stderr)
    return None


def day_index(d):
    """Grid slot for date d (weekends map to the Friday before)."""
    return ((d - GRID_START).days // 7) * 5 + min(d.weekday(), 4)


def n_days():
    return day_index(dt.date.today()) + 1


def yahoo_daily(symbol):
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(symbol)}"
           f"?period1=473385600&period2={int(time.time()) + 86400}&interval=1d&events=div%2Csplit")
    d = http_json(url, YAHOO_UA)
    if not d or not d.get("chart", {}).get("result"):
        return None
    r = d["chart"]["result"][0]
    ts = r.get("timestamp") or []
    q = r["indicators"]["quote"][0]
    close = q.get("close") or []
    adj = (r["indicators"].get("adjclose") or [{}])[0].get("adjclose") or close
    splits = []
    for s in (r.get("events", {}).get("splits") or {}).values():
        splits.append((dt.datetime.fromtimestamp(s["date"], dt.timezone.utc).date(), s["numerator"] / s["denominator"]))
    rows = []
    for t, c, a in zip(ts, close, adj):
        if c is None or a is None or c <= 0 or a <= 0:
            continue
        rows.append((dt.datetime.fromtimestamp(t, dt.timezone.utc).date(), c, a))
    return {"rows": rows, "splits": splits, "meta": r.get("meta", {})}


def to_grid(rows, value_index):
    """rows: [(date, v1, v2, ...)] -> (start_slot, [values]) with forward fill."""
    by_day = {}
    for row in rows:
        i = day_index(row[0])
        if i < 0:
            continue
        by_day[i] = row[value_index]
    if not by_day:
        return None, []
    s = min(by_day)
    e = n_days() - 1
    last_real = max(by_day)
    if e - last_real > 40:  # stopped trading long ago (delisted): don't extend it
        e = last_real
    out, last = [], None
    for i in range(s, e + 1):
        if i in by_day:
            last = by_day[i]
        out.append(last)
    return s, out


def encode(values):
    """Prices -> [first log-price int, then day-to-day differences]."""
    ints = [round(math.log(v) * LOG_SCALE) for v in values]
    return [ints[0]] + [b - a for a, b in zip(ints, ints[1:])]


def sig(x, digits=5):
    if x is None or x == 0 or not math.isfinite(x):
        return x
    return float(f"{x:.{digits}g}")


# ---------------------------------------------------------------------------
# Share counts
# ---------------------------------------------------------------------------
_cik_map = None


def cik_for(ticker):
    global _cik_map
    if _cik_map is None:
        d = http_json("https://www.sec.gov/files/company_tickers.json", SEC_UA) or {}
        _cik_map = {v["ticker"].upper(): v["cik_str"] for v in d.values()}
    return _cik_map.get(ticker.upper()) or _cik_map.get(ticker.upper().replace("-", "."))


def yahoo_latest_shares(symbol):
    url = ("https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/"
           f"{urllib.request.quote(symbol)}?type=quarterlyOrdinarySharesNumber,annualOrdinarySharesNumber"
           f"&period1=1500000000&period2={int(time.time()) + 86400}")
    d = http_json(url, YAHOO_UA)
    best = None
    for res in (d or {}).get("timeseries", {}).get("result", []) or []:
        typ = res["meta"]["type"][0]
        for x in res.get(typ) or []:
            if x and x.get("reportedValue"):
                date = dt.date.fromisoformat(x["asOfDate"])
                if best is None or date > best[0]:
                    best = (date, x["reportedValue"]["raw"])
    return best


def sec_share_points(ticker, splits):
    """[(date, split-adjusted shares)] from SEC XBRL facts."""
    cik = cik_for(ticker)
    if not cik:
        return []
    pts = {}
    for concept in ("dei/EntityCommonStockSharesOutstanding",
                    "us-gaap/WeightedAverageNumberOfSharesOutstandingBasic"):
        url = f"https://data.sec.gov/api/xbrl/companyconcept/CIK{cik:010d}/{concept}.json"
        d = http_json(url, SEC_UA)
        time.sleep(0.15)
        if not d:
            continue
        for fact in d.get("units", {}).get("shares", []):
            try:
                end = dt.date.fromisoformat(fact["end"])
                filed = dt.date.fromisoformat(fact["filed"])
            except Exception:
                continue
            val = float(fact["val"])
            if val <= 0:
                continue
            # bring to today's share basis: apply every split that happened after filing
            for sd, ratio in splits:
                if sd > filed:
                    val *= ratio
            key = end
            # keep the earliest-filed value per period end
            if key not in pts or filed < pts[key][0]:
                pts[key] = (filed, val)
    return sorted((k, v[1]) for k, v in pts.items())


def drop_outliers(points):
    """Remove share counts far from the median of their neighbors (unit mistakes, wrong class)."""
    clean = []
    for i, (d, v) in enumerate(points):
        nb = sorted(x for _, x in points[max(0, i - 4): i + 5])
        med = nb[len(nb) // 2]
        if v > 2.5 * med or v < med / 2.5:
            continue
        clean.append((d, v))
    return clean


def shares_on_grid(start, length, points, latest):
    """Piecewise-linear share count per grid day; held flat outside known range."""
    if latest and points:
        # dual-class companies etc: rescale so the latest SEC value matches Yahoo's total
        ratio = latest[1] / points[-1][1]
        if not (0.85 < ratio < 1.18):
            points = [(d, v * ratio) for d, v in points]
    if latest:
        points = [p for p in points if p[0] < latest[0]] + [latest]
    if not points:
        return None
    pw = [(day_index(d), v) for d, v in points]
    out = []
    k = 0
    for i in range(length):
        w = start + i
        while k + 1 < len(pw) and pw[k + 1][0] <= w:
            k += 1
        if w <= pw[0][0]:
            out.append(pw[0][1])
        elif k + 1 >= len(pw):
            out.append(pw[-1][1])
        else:
            (w0, v0), (w1, v1) = pw[k], pw[k + 1]
            t = (w - w0) / max(1, (w1 - w0))
            out.append(v0 + (v1 - v0) * t)
    return out


# ---------------------------------------------------------------------------

def yahoo_intraday(symbol, interval, rng):
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(symbol)}"
           f"?range={rng}&interval={interval}&includePrePost=false")
    d = http_json(url, YAHOO_UA)
    if not d or not d.get("chart", {}).get("result"):
        return []
    r = d["chart"]["result"][0]
    ts = r.get("timestamp") or []
    close = (r["indicators"]["quote"][0].get("close")) or []
    return [(t, c) for t, c in zip(ts, close) if c is not None and c > 0]


def encode_intraday(rows):
    """{t0: first unix time, dt: minutes between bars, d: log-price deltas}."""
    ts = [t for t, _ in rows]
    ints = [round(math.log(c) * INTRADAY_LOG_SCALE) for _, c in rows]
    return {
        "t0": ts[0],
        "dt": [(b - a) // 60 for a, b in zip(ts, ts[1:])],
        "d": [ints[0]] + [b - a for a, b in zip(ints, ints[1:])],
    }


def fetch_cpi():
    """Monthly CPI as {"start": "YYYY-MM", "v": [index values...]}, one value per month."""
    text = None
    for k in range(4):
        try:
            # no custom user agent: FRED stalls on browser-like or unknown ones, but answers Python's default
            req = urllib.request.Request(CPI_URL)
            with urllib.request.urlopen(req, timeout=30) as r:
                text = r.read().decode("utf-8")
            break
        except Exception as e:  # network hiccup
            print(f"  ! CPI download failed ({e}), retrying", file=sys.stderr)
            time.sleep(1.5 * (k + 1))
    if not text:
        print("  ! skipping CPI: could not download it", file=sys.stderr)
        return
    rows = []
    for line in text.strip().splitlines()[1:]:
        date, _, value = line.partition(",")
        try:
            rows.append((date[:7], float(value)))
        except ValueError:
            continue  # "." marks a month with no value yet
    if not rows:
        print("  ! skipping CPI: no values in the download", file=sys.stderr)
        return
    out = {
        "source": "US CPI-U, all items, seasonally adjusted (FRED series CPIAUCSL)",
        "start": rows[0][0],
        "v": [round(v, 3) for _, v in rows],
    }
    with open(CPI_OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"Wrote {CPI_OUT} ({len(rows)} months, {rows[0][0]} to {rows[-1][0]})")


def fetch_intraday():
    """One small file per series in data/intraday/, loaded by the page only when zooming in."""
    symbols = {"SPX": S_AND_P_PRICE}  # intraday S&P uses the price index (dividends don't matter that short)
    for sym, key, _, _ in BENCHMARKS:
        symbols.setdefault(key, sym)
    for sym, _, _ in UNIVERSE:
        symbols[sym] = sym
    for sym, _ in EXTRAS:
        symbols[sym] = sym
    os.makedirs(INTRADAY_DIR, exist_ok=True)
    index = {}
    print("Intraday")
    for key, sym in symbols.items():
        out = {}
        for name, interval, rng in INTRADAY:
            rows = yahoo_intraday(sym, interval, rng)
            time.sleep(0.2)
            if len(rows) >= 20:
                out[name] = encode_intraday(rows)
        if not out:
            print(f"  {key}: none")
            continue
        with open(os.path.join(INTRADAY_DIR, key + ".json"), "w", encoding="utf-8") as f:
            json.dump(out, f, separators=(",", ":"))
        index[key] = sorted(out)
        print(f"  {key}: {', '.join(f'{n} x{len(v['d'])}' for n, v in out.items())}")
    if "SPX" not in index:
        print("No intraday S&P data; leaving the old intraday index alone.", file=sys.stderr)
        return
    with open(os.path.join(INTRADAY_DIR, "index.json"), "w", encoding="utf-8") as f:
        json.dump({
            "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
            "logScale": INTRADAY_LOG_SCALE,
            "clock": "SPX",
            "keys": index,
        }, f, separators=(",", ":"))


def write_daily(out):
    """Split the daily data into a small index plus one file per series.

    The page loads only the index and the series it is showing, so the first
    view doesn't wait for every stock's history. The index keeps everything the
    page needs without the prices: names, kinds, start slots, and each company's
    latest estimated size (for sorting the stock list).
    """
    os.makedirs(DAILY_DIR, exist_ok=True)
    meta = {}
    for key, e in out["series"].items():
        m = {k: v for k, v in e.items() if k not in ("d", "k")}
        if e.get("k"):
            # latest size = last price level times the last size factor
            m["cap"] = sig(math.exp(sum(e["d"]) / LOG_SCALE) * e["k"][(len(e["d"]) - 1) // K_STEP], 4)
        meta[key] = m
        with open(os.path.join(DAILY_DIR, key + ".json"), "w", encoding="utf-8") as f:
            json.dump({k: e[k] for k in ("d", "k") if k in e}, f, separators=(",", ":"))
    for name in os.listdir(DAILY_DIR):  # series that were dropped from the lists
        if name.endswith(".json") and name != "index.json" and name[:-5] not in meta:
            os.remove(os.path.join(DAILY_DIR, name))
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({**out, "series": meta}, f, separators=(",", ":"))
    total = sum(os.path.getsize(os.path.join(DAILY_DIR, n)) for n in os.listdir(DAILY_DIR))
    print(f"Wrote {DAILY_DIR} ({len(meta)} series, {total / 1e6:.1f} MB; index {os.path.getsize(OUT) / 1e3:.0f} KB)")


def main():
    nd = n_days()
    series = {}

    def add_price_series(symbol, key, name, kind, extra=None):
        d = yahoo_daily(symbol)
        time.sleep(0.25)
        if not d or len(d["rows"]) < 30:
            print(f"  ! no data for {symbol}")
            return None
        s, adj = to_grid([(r[0], r[2]) for r in d["rows"]], 1)
        entry = {"name": name, "kind": kind, "s": s, "d": encode(adj)}
        if extra:
            entry.update(extra)
        series[key] = entry
        return d, s, adj

    print("Benchmarks")
    for sym, key, name, desc in BENCHMARKS:
        print(" ", sym)
        add_price_series(sym, key, name, "bench", {"desc": desc})

    print("S&P price level + T-bills")
    d = yahoo_daily(S_AND_P_PRICE)
    s, lvl = to_grid([(r[0], r[1]) for r in d["rows"]], 1)
    series["_GSPC"] = {"name": "S&P 500 price level", "kind": "hidden", "s": s, "d": encode(lvl)}
    d = yahoo_daily(TBILL)
    s, yld = to_grid([(r[0], r[1]) for r in d["rows"]], 1)
    cash, v = [], 100.0
    for y in yld:
        cash.append(v)
        v *= (1 + max(0.0, y or 0) / 100) ** (1 / PER_YEAR)
    series["CASH"] = {"name": "Cash (T-bills)", "kind": "bench", "s": s, "d": encode(cash),
                      "desc": "Short-term US government IOUs: roughly what a good savings account pays. Almost never goes down."}

    print("Universe (prices + share counts)")
    for sym, name, sp in UNIVERSE:
        print(" ", sym)
        got = add_price_series(sym, sym, name, "stock")
        if not got:
            continue
        d, s, adj = got
        _, close = to_grid([(r[0], r[1]) for r in d["rows"]], 1)
        latest = yahoo_latest_shares(sym)
        time.sleep(0.2)
        pts = sec_share_points(sym, d["splits"])
        units = SHARE_UNITS.get(sym)
        if units:
            pts = [(dd, v * units["mult"]) for dd, v in pts if v < units["max_raw"]]
            if latest and latest[1] < units["max_raw"]:
                latest = (latest[0], latest[1] * units["mult"])
            else:
                latest = None
        pts = drop_outliers(pts)
        sh = shares_on_grid(s, len(close), pts, latest)
        if sh:
            capl = [c * n / 1e9 for c, n in zip(close, sh)]
            # size = price * k; k only drifts (dividends, share count), so sample it sparsely
            series[sym]["k"] = [sig(capl[i] / adj[i], 4) for i in range(0, len(capl), K_STEP)]
            series[sym]["sp"] = day_index(dt.date.fromisoformat(sp)) if sp else 0
            snap = []
            for y in (2000, 2007, 2015):
                k = day_index(dt.date(y, 6, 30)) - s
                if 0 <= k < len(capl):
                    snap.append(f"{y}: {capl[k]:,.0f}B")
            print(f"     cap now ~{capl[-1]:,.0f}B  {'  '.join(snap)}  (SEC points: {len(pts)})")
        else:
            print("     no share data; excluded from size-based portfolios")

    print("Extras")
    for sym, name in EXTRAS:
        print(" ", sym)
        add_price_series(sym, sym, name, "stock")

    expected = len(BENCHMARKS) + len(UNIVERSE) + len(EXTRAS) + 2
    if "SPX" not in series or "_GSPC" not in series or len(series) < 0.9 * expected:
        print(f"Only got {len(series)} of ~{expected} series; not overwriting {OUT}.", file=sys.stderr)
        sys.exit(1)

    out = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "start": GRID_START.isoformat(),
        "days": nd,
        "perYear": PER_YEAR,
        "logScale": LOG_SCALE,
        "kStep": K_STEP,
        "series": series,
    }
    write_daily(out)


if __name__ == "__main__":
    if "--cpi-only" in sys.argv:
        fetch_cpi()
        sys.exit()
    if "--intraday-only" not in sys.argv:
        main()
        fetch_cpi()
    if "--daily-only" not in sys.argv:
        fetch_intraday()
