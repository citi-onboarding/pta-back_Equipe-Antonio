"""Generate a synthetic order and title history with known churn profiles.

Nothing here comes from a real person or company: codes are SYN-0001 and
SYN-S01, and there is no name, CNPJ, or contact. The history enters the churn
pipeline as data frames with the same columns as build-features.py
(ORDER_COLUMNS and TITLE_COLUMNS), so it can be versioned and used in tests.

The parameters below were fixed before the first evaluation run (S3-01).
"""

import argparse
from pathlib import Path

import numpy as np
import pandas as pd


PARAMETERS = {
    "customers": 200,
    "start": "2024-10-01",
    "end": "2026-09-30",
    "sellers": 5,
    "shares": {
        "stable": 0.35, "decline": 0.15, "abrupt": 0.15, "seasonal": 0.15, "returner": 0.10, "new": 0.10,
    },
    # Each customer's usual interval between orders, and the noise of each interval.
    "interval_median_days": 14,
    "interval_sigma": 0.5,
    "interval_bounds_days": (5, 45),
    "interval_gamma_shape": 4,
    "order_value_median_cents": 300_000,
    "order_value_sigma": 0.6,
    "order_noise_sigma": 0.3,
    "payment_terms_days": 28,
    "payment_noise_days": 4,
    "late_payment_share": 0.05,
    "late_payment_days": (15, 30),
    # Gradual decline and sudden stop: the last order falls between these offsets.
    "stop_after_start_days": 240,
    "stop_before_end_days": 100,
    "decline_days": (90, 150),
    "decline_interval_growth": 2.0,
    "decline_value_drop": 0.6,
    "decline_late_window_days": 60,
    "decline_late_days": (30, 60),
    # Construction companies: bursts of orders and a normal pause of 60 to 85 days.
    "burst_days": (40, 90),
    "burst_interval_days": (7, 14),
    "burst_interval_cap_days": 30,
    "pause_days": (60, 85),
    # Returners pass 90 days once and come back.
    "return_pause_days": (95, 140),
    "return_pause_window_days": (150, 200),
    "new_start_before_end_days": (120, 30),
    "first_order_days": 60,
}
SEGMENTS = ("varejo", "revenda", "instaladora")


def customer_orders(rng, profile, start, end, *, decline_signal):
    """Return order days (offsets from start), values, extra payment delays, and the stop day."""
    p = PARAMETERS
    horizon = (end - start).days
    low, high = p["interval_bounds_days"]
    sigma = p["interval_sigma"] if decline_signal else 0.0
    base = float(np.clip(p["interval_median_days"] * rng.lognormal(0, sigma), low, high))
    value = p["order_value_median_cents"] * rng.lognormal(0, p["order_value_sigma"])
    shape = p["interval_gamma_shape"]

    def interval(mean):
        return max(1, round(mean * rng.gamma(shape, 1 / shape)))

    seasonal = profile == "seasonal" and decline_signal
    declining = profile == "decline" and decline_signal
    stop = None
    if profile in ("decline", "abrupt"):
        stop = int(rng.integers(p["stop_after_start_days"], horizon - p["stop_before_end_days"]))
    decline_start = stop - int(rng.integers(*p["decline_days"])) if declining else None
    pause_at = pause_length = None
    if profile == "returner":
        pause_at = int(rng.integers(p["return_pause_window_days"][0], horizon - p["return_pause_window_days"][1]))
        pause_length = int(rng.integers(*p["return_pause_days"]))
    if profile == "new":
        late, early = p["new_start_before_end_days"]
        day = int(rng.integers(horizon - late, horizon - early))
    else:
        day = int(rng.integers(0, p["first_order_days"]))

    days, values, delays = [], [], []
    burst_end = day + int(rng.integers(*p["burst_days"])) if seasonal else None
    while day <= horizon and (stop is None or day <= stop):
        progress = 0.0
        if declining and day >= decline_start:
            progress = (day - decline_start) / (stop - decline_start)
        days.append(day)
        values.append(round(value * (1 - p["decline_value_drop"] * progress)
                            * rng.lognormal(0, p["order_noise_sigma"])))
        late = 0
        if declining and day >= stop - p["decline_late_window_days"]:
            late = int(rng.integers(*p["decline_late_days"]))
        delays.append(late)
        if seasonal:
            step = min(interval(rng.integers(*p["burst_interval_days"])), p["burst_interval_cap_days"])
            if day + step > burst_end:
                step = int(rng.integers(*p["pause_days"]))
                burst_end = day + step + int(rng.integers(*p["burst_days"]))
        else:
            step = interval(base * (1 + p["decline_interval_growth"] * progress))
        if pause_at is not None and day < pause_at <= day + step:
            step = pause_length
            pause_at = None
        day += step
    return days, values, delays


def generate_history(seed, *, customers=None, decline_signal=True):
    """Build the synthetic history for one seed.

    With decline_signal=False (the negative control), gradual-decline customers
    stop like sudden stoppers, construction companies buy without pauses, and
    every customer shares the same usual interval: nothing distinguishes a
    future loss before the customer stops buying.
    """
    p = PARAMETERS
    rng = np.random.default_rng(seed)
    count = customers or p["customers"]
    start, end = pd.Timestamp(p["start"]), pd.Timestamp(p["end"])
    shares = p["shares"]
    sizes = {name: round(share * count) for name, share in shares.items()}
    sizes["stable"] += count - sum(sizes.values())
    profiles = np.array([name for name, size in sizes.items() for _ in range(size)])
    profiles = profiles[rng.permutation(count)]

    customer_rows, profile_rows, order_rows, title_rows = [], [], [], []
    for index, profile in enumerate(profiles):
        code = f"SYN-{index + 1:04d}"
        segment = "construtora" if profile == "seasonal" else str(rng.choice(SEGMENTS))
        customer_rows.append((code, segment, "ativo", f"SYN-S{index % p['sellers'] + 1:02d}"))
        days, values, delays = customer_orders(rng, profile, start, end, decline_signal=decline_signal)
        stopped = start + pd.Timedelta(days=days[-1]) if profile in ("decline", "abrupt") else pd.NaT
        profile_rows.append((code, str(profile), stopped))
        for day, value, extra in zip(days, values, delays, strict=True):
            order_id = f"SYN-O{len(order_rows) + 1:06d}"
            ordered = start + pd.Timedelta(days=day)
            order_rows.append((code, order_id, ordered, value))
            due = ordered + pd.Timedelta(days=p["payment_terms_days"])
            delay = round(rng.normal(0, p["payment_noise_days"])) + extra
            if rng.random() < p["late_payment_share"]:
                delay += int(rng.integers(*p["late_payment_days"]))
            paid = max(ordered, due + pd.Timedelta(days=delay))
            title_rows.append((code, value, ordered, due, paid if paid <= end else pd.NaT, order_id))

    orders = pd.DataFrame(order_rows, columns=["customer_code", "order_id", "order_date", "revenue_cents"])
    orders = orders.sort_values(["order_date", "customer_code"], kind="stable", ignore_index=True)
    titles = pd.DataFrame(
        title_rows, columns=["customer_code", "amount_cents", "issued_on", "due_on", "paid_on", "order_id"],
    )
    titles["paid_on"] = pd.to_datetime(titles["paid_on"])
    titles = titles.sort_values(["issued_on", "customer_code"], kind="stable", ignore_index=True)
    titles.attrs["observed_through"] = end
    titles.attrs["observed_from"] = titles["issued_on"].min()
    return {
        "orders": orders,
        "titles": titles,
        "customers": pd.DataFrame(customer_rows, columns=["customer_code", "segment", "status", "seller_code"]),
        "profiles": pd.DataFrame(profile_rows, columns=["customer_code", "profile", "stopped_on"]),
        "observed_through": end,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True, help="Folder for the synthetic CSV files")
    parser.add_argument("--negative-control", action="store_true")
    args = parser.parse_args(argv)
    history = generate_history(args.seed, decline_signal=not args.negative_control)
    args.output.mkdir(parents=True, exist_ok=True)
    for name in ("orders", "titles", "customers", "profiles"):
        history[name].to_csv(args.output / f"{name}.csv", index=False, lineterminator="\n")
    print(f"Synthetic history written: {len(history['orders'])} orders, {len(history['customers'])} customers.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
