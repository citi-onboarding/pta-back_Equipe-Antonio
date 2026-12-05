"""Score confirmed active buyers using the verified local churn model."""

import argparse
from datetime import date
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory

import joblib
import numpy as np
import pandas as pd


TRAIN = runpy.run_path(str(Path(__file__).with_name("train.py")))
FEATURES = TRAIN["FEATURES_MODULE"]
SCORE_NAME = "churn-scores.csv"
SCORE_COLUMNS = ["customerCode", "band", "mainReason", "scoredOn"]


def explain_top_reason(feature_row, contributions):
    """Describe the largest positive contribution only when its value points to risk.

    A positive contribution can come from a value that is not a risk by itself, such
    as a larger spend or no overdue titles. Those fall back to the recency.
    """
    recency = f"está há {int(feature_row['days_since_last_order'])} dias sem pedido faturado"
    reasons = {"days_since_last_order": recency}
    for window in (30, 90, 180):
        if feature_row.get(f"order_count_{window}d") == 0:
            reasons[f"order_count_{window}d"] = f"nenhum pedido faturado nos últimos {window} dias"
    for column, text in (
        ("spend_drop_90d", "comprou {:.0%} menos nos últimos 90 dias"),
        ("order_count_drop_90d", "fez {:.0%} menos pedidos nos últimos 90 dias"),
    ):
        change = feature_row.get(column)
        if pd.notna(change) and change > 0:
            reasons[column] = text.format(change)
    overdue = feature_row.get("overdue_receivable_count")
    if pd.notna(overdue) and overdue > 0:
        count = int(overdue)
        oldest = feature_row.get("max_days_past_due")
        text = "tem 1 título vencido" if count == 1 else f"tem {count} títulos vencidos"
        if pd.notna(oldest):
            text += f", há {int(oldest)} dias" if count == 1 else f", o mais antigo há {int(oldest)} dias"
        for column in ("overdue_receivable_count", "overdue_ratio", "max_days_past_due", "mean_days_past_due"):
            reasons[column] = text
    for column, impact in sorted(contributions.items(), key=lambda item: item[1], reverse=True):
        if impact > 0 and column in reasons:
            return reasons[column]
    return recency


def score_active_customers(model_artifact, orders, receivables, customers, scored_on):
    active = customers.loc[customers["status"].eq("ativo"), "customer_code"]
    buyer_orders = orders[orders["customer_code"].isin(active)]
    snapshots = FEATURES["feature_rows"](
        buyer_orders, receivables, [scored_on], orders_observed_through=scored_on, include_labels=False,
    )
    # Buyers already 90 or more days without a billed order are lost, not at risk.
    lost = snapshots["days_since_last_order"].ge(FEATURES["HORIZON"])
    already_lost = int(lost.sum())
    snapshots = snapshots.loc[~lost].reset_index(drop=True)
    if snapshots.empty:
        empty = pd.DataFrame(columns=SCORE_COLUMNS)
        empty.attrs["already_lost"] = already_lost
        return empty
    columns = model_artifact["feature_cols"]
    x = snapshots[columns]
    pipeline = model_artifact["pipeline"]
    likelihood = pipeline.predict_proba(x)[:, 1]
    impacts = pipeline[:-1].transform(x) * pipeline[-1].coef_[0]
    thresholds = model_artifact["thresholds"]
    reasons = [
        explain_top_reason(row, dict(zip(columns, impact, strict=True)))
        for row, impact in zip(snapshots.to_dict("records"), impacts, strict=True)
    ]
    bands = np.select(
        [likelihood >= thresholds["high"], likelihood >= thresholds["medium"]],
        ["high", "medium"],
        default="low",
    )
    scores = pd.DataFrame({
        "customerCode": snapshots["customer_code"],
        "band": bands,
        "mainReason": reasons,
        "scoredOn": pd.Timestamp(scored_on).date().isoformat(),
    }).sort_values("customerCode", ignore_index=True)
    scores.attrs["already_lost"] = already_lost
    return scores


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=FEATURES["SOURCE_DIR"])
    parser.add_argument("--output-dir", type=Path, default=FEATURES["OUTPUT_DIR"])
    parser.add_argument("--scored-on", type=date.fromisoformat, required=True)
    args = parser.parse_args(argv)
    try:
        source, output = TRAIN["validate_local_paths"](args.source_dir, args.output_dir)
        # Read only a model produced locally by the training command.
        model_path = (output / TRAIN["MODEL_NAME"]).resolve()
        if not model_path.is_relative_to(FEATURES["OUTPUT_DIR"]):
            raise ValueError("The model must resolve inside analysis/data/churn")
        artifact = joblib.load(model_path)
        date_source = artifact.get("billing_date_source", TRAIN["ORDER_DATE"])
        fingerprint = TRAIN["source_fingerprint"](source)
        if artifact["version"] != TRAIN["VERSION"] or artifact["source_fingerprint"] != fingerprint:
            raise ValueError("The score source does not match the verified model")
        if args.scored_on != artifact["observed_through"]:
            raise ValueError("The score date must match the verified observation cutoff")
        titles = FEATURES["load_receivables"](source)
        orders = FEATURES["load_orders"](source, receivables=titles)
        customers = FEATURES["load_customers"](source)
        orders = TRAIN["billing_history"](orders, titles, date_source)
        if fingerprint != TRAIN["source_fingerprint"](source):
            raise ValueError("Billing inputs changed during the run")
        scores = score_active_customers(artifact, orders, titles, customers, args.scored_on)
        if scores["customerCode"].duplicated().any():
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
