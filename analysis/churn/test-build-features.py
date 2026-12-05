"""Acceptance tests for churn inputs, causal snapshots, and temporal splits."""

from datetime import date, timedelta
from pathlib import Path
import runpy
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("build-features.py")
ORDER_START = date(2025, 1, 1)
AS_OF = ORDER_START + timedelta(days=60)
RECEIVABLE_HEADER = (
    "id_titulo;id_cliente;num_pedido;parcela;valor;data_emissao;"
    "data_vencimento;data_pagamento;status\n"
)


def write_orders(directory, rows):
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Pedidos"
    for _ in range(3):
        sheet.append([None])
    sheet.append([
        "Nº Pedido", "Data", "Cliente", "Vendedor", "Produto", "Descrição",
        "Qtd", "Un", "Preço Unit.", "Total", "Status",
    ])
    for order, billed_date, customer, status, quantity, price in rows:
        sheet.append([
            order, billed_date, customer, None, None, None,
            quantity, "UN", price, "=NA()", status,
        ])
    workbook.save(directory / "Pedidos 2025-2026 - Comercial.xlsx")


def write_customers(directory, rows):
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Clientes"
    sheet.append(["Cód.", "Segmento", "Situação", "Razão Social"])
    for row in rows:
        sheet.append(row)
    workbook.save(directory / "Clientes - Comercial.xlsx")


class ChurnFeatureTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(SCRIPT.is_file(), "Historical churn features are unavailable")
        self.features = runpy.run_path(str(SCRIPT))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name)

    def snapshot_inputs(self):
        write_orders(self.source, [
            (101, ORDER_START, "C0077", " faturado ", 2, "R$ 12,50"),
            (101, ORDER_START, "C0077", "Faturado", 1, "10.00"),
            (102, AS_OF, "C0077", "Cancelado", 20, 80),
            (103, AS_OF, "C0002", "Cancelado", 1, 30),
            (104, AS_OF + timedelta(days=1), "C0004", "Faturado", 1, 100),
            (105, ORDER_START, "C0005", "Faturado", 1, 10),
            (106, AS_OF + timedelta(days=10), "C0005", "Faturado", 1, 100),
        ])
        write_customers(self.source, [
            ("C0077", "Construtora", "Ativo"),
            ("C0002", "Varejo", "Ativo"),
            ("C0003", "Varejo", "Ativo"),
            ("C0004", "Varejo", "Ativo"),
            ("C0005", "Construtora", "Ativo"),
        ])
        (self.source / "titulos.csv").write_text(RECEIVABLE_HEADER, encoding="utf-8")
        return (
            self.features["load_orders"](self.source),
            self.features["load_receivables"](self.source),
            self.features["load_customers"](self.source),
        )

    def reconcile_billing_dates(self, orders, title_rows):
        write_orders(self.source, orders)
        (self.source / "titulos.csv").write_text(
            RECEIVABLE_HEADER + "\n".join(title_rows) + "\n", encoding="utf-8"
        )
        reconcile = self.features.get("reconcile_billing_dates")
        self.assertTrue(callable(reconcile), "Title-based billing reconciliation is unavailable")
        return reconcile(
            self.features["load_orders"](self.source),
            self.features["load_receivables"](self.source),
        )

    def test_verified_customer_mapping_preserves_legal_suffixes(self):
        write_orders(self.source, [
            (201, ORDER_START, "C0001", "Faturado", 1, 10),
            (201, ORDER_START, "Comercial Exemplo Ltda", "Faturado", 1, 10),
            (202, ORDER_START, "Comercial Exemplo ME", "Faturado", 1, 10),
        ])
        (self.source / "customer-mapping.csv").write_text(
            "status,erp_code,legacy_name\ncnpj_match,C0001,Comercial Exemplo ME\n",
            encoding="utf-8",
        )
        orders = self.features["load_orders"](self.source)
        self.assertEqual(orders["order_id"].tolist(), ["202"])
        self.assertEqual(orders["customer_code"].tolist(), ["C0001"])

    def test_name_only_order_lines_require_full_legal_name_and_matching_title_total(self):
        write_customers(self.source, [
            ("C0001", "Varejo", "Ativo", "Comercial Exemplo ME"),
            ("C0002", "Varejo", "Ativo", "Comercial Exemplo Ltda"),
        ])
        write_orders(self.source, [
            (101, ORDER_START, "C0001", "Faturado", 1, 10),
            (101, ORDER_START, "comercial  exemplo me", "Faturado", 1, 10),
            (102, ORDER_START, "C0001", "Faturado", 1, 10),
            (102, ORDER_START, "Comercial Exemplo Ltda", "Faturado", 1, 10),
            (103, ORDER_START, "C0001", "Faturado", 1, 10),
            (103, ORDER_START, "Comercial Exemplo ME", "Faturado", 1, 10),
            (104, ORDER_START, "Comercial Exemplo ME", "Faturado", 2, 10),
        ])
        title_rows = [
            "1;C0001;101;1/2;10,00;02/01/2025;01/02/2025;;Em aberto",
            "2;C0001;101;2/2;10,00;02/01/2025;01/03/2025;;Em aberto",
            "3;C0001;102;1/1;20,00;02/01/2025;01/03/2025;;Em aberto",
            "4;C0001;103;1/1;19,99;02/01/2025;01/03/2025;;Em aberto",
            "5;C0001;104;1/1;20,00;02/01/2025;01/03/2025;;Em aberto",
        ]
        (self.source / "titulos.csv").write_text(
            RECEIVABLE_HEADER + "\n".join(title_rows) + "\n", encoding="utf-8"
        )
        orders = self.features["load_orders"](self.source)
        self.assertEqual(orders["order_id"].tolist(), ["101"])
        self.assertEqual(orders["customer_code"].tolist(), ["C0001"])
        self.assertEqual(orders["revenue_cents"].tolist(), [2000])
        self.assertEqual(orders.attrs["source_counts"]["recovered_billed_orders"], 1)
        self.assertEqual(orders.attrs["source_counts"]["recovered_name_only_order_lines"], 1)

    def test_billing_date_requires_order_and_customer_and_starts_the_inactivity_clock(self):
        billed = self.reconcile_billing_dates(
            [
                (101, ORDER_START, "C0077", "Faturado", 2, "10.00"),
                (102, ORDER_START, "C0002", "Faturado", 1, "10.00"),
            ],
            [
                "1;C77;101;1/2;10,00;04/01/2025;04/02/2025;;Em aberto",
                "2;C0077;101;2/2;10,00;04/01/2025;04/03/2025;;Em aberto",
                "3;C0002;101;1/1;10,00;02/01/2025;02/02/2025;;Em aberto",
                "4;C0077;102;1/1;10,00;01/01/2025;01/02/2025;;Em aberto",
            ],
        )
        self.assertEqual(billed["order_id"].tolist(), ["101"])
        self.assertEqual(billed["order_date"].dt.date.tolist(), [ORDER_START + timedelta(days=3)])
        self.assertEqual(billed["revenue_cents"].tolist(), [2000])
        counts = billed.attrs["source_counts"]
        self.assertEqual(counts["reconciled_billing_orders"], 1)
        self.assertEqual(counts["unmatched_billing_orders"], 1)

        events = self.features["build_churn_events"](
            billed, event_start=ORDER_START + timedelta(days=90),
            event_end=ORDER_START + timedelta(days=95),
            orders_observed_through=ORDER_START + timedelta(days=95),
        )
        self.assertEqual(events["churn_event_date"].dt.date.tolist(), [ORDER_START + timedelta(days=93)])

    def test_ambiguous_reversed_and_out_of_range_title_dates_are_quarantined(self):
        billed = self.reconcile_billing_dates(
            [(order, ORDER_START, "C0077", "Faturado", 1, 10) for order in range(101, 106)],
            [
                "1;C77;101;1/1;10,00;01/01/2025;01/02/2025;;Em aberto",
                "2;C77;102;1/2;10,00;02/01/2025;02/02/2025;;Em aberto",
                "3;C77;102;2/2;10,00;03/01/2025;03/02/2025;;Em aberto",
                "4;C77;103;1/1;10,00;31/12/2024;01/02/2025;;Em aberto",
                "5;C77;104;1/1;10,00;05/01/2025;01/02/2025;;Em aberto",
                "6;C77;105;1/1;10,00;02/01/2025;01/02/2025;;Em aberto",
                "7;C77;105;1/1;-10,00;02/01/2025;01/02/2025;;Estornado",
            ],
        )
        self.assertEqual(billed["order_id"].tolist(), ["101"])
        counts = billed.attrs["source_counts"]
        self.assertEqual(counts["ambiguous_billing_orders"], 2)
        self.assertEqual(counts["out_of_range_billing_orders"], 2)

    def test_ok_and_ativo_are_equivalent_before_deduplicating_customer_rows(self):
        write_customers(self.source, [
            ("C0001", "Varejo", " OK "),
            ("C0001", "Varejo", "Ativo"),
            ("C0002", "Varejo", "ok"),
            ("C0003", "Varejo", "ok"),
            ("C0003", "Varejo", "Inativo"),
            ("C0004", "Varejo", "Pendente"),
        ])
        customers = self.features["load_customers"](self.source)
        self.assertEqual(
            customers[["customer_code", "status"]].to_records(index=False).tolist(),
            [("C0001", "ativo"), ("C0002", "ativo")],
        )
        self.assertEqual(customers.attrs["source_counts"]["confirmed_active_codes"], 2)
        self.assertEqual(customers.attrs["source_counts"]["conflicting_customer_codes"], 1)
        self.assertEqual(customers.attrs["source_counts"]["unknown_status_customer_codes"], 1)

    def test_billed_order_items_set_revenue_and_one_order_without_future_attributes(self):
        orders, titles, customers = self.snapshot_inputs()
        snapshots = self.features["build_customer_snapshots"](
            orders, titles, customers, [AS_OF], orders_observed_through=AS_OF + timedelta(days=90)
        ).set_index("customer_code")

        self.assertEqual(set(snapshots.index), {"C0077", "C0005"})
        buyer = snapshots.loc["C0077"]
        self.assertEqual(buyer["days_since_last_order"], 60)
        self.assertEqual(buyer["order_count_90d"], 1)
        self.assertEqual(buyer["revenue_90d_cents"], 3500)
        self.assertEqual(buyer["churned_in_horizon"], 1)
        self.assertEqual(buyer["churn_event_date"].date(), AS_OF + timedelta(days=30))
        self.assertEqual(snapshots.loc["C0005", "revenue_90d_cents"], 1000)
        self.assertEqual(snapshots.loc["C0005", "churned_in_horizon"], 0)
        self.assertNotIn("segment", snapshots.columns)

    def test_right_censoring_does_not_create_negative_labels(self):
        orders, titles, customers = self.snapshot_inputs()
        build = self.features["build_customer_snapshots"]
        partially_observed = build(
            orders, titles, customers, [AS_OF], orders_observed_through=AS_OF + timedelta(days=35)
        )
        self.assertEqual(partially_observed["customer_code"].tolist(), ["C0077"])
        self.assertEqual(partially_observed["churned_in_horizon"].tolist(), [1])

        still_censored = build(
            orders, titles, customers, [AS_OF], orders_observed_through=AS_OF + timedelta(days=20)
        )
        self.assertTrue(still_censored.empty)

    def test_buyer_already_at_ninety_days_is_excluded_from_training_snapshots(self):
        orders, titles, customers = self.snapshot_inputs()
        snapshots = self.features["build_customer_snapshots"](
            orders, titles, customers, [ORDER_START + timedelta(days=90)],
            orders_observed_through=ORDER_START + timedelta(days=180),
        )
        self.assertNotIn("C0077", snapshots["customer_code"].tolist())

    def test_receivables_normalize_formats_and_use_payment_dates(self):
        from openpyxl.utils.datetime import to_excel

        serial = int(to_excel(ORDER_START))
        rows = [
            "1;C77;101;1/1;R$ 1.234,56;01/01/2025;2025-02-01;2025-03-10;Pago",
            f"2;C77;101;1/1;1234.56;{serial};01/02/25;2025-02-15;Em aberto",
            "3;C77;101;1/1;99,00;04/03/2025;01/04/2025;;Em aberto",
        ]
        orders, _, customers = self.snapshot_inputs()
        (self.source / "titulos.csv").write_text(
            RECEIVABLE_HEADER + "\n".join(rows), encoding="utf-8"
        )
        titles = self.features["load_receivables"](self.source)
        self.assertEqual(titles["customer_code"].tolist(), ["C0077"] * 3)
        self.assertEqual(titles["amount_cents"].iloc[:2].tolist(), [123456, 123456])
        self.assertEqual(titles["issued_on"].iloc[:2].dt.date.tolist(), [ORDER_START] * 2)

        snapshots = self.features["build_customer_snapshots"](
            orders, titles, customers, [AS_OF], orders_observed_through=AS_OF + timedelta(days=90)
        ).set_index("customer_code")
        buyer = snapshots.loc["C0077"]
        self.assertEqual(buyer["open_receivable_count"], 1)
        self.assertEqual(buyer["overdue_receivable_count"], 1)
        self.assertEqual(buyer["max_days_past_due"], (AS_OF - date(2025, 2, 1)).days)

    def test_title_conflicts_and_reversals_are_quarantined_in_either_input_order(self):
        import pandas as pd

        identical = "1;C77;101;1/1;100,00;01/01/2025;01/02/2025;;Em aberto"
        conflict = "2;C77;102;1/1;200,00;01/01/2025;01/02/2025;;Em aberto"
        reversal = "3;C77;103;1/1;300,00;01/01/2025;01/02/2025;;Em aberto"
        rows = [identical, conflict, reversal, identical, conflict.replace("200,00", "250,00"),
                reversal.replace("300,00", "-300,00").replace("Em aberto", "Estornado")]
        for ordering in (rows, list(reversed(rows))):
            with self.subTest(first_title=ordering[0].split(";")[0]):
                (self.source / "titulos.csv").write_text(
                    RECEIVABLE_HEADER + "\n".join(ordering), encoding="utf-8"
                )
                titles = self.features["load_receivables"](self.source)
                self.assertEqual(titles["amount_cents"].tolist(), [10000])
                counts = titles.attrs["source_counts"]
                self.assertEqual(counts["duplicate_title_rows"], 1)
                self.assertEqual(counts["conflicting_title_groups"], 1)
                self.assertEqual(counts["reversal_title_groups"], 1)

    def test_title_coverage_ends_at_the_latest_issue_or_payment_date_in_the_file(self):
        import pandas as pd

        paid = "1;C77;101;1/1;100,00;01/10/2026;01/11/2026;01/12/2026;Pago"
        unpaid = "2;C77;102;1/1;50,00;15/11/2026;15/12/2026;;Em aberto"
        for rows, expected in (([paid, unpaid], date(2026, 12, 1)), ([unpaid], date(2026, 11, 15))):
            with self.subTest(titles=len(rows)):
                (self.source / "titulos.csv").write_text(
                    RECEIVABLE_HEADER + "\n".join(rows), encoding="utf-8"
                )
                titles = self.features["load_receivables"](self.source)
                self.assertEqual(pd.Timestamp(titles.attrs["observed_through"]).date(), expected)

        (self.source / "titulos.csv").write_text(
            RECEIVABLE_HEADER + "\n".join([paid, unpaid]), encoding="utf-8"
        )
        titles = self.features["load_receivables"](self.source)
        cutoff = date(2026, 12, 1)
        write_orders(self.source, [(101, cutoff - timedelta(days=40), "C0077", "Faturado", 1, 100)])
        write_customers(self.source, [("C0077", "Construtora", "Ativo")])
        snapshots = self.features["build_customer_snapshots"](
            self.features["load_orders"](self.source), titles,
            self.features["load_customers"](self.source), [cutoff, cutoff + timedelta(days=1)],
            orders_observed_through=cutoff + timedelta(days=100),
        )
        counts = snapshots.set_index("snapshot_date")["open_receivable_count"]
        self.assertEqual(counts.loc[pd.Timestamp(cutoff)], 1)
        self.assertTrue(pd.isna(counts.loc[pd.Timestamp(cutoff + timedelta(days=1))]))

    def test_title_file_without_dates_has_no_title_coverage(self):
        (self.source / "titulos.csv").write_text(RECEIVABLE_HEADER, encoding="utf-8")
        titles = self.features["load_receivables"](self.source)
        self.assertIsNone(titles.attrs["observed_through"])

    def test_train_cutoff_and_horizon_must_end_strictly_before_validation(self):
        import pandas as pd

        training_end = date(2025, 1, 31)
        validation_start = training_end + timedelta(days=91)
        snapshots = pd.DataFrame({
            "snapshot_date": pd.to_datetime([training_end, training_end + timedelta(days=1), validation_start]),
        })
        split = self.features["split_train_validation"]
        for overlapping_start in (validation_start - timedelta(days=1), validation_start - timedelta(days=2)):
            with self.subTest(validation_start=overlapping_start), self.assertRaises(ValueError):
                split(snapshots, training_end, overlapping_start)
        train, validation = split(snapshots, training_end, validation_start)
        self.assertEqual(train["snapshot_date"].dt.date.tolist(), [training_end])
        self.assertEqual(validation["snapshot_date"].dt.date.tolist(), [validation_start])


if __name__ == "__main__":
    unittest.main()
