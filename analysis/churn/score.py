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
    recency = int(feature_row["days_since_last_order"])
    reasons = {"days_since_last_order": f"está há {recency} dias sem pedido faturado"}
    tenure = feature_row.get("tenure_days")
    if pd.notna(tenure):
        reasons["tenure_days"] = f"compra há {int(tenure)} dias"
    for window in (30, 90, 180):
        count_column = f"order_count_{window}d"
        revenue_column = f"revenue_{window}d_cents"
        if count_column in feature_row and pd.notna(feature_row[count_column]):
            count = int(feature_row[count_column])
            order_word = "pedido faturado" if count == 1 else "pedidos faturados"
            reasons[count_column] = f"teve {count} {order_word} nos últimos {window} dias"
        if revenue_column in feature_row and pd.notna(feature_row[revenue_column]):
            amount = float(feature_row[revenue_column]) / 100
            brl = f"{amount:.2f}".replace(".", ",")
            reasons[revenue_column] = f"comprou R$ {brl} nos últimos {window} dias"
    average = feature_row.get("average_order_value_90d_cents")
    if pd.notna(average):
        brl = f"{float(average) / 100:.2f}".replace(".", ",")
        reasons["average_order_value_90d_cents"] = f"teve pedidos de R$ {brl} em média nos últimos 90 dias"
    for column, verb in (("spend_drop_90d", "comprou"), ("order_count_drop_90d", "fez")):
        change = feature_row.get(column)
        if pd.notna(change):
            direction = "menos" if change > 0 else "mais"
            object_ = " pedidos" if column == "order_count_drop_90d" else ""
            reasons[column] = (
                f"{verb} {abs(change):.0%} {direction}{object_} nos últimos 90 dias"
                if change else f"manteve o {'número de pedidos' if object_ else 'valor de compras'} nos últimos 90 dias"
            )
    overdue = feature_row.get("overdue_receivable_count")
    if pd.notna(overdue):
        for column in ("overdue_receivable_count", "overdue_ratio", "max_days_past_due", "mean_days_past_due"):
            reasons[column] = (
                "acumula títulos vencidos em aberto" if overdue else "não tem títulos vencidos em aberto"
            )
    open_count = feature_row.get("open_receivable_count")
    if pd.notna(open_count):
        reasons["open_receivable_count"] = "tem títulos em aberto" if open_count else "não tem títulos em aberto"
    for column, impact in sorted(contributions.items(), key=lambda item: item[1], reverse=True):
        if impact > 0 and column in reasons and pd.notna(feature_row[column]):
            return reasons[column]
    return f"o último pedido faturado foi há {recency} dias"


def score_active_customers(model_artifact, orders, receivables, customers, scored_on):
    active = customers.loc[customers["status"].eq("ativo"), "customer_code"]
    buyer_orders = orders[orders["customer_code"].isin(active)]
    snapshots = FEATURES["feature_rows"](
        buyer_orders, receivables, [scored_on], orders_observed_through=scored_on, include_labels=False,
    )
    if snapshots.empty:
        return pd.DataFrame(columns=SCORE_COLUMNS)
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
    return pd.DataFrame({
        "customerCode": snapshots["customer_code"],
        "band": bands,
        "mainReason": reasons,
        "scoredOn": pd.Timestamp(scored_on).date().isoformat(),
    }).sort_values("customerCode", ignore_index=True)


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
        fingerprint = TRAIN["source_fingerprint"](source, date_source)
        if artifact["version"] != TRAIN["VERSION"] or artifact["source_fingerprint"] != fingerprint:
            raise ValueError("The score source does not match the verified model")
        if args.scored_on != artifact["observed_through"]:
            raise ValueError("The score date must match the verified observation cutoff")
        orders = FEATURES["load_orders"](source)
        titles = FEATURES["load_receivables"](source)
        customers = FEATURES["load_customers"](source)
        orders = TRAIN["billing_history"](orders, titles, date_source)
        if fingerprint != TRAIN["source_fingerprint"](source, date_source):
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
    print(f"Private scores written for {len(scores)} confirmed active buyers.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
