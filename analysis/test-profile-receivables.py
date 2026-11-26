"""Acceptance examples for the receivables diagnosis (S1-11)."""

from datetime import date
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest import mock


SCRIPT = Path(__file__).with_name("profile-receivables.py")


def load(name):
    if not SCRIPT.is_file():
        raise AssertionError("profile-receivables.py is missing")
    namespace = runpy.run_path(str(SCRIPT))
    if name not in namespace:
        raise AssertionError(f"profile-receivables.py does not define {name}")
    return namespace[name]


def load_namespace():
    """Load the script once, so a test can use its functions and its error class together."""
    if not SCRIPT.is_file():
        raise AssertionError("profile-receivables.py is missing")
    return runpy.run_path(str(SCRIPT))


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
    def test_plain_http_is_accepted_only_for_a_local_host(self):
        namespace = load_namespace()
        erp_settings, diagnosis_error = namespace["erp_settings"], namespace["DiagnosisError"]

        def settings_for(url):
            with tempfile.TemporaryDirectory() as directory:
                env_path = Path(directory) / ".env"
                env_path.write_text(
                    f"ERP_API_URL={url}\nERP_API_KEY=test-key\n", encoding="utf-8"
                )
                return erp_settings(env_path)

        for url in (
            "http://erp.invalid",
            "http://127.0.0.1.invalid",
            "http://localhost.invalid",
            "http://localhost@erp.invalid",
        ):
            with self.subTest(rejected=url):
                with self.assertRaisesRegex(diagnosis_error, "ERP_API_URL must use HTTPS"):
                    settings_for(url)
        for url in (
            "http://127.0.0.1:8080",
            "http://localhost:3000",
            "http://[::1]:8080",
            "https://erp.invalid",
        ):
            with self.subTest(accepted=url):
                self.assertEqual(settings_for(url), (url, "test-key"))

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
    def test_unreadable_payment_does_not_prove_the_title_is_paid_or_unpaid(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="1", payment="bad", status="Em aberto"),
            row(3, number="2", payment="05/11/2026", status="Pago"),
            row(4, number="3", payment="bad", status="Pago"),
        ])
        self.assertIn(("date-invalid", 2), kinds(problems))
        self.assertIn(("date-invalid", 4), kinds(problems))
        self.assertNotIn(("status-unpaid-with-payment", 2), kinds(problems))
        self.assertNotIn(("status-paid-without-payment", 4), kinds(problems))

    def test_an_unreadable_payment_date_is_reported_only_as_date_invalid(self):
        find_problems = load("find_problems")
        problems = find_problems([
            row(2, number="0", payment="05/11/2026", status="Pago"),
            row(3, number="1", payment="31/09/2026", status="Em aberto"),
            row(4, number="2", payment="31/09/2026", status="Vencido", due="30/11/2026"),
            row(5, number="3", payment="31/09/2026", status="Pago"),
            row(6, number="4", payment="01/10/2026", status="Em aberto"),
            row(7, number="5", payment="", status="Em aberto"),
        ])
        self.assertEqual(kinds(problems), {
            ("date-invalid", 3),
            ("date-invalid", 4),
            ("date-invalid", 5),
            ("status-unpaid-with-payment", 6),
            ("status-open-past-due", 7),
        })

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


def october(line, number, **fields):
    defaults = {
        "number": number,
        "emission": "05/10/2026",
        "due": "04/11/2026",
        "payment": "",
        "status": "Em aberto",
    }
    defaults.update(fields)
    return row(line, **defaults)


def erp(number, **fields):
    item = {
        "numero": int(number),
        "cliente": "C0001",
        "pedidoErp": 40001,
        "parcela": "1/1",
        "valorCentavos": 10000,
        "emissao": "2026-10-05",
        "vencimento": "2026-11-04",
        "pagamento": None,
        "status": "EM_ABERTO",
        "atualizadoEm": "2026-10-05T06:00:00-03:00",
    }
    item.update(fields)
    return item


class OctoberComparisonTests(unittest.TestCase):
    REFERENCE = date(2026, 11, 5)

    def compare(self, records, items):
        return load("compare_october")(records, items, self.REFERENCE)

    def test_same_number_and_value_is_a_match(self):
        result = self.compare(
            [october(2, "901914", value="983,48")],
            [erp("901914", valorCentavos=98348)],
        )
        self.assertEqual(result["file_titles"], 1)
        self.assertEqual(result["erp_titles"], 1)
        self.assertEqual(result["matching"], 1)
        self.assertEqual(result["value_mismatches"], [])
        self.assertEqual(result["differences"], [])

    def test_a_single_cent_of_difference_is_a_value_mismatch(self):
        result = self.compare(
            [october(2, "901914", value="100,00")],
            [erp("901914", valorCentavos=10001)],
        )
        self.assertEqual(result["matching"], 0)
        self.assertEqual(result["value_mismatches"], [("901914", 2, 10000, 10001)])

    def test_titles_missing_on_either_side_are_listed(self):
        result = self.compare(
            [
                october(2, "901914"),
                october(3, "901915"),
                october(4, "800001", emission="30/09/2026"),
            ],
            [
                erp("901914"),
                erp("920001", emissao="2026-10-01", atualizadoEm="2026-10-21T06:00:00-03:00"),
                erp("920500", emissao="2026-11-03"),
            ],
        )
        self.assertEqual(result["file_titles"], 2)
        self.assertEqual(result["erp_titles"], 2)
        self.assertEqual(result["file_only"], [("901915", 3)])
        self.assertEqual(result["erp_only"], [("920001", "2026-10-01", "2026-10-21")])

    def test_a_file_title_whose_erp_emission_left_october_still_matches(self):
        result = self.compare(
            [october(2, "901914")],
            [erp("901914", emissao="2026-11-02")],
        )
        self.assertEqual(result["matching"], 1)
        self.assertEqual(result["erp_titles"], 0)
        self.assertEqual(result["erp_only"], [])
        self.assertEqual(
            {(field, reason) for field, _, _, _, _, reason in result["differences"]},
            {("emission", "unexplained")},
        )

    def test_other_differences_are_explained_by_the_file_reference_date(self):
        result = self.compare(
            [
                october(2, "1"),
                october(3, "2", due="10/11/2026"),
                october(4, "3", due="01/11/2026"),
                october(5, "4", client="C114"),
                october(6, "5", client="C0002"),
                october(7, "6", installment="01/01", order="40001"),
                october(8, "7", payment="20/10/2026", status="Pago"),
                october(9, "8", payment="20/10/2026", status="Em aberto"),
                october(10, "9", client=" "),
            ],
            [
                erp("1", pagamento="2026-11-06", status="PAGO"),
                erp("2", vencimento="2026-11-10", status="VENCIDO"),
                erp("3", vencimento="2026-11-01", status="VENCIDO"),
                erp("4", cliente="C0114"),
                erp("5", cliente="C0003"),
                erp("6"),
                erp("7", pagamento="2026-10-21", status="PAGO"),
                erp("8", pagamento="2026-10-20", status="PAGO"),
                erp("9", cliente="C0006"),
            ],
        )
        self.assertEqual(result["matching"], 9)
        self.assertEqual(
            {(field, number, reason) for field, number, _, _, _, reason in result["differences"]},
            {
                ("payment", "1", "paid after the file reference date"),
                ("status", "1", "paid after the file reference date"),
                ("status", "2", "fell due after the file reference date"),
                ("status", "3", "already outdated in the file"),
                ("client", "4", "client code format only"),
                ("client", "5", "different client"),
                ("payment", "7", "unexplained"),
                ("status", "8", "already outdated in the file"),
                ("client", "9", "client missing in the file"),
            },
        )

    def test_an_unreadable_due_date_leaves_the_status_difference_unexplained(self):
        result = self.compare(
            [october(2, "1", due="31/11/2026")],
            [erp("1", status="VENCIDO")],
        )
        self.assertEqual(result["matching"], 1)
        self.assertIn(
            ("status", "unexplained"),
            {(field, reason) for field, _, _, _, _, reason in result["differences"]},
        )

    def test_duplicates_count_once_and_conflicting_copies_stay_unresolved(self):
        result = self.compare(
            [
                october(2, "1"),
                october(3, "1"),
                october(4, "2", value="1.669,84"),
                october(5, "2", value="1518,04"),
                october(6, "3", value="-100,00", status="Estornado"),
                october(7, "3", value="100,00"),
            ],
            [erp("1"), erp("2", valorCentavos=151804), erp("3")],
        )
        self.assertEqual(result["file_titles"], 3)
        self.assertEqual(result["matching"], 2)
        self.assertEqual(result["ambiguous"], [("2", (4, 5))])
        self.assertEqual(result["value_mismatches"], [])


class OldOpenReceivablesTests(unittest.TestCase):
    REFERENCE = date(2026, 11, 5)

    def summarize(self, records, erp_numbers=()):
        return load("open_before_october")(records, self.REFERENCE, set(erp_numbers))

    def test_unpaid_titles_emitted_before_october_are_counted_once_and_summed(self):
        result = self.summarize([
            row(2, number="1", value="100,00", payment="", status="Em aberto"),
            row(3, number="1", value="100,00", payment="", status="Em aberto"),
            row(4, number="2", value="R$ 50,50", emission="15/08/2026", payment="", status="Vencido"),
            row(5, number="3", value="70,00"),
            row(6, number="4", value="80,00", emission="01/10/2026", payment="", status="Em aberto"),
            row(7, number="5", value="90,00", status="Em aberto"),
        ])
        self.assertEqual(result["rows"], 3)
        self.assertEqual(result["titles"], 2)
        self.assertEqual(result["total_cents"], 15050)
        self.assertEqual(result["by_status"], {"EM_ABERTO": 1, "VENCIDO": 1})

    def test_status_alone_would_claim_more_unpaid_titles(self):
        result = self.summarize([
            row(2, number="1", payment="", status="Em aberto"),
            row(3, number="2", status="Em aberto"),
            row(4, number="3", status="Vencido"),
            row(5, number="4", status="Pago"),
        ])
        self.assertEqual(result["titles"], 1)
        self.assertEqual(result["status_claims"], 3)

    def test_reversals_are_listed_apart_and_left_out_of_the_sum(self):
        result = self.summarize([
            row(2, number="893993", value="5.542,18", payment="08/03/2025", status="pago"),
            row(3, number="893993", value="-5542,18", payment="", status="Estornado"),
        ])
        self.assertEqual(result["titles"], 0)
        self.assertEqual(result["total_cents"], 0)
        self.assertEqual(result["reversals"], [("893993", 3, -554218, (2,))])

    def test_conflicting_copies_and_unreadable_rows_are_left_out_of_the_sum(self):
        result = self.summarize([
            row(2, number="1", value="1.669,84", payment="", status="Em aberto"),
            row(3, number="1", value="1518,04", payment="", status="Em aberto"),
            row(4, number="2", value="12,3", payment="", status="Em aberto"),
            row(5, number="3", due="31/02/2026", payment="", status="Em aberto"),
            row(6, number="4", value="10,00", payment="", status="Em aberto"),
            row(7, number="5", emission="2026", payment="", status="Em aberto"),
        ])
        self.assertEqual(result["titles"], 1)
        self.assertEqual(result["total_cents"], 1000)
        self.assertEqual(result["ambiguous"], [("1", (2, 3))])
        self.assertEqual(result["unreadable"], [4, 5, 7])

    def test_an_unreadable_payment_date_is_unreadable_not_paid(self):
        result = self.summarize([
            row(2, number="1", payment="31/09/2026", status="Em aberto"),
            row(3, number="2", emission="2026", payment="soon", status="Em aberto"),
            row(4, number="3", value="10,00", payment="", status="Em aberto"),
        ])
        self.assertEqual(result["titles"], 1)
        self.assertEqual(result["total_cents"], 1000)
        self.assertEqual(result["unreadable"], [2, 3])

    def test_titles_are_split_by_due_date_against_the_file_reference_date(self):
        result = self.summarize([
            row(2, number="1", value="10,00", due="04/11/2026", payment="", status="Em aberto"),
            row(3, number="2", value="20,00", due="05/11/2026", payment="", status="Em aberto"),
            row(4, number="3", value="30,00", due="20/12/2026", payment="", status="Em aberto"),
        ])
        self.assertEqual(result["overdue_at_reference"], (1, 1000))
        self.assertEqual(result["not_due_at_reference"], (2, 5000))

    def test_titles_that_also_exist_in_the_erp_are_flagged(self):
        result = self.summarize(
            [row(2, number="1", payment="", status="Em aberto")],
            erp_numbers={"1"},
        )
        self.assertEqual(result["in_erp"], ["1"])

    def test_customers_with_overdue_titles_are_counted_once(self):
        result = self.summarize([
            row(2, number="1", client="C0001", due="01/11/2026", payment="", status="Vencido"),
            row(3, number="2", client="c1", due="03/11/2026", payment="", status="Vencido"),
            row(4, number="3", client="C0002", due="04/11/2026", payment="", status="Vencido"),
            row(5, number="4", client="C0003", due="20/12/2026", payment="", status="Em aberto"),
        ])
        self.assertEqual(result["overdue_customers_at_reference"], 2)
        self.assertIsNone(result["overdue_as_of"])

    def test_titles_due_before_the_run_date_are_summed(self):
        records = [
            row(2, number="1", client="C0001", value="10,00", due="04/11/2026",
                payment="", status="Em aberto"),
            row(3, number="2", client="C0002", value="20,00", due="25/11/2026",
                payment="", status="Em aberto"),
            row(4, number="3", client="C0003", value="30,00", due="20/12/2026",
                payment="", status="Em aberto"),
        ]
        result = load("open_before_october")(
            records, self.REFERENCE, set(), as_of=date(2026, 11, 26)
        )
        self.assertEqual(result["overdue_as_of"], (date(2026, 11, 26), 2, 3000, 2))


class ReadRowsTests(unittest.TestCase):
    HEADER = (
        "id_titulo;id_cliente;num_pedido;parcela;valor;"
        "data_emissao;data_vencimento;data_pagamento;status"
    )

    def read(self, text, error=None):
        namespace = load_namespace()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "titulos.csv"
            path.write_bytes(text.encode("utf-8"))
            if error is None:
                return namespace["read_rows"](path)
            with self.assertRaisesRegex(namespace["DiagnosisError"], error):
                namespace["read_rows"](path)

    def test_rows_keep_their_raw_text_and_source_line(self):
        records = self.read(
            "﻿" + self.HEADER + "\r\n"
            "893950;C0038;40486;1/2;2358,78;02/01/2025;01/02/2025;01/02/2025;Pago \r\n"
            "\r\n"
            "893951; C0038;40486;2 de 2;R$ 2.358,79;46000;03/03/2025;;em aberto\r\n"
        )
        self.assertEqual(records, [
            {
                "line": 2, "number": "893950", "client": "C0038", "order": "40486",
                "installment": "1/2", "value": "2358,78", "emission": "02/01/2025",
                "due": "01/02/2025", "payment": "01/02/2025", "status": "Pago ",
            },
            {
                "line": 4, "number": "893951", "client": " C0038", "order": "40486",
                "installment": "2 de 2", "value": "R$ 2.358,79", "emission": "46000",
                "due": "03/03/2025", "payment": "", "status": "em aberto",
            },
        ])

    def test_unexpected_header_or_field_count_stops_the_diagnosis(self):
        self.read("id;cliente\n1;C0001\n", error="Unexpected header")
        self.read(
            self.HEADER + "\n"
            "1;C0001;1;1/1;1,00;01/09/2026;01/10/2026;;Pago\n"
            "2;C0001;1;1/1;1,00;01/09/2026;01/10/2026;Pago\n",
            error="Line 3 has 8 fields",
        )


class OutputFailureTests(unittest.TestCase):
    def test_report_staging_permission_error_is_reported_and_cleaned(self):
        namespace = runpy.run_path(str(SCRIPT))
        publish_outputs = namespace["publish_outputs"]
        diagnosis_error = namespace["DiagnosisError"]
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder) / "data"
            reports = Path(folder) / "reports"
            data.mkdir()
            reports.mkdir()
            download = data / "erp-receivables.json"
            report = reports / "receivables-profile.md"
            download.write_text("previous download\n", encoding="utf-8")
            real_write = Path.write_text

            def fail_report(path, text, **kwargs):
                if path.name == report.name:
                    raise PermissionError("test permission failure")
                return real_write(path, text, **kwargs)

            with mock.patch.object(Path, "write_text", fail_report):
                with self.assertRaisesRegex(diagnosis_error, "receivables-profile.md"):
                    publish_outputs(download, "new download\n", report, "new report\n")

            self.assertEqual(download.read_text(encoding="utf-8"), "previous download\n")
            self.assertFalse(report.exists())
            self.assertEqual(list(data.iterdir()), [download])
            self.assertEqual(list(reports.iterdir()), [])

    def publish_with_failing(self, method, fails_for, previous_download):
        """Run publish_outputs while one Path operation fails for the given file name."""
        namespace = load_namespace()
        real = getattr(Path, method)

        def flaky(path, *args, **kwargs):
            target = Path(args[0]) if method == "replace" else path
            if target.name == fails_for:
                raise PermissionError("denied: secret-detail")
            return real(path, *args, **kwargs)

        with tempfile.TemporaryDirectory() as root:
            data, reports = Path(root) / "data", Path(root) / "reports"
            data.mkdir()
            reports.mkdir()
            download, report = data / "erp-receivables.json", reports / "receivables-profile.md"
            if previous_download:
                download.write_text("previous download\n", encoding="utf-8")
            with mock.patch.object(Path, method, flaky):
                with self.assertRaises(namespace["DiagnosisError"]) as raised:
                    namespace["publish_outputs"](download, "{}\n", report, "r\n")
            message = str(raised.exception)
            self.assertIn(fails_for, message)
            self.assertNotIn("secret-detail", message)
            self.assertFalse(report.exists())
            self.assertEqual([path.name for path in reports.iterdir()], [])
            return sorted(path.name for path in data.iterdir()), (
                download.read_text(encoding="utf-8") if download.exists() else None
            )

    def test_a_report_that_cannot_be_replaced_restores_the_previous_download(self):
        names, text = self.publish_with_failing("replace", "receivables-profile.md", True)
        self.assertEqual(names, ["erp-receivables.json"])
        self.assertEqual(text, "previous download\n")

    def test_a_report_that_cannot_be_replaced_leaves_no_download_on_a_first_run(self):
        names, text = self.publish_with_failing("replace", "receivables-profile.md", False)
        self.assertEqual(names, [])
        self.assertIsNone(text)

    def test_a_download_that_cannot_be_replaced_keeps_the_previous_one(self):
        names, text = self.publish_with_failing("replace", "erp-receivables.json", True)
        self.assertEqual(names, ["erp-receivables.json"])
        self.assertEqual(text, "previous download\n")


if __name__ == "__main__":
    unittest.main()
