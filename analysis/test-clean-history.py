"""Exercise legacy history cleaning with synthetic source files only."""

import csv
from datetime import datetime
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest

from openpyxl import Workbook


SCRIPT = Path(__file__).with_name("clean-history.py")
ORDER_HEADERS = (
    "Nº Pedido", "Data", "Cliente", "Vendedor", "Produto", "Descrição",
    "Qtd", "Un", "Preço Unit.", "Total", "Status",
)
RECEIVABLE_HEADERS = (
    "id_titulo", "id_cliente", "num_pedido", "parcela", "valor",
    "data_emissao", "data_vencimento", "data_pagamento", "status",
)


class CleanHistoryTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.customers_file = root / "Clientes - Comercial.xlsx"
        self.orders_file = root / "Pedidos 2025-2026 - Comercial.xlsx"
        self.receivables_file = root / "titulos.csv"
        self.erp_customers = [("C0001", "Synthetic Electric", "12345678000190", "Seller One")]
        self.erp_products = [("P00001", "Synthetic Cable", "UN")]
        self.root = root
        self.write_customers([("Synthetic Electric Ltda", "12.345.678/0001-90")])
        self.write_orders([
            ("1001", datetime(2025, 2, 3), "Synthetic Electric Ltda", "Seller One",
             "P00001", "Synthetic Cable", 2, "UN", 12.34, "=G5*I5", "Faturado"),
        ])
        self.write_receivables([
            (901001, "C0001", "1001", "1/1", "24,68", "30/09/2026", "30/10/2026", "30/10/2026", "Pago"),
            (901002, "C0001", "1001", "1/1", "24,68", "01/10/2026", "01/11/2026", "", "Em aberto"),
        ])

    def write_customers(self, rows):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Clientes"
        sheet.append(("Razão Social", "CNPJ", "Contato", "Telefone", "E-mail"))
        for name, cnpj in rows:
            sheet.append((name, cnpj, "Private Contact", "555-0100", "private@example.test"))
        workbook.save(self.customers_file)
        workbook.close()

    def write_orders(self, rows):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Pedidos"
        sheet.append(("Synthetic fixture",))
        sheet.append(())
        sheet.append(())
        sheet.append(ORDER_HEADERS)
        for row in rows:
            sheet.append(row)
            if isinstance(row[1], datetime):
                sheet.cell(sheet.max_row, 2).number_format = "DD/MM/YYYY"
            if isinstance(row[8], (int, float)):
                sheet.cell(sheet.max_row, 9).number_format = "#,##0.00"
        workbook.save(self.orders_file)
        workbook.close()

    def write_receivables(self, rows):
        with self.receivables_file.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, delimiter=";")
            writer.writerow(RECEIVABLE_HEADERS)
            writer.writerows(rows)

    def clean(self):
        return runpy.run_path(str(SCRIPT))["clean_sources"](
            self.customers_file, self.orders_file, self.receivables_file,
            self.erp_customers, self.erp_products,
        )

    def order_row(self, number="1001", customer="C0001", seller="Seller One", status="Faturado"):
        return (number, datetime(2025, 2, 3), customer, seller, "P00001",
                "Synthetic Cable", 2, "UN", 12.34, "=G5*I5", status)

    def assert_fields(self, actual, expected):
        for key, value in expected.items():
            self.assertEqual(actual[key], value, key)

    def test_three_files_yield_erp_codes_cents_and_pre_october_titles(self):
        result = self.clean()

        self.assertEqual(len(result["orders"]), 1)
        self.assert_fields(result["orders"][0], {
            "order_number": "1001", "ordered_on": "2025-02-03",
            "customer_code": "C0001", "seller_code": "Seller One", "cancelled": False,
        })
        self.assertEqual(len(result["items"]), 1)
        self.assert_fields(result["items"][0], {
            "order_number": "1001", "product_code": "P00001", "quantity": 2,
            "unit_price_cents": 1234, "total_cents": 2468, "source_line": 5,
        })
        self.assertEqual([row["number"] for row in result["receivables"]], [901001])
        self.assertEqual(result["receivables"][0]["amount_cents"], 2468)
        self.assertIn(
            {"source_file": "titulos.csv", "source_line": 3,
             "action": "discarded", "reason": "erp_cutoff"},
            result["issues"],
        )
        self.assertNotIn("Private Contact", str(result))
        self.assertNotIn("private@example.test", str(result))

    def test_duplicate_item_and_canceled_order_have_separate_outcomes(self):
        self.write_orders([
            self.order_row(),
            self.order_row(),
            self.order_row(number="1002", status="Cancelado"),
        ])

        result = self.clean()

        self.assertEqual(len(result["items"]), 2)
        self.assertEqual(len(result["orders"]), 2)
        self.assertTrue(next(row for row in result["orders"] if row["order_number"] == "1002")["cancelled"])
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "discarded", "reason": "duplicate_item"},
            result["issues"],
        )
        self.assert_fields(result["counts"][self.orders_file.name], {
            "read": 3, "loaded": 2, "discarded": 1, "pending": 0,
        })

    def test_unconfirmed_customer_and_seller_stay_pending_with_distinct_reasons(self):
        self.write_orders([
            self.order_row(customer="Shop 2"),
            self.order_row(number="1002", seller="Unconfirmed Seller"),
        ])

        result = self.clean()

        self.assertEqual(result["orders"], [])
        self.assertEqual(result["items"], [])
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 5,
             "action": "pending", "reason": "customer_unmatched"},
            result["issues"],
        )
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "pending", "reason": "seller_unmatched"},
            result["issues"],
        )
        self.assert_fields(result["counts"][self.orders_file.name], {
            "read": 2, "loaded": 0, "discarded": 0, "pending": 2,
        })

    def test_conflicting_title_copies_and_reversal_are_quarantined(self):
        self.write_receivables([
            (901001, "C0001", "1001", "1/1", "24,68", "30/09/2026", "30/10/2026", "", "Em aberto"),
            (901001, "C0001", "1001", "1/1", "25,68", "30/09/2026", "30/10/2026", "", "Em aberto"),
            (901003, "C0001", "1001", "1/1", "-24,68", "30/09/2026", "30/10/2026", "", "Estornado"),
        ])

        result = self.clean()

        self.assertEqual(result["receivables"], [])
        self.assertIn(
            {"source_file": "titulos.csv", "source_line": 2,
             "action": "pending", "reason": "title_conflict"},
            result["issues"],
        )
        self.assertIn(
            {"source_file": "titulos.csv", "source_line": 4,
             "action": "pending", "reason": "reversal_unresolved"},
            result["issues"],
        )
        self.assert_fields(result["counts"]["titulos.csv"], {
            "read": 3, "loaded": 0, "discarded": 0, "pending": 3,
        })

    def test_structurally_valid_empty_business_input_is_rejected(self):
        self.write_customers([])
        self.write_orders([])
        self.write_receivables([])

        with self.assertRaisesRegex(ValueError, "Empty business dataset"):
            self.clean()

    def test_description_quantity_and_status_corrections_are_audited(self):
        self.write_orders([
            ("1001", "03/02/2025", "C0001", "Seller One", None,
             "Synthetic Cable", "1.000 UN", "UN", 12.34, "=G5*I5", "faturado "),
            self.order_row(number="1002"),
        ])

        result = self.clean()

        self.assertEqual(len(result["items"]), 2)
        self.assert_fields(result["items"][0], {
            "product_code": "P00001", "quantity": 1000, "total_cents": 1234000,
        })
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 5,
             "action": "corrected", "reason": "product_from_description"},
            result["issues"],
        )
        self.assertEqual(result["counts"][self.orders_file.name]["corrected"], 1)

    def test_conflicting_status_quarantines_the_whole_order(self):
        first = self.order_row()
        second = list(self.order_row(status="Cancelado"))
        second[6] = 3
        self.write_orders([first, second])

        result = self.clean()

        self.assertEqual(result["orders"], [])
        self.assertEqual(result["items"], [])
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 5,
             "action": "pending", "reason": "order_status_conflict"},
            result["issues"],
        )
        self.assert_fields(result["counts"][self.orders_file.name], {
            "read": 2, "loaded": 0, "discarded": 0, "pending": 2,
        })

    def test_identical_title_copies_load_once_and_payment_corrects_status(self):
        title = (901001, "C0001", "1001", "1/1", "24,68", "30/09/2026", "30/10/2026", "30/10/2026", "Vencido")
        self.write_receivables([title, title])

        result = self.clean()

        self.assertEqual(len(result["receivables"]), 1)
        self.assertEqual(result["receivables"][0].get("status"), "PAGO")
        self.assertIn(
            {"source_file": "titulos.csv", "source_line": 3,
             "action": "discarded", "reason": "duplicate_title"},
            result["issues"],
        )
        self.assertIn(
            {"source_file": "titulos.csv", "source_line": 2,
             "action": "corrected", "reason": "status_from_payment"},
            result["issues"],
        )
        self.assert_fields(result["counts"]["titulos.csv"], {
            "read": 2, "loaded": 1, "discarded": 1, "pending": 0, "corrected": 1,
        })

    def test_duplicate_customer_cross_reference_has_one_loaded_row(self):
        self.write_customers([
            ("Synthetic Electric Ltda", "12.345.678/0001-90"),
            ("Synthetic Electric", "12345678000190"),
        ])

        result = self.clean()

        self.assert_fields(result["counts"][self.customers_file.name], {
            "read": 2, "loaded": 1, "discarded": 1, "pending": 0,
        })
        self.assertIn(
            {"source_file": self.customers_file.name, "source_line": 3,
             "action": "discarded", "reason": "duplicate_customer"},
            result["issues"],
        )

    def test_total_row_is_discarded_without_becoming_an_order(self):
        self.write_orders([
            self.order_row(),
            ("TOTAL", None, None, None, None, None, None, None, None, None, None),
        ])

        result = self.clean()

        self.assertEqual(len(result["orders"]), 1)
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "discarded", "reason": "total_row"},
            result["issues"],
        )

    def test_name_only_line_uses_unique_confirmed_code_in_same_order(self):
        self.write_customers([])
        self.write_orders([
            self.order_row(customer="C0001"),
            self.order_row(customer="Synthetic Shop 123"),
        ])

        result = self.clean()

        self.assertEqual(result["counts"][self.orders_file.name]["loaded"], 1)
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "discarded", "reason": "duplicate_item"},
            result["issues"],
        )

    def test_ambiguous_product_description_stays_pending(self):
        self.erp_products.append(("P00002", "Synthetic Cable", "UN"))
        first = self.order_row(number="1001")
        second = list(self.order_row(number="1002"))
        second[4] = "P00002"
        third = list(self.order_row(number="1003"))
        third[4] = None
        self.write_orders([first, second, third])

        result = self.clean()

        self.assertEqual(result["counts"][self.orders_file.name]["pending"], 3)
        for line in (5, 6):
            self.assertIn(
                {"source_file": self.orders_file.name, "source_line": line,
                 "action": "pending", "reason": "product_conflict"},
                result["issues"],
            )
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 7,
             "action": "pending", "reason": "product_ambiguous"},
            result["issues"],
        )

    def test_invalid_money_unit_and_title_dates_are_pending_not_crashes(self):
        first = list(self.order_row(number="1002"))
        first[8] = "12.345"
        second = list(self.order_row(number="1003"))
        second[7] = "M"
        self.write_orders([first, second])
        self.write_receivables([
            (901003, "C0001", "1001", "1/1", "24,68", "broken", "30/10/2026", "", "Em aberto"),
            (901004, "C0001", "1001", "1/1", "24,68", "30/09/2026", "30/10/2026", "", "Pago"),
        ])

        result = self.clean()

        self.assertEqual(result["counts"][self.orders_file.name]["pending"], 2)
        self.assertEqual(result["counts"][self.receivables_file.name]["pending"], 2)
        self.assertEqual(result["items"], [])
        self.assertEqual(result["receivables"], [])
        for file_name, line, reason in (
            (self.orders_file.name, 5, "invalid_order_item"),
            (self.orders_file.name, 6, "invalid_order_item"),
            (self.receivables_file.name, 2, "invalid_receivable"),
            (self.receivables_file.name, 3, "status_ambiguous"),
        ):
            self.assertIn(
                {"source_file": file_name, "source_line": line,
                 "action": "pending", "reason": reason}, result["issues"],
            )

    def test_excel_numeric_price_residue_preserves_cents_but_text_fraction_stays_pending(self):
        numeric = list(self.order_row())
        numeric[8] = 12.3400000000001
        textual = list(self.order_row(number="1002"))
        textual[8] = "12.345"
        self.write_orders([numeric, textual])

        result = self.clean()

        self.assertEqual(len(result["items"]), 1)
        self.assert_fields(result["items"][0], {
            "unit_price_cents": 1234, "total_cents": 2468, "source_line": 5,
        })
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 5,
             "action": "corrected", "reason": "numeric_price_residue"},
            result["issues"],
        )
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "pending", "reason": "invalid_order_item"},
            result["issues"],
        )

    def test_generation_is_complete_hashed_and_private(self):
        module = runpy.run_path(str(SCRIPT))
        self.assertIn("prepare_generation", module)
        prepare = module["prepare_generation"]
        snapshot = self.root / "snapshot.json"
        snapshot.write_text(json.dumps({
            "customers": self.erp_customers, "products": self.erp_products,
        }), encoding="utf-8")
        output = self.root / "history"

        manifest = prepare(self.customers_file, self.orders_file,
                           self.receivables_file, snapshot, output)

        self.assertEqual(json.loads((output / "current.json").read_text())["generation"], manifest["generation"])
        generation = output / "generations" / manifest["generation"]
        for name in ("orders.csv", "items.csv", "receivables.csv", "issues.csv", "counts.csv", "manifest.json"):
            self.assertTrue((generation / name).is_file(), name)
        self.assertNotIn("Private Contact", "".join(path.read_text(encoding="utf-8") for path in generation.iterdir()))
        self.assertNotIn("private@example.test", "".join(path.read_text(encoding="utf-8") for path in generation.iterdir()))

    def test_failed_publication_preserves_previous_generation(self):
        module = runpy.run_path(str(SCRIPT))
        self.assertIn("prepare_generation", module)
        prepare = module["prepare_generation"]
        snapshot = self.root / "snapshot.json"
        snapshot.write_text(json.dumps({
            "customers": self.erp_customers, "products": self.erp_products,
        }), encoding="utf-8")
        output = self.root / "history"
        prepare(self.customers_file, self.orders_file, self.receivables_file, snapshot, output)
        before = (output / "current.json").read_bytes()
        self.write_orders([self.order_row(number="2002")])

        with self.assertRaisesRegex(OSError, "publication failed"):
            prepare(self.customers_file, self.orders_file, self.receivables_file,
                    snapshot, output, publish=lambda *_: (_ for _ in ()).throw(OSError("publication failed")))

        self.assertEqual((output / "current.json").read_bytes(), before)

    def test_source_change_between_read_and_hash_does_not_publish(self):
        module = runpy.run_path(str(SCRIPT))
        prepare = module["prepare_generation"]
        snapshot = self.root / "snapshot.json"
        snapshot.write_text(json.dumps({
            "customers": self.erp_customers, "products": self.erp_products,
        }), encoding="utf-8")
        output = self.root / "history"
        prepare(self.customers_file, self.orders_file, self.receivables_file, snapshot, output)
        before = (output / "current.json").read_bytes()
        original_clean = prepare.__globals__["clean_sources"]

        def changing_clean(*args, **kwargs):
            result = original_clean(*args, **kwargs)
            self.orders_file.write_bytes(self.orders_file.read_bytes() + b"modified")
            return result

        prepare.__globals__["clean_sources"] = changing_clean
        with self.assertRaisesRegex(ValueError, "Source changed"):
            prepare(self.customers_file, self.orders_file, self.receivables_file, snapshot, output)

        self.assertEqual((output / "current.json").read_bytes(), before)

    def test_erp_snapshot_pagination_is_complete_and_uses_seller_codes(self):
        module = runpy.run_path(str(SCRIPT))
        self.assertIn("fetch_snapshot", module)
        pages = {
            ("clientes", 1): {"pagina": 1, "total": 1, "totalPaginas": 1,
                              "dados": [{"codigo": "C0001", "razaoSocial": "Synthetic Electric",
                                         "cnpj": "12345678000190", "vendedor": "V01"}]},
            ("produtos", 1): {"pagina": 1, "total": 1, "totalPaginas": 1,
                              "dados": [{"codigo": "P00001", "descricao": "Synthetic Cable", "unidade": "UN"}]},
        }

        class Response:
            status_code = 200

            def __init__(self, payload):
                self.payload = payload

            def json(self):
                return self.payload

        class Session:
            def get(self, url, params, headers, timeout, allow_redirects):
                self_outer.assertEqual(headers, {"X-Api-Key": "private-key"})
                return Response(pages[(url.rsplit("/", 1)[1], params["pagina"])])

        self_outer = self
        result = module["fetch_snapshot"]("https://erp.example.test", "private-key", Session())
        self.assertEqual(result["customers"], [["C0001", "Synthetic Electric", "12345678000190", "V01"]])
        self.assertEqual(result["products"], [["P00001", "Synthetic Cable", "UN"]])

    def test_customer_name_mismatch_is_audited_without_changing_erp_code(self):
        self.write_customers([("Legacy Shop", "12.345.678/0001-90")])
        self.write_orders([self.order_row(customer="C0001")])

        result = self.clean()

        self.assertEqual(result["counts"][self.customers_file.name]["corrected"], 1)
        self.assertIn(
            {"source_file": self.customers_file.name, "source_line": 2,
             "action": "corrected", "reason": "customer_name_different"},
            result["issues"],
        )
        self.assertIn(
            {"source_file": self.customers_file.name, "source_line": 2,
             "action": "loaded", "reason": "accepted"}, result["issues"],
        )

    def test_invalid_customer_code_does_not_borrow_another_line_identity(self):
        self.write_orders([self.order_row(), self.order_row(customer="C9999")])

        result = self.clean()

        self.assertEqual(result["counts"][self.orders_file.name]["pending"], 1)
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "pending", "reason": "customer_unmatched"},
            result["issues"],
        )

    def test_title_format_corrections_and_invalid_installment_are_distinct(self):
        self.write_receivables([
            (901001, "c1", "1001", "1 de 1", "R$ 24,68", "2026-09-30", "30-10-2026", "30/10/2026", "pago "),
            (901002, "C0001", "1001", "2/1", "24,68", "30/09/2026", "30/10/2026", "", "Em aberto"),
        ])

        result = self.clean()

        self.assertEqual(result["counts"][self.receivables_file.name]["loaded"], 1)
        self.assertEqual(result["counts"][self.receivables_file.name]["corrected"], 1)
        self.assertIn(
            {"source_file": self.receivables_file.name, "source_line": 2,
             "action": "corrected", "reason": "money_format"}, result["issues"],
        )
        self.assertIn(
            {"source_file": self.receivables_file.name, "source_line": 3,
             "action": "pending", "reason": "invalid_receivable"}, result["issues"],
        )

    def test_approved_seller_mapping_must_target_an_erp_identity(self):
        self.write_orders([self.order_row(seller="S. One")])
        clean = runpy.run_path(str(SCRIPT))["clean_sources"]

        with self.assertRaisesRegex(ValueError, "Invalid seller mapping"):
            clean(self.customers_file, self.orders_file, self.receivables_file,
                  self.erp_customers, self.erp_products, {"S. One": "Unknown"})
        accepted = clean(self.customers_file, self.orders_file, self.receivables_file,
                         self.erp_customers, self.erp_products, {"S. One": "Seller One"})
        self.assertEqual(accepted["counts"][self.orders_file.name]["loaded"], 1)

    def test_normalized_near_duplicate_discards_only_second_occurrence(self):
        self.write_orders([
            self.order_row(),
            ("1001", "03/02/2025", "Synthetic Electric Ltda", " seller ONE ",
             None, " synthetic cable ", "2 UN", "UN", "12,34", "", " faturado "),
        ])

        result = self.clean()

        self.assertEqual(result["counts"][self.orders_file.name]["loaded"], 1)
        self.assertEqual(result["counts"][self.orders_file.name]["discarded"], 1)
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "discarded", "reason": "duplicate_item"}, result["issues"],
        )
        self.assertFalse(any(entry["source_file"] == self.orders_file.name
                             and entry["source_line"] == 6 and entry["action"] == "corrected"
                             for entry in result["issues"]))

    def test_seller_spelling_duplicates_keep_the_first_line_even_when_mapped(self):
        # D54: the first spreadsheet line wins, even if only the approved mapping
        # matched its seller. A later generation with the mapping therefore swaps
        # which line is loaded, and the history writer refuses it as a conflict.
        self.write_orders([self.order_row(seller="S. One"), self.order_row()])
        clean = runpy.run_path(str(SCRIPT))["clean_sources"]

        unmapped = clean(self.customers_file, self.orders_file, self.receivables_file,
                         self.erp_customers, self.erp_products)
        mapped = clean(self.customers_file, self.orders_file, self.receivables_file,
                       self.erp_customers, self.erp_products, {"S. One": "Seller One"})

        self.assertEqual([row["source_line"] for row in unmapped["items"]], [6])
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 5,
             "action": "pending", "reason": "seller_unmatched"}, unmapped["issues"],
        )
        self.assertEqual([row["source_line"] for row in mapped["items"]], [5])
        self.assertIn(
            {"source_file": self.orders_file.name, "source_line": 6,
             "action": "discarded", "reason": "duplicate_item"}, mapped["issues"],
        )
        self.assertEqual(unmapped["items"][0]["identity_digest"],
                         mapped["items"][0]["identity_digest"])


if __name__ == "__main__":
    unittest.main()
