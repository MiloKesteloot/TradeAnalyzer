"""Checks the parts of research.py where a silent mistake would mislead. No internet needed.

  python3 scripts/test_research.py
"""
import datetime as dt
import io
import json
import os
import tempfile
import unittest
import urllib.error
import urllib.parse
from unittest import mock

import research as r

TODAY = dt.date(2026, 12, 23)


def flow(start, end, val, filed="2026-01-01"):
    return {"start": start, "end": end, "val": val, "filed": filed}


def thesis(**extra):
    return {"id": "test", "ticker": "TEST", "drug": "TST-101", "condition": "Test disease", "names": ["TST-101"],
            "trial": "NCT0", "stage": None, "decision_date": None, "note": "", "wrong_if": [], "outcome": None,
            "value_if_approved": {"low": 1800, "mid": 2000, "high": 2200}, "other_value": 0, **extra}


QUOTE = "The drug reduced attacks by 40% compared with placebo over six months."


def collected(**extra):
    return {"collected": "2026-12-23", "failed": [],
            "money": {"cash": 100e6, "debt": 0, "as_of": "2026-09-30", "shares": 70e6, "cash_flow_12m": -30e6},
            "price": {"price": 10.0, "traded": 5e6, "date": "2026-12-22"},
            "trial": {"phases": ["PHASE2"], "status": "RECRUITING", "why_stopped": "", "measured": "2027-06", "started": "2026-01"},
            "papers": [{"id": "p1", "origin": "independent", "source": "J", "date": "2026-06-01", "title": "T",
                        "url": "https://example.com", "text": "Background. " + QUOTE}],
            "announcements": [], **extra}


CLAIMS = {"p1": [{"claim": "TST-101 cut attacks by 40%.", "quotes": [QUOTE], "kind": "randomized_trial", "direction": "for"}]}


def gemini(answer, finish="STOP", thoughts=0):
    """A faked Gemini reply, as urlopen returns it."""
    parts = [{"text": "Thinking it over {", "thought": True}, {"text": json.dumps(answer)}]
    d = {"candidates": [{"content": {"parts": parts}, "finishReason": finish}],
         "usageMetadata": {"promptTokenCount": 1000, "candidatesTokenCount": 100, "thoughtsTokenCount": thoughts}}
    reply = mock.MagicMock()
    reply.__enter__.return_value.read.return_value = json.dumps(d).encode()
    return reply


def http_error(code, body=""):
    return urllib.error.HTTPError(r.API, code, "error", {}, io.BytesIO(body.encode()))


class Finances(unittest.TestCase):
    def test_last_12_months_uses_real_beam_filings(self):
        rows = [flow("2025-01-01", "2025-06-30", -180334000), flow("2025-01-01", "2025-09-30", -261813000),
                flow("2025-01-01", "2025-12-31", -345102000), flow("2026-01-01", "2026-03-31", -128513000),
                flow("2026-01-01", "2026-06-30", -194609000)]
        facts = {"facts": {"us-gaap": {"X": {"units": {"USD": rows}}}}}
        self.assertEqual(r.last_12_months(facts, "X"), (-345102000 - 194609000 + 180334000, "2026-06-30"))

    def test_retired_tag_is_not_mixed_in(self):
        facts = {"facts": {"us-gaap": {
            "Old": {"units": {"USD": [{"end": "2021-09-30", "val": 321, "filed": "2021-11-01"}]}},
            "New": {"units": {"USD": [{"end": "2026-06-30", "val": 933, "filed": "2026-08-04"}]}}}}}
        self.assertEqual(r.balance(facts, ["Old", "New"], "2026-06-30"), 933)
        self.assertEqual(r.balance(facts, ["Old"], "2026-06-30"), 0)


class Quotes(unittest.TestCase):
    def check(self, **change):
        return r.problem({**CLAIMS["p1"][0], **change}, "Background. " + QUOTE, ["TST-101"])

    def test_real_quote_passes(self):
        self.assertIsNone(self.check())
        self.assertIsNone(self.check(quotes=[QUOTE.replace(" by ", "\n  by ")]))

    def test_answers_saved_with_one_quote_still_work(self):
        self.assertIsNone(r.problem({**CLAIMS["p1"][0], "quotes": None, "quote": QUOTE}, QUOTE, ["TST-101"]))

    def test_made_up_quote_is_rejected(self):
        self.assertIn("not in the source", self.check(quotes=[QUOTE.replace("40%", "90%")]))
        self.assertIn("not in the source", self.check(quotes=[QUOTE, "A second passage that is not there."]))

    def test_a_number_can_come_from_a_second_quote(self):
        text = "A Phase 3 study of TST-101 in adults.\nPeople enrolled or planned: 1200"
        claim = {"claim": "A Phase 3 trial of TST-101 is enrolling 1200 people.", "kind": "statement", "direction": "unclear",
                 "quotes": ["A Phase 3 study of TST-101 in adults."]}
        self.assertIn("number", r.problem(claim, text, ["TST-101"]))
        self.assertIsNone(r.problem({**claim, "quotes": claim["quotes"] + ["People enrolled or planned: 1200"]}, text, ["TST-101"]))
        self.assertIn("1 to 3", r.problem({**claim, "quotes": ["A Phase 3 study of TST-101 in adults."] * 4}, text))
        short = {**claim, "claim": "The TST-101 study stopped.", "quotes": ["A Phase 3 study of TST-101 in adults.", "Status: stopped"]}
        self.assertIsNone(r.problem(short, text + "\nStatus: stopped", ["TST-101"]))
        self.assertIn("too short", r.problem({**short, "quotes": ["Status: stopped"]}, text + "\nStatus: stopped"))

    def test_number_missing_from_quote_is_rejected(self):
        self.assertIn("number", self.check(claim="It cut attacks by 45%."))

    def test_only_paragraphs_about_the_drug_are_kept(self):
        text = "Other drug.\nTST-101 worked.\nIt was safe.\nOther news."
        self.assertEqual(r.about(text, ["tst-101"]), "TST-101 worked.\nIt was safe.")
        self.assertIn("worked", r.about("TST\u2011101 worked.", ["TST-101"]))  # press releases use odd hyphens


class Math(unittest.TestCase):
    def test_example_from_the_design(self):
        self.assertAlmostEqual(r.priced_in(700e6, 100e6, 0, 0, 2000e6), 0.30)
        self.assertAlmostEqual(r.estimate("phase2")[1], 0.29 * 0.58 * 0.91)
        self.assertAlmostEqual(r.estimate("filed")[1], 0.91)

    def ev(self, origin, doc, direction="for", kind="randomized_trial"):
        return {"origin": origin, "doc": doc, "direction": direction, "kind": kind}

    def test_company_counts_once_and_half(self):
        many = [self.ev("company", f"d{i}") for i in range(10)]
        self.assertAlmostEqual(r.shift(many), 0.2)
        self.assertAlmostEqual(r.shift([self.ev("company", "d", "against")]), -0.4)

    def test_evidence_is_capped(self):
        self.assertEqual(r.shift([self.ev("independent", f"d{i}") for i in range(9)]), r.RULES["max_shift"])

    def test_verdict_needs_every_value_to_agree(self):
        self.assertEqual(r.verdict(0.5, [0.39, 0.3, 0.2]), "gloomy")
        self.assertEqual(r.verdict(0.5, [0.45, 0.3, 0.2]), "close")
        self.assertEqual(r.verdict(0.2, [0.5, 0.4, 0.31]), "hopeful")


class Reports(unittest.TestCase):
    def build(self, t=None, got=None, claims=CLAIMS):
        return r.build(t or thesis(), got or collected(), claims, TODAY)

    def test_normal(self):
        out = self.build()
        self.assertAlmostEqual(out["assumed"][1], 0.30)
        self.assertGreater(out["ours"], out["history"])
        self.assertEqual(out["verdict"], "close")

    def test_other_outcomes(self):
        self.assertEqual(self.build(claims={})["verdict"], "evidence")
        self.assertEqual(self.build(thesis(other_value=None))["verdict"], "values")
        self.assertEqual(self.build(got=collected(price=None))["verdict"], "data")
        broke = collected()
        broke["money"]["cash_flow_12m"] = -300e6
        self.assertEqual(self.build(got=broke)["verdict"], "failed")
        stopped = collected()
        stopped["trial"].update(status="TERMINATED")
        self.assertEqual(self.build(got=stopped)["verdict"], "failed")

    def test_made_up_evidence_changes_nothing(self):
        fake = {"p1": [{**CLAIMS["p1"][0], "quotes": ["This drug is certain to be approved next year."]}]}
        out = self.build(claims=fake)
        self.assertEqual((out["ours"], out["rejected"], out["evidence"]), (out["history"], 1, []))

    def test_evidence_from_before_the_stage_began_is_already_in_the_starting_rate(self):
        early = collected()
        early["papers"][0]["date"] = "2025-11-30"                       # before the trial started in 2026-01
        out = self.build(got=early)
        self.assertEqual((out["ours"], out["before_stage"], out["verdict"]), (out["history"], 1, "evidence"))
        self.assertEqual(len(out["evidence"]), 1)                       # still shown, just not counted
        self.assertFalse(out["evidence"][0]["counted"])
        self.assertEqual(out["since_from"], "the trial's start date in the registry")

    def test_stage_start_from_theses_wins_and_fda_review_needs_one(self):
        out = self.build(thesis(stage="filed", stage_since="2026-07-01"))
        self.assertFalse(out["evidence"][0]["counted"])                 # the paper (2026-06-01) is older
        out = self.build(thesis(stage="filed", stage_since="2026-06-01"))
        self.assertTrue(out["evidence"][0]["counted"])                  # same day counts
        out = self.build(thesis(stage="filed", decision_date="2027-03-10"))
        self.assertEqual((out["since"], out["verdict"]), (None, "evidence"))   # FDA review: no registry date to fall back on
        self.assertFalse(r.stage_start(thesis(), "phase2", {"started": ""})[0])

    def test_year_only_dates_count_only_in_a_later_year(self):
        old = collected()
        old["papers"][0]["date"] = "2026"
        self.assertFalse(self.build(got=old)["evidence"][0]["counted"])  # 2026 could be before 2026-01
        old["papers"][0]["date"] = "2027"
        self.assertTrue(self.build(got=old)["evidence"][0]["counted"])

    def test_partner_papers_count_as_the_company(self):
        got = collected()
        got["papers"][0]["affiliations"] = "Regeneron Pharmaceuticals, Tarrytown, NY"
        self.assertEqual(self.build(got=got)["evidence"][0]["origin"], "independent")
        out = self.build(thesis(partners=["Regeneron"]), got)
        self.assertEqual(out["evidence"][0]["origin"], "company")
        self.assertAlmostEqual(out["shift"], r.RULES["step"]["randomized_trial"] * r.RULES["company_good_news"])
        got["papers"][0]["affiliations"] = "Harvard Medical School"
        self.assertEqual(self.build(thesis(partners=["Regeneron"]), got)["evidence"][0]["origin"], "independent")

    def test_paper_search_and_details(self):
        xml = """<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>9</PMID><Article><Journal><Title>NEJM</Title>
          <JournalIssue><PubDate><Year>2026</Year></PubDate></JournalIssue></Journal><ArticleTitle>T</ArticleTitle>
          <Abstract><AbstractText>Results.</AbstractText></Abstract><AuthorList><Author><AffiliationInfo>
          <Affiliation>Intellia Therapeutics, Cambridge</Affiliation></AffiliationInfo></Author></AuthorList></Article>
          </MedlineCitation><PubmedData><History><PubMedPubDate PubStatus="pubmed"><Year>2026</Year><Month>6</Month>
          <Day>13</Day></PubMedPubDate></History></PubmedData></PubmedArticle></PubmedArticleSet>"""
        with mock.patch.object(r, "get_text", return_value=xml), \
                mock.patch.object(r.fb, "get_json", return_value={"esearchresult": {"idlist": ["9"]}}) as search:
            found = r.papers(["nex-z"], ["Intellia Therapeutics", "Regeneron"])
        self.assertIn('AND ("Intellia Therapeutics"[Affiliation] OR "Regeneron"[Affiliation])',
                      urllib.parse.unquote_plus(search.call_args_list[0][0][0]))
        self.assertEqual((found[0]["date"], found[0]["affiliations"]), ("2026-06-13", "Intellia Therapeutics, Cambridge"))

    def test_combined_phase_counts_as_the_earlier_one(self):
        self.assertEqual(r.stage_of(thesis(), {"phases": ["PHASE1", "PHASE2"]}), "phase1")
        self.assertEqual(r.stage_of(thesis(stage="filed"), {"phases": ["PHASE3"]}), "filed")


class Log(unittest.TestCase):
    def test_only_predictions_made_before_the_result_count(self):
        t = thesis(outcome={"date": "2027-07-01", "stage": "phase2", "passed": True})
        row = {"id": "test", "stage": "phase2", "stage_history": 0.29}
        log = [{**row, "date": "2027-06-01", "stage_ours": 0.4}, {**row, "date": "2027-07-01", "stage_ours": 0.99}]
        self.assertAlmostEqual(r.track_record([t], log)["ours"], 0.36)

    def test_whole_run_with_saved_answers(self):
        """collect -> read -> report, with the internet replaced."""
        got = collected()
        with tempfile.TemporaryDirectory() as d, mock.patch.object(r, "DIR", d), mock.patch.object(r, "spent", 0.0), \
                mock.patch.object(r.fb, "sec_ciks", return_value={"TEST": 1}), \
                mock.patch.object(r.fb, "get_json", return_value={}), \
                mock.patch.object(r, "finances", return_value=got["money"]), \
                mock.patch.object(r, "price", side_effect=OSError("offline")), \
                mock.patch.object(r, "trial", return_value=got["trial"]), \
                mock.patch.object(r, "papers", return_value=got["papers"]), \
                mock.patch.object(r, "announcements", return_value=[]), \
                mock.patch.object(r.urllib.request, "urlopen", return_value=gemini({"claims": CLAIMS["p1"]})) as web, \
                mock.patch.dict(os.environ, {"SEC_CONTACT": "a@b.c", "GEMINI_API_KEY": "k"}), \
                mock.patch("builtins.print"):
            r.save("theses.json", [thesis()])
            r.save("collected/test.json", {"price": got["price"]})
            r.collect(); r.read(); r.read(); r.report(); r.report()
            out = r.load("report.json")["reports"][0]
            self.assertEqual(web.call_count, 1)             # a document is only paid for once
            self.assertEqual(web.call_args[0][0].get_header("X-goog-api-key"), "k")
            self.assertEqual(out["stale"], ["price"])       # the old price is kept, and flagged
            self.assertEqual(len(out["evidence"]), 1)
            self.assertEqual(out["evidence"][0]["model"], r.MODEL)
            self.assertEqual(len(r.read_log()), 1)          # one log line per day


class Gemini(unittest.TestCase):
    def setUp(self):
        patches = [mock.patch.object(r, "use_format", 0), mock.patch.object(r.time, "sleep"),
                   mock.patch.object(r, "MODEL", "gemini-3.8-flash")]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def ask(self, *replies):
        with mock.patch.object(r.urllib.request, "urlopen", side_effect=list(replies)) as web:
            return r.ask("Read this.", "k", r.SCHEMA), web

    def test_thinking_is_skipped_but_paid_for(self):
        (answer, cost), web = self.ask(gemini({"claims": []}, thoughts=500))
        self.assertEqual(answer, {"claims": []})
        self.assertAlmostEqual(cost, (1000 * 1.5 + 600 * 7.5) / 1e6)
        body = json.loads(web.call_args[0][0].data)
        self.assertEqual(body["generationConfig"]["responseJsonSchema"], r.SCHEMA)
        self.assertIn("gemini-3.8-flash:generateContent", web.call_args[0][0].full_url)

    def test_cut_off_answer_is_not_used(self):
        (answer, cost), _ = self.ask(gemini({"claims": []}, finish="MAX_TOKENS"))
        self.assertIsNone(answer)
        self.assertGreater(cost, 0)

    def test_busy_api_is_retried_after_waiting(self):
        (answer, _), web = self.ask(http_error(429, '{"retryDelay": "30s"}'), http_error(503), gemini({"claims": []}))
        self.assertEqual((answer, web.call_count), ({"claims": []}, 3))
        self.assertEqual([c[0][0] for c in r.time.sleep.call_args_list], [30, 15])

    def test_gives_up_after_the_last_wait(self):
        with self.assertRaises(r.Refused):
            self.ask(*[http_error(429) for _ in range(len(r.WAITS) + 1)])

    def test_a_timeout_is_tried_once_more(self):
        (answer, _), web = self.ask(TimeoutError(), gemini({"claims": []}))
        self.assertEqual((answer, web.call_count), ({"claims": []}, 2))
        with self.assertRaises(TimeoutError):
            self.ask(TimeoutError(), TimeoutError())

    def test_a_daily_quota_stops_the_run_without_waiting(self):
        daily = ('{"error": {"message": "Quota exceeded ... Please retry in 19h49m3.03s.", "details": '
                 '[{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}, {"retryDelay": "71343s"}]}}')
        with self.assertRaises(r.OutOfQuota):
            self.ask(http_error(429, daily))
        r.time.sleep.assert_not_called()
        def over_quota(*a, **k):
            raise http_error(429, daily)
        jobs = [(r.json_store("x.json"), f"d{i}", "Read this.", r.SCHEMA, "claims") for i in range(3)]
        with tempfile.TemporaryDirectory() as d, mock.patch.object(r, "DIR", d), mock.patch("builtins.print") as said, \
                mock.patch.object(r.urllib.request, "urlopen", side_effect=over_quota) as web:
            r.ask_each(jobs, "k")
        self.assertEqual(web.call_count, 1)                                 # doesn't keep knocking
        self.assertIn("resets in about 19h49m", said.call_args[0][0])

    def test_other_json_format_is_tried_if_the_first_is_rejected(self):
        (answer, _), web = self.ask(http_error(400, 'Invalid JSON payload received. Unknown name "responseJsonSchema"'),
                                    gemini({"claims": []}))
        self.assertIn("responseFormat", json.loads(web.call_args[0][0].data)["generationConfig"])
        self.assertEqual(r.use_format, 1)

    def test_budget_stops_reading(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(r, "DIR", d), mock.patch.object(r, "spent", 0.0), \
                mock.patch.object(r, "BUDGET", 0.01), mock.patch("builtins.print"), \
                mock.patch.object(r.urllib.request, "urlopen", side_effect=lambda *a, **k: gemini({"claims": []}, thoughts=1000)):
            store = r.json_store("claims/x.json")
            r.ask_each([(store, f"d{i}", "Read this.", r.SCHEMA, "claims") for i in range(3)], "k")
            self.assertEqual(list(r.load("claims/x.json")), ["d0", "d1"])   # stops once $0.01 is spent


PAPER = ("A total of 80 patients underwent randomization. The monthly attack rate was 0.26 in the lonvo-z group and "
         "2.10 in the placebo group (relative difference, -87%; P<0.001). No serious adverse events were reported in the "
         "lonvo-z group. (HAELO ClinicalTrials.gov number, NCT06634420.)")
RELEASE = ("Intellia announced that lonvoguran ziclumeran (lonvo-z, NTLA-2002) reduced monthly attacks by 87% versus placebo, "
           "with a mean rate of 0.26 attacks per month. The FDA has set a decision date of March 10, 2027.")
DRUGS = [{"id": "ntla-lonvo-z", "drug": "Lonvo-z", "names": ["lonvo-z", "NTLA-2002"]}]


def finding(event, quotes, program="lonvo-z", type="results", kind="randomized_trial", direction="for", other_names=(), trial=""):
    return {"company": "Intellia", "program": program, "other_names": list(other_names), "trial": trial, "type": type,
            "event": event, "why": "It lowers the risk of a rejection.", "kind": kind, "direction": direction,
            "quotes": list(quotes), "model": "gemini-helium"}


def row(doc, date, text, origin="company", kind_of_doc="paper", **f):
    """A checked finding as candidates() builds it."""
    f = finding(**f)
    names = [n for n in [f["program"]] + f["other_names"] if r.usable(n, text)]
    return {**f, "names": [r.name_key(n) for n in names], "name_text": names, "numbers": r.distinctive(f["quotes"], names),
            "doc_numbers": r.distinctive([text], names), "dates": r.full_dates(" ".join(f["quotes"])),
            "doc_dates": r.full_dates(text), "numbered": r.has_numbers(f["quotes"], names),
            "trials": r.trials_of(f, {"id": doc, "kind": kind_of_doc, "text": text}, f["quotes"]),
            "doc": doc, "date": date, "tickers": ["NTLA"], "origin": origin, "new": False,
            "source": "", "title": "", "url": ""}


class Discover(unittest.TestCase):
    def test_ids_come_from_the_links(self):
        self.assertEqual(r.source_id({"url": "https://pubmed.ncbi.nlm.nih.gov/43147121/"}), "pmid-43147121")
        self.assertEqual(r.source_id({"url": "https://clinicaltrials.gov/study/NCT06657222"}), "NCT06657222")
        self.assertEqual(r.source_id({"url": "https://www.sec.gov/Archives/edgar/data/1178670/000117867026000095/a.htm"}),
                         "sec-000117867026000095")

    def test_fingerprint_numbers(self):
        self.assertEqual(r.distinctive(["NTLA-2002 cut attacks 87% (95% CI) to 0.26 in 2026, phase 3."], ["NTLA-2002"]),
                         ["0.26", "87"])
        self.assertFalse(r.usable("CRISPR", "A CRISPR drug."))
        self.assertFalse(r.usable("risto-cel", "No such name here."))

    def test_differently_worded_repeats_are_one_event(self):
        paper = row("pmid-1", "2026-06-13", PAPER, event="Lonvo-z cut monthly attacks by 87% compared with placebo.",
                    quotes=["The monthly attack rate was 0.26 in the lonvo-z group and 2.10 in the placebo group (relative difference, -87%; P<0.001)."])
        release = row("sec-1", "2026-09-08", RELEASE, program="NTLA-2002", other_names=["lonvoguran ziclumeran"],
                      event="Intellia's gene-editing treatment sharply reduced swelling episodes, averaging 0.26 a month, down 87%.",
                      quotes=["reduced monthly attacks by 87% versus placebo, with a mean rate of 0.26 attacks per month"])
        safety = row("pmid-1", "2026-06-13", PAPER, type="safety", event="No serious side effects were seen with lonvo-z.",
                     quotes=["No serious adverse events were reported in the lonvo-z group."])
        fda = row("sec-1", "2026-09-08", RELEASE, type="timeline", kind="statement", event="The FDA will decide by March 10, 2027.",
                  quotes=["The FDA has set a decision date of March 10, 2027."])
        events = r.group([paper, release, safety, fda], DRUGS)
        self.assertEqual(sorted(len(e["findings"]) for e in events), [1, 3])
        readout = next(e for e in events if len(e["findings"]) == 3)
        self.assertEqual(readout["covered"], "ntla-lonvo-z")
        g = r.grade(readout, TODAY)
        self.assertEqual((g["documents"], g["sources"]), (2, 1))          # repeated, but one source
        self.assertTrue(g["checks"]["measured"] and g["checks"]["first_hand"] and g["checks"]["named_trial"])
        self.assertFalse(g["checks"]["second_source"])

    def test_names_link_programs_and_different_trials_stay_apart(self):
        text = "Ristoglogene autogetemcel (risto-cel, BEAM-101) in the BEACON trial."
        a = row("pmid-2", "2026-04-01", text, program="risto-cel", other_names=["BEAM-101"], trial="BEACON",
                event="Risto-cel removed pain crises.", quotes=["Ristoglogene autogetemcel (risto-cel, BEAM-101) in the BEACON trial."])
        b = row("NCT07373639", "2026-01-28", "A follow-up study of BEAM-101.", kind_of_doc="trial", program="BEAM-101",
                type="trial_status", kind="statement", direction="unclear", event="A follow-up study of BEAM-101 is enrolling.",
                quotes=["A follow-up study of BEAM-101."])
        c = row("NCT05456880", "2026-03-01", "BEACON: risto-cel results.", kind_of_doc="trial", program="risto-cel",
                event="Risto-cel results are posted.", quotes=["BEACON: risto-cel results."], trial="BEACON")
        events = r.group([a, b, c], DRUGS)
        self.assertEqual(len({e["key"] for e in events}), 1)              # one program under two names
        self.assertEqual(events[0]["aliases"], ["BEAM-101", "risto-cel"])
        self.assertEqual(sorted(len(e["findings"]) for e in events), [1, 2])  # follow-up study is its own event

    def test_names_learned_earlier_or_given_by_hand_link_programs(self):
        a = row("NCT1", "2026-04-01", "Risto-cel results.", kind_of_doc="trial", program="risto-cel",
                event="Risto-cel worked.", quotes=["Risto-cel results."])
        b = row("NCT2", "2026-04-02", "BEAM-101 results.", kind_of_doc="trial", program="BEAM-101", type="trial_status",
                event="BEAM-101 is enrolling.", quotes=["BEAM-101 results."])
        self.assertEqual(len({e["key"] for e in r.group([a, b], DRUGS)}), 2)                    # nothing links them
        events = r.group([a, b], DRUGS, [["BEAM-101", "risto-cel", "ristoglogene autogetemcel"]])
        self.assertEqual(len({e["key"] for e in events}), 1)
        self.assertEqual(events[0]["aliases"], ["BEAM-101", "risto-cel", "ristoglogene autogetemcel"])

    def test_a_decision_date_links_its_repeats_but_one_release_can_hold_separate_news(self):
        sept = "The FDA accepted the application for lonvo-z with a target action date of March 10, 2027."
        nov = ("Intellia is on track to launch lonvo-z ahead of its March 10, 2027 PDUFA date. Intellia signed a $400 million "
               "loan. Net loss was $127.5 million.")
        accepted = row("sec-9", "2026-09-08", sept, type="regulator", kind="regulator", event="The FDA accepted lonvo-z.",
                       quotes=[sept])
        due = row("sec-11", "2026-11-05", nov, type="timeline", kind="statement", event="A decision is due on March 10, 2027.",
                  quotes=["Intellia is on track to launch lonvo-z ahead of its March 10, 2027 PDUFA date."])
        loan = row("sec-11", "2026-11-05", nov, program="", type="money", kind="statement", event="Intellia took a $400 million loan.",
                   quotes=["Intellia signed a $400 million loan."])
        webcast = row("sec-11", "2026-11-05", nov, type="timeline", kind="statement", event="Launch planned before March 10, 2027.",
                      quotes=["Intellia is on track to launch lonvo-z ahead of its March 10"])     # quotes a date from its own document
        loss = row("sec-11", "2026-11-05", nov, program="", type="money", kind="statement", event="Net loss was $127.5 million.",
                   quotes=["Net loss was $127.5 million."])
        events = r.group([accepted, due, loan, loss], DRUGS)
        self.assertEqual(sorted(len(e["findings"]) for e in events), [1, 1, 2])   # FDA date once; loan and loss apart
        self.assertEqual(len(r.group([due, webcast], DRUGS)), 2)                   # one document's own dates don't link

    def test_a_dated_fact_counts_as_checkable(self):
        text = "Main measurement done: 2026-02-10"
        f = row("NCT06634420", "2026-10-08", text, kind_of_doc="trial", type="timeline", kind="statement", direction="unclear",
                event="HAELO's main measurement was done on 2026-02-10.", quotes=[text])
        self.assertEqual(f["numbers"], [])                                       # not a fingerprint
        self.assertTrue(r.grade(r.group([f], DRUGS)[0], TODAY)["checks"]["measured"])

    def test_a_plan_without_numbers_is_set_aside(self):
        plan = row("sec-2", "2026-12-01", "We plan to expand into new diseases.", program="", type="program", kind="statement",
                   direction="unclear", event="Intellia plans to expand.", quotes=["We plan to expand into new diseases."])
        g = r.grade(r.group([plan], DRUGS)[0], TODAY)
        self.assertEqual((g["passes"], g["grade"]), (False, "1 of 5"))   # only "recent"

    def run_discover(self, d, items, reply, **patches):
        with open(r.fb.OUT, "w") as f:
            json.dump({"companies": [{"ticker": "NTLA", "name": "Intellia"}, {"ticker": "REGN", "name": "Regeneron"}],
                       "items": items}, f)
        with mock.patch.object(r.urllib.request, "urlopen", side_effect=reply) as web, mock.patch.object(r.dt, "date", FakeDate):
            out = r.discover()
        return out, web

    def test_whole_discovery_with_the_internet_replaced(self):
        items = [{"date": "2026-09-08", "title": "Other news (8-K)", "detail": "Filed with the SEC", "ticker": "NTLA", "kind": "filing",
                  "url": "https://www.sec.gov/Archives/edgar/data/1/000000000026000001/ntla-8k.htm"},
                 {"date": "2026-09-08", "title": "Quarterly report (10-Q)", "detail": "", "ticker": "NTLA", "kind": "filing",
                  "url": "https://www.sec.gov/Archives/edgar/data/1/000000000026000002/ntla-10q.htm"},
                 {"date": "2026-06-13", "title": "HAELO", "detail": "NEJM", "ticker": "NTLA", "kind": "paper",
                  "url": "https://pubmed.ncbi.nlm.nih.gov/5/"},
                 {"date": "2026-06-13", "title": "HAELO", "detail": "NEJM", "ticker": "REGN", "kind": "paper",
                  "url": "https://pubmed.ncbi.nlm.nih.gov/5/"},
                 {"date": "2024-01-02", "title": "Old paper", "detail": "J", "ticker": "NTLA", "kind": "paper",
                  "url": "https://pubmed.ncbi.nlm.nih.gov/6/"},
                 {"date": "2026-11-04", "title": "MAGNITUDE", "detail": "", "ticker": "NTLA", "kind": "trial",
                  "url": "https://clinicaltrials.gov/study/NCT06128629"}]
        answers = {
            b"Intellia announced": [
                finding("Lonvo-z cut attacks by 87%, to 0.26 a month.", ["reduced monthly attacks by 87% versus placebo, with a mean rate of 0.26 attacks per month"], program="NTLA-2002",
                        other_names=["lonvoguran ziclumeran"]),
                finding("Lonvo-z cut attacks by 88%.", ["reduced monthly attacks by 87% versus placebo"]),                     # number not quoted
                finding("Approval is certain.", ["Lonvo-z is certain to be approved by the FDA."])],                           # made up
            b"0.26 in the lonvo-z group": [
                finding("Lonvo-z lowered attacks to 0.26 a month against 2.10 on placebo.", ["The monthly attack rate was 0.26 in the lonvo-z group and 2.10 in the placebo group"])],
            b"MAGNITUDE trial": [
                finding("The MAGNITUDE trial of nex-z is enrolling.", ["The MAGNITUDE trial of nex-z is enrolling patients."], program="nex-z",
                        type="trial_status", kind="statement", direction="unclear")]}
        prompts = []

        def reply(req, **k):
            prompts.append(req.data)
            return gemini({"findings": next((v for key, v in answers.items() if key in req.data), [])})
        with tempfile.TemporaryDirectory() as d, mock.patch.object(r, "DIR", d), mock.patch.object(r, "spent", 0.0), \
                mock.patch.object(r.fb, "OUT", os.path.join(d, "sources.json")), \
                mock.patch.object(r, "press_releases", return_value=[("ex99.htm", RELEASE)]) as sec, \
                mock.patch.object(r, "abstracts", return_value={"5": {"text": PAPER}}) as pubmed, \
                mock.patch.object(r, "registry_text", side_effect=["The MAGNITUDE trial of nex-z is enrolling patients.",
                                                                   "The MAGNITUDE trial of nex-z is enrolling patients. Status: completed"]) as registry, \
                mock.patch.dict(os.environ, {"SEC_CONTACT": "a@b.c", "GEMINI_API_KEY": "k"}), mock.patch("builtins.print"):
            r.save("theses.json", [thesis(id="ntla-lonvo-z", names=["lonvo-z", "NTLA-2002"], drug="Lonvo-z")])
            out, web = self.run_discover(d, items, reply)
            self.assertEqual((sec.call_count, pubmed.call_count, registry.call_count, web.call_count), (1, 1, 1, 3))
            self.assertEqual(pubmed.call_args[0][0], ["5"])                                     # the old paper isn't fetched
            self.assertTrue(any(b"Intellia and Regeneron" in p for p in prompts))
            self.assertEqual(out["rejected"], {"uses a number that is not in the quotes": 1, "quote is not in the source": 1})
            lonvo = next(e for e in out["candidates"] if e["covered"])
            self.assertEqual((lonvo["documents"], lonvo["sources"], lonvo["new"]), (2, 1, True))
            self.assertEqual(lonvo["findings"][-1]["url"], "https://www.sec.gov/Archives/edgar/data/1/000000000026000001/ex99.htm")
            self.assertEqual(out["library"]["old"], 1)
            self.assertEqual(lonvo["names"], ["lonvo-z", "lonvoguran ziclumeran", "NTLA-2002"])
            db = r.connect()
            self.assertEqual([tuple(x) for x in db.execute("select name, other from name_links")],
                             [("NTLA-2002", "lonvoguran ziclumeran")])                     # kept for later runs
            db.close()
            self.assertEqual(out["library"]["read"], 3)
            self.assertEqual(len(r.load("theses.json")), 1)                                     # nothing added

            # next run: nothing new is fetched or read, and nothing is marked new
            out, web = self.run_discover(d, items, reply)
            self.assertEqual((sec.call_count, web.call_count), (1, 0))
            self.assertFalse(any(e["new"] for e in out["candidates"]))

            # the trial's registry entry was updated: fetched and read again, the old reading stops counting
            items[-1] = {**items[-1], "date": "2026-12-20"}
            out, web = self.run_discover(d, items, reply)
            self.assertEqual((registry.call_count, web.call_count), (2, 1))
            self.assertEqual(out["library"]["outdated readings"], 1)


class FakeDate(dt.date):
    @classmethod
    def today(cls):
        return cls(2026, 12, 23)

if __name__ == "__main__":
    unittest.main()
