"""Profile the legacy orders workbook without changing or exposing source data."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path, PurePosixPath
import re
from statistics import quantiles
import sys
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "data" / "Pedidos 2025-2026 - Comercial.xlsx"
REPORT = ROOT / "reports" / "orders-profile.md"
XML = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
HEADERS = (
    "Nº Pedido", "Data", "Cliente", "Vendedor", "Produto", "Descrição",
    "Qtd", "Un", "Preço Unit.", "Total", "Status",
)
INPUT_COLUMNS = "ABCDEFGHIK"
MONTHS = "jan fev mar abr mai jun jul ago set out nov dez".split()


@dataclass(frozen=True)
class Cell:
    kind: str = ""
    value: str = ""
    style: int = 0
    formula: str | None = None
    date_format: bool = False


def read_workbook(path):
    with ZipFile(path) as archive:
        book = ElementTree.fromstring(archive.read("xl/workbook.xml"))
        sheet = next(
            (item for item in book.iter(XML + "sheet") if item.get("name") == "Pedidos"),
            None,
        )
        if sheet is None:
            raise ValueError("Missing orders sheet")
        relationships = ElementTree.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        target = next(item.get("Target") for item in relationships if item.get("Id") == sheet.get(REL + "id"))
        member = target.lstrip("/") if target.startswith("/") else str(PurePosixPath("xl", target))
        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            shared = ElementTree.fromstring(archive.read("xl/sharedStrings.xml"))
            strings = ["".join(t.text or "" for t in item.iter(XML + "t")) for item in shared]
        styles = ElementTree.fromstring(archive.read("xl/styles.xml"))
        format_ids = [int(item.get("numFmtId", "0")) for item in styles.find(XML + "cellXfs")]
        custom_date_ids = {
            int(item.get("numFmtId"))
            for item in styles.iter(XML + "numFmt")
            if re.search(r"[yd]", re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', "", item.get("formatCode", "")).lower())
        }
        date_base = datetime(1899, 12, 30)
        props = book.find(XML + "workbookPr")
        if props is not None and props.get("date1904") in {"1", "true"}:
            date_base = datetime(1904, 1, 1)
        sheet_data = ElementTree.fromstring(archive.read(member)).find(XML + "sheetData")
        rows = []
        for row in sheet_data:
            cells = {}
            for element in row:
                column = element.get("r").rstrip("0123456789")
                kind = element.get("t", "n")
                value = element.findtext(XML + "v") or ""
                if kind == "s":
                    value = strings[int(value)]
                    kind = "text"
                elif kind == "inlineStr":
                    value = "".join(t.text or "" for t in element.iter(XML + "t"))
                    kind = "text"
                elif kind == "str":
                    kind = "text"
                formula = element.findtext(XML + "f")
                if value.strip() or formula is not None:
                    style = format_ids[int(element.get("s", "0"))]
                    date_format = style in custom_date_ids or 14 <= style <= 22 or 27 <= style <= 36
                    cells[column] = Cell(kind, value, style, formula, date_format)
            rows.append((int(row.get("r")), cells))
    header = next(
        (number for number, cells in rows if tuple(cell.value for cell in cells.values()) == HEADERS),
        None,
    )
    if header is None:
        raise ValueError("Unexpected orders headers")
    return header, rows, date_base


def normalize(value):
    return " ".join(value.casefold().split())


def profile_date(cell, base):
    if cell.kind == "n" and cell.date_format:
        try:
            return "Data nativa do Excel", (base + timedelta(days=float(cell.value))).date().isoformat()
        except (ValueError, OverflowError):
            return "Data inválida ou ausente", None
    if cell.kind == "d":
        try:
            return "Data nativa do Excel", datetime.fromisoformat(cell.value).date().isoformat()
        except ValueError:
            return "Data inválida ou ausente", None
    if cell.kind == "text":
        value = cell.value.strip().casefold()
        localized = re.fullmatch(r"(\d{1,2})/([a-z]{3})/(\d{2}|\d{4})", value)
        if localized and localized[2] in MONTHS:
            day, month, year = localized.groups()
            full_year = int(year) + (2000 if len(year) == 2 else 0)
            try:
                date = datetime(full_year, MONTHS.index(month) + 1, int(day))
                return "Texto d/mmm/aa ou d/mmm/aaaa", date.date().isoformat()
            except ValueError:
                pass
        for pattern, label in (
            ("%Y-%m-%d", "Texto aaaa-mm-dd"),
            ("%d/%m/%Y", "Texto dd/mm/aaaa"),
            ("%d.%m.%Y", "Texto dd.mm.aaaa"),
        ):
            try:
                return label, datetime.strptime(value, pattern).date().isoformat()
            except ValueError:
                continue
        return "Data em texto não reconhecida", None
    return "Data inválida ou ausente", None


def decimal_value(value):
    try:
        number = Decimal(value)
        return number if number.is_finite() else None
    except InvalidOperation:
        return None


def profile_money(cell):
    if cell.formula is not None:
        if not cell.value:
            return "Fórmula sem valor em cache", None
        return "Fórmula com valor em cache", decimal_value(cell.value)
    if cell.kind == "n":
        number = decimal_value(cell.value)
        if number is not None:
            return "Número com formato decimal do Excel" if cell.style in {2, 4} else "Número", number
    if cell.kind == "text":
        value = cell.value.strip()
        local = re.fullmatch(r"(?:R\$\s*)?(-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d+)", value)
        if local:
            return "Texto com vírgula decimal", decimal_value(local[1].replace(".", "").replace(",", "."))
        if re.fullmatch(r"-?\d+(?:\.\d+)?", value):
            return "Texto numérico com ponto ou inteiro", decimal_value(value)
        return "Valor em texto não reconhecido", None
    return "Valor inválido ou ausente", None


def profile_quantity(cell, unit):
    if cell.kind == "n":
        return decimal_value(cell.value)
    if cell.kind == "text":
        match = re.fullmatch(r"(-?\d+(?:[,.]\d+)?)\s*([a-z]*)", normalize(cell.value))
        if match and match[2] in {"", unit}:
            return decimal_value(match[1].replace(",", "."))
    return None


class Findings:
    def __init__(self):
        self.counts = Counter()
        self.examples = defaultdict(list)

    def add(self, label, number):
        self.counts[label] += 1
        if len(self.examples[label]) < 3:
            self.examples[label].append(str(number))

    def row(self, label, rule):
        examples = ", ".join(self.examples[label]) or "—"
        return f"| {label} | {local_number(self.counts[label])} | {examples} | {rule} |"


def is_total_row(cells):
    markers = {
        column for column in "ACEFK"
        if re.match(r"^(?:sub\s*total|total)(?:\s|:|$)", normalize(cells.get(column, Cell()).value))
    }
    return bool(markers) and all(
        not cells.get(column, Cell()).value.strip() or column in markers
        for column in "ABEK"
    )


def diagnose(rows, base):
    issues, dates, prices, totals = (Findings() for _ in range(4))
    raw_seen = set()
    normalized_groups = defaultdict(list)
    quantities = defaultdict(list)
    canceled_orders = set()
    for number, cells in rows:
        order, date, customer, seller, product, description, quantity, unit, price, total, status = (
            cells.get(column, Cell()) for column in "ABCDEFGHIJK"
        )
        if is_total_row(cells):
            issues.add("Linha de total ou subtotal", number)
            continue
        order_id = normalize(order.value)
        if normalize(status.value) in {"cancelado", "cancelada"}:
            issues.add("Linha com pedido cancelado", number)
            if order_id:
                canceled_orders.add(order_id)
        customer_code = re.fullmatch(r"C[0-9]{4}", customer.value.strip(), re.IGNORECASE)
        if not customer.value.strip():
            issues.add("Cliente ausente", number)
        elif not customer_code:
            label = "Cliente só pelo nome" if any(char.isalpha() for char in customer.value) and not any(
                char.isdigit() for char in customer.value
            ) else "Código de cliente fora do padrão"
            issues.add(label, number)
        product_code = re.fullmatch(r"P[0-9]{5}", product.value.strip(), re.IGNORECASE)
        if not product.value.strip():
            issues.add("Código de produto ausente", number)
        elif not product_code:
            issues.add("Código de produto fora do padrão", number)
        date_label, parsed_date = profile_date(date, base)
        dates.add(date_label, number)
        price_label, parsed_price = profile_money(price)
        prices.add(price_label, number)
        totals.add(profile_money(total)[0], number)
        unit_key = normalize(unit.value)
        parsed_quantity = profile_quantity(quantity, unit_key)
        if quantity.kind == "text":
            issues.add("Quantidade em texto", number)
        if parsed_quantity is None:
            issues.add("Quantidade ausente ou inválida", number)
        else:
            if parsed_quantity <= 0:
                issues.add("Quantidade zero ou negativa", number)
            else:
                quantities[unit_key].append((number, parsed_quantity))
            if parsed_quantity % 1:
                issues.add("Quantidade fracionária", number)

        raw = tuple(cells.get(column, Cell()) for column in INPUT_COLUMNS)
        if raw in raw_seen:
            issues.add("Duplicata exata", number)
            continue
        raw_seen.add(raw)
        if order_id and product_code and parsed_date and parsed_quantity is not None and parsed_price is not None:
            key = (
                order_id, parsed_date, normalize(customer.value), normalize(seller.value),
                normalize(product.value), normalize(description.value), parsed_quantity, unit_key,
                parsed_price, normalize(status.value),
            )
            normalized_groups[key].append(number)

    for numbers in normalized_groups.values():
        for number in numbers[1:]:
            issues.add("Quase duplicata", number)

    thresholds = {}
    for unit, items in sorted(quantities.items()):
        if len(items) < 4:
            continue
        first, _, third = quantiles([quantity for _, quantity in items], n=4, method="inclusive")
        limit = third + Decimal("1.5") * (third - first)
        thresholds[unit] = limit
        for number, quantity in items:
            if quantity > limit:
                issues.add("Quantidade alta para a unidade", number)
    return issues, dates, prices, totals, thresholds, len(canceled_orders)


def local_number(value):
    return f"{value:,}".replace(",", ".")


def render(header, rows, base):
    data = [(number, cells) for number, cells in rows if number > header and cells]
    columns = set().union(*(cells.keys() for number, cells in rows if number >= header))
    issues, dates, prices, totals, thresholds, canceled_orders = diagnose(data, base)
    volume = len(data)
    difference = volume - 9700
    table = [
        "| Categoria | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2 |",
        "| --- | ---: | --- | --- |",
    ]
    rules = {
        "Duplicata exata": "Conservar a primeira ocorrência após conferir a identidade do item.",
        "Quase duplicata": "Revisar os candidatos do mesmo pedido e produto antes de consolidar.",
        "Cliente só pelo nome": "Buscar o código no cadastro e encaminhar correspondências ambíguas para pendências.",
        "Cliente ausente": "Encaminhar a linha para identificação manual no cadastro.",
        "Código de cliente fora do padrão": "Conferir o identificador no cadastro antes de corrigir.",
        "Código de produto ausente": "Buscar o código pela descrição e validar contra o catálogo.",
        "Código de produto fora do padrão": "Consultar o catálogo antes de substituir o código.",
        "Quantidade em texto": "Converter separador decimal e extrair a unidade quando ela coincidir com a coluna Un.",
        "Quantidade ausente ou inválida": "Encaminhar para pendências com a unidade original.",
        "Quantidade zero ou negativa": "Conferir se a linha é ajuste ou erro antes de importar.",
        "Quantidade fracionária": "Validar a fração pela unidade de medida.",
        "Quantidade alta para a unidade": "Conferir unidade, embalagem e escala na origem.",
        "Linha de total ou subtotal": "Excluir da carga de itens e conservar para conciliação.",
        "Linha com pedido cancelado": "Preservar o status de cancelamento no histórico e excluir da carga de pedidos ativos.",
    }
    output = [
        "# Diagnóstico da planilha de pedidos",
        "",
        "## Volume",
        "",
        f"A aba **Pedidos** contém **{local_number(volume)} linhas preenchidas** e **{len(columns)} colunas**.",
        f"O cabeçalho está na linha {header}. Dados e fórmulas após o cabeçalho entram na contagem.",
        f"O volume esperado na tarefa é 15.359 linhas. A diferença em relação às cerca de 9.700 do PRD é de {local_number(difference)} linhas.",
        "",
        "## Duplicidades e outras ocorrências",
        "",
        *table,
        *(issues.row(label, rule) for label, rule in rules.items()),
        "",
        "As contagens representam linhas e podem se sobrepor. A duplicata exata repete as dez colunas de entrada com os mesmos tipos e formatos. Quase duplicatas são linhas distintas na origem que coincidem nessas colunas após normalização e têm pedido, produto válido, data, quantidade e preço interpretáveis. Ambas as contagens excluem a primeira ocorrência de cada grupo. A coluna calculada Total fica fora da comparação.",
        "",
        "O padrão observado é `C` seguido de quatro dígitos para clientes e `P` seguido de cinco dígitos para produtos. São verificações de formato. A conferência de existência fica para o cadastro da S2.",
        "",
        "Uma linha de total ou subtotal tem um rótulo correspondente e nenhum número de pedido, data, código de produto ou status de uma linha de item.",
        "",
        f"Há **{local_number(issues.counts['Linha com pedido cancelado'])} linhas com status cancelado** e **{local_number(canceled_orders)} pedidos distintos** entre essas linhas. A contagem por pedido considera somente números preenchidos e conta cada identificador uma vez.",
        "",
        "O limite de quantidade alta por unidade usa Q3 + 1,5 × (Q3 − Q1) entre quantidades positivas interpretáveis. Os limites são indicadores para revisão.",
        "",
    ]
    for unit, limit in thresholds.items():
        label = unit.upper() if unit in {"un", "m", "rl", "cx"} else "outra unidade"
        output.append(f"- {label}: {format(limit.normalize(), 'f').replace('.', ',')}")
    for title, findings, labels, rule in (
        ("Formatos de data", dates, ("Data nativa do Excel", "Texto aaaa-mm-dd", "Texto dd/mm/aaaa",
            "Texto dd.mm.aaaa", "Texto d/mmm/aa ou d/mmm/aaaa", "Data em texto não reconhecida",
            "Data inválida ou ausente"), "Converter para dd/mm/aaaa e enviar falhas para pendências."),
        ("Formatos de preço unitário", prices, tuple(prices.counts),
            "Converter valores reconhecidos para centavos na S2 e enviar ambiguidades para pendências."),
        ("Formatos da coluna Total", totals, tuple(totals.counts),
            "Recalcular com quantidade e preço validados e conferir o resultado antes de importar."),
    ):
        output.extend(["", f"## {title}", "", *table])
        output.extend(findings.row(label, rule) for label in labels)
    output.extend(["", "Os exemplos indicam coordenadas locais. O relatório contém contagens agregadas.", ""])
    samples = (
        (dates, "Data nativa do Excel", "Data nativa exibida como `03/02/2025`."),
        (dates, "Texto aaaa-mm-dd", "Data em texto com ano primeiro, como `2025-02-03`."),
        (dates, "Texto dd/mm/aaaa", "Data em texto com barras, como `03/02/2025`."),
        (dates, "Texto dd.mm.aaaa", "Data em texto com pontos, como `03.02.2025`."),
        (dates, "Texto d/mmm/aa ou d/mmm/aaaa", "Data em texto com mês abreviado, como `3/fev/25`."),
        (prices, "Número com formato decimal do Excel", "Preço numérico exibido como `1.234,56`."),
        (prices, "Texto com vírgula decimal", "Preço em texto com vírgula decimal, como `1.234,56`."),
        (prices, "Texto numérico com ponto ou inteiro", "Preço em texto com ponto decimal, como `1234.56`."),
        (totals, "Fórmula sem valor em cache", "Total calculado por uma fórmula como `=G5*I5`."),
    )
    examples = [f"- {example}" for findings, label, example in samples if findings.counts[label]]
    if examples:
        output.extend(["Exemplos sintéticos dos formatos observados:", "", *examples, ""])
    if not dates.counts["Texto d/mmm/aa ou d/mmm/aaaa"]:
        output.extend(["O exemplo sintético `3/fev/25` ilustra um formato com zero ocorrências na planilha.", ""])
    return "\n".join(output)


def main():
    try:
        report = render(*read_workbook(SOURCE))
        REPORT.write_text(report, encoding="utf-8", newline="\n")
    except (OSError, BadZipFile, ElementTree.ParseError, ValueError, KeyError, IndexError, StopIteration, TypeError):
        print("Unable to profile the orders workbook or write its report.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
