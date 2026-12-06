"""Synthetic churn history: determinism, format, and the S3-01 acceptance on five seeds.

The acceptance criteria below were fixed before the first run, together with the
generator parameters in synthetic-history.py:

- at the same weekly list size K, the model warns more lost customers at least 30
  days ahead (per inactivity spell) than the days-without-order rule in at least
  four of the five seeds;
- it warns the gradual-decline customers earlier than the rule;
- it does not flag construction companies in a normal pause more than the rule;
- in the negative control, a generator without any decline signal, the model does
  not meet the winning criterion.
"""

from pathlib import Path
import runpy
import unittest


HERE = Path(__file__).resolve().parent
GENERATOR = HERE / "synthetic-history.py"
SEEDS = (11, 23, 37, 41, 53)
K = 10


def load(name):
    return runpy.run_path(str(HERE / name))


class SyntheticHistoryTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(GENERATOR.is_file(), "The synthetic history generator is unavailable")
        self.generator = load("synthetic-history.py")
        self.features = load("build-features.py")

    def test_same_seed_gives_the_same_history_and_another_seed_does_not(self):
        import pandas as pd

        first = self.generator["generate_history"](SEEDS[0])
        again = self.generator["generate_history"](SEEDS[0])
        other = self.generator["generate_history"](SEEDS[1])
        for name in ("orders", "titles", "customers", "profiles"):
            with self.subTest(frame=name):
                pd.testing.assert_frame_equal(first[name], again[name])
        self.assertFalse(first["orders"].equals(other["orders"]))

    def test_history_uses_the_pipeline_columns_and_no_personal_fields(self):
        history = self.generator["generate_history"](SEEDS[0])
        orders, titles, customers = history["orders"], history["titles"], history["customers"]
        self.assertEqual(list(orders.columns), self.features["ORDER_COLUMNS"])
        self.assertEqual(list(titles.columns), self.features["TITLE_COLUMNS"])
        self.assertEqual(list(customers.columns), ["customer_code", "segment", "status", "seller_code"])
        self.assertTrue(orders["customer_code"].str.fullmatch(r"SYN-\d{4}").all())
        self.assertTrue(customers["seller_code"].str.fullmatch(r"SYN-S\d{2}").all())
        self.assertEqual(customers["customer_code"].nunique(), 200)
        span = (orders["order_date"].max() - orders["order_date"].min()).days
        self.assertGreaterEqual(span, 700)
        self.assertEqual(titles.attrs["observed_through"], history["observed_through"])
        self.assertIsNotNone(titles.attrs["observed_from"])
        self.assertFalse(titles["paid_on"].gt(history["observed_through"]).any())

    def test_every_customer_has_a_known_profile_and_truth(self):
        history = self.generator["generate_history"](SEEDS[0])
        profiles = history["profiles"]
        self.assertEqual(
            set(profiles["profile"]),
            {"stable", "decline", "abrupt", "seasonal", "returner", "new"},
        )
        stopped = profiles["profile"].isin(["decline", "abrupt"])
        self.assertTrue(profiles.loc[stopped, "stopped_on"].notna().all())
        self.assertTrue(profiles.loc[~stopped, "stopped_on"].isna().all())
        seasonal = profiles.loc[profiles["profile"].eq("seasonal"), "customer_code"]
        customers = history["customers"].set_index("customer_code")
        self.assertTrue(customers.loc[seasonal, "segment"].eq("construtora").all())

    def test_construction_pauses_stay_below_ninety_days_and_returners_pass_it(self):
        history = self.generator["generate_history"](SEEDS[0])
        orders, profiles = history["orders"], history["profiles"].set_index("customer_code")
        gaps = (
            orders.sort_values("order_date").groupby("customer_code")["order_date"]
            .apply(lambda days: days.diff().dt.days.max())
        )
        seasonal = profiles.index[profiles["profile"].eq("seasonal")]
        returners = profiles.index[profiles["profile"].eq("returner")]
        self.assertTrue(gaps.loc[seasonal].between(60, 89).all())
        self.assertTrue(gaps.loc[returners].ge(90).all())


class SyntheticAcceptanceTests(unittest.TestCase):
    """R5: the model against the days rule with the same weekly K, on five seeds."""

    @classmethod
    def setUpClass(cls):
        generator = load("synthetic-history.py")
        train = load("train.py")
        cls.runs = {}
        for signal in (True, False):
            for seed in SEEDS:
                history = generator["generate_history"](seed, decline_signal=signal)
                result = train["evaluate_windows"](
                    history["orders"], history["titles"], history["observed_through"], k=K,
                )
                cls.runs[signal, seed] = (history, result)

    def totals(self, signal):
        return [
            (result["total"]["model"]["warned_30"], result["total"]["rule"]["warned_30"])
            for (run_signal, _), (_, result) in self.runs.items() if run_signal is signal
        ]

    def test_model_warns_more_lost_customers_than_the_rule_in_four_of_five_seeds(self):
        wins = sum(model > rule for model, rule in self.totals(True))
        self.assertGreaterEqual(wins, 4, self.totals(True))

    def test_model_warns_gradual_decline_earlier_than_the_rule(self):
        import pandas as pd

        events = []
        for (signal, _), (history, result) in self.runs.items():
            if signal:
                decline = history["profiles"].loc[
                    history["profiles"]["profile"].eq("decline"), "customer_code"
                ]
                events.append(result["events"].loc[result["events"]["customer_code"].isin(decline)])
        events = pd.concat(events)
        self.assertGreater(events["model_warned_30"].sum(), events["rule_warned_30"].sum())
        model_lead = events["model_lead_days"].fillna(0).median()
        rule_lead = events["rule_lead_days"].fillna(0).median()
        self.assertGreater(model_lead, rule_lead)

    def test_model_does_not_flag_construction_pauses_more_than_the_rule(self):
        flagged = {"model": 0, "rule": 0}
        for (signal, _), (history, result) in self.runs.items():
            if not signal:
                continue
            seasonal = history["profiles"].loc[
                history["profiles"]["profile"].eq("seasonal"), "customer_code"
            ]
            weeks = result["weeks"]
            pause = weeks["customer_code"].isin(seasonal) & weeks["churn_event_date"].isna()
            for method in flagged:
                flagged[method] += int((pause & weeks[f"{method}_band"].eq("high")).sum())
        self.assertLessEqual(flagged["model"], flagged["rule"], flagged)

    def test_negative_control_without_decline_signal_does_not_let_the_model_win(self):
        wins = sum(model > rule for model, rule in self.totals(False))
        self.assertLess(wins, 4, self.totals(False))


if __name__ == "__main__":
    unittest.main()
