"""Profile the legacy receivables file and reconcile it with the ERP (S1-11)."""

from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
import re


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
    paid = bool(record["payment"].strip())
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
