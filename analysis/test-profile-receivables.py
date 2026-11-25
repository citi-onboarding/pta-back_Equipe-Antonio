"""Acceptance examples for the receivables diagnosis (S1-11)."""

from datetime import date
from pathlib import Path
import runpy
import unittest


SCRIPT = Path(__file__).with_name("profile-receivables.py")


def load(name):
    if not SCRIPT.is_file():
        raise AssertionError("profile-receivables.py is missing")
    namespace = runpy.run_path(str(SCRIPT))
    if name not in namespace:
        raise AssertionError(f"profile-receivables.py does not define {name}")
    return namespace[name]


def row(line, **fields):
    record = {
        "line": line,
        "number": "900001",
        "client": "C0001",
        "order": "40001",
        "installment": "1/1",
        "value": "100,00",
        "emission": "01/09/2026",
        "due": "01/10/2026",
        "payment": "01/10/2026",
        "status": "Pago",
    }
    record.update(fields)
    return record


def kinds(problems):
    return {(kind, line) for kind, line, _ in problems}


class ParsingTests(unittest.TestCase):
    def test_every_known_date_format_resolves_to_the_same_day(self):
        parse_date = load("parse_date")
        expected = {
            "26/08/2026": "dd/mm/yyyy",
            "2026-08-26": "yyyy-mm-dd",
            "26/08/26": "dd/mm/yy",
            "26-08-2026": "dd-mm-yyyy",
            "46260": "excel-serial",
        }
        for raw, date_format in expected.items():
            with self.subTest(raw=raw):
                self.assertEqual(parse_date(raw), (date(2026, 8, 26), date_format))

    def test_impossible_or_unknown_dates_are_rejected(self):
        parse_date = load("parse_date")
        for raw in ("31/02/2026", "2026/08/26", "", "soon", "1234"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                parse_date(raw)

    def test_money_formats_convert_to_exact_cents(self):
        parse_money = load("parse_money")
        expected = {
            "2358,78": (235878, set()),
            "9.346,12": (934612, set()),
            "12.533,00": (1253300, set()),
            "0,10": (10, set()),
            "R$ 1.234,56": (123456, {"value-currency-symbol"}),
            "3539.44": (353944, {"value-dot-decimal"}),
            "-5542,18": (-554218, {"value-negative"}),
        }
        for raw, (cents, issues) in expected.items():
            with self.subTest(raw=raw):
                self.assertEqual(parse_money(raw), (cents, issues))

    def test_ambiguous_or_unknown_money_formats_are_rejected(self):
        parse_money = load("parse_money")
        for raw in ("12,3", "1.234", "1,234.56", "", "R$", "abc", "1.23.45"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                parse_money(raw)

    def test_status_spellings_map_to_the_erp_vocabulary(self):
        parse_status = load("parse_status")
        expected = {
            "Pago": "PAGO",
            "PAGO": "PAGO",
            "Pago ": "PAGO",
            "em aberto": "EM_ABERTO",
            "EM ABERTO": "EM_ABERTO",
            "Vencido ": "VENCIDO",
            "Estornado": "ESTORNADO",
        }
        for raw, status in expected.items():
            with self.subTest(raw=raw):
                self.assertEqual(parse_status(raw), status)
        with self.assertRaises(ValueError):
            parse_status("Cancelado")


class ProblemTests(unittest.TestCase):
    def test_date_and_value_formats_are_reported_with_their_source_line(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="1", emission="2026-09-01", due="2026-10-01", payment="2026-10-01"),
            row(3, number="2", emission="46266", due="01/10/26", payment="01-10-2026"),
            row(4, number="3", value="R$ 1.234,56"),
            row(5, number="4", value="1234.56"),
            row(6, number="5", emission="31/02/2026"),
            row(7, number="6", value="12,3"),
            row(8, number="7"),
        ])
        self.assertEqual(kinds(problems), {
            ("date-iso", 2),
            ("date-excel-serial", 3),
            ("date-two-digit-year", 3),
            ("date-dash", 3),
            ("value-currency-symbol", 4),
            ("value-dot-decimal", 5),
            ("date-invalid", 6),
            ("value-invalid", 7),
        })
        iso = [detail for kind, _, detail in problems if kind == "date-iso"]
        self.assertEqual(len(iso), 3, "each ISO cell is one occurrence")

    def test_dates_out_of_order_are_reported(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="1", emission="10/09/2026", due="01/09/2026", payment=""),
            row(3, number="2", emission="10/09/2026", due="10/10/2026", payment="01/09/2026"),
        ])
        self.assertIn(("due-before-emission", 2), kinds(problems))
        self.assertIn(("payment-before-emission", 3), kinds(problems))

    def test_reference_date_is_the_latest_payment_in_the_file(self):
        reference_date = load("reference_date")
        records = [
            row(2, payment="03/11/2026"),
            row(3, payment="2026-11-05"),
            row(4, payment=""),
            row(5, payment="bad"),
        ]
        self.assertEqual(reference_date(records), date(2026, 11, 5))

    def test_status_that_contradicts_payment_or_due_date_is_outdated(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="1", payment="05/11/2026", status="Pago"),
            row(3, number="2", payment="02/10/2026", status="Em aberto"),
            row(4, number="3", payment="02/10/2026", status="Vencido"),
            row(5, number="4", due="04/11/2026", payment="", status="Em aberto"),
            row(6, number="5", due="05/11/2026", payment="", status="Em aberto"),
            row(7, number="6", payment="", status="Pago"),
            row(8, number="7", due="06/11/2026", payment="", status="Vencido"),
            row(9, number="8", payment="", status="Vencido"),
            row(10, number="9", status="pago "),
            row(11, number="10", status="Desconhecido"),
        ])
        self.assertEqual(kinds(problems), {
            ("status-unpaid-with-payment", 3),
            ("status-unpaid-with-payment", 4),
            ("status-open-past-due", 5),
            ("status-paid-without-payment", 7),
            ("status-overdue-not-due", 8),
            ("status-spelling", 10),
            ("status-invalid", 11),
        })

    def test_duplicates_are_classified_by_how_the_copies_differ(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="10"),
            row(3, number="11", value="1.669,84"),
            row(4, number="12", value="5.542,18"),
            row(5, number="10"),
            row(6, number="11", value="1518,04"),
            row(7, number="12", value="-5542,18", payment="", status="Estornado"),
            row(8, number="13", emission="2026-09-01"),
            row(9, number="13", emission="01/09/2026"),
        ])
        duplicates = {
            (kind, line, detail)
            for kind, line, detail in problems
            if kind.startswith("duplicate-")
        }
        self.assertEqual(duplicates, {
            ("duplicate-identical", 2, "title 10 on lines 2, 5"),
            ("duplicate-conflicting", 3, "title 11 on lines 3, 6 differs in value"),
            ("duplicate-reversal", 4, "title 12 on lines 4, 7"),
            ("duplicate-identical", 8, "title 13 on lines 8, 9"),
        })
        self.assertIn(("status-reversal", 7), kinds(problems))
        self.assertIn(("value-negative", 7), kinds(problems))

    def test_client_and_installment_irregularities_are_reported(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="1", client=""),
            row(3, number="2", client="C114"),
            row(4, number="3", client="c0067"),
            row(5, number="4", client=" C0119"),
            row(6, number="5", installment="01/03"),
            row(7, number="6", installment="2 de 3"),
            row(8, number="7", installment="3/2"),
            row(9, number="8", client="C0042", installment="1/3"),
        ])
        self.assertEqual(kinds(problems), {
            ("client-missing", 2),
            ("client-format", 3),
            ("client-format", 4),
            ("client-format", 5),
            ("installment-format", 6),
            ("installment-format", 7),
            ("installment-invalid", 8),
        })


if __name__ == "__main__":
    unittest.main()
