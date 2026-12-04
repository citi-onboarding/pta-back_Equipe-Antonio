"""Profile the legacy orders workbook without changing or exposing source data."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from itertools import combinations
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
CUSTOMER_CODE = re.compile(r"C[0-9]{4}", re.IGNORECASE)
PRODUCT_CODE = re.compile(r"P[0-9]{5}", re.IGNORECASE)
# Only these values may be copied into the report; anything else could be client data.
STATUSES = {"faturado": "faturado", "cancelado": "cancelado", "cancelada": "cancelado"}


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
        match = re.fullmatch(r"(-?(?:\d{1,3}(?:\.\d{3})+|\d+(?:[,.]\d+)?))\s*([a-z]*)", normalize(cell.value))
        if match and match[2] in {"", unit}:
            amount = match[1]
            if re.fullmatch(r"-?\d{1,3}(?:\.\d{3})+", amount):
                amount = amount.replace(".", "")
            return decimal_value(amount.replace(",", "."))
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


@dataclass(frozen=True)
class Identities:
    """What the whole workbook says about the identifiers of each line."""

    orders: int
    sellers: list  # (spellings, rows) for each person, in order of appearance
    person_of: dict
    weakest_pair: int | None
    order_customers: dict
    description_products: dict


def value_of(cells, column):
    return cells.get(column, Cell()).value


def group_sellers(spellings, order_sellers):
    """Treat spellings that share an order number as one person."""
    parent = {name: name for name in spellings}

    def root(name):
        while parent[name] != name:
            parent[name] = parent[parent[name]]
            name = parent[name]
        return name

    together = Counter()
    for names in order_sellers.values():
        together.update(combinations(sorted(names), 2))
    for first, second in together:
        parent[root(second)] = root(first)
    people = {}
    for name in spellings:
        people.setdefault(root(name), []).append(name)
    return list(people.values()), min(together.values(), default=None)


def collect_identities(rows):
    orders = set()
    spellings = defaultdict(set)
    seller_rows = Counter()
    order_sellers = defaultdict(set)
    order_customers = defaultdict(set)
    description_products = defaultdict(set)
    for _, cells in rows:
        order_id = normalize(value_of(cells, "A"))
        if order_id:
            orders.add(order_id)
        customer = value_of(cells, "C").strip()
        if order_id and CUSTOMER_CODE.fullmatch(customer):
            order_customers[order_id].add(normalize(customer))
        seller = normalize(value_of(cells, "D"))
        if seller:
            spellings[seller].add(value_of(cells, "D"))
            seller_rows[seller] += 1
            if order_id:
                order_sellers[order_id].add(seller)
        product = value_of(cells, "E").strip()
        description = normalize(value_of(cells, "F"))
        if description and PRODUCT_CODE.fullmatch(product):
            description_products[description].add(normalize(product))

    people, weakest_pair = group_sellers(spellings, order_sellers)
    sellers = [
        (sum(len(spellings[name]) for name in names), sum(seller_rows[name] for name in names))
        for names in people
    ]
    person_of = {name: person for person, names in enumerate(people) for name in names}
    return Identities(len(orders), sellers, person_of, weakest_pair, order_customers, description_products)


def status_of(cell):
    """Return the label and proposed value for a status, never echoing unknown text."""
    if not cell.value.strip():
        return "Vazio", None
    proposed = STATUSES.get(normalize(cell.value))
    if proposed is None:
        return "Outro valor", None
    shown = re.sub(r"\s", " ", cell.value)
    spaced = " (com espaço)" if shown != shown.strip() else ""
    return f"`{shown}`{spaced}", proposed


def diagnose(rows, base, identities):
    issues, dates, prices, totals, resolutions = (Findings() for _ in range(5))
    statuses = Counter()
    proposed_statuses = {}
    product_codes = set()
    descriptions = set()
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
        status_label, proposed = status_of(status)
        statuses[status_label] += 1
        proposed_statuses[status_label] = proposed
        if normalize(status.value) in {"cancelado", "cancelada"}:
            issues.add("Linha com pedido cancelado", number)
            if order_id:
                canceled_orders.add(order_id)
        customer_code = CUSTOMER_CODE.fullmatch(customer.value.strip())
        customer_key = normalize(customer.value)
        if not customer.value.strip():
            issues.add("Cliente ausente", number)
        elif not customer_code:
            label = "Cliente só pelo nome" if any(char.isalpha() for char in customer.value) and not any(
                char.isdigit() for char in customer.value
            ) else "Código de cliente fora do padrão"
            issues.add(label, number)
            if label == "Cliente só pelo nome":
                codes = identities.order_customers.get(order_id, set())
                if len(codes) == 1:
                    customer_key = next(iter(codes))
                    resolutions.add("Cliente resolvido pelo pedido", number)
                elif codes:
                    resolutions.add("Cliente com dois códigos no pedido", number)
                else:
                    resolutions.add("Cliente sem código no pedido", number)
        product_code = PRODUCT_CODE.fullmatch(product.value.strip())
        product_key = normalize(product.value) if product_code else ""
        if not product.value.strip():
            issues.add("Código de produto ausente", number)
            codes = identities.description_products.get(normalize(description.value), set())
            if len(codes) == 1:
                product_key = next(iter(codes))
                resolutions.add("Produto resolvido pela descrição", number)
            elif codes:
                resolutions.add("Produto com descrição ambígua", number)
            else:
                resolutions.add("Produto sem código para a descrição", number)
        elif not product_code:
            issues.add("Código de produto fora do padrão", number)
        if product_key and description.value:
            product_codes.add(product_key)
            descriptions.add(description.value)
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
        # A line without a product code still counts, identified by its description.
        identifiable = product_key or (not product.value.strip() and normalize(description.value))
        if order_id and identifiable and parsed_date and parsed_quantity is not None and parsed_price is not None:
            person = identities.person_of.get(normalize(seller.value))
            key = (
                order_id, parsed_date, customer_key, person, product_key,
                # With a code, the description is only one of its spellings.
                "" if product_key else normalize(description.value), parsed_quantity, unit_key, parsed_price,
                normalize(status.value),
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
    status_rows = sorted(
        ((label, statuses[label], value) for label, value in proposed_statuses.items() if value),
        key=lambda item: (item[2] != "faturado", -item[1], item[0]),
    )
    status_rows += [(label, statuses[label], None) for label in ("Outro valor", "Vazio")]
    catalog = (len(product_codes), len(descriptions), len({normalize(text) for text in descriptions}))
    return issues, dates, prices, totals, thresholds, len(canceled_orders), resolutions, status_rows, catalog


def local_number(value):
    return f"{value:,}".replace(",", ".")


def plural(count, one, many):
    return f"{local_number(count)} {one if count == 1 else many}"


def identity_sections(identities, resolutions, status_rows, catalog):
    spellings = sum(count for count, _ in identities.sellers)
    codes, raw_descriptions, normalized_descriptions = catalog
    output = [
        "",
        "## Vendedores",
        "",
        f"**{plural(spellings, 'grafia', 'grafias')}** de vendedor correspondem a "
        f"**{plural(len(identities.sellers), 'pessoa', 'pessoas')}**.",
        "",
        "| Vendedor | Grafias | Linhas |",
        "| --- | ---: | ---: |",
    ]
    for index, (count, rows) in enumerate(identities.sellers):
        name = chr(ord("A") + index) if index < 26 else str(index + 1)
        output.append(f"| Vendedor {name} | {local_number(count)} | {local_number(rows)} |")
    support = ""
    if identities.weakest_pair is not None:
        times = identities.weakest_pair
        support = (
            f" O par de grafias com menos apoio aparece junto em **{local_number(times)}** "
            f"{'pedido' if times == 1 else 'pedidos'}."
        )
    output.extend([
        "",
        "Regra: grafias que aparecem no mesmo número de pedido são a mesma pessoa. Por construção, "
        "nenhum pedido fica com dois vendedores, o que não prova o agrupamento: um número de pedido "
        f"errado juntaria duas pessoas.{support} Confirmar os grupos com a cliente antes da carga, "
        "porque o histórico por vendedor e a carteira (RN-08) dependem deles.",
        "",
        "## Resolução de cliente e produto",
        "",
        "| Resolução | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2 |",
        "| --- | ---: | --- | --- |",
    ])
    output.extend(resolutions.row(label, rule) for label, rule in (
        ("Cliente resolvido pelo pedido", "Usar o código das outras linhas do pedido."),
        ("Cliente sem código no pedido", "Buscar no cadastro e encaminhar ambiguidades para pendências."),
        ("Cliente com dois códigos no pedido", "Encaminhar para pendências, sem escolher um código."),
        ("Produto resolvido pela descrição", "Usar o código e validar contra o catálogo."),
        ("Produto sem código para a descrição", "Buscar no catálogo."),
        ("Produto com descrição ambígua", "Encaminhar para pendências, sem escolher um código."),
    ))
    output.extend([
        "",
        f"Há **{plural(codes, 'código de produto', 'códigos de produto')}** com "
        f"**{plural(raw_descriptions, 'grafia de descrição', 'grafias de descrição')}** "
        f"({local_number(normalized_descriptions)} sem contar maiúsculas e espaços repetidos).",
        "",
        "## Status",
        "",
        "| Grafia | Linhas | Valor proposto na carga |",
        "| --- | ---: | --- |",
    ])
    output.extend(
        f"| {label} | {local_number(count)} | {value or 'Enviar para pendências'} |"
        for label, count, value in status_rows
    )
    output.extend(["", "Regra para a carga: remover espaços nas pontas e passar para minúsculas."])
    return output


def render(header, rows, base):
    data = [(number, cells) for number, cells in rows if number > header and cells]
    columns = set().union(*(cells.keys() for number, cells in rows if number >= header))
    identities = collect_identities([(number, cells) for number, cells in data if not is_total_row(cells)])
    issues, dates, prices, totals, thresholds, canceled_orders, resolutions, status_rows, catalog = diagnose(
        data, base, identities
    )
    exact, near = issues.counts["Duplicata exata"], issues.counts["Quase duplicata"]
    volume = len(data)
    difference = volume - 9700
    table = [
        "| Categoria | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2 |",
        "| --- | ---: | --- | --- |",
    ]
    rules = {
        "Duplicata exata": "Conservar a primeira ocorrência após conferir a identidade do item.",
        "Quase duplicata": "Revisar os candidatos antes de consolidar.",
        "Cliente só pelo nome": "Usar o código de outra linha do mesmo pedido; o restante vai para o cadastro.",
        "Cliente ausente": "Encaminhar a linha para identificação manual no cadastro.",
        "Código de cliente fora do padrão": "Conferir o identificador no cadastro antes de corrigir.",
        "Código de produto ausente": "Completar pela descrição já ligada a um código na planilha e validar contra o catálogo.",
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
        f"A aba **Pedidos** contém **{local_number(volume)} linhas preenchidas** e **{len(columns)} colunas**, "
        f"com **{local_number(identities.orders)} números de pedido distintos**.",
        f"O cabeçalho está na linha {header}. Dados e fórmulas após o cabeçalho entram na contagem.",
        f"O PRD cita cerca de 9.700 linhas; a diferença para esta contagem é de {local_number(difference)} linhas. "
        "A planilha sozinha não explica a diferença, que deve ser confirmada com a cliente.",
        "",
        "## Duplicidades e outras ocorrências",
        "",
        *table,
        *(issues.row(label, rule) for label, rule in rules.items()),
        "",
        f"Itens lançados em dobro: **{local_number(exact + near)}** ({local_number(exact)} por duplicata exata e "
        f"{local_number(near)} por quase duplicata). São candidatos a conferir antes de consolidar.",
        "",
        "As contagens representam linhas e podem se sobrepor. A duplicata exata repete as dez colunas de entrada com os mesmos tipos e formatos. Quase duplicatas são linhas distintas na origem que coincidem nessas colunas depois de normalizar o texto, agrupar as grafias de vendedor e completar o código de cliente e de produto; exigem pedido, data, quantidade e preço interpretáveis e um código de produto, ou a descrição quando o código está vazio. Quando há código de produto, a grafia da descrição não separa duas linhas. Ambas as contagens excluem a primeira ocorrência de cada grupo. A coluna calculada Total fica fora da comparação.",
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
    output.extend(identity_sections(identities, resolutions, status_rows, catalog))
    date_rules = {
        "Data nativa do Excel": "—",
        "Texto aaaa-mm-dd": "Converter e gravar como data.",
        "Texto dd/mm/aaaa": "Converter e gravar como data.",
        "Texto dd.mm.aaaa": "Converter e gravar como data.",
        "Texto d/mmm/aa ou d/mmm/aaaa": "Converter e gravar como data.",
        "Data em texto não reconhecida": "Enviar para pendências.",
        "Data inválida ou ausente": "Enviar para pendências.",
    }
    output.extend(["", "## Formatos de data", "", *table])
    output.extend(
        dates.row(label, rule if dates.counts[label] else "—") for label, rule in date_rules.items()
    )
    output.extend(["", "Na carga, a data é gravada como data, não como texto."])
    for title, findings, labels, rule in (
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
