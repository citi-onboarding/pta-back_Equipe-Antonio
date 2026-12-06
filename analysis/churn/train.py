"""Train and evaluate the offline churn model and publish an aggregate report.

S3-01: the high band is the weekly list of the K highest scores, and the model is
compared with the days-without-order rule at the same K over rolling windows.
"""

import argparse
from contextlib import ExitStack
from datetime import date
from hashlib import file_digest
import json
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
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


FEATURES_MODULE = runpy.run_path(str(Path(__file__).with_name("build-features.py")))
MODEL_NAME = "churn-model.joblib"
# A killed run can leave this folder behind; .gitignore keeps it out of Git.
REPORT_STAGE_PREFIX = ".churn-report-"
VERSION = 3
TARGET = 0.70
# Example list size until the client confirms it (expected Monday, 2026-12-07).
DEFAULT_LIST_SIZE = 10
SCOPES = ("global", "seller")
WINDOW_COUNT = 6
MIN_WINDOWS = 4
LEAD_DAYS = 30
# Fixed before the real run (S3-01, R6): at least 3 more lost customers warned
# than the days rule over all windows, without losing in more than half of them.
MARGIN_EVENTS = 3
METHODS = ("model", "rule", "strict60")
ORDER_DATE = "order-date"
TITLE_ISSUE = "title-issue"
GENERATION_EXCLUSION = "pending S2-10 history"
BILLING_HISTORY_GAP_COUNTS = (
    "unmatched_billing_orders", "ambiguous_billing_orders", "out_of_range_billing_orders",
    "conflicting_billed_orders", "invalid_order_lines", "unmapped_order_lines",
    "unknown_order_status_lines", "pending_order_lines", "pending_receivable_lines", "titles_without_order",
)


class NotEvaluable(ValueError):
    """Valid inputs that cannot support a complete evaluation."""


def train_churn_model(train_df, feature_cols):
    """Fit the logistic regression on the given labeled snapshots only.

    A missing rhythm (one or two orders) is imputed with the median and flagged
    by an indicator column, so the model can tell it apart from a usual value.
    """
    if not feature_cols:
        raise NotEvaluable("The available sources did not produce any usable model features.")
    target = train_df["churned_in_horizon"]
    if target.nunique() != 2:
        raise NotEvaluable("Training needs observed positive and negative labels.")
    pipeline = make_pipeline(
        SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True),
        StandardScaler(),
        LogisticRegression(random_state=42, max_iter=1000),
    )
    pipeline.fit(train_df[feature_cols], target)
    return {
        "pipeline": pipeline, "feature_cols": list(feature_cols), "version": VERSION,
        "fit_end": pd.to_datetime(train_df["snapshot_date"]).max().date().isoformat(),
        "fit_rows": len(train_df), "fit_positive": int(target.sum()),
    }


def list_bands(rows, scores, k, scope="global"):
    """Each week, the K highest scores are high and the next K medium; ties go by customer code.

    With the seller scope, each current seller gets K customers.
    """
    if k < 1:
        raise ValueError("The list size must be at least one customer")
    if scope not in SCOPES:
        raise ValueError("Unsupported list scope")
    frame = pd.DataFrame({
        "snapshot_date": rows["snapshot_date"].to_numpy(),
        "customer_code": rows["customer_code"].to_numpy(),
        "score": np.asarray(scores, dtype=float),
        "position": np.arange(len(rows)),
    })
    groups = ["snapshot_date"]
    if scope == "seller":
        if "seller_code" not in rows or rows["seller_code"].isna().any():
            raise ValueError("Seller lists need the current seller of every customer")
        frame["seller_code"] = rows["seller_code"].to_numpy()
        groups.append("seller_code")
    frame = frame.sort_values(
        [*groups, "score", "customer_code"], ascending=[*([True] * len(groups)), False, True], kind="stable",
    )
    rank = frame.groupby(groups, sort=False).cumcount().to_numpy()
    bands = np.empty(len(frame), dtype=object)
    bands[frame["position"].to_numpy()] = np.where(rank < k, "high", np.where(rank < 2 * k, "medium", "low"))
    return pd.Series(bands, index=rows.index, dtype=object)


def early_warnings(events, rows, flags, lead_days=LEAD_DAYS):
    """Per inactivity spell: warned at least `lead_days` before the event, and the lead of the first warning.

    Only warnings inside the spell that led to the event count. A missing or late
    snapshot is a miss, and repeated warnings count once.
    """
    events = events.copy()
    events["churn_event_date"] = pd.to_datetime(events["churn_event_date"])
    if "last_billed_on" not in events:
        events["last_billed_on"] = events["churn_event_date"] - pd.Timedelta(days=FEATURES_MODULE["HORIZON"])
    events["last_billed_on"] = pd.to_datetime(events["last_billed_on"])
    if len(np.asarray(flags)) != len(rows):
        raise ValueError("Every warning snapshot requires a flag")
    flagged = rows.loc[np.asarray(flags, dtype=bool), ["customer_code", "snapshot_date"]]
    events["event_index"] = np.arange(len(events))
    checked = events.merge(flagged, on="customer_code", how="inner")
    snapshot = pd.to_datetime(checked["snapshot_date"])
    checked = checked.loc[snapshot.ge(checked["last_billed_on"]) & snapshot.lt(checked["churn_event_date"])]
    lead = (checked["churn_event_date"] - pd.to_datetime(checked["snapshot_date"])).dt.days
    first_lead = lead.groupby(checked["event_index"]).max()
    events["lead_days"] = events["event_index"].map(first_lead).astype(float)
    events["warned_30"] = events["lead_days"].ge(lead_days)
    return events.drop(columns="event_index")


def recall_check(warned, total):
    if not total:
        return {"recall": None, "meets_target_70pct": None}
    return {"recall": warned / total, "meets_target_70pct": warned * 100 >= TARGET * 100 * total}


def rolling_cutoffs(first, observed, count=WINDOW_COUNT):
    """Monthly cutoffs M: train on snapshots through M - 91 days, warn in the 90 days from M.

    The last cutoff leaves 120 days, so every event of its cohort is observed.
    """
    horizon = pd.Timedelta(days=FEATURES_MODULE["HORIZON"])
    last = (observed - horizon - pd.Timedelta(days=LEAD_DAYS)).to_period("M").to_timestamp()
    cutoffs = [last - pd.DateOffset(months=count - 1 - index) for index in range(count)]
    return [cutoff for cutoff in cutoffs if cutoff - horizon - pd.Timedelta(days=1) - first >= horizon]


def weekly_grid(first, observed):
    """Weekly snapshots anchored on the cutoff, so every window shares the same weeks."""
    return pd.date_range(end=observed, periods=(observed - first).days // 7 + 1, freq="7D")


def method_metrics(warned, weeks, band_column, observed):
    horizon = pd.Timedelta(days=FEATURES_MODULE["HORIZON"])
    flagged = weeks.loc[weeks[band_column].eq("high")]
    outcome_known = flagged.loc[(flagged["snapshot_date"] + horizon).le(observed)]
    leads = warned["lead_days"].dropna()
    week_count = weeks["snapshot_date"].nunique()
    return {
        "warned_30": int(warned["warned_30"].sum()),
        "median_lead_days": float(leads.median()) if len(leads) else None,
        "flagged": len(outcome_known),
        "correct": int(outcome_known["churn_event_date"].notna().sum()),
        "alerts_per_week": len(flagged) / week_count if week_count else 0.0,
    }


def evaluate_windows(orders, titles, observed, *, k=DEFAULT_LIST_SIZE, scope="global", sellers=None,
                     excluded=(), windows=WINDOW_COUNT):
    """Compare the model with the days rule and the strict 60-day rule at the same weekly K.

    Windows overlap. Each window is reported on its own; the total counts each
    event once, in the earliest window whose cohort includes it, and each week
    once, in the earliest window that tests it.
    """
    features = FEATURES_MODULE
    horizon = pd.Timedelta(days=features["HORIZON"])
    lead = pd.Timedelta(days=LEAD_DAYS)
    observed = pd.Timestamp(observed)
    excluded = set(excluded)
    orders = orders.loc[orders["order_date"].le(observed)]
    first = orders["order_date"].min()
    if pd.isna(first):
        raise NotEvaluable("No usable billed order with a known customer and date was available.")
    cutoffs = rolling_cutoffs(first, observed, windows)
    if len(cutoffs) < MIN_WINDOWS:
        raise NotEvaluable(f"The history is too short for {MIN_WINDOWS} purged monthly validation windows.")
    rows = features["feature_rows"](
        orders, titles, weekly_grid(first, observed), orders_observed_through=observed, include_labels=False,
    )
    rows = rows.loc[~rows["customer_code"].isin(excluded)].reset_index(drop=True)
    if scope == "seller":
        rows["seller_code"] = rows["customer_code"].map(sellers if sellers is not None else {})
    events = features["build_churn_events"](
        orders, event_start=first, event_end=observed, orders_observed_through=observed,
    )
    events = events.loc[~events["customer_code"].isin(excluded)].reset_index(drop=True)
    eligible = rows.loc[rows["days_since_last_order"].lt(features["HORIZON"])].sort_values("snapshot_date")
    # The event of each eligible week's inactivity spell, if it reached 90 days by the cutoff.
    eligible = pd.merge_asof(
        eligible, events[["customer_code", "last_billed_on", "churn_event_date"]].sort_values("churn_event_date"),
        left_on="snapshot_date", right_on="churn_event_date", by="customer_code",
        direction="forward", allow_exact_matches=False,
    )
    in_spell = eligible["last_billed_on"].le(eligible["snapshot_date"])
    eligible["churn_event_date"] = eligible["churn_event_date"].where(in_spell)
    eligible = eligible.drop(columns="last_billed_on")

    results, assigned_events, assigned_weeks = [], [], []
    seen_events, seen_weeks = set(), set()
    for index, cutoff in enumerate(cutoffs):
        train_end = cutoff - horizon - pd.Timedelta(days=1)
        training = features["label_rows"](rows.loc[rows["snapshot_date"].le(train_end)], orders, cutoff)
        columns = [column for column in features["FEATURES"] if training[column].notna().any()]
        model = train_churn_model(training, columns)
        test = eligible.loc[
            eligible["snapshot_date"].ge(cutoff) & eligible["snapshot_date"].lt(cutoff + horizon)
        ].copy()
        scores = model["pipeline"].predict_proba(test[columns])[:, 1] if len(test) else []
        test["model_band"] = list_bands(test, scores, k, scope)
        test["rule_band"] = list_bands(test, test["days_since_last_order"], k, scope)
        test["strict60_band"] = np.where(features["evaluate_sixty_day_baseline"](test), "high", "low")
        test["window"] = index
        latest_warning = events["churn_event_date"] - lead
        cohort = events.loc[latest_warning.ge(cutoff) & latest_warning.lt(cutoff + horizon)].copy()
        cohort["window"] = index
        for method in METHODS:
            warned = early_warnings(cohort, test, test[f"{method}_band"].eq("high"))
            cohort[f"{method}_warned_30"] = warned["warned_30"].to_numpy()
            cohort[f"{method}_lead_days"] = warned["lead_days"].to_numpy()
        results.append({
            "cutoff": cutoff, "train_end": train_end, "model": model,
            "train_rows": model["fit_rows"], "train_positive": model["fit_positive"],
            "events": len(cohort), "weeks": test["snapshot_date"].nunique(),
            "methods": {
                method: method_metrics(
                    cohort.rename(columns={f"{method}_warned_30": "warned_30", f"{method}_lead_days": "lead_days"}),
                    test, f"{method}_band", observed,
                )
                for method in METHODS
            },
        })
        keys = list(zip(cohort["customer_code"], cohort["churn_event_date"]))
        new = [key not in seen_events for key in keys]
        assigned_events.append(cohort.loc[new])
        seen_events.update(keys)
        new_weeks = ~test["snapshot_date"].isin(seen_weeks)
        assigned_weeks.append(test.loc[new_weeks])
        seen_weeks.update(test["snapshot_date"])

    total_events = pd.concat(assigned_events, ignore_index=True)
    total_weeks = pd.concat(assigned_weeks, ignore_index=True)
    total = {"events": len(total_events)}
    for method in METHODS:
        total[method] = method_metrics(
            total_events.rename(columns={f"{method}_warned_30": "warned_30", f"{method}_lead_days": "lead_days"}),
            total_weeks, f"{method}_band", observed,
        )
    return {
        "k": k, "scope": scope, "windows": results, "total": total,
        "events": total_events, "weeks": total_weeks,
    }


def margin_verdict(result, margin=MARGIN_EVENTS):
    """Win, tie, or loss of the model against the days rule, by the margin fixed before the run."""
    model = result["total"]["model"]["warned_30"]
    rule = result["total"]["rule"]["warned_30"]
    windows = [window["methods"] for window in result["windows"]]
    model_losses = sum(w["model"]["warned_30"] < w["rule"]["warned_30"] for w in windows)
    rule_losses = sum(w["rule"]["warned_30"] < w["model"]["warned_30"] for w in windows)
    if model - rule >= margin and model_losses * 2 <= len(windows):
        return "win"
    if rule - model >= margin and rule_losses * 2 <= len(windows):
        return "loss"
    return "tie"


def evaluate_construtoras_sensitivity(orders, customers, observed):
    """Compare 90 and 120 days of inactivity for construction buyers over the whole history.

    The workbook has no date for a segment, so the current segment is a proxy.
    Both thresholds use the same spells: those whose 120-day point is observed.
    """
    observed = pd.Timestamp(observed)
    if "segment" not in customers or customers["segment"].isna().all():
        return "Non-evaluable. The history source records no customer segment."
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
    return f"{hits}/{total} ({hits / total:.1%})" if total else "0/0 (no outcome yet)"


def lead_text(days):
    return "none" if days is None else f"{days:g} days"


METHOD_LABELS = {
    "model": "Model, top K",
    "rule": "Days without order, top K",
    "strict60": "Strict 60-day rule (more than 60 days)",
}


def verdict_lines(result):
    verdict = margin_verdict(result)
    model, rule = result["total"]["model"]["warned_30"], result["total"]["rule"]["warned_30"]
    counts = f"it warned {model} lost customers at least 30 days ahead against {rule} for the days rule"
    if verdict == "win":
        return [f"The model beats the days rule at the same weekly list size: {counts},",
                "within the margin fixed before the run."]
    if verdict == "loss":
        return [f"The days rule beats the model at the same weekly list size: {counts}.",
                "The S3-02 list uses the days rule."]
    return [f"Result: tie at the same weekly list size. The model {counts.removeprefix('it ')},",
            "below the margin fixed before the run, so the S3-02 list uses the days rule."]


def render_evaluation(result, verified):
    total = result["total"]
    events = total["events"]
    lines = [
        "## Same weekly list size",
        "",
        f"Each week, the model's {result['k']} highest scores and the {result['k']} customers longest",
        "without a billed order (ties by customer code) are flagged; the strict 60-day rule",
        "flags every customer above 60 days. Customers already 90 or more days without an",
        "order are lost and stay out of the lists. An event is an inactivity spell reaching",
        "90 days. A lost customer counts as warned when the method flagged them inside that",
        "spell at least 30 days before the event. A flag is correct when the spell reached",
        "90 days; only weeks whose 90-day outcome is observed count. The windows overlap:",
        "in the totals each event is counted once, in the earliest window whose cohort",
        "includes it, and each week once.",
        "",
        "| Method | Lost warned 30+ days ahead | Events | Median lead of first warning | Correct flags | Alerts per week |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        *(
            f"| {METHOD_LABELS[method]} | {total[method]['warned_30']} | {events} | "
            f"{lead_text(total[method]['median_lead_days'])} | "
            f"{percent(total[method]['correct'], total[method]['flagged'])} | "
            f"{total[method]['alerts_per_week']:.1f} |"
            for method in METHODS
        ),
        "",
        f"Margin fixed before the run: the model wins when it warns at least {MARGIN_EVENTS} more lost",
        "customers than the days rule over all windows and does not lose in more than half",
        "of the windows. Below that the result is a tie, and the S3-02 list uses the days rule.",
        "",
    ]
    check = recall_check(total["model"]["warned_30"], events)
    if events:
        state = "reached" if check["meets_target_70pct"] else "not reached"
        lines.extend([
            f"{'Formal' if verified else 'Exploratory'} 70% recall check: {state}. Model recall at a "
            f"30-day lead: {total['model']['warned_30']}/{events} ({check['recall']:.1%}); the check uses "
            "exact counts.",
            "",
        ])
    lines.extend([
        "## Windows",
        "",
        "| Window from | Training snapshots through | Training snapshots (positive) | Test weeks | Events "
        "| Model | Days rule | Strict 60-day |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        *(
            f"| {window['cutoff'].date().isoformat()} | {window['train_end'].date().isoformat()} | "
            f"{window['train_rows']} ({window['train_positive']}) | {window['weeks']} | {window['events']} | "
            f"{window['methods']['model']['warned_30']} | {window['methods']['rule']['warned_30']} | "
            f"{window['methods']['strict60']['warned_30']} |"
            for window in result["windows"]
        ),
        "",
        "Each window trains a logistic regression on weekly snapshots whose 90-day label",
        "horizon ends before the window starts, and tests the 90 days from its start.",
        "Event counts per window include the events shared with the neighbouring windows.",
        "",
    ])
    return lines


def render_churn_report(result, sensitivity, split_info):
    verified = split_info["verified"]
    title_based = split_info.get("billing_date_source") == TITLE_ISSUE
    k = result["k"] if result else split_info.get("k", DEFAULT_LIST_SIZE)
    scope = result["scope"] if result else split_info.get("scope", "global")
    lines = ["# Customer churn risk model", "", "## Result", ""]
    if result:
        lines.extend([*verdict_lines(result), ""])
    lines.extend([
        f"K = {k} customers per week ({'for each current seller' if scope == 'seller' else 'one list for the company'})",
        "is a provisional example until the client confirms the list size (expected on",
        "Monday, 2026-12-07). The comparison changes with K.",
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
    lines.append("")
    if split_info.get("first_order"):
        lines.extend([
            f"- Order coverage used: {split_info['first_order']} through {split_info['observed_through']}.",
            "- Warning snapshots are weekly. Training labels use a 90-day horizon.",
        ])
        if result:
            lines.append(
                f"- Held-out warning and event window: {result['windows'][0]['cutoff'].date().isoformat()} "
                f"through {split_info['observed_through']}."
            )
        lines.append("")
    if result:
        lines.extend(render_evaluation(result, verified))
    else:
        lines.extend([
            "Non-evaluable. No usable held-out comparison at the same list size is available",
            "for the days rule, the 60-day rule, or the 70% target.",
            "",
        ])
    lines.extend([
        "The strict 60-day rule requires more than 60 days since the last order. With",
        "whole-day dates it cannot meet a lead of 30 days for a 90-day event: it warns",
        "29 days before the event at most. The task card's example of 55% for that rule",
        "at a 30-day lead is therefore impossible with events on day 90.",
        "",
        "## Construction-company sensitivity",
        "",
        "The standard target remains 90 days. The sensitivity comparison uses a",
        "120-day inactivity threshold for construction companies.",
        "",
        sensitivity,
        "",
        "## Source coverage and privacy",
        "",
        "- Current customer status and segment are excluded from historical features.",
        "- Customer statuses Ativo and ok are equivalent. Blocked, inactive, unknown,",
        "  and conflicting records are excluded from scoring.",
        "- Active customers already lost (90 or more days without a billed order at the cutoff): "
        f"{split_info.get('already_lost', 'not computed')}",
        "  They meet the RN-18 churn definition already, so the lists leave them out.",
    ])
    if "gated_customers" in split_info:
        lines.extend([
            f"- Customers left out of the evaluation ({split_info.get('excluded_reason', GENERATION_EXCLUSION)}): "
            f"{split_info['gated_customers']}",
            "  A billed order without an eligible title dated at least three days before the",
            "  cutoff, or a title whose order is absent, can hide a purchase and make the",
            "  customer look inactive. Pending order lines in the issue list do not name a",
            "  customer, so the gate cannot cover them; they are counted below.",
        ])
    lines.extend([
        "- Receivable features use payment dates and become unavailable after",
        f"  {split_info.get('titles_observed_through') or 'an unknown date'}, the latest issue or payment",
        "  date in the title data. Historical coverage depends on titles retained in the extract.",
        "- Order lines with unresolved buyers or inconsistent billing dates can reduce",
        "  cohort coverage. Revenue is unavailable for windows containing an order",
        "  with invalid line amounts.",
    ])
    if not split_info.get("history_generation"):
        lines.extend([
            "- Optional customer-mapping.csv, outside the delivered spreadsheets: "
            f"{'used' if split_info.get('customer_mapping_used') else 'not present'} in this run.",
            "  The mapped name-only line count below shows its effect.",
        ])
    if title_based and not split_info.get("history_generation"):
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


def generation_fingerprint(history_dir):
    """The generation and the digests its manifest records for every file it uses."""
    generation = json.loads((history_dir / "current.json").read_text(encoding="utf-8"))["generation"]
    manifest_path = history_dir / "generations" / generation / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    return {"generation": generation, "files": manifest["files"], "snapshot": manifest["snapshot"]["sha256"]}


def billing_history(orders, titles, billing_date_source):
    if billing_date_source == TITLE_ISSUE:
        return FEATURES_MODULE["reconcile_billing_dates"](orders, titles)
    if billing_date_source == ORDER_DATE:
        return orders
    raise ValueError("Unsupported billing date source")


def validate_local_paths(source, output, history_dir=None):
    root = FEATURES_MODULE["SOURCE_DIR"]
    source, output = source.resolve(), output.resolve()
    if not source.is_relative_to(root):
        raise ValueError("Churn sources must stay in analysis/data")
    if not output.is_relative_to(FEATURES_MODULE["OUTPUT_DIR"]):
        raise ValueError("Customer-level artifacts must stay in analysis/data/churn")
    if (output / MODEL_NAME).resolve() != output / MODEL_NAME:
        raise ValueError("The local model path must be a regular destination")
    if history_dir is not None:
        history_dir = history_dir.resolve()
        if not history_dir.is_relative_to(root):
            raise ValueError("The history generation must stay in analysis/data")
        return source, output, history_dir
    for name in (
        FEATURES_MODULE["ORDERS_FILE"], FEATURES_MODULE["CUSTOMERS_FILE"],
        FEATURES_MODULE["RECEIVABLES_FILE"], "customer-mapping.csv",
    ):
        if not (source / name).resolve().is_relative_to(root):
            raise ValueError("Churn input files must resolve inside analysis/data")
    return source, output, None


def load_inputs(source, history_dir, date_source):
    """Orders as loaded, titles, customers, and the fingerprint of the inputs."""
    if history_dir is not None:
        fingerprint = generation_fingerprint(history_dir)
        orders, titles, customers = FEATURES_MODULE["load_generation"](history_dir)
        if fingerprint != generation_fingerprint(history_dir):
            raise ValueError("Billing inputs changed during the run")
        return orders, titles, customers, fingerprint
    fingerprint = source_fingerprint(source)
    titles = FEATURES_MODULE["load_receivables"](source)
    orders = FEATURES_MODULE["load_orders"](source, receivables=titles)
    customers = FEATURES_MODULE["load_customers"](source)
    if fingerprint != source_fingerprint(source):
        raise ValueError("Billing inputs changed during the run")
    return orders, titles, customers, fingerprint


def current_sellers(customers, scope):
    if scope != "seller":
        return None
    if "seller_code" not in customers:
        raise ValueError("The source records no current seller")
    return customers.set_index("customer_code")["seller_code"]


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


def final_model(orders, titles, observed, excluded):
    """The model to publish: every snapshot whose 90-day label is known at the cutoff."""
    features = FEATURES_MODULE
    observed = pd.Timestamp(observed)
    first = orders["order_date"].min()
    train_end = observed - pd.Timedelta(days=features["HORIZON"] + 1)
    rows = features["feature_rows"](
        orders, titles, weekly_grid(first, train_end), orders_observed_through=observed, include_labels=False,
    )
    rows = rows.loc[~rows["customer_code"].isin(excluded)]
    training = features["label_rows"](rows, orders, observed)
    columns = [column for column in features["FEATURES"] if training[column].notna().any()]
    return train_churn_model(training, columns)


def positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return number


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=FEATURES_MODULE["SOURCE_DIR"])
    parser.add_argument("--output-dir", type=Path, default=FEATURES_MODULE["OUTPUT_DIR"])
    parser.add_argument("--report", type=Path, default=FEATURES_MODULE["REPORT"])
    parser.add_argument("--history-dir", type=Path,
                        help="Read the current clean S2-10 generation instead of the spreadsheets")
    parser.add_argument("--billing-date-source", choices=(ORDER_DATE, TITLE_ISSUE),
                        help="Use the order date or the issue date of eligible matching titles")
    parser.add_argument("--high-list-size", type=positive_int, default=DEFAULT_LIST_SIZE,
                        help="Customers in the weekly high band (K); the next K are medium")
    parser.add_argument("--high-list-scope", choices=SCOPES, default="global",
                        help="One list for the company, or K customers for each current seller")
    parser.add_argument("--explore-through", type=date.fromisoformat,
                        help="End an exploratory run at a date inside the loaded billing history")
    parser.add_argument("--orders-observed-through", type=date.fromisoformat)
    parser.add_argument("--billing-dates-verified", action="store_true",
                        help="Attest the billing source, historical completeness, and observation cutoff")
    args = parser.parse_args(argv)
    if args.history_dir and args.billing_date_source == ORDER_DATE:
        parser.error("--history-dir uses title issue dates")
    date_source = args.billing_date_source or (TITLE_ISSUE if args.history_dir else ORDER_DATE)
    if args.explore_through and (args.billing_dates_verified or args.orders_observed_through):
        parser.error("--explore-through cannot be combined with billing attestation or a verified cutoff")
    if args.billing_dates_verified and date_source != TITLE_ISSUE:
        # The order date does not establish the billing date, and the gap checks
        # only exist for title-based billing dates.
        parser.error("--billing-dates-verified requires --billing-date-source title-issue")
    if args.billing_dates_verified and not args.orders_observed_through:
        parser.error("--billing-dates-verified requires --orders-observed-through")

    try:
        source, output, history_dir = validate_local_paths(args.source_dir, args.output_dir, args.history_dir)
        report = args.report.resolve()
        if report != FEATURES_MODULE["REPORT"]:
            raise ValueError("The report must be analysis/reports/churn-model.md")
        loaded, titles, customers, fingerprint = load_inputs(source, history_dir, date_source)
        orders = billing_history(loaded, titles, date_source)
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
        if (date_source == TITLE_ISSUE and pd.notna(observed)
                and observed > pd.Timestamp(titles.attrs["observed_through"])):
            raise ValueError("The billing observation cutoff exceeds the title source cutoff")
        order_counts = orders.attrs["source_counts"]
        excluded = set()
        if history_dir is not None and pd.notna(observed):
            excluded = FEATURES_MODULE["pending_customers"](loaded, orders, titles, observed)
        known_billing_gaps = date_source == TITLE_ISSUE and any(
            order_counts.get(key, 0) for key in BILLING_HISTORY_GAP_COUNTS
        )
        split = {
            "verified": args.billing_dates_verified and not known_billing_gaps,
            "billing_date_source": date_source,
            "titles_observed_through": (
                None if pd.isna(titles.attrs["observed_through"])
                else pd.Timestamp(titles.attrs["observed_through"]).date().isoformat()
            ),
            "customer_mapping_used": "customer-mapping.csv" in fingerprint,
            "history_generation": history_dir is not None,
            "known_billing_gaps": known_billing_gaps,
            "exploratory_cutoff": args.explore_through,
            "k": args.high_list_size, "scope": args.high_list_scope,
            "sources": {
                "Orders": order_counts,
                "Receivables": titles.attrs["source_counts"],
                "Customers": customers.attrs["source_counts"],
            },
        }
        if history_dir is not None:
            split["gated_customers"] = len(excluded)
            split["excluded_reason"] = GENERATION_EXCLUSION
        if pd.notna(observed):
            split["first_order"] = orders["order_date"].min().date().isoformat()
            split["observed_through"] = observed.date().isoformat()
        kept = orders.loc[~orders["customer_code"].isin(excluded)]
        split["already_lost"] = FEATURES_MODULE["active_customers_already_lost"](kept, customers, observed)
        sensitivity = evaluate_construtoras_sensitivity(kept, customers, observed)
        result = artifact = None
        try:
            result = evaluate_windows(
                orders, titles, observed, k=args.high_list_size, scope=args.high_list_scope,
                sellers=current_sellers(customers, args.high_list_scope), excluded=excluded,
            )
            if not result["total"]["events"]:
                split["reason"] = "No observed 90-day churn event fell in the validation windows."
            elif split["verified"]:
                artifact = {
                    **final_model(orders, titles, observed, excluded),
                    "billing_date_source": date_source, "source_fingerprint": fingerprint,
                    "observed_through": observed.date(),
                }
        except NotEvaluable as exc:
            split["reason"] = str(exc)
        report_content = render_churn_report(result, sensitivity, split)
        publish_training_outputs(report, report_content, output, artifact)
    except Exception as exc:
        # Input exceptions may contain raw source values. Keep command output aggregate.
        print(f"Churn training failed ({type(exc).__name__}). Check inputs and output paths.", file=sys.stderr)
        return 1
    print("Aggregate churn report written." if artifact is None else "Aggregate report and private model written.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
