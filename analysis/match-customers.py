"""Match legacy spreadsheet rows to official ERP customers."""

from collections import Counter, defaultdict
import csv
from pathlib import Path
from shutil import copy2
from tempfile import TemporaryDirectory
import sys
import re
import unicodedata


CNPJ_LENGTH = 14


def normalize_cnpj(value):
    if value is None:
        return ""
    if not isinstance(value, bool) and (
        isinstance(value, int) or (isinstance(value, float) and value.is_integer())
    ):
        return f"{int(value):0{CNPJ_LENGTH}d}"
    return re.sub(r"[^0-9]", "", str(value))


COMPANY_SUFFIXES = {"ltda", "me", "epp", "eireli", "sa"}


def normalize_name(value):
    text = unicodedata.normalize("NFKD", (value or "").casefold())
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = re.sub(r"\bconst\.(?=\s|$)", "construtora", text)
    text = re.sub(r"\bs\s*[./]\s*a\b\.?", "sa", text)
    words = re.sub(r"[^\w\s]|_", " ", text).split()
    end = len(words)
    while end > 1 and words[end - 1] in COMPANY_SUFFIXES:
        end -= 1
    return " ".join(words[:end])


def classify_match(digits, codes, candidates):
    if len(codes) == 1:
        return "cnpj_match", next(iter(codes)), ""
    if len(codes) > 1 or len(candidates) > 1:
        return "unmatched", None, "Multiple ERP candidates"
    invalid = bool(digits) and len(digits) != CNPJ_LENGTH
    if not candidates:
        return "unmatched", None, "Invalid CNPJ" if invalid else "No ERP candidate"

    candidate_code, candidate_cnpj = next(iter(candidates))
    if invalid:
        return "name_review", candidate_code, "Invalid CNPJ"
    if digits and candidate_cnpj:
        return "unmatched", None, "Conflicting CNPJ"
    return "name_review", candidate_code, "Name requires confirmation"


def analyze_rows(rows, customers):
    """Return one match per input row and groups of duplicate source lines."""
    by_cnpj = defaultdict(set)
    by_name = defaultdict(set)
    for code, name, cnpj in customers:
        digits = normalize_cnpj(cnpj)
        if digits:
            by_cnpj[digits].add(code)
        normalized_name = normalize_name(name)
        if normalized_name:
            by_name[normalized_name].add((code, digits))

    cnpj_lines = defaultdict(list)
    name_lines = defaultdict(list)
    names_missing_cnpj = set()
    mapping = []
    for line, name, cnpj in rows:
        digits = normalize_cnpj(cnpj)
        normalized_name = normalize_name(name)
        if digits:
            cnpj_lines[digits].append(line)
        elif normalized_name:
            names_missing_cnpj.add(normalized_name)
        if normalized_name:
            name_lines[normalized_name].append(line)

        codes = by_cnpj.get(digits, ())
        candidates = by_name.get(normalized_name, ())
        status, code, reason = classify_match(digits, codes, candidates)
        mapping.append((line, status, code, reason))

    duplicates = [
        ("cnpj", tuple(lines)) for lines in cnpj_lines.values() if len(lines) > 1
    ]
    duplicates.extend(
        ("name", tuple(lines))
        for name, lines in name_lines.items()
        if name in names_missing_cnpj and len(lines) > 1
    )
    return mapping, duplicates


def diagnose_customers(rows, customers):
    detailed, duplicates = analyze_rows(rows, customers)
    return [row[:3] for row in detailed], duplicates


def read_rows(path):
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        records = workbook["Clientes"].iter_rows(values_only=True)
        for header_line, header in enumerate(records, 1):
            if "Razão Social" in header and "CNPJ" in header:
                break
        else:
            raise ValueError("Missing customer spreadsheet headers")
        name_index, cnpj_index = header.index("Razão Social"), header.index("CNPJ")
        rows = []
        for line, values in enumerate(records, header_line + 1):
            name, cnpj = values[name_index], values[cnpj_index]
            # Footer rows such as "TOTAL" fill neither identifying column.
            if any(value is not None and str(value).strip() for value in (name, cnpj)):
                rows.append((line, name, cnpj))
        return rows
    finally:
        workbook.close()


def fetch_customers(url, key):
    import requests

    customers = []
    page = 1
    expected_total = None
    with requests.Session() as session:
        while True:
            response = session.get(
                url.rstrip("/") + "/v1/clientes", params={"pagina": page},
                headers={"X-Api-Key": key}, timeout=30, allow_redirects=False,
            )
            if response.status_code != 200:
                raise ValueError(f"ERP returned HTTP {response.status_code}")
            payload = response.json()
            total, pages = payload["total"], payload["totalPaginas"]
            if (payload["pagina"] != page or not isinstance(payload["dados"], list)
                    or type(total) is not int or type(pages) is not int
                    or total < 0 or pages < 0
                    or (expected_total is not None and total != expected_total)):
                raise ValueError("Inconsistent ERP pagination")
            expected_total = total
            for item in payload["dados"]:
                code, name, cnpj = item["codigo"], item["razaoSocial"], item.get("cnpj")
                if not isinstance(code, str) or not code or not isinstance(name, str):
                    raise ValueError("Invalid ERP customer")
                if cnpj is not None and not isinstance(cnpj, str):
                    raise ValueError("Invalid ERP CNPJ")
                customers.append((code, name, cnpj))
            if page >= pages:
                break
            if not payload["dados"]:
                raise ValueError("Incomplete ERP page")
            page += 1
    if len(customers) != total or len({code for code, _, _ in customers}) != total:
        raise ValueError("Incomplete ERP listing")
    return customers


def main():
    from dotenv import dotenv_values

    analysis = Path(__file__).resolve().parent
    data = analysis / "data"
    env_path = analysis.parent / ".env"
    settings = dotenv_values(env_path)
    for name in ("ERP_API_URL", "ERP_API_KEY"):
        if not settings.get(name):
            raise KeyError(f"{name} is missing from {env_path}")
    spreadsheet = data / "Clientes - Comercial.xlsx"
    if not spreadsheet.is_file():
        raise FileNotFoundError(f"Customer spreadsheet not found at {spreadsheet}")
    rows = read_rows(spreadsheet)
    customers = fetch_customers(settings["ERP_API_URL"], settings["ERP_API_KEY"])
    mapping, duplicates = analyze_rows(rows, customers)
    counts = Counter(status for _, status, _, _ in mapping)
    report = [
        "# Customer matching diagnosis", "",
        f"Spreadsheet rows: {len(rows)}. ERP customers: {len(customers)}.", "",
        "| Status | Rows |", "| --- | ---: |",
    ]
    for status in ("cnpj_match", "name_review", "unmatched"):
        report.append(f"| {status} | {counts[status]} |")
    report.extend(["", "## Duplicate spreadsheet rows", ""])
    for kind, lines in duplicates:
        report.append(f"- {kind}: " + ", ".join(map(str, lines)))
    if not duplicates:
        report.append("None.")
    publish_outputs(
        data / "customer-mapping.csv",
        analysis / "reports" / "customers-match.md",
        mapping,
        rows,
        "\n".join(report) + "\n",
    )


def write_mapping(path, mapping, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(("source_row", "status", "erp_code", "reason", "legacy_name", "cnpj"))
        for record, (_, name, cnpj) in zip(mapping, rows, strict=True):
            writer.writerow((*record, name, normalize_cnpj(cnpj)))


def publish_outputs(csv_path, report_path, mapping, rows, report_text):
    for target in (csv_path, report_path):
        if target.exists() and not target.is_file():
            raise IsADirectoryError(f"Output path is not a regular file: {target}")
    with TemporaryDirectory(
        dir=csv_path.parent, prefix=".customer-mapping-"
    ) as csv_dir, TemporaryDirectory(dir=report_path.parent) as report_dir:
        staged_csv = Path(csv_dir) / csv_path.name
        staged_report = Path(report_dir) / report_path.name
        write_mapping(staged_csv, mapping, rows)
        staged_report.write_text(report_text, encoding="utf-8")

        backup = Path(csv_dir) / "previous.csv"
        if csv_path.exists():
            copy2(csv_path, backup)
        staged_csv.replace(csv_path)
        try:
            staged_report.replace(report_path)
        except OSError:
            if backup.exists():
                backup.replace(csv_path)
            else:
                csv_path.unlink()
            raise


def describe(error):
    # KeyError wraps its message in quotes; the others print it as given.
    return error.args[0] if isinstance(error, KeyError) and error.args else str(error)


if __name__ == "__main__":
    import requests

    try:
        main()
    except (ValueError, KeyError, OSError, requests.RequestException) as error:
        sys.exit(
            f"Customer diagnosis failed: {describe(error)}. "
            "Check the spreadsheet and ERP configuration or availability."
        )
