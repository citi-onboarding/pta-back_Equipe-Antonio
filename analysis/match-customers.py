"""Match legacy spreadsheet rows to official ERP customers."""

from collections import defaultdict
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


def diagnose_customers(rows, customers):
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

        status, code = classify_match(
            digits, by_cnpj.get(digits, ()), by_name.get(normalized_name, ())
        )
        mapping.append((line, status, code))

    duplicates = [
        ("cnpj", tuple(lines)) for lines in cnpj_lines.values() if len(lines) > 1
    ]
    duplicates.extend(
        ("name", tuple(lines))
        for name, lines in name_lines.items()
        if name in names_missing_cnpj and len(lines) > 1
    )
    return mapping, duplicates
