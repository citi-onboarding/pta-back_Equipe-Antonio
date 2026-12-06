"""Score confirmed active buyers using the verified local churn model.

The private list has one row per eligible buyer: customer_code, band (high and
medium by the weekly list size K, low for the rest), a fixed reason code, the
reason in Brazilian Portuguese for the screen, and the calculation date.
"""

import argparse
from datetime import date
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory

import joblib
import pandas as pd


TRAIN = runpy.run_path(str(Path(__file__).with_name("train.py")))
FEATURES = TRAIN["FEATURES_MODULE"]
SCORE_NAME = "churn-scores.csv"
SCORE_COLUMNS = ["customer_code", "band", "reason", "reason_text", "computed_on"]
# A list computed more than five weeks after the model's cutoff needs a retrained model.
MAX_MODEL_AGE_DAYS = 35


def decimal_text(value):
    return f"{value:.1f}".replace(".", ",")


def explain_top_reason(feature_row, contributions):
    """Return the reason code and text of the largest positive contribution that points to risk.

    A positive contribution can come from a value that is not a risk by itself, such
    as a larger spend or no overdue titles. Those fall back to the recency.
    """
    days = int(feature_row["days_since_last_order"])
    recency = ("days_without_order", f"está há {days} dias sem pedido faturado")
    reasons = {"days_since_last_order": recency}
    for window in (30, 90, 180):
        if feature_row.get(f"order_count_{window}d") == 0:
            reasons[f"order_count_{window}d"] = (
                "no_recent_order", f"nenhum pedido faturado nos últimos {window} dias",
            )
    change = feature_row.get("spend_drop_90d")
    if pd.notna(change) and change > 0:
        reasons["spend_drop_90d"] = ("spend_drop", f"comprou {change:.0%} menos nos últimos 90 dias")
    usual_spend = feature_row.get("spend_vs_usual_90d")
    if pd.notna(usual_spend) and usual_spend < 1:
        reasons["spend_vs_usual_90d"] = (
            "spend_drop", f"comprou {1 - usual_spend:.0%} menos que a média trimestral dele",
        )
    change = feature_row.get("order_count_drop_90d")
    if pd.notna(change) and change > 0:
        reasons["order_count_drop_90d"] = ("order_count_drop", f"fez {change:.0%} menos pedidos nos últimos 90 dias")
    ratio, usual = feature_row.get("gap_ratio"), feature_row.get("median_interval_days")
    if pd.notna(ratio) and ratio > 1 and pd.notna(usual):
        reasons["gap_ratio"] = (
            "gap_above_usual",
            f"está há {days} dias sem pedido; o habitual dele é um pedido a cada {int(usual)} dias",
        )
    trend = feature_row.get("interval_trend")
    if pd.notna(trend) and trend > 1:
        reasons["interval_trend"] = (
            "interval_growing",
            f"o intervalo entre os últimos pedidos ficou {decimal_text(trend)} vezes maior que o habitual",
        )
    overdue = feature_row.get("overdue_receivable_count")
    if pd.notna(overdue) and overdue > 0:
        count = int(overdue)
        oldest = feature_row.get("max_days_past_due")
        text = "tem 1 título vencido" if count == 1 else f"tem {count} títulos vencidos"
        if pd.notna(oldest):
            text += f", há {int(oldest)} dias" if count == 1 else f", o mais antigo há {int(oldest)} dias"
        for column in ("overdue_receivable_count", "overdue_ratio", "max_days_past_due", "mean_days_past_due"):
            reasons[column] = ("overdue_titles", text)
    growth = feature_row.get("max_delay_change_90d")
    if pd.notna(growth) and growth > 0:
        reasons["max_delay_change_90d"] = (
            "overdue_growing", f"o atraso nos pagamentos cresceu {int(growth)} dias",
        )
    for column, impact in sorted(contributions.items(), key=lambda item: item[1], reverse=True):
        if impact > 0 and column in reasons:
            return reasons[column]
    return recency


def eligible_buyers(customers, orders):
    if customers["status"].isna().all():
        return orders["customer_code"].unique()
    return customers.loc[customers["status"].eq("ativo"), "customer_code"]


def score_active_customers(model_artifact, orders, receivables, customers, snapshot_on, *, k, scope="global",
                           computed_on=None, excluded=()):
    buyer_orders = orders[
        orders["customer_code"].isin(eligible_buyers(customers, orders))
        & ~orders["customer_code"].isin(set(excluded))
    ]
    snapshots = FEATURES["feature_rows"](
        buyer_orders, receivables, [snapshot_on], orders_observed_through=snapshot_on, include_labels=False,
    )
    # Buyers already 90 or more days without a billed order are lost, not at risk.
    lost = snapshots["days_since_last_order"].ge(FEATURES["HORIZON"])
    already_lost = int(lost.sum())
    snapshots = snapshots.loc[~lost].reset_index(drop=True)
    if snapshots.empty:
        empty = pd.DataFrame(columns=SCORE_COLUMNS)
        empty.attrs["already_lost"] = already_lost
        return empty
    if scope == "seller":
        snapshots["seller_code"] = snapshots["customer_code"].map(TRAIN["current_sellers"](customers, scope))
    columns = model_artifact["feature_cols"]
    x = snapshots[columns]
    pipeline = model_artifact["pipeline"]
    likelihood = pipeline.predict_proba(x)[:, 1]
    names = pipeline[:-1].get_feature_names_out().tolist()
    impacts = pipeline[:-1].transform(x) * pipeline[-1].coef_[0]
    reasons = [
        explain_top_reason(row, dict(zip(names, impact, strict=True)))
        for row, impact in zip(snapshots.to_dict("records"), impacts, strict=True)
    ]
    scores = pd.DataFrame({
        "customer_code": snapshots["customer_code"],
        "band": TRAIN["list_bands"](snapshots, likelihood, k, scope).to_numpy(),
        "reason": [code for code, _ in reasons],
        "reason_text": [text for _, text in reasons],
        "computed_on": pd.Timestamp(computed_on or snapshot_on).date().isoformat(),
    }).sort_values("customer_code", ignore_index=True)
    scores.attrs["already_lost"] = already_lost
    return scores


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=FEATURES["SOURCE_DIR"])
    parser.add_argument("--output-dir", type=Path, default=FEATURES["OUTPUT_DIR"])
    parser.add_argument("--history-dir", type=Path,
                        help="Read the current clean S2-10 generation instead of the spreadsheets")
    parser.add_argument("--computed-on", type=date.fromisoformat, default=None,
                        help="Calculation date (default today); the model must be at most "
                             f"{MAX_MODEL_AGE_DAYS} days older")
    parser.add_argument("--high-list-size", type=TRAIN["positive_int"], default=TRAIN["DEFAULT_LIST_SIZE"])
    parser.add_argument("--high-list-scope", choices=TRAIN["SCOPES"], default="global")
    args = parser.parse_args(argv)
    computed_on = args.computed_on or date.today()
    try:
        source, output, history_dir = TRAIN["validate_local_paths"](
            args.source_dir, args.output_dir, args.history_dir,
        )
        # Read only a model produced locally by the training command.
        model_path = (output / TRAIN["MODEL_NAME"]).resolve()
        if not model_path.is_relative_to(FEATURES["OUTPUT_DIR"]):
            raise ValueError("The model must resolve inside analysis/data/churn")
        artifact = joblib.load(model_path)
        date_source = artifact.get("billing_date_source", TRAIN["ORDER_DATE"])
        cutoff = artifact["observed_through"]
        if not 0 <= (computed_on - cutoff).days <= MAX_MODEL_AGE_DAYS:
            raise ValueError("The calculation date must be within the model age limit after its cutoff")
        loaded, titles, customers, fingerprint = TRAIN["load_inputs"](source, history_dir, date_source)
        if artifact["version"] != TRAIN["VERSION"] or artifact["source_fingerprint"] != fingerprint:
            raise ValueError("The score source does not match the verified model")
        orders = TRAIN["billing_history"](loaded, titles, date_source)
        excluded = set()
        if history_dir is not None:
            excluded = FEATURES["pending_customers"](loaded, orders, titles, pd.Timestamp(cutoff))
        scores = score_active_customers(
            artifact, orders, titles, customers, cutoff, k=args.high_list_size, scope=args.high_list_scope,
            computed_on=computed_on, excluded=excluded,
        )
        if scores["customer_code"].duplicated().any():
            raise ValueError("Duplicate customer score")
        with TemporaryDirectory(dir=output) as staging:
            staged = Path(staging) / SCORE_NAME
            scores.to_csv(staged, index=False, encoding="utf-8", lineterminator="\n")
            staged.replace(output / SCORE_NAME)
    except Exception as exc:
        # Input exceptions may contain raw source values.
        print(f"Churn scoring failed ({type(exc).__name__}). Check inputs and the local model.", file=sys.stderr)
        return 1
    print(
        f"Private scores written for {len(scores)} confirmed active buyers; "
        f"{scores.attrs['already_lost']} active customers already lost were left out."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
