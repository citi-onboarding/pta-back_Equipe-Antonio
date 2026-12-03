"""Build an isolated, entirely synthetic legacy generation for rehearsal."""

import csv
from datetime import datetime
import json
from pathlib import Path
import runpy
import sys
from uuid import uuid4

from openpyxl import Workbook


ROOT = Path(__file__).resolve().parent / "data"
ORDER_HEADERS = (
    "Nº Pedido", "Data", "Cliente", "Vendedor", "Produto", "Descrição",
    "Qtd", "Un", "Preço Unit.", "Total", "Status",
)
RECEIVABLE_HEADERS = (
    "id_titulo", "id_cliente", "num_pedido", "parcela", "valor",
    "data_emissao", "data_vencimento", "data_pagamento", "status",
)


def create():
    directory = ROOT / ("synthetic-rehearsal-" + uuid4().hex)
    directory.mkdir(parents=True)
    customer_path = directory / "customers.xlsx"
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Clientes"
    sheet.append(("Razão Social", "CNPJ", "Contato", "Telefone", "E-mail"))
    sheet.append(("Legacy Synthetic Shop", "12.345.678/0001-90", "Private Contact", "555-0100", "private@example.test"))
    workbook.save(customer_path)
    workbook.close()

    order_path = directory / "orders.xlsx"
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Pedidos"
    sheet.append(("Synthetic fixture",))
    sheet.append(())
    sheet.append(())
    sheet.append(ORDER_HEADERS)
    sheet.append(("1001", datetime(2025, 2, 3), "C0001", "V01", "P00001",
                  "Synthetic Cable", 2, "UN", 12.34, "=G5*I5", "Faturado"))
    sheet.cell(5, 2).number_format = "DD/MM/YYYY"
    sheet.cell(5, 9).number_format = "#,##0.00"
    workbook.save(order_path)
    workbook.close()

    receivable_path = directory / "Títulos - Financeiro.csv"
    with receivable_path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter=";")
        writer.writerow(RECEIVABLE_HEADERS)
        writer.writerow((901001, "C0001", "1001", "1/1", "24,68", "30/09/2026",
                         "30/10/2026", "30/10/2026", "Pago"))

    snapshot = directory / "snapshot.json"
    snapshot.write_text(json.dumps({
        "customers": [["C0001", "Synthetic Electric", "12345678000190", "V01"]],
        "products": [["P00001", "Synthetic Cable", "UN"]],
    }), encoding="utf-8")
    prepare = runpy.run_path(str(Path(__file__).with_name("clean-history.py")))["prepare_generation"]
    manifest = prepare(customer_path, order_path, receivable_path, snapshot, directory / "history")
    return directory, manifest["generation"]


if __name__ == "__main__":
    try:
        path, generation = create()
    except Exception:
        print("Synthetic history rehearsal preparation failed.", file=sys.stderr)
        sys.exit(1)
    print(path)
    print(generation)
