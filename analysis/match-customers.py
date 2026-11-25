"""Match legacy spreadsheet rows to official ERP customers."""

from collections import Counter, defaultdict
import csv
from pathlib import Path
import sys
import re
import unicodedata


def normalize_cnpj(value):
    return re.sub(r"[^0-9]", "", str(value)) if value is not None else ""


def normalize_name(value):
    text = unicodedata.normalize("NFKD", (value or "").casefold())
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = re.sub(r"\bconst\.(?=\s|$)", "construtora", text)
    return " ".join(text.split())


def classify_match(digits, codes, candidates):
    if len(codes) == 1:
        return "cnpj_match", next(iter(codes))
    if codes or len(candidates) != 1:
        return "unmatched", None

    candidate_code, candidate_cnpj = next(iter(candidates))
    if digits and candidate_cnpj:
        return "unmatched", None
    return "name_review", candidate_code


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
        status, code = classify_match(digits, codes, candidates)
        reason = ""
        if status == "name_review":
            reason = "Name requires confirmation"
        elif status == "unmatched":
            if len(codes) > 1 or len(candidates) > 1:
                reason = "Multiple ERP candidates"
            elif candidates:
                reason = "Conflicting CNPJ"
            else:
                reason = "No ERP candidate"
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
            if any(value is not None for value in values):
                rows.append((line, values[name_index], values[cnpj_index]))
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
    settings = dotenv_values(analysis.parent / ".env")
    rows = read_rows(data / "Clientes - Comercial.xlsx")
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
    with (data / "customer-mapping.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(("source_row", "status", "erp_code", "reason", "legacy_name", "cnpj"))
        for record, (_, name, cnpj) in zip(mapping, rows, strict=True):
            writer.writerow((*record, name, normalize_cnpj(cnpj)))
    (analysis / "reports" / "customers-match.md").write_text(
        "\n".join(report) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Customer diagnosis failed. Check the spreadsheet and ERP configuration or availability.")
