"""Acceptance tests for churn training, held-out recall, and private scoring."""

import csv
from datetime import date, timedelta
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
TRAIN = HERE / "train.py"
SCORE = HERE / "score.py"
REPORT_NAME = "churn-model.md"
MODEL_NAME = "churn-model.joblib"
SCORES_NAME = "churn-scores.csv"


class EarlyWarningTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(TRAIN.is_file(), "Held-out churn evaluation is unavailable")
        self.train = runpy.run_path(str(TRAIN))

    def test_repeat_warnings_count_once_and_missing_or_late_snapshots_are_misses(self):
        import pandas as pd

        event_date = pd.Timestamp("2026-08-01")
        last = event_date - pd.Timedelta(days=90)
        events = pd.DataFrame({
            "customer_code": ["C0001", "C0002", "C0003"],
            "last_billed_on": [last] * 3,
            "churn_event_date": [event_date] * 3,
        })
        rows = pd.DataFrame({
            "customer_code": ["C0001", "C0001", "C0001", "C0002"],
            "snapshot_date": [event_date - pd.Timedelta(days=lead) for lead in (35, 30, 29, 29)],
            "days_since_last_order": [55, 60, 61, 61],
        })
        features = runpy.run_path(str(HERE / "build-features.py"))
        strict = features["evaluate_sixty_day_baseline"](rows)
        self.assertEqual(strict.tolist(), [False, False, True, True])
        warned = self.train["early_warnings"](events, rows, [True] * 4)
        self.assertEqual(warned["warned_30"].tolist(), [True, False, False])
        self.assertEqual(warned["lead_days"].tolist()[:2], [35.0, 29.0])
        self.assertTrue(pd.isna(warned["lead_days"].iloc[2]))
        self.assertFalse(self.train["early_warnings"](events, rows, strict)["warned_30"].any())

    def test_warnings_from_an_earlier_spell_do_not_count(self):
        import pandas as pd

        event_date = pd.Timestamp("2026-08-01")
        events = pd.DataFrame({
            "customer_code": ["C0001"], "last_billed_on": [event_date - pd.Timedelta(days=90)],
            "churn_event_date": [event_date],
        })
        rows = pd.DataFrame({
            "customer_code": ["C0001"], "snapshot_date": [event_date - pd.Timedelta(days=100)],
            "days_since_last_order": [20],
        })
        warned = self.train["early_warnings"](events, rows, [True])
        self.assertFalse(warned["warned_30"].iloc[0])

    def test_below_seventy_percent_fails_without_rounding(self):
        check = self.train["recall_check"]
        self.assertEqual(check(699, 1000), {"recall": 0.699, "meets_target_70pct": False})
        self.assertEqual(check(7, 10)["meets_target_70pct"], True)
        self.assertEqual(check(0, 0), {"recall": None, "meets_target_70pct": None})

    def test_observed_event_cohort_is_bounded_without_using_warning_snapshots(self):
        import pandas as pd

        events = runpy.run_path(str(HERE / "build-features.py"))["build_churn_events"]
        event_date = date(2026, 8, 1)
        last_purchase = event_date - timedelta(days=90)
        orders = pd.DataFrame({
            "customer_code": ["C0001", "C0002", "C0003"],
            "order_id": ["101", "102", "103"],
            "order_date": pd.to_datetime([
                last_purchase - timedelta(days=1), last_purchase, last_purchase + timedelta(days=2),
            ]),
            "revenue_cents": [100, 200, 300],
        })
        selected = events(
            orders, event_start=event_date, event_end=event_date + timedelta(days=1),
            orders_observed_through=event_date + timedelta(days=1),
        )
        self.assertEqual(selected["customer_code"].tolist(), ["C0002"])
        self.assertEqual(selected["churn_event_date"].dt.date.tolist(), [event_date])

    def test_weekly_list_takes_the_k_highest_scores_with_ties_by_customer_code(self):
        import pandas as pd

        rows = pd.DataFrame({
            "snapshot_date": pd.to_datetime(["2026-05-04"] * 5 + ["2026-05-11"] * 2),
            "customer_code": ["C0005", "C0004", "C0003", "C0002", "C0001", "C0001", "C0002"],
            "seller_code": ["S1", "S1", "S2", "S2", "S1", "S1", "S2"],
        })
        scores = [0.9, 0.5, 0.5, 0.1, 0.5, 0.2, 0.3]
        bands = self.train["list_bands"](rows, scores, k=2)
        self.assertEqual(bands.tolist(), ["high", "medium", "medium", "low", "high", "high", "high"])
        by_seller = self.train["list_bands"](rows, scores, k=1, scope="seller")
        self.assertEqual(
            by_seller.tolist(), ["high", "low", "high", "medium", "medium", "high", "high"],
        )

    def test_seller_lists_require_the_current_seller(self):
        import pandas as pd

        rows = pd.DataFrame({
            "snapshot_date": pd.to_datetime(["2026-05-04"]), "customer_code": ["C0001"],
            "seller_code": [None],
        })
        with self.assertRaises(ValueError):
            self.train["list_bands"](rows, [0.5], k=1, scope="seller")

    def test_margin_fixed_before_the_run_decides_win_tie_or_loss(self):
        def windows(pairs):
            return {
                "windows": [
                    {"methods": {"model": {"warned_30": model}, "rule": {"warned_30": rule}}}
                    for model, rule in pairs
                ],
                "total": {
                    "model": {"warned_30": sum(model for model, _ in pairs)},
                    "rule": {"warned_30": sum(rule for _, rule in pairs)},
                },
            }

        verdict = self.train["margin_verdict"]
        self.assertEqual(verdict(windows([(2, 1), (2, 1), (2, 1), (1, 1)])), "win")
        self.assertEqual(verdict(windows([(2, 1), (2, 1), (1, 1), (1, 1)])), "tie")
        # Three more in total, but the model loses in three of four windows.
        self.assertEqual(verdict(windows([(9, 3), (1, 2), (1, 2), (1, 2)])), "tie")
        self.assertEqual(verdict(windows([(1, 2), (1, 2), (1, 2), (1, 1)])), "loss")

    def test_rolling_windows_purge_the_label_horizon_and_count_each_event_once(self):
        import pandas as pd

        history = runpy.run_path(str(HERE / "synthetic-history.py"))["generate_history"](11)
        result = self.train["evaluate_windows"](
            history["orders"], history["titles"], history["observed_through"], k=10,
        )
        windows = result["windows"]
        self.assertTrue(4 <= len(windows) <= 6)
        for window in windows:
            cutoff = pd.Timestamp(window["cutoff"])
            self.assertLess(pd.Timestamp(window["train_end"]) + pd.Timedelta(days=90), cutoff)
        events = result["events"]
        self.assertFalse(events.duplicated(["customer_code", "churn_event_date"]).any())
        self.assertEqual(result["total"]["events"], len(events))
        self.assertLessEqual(result["total"]["events"], sum(window["events"] for window in windows))
        weeks = result["weeks"]
        self.assertTrue(weeks["days_since_last_order"].lt(90).all())
        per_week = weeks.groupby("snapshot_date")
        self.assertTrue(per_week["model_band"].apply(lambda bands: bands.eq("high").sum()).le(10).all())
        self.assertTrue(per_week["rule_band"].apply(lambda bands: bands.eq("high").sum()).le(10).all())

    def test_orders_after_a_window_cutoff_do_not_change_its_model(self):
        history = runpy.run_path(str(HERE / "synthetic-history.py"))["generate_history"](11)
        orders, titles, observed = history["orders"], history["titles"], history["observed_through"]
        first = self.train["evaluate_windows"](orders, titles, observed, k=10)
        cutoff = first["windows"][0]["cutoff"]
        future = orders["order_date"].ge(cutoff)
        changed = orders.assign(revenue_cents=orders["revenue_cents"].mask(future, 10**9))
        second = self.train["evaluate_windows"](changed, titles, observed, k=10)
        self.assertEqual(
            first["windows"][0]["model"]["pipeline"][-1].coef_.tolist(),
            second["windows"][0]["model"]["pipeline"][-1].coef_.tolist(),
        )

    def test_excluded_customers_leave_training_lists_and_events(self):
        history = runpy.run_path(str(HERE / "synthetic-history.py"))["generate_history"](11)
        excluded = set(history["profiles"]["customer_code"].iloc[:40])
        result = self.train["evaluate_windows"](
            history["orders"], history["titles"], history["observed_through"], k=10, excluded=excluded,
        )
        self.assertFalse(result["weeks"]["customer_code"].isin(excluded).any())
        self.assertFalse(result["events"]["customer_code"].isin(excluded).any())

    def test_missing_rhythm_is_imputed_with_an_indicator(self):
        import pandas as pd

        rows = pd.DataFrame({
            "snapshot_date": pd.to_datetime(["2025-01-06", "2025-01-13"] * 4),
            "days_since_last_order": [5, 60, 10, 70, 5, 80, 15, 65],
            "gap_ratio": [0.5, None, 1.0, 7.0, None, 8.0, 1.5, None],
            "churned_in_horizon": [0, 1, 0, 1, 0, 1, 0, 1],
        })
        model = self.train["train_churn_model"](rows, ["days_since_last_order", "gap_ratio"])
        names = model["pipeline"][:-1].get_feature_names_out().tolist()
        self.assertIn("missingindicator_gap_ratio", names)
        scores = model["pipeline"].predict_proba(rows[["days_since_last_order", "gap_ratio"]])[:, 1]
        self.assertEqual(len(scores), len(rows))

    def report(self, verdict_pairs, **split):
        import pandas as pd

        def method(warned, lead, correct, flagged, alerts):
            return {
                "warned_30": warned, "median_lead_days": lead, "correct": correct,
                "flagged": flagged, "alerts_per_week": alerts,
            }

        windows = [
            {
                "cutoff": pd.Timestamp(f"2026-0{index + 1}-01"), "train_end": pd.Timestamp("2025-10-01"),
                "train_rows": 1000, "train_positive": 100, "events": 4, "weeks": 13,
                "methods": {
                    "model": method(model, 60.0, 8, 40, 10.0),
                    "rule": method(rule, 40.0, 6, 40, 10.0),
                    "strict60": method(0, 25.0, 9, 30, 2.3),
                },
            }
            for index, (model, rule) in enumerate(verdict_pairs)
        ]
        result = {
            "k": 10, "scope": "global", "windows": windows,
            "total": {
                "events": 9,
                "model": method(sum(m for m, _ in verdict_pairs), 61.0, 20, 100, 10.0),
                "rule": method(sum(r for _, r in verdict_pairs), 41.0, 15, 100, 10.0),
                "strict60": method(0, 25.0, 30, 90, 2.3),
            },
        }
        info = {"verified": False, "billing_date_source": "title-issue", **split}
        return self.train["render_churn_report"](result, "Sensitivity.", info)

    def test_report_states_the_provisional_k_and_the_result_against_the_margin(self):
        report = " ".join(self.report([(2, 1), (2, 1), (2, 1), (1, 1)]).split())
        self.assertIn("K = 10 customers per week", report)
        self.assertIn("provisional", report)
        self.assertIn("The model beats the days rule", report)
        self.assertRegex(report, r"\| Model, top K \| 7 \|")
        self.assertRegex(report, r"\| Days without order, top K \| 4 \|")
        tie = " ".join(self.report([(2, 1), (1, 1), (1, 1), (1, 1)]).split())
        self.assertIn("tie", tie)
        self.assertIn("the S3-02 list uses the days rule", tie)

    def test_report_counts_gated_and_already_lost_customers_apart(self):
        report = self.report(
            [(1, 1)] * 4, gated_customers=19, already_lost=7, excluded_reason="pending S2-10 history",
        )
        self.assertRegex(report, r"Customers left out of the evaluation \(pending S2-10 history\): 19")
        self.assertIn("already lost", report)

    def test_construction_sensitivity_uses_the_current_segment_over_the_whole_history(self):
        import pandas as pd

        start = pd.Timestamp("2025-01-01")
        orders = pd.DataFrame(
            [
                ("C0001", "1", start, 100), ("C0001", "2", start + pd.Timedelta(days=100), 100),
                ("C0002", "3", start, 100), ("C0002", "4", start + pd.Timedelta(days=300), 100),
                ("C0003", "5", start, 100),
            ],
            columns=["customer_code", "order_id", "order_date", "revenue_cents"],
        )
        customers = pd.DataFrame({
            "customer_code": ["C0001", "C0002", "C0003"],
            "segment": ["construtora", "construtora", "revenda"],
            "status": ["ativo"] * 3,
        })
        text = self.train["evaluate_construtoras_sensitivity"](
            orders, customers, start + pd.Timedelta(days=400),
        )
        self.assertIn("current segment is used as an approximation", text)
        self.assertIn("Construction buyers: 2.", text)
        self.assertIn("3 inactivity spells (2 buyers) reached 90 days", text)
        self.assertIn("2 spells (2 buyers) reached 120 days", text)
        self.assertIn("1 spell ended with a new billed order between day 91 and day 120", text)

    def test_construction_sensitivity_without_segments_is_not_evaluable(self):
        import pandas as pd

        customers = pd.DataFrame({"customer_code": ["C0001"], "segment": [None], "status": [None]})
        orders = pd.DataFrame(
            [("C0001", "1", pd.Timestamp("2025-01-01"), 100)],
            columns=["customer_code", "order_id", "order_date", "revenue_cents"],
        )
        text = self.train["evaluate_construtoras_sensitivity"](orders, customers, pd.Timestamp("2026-01-01"))
        self.assertIn("Non-evaluable", text)
        self.assertIn("segment", text)


class ChurnReasonTests(unittest.TestCase):
    def setUp(self):
        self.explain = runpy.run_path(str(SCORE))["explain_top_reason"]

    def test_reason_is_a_fixed_code_with_a_risk_fact_for_the_screen(self):
        row = {
            "days_since_last_order": 20, "spend_drop_90d": 0.60, "order_count_drop_90d": 0.5,
            "order_count_30d": 0, "overdue_receivable_count": 2, "max_days_past_due": 35,
            "median_interval_days": 7, "gap_ratio": 20 / 7, "interval_trend": 2.5,
            "spend_vs_usual_90d": 0.25, "max_delay_change_90d": 30,
        }
        cases = (
            ("spend_drop_90d", ("spend_drop", "comprou 60% menos nos últimos 90 dias")),
            ("spend_vs_usual_90d", ("spend_drop", "comprou 75% menos que a média trimestral dele")),
            ("order_count_drop_90d", ("order_count_drop", "fez 50% menos pedidos nos últimos 90 dias")),
            ("order_count_30d", ("no_recent_order", "nenhum pedido faturado nos últimos 30 dias")),
            ("overdue_receivable_count", ("overdue_titles", "tem 2 títulos vencidos, o mais antigo há 35 dias")),
            ("max_days_past_due", ("overdue_titles", "tem 2 títulos vencidos, o mais antigo há 35 dias")),
            ("max_delay_change_90d", ("overdue_growing", "o atraso nos pagamentos cresceu 30 dias")),
            ("gap_ratio", ("gap_above_usual", "está há 20 dias sem pedido; o habitual dele é um pedido a cada 7 dias")),
            ("interval_trend", ("interval_growing", "o intervalo entre os últimos pedidos ficou 2,5 vezes maior que o habitual")),
            ("days_since_last_order", ("days_without_order", "está há 20 dias sem pedido faturado")),
        )
        for column, expected in cases:
            with self.subTest(column=column):
                self.assertEqual(self.explain(row, {column: 0.9, "tenure_days": 0.1}), expected)

    def test_facts_that_do_not_point_to_risk_fall_back_to_recency(self):
        recency = ("days_without_order", "está há 20 dias sem pedido faturado")
        row = {
            "days_since_last_order": 20, "tenure_days": 400, "spend_drop_90d": -0.60,
            "order_count_drop_90d": 0.0, "order_count_30d": 3, "revenue_90d_cents": 123456,
            "average_order_value_90d_cents": 50000, "overdue_receivable_count": 0,
            "overdue_ratio": 0, "max_days_past_due": 0, "open_receivable_count": 4,
            "gap_ratio": 0.8, "interval_trend": 1.0, "spend_vs_usual_90d": 1.3,
            "max_delay_change_90d": -5, "median_interval_days": 25,
        }
        for column in (
            "spend_drop_90d", "order_count_drop_90d", "order_count_30d", "revenue_90d_cents",
            "average_order_value_90d_cents", "overdue_receivable_count", "overdue_ratio",
            "max_days_past_due", "open_receivable_count", "tenure_days", "gap_ratio",
            "interval_trend", "spend_vs_usual_90d", "max_delay_change_90d", "median_interval_days",
            "missingindicator_gap_ratio",
        ):
            with self.subTest(column=column):
                reason = self.explain(row, {column: 0.9, "days_since_last_order": -0.2})
                self.assertEqual(reason, recency)


class ChurnCommandTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        analysis = self.root / "analysis"
        self.churn = analysis / "churn"
        self.churn.mkdir(parents=True)
        for name in ("profile-orders.py", "profile-receivables.py", "match-customers.py"):
            shutil.copyfile(HERE.parent / name, analysis / name)
        for name in ("build-features.py", "train.py", "score.py"):
            if (HERE / name).is_file():
                shutil.copyfile(HERE / name, self.churn / name)
        self.source = analysis / "data"
        self.source.mkdir()
        self.output = self.source / "churn"
        self.report = analysis / "reports" / REPORT_NAME
        self.observed_through = date(2026, 11, 1)

    def command(self, script, *options):
        return subprocess.run(
            [sys.executable, "-I", str(self.churn / script.name), "--source-dir", str(self.source),
             "--output-dir", str(self.output), *options],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=120, check=False,
        )

    def train(self, *options):
        return self.command(TRAIN, "--report", str(self.report), *options)

    def score(self, *options):
        return self.command(SCORE, "--computed-on", self.observed_through.isoformat(), *options)

    def write_history(self, *, include_unmapped_order=True, lost_active_customer=False):
        fixtures = runpy.run_path(str(HERE / "test-build-features.py"))
        write_orders = fixtures["write_orders"]
        write_customers = fixtures["write_customers"]
        start = date(2022, 1, 1)
        rows = []
        for elapsed in range(0, (self.observed_through - start).days + 1, 7):
            for number in range(1, 9):
                if number > 2 and (elapsed + 35 * number) % 280 >= 168:
                    continue
                rows.append((
                    len(rows) + 1, start + timedelta(days=elapsed), f"C{number:04d}",
                    "Faturado", 1, 20 * number,
                ))
        rows.append((len(rows) + 1, start, "C0010", "Cancelado", 1, 10))
        if include_unmapped_order:
            rows.append((len(rows) + 1, start, "Synthetic Name Marker", "Faturado", 1, 10))
        write_orders(self.source, rows)
        write_customers(self.source, [
            ("C0001", "Construtora", " Ativo "),
            ("C0001", "Construtora", "Ativo"),
            ("C0002", "Varejo", "ativo"),
            ("C0003", "Construtora", "ok"),
            ("C0004", "Varejo", "Inativo"),
            ("C0009", "Varejo", "Ativo"),
            ("C0010", "Varejo", "Ativo"),
            # C0005 last bought 99 days before the cutoff.
            *([("C0005", "Varejo", "Ativo")] if lost_active_customer else []),
        ])
        (self.source / "titulos.csv").write_text(fixtures["RECEIVABLE_HEADER"], encoding="utf-8")

    def test_missing_sources_exit_nonzero_without_publishing_outputs(self):
        for script, run in ((TRAIN, self.train), (SCORE, self.score)):
            with self.subTest(command=script.stem):
                self.assertTrue(script.is_file(), f"The {script.stem} command is unavailable")
                result = run()
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.report.exists())
                self.assertFalse((self.output / MODEL_NAME).exists())
                self.assertFalse((self.output / SCORES_NAME).exists())

    def test_invalid_input_preserves_previous_report_model_and_scores(self):
        self.assertTrue(TRAIN.is_file(), "The train command is unavailable")
        self.assertTrue(SCORE.is_file(), "The score command is unavailable")
        self.write_title_history()
        self.output.mkdir()
        self.report.parent.mkdir()
        paths = (self.report, self.output / MODEL_NAME, self.output / SCORES_NAME)
        original = {path: f"previous {path.name}\n".encode() for path in paths}
        for path, content in original.items():
            path.write_bytes(content)

        result = self.train(
            "--billing-date-source", "title-issue", "--billing-dates-verified",
            "--orders-observed-through", "2021-01-01",
        )
        self.assertNotEqual(result.returncode, 0)
        result = self.score()
        self.assertNotEqual(result.returncode, 0)
        for path, content in original.items():
            self.assertEqual(path.read_bytes(), content)
        self.assertEqual(set(self.output.iterdir()), set(paths[1:]))

    def test_repeated_verified_runs_produce_the_same_private_scores_and_aggregate_report(self):
        self.assertTrue(TRAIN.is_file(), "The train command is unavailable")
        self.assertTrue(SCORE.is_file(), "The score command is unavailable")
        self.write_title_history()
        train_options = (
            "--billing-date-source", "title-issue", "--billing-dates-verified",
            "--orders-observed-through", self.observed_through.isoformat(),
        )
        score_file = self.output / SCORES_NAME
        outputs = []
        for _ in range(2):
            trained = self.train(*train_options)
            self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)
            scored = self.score()
            self.assertEqual(scored.returncode, 0, scored.stdout + scored.stderr)
            outputs.append(score_file.read_bytes())
        self.assertEqual(outputs[0], outputs[1])

        with score_file.open(encoding="utf-8", newline="") as stream:
            reader = csv.DictReader(stream)
            self.assertEqual(
                reader.fieldnames, ["customer_code", "band", "reason", "reason_text", "computed_on"],
            )
            scores = list(reader)
        self.assertCountEqual([row["customer_code"] for row in scores], ["C0001", "C0002", "C0003"])
        for row in scores:
            self.assertIn(row["band"], {"high", "medium", "low"})
            self.assertRegex(row["reason"], r"^[a-z_]+$")
            self.assertRegex(row["reason_text"], r"\b(?:pedido|compr|cliente|título|atraso|intervalo)\w*\b")
            self.assertEqual(row["computed_on"], self.observed_through.isoformat())

        report = self.report.read_text(encoding="utf-8")
        for pattern in (
            r"60[ -]day", r"70\s*%", r"120[ -]day", r"construction", r"55%",
            r"K = 10 customers per week", r"provisional", r"Days without order, top K",
            r"Model, top K", r"Window", r"counted once",
        ):
            self.assertRegex(report, re.compile(pattern, re.IGNORECASE))
        self.assertNotRegex(report, r"(?i)\bexceeded\b")
        self.assertNotIn("Synthetic Name Marker", report)
        self.assertNotRegex(report, r"\bC\d{4}\b|\b\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}\b")

    def verified_title_run(self, *options):
        self.write_title_history()
        trained = self.train(
            "--billing-date-source", "title-issue", "--billing-dates-verified",
            "--orders-observed-through", self.observed_through.isoformat(), *options,
        )
        self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)

    def test_list_size_sets_high_and_medium_bands(self):
        self.verified_title_run()
        scored = self.score("--high-list-size", "1")
        self.assertEqual(scored.returncode, 0, scored.stdout + scored.stderr)
        with (self.output / SCORES_NAME).open(encoding="utf-8", newline="") as stream:
            bands = sorted(row["band"] for row in csv.DictReader(stream))
        self.assertEqual(bands, ["high", "low", "medium"])

    def test_calculation_date_is_separate_from_the_model_cutoff_within_an_age_limit(self):
        self.verified_title_run()
        later = self.observed_through + timedelta(days=35)
        accepted = self.command(SCORE, "--computed-on", later.isoformat())
        self.assertEqual(accepted.returncode, 0, accepted.stdout + accepted.stderr)
        with (self.output / SCORES_NAME).open(encoding="utf-8", newline="") as stream:
            self.assertEqual({row["computed_on"] for row in csv.DictReader(stream)}, {later.isoformat()})
        previous = (self.output / SCORES_NAME).read_bytes()
        for computed_on in (self.observed_through - timedelta(days=1), later + timedelta(days=1)):
            with self.subTest(computed_on=computed_on):
                refused = self.command(SCORE, "--computed-on", computed_on.isoformat())
                self.assertNotEqual(refused.returncode, 0)
                self.assertEqual((self.output / SCORES_NAME).read_bytes(), previous)

    def test_clean_history_generation_runs_without_the_spreadsheets_and_counts_gated_customers(self):
        from types import SimpleNamespace

        fixtures = runpy.run_path(str(HERE / "test-build-features.py"))
        history = self.source / "history"
        fixtures["HistoryGenerationTests"].write_generation(SimpleNamespace(history=history))
        trained = self.train("--history-dir", str(history))
        self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)
        report = self.report.read_text(encoding="utf-8")
        self.assertRegex(report, r"Customers left out of the evaluation \(pending S2-10 history\): \d+")
        self.assertIn("Pending order lines", report)
        self.assertRegex(report, r"(?i)non-evaluable")
        self.assertNotRegex(report, r"\bC\d{4}\b|Synthetic [AB]")
        self.assertFalse((self.output / MODEL_NAME).exists())

    def test_history_generation_must_stay_in_the_private_folder(self):
        outside = self.root / "history"
        outside.mkdir()
        trained = self.train("--history-dir", str(outside))
        self.assertEqual(trained.returncode, 1)
        self.assertFalse(self.report.exists())

    def test_order_date_mode_rejects_the_billing_attestation(self):
        self.write_history()
        trained = self.train(
            "--billing-dates-verified", "--orders-observed-through", self.observed_through.isoformat(),
        )
        self.assertEqual(trained.returncode, 2)
        self.assertIn("--billing-dates-verified requires --billing-date-source title-issue", trained.stderr)
        self.assertFalse(self.report.exists())
        self.assertFalse((self.output / MODEL_NAME).exists())
        self.assertFalse((self.output / SCORES_NAME).exists())

    def test_title_billing_mode_reports_missing_dates_without_falling_back(self):
        self.write_history()
        result = self.train("--billing-date-source", "title-issue")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = self.report.read_text(encoding="utf-8")
        self.assertRegex(report, r"(?i)non-evaluable")
        self.assertIn("Reconciled billing orders: 0", report)
        self.assertFalse((self.output / MODEL_NAME).exists())
        self.assertFalse((self.output / SCORES_NAME).exists())

    def write_title_history(self, *, omit_first_order=False, lost_active_customer=False):
        self.write_history(include_unmapped_order=False, lost_active_customer=lost_active_customer)
        features = runpy.run_path(str(HERE / "build-features.py"))
        orders = features["load_orders"](self.source)
        if omit_first_order:
            orders = orders.iloc[1:]
        titles = self.source / features["RECEIVABLES_FILE"]
        reader = features["TITLE_DIAGNOSIS"]
        with titles.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, delimiter=";")
            writer.writerow(reader["HEADER"])
            for number, order in enumerate(orders.itertuples(index=False), 1):
                issued = order.order_date.date() + timedelta(days=1)
                writer.writerow((
                    number, order.customer_code, order.order_id, "1/1", "20,00",
                    issued.isoformat(), (issued + timedelta(days=30)).isoformat(), "", "Em aberto",
                ))
        return titles

    def test_title_based_scoring_uses_the_verified_title_file_and_keeps_scores_on_change(self):
        titles = self.write_title_history()
        trained = self.train(
            "--billing-date-source", "title-issue", "--billing-dates-verified",
            "--orders-observed-through", self.observed_through.isoformat(),
        )
        self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)
        scored = self.score()
        self.assertEqual(scored.returncode, 0, scored.stdout + scored.stderr)
        scores = self.output / SCORES_NAME
        previous = scores.read_bytes()
        with scores.open(encoding="utf-8", newline="") as stream:
            self.assertCountEqual(
                [row["customer_code"] for row in csv.DictReader(stream)],
                ["C0001", "C0002", "C0003"],
            )

        with titles.open("a", encoding="utf-8") as stream:
            stream.write("\n")
        self.assertNotEqual(self.score().returncode, 0)
        self.assertEqual(scores.read_bytes(), previous)

    def test_active_customers_already_lost_are_counted_and_left_out_of_scores(self):
        self.write_title_history(lost_active_customer=True)
        trained = self.train(
            "--billing-date-source", "title-issue", "--billing-dates-verified",
            "--orders-observed-through", self.observed_through.isoformat(),
        )
        self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)
        self.assertRegex(
            self.report.read_text(encoding="utf-8"),
            r"Active customers already lost \(90 or more days without a billed order at the cutoff\): 1\n",
        )
        scored = self.score()
        self.assertEqual(scored.returncode, 0, scored.stdout + scored.stderr)
        self.assertIn("1 active customers already lost were left out", scored.stdout)
        with (self.output / SCORES_NAME).open(encoding="utf-8", newline="") as stream:
            self.assertCountEqual(
                [row["customer_code"] for row in csv.DictReader(stream)], ["C0001", "C0002", "C0003"],
            )

    def test_attestation_cannot_publish_scores_when_a_billed_order_is_unmatched(self):
        self.write_title_history(omit_first_order=True)
        trained = self.train(
            "--billing-date-source", "title-issue", "--billing-dates-verified",
            "--orders-observed-through", self.observed_through.isoformat(),
        )
        self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)
        report = self.report.read_text(encoding="utf-8")
        self.assertIn("Known gaps remain in the billed-order history.", report)
        self.assertIn("Unmatched billing orders: 1", report)
        self.assertRegex(report, r"(?i)non-evaluable")
        self.assertFalse((self.output / MODEL_NAME).exists())
        self.assertFalse((self.output / SCORES_NAME).exists())

    def test_earlier_exploratory_cutoff_uses_that_date_and_withholds_publication(self):
        self.write_title_history()
        cutoff = (self.observed_through - timedelta(days=4)).isoformat()
        trained = self.train("--billing-date-source", "title-issue", "--explore-through", cutoff)
        self.assertEqual(trained.returncode, 0, trained.stdout + trained.stderr)
        report = self.report.read_text(encoding="utf-8")
        self.assertRegex(report, rf"Held-out warning and event window: .* through {cutoff}\.")
        self.assertIn("Exploratory 70% recall check", report)
        self.assertFalse((self.output / MODEL_NAME).exists())
        self.assertFalse((self.output / SCORES_NAME).exists())

    def test_exploratory_cutoff_cannot_be_combined_with_attestation(self):
        cutoff = self.observed_through.isoformat()
        for other in (("--billing-dates-verified",), ("--orders-observed-through", cutoff)):
            with self.subTest(other=other):
                trained = self.train("--explore-through", cutoff, *other)
                self.assertNotEqual(trained.returncode, 0)
                self.assertIn("--explore-through cannot be combined", trained.stderr)
                self.assertFalse(self.report.exists())

    def test_unverified_billing_does_not_publish_a_model_or_scores(self):
        self.assertTrue(TRAIN.is_file(), "The train command is unavailable")
        self.write_history()
        result = self.train("--orders-observed-through", self.observed_through.isoformat())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(self.report.read_text(encoding="utf-8"), r"(?i)non-evaluable")
        self.assertFalse((self.output / MODEL_NAME).exists())
        self.assertFalse((self.output / SCORES_NAME).exists())

    def test_cli_rejects_destinations_outside_the_private_paths(self):
        self.write_history()
        self.output.mkdir()
        previous = self.output / MODEL_NAME
        previous.write_bytes(b"previous model")
        outside = self.root / "unprotected"
        attempts = (
            self.train("--report", str(previous)),
            self.train("--output-dir", str(outside)),
            self.score("--output-dir", str(outside)),
        )
        self.assertTrue(all(attempt.returncode == 1 for attempt in attempts))
        self.assertEqual(previous.read_bytes(), b"previous model")
        self.assertFalse(outside.exists())
        self.assertFalse(self.report.exists())

    def test_sensitive_paths_are_ignored_by_git(self):
        root = HERE.parents[1]
        inside_git = subprocess.run(
            ["git", "rev-parse", "--is-inside-work-tree"], cwd=root,
            capture_output=True, text=True, check=False,
        )
        if inside_git.returncode:
            self.skipTest("The source tree is not a Git checkout")
        paths = [f"analysis/data/churn/{name}" for name in (MODEL_NAME, SCORES_NAME)]
        stage_prefix = runpy.run_path(str(TRAIN))["REPORT_STAGE_PREFIX"]
        paths.append(f"analysis/reports/{stage_prefix}x/{REPORT_NAME}")
        for path in paths:
            with self.subTest(path=path):
                ignored = subprocess.run(
                    ["git", "check-ignore", "-q", "--no-index", path], cwd=root, check=False,
                )
                self.assertEqual(ignored.returncode, 0, f"{path} must be ignored")


if __name__ == "__main__":
    unittest.main()
