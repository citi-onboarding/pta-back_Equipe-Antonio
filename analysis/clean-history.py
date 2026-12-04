"""Prepare the legacy DistriLux history from private source files."""

import argparse
from collections import defaultdict
import csv
from datetime import date
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
from shutil import copy2
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent
CUSTOMER = runpy.run_path(str(ROOT / "match-customers.py"))
ORDER = runpy.run_path(str(ROOT / "profile-orders.py"))
RECEIVABLE = runpy.run_path(str(ROOT / "profile-receivables.py"))
CUTOFF = date(2026, 10, 1)
FIELDS = {
    "orders.csv": ("order_number", "ordered_on", "customer_code", "seller_code", "cancelled"),
    "items.csv": ("source_file", "source_line", "order_number", "product_code", "quantity",
                  "unit", "unit_price_cents", "total_cents", "identity_digest"),
    "receivables.csv": ("number", "customer_code", "order_number", "installment", "amount_cents",
                        "issued_on", "due_on", "paid_on", "status", "source_file", "source_line"),
    "issues.csv": ("source_file", "source_line", "action", "reason"),
    "counts.csv": ("source_file", "read", "loaded", "discarded", "pending", "corrected"),
}


def issue(file, line, action, reason):
    return {
        "source_file": file,
        "source_line": line,
        "action": action,
        "reason": reason,
    }


def cents(amount):
    value = amount * 100
    if value != value.to_integral_value():
        raise ValueError("Money has more than two decimal places")
    return int(value)


def clean_sources(customer_path, order_path, receivable_path, customers, products, seller_mapping=None):
    source_customers = CUSTOMER["read_rows"](customer_path)
    customer_matches, _ = CUSTOMER["analyze_rows"](
        source_customers, [(code, name, cnpj) for code, name, cnpj, _ in customers]
    )
    name_codes = defaultdict(set)
    erp_names = {code: name for code, name, _, _ in customers}
    customer_pending = 0
    customer_discarded = 0
    corrected_customer_lines = set()
    seen_customer_codes = set()
    for (line, name, _), (_, status, code, _) in zip(source_customers, customer_matches, strict=True):
        if status == "cnpj_match":
            name_codes[CUSTOMER["normalize_name"](name)].add(code)
            if code in seen_customer_codes:
                customer_discarded += 1
            else:
                seen_customer_codes.add(code)
                if CUSTOMER["normalize_name"](name) != CUSTOMER["normalize_name"](erp_names[code]):
                    corrected_customer_lines.add(line)
        else:
            customer_pending += 1

    customer_codes = {row[0] for row in customers}
    product_codes = {row[0] for row in products}
    seller_codes = {ORDER["normalize"](row[3]): row[3] for row in customers if row[3]}
    erp_sellers = set(seller_codes.values())
    for name, code in (seller_mapping or {}).items():
        normalized = ORDER["normalize"](name)
        if (not normalized or code not in erp_sellers
                or (normalized in seller_codes and seller_codes[normalized] != code)):
            raise ValueError("Invalid seller mapping")
        seller_codes[normalized] = code

    header, source_orders, base = ORDER["read_workbook"](order_path)
    description_codes = defaultdict(set)
    order_customer_codes = defaultdict(set)
    for line, cells in source_orders:
        if line <= header:
            continue
        code = ORDER["value_of"](cells, "E").strip().upper()
        description = ORDER["normalize"](ORDER["value_of"](cells, "F"))
        if code in product_codes and description:
            description_codes[description].add(code)
        number = ORDER["value_of"](cells, "A").strip()
        customer = ORDER["value_of"](cells, "C").strip().upper()
        if number and customer in customer_codes:
            order_customer_codes[number].add(customer)
    orders = {}
    items = []
    issues = []
    order_read = 0
    order_pending = 0
    order_discarded = 0
    seen_items = set()
    corrected_order_lines = set()
    order_conflicts = set()
    seen_customer_codes.clear()
    for (line, _, _), (_, status, code, _) in zip(source_customers, customer_matches, strict=True):
        if status != "cnpj_match":
            issues.append(issue(customer_path.name, line, "pending", "customer_unmatched"))
        elif code in seen_customer_codes:
            issues.append(issue(customer_path.name, line, "discarded", "duplicate_customer"))
        else:
            seen_customer_codes.add(code)
            if line in corrected_customer_lines:
                issues.append(issue(customer_path.name, line, "corrected", "customer_name_different"))
    for line, cells in source_orders:
        if line <= header or not cells:
            continue
        order_read += 1
        if ORDER["is_total_row"](cells):
            order_discarded += 1
            issues.append(issue(order_path.name, line, "discarded", "total_row"))
            continue
        raw = ORDER["value_of"]
        number = raw(cells, "A").strip()
        if not number:
            order_pending += 1
            issues.append(issue(order_path.name, line, "pending", "order_number_missing"))
            continue
        customer_raw = raw(cells, "C").strip()
        customer_code = customer_raw.upper() if customer_raw.upper() in customer_codes else None
        if customer_code is None and not re.fullmatch(r"C\d+", customer_raw.upper()):
            candidates = name_codes.get(CUSTOMER["normalize_name"](customer_raw), set())
            if not candidates:
                candidates = order_customer_codes.get(number, set())
            if len(candidates) == 1:
                customer_code = next(iter(candidates))
                corrected_order_lines.add(line)
                reason = "customer_from_cross_reference" if name_codes.get(CUSTOMER["normalize_name"](customer_raw)) else "customer_from_order"
                issues.append(issue(order_path.name, line, "corrected", reason))
        if not customer_code:
            order_pending += 1
            issues.append(issue(order_path.name, line, "pending", "customer_unmatched"))
            continue
        seller_code = seller_codes.get(ORDER["normalize"](raw(cells, "D")))
        if not seller_code:
            order_pending += 1
            issues.append(issue(order_path.name, line, "pending", "seller_unmatched"))
            continue
        product_code = raw(cells, "E").strip().upper()
        candidates = description_codes.get(ORDER["normalize"](raw(cells, "F")), set())
        if product_code and candidates and candidates != {product_code}:
            order_pending += 1
            issues.append(issue(order_path.name, line, "pending", "product_conflict"))
            continue
        if not product_code:
            if len(candidates) == 1:
                product_code = next(iter(candidates))
                corrected_order_lines.add(line)
                issues.append(issue(order_path.name, line, "corrected", "product_from_description"))
            elif len(candidates) > 1:
                order_pending += 1
                issues.append(issue(order_path.name, line, "pending", "product_ambiguous"))
                continue
        parsed_date = ORDER["profile_date"](cells.get("B", ORDER["Cell"]()), base)[1]
        quantity = ORDER["profile_quantity"](
            cells.get("G", ORDER["Cell"]()), ORDER["normalize"](raw(cells, "H"))
        )
        price_cell = cells.get("I", ORDER["Cell"]())
        price = ORDER["profile_money"](price_cell)[1]
        numeric_price_residue = False
        if price is not None and price_cell.kind == "n":
            rounded_price = price.quantize(Decimal("0.01"))
            if price != rounded_price and abs(price - rounded_price) <= Decimal("0.000000001"):
                price = rounded_price
                numeric_price_residue = True
        status = ORDER["status_of"](cells.get("K", ORDER["Cell"]()))[1]
        unit = ORDER["normalize"](raw(cells, "H"))
        product_unit = next((ORDER["normalize"](row[2]) for row in products if row[0] == product_code), None)
        try:
            unit_price_cents = cents(price) if price is not None else None
        except ValueError:
            unit_price_cents = None
        if (product_code not in product_codes or not parsed_date or quantity is None
                or quantity <= 0 or quantity % 1 or quantity > 2_147_483_647
                or price is None or price < 0
                or unit_price_cents is None or not unit or unit != product_unit
                or unit_price_cents > 2_147_483_647
                or quantity * unit_price_cents > 2_147_483_647
                or status is None):
            order_pending += 1
            issues.append(issue(order_path.name, line, "pending", "invalid_order_item"))
            continue
        if cells.get("B", ORDER["Cell"]()).kind == "text":
            corrected_order_lines.add(line)
            issues.append(issue(order_path.name, line, "corrected", "date_format"))
        if cells.get("G", ORDER["Cell"]()).kind == "text":
            corrected_order_lines.add(line)
            issues.append(issue(order_path.name, line, "corrected", "quantity_format"))
        if numeric_price_residue:
            corrected_order_lines.add(line)
            issues.append(issue(order_path.name, line, "corrected", "numeric_price_residue"))
        if raw(cells, "K") != "Faturado" and raw(cells, "K") != "Cancelado":
            corrected_order_lines.add(line)
            issues.append(issue(order_path.name, line, "corrected", "status_format"))
        identity = (
            number, parsed_date, customer_code, seller_code, product_code,
            int(quantity), unit, unit_price_cents, status,
        )
        if identity in seen_items:
            order_discarded += 1
            issues.append(issue(order_path.name, line, "discarded", "duplicate_item"))
            continue
        seen_items.add(identity)
        order = {
            "order_number": number,
            "ordered_on": parsed_date,
            "customer_code": customer_code,
            "seller_code": seller_code,
            "cancelled": status == "cancelado",
        }
        if number in orders and orders[number] != order:
            order_conflicts.add(number)
        orders[number] = order
        items.append({
            "source_file": order_path.name,
            "order_number": number,
            "product_code": product_code,
            "quantity": int(quantity),
            "unit": unit.upper(),
            "unit_price_cents": unit_price_cents,
            "total_cents": int(quantity) * unit_price_cents,
            "source_line": line,
            "identity_digest": hashlib.sha256(json.dumps(identity).encode()).hexdigest(),
        })

    for number in order_conflicts:
        conflicted = [item for item in items if item["order_number"] == number]
        items = [item for item in items if item["order_number"] != number]
        orders.pop(number, None)
        for item in conflicted:
            order_pending += 1
            corrected_order_lines.discard(item["source_line"])
            issues.append(issue(order_path.name, item["source_line"], "pending", "order_status_conflict"))
    corrected_order_lines.intersection_update(item["source_line"] for item in items)
    issues = [
        entry for entry in issues
        if not (entry["action"] == "corrected" and entry["source_file"] == order_path.name
                and entry["source_line"] not in corrected_order_lines)
    ]

    source_receivables = RECEIVABLE["read_rows"](receivable_path)
    if not source_customers and order_read == 0 and not source_receivables:
        raise ValueError("Empty business dataset")
    receivables = []
    receivable_discarded = 0
    receivable_pending = 0
    corrected_receivable_lines = set()
    for _, copies in RECEIVABLE["group_by_number"](source_receivables).items():
        values = [value for _, value in copies]
        if any(value["status"] == "ESTORNADO" for value in values):
            for source, _ in copies:
                receivable_pending += 1
                issues.append(issue(receivable_path.name, source["line"], "pending", "reversal_unresolved"))
            continue
        if RECEIVABLE["differing_fields"](values):
            for source, _ in copies:
                receivable_pending += 1
                issues.append(issue(receivable_path.name, source["line"], "pending", "title_conflict"))
            continue
        source, value = copies[0]
        if not isinstance(value["emission"], date):
            for source, _ in copies:
                receivable_pending += 1
                issues.append(issue(receivable_path.name, source["line"], "pending", "invalid_receivable"))
            continue
        if value["emission"] >= CUTOFF:
            for source, _ in copies:
                receivable_discarded += 1
                issues.append(issue(receivable_path.name, source["line"], "discarded", "erp_cutoff"))
            continue
        installment = RECEIVABLE["INSTALLMENT"].fullmatch(value["installment"])
        if (not source["number"].isdigit() or int(source["number"]) > 2_147_483_647
                or not value["order"].isdigit() or not installment
                or not 0 < int(installment[1]) <= int(installment[3])
                or value["client"] not in customer_codes or not isinstance(value["value"], int)
                or value["value"] < 0 or value["value"] > 2_147_483_647
                or not isinstance(value["due"], date)
                or value["due"] < value["emission"]
                or (value["payment"] is not None and not isinstance(value["payment"], date))
                or (isinstance(value["payment"], date) and value["payment"] < value["emission"])
                or value["status"] not in {"PAGO", "EM_ABERTO", "VENCIDO"}):
            for source, _ in copies:
                receivable_pending += 1
                issues.append(issue(receivable_path.name, source["line"], "pending", "invalid_receivable"))
            continue
        status = value["status"]
        if status == "PAGO" and value["payment"] is None:
            for source, _ in copies:
                receivable_pending += 1
                issues.append(issue(receivable_path.name, source["line"], "pending", "status_ambiguous"))
            continue
        corrections = set()
        if source["client"] != value["client"]:
            corrections.add("customer_code_format")
        if source["installment"] != value["installment"]:
            corrections.add("installment_format")
        if RECEIVABLE["parse_money"](source["value"])[1]:
            corrections.add("money_format")
        if source["status"] not in RECEIVABLE["CANONICAL_STATUS_SPELLING"]:
            corrections.add("status_format")
        for field in ("emission", "due", "payment"):
            if source[field] and RECEIVABLE["parse_date"](source[field])[1] != "dd/mm/yyyy":
                corrections.add("date_format")
        if value["payment"] is not None and status != "PAGO":
            status = "PAGO"
            corrections.add("status_from_payment")
        if corrections:
            corrected_receivable_lines.add(source["line"])
            issues.extend(issue(receivable_path.name, source["line"], "corrected", reason)
                          for reason in sorted(corrections))
        receivables.append({
            "number": int(source["number"]),
            "customer_code": value["client"],
            "order_number": value["order"],
            "installment": value["installment"],
            "amount_cents": value["value"],
            "issued_on": value["emission"].isoformat(),
            "due_on": value["due"].isoformat(),
            "paid_on": value["payment"].isoformat() if value["payment"] else "",
            "status": status,
            "source_file": receivable_path.name,
            "source_line": source["line"],
        })
        for duplicate, _ in copies[1:]:
            receivable_discarded += 1
            issues.append(issue(receivable_path.name, duplicate["line"], "discarded", "duplicate_title"))

    excluded_customer_lines = {
        entry["source_line"] for entry in issues
        if entry["source_file"] == customer_path.name
        and entry["action"] in {"discarded", "pending"}
    }
    for (line, _, _), (_, status, _, _) in zip(source_customers, customer_matches, strict=True):
        if status == "cnpj_match" and line not in excluded_customer_lines:
            issues.append(issue(customer_path.name, line, "loaded", "accepted"))
    for item in items:
        issues.append(issue(order_path.name, item["source_line"], "loaded", "accepted"))
    for title in receivables:
        issues.append(issue(receivable_path.name, title["source_line"], "loaded", "accepted"))

    return {
        "orders": list(orders.values()),
        "items": items,
        "receivables": receivables,
        "issues": issues,
        "counts": {
            customer_path.name: {"read": len(source_customers), "loaded": len(source_customers) - customer_pending - customer_discarded, "discarded": customer_discarded, "pending": customer_pending, "corrected": len(corrected_customer_lines)},
            order_path.name: {"read": order_read, "loaded": len(items), "discarded": order_discarded, "pending": order_pending, "corrected": len(corrected_order_lines)},
            receivable_path.name: {"read": len(source_receivables), "loaded": len(receivables), "discarded": receivable_discarded, "pending": receivable_pending, "corrected": len(corrected_receivable_lines)},
        },
    }


def digest(path):
    hash_value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hash_value.update(chunk)
    return hash_value.hexdigest()


def snapshot_rows(snapshot_path):
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    if not isinstance(snapshot, dict) or set(snapshot) != {"customers", "products"}:
        raise ValueError("Invalid ERP snapshot")
    for key in ("customers", "products"):
        rows = snapshot[key]
        if (not isinstance(rows, list) or not rows
                or any(not isinstance(row, list) or len(row) != (4 if key == "customers" else 3)
                       or any(not isinstance(value, str) for value in row)
                       or not row[0] or not row[1]
                       for row in rows)
                or len({row[0] for row in rows}) != len(rows)):
            raise ValueError("Invalid ERP snapshot")
    return snapshot["customers"], snapshot["products"]


def fetch_snapshot(url, key, session=None):
    """Read complete customer/product references without showing ERP payloads."""
    import requests

    parts = urlsplit(url)
    if (parts.scheme not in ("http", "https") or not parts.netloc or parts.username
            or parts.password or parts.path.strip("/") or parts.query or parts.fragment
            or (parts.scheme == "http" and parts.hostname not in ("localhost", "127.0.0.1", "::1"))):
        raise ValueError("Invalid ERP endpoint")
    own_session = session is None
    session = session or requests.Session()
    try:
        result = {}
        for resource, fields in (
            ("clientes", ("codigo", "razaoSocial", "cnpj", "vendedor")),
            ("produtos", ("codigo", "descricao", "unidade")),
        ):
            rows = []
            page = 1
            expected_total = None
            while True:
                response = session.get(
                    url.rstrip("/") + "/v1/" + resource,
                    params={"pagina": page}, headers={"X-Api-Key": key},
                    timeout=30, allow_redirects=False,
                )
                if response.status_code != 200:
                    raise ValueError("ERP reference unavailable")
                payload = response.json()
                if (not isinstance(payload, dict) or type(payload.get("total")) is not int
                        or type(payload.get("totalPaginas")) is not int
                        or payload.get("pagina") != page or not isinstance(payload.get("dados"), list)
                        or payload["total"] < 0 or payload["totalPaginas"] < 0
                        or (expected_total is not None and payload["total"] != expected_total)):
                    raise ValueError("Inconsistent ERP pagination")
                expected_total = payload["total"]
                for item in payload["dados"]:
                    if not isinstance(item, dict) or any(not isinstance(item.get(field), str) for field in fields):
                        raise ValueError("Invalid ERP reference")
                    rows.append([item[field] for field in fields])
                if page >= payload["totalPaginas"]:
                    break
                if not payload["dados"]:
                    raise ValueError("Incomplete ERP page")
                page += 1
            if len(rows) != expected_total or len({row[0] for row in rows}) != len(rows):
                raise ValueError("Incomplete ERP listing")
            result["customers" if resource == "clientes" else "products"] = rows
        return result
    finally:
        if own_session:
            session.close()


def write_csv(path, fields, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="raise", lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def atomic_publish(pointer, staged):
    staged.replace(pointer)


def prepare_generation(customer_path, order_path, receivable_path, snapshot_path,
                       output_root, publish=atomic_publish, seller_mapping_path=None):
    """Stage a complete immutable generation and publish its pointer last."""
    source_paths = (customer_path, order_path, receivable_path)
    input_paths = source_paths + (snapshot_path,) + ((seller_mapping_path,) if seller_mapping_path else ())
    if len({path.name for path in input_paths}) != len(input_paths):
        raise ValueError("Input files need distinct names")
    output_root.mkdir(parents=True, exist_ok=True)
    input_hashes = {path: digest(path) for path in input_paths}
    with TemporaryDirectory(dir=output_root, prefix=".inputs-") as copy_name:
        copied = {}
        for path in input_paths:
            target = Path(copy_name) / path.name
            copy2(path, target)
            if digest(target) != input_hashes[path] or digest(path) != input_hashes[path]:
                raise ValueError("Source changed during preparation")
            copied[path] = target
        customers, products = snapshot_rows(copied[snapshot_path])
        seller_mapping = None
        if seller_mapping_path:
            seller_mapping = json.loads(copied[seller_mapping_path].read_text(encoding="utf-8"))
            if (not isinstance(seller_mapping, dict)
                    or any(not isinstance(name, str) or not isinstance(code, str)
                           for name, code in seller_mapping.items())):
                raise ValueError("Invalid seller mapping")
        cleaned = clean_sources(copied[customer_path], copied[order_path], copied[receivable_path],
                                customers, products, seller_mapping)
    if any(digest(path) != input_hashes[path] for path in input_paths):
        raise ValueError("Source changed during preparation")
    source_manifest = [
        {"path": str(path.resolve()), "name": path.name, "sha256": input_hashes[path]}
        for path in source_paths
    ]
    generations = output_root / "generations"
    generations.mkdir(exist_ok=True)
    records = {
        "orders.csv": cleaned["orders"],
        "items.csv": cleaned["items"],
        "receivables.csv": cleaned["receivables"],
        "issues.csv": sorted(cleaned["issues"], key=lambda row: (
            row["source_file"], row["source_line"], row["action"], row["reason"])),
        "counts.csv": [dict(source_file=name, **counts) for name, counts in sorted(cleaned["counts"].items())],
    }
    with TemporaryDirectory(dir=generations, prefix=".stage-") as stage_name:
        stage = Path(stage_name)
        files = {}
        for name, rows in records.items():
            path = stage / name
            write_csv(path, FIELDS[name], rows)
            files[name] = digest(path)
        data = {
            "version": 1,
            "sources": source_manifest,
            "snapshot": {"path": str(snapshot_path.resolve()), "sha256": input_hashes[snapshot_path]},
            "files": files,
        }
        if seller_mapping_path:
            data["seller_mapping"] = {
                "path": str(seller_mapping_path.resolve()), "sha256": input_hashes[seller_mapping_path],
            }
        generation = hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        manifest = {"generation": generation, **data}
        manifest_bytes = (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode()
        (stage / "manifest.json").write_bytes(manifest_bytes)
        target = generations / generation
        if target.exists():
            if (target / "manifest.json").read_bytes() != manifest_bytes:
                raise ValueError("Conflicting prepared generation")
        else:
            stage.rename(target)
    pointer_stage = output_root / ".current.json.stage"
    try:
        if any(digest(path) != input_hashes[path] for path in input_paths):
            raise ValueError("Source changed during preparation")
        pointer_stage.write_text(json.dumps({"generation": generation}) + "\n", encoding="utf-8")
        publish(output_root / "current.json", pointer_stage)
    finally:
        pointer_stage.unlink(missing_ok=True)
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description="Prepare legacy history from private files")
    parser.add_argument("--customers", type=Path, required=True)
    parser.add_argument("--orders", type=Path, required=True)
    parser.add_argument("--receivables", type=Path, required=True)
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--fetch-erp", action="store_true")
    parser.add_argument("--seller-mapping", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "data" / "history")
    args = parser.parse_args(argv)
    private_root = (ROOT / "data").resolve()
    snapshot_path = args.snapshot or (ROOT / "data" / "history" / "erp-snapshot.json")
    paths = (args.customers, args.orders, args.receivables, snapshot_path, args.output)
    if args.seller_mapping:
        paths += (args.seller_mapping,)
    if any(not path.resolve().is_relative_to(private_root) for path in paths):
        parser.error("Inputs and output must be under analysis/data")
    try:
        if args.fetch_erp:
            from dotenv import dotenv_values

            settings = dotenv_values(ROOT.parent / ".env")
            url = os.environ.get("ERP_API_URL") or settings.get("ERP_API_URL")
            key = os.environ.get("ERP_API_KEY") or settings.get("ERP_API_KEY")
            if not url or not key:
                raise ValueError("ERP configuration missing")
            snapshot = fetch_snapshot(url, key)
            snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            stage = snapshot_path.with_suffix(snapshot_path.suffix + ".stage")
            stage.write_text(json.dumps(snapshot, sort_keys=True) + "\n", encoding="utf-8")
            stage.replace(snapshot_path)
        if not snapshot_path.is_file():
            raise ValueError("ERP snapshot missing")
        manifest = prepare_generation(args.customers, args.orders, args.receivables,
                                      snapshot_path, args.output,
                                      seller_mapping_path=args.seller_mapping)
    except Exception:
        print("History preparation failed; check private inputs.", file=sys.stderr)
        return 1
    print(f"Prepared generation {manifest['generation']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
