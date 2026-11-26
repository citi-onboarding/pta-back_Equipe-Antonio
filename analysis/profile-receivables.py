"""Profile the legacy receivables file and reconcile it with the ERP (S1-11)."""

from collections import Counter, defaultdict
import csv
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
from pathlib import Path
import re
from shutil import copy2
import sys
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit


DATE_FORMATS = (
    ("dd/mm/yyyy", r"\d{2}/\d{2}/\d{4}", "%d/%m/%Y"),
    ("yyyy-mm-dd", r"\d{4}-\d{2}-\d{2}", "%Y-%m-%d"),
    ("dd/mm/yy", r"\d{2}/\d{2}/\d{2}", "%d/%m/%y"),
    ("dd-mm-yyyy", r"\d{2}-\d{2}-\d{4}", "%d-%m-%Y"),
)
DATE_PROBLEMS = {
    "yyyy-mm-dd": "date-iso",
    "dd/mm/yy": "date-two-digit-year",
    "dd-mm-yyyy": "date-dash",
    "excel-serial": "date-excel-serial",
}
EXCEL_EPOCH = date(1899, 12, 30)
STATUSES = {
    "PAGO": "PAGO",
    "EM ABERTO": "EM_ABERTO",
    "VENCIDO": "VENCIDO",
    "ESTORNADO": "ESTORNADO",
}
CANONICAL_STATUS_SPELLING = {"Pago", "Em aberto", "Vencido", "Estornado"}
COMPARED_FIELDS = (
    "client", "order", "installment", "value", "emission", "due", "payment", "status",
)
INSTALLMENT = re.compile(r"\s*(\d+)\s*(/|de)\s*(\d+)\s*")
CUTOFF = date(2026, 10, 1)
NOVEMBER = date(2026, 11, 1)
HEADER = [
    "id_titulo", "id_cliente", "num_pedido", "parcela", "valor",
    "data_emissao", "data_vencimento", "data_pagamento", "status",
]
FIELDS = (
    "number", "client", "order", "installment", "value",
    "emission", "due", "payment", "status",
)
ERP_STATUSES = {"PAGO", "EM_ABERTO", "VENCIDO"}
PAGE_SIZE = 50
MAX_RETRY_AFTER_SECONDS = 60
# DistriLux works on Recife time, UTC-3 all year.
RECIFE = timezone(timedelta(hours=-3))


def parse_date(raw):
    text = raw.strip()
    if re.fullmatch(r"\d{5}", text):
        return EXCEL_EPOCH + timedelta(days=int(text)), "excel-serial"
    for name, pattern, layout in DATE_FORMATS:
        if re.fullmatch(pattern, text):
            return datetime.strptime(text, layout).date(), name
    raise ValueError("Unknown date format")


def parse_money(raw):
    text = raw.strip()
    issues = set()
    if text.startswith("R$"):
        issues.add("value-currency-symbol")
        text = text[2:].strip()
    if text.startswith("-"):
        issues.add("value-negative")
    if re.fullmatch(r"-?\d{1,3}(\.\d{3})*,\d{2}|-?\d+,\d{2}", text):
        amount = Decimal(text.replace(".", "").replace(",", "."))
    elif re.fullmatch(r"-?\d+\.\d{2}", text):
        issues.add("value-dot-decimal")
        amount = Decimal(text)
    else:
        raise ValueError("Unknown money format")
    return int(amount * 100), issues


def parse_status(raw):
    key = " ".join(raw.split()).upper()
    if key not in STATUSES:
        raise ValueError("Unknown status")
    return STATUSES[key]


def optional_date(raw):
    try:
        return parse_date(raw)[0]
    except ValueError:
        return None


def reference_date(records):
    payments = [optional_date(record["payment"]) for record in records]
    return max(day for day in payments if day is not None)


def normalize_client(raw):
    text = raw.strip().upper()
    match = re.fullmatch(r"C(\d{1,4})", text)
    return f"C{int(match[1]):04d}" if match else text


def normalize_installment(raw):
    match = INSTALLMENT.fullmatch(raw)
    return f"{int(match[1])}/{int(match[3])}" if match else raw


def normalized(record):
    """Return comparable field values, or the raw text when a field is invalid."""
    values = {}
    for field in COMPARED_FIELDS:
        raw = record[field]
        try:
            if field == "payment" and not raw.strip():
                values[field] = None
            elif field in ("emission", "due", "payment"):
                values[field] = parse_date(raw)[0]
            elif field == "value":
                values[field] = parse_money(raw)[0]
            elif field == "status":
                values[field] = parse_status(raw)
            elif field == "client":
                values[field] = normalize_client(raw)
            elif field == "installment":
                values[field] = normalize_installment(raw)
            else:
                values[field] = raw.strip()
        except ValueError:
            values[field] = raw
    return values


def date_problems(record):
    problems = []
    parsed = {}
    for field in ("emission", "due", "payment"):
        raw = record[field]
        if field == "payment" and not raw.strip():
            parsed[field] = None
            continue
        try:
            parsed[field], name = parse_date(raw)
        except ValueError:
            problems.append(("date-invalid", record["line"], f"{field} {raw!r}"))
            parsed[field] = None
            continue
        if name in DATE_PROBLEMS:
            problems.append((DATE_PROBLEMS[name], record["line"], f"{field} {raw!r}"))
    emission, due, payment = parsed["emission"], parsed["due"], parsed["payment"]
    if emission and due and due < emission:
        problems.append(("due-before-emission", record["line"], f"{record['due']!r}"))
    if emission and payment and payment < emission:
        problems.append(
            ("payment-before-emission", record["line"], f"{record['payment']!r}")
        )
    return problems


def status_problems(record, reference):
    line, raw = record["line"], record["status"]
    try:
        status = parse_status(raw)
    except ValueError:
        return [("status-invalid", line, repr(raw))]
    problems = []
    if raw not in CANONICAL_STATUS_SPELLING:
        problems.append(("status-spelling", line, repr(raw)))
    if status == "ESTORNADO":
        problems.append(("status-reversal", line, repr(raw)))
    payment = record["payment"].strip()
    if payment and optional_date(payment) is None:
        return problems  # reported as date-invalid; the status cannot be compared with it
    paid = bool(payment)
    due = optional_date(record["due"])
    if status in ("EM_ABERTO", "VENCIDO") and paid:
        problems.append(("status-unpaid-with-payment", line, repr(raw)))
    elif status == "PAGO" and not paid:
        problems.append(("status-paid-without-payment", line, repr(raw)))
    elif status == "EM_ABERTO" and due and due < reference:
        problems.append(("status-open-past-due", line, f"due {record['due']!r}"))
    elif status == "VENCIDO" and due and due >= reference:
        problems.append(("status-overdue-not-due", line, f"due {record['due']!r}"))
    return problems


def value_problems(record):
    try:
        _, issues = parse_money(record["value"])
    except ValueError:
        return [("value-invalid", record["line"], repr(record["value"]))]
    return [(issue, record["line"], repr(record["value"])) for issue in sorted(issues)]


def identity_problems(record):
    problems = []
    line, client = record["line"], record["client"]
    if not client.strip():
        problems.append(("client-missing", line, "empty"))
    elif not re.fullmatch(r"C\d{4}", client):
        problems.append(("client-format", line, repr(client)))
    installment = record["installment"]
    match = INSTALLMENT.fullmatch(installment)
    if not match or not 0 < int(match[1]) <= int(match[3]):
        problems.append(("installment-invalid", line, repr(installment)))
    elif not re.fullmatch(r"[1-9]\d*/[1-9]\d*", installment):
        problems.append(("installment-format", line, repr(installment)))
    return problems


def group_by_number(records):
    groups = defaultdict(list)
    for record in records:
        groups[record["number"].strip()].append((record, normalized(record)))
    return groups


def differing_fields(values):
    return [
        field for field in COMPARED_FIELDS
        if any(value[field] != values[0][field] for value in values)
    ]


def duplicate_problems(records):
    problems = []
    for number, copies in group_by_number(records).items():
        if len(copies) < 2:
            continue
        lines = ", ".join(str(record["line"]) for record, _ in copies)
        detail = f"title {number} on lines {lines}"
        values = [value for _, value in copies]
        differing = differing_fields(values)
        if any(value["status"] == "ESTORNADO" for value in values):
            kind = "duplicate-reversal"
        elif differing:
            kind = "duplicate-conflicting"
            detail += " differs in " + ", ".join(differing)
        else:
            kind = "duplicate-identical"
        problems.append((kind, copies[0][0]["line"], detail))
    return problems


def find_problems(records):
    """Return (kind, source line, detail) for every irregularity in the file."""
    reference = reference_date(records)
    problems = []
    for record in records:
        problems.extend(date_problems(record))
        problems.extend(value_problems(record))
        problems.extend(status_problems(record, reference))
        problems.extend(identity_problems(record))
    problems.extend(duplicate_problems(records))
    return problems


def file_titles(records):
    """Group rows by title number, leaving out reversal rows and unreadable emissions."""
    readable = []
    for record in records:
        values = normalized(record)
        if values["status"] != "ESTORNADO" and isinstance(values["emission"], date):
            readable.append(record)
    titles = {}
    for number, copies in group_by_number(readable).items():
        titles[number] = {
            "record": copies[0][0],
            "values": copies[0][1],
            "lines": tuple(record["line"] for record, _ in copies),
            "copies": [value for _, value in copies],
            "conflicting": bool(differing_fields([value for _, value in copies])),
        }
    return titles


def erp_values(item):
    return {
        "client": item["cliente"],
        "order": str(item["pedidoErp"]),
        "installment": normalize_installment(item["parcela"]),
        "value": item["valorCentavos"],
        "emission": date.fromisoformat(item["emissao"]),
        "due": date.fromisoformat(item["vencimento"]),
        "payment": date.fromisoformat(item["pagamento"]) if item["pagamento"] else None,
        "status": item["status"],
        "updated": item["atualizadoEm"][:10],
    }


def explain_difference(field, mine, theirs, reference):
    if field == "client":
        if not mine["client"]:
            return "client missing in the file"
        if mine["client"] == theirs["client"]:
            return "client code format only"
        return "different client"
    if field not in ("payment", "status"):
        return "unexplained"
    if theirs["payment"] and not mine["payment"] and theirs["payment"] > reference:
        return "paid after the file reference date"
    if (field == "status" and mine["payment"] and mine["payment"] == theirs["payment"]
            and theirs["status"] == "PAGO"):
        return "already outdated in the file"
    if (field == "status" and mine["status"] == "EM_ABERTO" and theirs["status"] == "VENCIDO"
            and not mine["payment"] and not theirs["payment"]):
        if not isinstance(mine["due"], date):
            return "unexplained"
        if mine["due"] >= reference:
            return "fell due after the file reference date"
        return "already outdated in the file"
    return "unexplained"


def compare_october(records, items, reference):
    """Reconcile titles emitted in October 2026 by number and value."""
    titles = {
        number: title for number, title in file_titles(records).items()
        if CUTOFF <= title["values"]["emission"] < NOVEMBER
    }
    erp = {str(item["numero"]): erp_values(item) for item in items}
    erp_october = {
        number for number, values in erp.items() if CUTOFF <= values["emission"] < NOVEMBER
    }
    result = {
        "file_titles": len(titles),
        "erp_titles": len(erp_october),
        "matching": 0,
        "value_mismatches": [],
        "file_only": [],
        "erp_only": [
            (number, erp[number]["emission"].isoformat(), erp[number]["updated"])
            for number in sorted(erp_october - titles.keys(), key=int)
        ],
        "ambiguous": [],
        "differences": [],
    }
    for number, title in titles.items():
        line = title["lines"][0]
        if title["conflicting"]:
            result["ambiguous"].append((number, title["lines"]))
            continue
        theirs = erp.get(number)
        if theirs is None:
            result["file_only"].append((number, line))
            continue
        mine = title["values"]
        if mine["value"] == theirs["value"]:
            result["matching"] += 1
        else:
            result["value_mismatches"].append((number, line, mine["value"], theirs["value"]))
        for field in COMPARED_FIELDS:
            file_value = title["record"]["client"].strip() if field == "client" else mine[field]
            if field != "value" and file_value != theirs[field]:
                reason = explain_difference(field, mine, theirs, reference)
                result["differences"].append(
                    (field, number, line, file_value, theirs[field], reason)
                )
    return result


def open_before_october(records, reference, erp_numbers, as_of=None):
    """Summarize titles emitted before October 2026 that have no payment date."""
    result = {
        "rows": 0,
        "titles": 0,
        "total_cents": 0,
        "by_status": Counter(),
        "status_claims": 0,
        "overdue_at_reference": (0, 0),
        "not_due_at_reference": (0, 0),
        "overdue_customers_at_reference": 0,
        "overdue_as_of": None,
        "ambiguous": [],
        "unreadable": [],
        "reversals": [],
        "in_erp": [],
    }
    overdue_clients, as_of_clients = set(), set()
    as_of_titles = as_of_cents = 0
    titles = file_titles(records)
    for record in records:
        values = normalized(record)
        number, line = record["number"].strip(), record["line"]
        if not isinstance(values["emission"], date):
            if not isinstance(values["payment"], date) and values["status"] != "ESTORNADO":
                result["unreadable"].append(line)
        elif values["status"] == "ESTORNADO" and values["emission"] < CUTOFF:
            originals = titles[number]["lines"] if number in titles else ()
            result["reversals"].append((number, line, values["value"], originals))
    for number, title in titles.items():
        values = title["values"]
        if values["emission"] >= CUTOFF:
            continue
        if values["status"] in ("EM_ABERTO", "VENCIDO"):
            result["status_claims"] += 1
        if all(isinstance(copy["payment"], date) for copy in title["copies"]):
            continue
        if title["conflicting"]:
            result["ambiguous"].append((number, title["lines"]))
            continue
        if (not isinstance(values["value"], int) or not isinstance(values["due"], date)
                or values["payment"] is not None):
            result["unreadable"].extend(title["lines"])
            continue
        result["rows"] += len(title["lines"])
        result["titles"] += 1
        result["total_cents"] += values["value"]
        result["by_status"][values["status"]] += 1
        bucket = "overdue_at_reference" if values["due"] < reference else "not_due_at_reference"
        count, cents = result[bucket]
        result[bucket] = (count + 1, cents + values["value"])
        if values["due"] < reference and values["client"]:
            overdue_clients.add(values["client"])
        if as_of is not None and values["due"] < as_of:
            as_of_titles += 1
            as_of_cents += values["value"]
            if values["client"]:
                as_of_clients.add(values["client"])
        if number in erp_numbers:
            result["in_erp"].append(number)
    result["unreadable"].sort()
    result["overdue_customers_at_reference"] = len(overdue_clients)
    if as_of is not None:
        result["overdue_as_of"] = (as_of, as_of_titles, as_of_cents, len(as_of_clients))
    return result


class DiagnosisError(Exception):
    """A failure whose message is safe to show: it never carries keys or payloads."""


def read_rows(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, delimiter=";")
        if next(reader, None) != HEADER:
            raise DiagnosisError("Unexpected header in the receivables file")
        records = []
        for values in reader:
            if not any(value.strip() for value in values):
                continue
            if len(values) != len(HEADER):
                raise DiagnosisError(f"Line {reader.line_num} has {len(values)} fields")
            records.append({"line": reader.line_num, **dict(zip(FIELDS, values))})
        return records


def erp_settings(env_path):
    from dotenv import dotenv_values

    settings = dotenv_values(env_path) if env_path.is_file() else {}
    url, key = settings.get("ERP_API_URL"), settings.get("ERP_API_KEY")
    if not url:
        raise DiagnosisError("ERP_API_URL is missing from .env")
    if not key:
        raise DiagnosisError("ERP_API_KEY is missing from .env")
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise DiagnosisError("ERP_API_URL must be an http or https address")
    if parts.scheme == "http" and parts.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise DiagnosisError("ERP_API_URL must use HTTPS outside localhost")
    if parts.path.strip("/") or parts.query or parts.fragment:
        raise DiagnosisError(
            "ERP_API_URL must not contain a path; use the API address, such as https://host"
        )
    return f"{parts.scheme}://{parts.netloc}", key


def is_iso_date(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return False
    try:
        date.fromisoformat(value)
    except (TypeError, ValueError):
        return False
    return True


def valid_receivable(item):
    return (
        isinstance(item, dict)
        and type(item.get("numero")) is int
        and isinstance(item.get("cliente"), str) and bool(item["cliente"])
        and type(item.get("pedidoErp")) is int
        and isinstance(item.get("parcela"), str)
        and type(item.get("valorCentavos")) is int
        and is_iso_date(item.get("emissao"))
        and is_iso_date(item.get("vencimento"))
        and (item.get("pagamento") is None or is_iso_date(item.get("pagamento")))
        and item.get("status") in ERP_STATUSES
        and isinstance(item.get("atualizadoEm"), str)
    )


def retry_delay(response):
    value = response.headers.get("Retry-After", "")
    if response.status_code in (429, 503) and value.isdigit():
        seconds = int(value)
        if seconds <= MAX_RETRY_AFTER_SECONDS:
            return seconds
    return None


def get_page(session, url, key, page, sleep):
    for attempt in (1, 2):
        response = session.get(
            url + "/v1/titulos",
            params={"pagina": page, "tamanho": PAGE_SIZE},
            headers={"X-Api-Key": key},
            timeout=60,
            allow_redirects=False,
        )
        if response.status_code == 200:
            return response.json()
        delay = retry_delay(response)
        if attempt == 2 or delay is None:
            raise DiagnosisError(f"ERP returned HTTP {response.status_code}")
        sleep(delay)


def fetch_receivables(url, key, sleep=time.sleep):
    """Download every ERP receivable, validating the envelope and each item."""
    import requests

    receivables = []
    page, expected_total = 1, None
    with requests.Session() as session:
        while True:
            payload = get_page(session, url, key, page, sleep)
            if not isinstance(payload, dict):
                raise DiagnosisError("Invalid ERP page")
            total, pages = payload.get("total"), payload.get("totalPaginas")
            if (payload.get("pagina") != page or not isinstance(payload.get("dados"), list)
                    or type(total) is not int or type(pages) is not int
                    or total < 0 or pages < 0
                    or expected_total not in (None, total)):
                raise DiagnosisError("Inconsistent ERP pagination")
            expected_total = total
            for item in payload["dados"]:
                if not valid_receivable(item):
                    raise DiagnosisError("Invalid ERP receivable")
                receivables.append(item)
            if len(receivables) > total:
                raise DiagnosisError("Inconsistent ERP pagination")
            if page >= pages:
                break
            if not payload["dados"]:
                raise DiagnosisError("Incomplete ERP page")
            page += 1
    numbers = {item["numero"] for item in receivables}
    if len(receivables) != expected_total or len(numbers) != expected_total:
        raise DiagnosisError("Incomplete ERP listing")
    return receivables


def money(cents):
    sign = "-" if cents < 0 else ""
    whole, fraction = divmod(abs(cents), 100)
    return f"R$ {sign}{whole:,}".replace(",", ".") + f",{fraction:02d}"


PROBLEM_GROUPS = (
    ("Dates", (
        ("date-iso", "Date written as yyyy-mm-dd instead of dd/mm/yyyy"),
        ("date-two-digit-year", "Date with a two-digit year (dd/mm/yy)"),
        ("date-dash", "Date written as dd-mm-yyyy"),
        ("date-excel-serial", "Date stored as an Excel serial number"),
        ("date-invalid", "Date that cannot be read"),
        ("due-before-emission", "Due date before the emission date"),
        ("payment-before-emission", "Payment date before the emission date"),
    )),
    ("Values", (
        ("value-currency-symbol", "Value with the R$ symbol"),
        ("value-dot-decimal", "Value with a dot as decimal separator"),
        ("value-negative", "Negative value"),
        ("value-invalid", "Value that cannot be read"),
    )),
    ("Outdated or inconsistent status", (
        ("status-unpaid-with-payment", "Open or overdue status, but a payment date is filled in"),
        ("status-open-past-due", "Open status, no payment, due before the file reference date"),
        ("status-paid-without-payment", "Paid status without a payment date"),
        ("status-overdue-not-due", "Overdue status, but due on or after the file reference date"),
        ("status-reversal", "Reversal status (Estornado), which the ERP does not use"),
        ("status-spelling", "Status with a different letter case or extra spaces"),
        ("status-invalid", "Status that cannot be read"),
    )),
    ("Duplicates", (
        ("duplicate-identical", "Same title number repeated with the same content"),
        ("duplicate-conflicting", "Same title number repeated with different content"),
        ("duplicate-reversal", "Paid title repeated by a reversal row"),
    )),
    ("Customer and installment", (
        ("client-missing", "Customer code missing"),
        ("client-format", "Customer code outside the C0000 pattern"),
        ("installment-format", "Installment outside the n/t pattern"),
        ("installment-invalid", "Installment that cannot be read"),
    )),
)
REASONS = (
    "paid after the file reference date",
    "fell due after the file reference date",
    "already outdated in the file",
    "client code format only",
    "client missing in the file",
    "different client",
    "unexplained",
)


def show(value):
    if isinstance(value, date):
        return value.isoformat()
    return "empty" if value in (None, "") else str(value)


def problem_rows(records, problems):
    sizes = {
        copies[0][0]["line"]: len(copies) for copies in group_by_number(records).values()
    }
    by_kind = defaultdict(list)
    for kind, line, detail in problems:
        by_kind[kind].append((line, detail))
    lines = []
    for group, kinds in PROBLEM_GROUPS:
        lines.extend([
            "", f"### {group}", "",
            "| Problem | Occurrences | Rows | Meaning | Examples (line: value) |",
            "| --- | ---: | ---: | --- | --- |",
        ])
        for kind, meaning in kinds:
            found = by_kind.get(kind, [])
            if kind.startswith("duplicate-"):
                rows = sum(sizes[line] for line, _ in found)
            else:
                rows = len({line for line, _ in found})
            examples = "; ".join(f"{line}: {detail}" for line, detail in found[:3]) or "-"
            lines.append(f"| {kind} | {len(found)} | {rows} | {meaning} | {examples} |")
    return lines


def table_or_none(header, rows):
    if not rows:
        return ["None."]
    columns = header.count("|") - 1
    return [header, "|" + " --- |" * columns, *rows]


def october_section(october):
    mismatches = october["value_mismatches"]
    not_matching = (
        len(mismatches) + len(october["file_only"]) + len(october["erp_only"])
        + len(october["ambiguous"])
    )
    lines = [
        "",
        "## 2. October 2026: file against ERP",
        "",
        "Titles emitted from 2026-10-01 to 2026-10-31 are matched by title number "
        "(`id_titulo` = `numero`) and compared in cents.",
        "",
        "| Measure | Titles |",
        "| --- | ---: |",
        f"| October titles in the file | {october['file_titles']} |",
        f"| October titles in the ERP | {october['erp_titles']} |",
        f"| Same number and same value | {october['matching']} |",
        f"| Same number, different value | {len(mismatches)} |",
        f"| In the file only | {len(october['file_only'])} |",
        f"| In the ERP only | {len(october['erp_only'])} |",
        f"| Conflicting copies in the file | {len(october['ambiguous'])} |",
        "",
        f"Titles that do not match: {not_matching}.",
        "",
        "### Different value",
        "",
        *table_or_none("| Title | Line | File | ERP |", [
            f"| {number} | {line} | {money(mine)} | {money(theirs)} |"
            for number, line, mine, theirs in mismatches
        ]),
        "",
        "### In the file only",
        "",
        *table_or_none("| Title | Line |", [
            f"| {number} | {line} |" for number, line in october["file_only"]
        ]),
        "",
        "### In the ERP only",
        "",
        *table_or_none("| Title | Emission | Last updated in the ERP |", [
            f"| {number} | {emission} | {updated} |"
            for number, emission, updated in october["erp_only"]
        ]),
        "",
        "### Conflicting copies in the file",
        "",
        *table_or_none("| Title | Lines |", [
            f"| {number} | {', '.join(map(str, rows))} |"
            for number, rows in october["ambiguous"]
        ]),
        "",
        "### Other differences in titles found on both sides",
        "",
    ]
    grouped = defaultdict(list)
    for field, number, line, mine, theirs, reason in october["differences"]:
        grouped[(field, reason)].append((number, line, mine, theirs))
    ordered = sorted(
        grouped.items(),
        key=lambda item: (COMPARED_FIELDS.index(item[0][0]), REASONS.index(item[0][1])),
    )
    lines.extend(table_or_none("| Field | Reason | Titles | Example (title, line: file → ERP) |", [
        f"| {field} | {reason} | {len(found)} | "
        f"{found[0][0]}, line {found[0][1]}: {show(found[0][2])} → {show(found[0][3])} |"
        for (field, reason), found in ordered
    ]))
    return lines


def as_of_rows(overdue):
    if overdue is None:
        return []
    day, titles, cents, customers = overdue
    return [
        f"| Due before the run date ({day.isoformat()}), if still unpaid "
        f"| {titles} titles, {customers} customers ({money(cents)}) |"
    ]


def old_open_section(old):
    overdue, not_due = old["overdue_at_reference"], old["not_due_at_reference"]
    reversal_total = sum(cents for _, _, cents, _ in old["reversals"])
    return [
        "",
        "## 3. Installments emitted before 2026-10-01 without payment",
        "",
        "A title is open when its payment date is empty. The status column is not used "
        "for this, because it contradicts the payment date in many rows (section 1). "
        "Each title number counts once; reversal rows are left out.",
        "",
        "| Measure | Value |",
        "| --- | ---: |",
        f"| Titles without payment | {old['titles']} |",
        f"| Rows, counting duplicate copies | {old['rows']} |",
        f"| Sum | {money(old['total_cents'])} |",
        f"| Due before the file reference date | {overdue[0]} ({money(overdue[1])}) |",
        f"| Due on or after the file reference date | {not_due[0]} ({money(not_due[1])}) |",
        "| Customers with titles due before the file reference date "
        f"| {old['overdue_customers_at_reference']} |",
        *as_of_rows(old["overdue_as_of"]),
        f"| Titles the status column alone would call open | {old['status_claims']} |",
        f"| Titles with conflicting copies, left out | {len(old['ambiguous'])} |",
        f"| Unreadable rows, left out | {len(old['unreadable'])} |",
        f"| Titles also present in the ERP | {len(old['in_erp'])} |",
        "",
        *table_or_none("| Status in the file | Titles |", [
            f"| {status} | {count} |" for status, count in sorted(old["by_status"].items())
        ]),
        "",
        "### Reversal rows",
        "",
        *table_or_none("| Title | Line | Value | Lines of the same title |", [
            f"| {number} | {line} | {money(cents)} | {', '.join(map(str, originals)) or '-'} |"
            for number, line, cents, originals in old["reversals"]
        ]),
        "",
        f"Reversals add up to {money(reversal_total)}. The file does not say whether a "
        "reversal cancels the title or undoes its payment, so they stay out of the sum "
        "until finance decides.",
    ]


def render_report(records, problems, october, old, reference, downloaded_at, erp_count):
    affected = {line for _, line, _ in problems}
    for copies in group_by_number(records).values():
        if len(copies) > 1:
            affected.update(record["line"] for record, _ in copies)
    lines = [
        "# Receivables profile (S1-11)",
        "",
        "Generated by `analysis/profile-receivables.py` from `analysis/data/titulos.csv` "
        f"and from `GET /v1/titulos`, downloaded from the ERP at {downloaded_at} "
        f"({erp_count} titles, saved in `analysis/data/erp-receivables.json`).",
        "",
        f"File reference date: {reference.isoformat()}. It is the latest payment date in "
        "the file; payments made after it do not appear in the file.",
        "",
        "## Answers",
        "",
        f"1. **Do the October titles match the ERP?** {october['matching']} of "
        f"{october['file_titles']} October titles in the file have the same number and the "
        f"same value in the ERP. {len(october['value_mismatches'])} differ in value, "
        f"{len(october['file_only'])} are missing from the ERP, "
        f"{len(october['erp_only'])} ERP titles are missing from the file, and "
        f"{len(october['ambiguous'])} have conflicting copies in the file. "
        "Section 2 explains every other difference.",
        "2. **How many installments emitted before 2026-10-01 are still open, and how "
        f"much do they add up to?** {old['titles']} titles "
        f"({old['rows']} rows, counting duplicate copies), adding up to "
        f"{money(old['total_cents'])}, according to the file. "
        f"{len(old['reversals'])} reversal rows are listed apart and are not in the sum. "
        "Whether these titles count toward the credit limit, and whether an overdue one "
        "blocks new orders, is a finance decision.",
        "",
        "## 1. Problems in the original file",
        "",
        "| Measure | Count |",
        "| --- | ---: |",
        f"| Rows read | {len(records)} |",
        f"| Distinct title numbers | {len(group_by_number(records))} |",
        f"| Rows with at least one problem | {len(affected)} |",
        "",
        "Occurrences count cells for dates and groups of copies for duplicates. "
        "Rows count the source rows involved. Line numbers refer to `titulos.csv`, "
        "where line 1 is the header.",
        *problem_rows(records, problems),
        *october_section(october),
        *old_open_section(old),
        "",
        "## Pending decisions",
        "",
        "- Finance: do the open titles emitted before 2026-10-01 count toward the credit "
        "limit, and which source is authoritative for them?",
        "- Finance: since the kickoff of 2026-11-25, an overdue title blocks a new order "
        "even with available credit. Do the overdue titles emitted before 2026-10-01, "
        "which the ERP does not list, block new orders too? Section 3 shows how many "
        "customers this affects.",
        "- Finance: does a reversal reopen the title or cancel it?",
        "",
        "## Method and limits",
        "",
        "- The file is read as text and no cell is corrected by hand. Dates are read as "
        "dd/mm/yyyy, yyyy-mm-dd, dd/mm/yy, dd-mm-yyyy or Excel serial numbers; values as "
        "Brazilian or dot-decimal amounts, converted to cents.",
        "- The file shows the situation on its reference date. Titles paid after that "
        "date still look open in the file, and the ERP only lists titles emitted since "
        "2026-10-01, so it cannot confirm the older ones.",
        "- Each run downloads the ERP again, so section 2 can change as the ERP changes.",
    ]
    return "\n".join(lines) + "\n"


def publish_outputs(download_path, download_text, report_path, report_text):
    """Check both targets, stage both files, then replace them; restore on failure."""
    for target in (download_path, report_path):
        if target.exists() and not target.is_file():
            raise DiagnosisError(f"Output path is not a regular file: {target.name}")
        if not target.parent.is_dir():
            raise DiagnosisError(f"Output directory is unavailable: {target.name}")
    writing = download_path
    try:
        with TemporaryDirectory(
            dir=download_path.parent, prefix=".erp-receivables-"
        ) as download_dir:
            writing = report_path
            with TemporaryDirectory(
                dir=report_path.parent, prefix=".receivables-report-"
            ) as report_dir:
                staged_download = Path(download_dir) / download_path.name
                staged_report = Path(report_dir) / report_path.name
                writing = download_path
                staged_download.write_text(download_text, encoding="utf-8", newline="\n")
                writing = report_path
                staged_report.write_text(report_text, encoding="utf-8", newline="\n")
                backup = Path(download_dir) / "previous.json"
                writing = download_path
                if download_path.exists():
                    copy2(download_path, backup)
                staged_download.replace(download_path)
                try:
                    writing = report_path
                    staged_report.replace(report_path)
                except OSError:
                    if backup.exists():
                        backup.replace(download_path)
                    else:
                        download_path.unlink()
                    raise
    except OSError:
        raise DiagnosisError(f"Could not write output: {writing.name}") from None


def main():
    analysis = Path(__file__).resolve().parent
    data, reports = analysis / "data", analysis / "reports"
    url, key = erp_settings(analysis.parent / ".env")
    records = read_rows(data / "titulos.csv")
    receivables = fetch_receivables(url, key)
    downloaded_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    reference = reference_date(records)
    report = render_report(
        records,
        find_problems(records),
        compare_october(records, receivables, reference),
        open_before_october(
            records,
            reference,
            {str(item["numero"]) for item in receivables},
            as_of=datetime.now(RECIFE).date(),
        ),
        reference,
        downloaded_at,
        len(receivables),
    )
    publish_outputs(
        data / "erp-receivables.json",
        json.dumps({"downloadedAt": downloaded_at, "receivables": receivables}, indent=2) + "\n",
        reports / "receivables-profile.md",
        report,
    )
    print("Report written to analysis/reports/receivables-profile.md")


if __name__ == "__main__":
    try:
        main()
    except DiagnosisError as error:
        sys.exit(f"Receivables diagnosis failed: {error}")
    except Exception:
        sys.exit(
            "Receivables diagnosis failed. Check titulos.csv, the .env settings "
            "and the ERP availability."
        )
