"""Train and evaluate the offline churn model and publish an aggregate report."""

import argparse
from contextlib import ExitStack
from datetime import date
from hashlib import file_digest
from pathlib import Path
import runpy
import shutil
import sys
from tempfile import TemporaryDirectory

import joblib
import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_recall_curve
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


FEATURES_MODULE = runpy.run_path(str(Path(__file__).with_name("build-features.py")))
MODEL_NAME = "churn-model.joblib"
# A killed run can leave this folder behind; .gitignore keeps it out of Git.
REPORT_STAGE_PREFIX = ".churn-report-"
VERSION = 2
TARGET = 0.70
ORDER_DATE = "order-date"
TITLE_ISSUE = "title-issue"
BILLING_HISTORY_GAP_COUNTS = (
    "unmatched_billing_orders", "ambiguous_billing_orders", "out_of_range_billing_orders",
    "conflicting_billed_orders", "invalid_order_lines", "unmapped_order_lines",
    "unknown_order_status_lines",
)


class NotEvaluable(ValueError):
    """Valid inputs that cannot support a complete evaluation."""


def train_churn_model(train_df, feature_cols):
    dates = pd.to_datetime(train_df["snapshot_date"])
    available = sorted(dates.unique())
    if len(available) < 2:
        raise NotEvaluable("Insufficient distinct dates for internal temporal selection.")
    selection_start = pd.Timestamp(available[min(len(available) - 1, len(available) * 4 // 5)])
    selection_span = pd.Timedelta(days=FEATURES_MODULE["HORIZON"])
    fit_rows = train_df.loc[dates + selection_span < selection_start]
    selection = train_df.loc[dates >= selection_start]
    target = "churned_in_horizon"
    if fit_rows[target].nunique() != 2 or selection[target].nunique() != 2:
        raise NotEvaluable("Both internal time slices need observed positive and negative labels.")
    if not feature_cols:
        raise NotEvaluable("The available sources did not produce any usable model features.")

    pipeline = make_pipeline(
        SimpleImputer(strategy="median", keep_empty_features=True),
        StandardScaler(),
        LogisticRegression(random_state=42, max_iter=1000),
    )
    pipeline.fit(fit_rows[feature_cols], fit_rows[target])
    selection_scores = pipeline.predict_proba(selection[feature_cols])[:, 1]
    precision, recall, candidates = precision_recall_curve(selection[target], selection_scores)
    eligible = np.flatnonzero(recall[:-1] >= TARGET)
    best = max(eligible, key=lambda index: (precision[index], candidates[index]))
    high = float(candidates[best])
    below_high = selection_scores[selection_scores < high]
    medium = float(np.median(below_high)) if len(below_high) else high / 2
    return {
        "pipeline": pipeline, "feature_cols": list(feature_cols), "version": VERSION,
        "thresholds": {"high": high, "medium": medium},
        "selection_start": selection_start.date().isoformat(),
        "fit_end": pd.to_datetime(fit_rows["snapshot_date"]).max().date().isoformat(),
        "fit_rows": len(fit_rows), "selection_rows": len(selection),
        "selection_precision": float(precision[best]), "selection_recall": float(recall[best]),
    }


def compute_early_warning_metrics(events_df, val_df, probs, baseline_flags, high_threshold, lead_days=30):
    keys = ["customer_code", "churn_event_date"]
    columns = [*keys, *(["last_billed_on"] if "last_billed_on" in events_df else [])]
    events = events_df[columns].drop_duplicates(keys).copy()
    events["churn_event_date"] = pd.to_datetime(events["churn_event_date"])
    if "last_billed_on" not in events:
        events["last_billed_on"] = events["churn_event_date"] - pd.Timedelta(
            days=FEATURES_MODULE["HORIZON"]
        )
    else:
        events["last_billed_on"] = pd.to_datetime(events["last_billed_on"])
    if len(probs) != len(val_df) or len(baseline_flags) != len(val_df):
        raise ValueError("Every warning snapshot requires a model score and a baseline flag")
    snapshots = val_df[["customer_code", "snapshot_date"]].copy()
    snapshots["snapshot_date"] = pd.to_datetime(snapshots["snapshot_date"])
    snapshots["model"] = np.asarray(probs) >= high_threshold
    snapshots["baseline"] = np.asarray(baseline_flags, dtype=bool)
    checked = events.merge(snapshots, on="customer_code", how="left")
    # Only warnings from the inactivity spell that led to the event count.
    within_spell = (
        checked["snapshot_date"].ge(checked["last_billed_on"])
        & checked["snapshot_date"].lt(checked["churn_event_date"])
    )
    lead = checked["churn_event_date"] - checked["snapshot_date"]
    timely = within_spell & lead.ge(pd.Timedelta(days=lead_days))
    counts = {
        "model": len(checked.loc[timely & checked["model"].eq(True), keys].drop_duplicates()),
        "baseline_early": len(checked.loc[timely & checked["baseline"].eq(True), keys].drop_duplicates()),
        "baseline_window": len(checked.loc[within_spell & checked["baseline"].eq(True), keys].drop_duplicates()),
    }
    total = len(events)
    model_hits = counts["model"]
    return {
        "events": total, "hits": counts,
        "model_early_recall": model_hits / total if total else None,
        "baseline_at_30d_lead": counts["baseline_early"] / total if total else None,
        "baseline_window_recall": counts["baseline_window"] / total if total else None,
        "meets_target_70pct": model_hits * 100 >= 70 * total if total else None,
    }


def flagged_customer_metrics(rows, flags):
    """Customers flagged at least once, how many churned after an alert, and the lead."""
    flagged = rows.loc[np.asarray(flags, dtype=bool)]
    customers = flagged["customer_code"].nunique()
    correct = flagged.loc[flagged["churn_event_date"].notna()]
    hits = correct["customer_code"].nunique()
    # Lead of a correct alert: from the first alert of that spell to the event.
    first_alert = correct.groupby(["customer_code", "churn_event_date"])["snapshot_date"].min().reset_index()
    leads = (first_alert["churn_event_date"] - first_alert["snapshot_date"]).dt.days
    return {
        "flagged": customers, "alerts": len(flagged), "hits": hits,
        "precision": hits / customers if customers else None,
        "median_lead_days": float(leads.median()) if len(leads) else None,
    }


def compare_alert_volume(events_df, val_df, probs, high_threshold, observed, strict_days=60):
    """Compare flagged customers, alerts, per-customer precision, and lead for the model and the rule.

    Alerts count only on snapshots with fewer than 90 days since the last order (a
    customer at 90 days is already lost). Precision counts only snapshots whose
    90-day outcome is observed. The paired rule flags as many customers as the
    high band: the threshold whose customer count is closest. On a tie the lower
    threshold wins: it warns earlier, which favors the rule.
    """
    horizon = FEATURES_MODULE["HORIZON"]
    observed = pd.Timestamp(observed)
    if len(probs) != len(val_df):
        raise ValueError("Every warning snapshot requires a model score")
    rows = val_df[["customer_code", "snapshot_date", "days_since_last_order"]].copy()
    rows["snapshot_date"] = pd.to_datetime(rows["snapshot_date"])
    rows["model"] = np.asarray(probs) >= high_threshold
    precision_through = observed - pd.Timedelta(days=horizon)
    rows = rows.loc[
        rows["days_since_last_order"].lt(horizon) & rows["snapshot_date"].le(precision_through)
    ].copy()
    # The spell of a snapshot starts at its last order; the event, if any, ends it.
    rows["last_billed_on"] = rows["snapshot_date"] - pd.to_timedelta(
        rows["days_since_last_order"].astype("int64"), unit="D",
    )
    events = events_df[["customer_code", "churn_event_date"]].copy()
    events["churn_event_date"] = pd.to_datetime(events["churn_event_date"])
    events["last_billed_on"] = (
        pd.to_datetime(events_df["last_billed_on"]) if "last_billed_on" in events_df
        else events["churn_event_date"] - pd.Timedelta(days=horizon)
    )
    rows = rows.merge(
        events.drop_duplicates(["customer_code", "last_billed_on"]),
        on=["customer_code", "last_billed_on"], how="left",
    )
    days = rows["days_since_last_order"]
    model = flagged_customer_metrics(rows, rows["model"])

    def rule_customers(threshold):
        return rows.loc[days.ge(threshold), "customer_code"].nunique()

    matched = min(
        range(horizon), key=lambda threshold: (abs(rule_customers(threshold) - model["flagged"]), threshold),
    )
    return {
        "precision_through": precision_through.date(),
        "eligible_customers": rows["customer_code"].nunique(),
        "weeks": rows["snapshot_date"].nunique(),
        "matched_threshold": matched,
        "model": model,
        "strict_rule": flagged_customer_metrics(rows, days.gt(strict_days)),
        "matched_rule": flagged_customer_metrics(rows, days.ge(matched)),
    }


def evaluate_construtoras_sensitivity(orders, customers, observed):
    """Compare 90 and 120 days of inactivity for construction buyers over the whole history.

    The workbook has no date for a segment, so the current segment is a proxy.
    Both thresholds use the same spells: those whose 120-day point is observed.
    """
    observed = pd.Timestamp(observed)
    proxy = (
        "The workbook does not record when a segment was assigned, so the current segment "
        "is used as an approximation."
    )
    construction = customers.loc[customers["segment"].eq("construtora"), "customer_code"]
    history = orders.loc[orders["customer_code"].isin(construction) & orders["order_date"].le(observed)]
    buyers = history["customer_code"].nunique()
    if not buyers:
        return f"{proxy} Non-evaluable. No construction buyer has a billed order."
    if history["order_date"].min() + pd.Timedelta(days=120) > observed:
        return f"{proxy} Non-evaluable. The history has fewer than 120 days of follow-up."
    spells = []
    for threshold in (90, 120):
        events = FEATURES_MODULE["build_churn_events"](
            history, event_start=history["order_date"].min(),
            event_end=observed - pd.Timedelta(days=120 - threshold),
            orders_observed_through=observed, inactivity_days=threshold,
        )
        spells.append((len(events), events["customer_code"].nunique()))
    (spells_90, buyers_90), (spells_120, buyers_120) = spells
    returned = spells_90 - spells_120
    return (
        f"{proxy} Construction buyers: {buyers}. Over the whole history, counting the spells "
        f"whose 120-day point falls by {observed.date().isoformat()}, {spells_90} inactivity spells "
        f"({buyers_90} buyers) reached 90 days and {spells_120} spells ({buyers_120} buyers) reached "
        f"120 days. {returned} {'spell' if returned == 1 else 'spells'} ended with a new billed order "
        "between day 91 and day 120."
    )


def percent(hits, total):
    return f"{hits}/{total} ({hits / total:.3%})" if total else "0/0 (no alerts)"


def lead_text(days):
    return "none" if days is None else f"{days:g} days"


def matched_recall_rows(metrics, total):
    alerts = metrics.get("alerts")
    if not alerts:
        return []
    label = paired_rule_label(alerts)
    counts = metrics["hits"]
    return [
        f"| {label} | At least 30 days | {counts['matched_rule_early']}/{total} | "
        f"{counts['matched_rule_early'] / total:.3%} |",
        f"| {label} | Any warning before the event | {counts['matched_rule_window']}/{total} | "
        f"{counts['matched_rule_window'] / total:.3%} |",
    ]


def paired_rule_label(alerts):
    return f"Rule with the same number of flagged customers ({alerts['matched_threshold']} days or more)"


def rule_matches_model(alerts):
    """True when the paired rule has at least the model's correct customers and lead."""
    model, rule = alerts["model"], alerts["matched_rule"]
    if model["median_lead_days"] is None or rule["median_lead_days"] is None:
        return False
    return rule["hits"] >= model["hits"] and rule["median_lead_days"] >= model["median_lead_days"]


def alert_difference(model_alerts, rule_alerts):
    if not model_alerts or model_alerts == rule_alerts:
        return f"the same number of weekly alerts ({rule_alerts:,})"
    change = abs(1 - rule_alerts / model_alerts)
    direction = "fewer" if rule_alerts < model_alerts else "more"
    return f"about {change:.0%} {direction} weekly alerts ({rule_alerts:,} against {model_alerts:,})"


def compare(first, second):
    if first is None or second is None:
        return "not comparable with"
    return "higher than" if first > second else "lower than" if first < second else "equal to"


def render_alert_volume(alerts):
    if not alerts:
        return []
    model, strict, matched = alerts["model"], alerts["strict_rule"], alerts["matched_rule"]
    threshold = alerts["matched_threshold"]
    rows = (
        ("Model, high band", model),
        ("Strict 60-day rule (more than 60 days)", strict),
        (paired_rule_label(alerts), matched),
    )
    return [
        "## Flagged customers, alerts, and precision",
        "",
        "Alerts count only on weekly held-out snapshots with fewer than 90 days since",
        "the last billed order; a customer at 90 days is already lost. Precision counts",
        f"only snapshots on or before {alerts['precision_through'].isoformat()}, whose 90-day outcome is",
        "observed. A customer counts once. A flagged customer is correct when an alert",
        "was followed by 90 days without a billed order. The lead of a correct alert",
        "runs from the first alert of that spell to the event. The paired rule uses",
        "the day threshold whose flagged-customer count is closest to the model's; on a",
        "tie, the lowest such threshold, which warns earliest and favors the rule.",
        "",
        f"Customers with an eligible snapshot: {alerts['eligible_customers']}, over "
        f"{alerts['weeks']} weekly snapshots. Alerts are customer-weeks on the list.",
        "",
        "| Method | Customers flagged | Alerts | Correct (precision) | Median lead of correct alerts |",
        "| --- | ---: | ---: | ---: | ---: |",
        *(
            f"| {label} | {values['flagged']} | {values['alerts']} | "
            f"{percent(values['hits'], values['flagged'])} | {lead_text(values['median_lead_days'])} |"
            for label, values in rows
        ),
        "",
        f"At the same number of flagged customers the model flagged {model['flagged']} customers and "
        f"the {threshold}-day rule {matched['flagged']}. Of those, {model['hits']} and {matched['hits']} "
        f"went 90 days without a billed order, so the model's precision was "
        f"{compare(model['precision'], matched['precision'])} the rule's. The median lead of the correct "
        f"alerts was {lead_text(model['median_lead_days'])} for the model and "
        f"{lead_text(matched['median_lead_days'])} for the rule. The rule reached this result with "
        f"{alert_difference(model['alerts'], matched['alerts'])}.",
        "",
    ]


def render_churn_report(metrics, sensitivity, cutoffs, split_info):
    verified = split_info["verified"]
    title_based = split_info.get("billing_date_source") == TITLE_ISSUE
    total = metrics["events"] if metrics else 0
    alerts = metrics and metrics.get("alerts")
    check = (
        "reached" if metrics and metrics["meets_target_70pct"] is True else
        "not reached" if metrics and metrics["meets_target_70pct"] is False else "non-evaluable"
    )
    if check == "reached" and alerts and alerts["model"]["flagged"] * 10 >= alerts["eligible_customers"] * 9:
        check += (
            ", but only by flagging almost every eligible customer "
            f"({alerts['model']['flagged']} of {alerts['eligible_customers']})"
        )
    lines = [
        "# Customer churn risk model",
        "",
        "## Result",
        "",
    ]
    if alerts and rule_matches_model(alerts):
        lines.extend([
            f"At the same number of flagged customers a {alerts['matched_threshold']}-day rule matched the",
            "model on every measure; the model adds no value over that rule in this window.",
            "The hypothesis that the model beats the simple rule is not confirmed.",
            "",
        ])
    if title_based:
        lines.extend([
            "Billing dates come from eligible title issues matched by order number",
            "and customer code. Matched installments must agree on an issue date zero",
            f"to {FEATURES_MODULE['MAX_BILLING_LAG_DAYS']} days after the order date. "
            "Unmatched and ambiguous orders are",
            "excluded from this evaluation.",
        ])
    if not verified:
        lines.append("**Formal RN-18 validation and the 70% target are non-evaluable.**")
        if split_info.get("known_billing_gaps"):
            lines.append("Known gaps remain in the billed-order history.")
            lines.append("Missing orders can change which customers reach 90 days of inactivity.")
        elif title_based:
            lines.append("The completeness and observation cutoff of the billed history are unverified.")
        else:
            lines.extend([
                "The order workbook records an order date and the status in the extract.",
                "It does not establish the billing date or when the billed status became",
                "available. Any metrics below use the order date as an exploratory proxy.",
            ])
        lines.append("This run did not publish a model or scores.")
    if split_info.get("reason"):
        lines.extend(["", split_info["reason"]])
    lines.extend(["", "## Held-out early warning", ""])
    if split_info.get("train_end"):
        lines.extend([
            f"- Order coverage used: {split_info['first_order']} through {split_info['observed_through']}.",
            f"- Last allowed training snapshot: {split_info['train_end']}.",
            f"- Held-out warning and event window: {split_info['validation_start']} through "
            f"{split_info['observed_through']}.",
            "- Warning snapshots are weekly. Training labels use a 90-day horizon. The label",
            "  horizon ends strictly before final validation begins.",
            "",
        ])
    if total:
        counts = metrics["hits"]
        lines.extend([
            "An event is one observed inactivity spell reaching 90 days after a billed",
            "order. Both methods use the same event cohort, including spells with no",
            f"eligible warning snapshot. A single event moves the measured recall by "
            f"{100 / total:.1f} percentage points in this cohort.",
            "",
            "| Method | Lead time | Events detected | Recall |",
            "| --- | --- | ---: | ---: |",
            f"| Model, high band | At least 30 days | {counts['model']}/{total} | "
            f"{metrics['model_early_recall']:.3%} |",
            f"| Strict 60-day rule | At least 30 days | {counts['baseline_early']}/{total} | "
            f"{metrics['baseline_at_30d_lead']:.3%} |",
            f"| Strict 60-day rule | Any warning before the event | {counts['baseline_window']}/{total} | "
            f"{metrics['baseline_window_recall']:.3%} |",
            *matched_recall_rows(metrics, total),
            "",
            f"{'Formal' if verified else 'Exploratory'} 70% recall check: {check}. "
            "The check uses the exact event counts.",
            "Recall alone does not show that the model is better than the rule: a lower",
            "cutoff flags more customers and raises recall. The table below compares",
            "both methods at the same number of flagged customers.",
        ])
    else:
        lines.append("Non-evaluable. No usable held-out model and event counts are available "
                     "for the 60-day comparison or the 70% target.")
    lines.extend([
        "",
        "The strict 60-day rule requires more than 60 days since the last order. With",
        "whole-day dates it cannot meet a lead of 30 days for a 90-day event: it warns",
        "29 days before the event at most. The task card's example of 55% for that rule",
        "at a 30-day lead is therefore impossible with events on day 90. The",
        "shorter-lead row describes a separate operating condition.",
        "",
        *render_alert_volume(metrics and metrics.get("alerts")),
        "## Model selection",
        "",
    ])
    if cutoffs:
        model = split_info["model"]
        lines.extend([
            f"Logistic regression was fitted through {model['fit_end']} "
            f"({model['fit_rows']} snapshots). Internal selection started "
            f"{model['selection_start']} ({model['selection_rows']} snapshots).",
            "Preprocessing was fitted only on the earlier slice. The high threshold",
            "maximizes precision on the later internal snapshot slice among thresholds",
            "meeting 70% snapshot recall there. The medium threshold is the median",
            "score below the high cutoff, or half the high cutoff when no scores are lower.",
            f"Frozen cutoffs were {cutoffs['medium']:.12g} for medium and "
            f"{cutoffs['high']:.12g} for high.",
            "The model scores are uncalibrated. Internal snapshot recall is distinct",
            "from final event recall at a 30-day lead.",
        ])
    else:
        lines.append("No thresholds could be established from the earlier data.")
    lines.extend([
        "", "## Construction-company sensitivity", "",
        "The standard target remains 90 days. The sensitivity comparison uses a",
        "120-day inactivity threshold for construction companies.",
        "", sensitivity,
        "", "## Source coverage and privacy", "",
        "- Current customer status and segment are excluded from historical features.",
        "- Customer statuses Ativo and ok are equivalent. Blocked, inactive, unknown,",
        "  and conflicting records are excluded from scoring.",
        "- Active customers already lost (90 or more days without a billed order at the cutoff): "
        f"{split_info.get('already_lost', 'not computed')}",
        "  They meet the RN-18 churn definition already, so scoring leaves them out of the risk list.",
        "- Receivable features use payment dates and become unavailable after",
        f"  {split_info.get('titles_observed_through') or 'an unknown date'}, the latest issue or payment",
        "  date in the title file. Historical coverage depends on titles retained in the extract.",
        "- Order lines with unresolved buyers or inconsistent billing dates can reduce",
        "  cohort coverage. Revenue is unavailable for windows containing an order",
        "  with invalid line amounts.",
        "- Optional customer-mapping.csv, outside the delivered spreadsheets: "
        f"{'used' if split_info.get('customer_mapping_used') else 'not present'} in this run.",
        "  The mapped name-only line count below shows its effect.",
    ])
    if title_based:
        lines.extend([
            "- The ambiguous billing orders below include orders whose titles were reversed",
            "  or conflicting anywhere in the extract. Excluding them uses information that",
            "  may postdate a warning snapshot, so those exclusions are not point-in-time.",
        ])
    if cutoff := split_info.get("exploratory_cutoff"):
        lines.extend([
            "",
            f"Exploratory cutoff: {cutoff.isoformat()}. The source counts below describe",
            "the full loaded files, including orders after that cutoff.",
        ])
    for label, counts in split_info.get("sources", {}).items():
        lines.extend(["", f"### {label}", ""])
        lines.extend(f"- {key.replace('_', ' ').capitalize()}: {count}" for key, count in counts.items())
    if not verified:
        lines.extend([
            "",
            "To confirm acceptance, verify the historical billing source and the",
            "observation cutoff. Resolve missing or conflicting orders that affect",
            "held-out coverage, then rerun the validation.",
        ])
    return "\n".join(lines) + "\n"


def source_fingerprint(source):
    """Bind scoring to all inputs used to derive and evaluate the billing history."""
    names = (
        FEATURES_MODULE["ORDERS_FILE"], FEATURES_MODULE["CUSTOMERS_FILE"],
        FEATURES_MODULE["RECEIVABLES_FILE"], "customer-mapping.csv",
    )
    hashes = {}
    for filename in names:
        path = source / filename
        if not path.is_file() and filename == "customer-mapping.csv":
            continue
        with path.open("rb") as stream:
            hashes[filename] = file_digest(stream, "sha256").hexdigest()
    return hashes


def billing_history(orders, titles, billing_date_source):
    if billing_date_source == TITLE_ISSUE:
        return FEATURES_MODULE["reconcile_billing_dates"](orders, titles)
    if billing_date_source == ORDER_DATE:
        return orders
    raise ValueError("Unsupported billing date source")


def validate_local_paths(source, output):
    source, output = source.resolve(), output.resolve()
    if not source.is_relative_to(FEATURES_MODULE["SOURCE_DIR"]):
        raise ValueError("Churn sources must stay in analysis/data")
    if not output.is_relative_to(FEATURES_MODULE["OUTPUT_DIR"]):
        raise ValueError("Customer-level artifacts must stay in analysis/data/churn")
    if (output / MODEL_NAME).resolve() != output / MODEL_NAME:
        raise ValueError("The local model path must be a regular destination")
    for name in (
        FEATURES_MODULE["ORDERS_FILE"], FEATURES_MODULE["CUSTOMERS_FILE"],
        FEATURES_MODULE["RECEIVABLES_FILE"], "customer-mapping.csv",
    ):
        if not (source / name).resolve().is_relative_to(FEATURES_MODULE["SOURCE_DIR"]):
            raise ValueError("Churn input files must resolve inside analysis/data")
    return source, output


def publish_training_outputs(report, report_content, output, artifact):
    # Stage both files before replacing either. The saved model can be restored if
    # publishing the report fails after the model has been replaced.
    report.parent.mkdir(parents=True, exist_ok=True)
    with ExitStack() as stack:
        report_stage = Path(stack.enter_context(TemporaryDirectory(prefix=REPORT_STAGE_PREFIX, dir=report.parent)))
        staged_report = report_stage / report.name
        staged_report.write_text(report_content, encoding="utf-8", newline="\n")
        if artifact is None:
            staged_report.replace(report)
            return
        output.mkdir(parents=True, exist_ok=True)
        model_stage = Path(stack.enter_context(TemporaryDirectory(dir=output)))
        staged_model = model_stage / MODEL_NAME
        model = output / MODEL_NAME
        joblib.dump(artifact, staged_model)
        backup = model_stage / "previous-model"
        if model.exists():
            shutil.copy2(model, backup)
        staged_model.replace(model)
        try:
            staged_report.replace(report)
        except OSError:
            if backup.exists():
                backup.replace(model)
            else:
                model.unlink()
            raise


def evaluate(orders, titles, customers, observed, split_info):
    first = orders["order_date"].min()
    if pd.isna(first):
        raise NotEvaluable("No usable billed order with a known customer and date was available.")
    horizon = pd.Timedelta(days=FEATURES_MODULE["HORIZON"])
    # Reserve the last 30% of order coverage, with at least 90 days for warnings.
    coverage_days = (observed - first).days
    validation_length = max(horizon, pd.Timedelta(days=int(coverage_days * 0.30)))
    val_start = observed - validation_length
    train_end = val_start - horizon - pd.Timedelta(days=1)
    split_info.update({
        "first_order": first.date().isoformat(), "observed_through": observed.date().isoformat(),
        "train_end": train_end.date().isoformat(), "validation_start": val_start.date().isoformat(),
    })
    if train_end <= first:
        raise NotEvaluable("The observation window is too short for purged training and final validation.")
    training_dates = pd.date_range(first, train_end, freq="7D")
    training = FEATURES_MODULE["build_customer_snapshots"](
        orders, titles, customers, training_dates, orders_observed_through=observed,
    )
    training, _ = FEATURES_MODULE["split_train_validation"](training, train_end, val_start)
    feature_cols = [column for column in FEATURES_MODULE["FEATURES"] if training[column].notna().any()]
    model = train_churn_model(training, feature_cols)
    warnings = FEATURES_MODULE["feature_rows"](
        orders, titles, pd.date_range(val_start, observed, freq="7D"),
        orders_observed_through=observed, include_labels=False,
    )
    events = FEATURES_MODULE["build_churn_events"](
        orders, event_start=val_start, event_end=observed, orders_observed_through=observed,
    )
    probabilities = model["pipeline"].predict_proba(warnings[feature_cols])[:, 1] if len(warnings) else []
    high = model["thresholds"]["high"]
    metrics = compute_early_warning_metrics(
        events, warnings, probabilities, FEATURES_MODULE["evaluate_sixty_day_baseline"](warnings), high,
    )
    alerts = compare_alert_volume(events, warnings, probabilities, high, observed)
    matched = compute_early_warning_metrics(
        events, warnings, probabilities,
        warnings["days_since_last_order"].ge(alerts["matched_threshold"]), high,
    )
    metrics["alerts"] = alerts
    metrics["hits"]["matched_rule_early"] = matched["hits"]["baseline_early"]
    metrics["hits"]["matched_rule_window"] = matched["hits"]["baseline_window"]
    return model, metrics


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=FEATURES_MODULE["SOURCE_DIR"])
    parser.add_argument("--output-dir", type=Path, default=FEATURES_MODULE["OUTPUT_DIR"])
    parser.add_argument("--report", type=Path, default=FEATURES_MODULE["REPORT"])
    parser.add_argument("--billing-date-source", choices=(ORDER_DATE, TITLE_ISSUE), default=ORDER_DATE,
                        help="Use the order date or the issue date of eligible matching titles")
    parser.add_argument("--explore-through", type=date.fromisoformat,
                        help="End an exploratory run at a date inside the loaded billing history")
    parser.add_argument("--orders-observed-through", type=date.fromisoformat)
    parser.add_argument("--billing-dates-verified", action="store_true",
                        help="Attest the billing source, historical completeness, and observation cutoff")
    args = parser.parse_args(argv)
    if args.explore_through and (args.billing_dates_verified or args.orders_observed_through):
        parser.error("--explore-through cannot be combined with billing attestation or a verified cutoff")
    if args.billing_dates_verified and args.billing_date_source != TITLE_ISSUE:
        # The order date does not establish the billing date, and the gap checks
        # only exist for title-based billing dates.
        parser.error("--billing-dates-verified requires --billing-date-source title-issue")
    if args.billing_dates_verified and not args.orders_observed_through:
        parser.error("--billing-dates-verified requires --orders-observed-through")

    try:
        source, output = validate_local_paths(args.source_dir, args.output_dir)
        report = args.report.resolve()
        if report != FEATURES_MODULE["REPORT"]:
            raise ValueError("The report must be analysis/reports/churn-model.md")
        date_source = args.billing_date_source
        fingerprint = source_fingerprint(source)
        titles = FEATURES_MODULE["load_receivables"](source)
        orders = FEATURES_MODULE["load_orders"](source, receivables=titles)
        customers = FEATURES_MODULE["load_customers"](source)
        orders = billing_history(orders, titles, date_source)
        if fingerprint != source_fingerprint(source):
            raise ValueError("Billing inputs changed during the run")
        last_order = orders["order_date"].max()
        if args.explore_through:
            observed = pd.Timestamp(args.explore_through)
            if pd.isna(last_order) or not orders["order_date"].min() <= observed <= last_order:
                raise ValueError("The exploratory cutoff is outside the loaded billing history")
            orders = orders.loc[orders["order_date"].le(observed)].copy()
        else:
            observed = pd.Timestamp(args.orders_observed_through) if args.orders_observed_through else last_order
            if pd.notna(last_order) and observed < last_order:
                raise ValueError("The order observation cutoff precedes an input order")
        if date_source == TITLE_ISSUE and observed > pd.Timestamp(titles.attrs["observed_through"]):
            raise ValueError("The billing observation cutoff exceeds the title source cutoff")
        order_counts = orders.attrs["source_counts"]
        known_billing_gaps = date_source == TITLE_ISSUE and any(
            order_counts.get(key, 0) for key in BILLING_HISTORY_GAP_COUNTS
        )
        split = {
            "verified": args.billing_dates_verified and not known_billing_gaps,
            "billing_date_source": date_source,
            "titles_observed_through": titles.attrs["observed_through"],
            "customer_mapping_used": "customer-mapping.csv" in fingerprint,
            "known_billing_gaps": known_billing_gaps,
            "exploratory_cutoff": args.explore_through,
            "sources": {
                "Orders": order_counts,
                "Receivables": titles.attrs["source_counts"],
                "Customers": customers.attrs["source_counts"],
            },
        }
        split["already_lost"] = FEATURES_MODULE["active_customers_already_lost"](orders, customers, observed)
        model = metrics = artifact = None
        sensitivity = evaluate_construtoras_sensitivity(orders, customers, observed)
        try:
            model, metrics = evaluate(orders, titles, customers, observed, split)
            split["model"] = model
            if not metrics["events"]:
                split["reason"] = "No observed 90-day churn event fell in the held-out period."
            elif split["verified"]:
                artifact = {
                    **model, "billing_date_source": date_source, "source_fingerprint": fingerprint,
                    "observed_through": observed.date(),
                }
        except NotEvaluable as exc:
            split["reason"] = str(exc)
        report_content = render_churn_report(metrics, sensitivity, model and model["thresholds"], split)
        publish_training_outputs(report, report_content, output, artifact)
    except Exception as exc:
        # Input exceptions may contain raw source values. Keep command output aggregate.
        print(f"Churn training failed ({type(exc).__name__}). Check inputs and output paths.", file=sys.stderr)
        return 1
    print("Aggregate churn report written." if artifact is None else "Aggregate report and private model written.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
