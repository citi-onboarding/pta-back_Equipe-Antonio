"""Exercise the orders diagnosis with synthetic workbooks."""

from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import re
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


if __name__ == "__main__":
    unittest.main()
