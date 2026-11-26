"""Exercise the diagnosis command in an isolated repository layout."""

import csv
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from urllib.parse import parse_qs, urlsplit

from openpyxl import Workbook


class DiagnosisCommandTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        analysis = self.root / "analysis"
        data = analysis / "data"
        reports = analysis / "reports"
        data.mkdir(parents=True)
        reports.mkdir()
        self.script = analysis / "match-customers.py"
        shutil.copyfile(Path(__file__).with_name(self.script.name), self.script)
        self.mapping = data / "customer-mapping.csv"
        self.report = reports / "customers-match.md"

        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Clientes"
        sheet.append(["CADASTRO DE CLIENTES – COMERCIAL"])
        sheet.append([])
        sheet.append(["Cód.", "Razão Social", "CNPJ"])
        sheet.append(["001", "Old North", "01.234.567/0001-90"])
        sheet.append(["002", "Old North", "01234567000190"])
        sheet.append(["003", "Const. South", None])
        sheet.append(["004", "West", None])
        workbook.save(data / "Clientes - Comercial.xlsx")

        self.pages = []
        self.fail_second = False
        self.status = None

        class Handler(BaseHTTPRequestHandler):
            def do_GET(handler):
                url = urlsplit(handler.path)
                if url.path != "/v1/clientes" or handler.headers.get("X-Api-Key") != "test-key":
                    handler.send_error(403)
                    return
                if self.status:
                    handler.send_error(self.status)
                    return
                page = int(parse_qs(url.query).get("pagina", ["1"])[0])
                self.pages.append(page)
                if page not in (1, 2) or (page == 2 and self.fail_second):
                    handler.send_error(422)
                    return
                customer = (
                    {"codigo": "A", "razaoSocial": "North", "cnpj": "01234567000190"}
                    if page == 1 else
                    {"codigo": "B", "razaoSocial": "Construtora South", "cnpj": "22222222000122"}
                )
                handler.send_response(200)
                handler.send_header("Content-Type", "application/json")
                handler.end_headers()
                handler.wfile.write(json.dumps({
                    "dados": [customer], "pagina": page, "tamanho": 1,
                    "total": 2, "totalPaginas": 2,
                }).encode())

            def log_message(handler, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.env_file = self.root / ".env"
        self.erp_url = f"http://127.0.0.1:{server.server_port}"
        self.env_file.write_text(f"ERP_API_URL={self.erp_url}\nERP_API_KEY=test-key\n")

    def run_command(self):
        env = os.environ.copy()
        for key in ("ERP_API_KEY", "ERP_API_URL"):
            env.pop(key, None)
        env["NO_PROXY"] = "127.0.0.1"
        return subprocess.run(
            [sys.executable, self.script], cwd=self.root, env=env,
            capture_output=True, text=True, timeout=15,
        )

    def test_complete_diagnosis(self):
        result = self.run_command()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.pages, [1, 2])
        with self.mapping.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(
            [(r["source_row"], r["status"], r["erp_code"]) for r in rows],
            [("4", "cnpj_match", "A"), ("5", "cnpj_match", "A"),
             ("6", "name_review", "B"), ("7", "unmatched", "")],
        )
        for row in rows[2:]:
            self.assertTrue(row["reason"].strip())
        report = self.report.read_text()
        for group, count in (("cnpj_match", 2), ("name_review", 1), ("unmatched", 1)):
            self.assertRegex(report, rf"(?im)^.*{group}[^\n\d]*{count}\b")
        self.assertRegex(report, r"(?im)^.*\b4\s*,\s*5\b")

    def test_numeric_cnpj_cell_matches_the_erp(self):
        from openpyxl import load_workbook

        workbook_path = self.mapping.with_name("Clientes - Comercial.xlsx")
        workbook = load_workbook(workbook_path)
        workbook["Clientes"]["C5"] = 1234567000190
        workbook.save(workbook_path)

        result = self.run_command()

        self.assertEqual(result.returncode, 0, result.stderr)
        with self.mapping.open(encoding="utf-8-sig", newline="") as stream:
            row = next(r for r in csv.DictReader(stream) if r["source_row"] == "5")
        self.assertEqual(
            (row["status"], row["erp_code"], row["cnpj"]),
            ("cnpj_match", "A", "01234567000190"),
        )

    def test_erp_error_reports_the_cause_without_secrets_or_rows(self):
        self.status = 401
        result = self.run_command()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Customer diagnosis failed", result.stderr)
        self.assertIn("HTTP 401", result.stderr)
        for secret in ("test-key", "Old North", "01234567000190"):
            self.assertNotIn(secret, result.stderr)

    def test_missing_erp_key_names_the_variable_and_file(self):
        self.env_file.write_text(f"ERP_API_URL={self.erp_url}\n")
        result = self.run_command()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERP_API_KEY", result.stderr)
        self.assertIn(".env", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_missing_spreadsheet_shows_the_expected_path(self):
        self.mapping.with_name("Clientes - Comercial.xlsx").unlink()
        result = self.run_command()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Clientes - Comercial.xlsx", result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_leftover_publish_directory_does_not_block_a_new_run(self):
        (self.mapping.parent / ".customer-mapping-publish").mkdir()
        result = self.run_command()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.mapping.is_file())
        self.assertTrue(self.report.is_file())

    def test_footer_row_without_name_or_cnpj_is_not_a_customer(self):
        from openpyxl import load_workbook

        workbook_path = self.mapping.with_name("Clientes - Comercial.xlsx")
        workbook = load_workbook(workbook_path)
        workbook["Clientes"].append(["TOTAL"])
        workbook.save(workbook_path)

        result = self.run_command()

        self.assertEqual(result.returncode, 0, result.stderr)
        with self.mapping.open(encoding="utf-8-sig", newline="") as stream:
            rows = [r["source_row"] for r in csv.DictReader(stream)]
        self.assertEqual(rows, ["4", "5", "6", "7"])
        report = self.report.read_text()
        self.assertIn("Spreadsheet rows: 4.", report)
        self.assertRegex(report, r"(?im)^.*unmatched[^\n\d]*1\b")

    def test_report_directory_is_rejected_before_the_csv_is_touched(self):
        self.report.mkdir()
        self.mapping.write_bytes(b"previous mapping")
        before = self.mapping.stat().st_ino

        result = self.run_command()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("customers-match.md", result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual(self.mapping.stat().st_ino, before)
        self.assertEqual(self.mapping.read_bytes(), b"previous mapping")

    def test_report_write_failure_preserves_both_previous_outputs(self):
        self.mapping.write_bytes(b"previous mapping")
        self.report.write_bytes(b"previous report")
        self.addCleanup(self.report.parent.chmod, 0o700)
        self.report.chmod(0o400)
        self.report.parent.chmod(0o500)

        result = self.run_command()

        self.assertEqual(self.pages, [1, 2])
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.report.read_bytes(), b"previous report")
        self.assertEqual(self.mapping.read_bytes(), b"previous mapping")

    def test_report_replacement_failure_rolls_back_csv_publication(self):
        self.report.mkdir()
        for previous in (None, b"previous mapping"):
            with self.subTest(previous=previous):
                if previous is not None:
                    self.mapping.write_bytes(previous)
                result = self.run_command()
                self.assertNotEqual(result.returncode, 0)
                self.assertTrue(self.report.is_dir())
                if previous is None:
                    self.assertFalse(self.mapping.exists())
                else:
                    self.assertEqual(self.mapping.read_bytes(), previous)

    def test_failed_second_page_preserves_previous_outputs(self):
        self.fail_second = True
        for path in (self.mapping, self.report):
            path.write_bytes(b"previous result")
        result = self.run_command()
        self.assertEqual(self.pages, [1, 2])
        self.assertNotEqual(result.returncode, 0)
        for path in (self.mapping, self.report):
            self.assertEqual(path.read_bytes(), b"previous result")


if __name__ == "__main__":
    unittest.main()
