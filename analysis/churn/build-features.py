"""Load legacy inputs and build point-in-time churn observations."""

from collections import Counter, defaultdict
import csv
from decimal import ROUND_HALF_UP
from pathlib import Path
import re
import runpy
from typing import NamedTuple

import numpy as np
from openpyxl import load_workbook
import pandas as pd


ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / "data"
OUTPUT_DIR = SOURCE_DIR / "churn"
REPORT = ROOT / "reports" / "churn-model.md"
ORDERS_FILE = "Pedidos 2025-2026 - Comercial.xlsx"
CUSTOMERS_FILE = "Clientes - Comercial.xlsx"
RECEIVABLES_FILE = "titulos.csv"
HORIZON = 90
MAX_BILLING_LAG_DAYS = 3
ORDER_COLUMNS = ["customer_code", "order_id", "order_date", "revenue_cents"]
TITLE_COLUMNS = ["customer_code", "amount_cents", "issued_on", "due_on", "paid_on", "order_id"]
TITLE_FEATURES = (
    "open_receivable_count", "overdue_receivable_count", "overdue_ratio",
    "max_days_past_due", "mean_days_past_due",
)
FEATURES = (
    "days_since_last_order", "tenure_days",
    "order_count_30d", "order_count_90d", "order_count_180d",
    "revenue_30d_cents", "revenue_90d_cents", "revenue_180d_cents",
    "order_count_drop_90d", "spend_drop_90d", "average_order_value_90d_cents",
    *TITLE_FEATURES,
)
KEY = ["customer_code", "snapshot_date"]
LABEL_COLUMNS = ["churned_in_horizon", "churn_event_date"]

ORDER_DIAGNOSIS = runpy.run_path(str(ROOT / "profile-orders.py"))
TITLE_DIAGNOSIS = runpy.run_path(str(ROOT / "profile-receivables.py"))


class OrderLine(NamedTuple):
    customer_code: str | None
    ordered_on: str | None
    amount_cents: int | None
    legal_name: str
    has_direct_code: bool


def normalize(value):
    return " ".join(str(value or "").casefold().split())


def customer_code(value):
    code = TITLE_DIAGNOSIS["normalize_client"](str(value or ""))
    return code if re.fullmatch(r"C[0-9]{4}", code) else None


def frame_from_rows(rows, columns, date_columns=(), source_counts=None):
    frame = pd.DataFrame(rows, columns=columns)
    for column in date_columns:
        frame[column] = pd.to_datetime(frame[column])
    if source_counts is not None:
        frame.attrs["source_counts"] = dict(sorted(source_counts.items()))
    return frame


def load_customer_mapping(path):
    if not path.is_file():
        return {}
    confirmed = defaultdict(set)
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        required = {"status", "erp_code", "legacy_name"}
        if not required.issubset(reader.fieldnames or ()):
            raise ValueError("Unexpected customer mapping header")
        for row in reader:
            if row["status"] == "cnpj_match" and (code := customer_code(row["erp_code"])):
                name = normalize(row["legacy_name"])
                if name:
                    confirmed[name].add(code)
    return {name: codes.pop() for name, codes in confirmed.items() if len(codes) == 1}


def legal_name_codes(path):
    codes = defaultdict(set)
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        if "Clientes" not in book:
            return codes
        rows = book["Clientes"].iter_rows(values_only=True)
        for header in rows:
            if "Cód." in header and "Razão Social" in header:
                code_index, name_index = header.index("Cód."), header.index("Razão Social")
                break
        else:
            return codes
        for row in rows:
            code = customer_code(row[code_index])
            name = normalize(row[name_index])
            if code and name:
                codes[name].add(code)
        return codes
    finally:
        book.close()


def corroborated_customer(order_id, lines, legal_names, titles_by_key, blocked_keys):
    coded = {line.customer_code for line in lines if line.customer_code}
    if len(coded) != 1 or not any(line.has_direct_code for line in lines):
        return None
    code = next(iter(coded))
    dates = {line.ordered_on for line in lines}
    if len(dates) != 1 or any(line.amount_cents is None for line in lines):
        return None
    if any(not line.customer_code and legal_names.get(line.legal_name) != {code} for line in lines):
        return None
    key = (order_id, code)
    titles = titles_by_key.get(key)
    if key in blocked_keys or titles is None:
        return None
    issue_dates = titles["issued_on"].unique()
    if len(issue_dates) != 1:
        return None
    ordered_on = pd.Timestamp(next(iter(dates)))
    if not 0 <= (pd.Timestamp(issue_dates[0]) - ordered_on).days <= MAX_BILLING_LAG_DAYS:
        return None
    return code if titles["amount_cents"].sum() == sum(line.amount_cents for line in lines) else None


def load_orders(source_dir, *, receivables=None):
    source_dir = Path(source_dir)
    header, source_rows, date_base = ORDER_DIAGNOSIS["read_workbook"](source_dir / ORDERS_FILE)
    mapping = load_customer_mapping(source_dir / "customer-mapping.csv")
    value_of = ORDER_DIAGNOSIS["value_of"]
    empty_cell = ORDER_DIAGNOSIS["Cell"]()
    counts = Counter({
        "billed_order_lines": 0, "cancelled_order_lines": 0, "unknown_order_status_lines": 0,
        "unmapped_order_lines": 0, "mapped_name_only_order_lines": 0, "invalid_order_lines": 0,
        "invalid_order_amount_lines": 0, "conflicting_billed_orders": 0,
        "recovered_billed_orders": 0, "recovered_name_only_order_lines": 0,
    })
    grouped = defaultdict(list)
    for number, row in source_rows:
        if number <= header or not row:
            continue
        order_id = value_of(row, "A").strip()
        status = normalize(value_of(row, "K"))
        if not status and not order_id and not ({"B", "E"} & row.keys()):
            continue
        if status in {"cancelado", "cancelada"}:
            counts["cancelled_order_lines"] += 1
            continue
        if status != "faturado":
            counts["unknown_order_status_lines"] += 1
            continue
        counts["billed_order_lines"] += 1
        raw_customer = value_of(row, "C")
        direct_code = customer_code(raw_customer)
        code = direct_code
        if not code:
            name = normalize(raw_customer)
            code = mapping.get(name)
            counts["mapped_name_only_order_lines" if code else "unmapped_order_lines"] += 1
        _, order_day = ORDER_DIAGNOSIS["profile_date"](row.get("B", empty_cell), date_base)
        if not order_id or not order_day:
            counts["invalid_order_lines"] += 1
            if order_id:
                grouped[order_id].append(OrderLine(None, None, None, "", False))
            continue
        qty = ORDER_DIAGNOSIS["profile_quantity"](
            row.get("G", empty_cell), normalize(value_of(row, "H"))
        )
        _, price = ORDER_DIAGNOSIS["profile_money"](row.get("I", empty_cell))
        cents = None
        if qty is None or price is None or qty <= 0 or price < 0:
            counts["invalid_order_amount_lines"] += 1
        else:
            cents = int((qty * price * 100).to_integral_value(rounding=ROUND_HALF_UP))
        grouped[order_id].append(
            OrderLine(code, order_day, cents, normalize(raw_customer), bool(direct_code))
        )

    legal_names = {}
    titles_by_key = {}
    blocked = ()
    if counts["unmapped_order_lines"] and (source_dir / CUSTOMERS_FILE).is_file():
        if receivables is None and (source_dir / RECEIVABLES_FILE).is_file():
            receivables = load_receivables(source_dir)
        if receivables is not None and not receivables.empty:
            legal_names = legal_name_codes(source_dir / CUSTOMERS_FILE)
            titles_by_key = dict(tuple(receivables.groupby(["order_id", "customer_code"])))
            blocked = receivables.attrs.get("blocked_billing_keys", ())

    orders = []
    for order_id, lines in grouped.items():
        identities = {(line.customer_code, line.ordered_on) for line in lines}
        if len(identities) != 1:
            code = corroborated_customer(order_id, lines, legal_names, titles_by_key, blocked)
            if not code:
                counts["conflicting_billed_orders"] += 1
                continue
            day = lines[0].ordered_on
            recovered_lines = sum(not line.customer_code for line in lines)
            counts["recovered_billed_orders"] += 1
            counts["recovered_name_only_order_lines"] += recovered_lines
            counts["unmapped_order_lines"] -= recovered_lines
        else:
            code, day = identities.pop()
        if code and day:
            amounts = [line.amount_cents for line in lines]
            revenue = sum(amounts) if all(value is not None for value in amounts) else np.nan
            orders.append((code, order_id, day, revenue))
    counts["usable_billed_orders"] = len(orders)
    return frame_from_rows(orders, ORDER_COLUMNS, ("order_date",), counts)


def title_billing_key(row):
    return row["order"].strip(), customer_code(row["client"])


def title_coverage_end(raw_rows):
    """Latest issue or payment date in the extract, or None when it has no dates.

    The title file has no extract date. A file without paid titles still has a
    coverage end, unlike the payment-only reference date of the S1-12 profile.
    """
    optional_date = TITLE_DIAGNOSIS["optional_date"]
    days = [
        day for row in raw_rows for day in (optional_date(row["emission"]), optional_date(row["payment"]))
        if day is not None
    ]
    return max(days, default=None)


def load_receivables(source_dir):
    counts = Counter({
        "duplicate_title_rows": 0, "conflicting_title_groups": 0, "reversal_title_groups": 0,
        "invalid_title_rows": 0, "contradictory_title_status_rows": 0,
    })
    groups = defaultdict(list)
    blocked_orders = set()
    raw_rows = TITLE_DIAGNOSIS["read_rows"](Path(source_dir) / RECEIVABLES_FILE)
    for row in raw_rows:
        number = row["number"].strip()
        if not number:
            counts["invalid_title_rows"] += 1
            blocked_orders.add(title_billing_key(row))
            continue
        groups[number].append(row)

    titles = []
    for rows in groups.values():
        unique = {
            tuple(row[field].strip() for field in TITLE_DIAGNOSIS["FIELDS"]): row for row in rows
        }
        counts["duplicate_title_rows"] += len(rows) - len(unique)
        normalized = set()
        has_reversal = False
        invalid = False
        for row in unique.values():
            try:
                status = TITLE_DIAGNOSIS["parse_status"](row["status"])
                if status == "ESTORNADO":
                    has_reversal = True
                    continue
                amount = TITLE_DIAGNOSIS["parse_money"](row["value"])[0]
                if amount < 0:
                    has_reversal = True
                    continue
                order_id, code = title_billing_key(row)
                issued = TITLE_DIAGNOSIS["parse_date"](row["emission"])[0]
                due = TITLE_DIAGNOSIS["parse_date"](row["due"])[0]
                paid = (
                    TITLE_DIAGNOSIS["parse_date"](row["payment"])[0]
                    if row["payment"].strip() else None
                )
                if not code or (paid is not None and paid < issued):
                    raise ValueError("Invalid title chronology or customer")
            except ValueError:
                invalid = True
                counts["invalid_title_rows"] += 1
                continue
            if (status == "PAGO") != (paid is not None):
                counts["contradictory_title_status_rows"] += 1
            normalized.add((
                code, amount, issued, due, paid, order_id,
                TITLE_DIAGNOSIS["normalize_installment"](row["installment"].strip()), status,
            ))
        if has_reversal:
            counts["reversal_title_groups"] += 1
        elif len(normalized) > 1 or (invalid and normalized):
            counts["conflicting_title_groups"] += 1
        elif normalized and not invalid:
            titles.append(normalized.pop()[:len(TITLE_COLUMNS)])
            continue
        blocked_orders.update(map(title_billing_key, rows))
    counts["usable_titles"] = len(titles)
    frame = frame_from_rows(titles, TITLE_COLUMNS, ("issued_on", "due_on", "paid_on"), counts)
    frame.attrs["observed_through"] = title_coverage_end(raw_rows)
    frame.attrs["blocked_billing_keys"] = frozenset(blocked_orders)
    return frame


def reconcile_billing_dates(orders, receivables):
    """Replace order dates with the common issue date of eligible linked titles."""
    issued_by_order = receivables.dropna(subset=["issued_on"]).groupby(
        ["order_id", "customer_code"],
    )["issued_on"].unique().to_dict()
    blocked = receivables.attrs.get("blocked_billing_keys", ())
    counts = Counter({
        "reconciled_billing_orders": 0,
        "unmatched_billing_orders": 0,
        "ambiguous_billing_orders": 0,
        "out_of_range_billing_orders": 0,
    })
    records = []
    for code, order_id, order_date, revenue in orders[ORDER_COLUMNS].itertuples(index=False, name=None):
        key = (order_id, code)
        issued = issued_by_order.get(key, ())
        if key in blocked or len(issued) > 1:
            counts["ambiguous_billing_orders"] += 1
        elif not len(issued):
            counts["unmatched_billing_orders"] += 1
        else:
            billed_on = pd.Timestamp(issued[0])
            if not 0 <= (billed_on - order_date).days <= MAX_BILLING_LAG_DAYS:
                counts["out_of_range_billing_orders"] += 1
                continue
            counts["reconciled_billing_orders"] += 1
            records.append((code, order_id, billed_on, revenue))
    return frame_from_rows(
        records, ORDER_COLUMNS, ("order_date",), {**orders.attrs.get("source_counts", {}), **counts},
    )


def load_customers(source_dir):
    accounts = defaultdict(set)
    counts = Counter({
        "invalid_customer_rows": 0, "conflicting_customer_codes": 0,
        "unknown_status_customer_codes": 0, "confirmed_active_codes": 0,
        "confirmed_inactive_codes": 0, "blocked_customer_codes": 0,
    })
    book = load_workbook(Path(source_dir) / CUSTOMERS_FILE, read_only=True, data_only=True)
    fields = ("Cód.", "Segmento", "Situação")
    try:
        if "Clientes" not in book:
            raise ValueError("Missing customer spreadsheet tab")
        rows = book["Clientes"].iter_rows(values_only=True)
        for header in rows:
            if all(field in header for field in fields):
                indices = [header.index(field) for field in fields]
                break
        else:
            raise ValueError("Unexpected customer headers")
        for row in rows:
            raw_code, segment, status = (row[index] for index in indices)
            code = customer_code(raw_code)
            if code:
                status = normalize(status)
                accounts[code].add((normalize(segment), "ativo" if status == "ok" else status))
            elif any(normalize(value) for value in (raw_code, segment, status)):
                counts["invalid_customer_rows"] += 1
    finally:
        book.close()
    verified = []
    for code, values in sorted(accounts.items()):
        if len(values) != 1:
            counts["conflicting_customer_codes"] += 1
            continue
        segment, status = values.pop()
        if status == "ativo":
            counts["confirmed_active_codes"] += 1
        elif status == "inativo":
            counts["confirmed_inactive_codes"] += 1
        elif status == "bloqueado":
            counts["blocked_customer_codes"] += 1
        else:
            counts["unknown_status_customer_codes"] += 1
            continue
        verified.append((code, segment, status))
    return frame_from_rows(verified, ["customer_code", "segment", "status"], source_counts=counts)


def inactivity_spells(orders, inactivity_days=HORIZON, overrides=None):
    """Return each observed purchase's candidate inactivity event."""
    dates = orders[["customer_code", "order_date"]].drop_duplicates()
    dates = dates.sort_values(["customer_code", "order_date"])
    next_order = dates.groupby("customer_code")["order_date"].shift(-1)
    if overrides:
        durations = dates["customer_code"].map(overrides).fillna(inactivity_days)
    else:
        durations = inactivity_days
    event = dates["order_date"] + pd.to_timedelta(durations, unit="D")
    spells = next_order.isna() | next_order.gt(event)
    return dates.loc[spells].rename(columns={"order_date": "last_billed_on"}).assign(
        churn_event_date=event.loc[spells]
    )


def active_customers_already_lost(orders, customers, observed, inactivity_days=HORIZON):
    """Count confirmed active buyers already 90 or more days without a billed order.

    RN-18 already counts them as lost, so they are not part of the risk list.
    """
    observed = pd.Timestamp(observed)
    active = customers.loc[customers["status"].eq("ativo"), "customer_code"]
    known = orders.loc[orders["customer_code"].isin(active) & orders["order_date"].le(observed)]
    last = known.groupby("customer_code")["order_date"].max()
    return int((observed - last).dt.days.ge(inactivity_days).sum())


def build_churn_events(orders, *, event_start, event_end, orders_observed_through, inactivity_days=HORIZON):
    """Build observed inactivity spells directly from billed order dates."""
    first, last, observed = map(pd.Timestamp, (event_start, event_end, orders_observed_through))
    if first > last or last > observed:
        raise ValueError("The churn event window must lie within observed coverage")
    spells = inactivity_spells(orders.loc[orders["order_date"].le(observed)], inactivity_days)
    return spells[spells["churn_event_date"].between(first, last)].reset_index(drop=True)


def order_features(days, amounts, snapshot, right):
    windows = (30, 90, 180)
    starts = np.searchsorted(days, snapshot - np.asarray(windows) + 1)
    counts = right - starts
    history = amounts[:right]
    totals = [history[left:].sum() for left in starts]
    older_count = counts[2] - counts[1]
    older_amount = history[starts[2]:starts[1]].sum()
    return {
        "days_since_last_order": snapshot - days[right - 1],
        "tenure_days": snapshot - days[0],
        **{f"order_count_{days}d": count for days, count in zip(windows, counts, strict=True)},
        **{f"revenue_{days}d_cents": total for days, total in zip(windows, totals, strict=True)},
        "order_count_drop_90d": (older_count - counts[1]) / older_count if older_count else np.nan,
        "spend_drop_90d": (older_amount - totals[1]) / older_amount if older_amount > 0 else np.nan,
        "average_order_value_90d_cents": totals[1] / counts[1] if counts[1] else np.nan,
    }


def receivable_features(titles, snapshot, coverage_end):
    if pd.isna(coverage_end) or snapshot > coverage_end:
        return dict.fromkeys(TITLE_FEATURES, np.nan)
    if titles is None:
        return dict.fromkeys(TITLE_FEATURES, 0)
    opened = titles["issued_on"].le(snapshot) & (
        titles["paid_on"].isna() | titles["paid_on"].gt(snapshot)
    )
    count = int(opened.sum())
    overdue = (snapshot - titles.loc[opened & titles["due_on"].lt(snapshot), "due_on"]).dt.days
    return dict(zip(TITLE_FEATURES, (
        count, len(overdue), len(overdue) / count if count else 0,
        overdue.max() if len(overdue) else 0, overdue.mean() if len(overdue) else 0,
    ), strict=True))


def day_ordinal(day):
    return day.to_numpy().astype("datetime64[D]").astype("int64")


def feature_rows(orders, receivables, snapshot_dates, *, orders_observed_through, include_labels,
                 horizon_days=HORIZON, inactivity_days_by_code=None):
    observed = pd.Timestamp(orders_observed_through)
    # Without a title coverage end, title features are unknown, not zero.
    coverage_end = pd.Timestamp(receivables.attrs.get("observed_through"))
    snapshots = sorted({pd.Timestamp(day) for day in snapshot_dates})
    if snapshots and snapshots[-1] > observed:
        raise ValueError("Snapshot exceeds the order observation cutoff")
    titles_by_customer = dict(tuple(receivables.groupby("customer_code")))
    horizon = pd.Timedelta(days=horizon_days)
    records = []
    known = orders[orders["order_date"].le(observed)].sort_values("order_date", kind="stable")
    snapshot_ordinals = [(snapshot, day_ordinal(snapshot)) for snapshot in snapshots]
    events_by_customer = {}
    if include_labels:
        events = inactivity_spells(known, overrides=inactivity_days_by_code)
        events = events[events["churn_event_date"].le(observed)]
        events_by_customer = {
            code: days.to_numpy(dtype="datetime64[D]").astype("int64")
            for code, days in events.groupby("customer_code")["churn_event_date"]
        }
    empty_events = np.empty(0, dtype="int64")
    for code, buyer_orders in known.groupby("customer_code"):
        num_days = (inactivity_days_by_code or {}).get(code, HORIZON)
        days = buyer_orders["order_date"].to_numpy(dtype="datetime64[D]").astype("int64")
        amounts = buyer_orders["revenue_cents"].to_numpy(dtype=float)
        titles = titles_by_customer.get(code)
        buyer_events = events_by_customer.get(code, empty_events)
        for snapshot, ordinal in snapshot_ordinals:
            right = days.searchsorted(ordinal, side="right")
            if right == 0:
                continue
            row = {"customer_code": code, "snapshot_date": snapshot}
            if include_labels:
                if ordinal - days[right - 1] >= num_days:
                    continue
                index = buyer_events.searchsorted(ordinal, side="right")
                event = buyer_events[index] if index < len(buyer_events) else None
                observed_event = event is not None and event <= ordinal + horizon_days
                if not observed_event and snapshot + horizon > observed:
                    continue
                row["churned_in_horizon"] = int(observed_event)
                row["churn_event_date"] = pd.Timestamp(int(event), unit="D") if observed_event else pd.NaT
            row.update(order_features(days, amounts, ordinal, right))
            row.update(receivable_features(titles, snapshot, coverage_end))
            records.append(row)
    columns = [*KEY, *FEATURES, *(LABEL_COLUMNS if include_labels else ())]
    return frame_from_rows(
        records, columns, ("snapshot_date", "churn_event_date") if include_labels else ("snapshot_date",)
    )


def build_customer_snapshots(orders, receivables, customers, snapshot_dates, horizon_days=HORIZON,
                             segment_horizons=None, *, orders_observed_through=None):
    """Use current customer attributes only when an explicit sensitivity map is supplied."""
    if orders_observed_through is None:
        raise ValueError("A vetted order observation cutoff is required")
    special = {}
    if segment_horizons:
        if "segment_verified_on" not in customers:
            raise ValueError("Segment-specific labels require historically verified segments")
        first_snapshot = min((pd.Timestamp(day) for day in snapshot_dates), default=pd.NaT)
        verified = customers[pd.to_datetime(customers["segment_verified_on"]).le(first_snapshot)]
        special = {row.customer_code: segment_horizons[row.segment] for row in verified.itertuples()
                   if row.segment in segment_horizons}
    return feature_rows(
        orders, receivables, snapshot_dates, orders_observed_through=orders_observed_through,
        include_labels=True, horizon_days=horizon_days, inactivity_days_by_code=special,
    )


def split_train_validation(snapshots_df, train_end_date, val_start_date, horizon_days=HORIZON):
    end, start = pd.Timestamp(train_end_date), pd.Timestamp(val_start_date)
    if pd.isna(end) or pd.isna(start) or end + pd.Timedelta(days=horizon_days) >= start:
        raise ValueError("The training label horizon overlaps the validation window")
    snapshots = pd.to_datetime(snapshots_df["snapshot_date"])
    if snapshots.isna().any():
        raise ValueError("Invalid snapshot date")
    return snapshots_df.loc[snapshots.le(end)].copy(), snapshots_df.loc[snapshots.ge(start)].copy()


def evaluate_sixty_day_baseline(snapshots_df, days_since_last_col="days_since_last_order", threshold_days=60):
    return snapshots_df[days_since_last_col].gt(threshold_days)
