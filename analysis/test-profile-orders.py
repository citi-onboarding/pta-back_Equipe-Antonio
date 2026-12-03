"""Exercise the orders diagnosis with synthetic workbooks."""

from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import re
import runpy
import shutil
import subprocess
import sys
import unittest

from openpyxl import Workbook


SCRIPT = Path(__file__).with_name("profile-orders.py")
HEADERS = (
    "Nº Pedido", "Data", "Cliente", "Vendedor", "Produto", "Descrição",
    "Qtd", "Un", "Preço Unit.", "Total", "Status",
)


class OrdersProfileTests(unittest.TestCase):
    def test_text_quantity_with_thousands_separator_is_not_decimal(self):
        module = runpy.run_path(str(SCRIPT))
        parse_quantity = module["profile_quantity"]
        cell_type = module["Cell"]

        self.assertEqual(parse_quantity(cell_type(kind="text", value="1.000"), "un"), 1000)
        self.assertEqual(parse_quantity(cell_type(kind="text", value="1.000 UN"), "un"), 1000)

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        analysis = self.root / "analysis"
        (analysis / "data").mkdir(parents=True)
        (analysis / "reports").mkdir()
        self.script = analysis / SCRIPT.name
        shutil.copyfile(SCRIPT, self.script)
        self.source = analysis / "data" / "Pedidos 2025-2026 - Comercial.xlsx"
        self.report = analysis / "reports" / "orders-profile.md"

    def write_workbook(self, rows):
        workbook = Workbook()
        self.addCleanup(workbook.close)
        sheet = workbook.active
        sheet.title = "Pedidos"
        sheet.append(["Synthetic fixture"])
        sheet.append([])
        sheet.append([])
        sheet.append(HEADERS)
        for row in rows:
            sheet.append(row)
            number = sheet.max_row
            if isinstance(row[1], datetime):
                sheet.cell(number, 2).number_format = "DD/MM/YYYY"
            if isinstance(row[8], (int, float)):
                sheet.cell(number, 9).number_format = "#,##0.00"
        workbook.save(self.source)

    def run_profile(self, rows):
        self.write_workbook(rows)
        original = self.source.read_bytes()
        result = subprocess.run(
            [sys.executable, "-I", str(self.script)],
            cwd=self.root,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.source.read_bytes(), original)
        return self.report.read_text(encoding="utf-8")

    def assert_count(self, report, category, count, rows):
        result = {}
        for line in report.splitlines():
            if line.startswith("|"):
                label, value, examples, *_ = (cell.strip() for cell in line.split("|")[1:-1])
                result[label] = (value, examples)
        self.assertEqual(result.get(category), (str(count), rows), category)

    def test_diagnoses_duplicate_types_and_preserves_distinct_order_lines(self):
        row = [
            "1001", datetime(2025, 2, 3), "C0001", "Seller", "P00001",
            "Synthetic item", 1, "UN", 1234.56, "=G5*I5", "Ativo",
        ]
        duplicate = [*row]
        duplicate[9] = "=G6*I6"
        near = [*row]
        near[1] = "2025-02-03"
        near[8] = "1.234,56"
        near[9] = "=G7*I7"
        distinct = [*row]
        distinct[0] = "1002"
        report = self.run_profile([row, duplicate, near, distinct])

        self.assertIn("**4 linhas preenchidas** e **11 colunas**", report)
        self.assert_count(report, "Duplicata exata", 1, "6")
        self.assert_count(report, "Quase duplicata", 1, "7")
        self.assert_count(report, "Data nativa do Excel", 3, "5, 6, 8")
        self.assert_count(report, "Texto aaaa-mm-dd", 1, "7")
        self.assert_count(report, "Número com formato decimal do Excel", 3, "5, 6, 8")
        self.assert_count(report, "Texto com vírgula decimal", 1, "7")
        self.assert_count(report, "Fórmula sem valor em cache", 4, "5, 6, 7")

    def test_measures_identifier_anomalies_and_unusual_quantities(self):
        rows = [
            ["101", "3/fev/25", "Synthetic customer", "Seller", None, "Item", "1,5 UN", "UN", "12.50", 1, "Ativo"],
            ["102", "03/02/2025", "C12", "Seller", "P12", "Item", "bad", "UN", 1, 1, "Ativo"],
            ["103", "03.02.2025", None, "Seller", "P00001", "Item", 0, "UN", 1, 1, "Ativo"],
            ["104", "2025-02-03", "C0001", "Seller", "P00001", "Item", 1, "UN", 1, 1, "Ativo"],
            ["105", "2025-02-03", "C0001", "Seller", "P00001", "Item", 1, "UN", 1, 1, "Ativo"],
            ["106", "2025-02-03", "C0001", "Seller", "P00001", "Item", 1, "UN", 1, 1, "Ativo"],
            ["107", "2025-02-03", "C0001", "Seller", "P00001", "Item", 100, "UN", 1, 1, "Ativo"],
        ]
        report = self.run_profile(rows)

        for category, count, examples in (
            ("Cliente só pelo nome", 1, "5"),
            ("Cliente ausente", 1, "7"),
            ("Código de cliente fora do padrão", 1, "6"),
            ("Código de produto ausente", 1, "5"),
            ("Código de produto fora do padrão", 1, "6"),
            ("Quantidade em texto", 2, "5, 6"),
            ("Quantidade ausente ou inválida", 1, "6"),
            ("Quantidade zero ou negativa", 1, "7"),
            ("Quantidade fracionária", 1, "5"),
            ("Quantidade alta para a unidade", 1, "11"),
            ("Texto d/mmm/aa ou d/mmm/aaaa", 1, "5"),
            ("Texto dd/mm/aaaa", 1, "6"),
            ("Texto dd.mm.aaaa", 1, "7"),
            ("Texto numérico com ponto ou inteiro", 1, "5"),
        ):
            with self.subTest(category=category):
                self.assert_count(report, category, count, examples)
        self.assertNotIn("Synthetic customer", report)
        self.assertIsNone(re.search(r"(?im)`3/fev/25`.*(?:zero|0) ocorrências", report))

    def test_counts_canceled_rows_separately_from_distinct_orders(self):
        rows = [
            ["101", "2025-02-03", "C0001", "Seller", "P00001", "Item A", 1, "UN", 1, 1, "Cancelado"],
            ["101", "2025-02-03", "C0001", "Seller", "P00002", "Item B", 1, "UN", 1, 1, " cancelado "],
            ["102", "2025-02-03", "C0001", "Seller", "P00001", "Item A", 1, "UN", 1, 1, "Cancelada"],
            ["103", "2025-02-03", "C0001", "Seller", "P00001", "Item A", 1, "UN", 1, 1, "Ativo"],
        ]
        report = self.run_profile(rows)

        self.assert_count(report, "Linha com pedido cancelado", 3, "5, 6, 7")
        self.assertIsNotNone(
            re.search(r"(?i)\b2\b[* ]+pedidos distintos\b", report),
            "The report must state that three canceled rows belong to two distinct orders.",
        )

    def test_distinguishes_subtotals_from_orders_with_total_in_a_name(self):
        rows = [
            ["101", datetime(2025, 2, 3), "Total Comercial", "Seller", "P00001", "Item", 1, "UN", 1, 1, "Cancelado"],
            ["102", "03/02/2025", "C0001", "Seller", None, "Total Flex", 1, "UN", 1, 1, "Ativo"],
            [None, None, None, None, None, "Subtotal", None, None, None, "=SUM(J5:J6)", None],
        ]
        report = self.run_profile(rows)

        for category, count, examples in (
            ("Linha de total ou subtotal", 1, "7"),
            ("Linha com pedido cancelado", 1, "5"),
            ("Data nativa do Excel", 1, "5"),
            ("Texto dd/mm/aaaa", 1, "6"),
            ("Código de produto ausente", 1, "6"),
        ):
            with self.subTest(category=category):
                self.assert_count(report, category, count, examples)
        self.assertNotIn("Total Comercial", report)

    def test_explains_synthetic_examples_and_highlights_unobserved_month_format(self):
        rows = [
            ["101", "2025-02-03", "C0001", "Seller", "P00001", "Item", 1, "UN", 1234.56, 1, "Ativo"],
            ["102", "03/02/2025", "C0001", "Seller", "P00001", "Item", 1, "UN", 1234.56, 1, "Ativo"],
            ["103", "03.02.2025", "C0001", "Seller", "P00001", "Item", 1, "UN", 1234.56, 1, "Ativo"],
        ]
        report = self.run_profile(rows)

        for example in ("2025-02-03", "03/02/2025", "03.02.2025", "1.234,56"):
            with self.subTest(example=example):
                self.assertIn(f"`{example}`", report)
        self.assertRegex(report, r"(?i)exemplos sintéticos")
        self.assertIsNotNone(
            re.search(r"(?im)`3/fev/25`.*(?:zero|0) ocorrências", report),
            "The localized example must be identified as a format with no occurrences.",
        )

    def order_row(self, order="101", customer="C0001", seller="Seller",
                  product="P00001", description="Item", status="Faturado"):
        return [order, "2025-02-03", customer, seller, product, description, 1, "UN", 1, 1, status]

    def rule_of(self, report, section, label):
        body = report.partition(f"## {section}")[2].partition("## ")[0]
        for line in body.splitlines():
            cells = [cell.strip() for cell in line.split("|")[1:-1]]
            if cells and cells[0] == label:
                return cells[-1]
        self.fail(f"Missing {label} in {section}")

    def test_matches_duplicates_across_seller_spellings_without_printing_names(self):
        report = self.run_profile([
            self.order_row(seller="Synthetic Ana"),
            self.order_row(seller="Synthetic Aninha", product="P00002", description="Other"),
            self.order_row(order="102", seller="Synthetic Ana"),
            self.order_row(order="102", seller="Synthetic Aninha"),
            self.order_row(order="103", seller="Synthetic Aninha", product="P00003", description="Third"),
            self.order_row(order="103", seller="Synthetic A.", product="P00004", description="Fourth"),
            self.order_row(order=None, seller="Synthetic Bruno"),
            self.order_row(order=None, seller="Synthetic Dora", product="P00002", description="Other"),
        ])

        self.assert_count(report, "Quase duplicata", 1, "8")
        self.assertIn("**5 grafias** de vendedor correspondem a **3 pessoas**", report)
        self.assert_count(report, "Vendedor A", 3, "6")
        self.assert_count(report, "Vendedor B", 1, "1")
        self.assert_count(report, "Vendedor C", 1, "1")
        self.assertIn("aparece junto em **1** pedido", report)
        self.assertNotRegex(report, r"(?i)synthetic (ana|aninha|a\.|bruno|dora)")

    def test_resolves_a_name_only_customer_from_the_same_order(self):
        report = self.run_profile([
            self.order_row(),
            self.order_row(customer="Synthetic customer"),
            self.order_row(order="102", customer="Synthetic customer"),
        ])

        self.assert_count(report, "Quase duplicata", 1, "6")
        self.assert_count(report, "Cliente resolvido pelo pedido", 1, "6")
        self.assert_count(report, "Cliente sem código no pedido", 1, "7")
        self.assert_count(report, "Cliente com dois códigos no pedido", 0, "—")
        self.assertNotIn("Buscar o código no cadastro", report)
        self.assertNotIn("Synthetic customer", report)

    def test_keeps_a_customer_unresolved_when_the_order_has_two_codes(self):
        report = self.run_profile([
            self.order_row(customer="C0001"),
            self.order_row(customer="C0002"),
            self.order_row(customer="Synthetic customer"),
        ])

        self.assert_count(report, "Cliente com dois códigos no pedido", 1, "7")
        self.assert_count(report, "Cliente resolvido pelo pedido", 0, "—")
        self.assert_count(report, "Quase duplicata", 0, "—")

    def test_resolves_a_missing_product_code_from_the_description(self):
        report = self.run_profile([
            self.order_row(description="Item A"),
            self.order_row(product=None, description="item  a "),
            self.order_row(order="102", product=None, description="Unknown item"),
        ])

        self.assert_count(report, "Quase duplicata", 1, "6")
        self.assert_count(report, "Produto resolvido pela descrição", 1, "6")
        self.assert_count(report, "Produto sem código para a descrição", 1, "7")
        self.assertIn("**1 código de produto** com **2 grafias de descrição**", report)

    def test_leaves_a_description_shared_by_two_codes_unresolved(self):
        report = self.run_profile([
            self.order_row(product="P00001"),
            self.order_row(product="P00002"),
            self.order_row(product=None),
        ])

        self.assert_count(report, "Produto com descrição ambígua", 1, "7")
        self.assert_count(report, "Produto resolvido pela descrição", 0, "—")
        self.assert_count(report, "Quase duplicata", 0, "—")

    def test_matches_a_coded_line_despite_another_description_spelling(self):
        report = self.run_profile([
            self.order_row(description="Item A 10 mm"),
            self.order_row(description="ITEM A 10MM"),
            self.order_row(order="102", description="ITEM A 10MM"),
            self.order_row(order="102", product=None, description="ITEM A 10MM"),
            self.order_row(order="102", product=None, description="Item A 10 mm"),
        ])

        self.assert_count(report, "Quase duplicata", 3, "6, 8, 9")

    def test_keeps_lines_that_differ_in_one_compared_value(self):
        changes = ((1, "2025-02-04"), (6, 2), (7, "CX"), (8, 2), (10, "Cancelado"))
        rows = [self.order_row()]
        for column, value in changes:
            row = self.order_row()
            row[column] = value
            rows.append(row)
        report = self.run_profile(rows)

        self.assert_count(report, "Duplicata exata", 0, "—")
        self.assert_count(report, "Quase duplicata", 0, "—")

    def test_matches_lines_without_any_product_code_by_description(self):
        report = self.run_profile([
            self.order_row(product=None, description="Unknown item"),
            self.order_row(product=None, description="unknown  item "),
            self.order_row(product=None, description="Another item"),
        ])

        self.assert_count(report, "Quase duplicata", 1, "6")

    def test_ignores_the_seller_of_a_subtotal_line(self):
        report = self.run_profile([
            self.order_row(),
            [None, None, None, "Synthetic footer", None, "Subtotal", None, None, None, 1, None],
        ])

        self.assertRegex(report, r"\*\*1 grafia\*\*.*\*\*1 pessoa\*\*")

    def test_lists_known_status_spellings_and_hides_unknown_values(self):
        statuses = ("Faturado", "Faturado", "FATURADO", "faturado ", "Cancelado",
                    "cancelado ", "CANCELADO", "Synthetic Person", None)
        report = self.run_profile([
            self.order_row(order=str(index), status=status)
            for index, status in enumerate(statuses, 101)
        ])

        for spelling, count, value in (
            ("`Faturado`", 2, "faturado"),
            ("`FATURADO`", 1, "faturado"),
            ("`faturado ` (com espaço)", 1, "faturado"),
            ("`Cancelado`", 1, "cancelado"),
            ("`cancelado ` (com espaço)", 1, "cancelado"),
            ("`CANCELADO`", 1, "cancelado"),
            ("Outro valor", 1, "Enviar para pendências"),
            ("Vazio", 1, "Enviar para pendências"),
        ):
            with self.subTest(spelling=spelling):
                self.assert_count(report, spelling, count, value)
        self.assertNotIn("Synthetic Person", report)

    def test_summarizes_orders_doubled_items_and_date_rules(self):
        row = self.order_row()
        unreadable = self.order_row(order="102", product="P00002", description="Other")
        unreadable[1] = "sometime"
        report = self.run_profile([row, [*row], self.order_row(order="102"), unreadable])

        self.assertEqual(
            self.rule_of(report, "Formatos de data", "Data em texto não reconhecida"),
            "Enviar para pendências.",
        )
        self.assertEqual(self.rule_of(report, "Formatos de data", "Data inválida ou ausente"), "—")

        self.assertIn("**2 números de pedido distintos**", report)
        self.assertIn("Itens lançados em dobro: **1** (1 por duplicata exata e 0 por quase duplicata)", report)
        self.assertNotIn("15.359", report)
        self.assertEqual(self.rule_of(report, "Formatos de data", "Data nativa do Excel"), "—")
        self.assertEqual(
            self.rule_of(report, "Formatos de data", "Texto aaaa-mm-dd"),
            "Converter e gravar como data.",
        )
        self.assertNotIn("dd/mm/aaaa e enviar", report)

if __name__ == "__main__":
    unittest.main()
