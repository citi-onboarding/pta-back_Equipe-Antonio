"""Run the receivables diagnosis end to end against a local fake ERP."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import runpy
import secrets
import shutil
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit


SCRIPT = Path(__file__).with_name("profile-receivables.py")
CSV = """id_titulo;id_cliente;num_pedido;parcela;valor;data_emissao;data_vencimento;data_pagamento;status
900001;C0001;40001;1/1;100,00;01/09/2026;01/10/2026;;Em aberto
900002;C0002;40002;1/2;R$ 1.234,56;2026-09-10;2026-10-10;2026-10-10;Pago
900002;C0002;40002;1/2;R$ 1.234,56;2026-09-10;2026-10-10;2026-10-10;Pago
901914;C114;43884;1/1;983,48;01/10/2026;31/10/2026;31/10/2026;Pago
901915;;43885;1/1;50,00;02/10/2026;01/11/2026;;Em aberto
900003;C0004;40003;1/1;30,00;01/08/2026;01/09/2026;01/09/2026;Pago
900003;C0004;40003;1/1;-30,00;01/08/2026;01/09/2026;;Estornado
900004;C0005;40004;1/1;10,00;01/09/2026;01/10/2026;01/10/2026;Pago
900004;C0005;40004;1/1;10,00;01/09/2026;01/10/2026;01/10/2026;Pago
"""
ERP = [
    {
        "numero": 901914, "cliente": "C0114", "pedidoErp": 43884, "parcela": "1/1",
        "valorCentavos": 98348, "emissao": "2026-10-01", "vencimento": "2026-10-31",
        "pagamento": "2026-10-31", "status": "PAGO",
        "atualizadoEm": "2026-10-31T06:00:00-03:00",
    },
    {
        "numero": 901915, "cliente": "C0003", "pedidoErp": 43885, "parcela": "1/1",
        "valorCentavos": 5001, "emissao": "2026-10-02", "vencimento": "2026-11-01",
        "pagamento": None, "status": "VENCIDO",
        "atualizadoEm": "2026-11-02T06:00:00-03:00",
    },
    {
        "numero": 920001, "cliente": "C0060", "pedidoErp": 43700, "parcela": "1/1",
        "valorCentavos": 853650, "emissao": "2026-10-01", "vencimento": "2026-10-20",
        "pagamento": None, "status": "VENCIDO",
        "atualizadoEm": "2026-10-21T06:00:00-03:00",
    },
]


class ReceivablesDiagnosisCommandTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(SCRIPT.is_file(), "profile-receivables.py is missing")
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        analysis = self.root / "analysis"
        (analysis / "data").mkdir(parents=True)
        (analysis / "reports").mkdir()
        self.script = analysis / SCRIPT.name
        shutil.copyfile(SCRIPT, self.script)
        (analysis / "data" / "titulos.csv").write_text(CSV, encoding="utf-8")
        self.report = analysis / "reports" / "receivables-profile.md"
        self.download = analysis / "data" / "erp-receivables.json"
        self.key = "test-" + secrets.token_hex(12)
        self.requests = []
        self.responses = []
        self.items = list(ERP)
        self.advertised_total = None
        self.start_erp()
        self.write_env(self.url, self.key)

    def start_erp(self):
        test = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(handler):
                url = urlsplit(handler.path)
                query = parse_qs(url.query)
                test.requests.append((url.path, query))
                if handler.headers.get("X-Api-Key") != test.key:
                    handler.send_error(401)
                    return
                if test.responses:
                    status, headers = test.responses.pop(0)
                    handler.send_response(status)
                    for name, value in headers.items():
                        handler.send_header(name, value)
                    handler.end_headers()
                    return
                page = int(query["pagina"][0])
                size = 2
                body = {
                    "dados": test.items[(page - 1) * size:page * size],
                    "pagina": page,
                    "tamanho": size,
                    "total": test.advertised_total or len(test.items),
                    "totalPaginas": (len(test.items) + size - 1) // size,
                }
                handler.send_response(200)
                handler.send_header("Content-Type", "application/json")
                handler.end_headers()
                handler.wfile.write(json.dumps(body).encode())

            def log_message(handler, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"

    def write_env(self, url, key):
        lines = ["NODE_ENV=development"]
        if url is not None:
            lines.append(f"ERP_API_URL={url}")
        if key is not None:
            lines.append(f"ERP_API_KEY={key}")
        (self.root / ".env").write_text("\n".join(lines) + "\n", encoding="utf-8")

    def run_script(self):
        result = subprocess.run(
            [sys.executable, "-I", str(self.script)],
            cwd=self.root, capture_output=True, text=True, timeout=60,
        )
        self.assertNotIn(self.key, result.stdout + result.stderr)
        return result

    def test_report_answers_both_questions_and_keeps_the_erp_download(self):
        result = self.run_script()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            [(path, query["pagina"], query["tamanho"]) for path, query in self.requests],
            [("/v1/titulos", ["1"], ["50"]), ("/v1/titulos", ["2"], ["50"])],
        )
        download = json.loads(self.download.read_text(encoding="utf-8"))
        self.assertEqual(download["receivables"], ERP)
        self.assertIn("downloadedAt", download)

        self.assertNotIn(b"\r\n", self.report.read_bytes(), "the report must use LF endings")
        report = self.report.read_text(encoding="utf-8")
        self.assertNotIn(self.key, report)
        for expected in (
            "# Receivables profile",
            "File reference date: 2026-10-31",
            "| Rows read | 9 |",
            "| Rows with at least one problem | 9 |",
            "| date-iso | 6 | 2 |",
            "| value-currency-symbol | 2 | 2 |",
            "| duplicate-identical | 2 | 4 |",
            "| duplicate-reversal | 1 | 2 |",
            "| Same number and same value | 1 |",
            "| 901915 | 6 | R$ 50,00 | R$ 50,01 |",
            "| 920001 | 2026-10-01 | 2026-10-21 |",
            "| client | client code format only | 1 |",
            "| client | client missing in the file | 1 | 901915, line 6: empty → C0003 |",
            "| Titles without payment | 1 |",
            "| Rows, counting duplicate copies | 1 |",
            "| Sum | R$ 100,00 |",
            "| 900003 | 8 | R$ -30,00 | 7 |",
        ):
            with self.subTest(expected=expected):
                self.assertIn(expected, report)

    def test_report_states_the_blocking_question_and_overdue_customers(self):
        result = self.run_script()

        self.assertEqual(result.returncode, 0, result.stderr)
        report = self.report.read_text(encoding="utf-8")
        self.assertIn("| Customers with titles due before the file reference date | 1 |", report)
        # The run date changes every day, so the row is matched by pattern.
        self.assertRegex(
            report,
            r"\| Due before the run date \(\d{4}-\d{2}-\d{2}\), if still unpaid "
            r"\| 1 titles, 1 customers \(R\$ 100,00\) \|",
        )
        self.assertIn("block new orders too?", report)

    def test_rate_limited_page_is_retried_after_the_advertised_delay(self):
        self.responses = [(429, {"Retry-After": "0"})]

        result = self.run_script()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([query["pagina"] for _, query in self.requests], [["1"], ["1"], ["2"]])

    def test_erp_failure_stops_without_leaking_the_key_or_replacing_outputs(self):
        self.report.write_text("previous report\n", encoding="utf-8")
        self.responses = [(429, {"Retry-After": "0"}), (503, {"Retry-After": "120"})]

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERP returned HTTP 503", result.stderr)
        self.assertEqual(self.report.read_text(encoding="utf-8"), "previous report\n")
        self.assertFalse(self.download.exists())

    def test_csv_structure_errors_identify_the_problem_without_replacing_outputs(self):
        csv_path = self.root / "analysis" / "data" / "titulos.csv"
        for csv_text, expected in (
            ("wrong;header\n", "Unexpected header in the receivables file"),
            (CSV + "900005;C0005\n", f"Line {len(CSV.splitlines()) + 1} has 2 fields"),
        ):
            with self.subTest(expected=expected):
                csv_path.write_text(csv_text, encoding="utf-8")
                result = self.run_script()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(expected, result.stderr)
                self.assertFalse(self.report.exists())
                self.assertFalse(self.download.exists())
        self.assertEqual(self.requests, [])

    def test_compact_erp_date_is_rejected_without_replacing_outputs(self):
        self.items = [dict(ERP[0], emissao="20261001"), *ERP[1:]]
        self.download.write_text("previous download\n", encoding="utf-8")

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid ERP receivable", result.stderr)
        self.assertEqual(self.download.read_text(encoding="utf-8"), "previous download\n")
        self.assertFalse(self.report.exists())

    def test_wrong_key_is_reported_without_echoing_it(self):
        self.write_env(self.url, "wrong-" + self.key)

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERP returned HTTP 401", result.stderr)
        self.assertNotIn("wrong-", result.stderr)

    def test_missing_settings_or_a_url_with_a_path_are_rejected_before_any_request(self):
        cases = (
            (None, self.key, "ERP_API_URL is missing"),
            (self.url, None, "ERP_API_KEY is missing"),
            (self.url + "/docs/", self.key, "ERP_API_URL must not contain a path"),
        )
        for url, key, message in cases:
            with self.subTest(message=message):
                self.write_env(url, key)
                result = self.run_script()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
        self.assertEqual(self.requests, [])

    def test_plain_http_to_a_remote_host_is_rejected_with_a_clear_message(self):
        self.write_env("http://erp.invalid", self.key)

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERP_API_URL must use HTTPS", result.stderr)
        self.assertNotIn("Check titulos.csv", result.stderr)
        self.assertFalse(self.report.exists())

    def test_pages_beyond_the_advertised_total_are_rejected(self):
        self.items = ERP * 10
        self.advertised_total = len(ERP)

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Inconsistent ERP pagination", result.stderr)
        self.assertEqual(len(self.requests), 2)
        self.assertFalse(self.report.exists())

    def test_invalid_erp_items_are_rejected(self):
        changes = (
            {"status": "CANCELADO"},
            {"emissao": "20261001"},
            {"vencimento": "2026-W40-1"},
            {"pagamento": "2026-10-31T10:00:00"},
        )
        for change in changes:
            with self.subTest(change=change):
                self.report.unlink(missing_ok=True)
                self.items = [dict(ERP[0], **change), *ERP[1:]]

                result = self.run_script()

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Invalid ERP receivable", result.stderr)
                self.assertFalse(self.report.exists())

    def test_report_directory_is_rejected_before_the_download_is_touched(self):
        self.download.write_text("previous download\n", encoding="utf-8")
        self.report.mkdir()

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Output path is not a regular file: receivables-profile.md", result.stderr)
        self.assertEqual(self.download.read_text(encoding="utf-8"), "previous download\n")
        self.assertEqual(
            sorted(path.name for path in self.report.parent.iterdir()),
            ["receivables-profile.md"],
        )

    def test_missing_report_folder_is_reported_without_touching_the_download(self):
        self.download.write_text("previous download\n", encoding="utf-8")
        self.report.parent.rmdir()

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("receivables-profile.md", result.stderr)
        self.assertNotIn("Check titulos.csv", result.stderr)
        self.assertEqual(self.download.read_text(encoding="utf-8"), "previous download\n")
        self.assertFalse(self.report.parent.exists())


class OutputStagingTests(unittest.TestCase):
    def test_staging_folders_use_ignored_prefixes(self):
        created = []
        real = tempfile.TemporaryDirectory

        def recording(*args, **kwargs):
            folder = real(*args, **kwargs)
            created.append(Path(folder.name).name)
            return folder

        # The script imports TemporaryDirectory when it loads, so patch before loading.
        with mock.patch("tempfile.TemporaryDirectory", recording):
            namespace = runpy.run_path(str(SCRIPT))
        publish_outputs = namespace.get("publish_outputs")
        self.assertIsNotNone(publish_outputs, "profile-receivables.py must define publish_outputs")

        with tempfile.TemporaryDirectory() as root:
            data, reports = Path(root) / "data", Path(root) / "reports"
            data.mkdir()
            reports.mkdir()
            publish_outputs(
                data / "erp-receivables.json", "{}\n", reports / "receivables-profile.md", "r\n"
            )

        self.assertTrue(any(name.startswith(".erp-receivables-") for name in created), created)
        self.assertTrue(any(name.startswith(".receivables-report-") for name in created), created)

    def test_report_staging_folder_is_ignored_by_git(self):
        repo = Path(__file__).resolve().parents[1]
        try:
            inside = subprocess.run(
                ["git", "rev-parse", "--is-inside-work-tree"],
                cwd=repo, capture_output=True, text=True,
            )
        except FileNotFoundError:
            self.skipTest("git is not installed")
        if inside.returncode != 0:
            self.skipTest("not inside a Git work tree")

        # The trailing slash is required: the .gitignore pattern matches folders only.
        result = subprocess.run(
            ["git", "check-ignore", "-q", "--no-index", "analysis/reports/.receivables-report-test/"],
            cwd=repo, capture_output=True, text=True,
        )

        self.assertEqual(result.returncode, 0, "analysis/reports/.receivables-report-*/ must be ignored")


if __name__ == "__main__":
    unittest.main()
