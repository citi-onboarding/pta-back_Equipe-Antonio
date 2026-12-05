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
        events = pd.DataFrame({
            "customer_code": ["C0001", "C0001", "C0002", "C0003"],
            "churn_event_date": [event_date] * 4,
        })
        snapshots = pd.DataFrame({
            "customer_code": ["C0001", "C0001", "C0001", "C0002"],
            "snapshot_date": [event_date - pd.Timedelta(days=lead) for lead in (35, 30, 29, 29)],
            "days_since_last_order": [55, 60, 61, 61],
        })
        features = runpy.run_path(str(HERE / "build-features.py"))
        baseline = features["evaluate_sixty_day_baseline"](snapshots)
        self.assertEqual(baseline.tolist(), [False, False, True, True])
        metrics = self.train["compute_early_warning_metrics"](
            events, snapshots, [0.9] * 4, baseline, high_threshold=0.8,
        )
        self.assertAlmostEqual(metrics["model_early_recall"], 1 / 3)
        self.assertEqual(metrics["baseline_at_30d_lead"], 0)
        self.assertAlmostEqual(metrics["baseline_window_recall"], 2 / 3)
        self.assertEqual(metrics["meets_target_70pct"], False)

    def test_below_seventy_percent_fails_without_rounding(self):
        import pandas as pd

        event_date = pd.Timestamp("2026-08-01")
        events = pd.DataFrame({
            "customer_code": [f"C{index:04d}" for index in range(1000)],
            "churn_event_date": event_date,
        })
        snapshots = events[["customer_code"]].iloc[:699].assign(
            snapshot_date=event_date - pd.Timedelta(days=30),
        )
        metrics = self.train["compute_early_warning_metrics"](
            events, snapshots, [0.9] * 699, [False] * 699, high_threshold=0.8,
        )
        self.assertEqual(metrics["model_early_recall"], 0.699)
        self.assertEqual(metrics["meets_target_70pct"], False)

    def test_empty_event_cohort_is_not_evaluable(self):
        import pandas as pd

        events = pd.DataFrame(columns=["customer_code", "churn_event_date"])
        snapshots = pd.DataFrame(columns=["customer_code", "snapshot_date"])
        metrics = self.train["compute_early_warning_metrics"](
            events, snapshots, [], [], high_threshold=0.8,
        )
        self.assertIsNone(metrics["model_early_recall"])
        self.assertIsNone(metrics["baseline_at_30d_lead"])
        self.assertIsNone(metrics["meets_target_70pct"])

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

    def test_alert_volume_counts_customers_with_observed_outcomes_and_matches_the_rule(self):
        import pandas as pd

        day = pd.Timestamp
        last = day("2026-06-01")
        events = pd.DataFrame({
            "customer_code": ["C0001", "C0002", "C0004"],
            "last_billed_on": [last, last, day("2026-03-01")],
            "churn_event_date": [last + pd.Timedelta(days=90)] * 2 + [day("2026-05-30")],
        })
        # C0001 and C0002 churn after the alert; C0003 bought again (false alarm);
        # C0004 is already lost; C0005's 90-day outcome is not observed yet; the
        # model does not flag C0006, a recent buyer.
        snapshots = pd.DataFrame({
            "customer_code": ["C0001", "C0002", "C0003", "C0004", "C0005", "C0006"],
            "snapshot_date": [day("2026-07-01"), day("2026-07-31"), day("2026-07-01"),
                              day("2026-06-04"), day("2026-12-01"), day("2026-07-01")],
            "days_since_last_order": [30, 60, 30, 95, 10, 10],
        })
        result = self.train["compare_alert_volume"](
            events, snapshots, [0.9] * 5 + [0.1], high_threshold=0.8, observed=day("2026-12-31"),
        )
        self.assertEqual(result["precision_through"].isoformat(), "2026-10-02")
        self.assertEqual(result["eligible_customers"], 4)
        self.assertEqual(
            result["model"],
            {"flagged": 3, "alerts": 3, "hits": 2, "precision": 2 / 3, "median_lead_days": 45.0},
        )
        self.assertEqual(result["strict_rule"]["flagged"], 0)
        self.assertIsNone(result["strict_rule"]["precision"])
        self.assertIsNone(result["strict_rule"]["median_lead_days"])
        # 11 to 30 days flag the same three customers; the earliest-warning threshold wins.
        self.assertEqual(result["matched_threshold"], 11)
        self.assertEqual(result["matched_rule"]["flagged"], 3)
        self.assertEqual(result["matched_rule"]["hits"], 2)

    def report_with_matched_rule(self, *, rule_hits, rule_lead):
        def method(flagged, alerts, hits, lead):
            return {
                "flagged": flagged, "alerts": alerts, "hits": hits,
                "precision": hits / flagged, "median_lead_days": lead,
            }

        metrics = {
            "events": 13, "model_early_recall": 10 / 13, "baseline_at_30d_lead": 0.0,
            "baseline_window_recall": 1.0, "meets_target_70pct": True,
            "hits": {
                "model": 10, "baseline_early": 0, "baseline_window": 13,
                "matched_rule_early": 10, "matched_rule_window": 13,
            },
            "alerts": {
                "precision_through": date(2026, 7, 2), "eligible_customers": 113, "weeks": 15,
                "matched_threshold": 12,
                "model": method(112, 1407, 13, 71.0),
                "strict_rule": method(25, 59, 9, 24.0),
                "matched_rule": method(112, 820, rule_hits, rule_lead),
            },
        }
        split = {"verified": False, "billing_date_source": "title-issue"}
        return self.train["render_churn_report"](metrics, "Sensitivity.", None, split)

    def test_result_states_when_the_rule_with_the_same_flagged_customers_matches_the_model(self):
        report = self.report_with_matched_rule(rule_hits=13, rule_lead=71.0)
        result = report.split("## Held-out early warning")[0]
        self.assertIn(
            "At the same number of flagged customers a 12-day rule matched the model on every "
            "measure; the model adds no value over that rule in this window. The hypothesis that "
            "the model beats the simple rule is not confirmed.",
            " ".join(result.split()),
        )
        self.assertRegex(
            " ".join(report.split()),
            r"(?<!\*)Exploratory 70% recall check: reached, but only by flagging almost every "
            r"eligible customer \(112 of 113\)\.",
        )
        self.assertNotIn("**Exploratory 70%", report)
        self.assertRegex(
            " ".join(report.split()),
            r"about 42% fewer weekly alerts \(820 against 1,407\)",
        )
        self.assertNotRegex(report, r"(?i)alert volume")
        self.assertIn("Rule with the same number of flagged customers (12 days or more)", report)

    def test_result_omits_the_no_value_sentence_when_the_model_does_better(self):
        report = self.report_with_matched_rule(rule_hits=9, rule_lead=71.0)
        self.assertNotIn("adds no value", report)
        self.assertNotIn("not confirmed", report)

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

    def test_preprocessing_uses_earlier_training_rows_and_fixed_model_choices(self):
        import pandas as pd

        start = date(2024, 1, 1)
        rows = [
            (start + timedelta(days=100 * phase), days, label)
            for phase in range(6)
            for days, label in ((5, 0), (55, 1))
        ]
        rows.extend((start + timedelta(days=600), days, label) for days, label in ((1e5, 0), (1e6, 1)))
        training = pd.DataFrame(rows, columns=[
            "snapshot_date", "days_since_last_order", "churned_in_horizon",
        ])
        training["snapshot_date"] = pd.to_datetime(training["snapshot_date"])
        fit = self.train["train_churn_model"]
        with_holdout_signal = fit(training, ["days_since_last_order"])
        altered = training.copy()
        altered.loc[altered["days_since_last_order"] >= 1e5, "days_since_last_order"] *= 2
        with_altered_holdout = fit(altered, ["days_since_last_order"])
        earlier_inputs = pd.DataFrame({"days_since_last_order": [5, 55]})
        first = with_holdout_signal["pipeline"].predict_proba(earlier_inputs)
        second = with_altered_holdout["pipeline"].predict_proba(earlier_inputs)
        self.assertEqual(first.tolist(), second.tolist())
        self.assertGreater(first[1, 1], first[0, 1])


    def test_final_validation_orders_do_not_change_the_fitted_model_or_cutoffs(self):
        import pandas as pd

        features = self.train["FEATURES_MODULE"]
        start = date(2022, 1, 1)
        observed = pd.Timestamp("2026-11-01")
        orders = pd.DataFrame([
            (f"C{customer:04d}", f"{elapsed}-{customer}", pd.Timestamp(start + timedelta(days=elapsed)), 1000)
            for elapsed in range(0, (observed.date() - start).days + 1, 7)
            for customer in range(1, 7)
            if customer <= 2 or (elapsed + 35 * customer) % 280 < 168
        ], columns=features["ORDER_COLUMNS"])
        titles = features["frame_from_rows"](
            [], features["TITLE_COLUMNS"], ("issued_on", "due_on", "paid_on"),
        )
        customers = pd.DataFrame(columns=["customer_code", "segment", "status"])
        info = {}
        model, _ = self.train["evaluate"](orders, titles, customers, observed, info)
        future = orders["order_date"].ge(pd.Timestamp(info["validation_start"]))
        changed = orders.assign(revenue_cents=orders["revenue_cents"].mask(future, 1e9))
        repeated, _ = self.train["evaluate"](changed, titles, customers, observed, {})
        self.assertEqual(model["thresholds"], repeated["thresholds"])
        self.assertEqual(
            model["pipeline"][-1].coef_.tolist(), repeated["pipeline"][-1].coef_.tolist(),
        )

class ChurnReasonTests(unittest.TestCase):
    def setUp(self):
        self.explain = runpy.run_path(str(SCORE))["explain_top_reason"]

    def test_reason_describes_a_risk_fact_from_the_largest_positive_contribution(self):
        row = {
            "days_since_last_order": 20, "spend_drop_90d": 0.60, "order_count_drop_90d": 0.5,
            "order_count_30d": 0, "overdue_receivable_count": 2, "max_days_past_due": 35,
        }
        cases = (
            ("spend_drop_90d", "comprou 60% menos nos últimos 90 dias"),
            ("order_count_drop_90d", "fez 50% menos pedidos nos últimos 90 dias"),
            ("order_count_30d", "nenhum pedido faturado nos últimos 30 dias"),
            ("overdue_receivable_count", "tem 2 títulos vencidos, o mais antigo há 35 dias"),
            ("max_days_past_due", "tem 2 títulos vencidos, o mais antigo há 35 dias"),
            ("days_since_last_order", "está há 20 dias sem pedido faturado"),
        )
        for column, expected in cases:
            with self.subTest(column=column):
                self.assertEqual(self.explain(row, {column: 0.9, "tenure_days": 0.1}), expected)

    def test_facts_that_do_not_point_to_risk_fall_back_to_recency(self):
        recency = "está há 20 dias sem pedido faturado"
        row = {
            "days_since_last_order": 20, "tenure_days": 400, "spend_drop_90d": -0.60,
            "order_count_drop_90d": 0.0, "order_count_30d": 3, "revenue_90d_cents": 123456,
            "average_order_value_90d_cents": 50000, "overdue_receivable_count": 0,
            "overdue_ratio": 0, "max_days_past_due": 0, "open_receivable_count": 4,
        }
        for column in (
            "spend_drop_90d", "order_count_drop_90d", "order_count_30d", "revenue_90d_cents",
            "average_order_value_90d_cents", "overdue_receivable_count", "overdue_ratio",
            "max_days_past_due", "open_receivable_count", "tenure_days",
        ):
            with self.subTest(column=column):
                reason = self.explain(row, {column: 0.9, "days_since_last_order": -0.2})
                self.assertEqual(reason, recency)
                self.assertNotIn("não tem títulos vencidos", reason)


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
        return self.command(SCORE, "--scored-on", self.observed_through.isoformat(), *options)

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
            self.assertEqual(reader.fieldnames, ["customerCode", "band", "mainReason", "scoredOn"])
            scores = list(reader)
        self.assertCountEqual([row["customerCode"] for row in scores], ["C0001", "C0002", "C0003"])
        for row in scores:
            self.assertIn(row["band"], {"high", "medium", "low"})
            self.assertRegex(row["mainReason"], r"\b(?:pedido|compr|cliente|título|histórico|risco)\w*\b")
            self.assertEqual(row["scoredOn"], self.observed_through.isoformat())

        report = self.report.read_text(encoding="utf-8")
        for pattern in (
            r"60[ -]day", r"70\s*%", r"120[ -]day", r"construction", r"Customers flagged",
            r"Rule with the same number of flagged customers \(\d+ days or more\)", r"55%",
            r"Customers with an eligible snapshot: \d+", r"precision was (higher than|equal to|lower than)",
        ):
            self.assertRegex(report, re.compile(pattern, re.IGNORECASE))
        self.assertNotRegex(report, r"(?i)\bexceeded\b")
        self.assertNotIn("Synthetic Name Marker", report)
        self.assertNotRegex(report, r"\bC\d{4}\b|\b\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}\b")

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
                [row["customerCode"] for row in csv.DictReader(stream)],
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
                [row["customerCode"] for row in csv.DictReader(stream)], ["C0001", "C0002", "C0003"],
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
        self.assertIn("Exploratory 70% recall verdict", report)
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
