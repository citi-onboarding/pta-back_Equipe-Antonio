import {
  bestCatalogMatch,
  describesProduct,
  type SearchableProduct,
} from "./document-triage.catalog-search.js";

export interface ExtractedOrderLine {
  printedText: string;
  printedCode: string | null;
  quantity: number | null;
  printedUnit: string | null;
  printedUnitPriceCents: number | null;
  candidateCodes: string[];
}

export interface OrderLineProduct {
  code: string;
  description: string;
  unit: string;
  listPriceCents: number;
  active: boolean;
}

export interface OrderLineLimits {
  maxQuantity: number;
  maxLines: number;
  maxTotalCents: number;
}

export interface ImportedOrderLine {
  lineNumber: number;
  printedText: string;
  productCode: string | null;
  quantity: number | null;
  unit: string | null;
  printedUnitPriceCents: number | null;
  status: "matched" | "needs_review" | "not_found";
}

export interface ClassifiedOrderLines {
  lines: ImportedOrderLine[];
  items: { productCode: string; quantity: number }[];
}

export interface ClassifyOrderLinesInput {
  lines: ExtractedOrderLine[];
  products: OrderLineProduct[];
  searchedCodes: ReadonlySet<string>;
  /** The catalog the printed text of each line is searched in. */
  catalog: SearchableProduct[];
  limits: OrderLineLimits;
}

interface ProductMatch {
  product: OrderLineProduct;
  lines: ImportedOrderLine[];
  quantity: number;
}

const unitSpellings: Record<string, string[]> = {
  M: ["m", "mt", "mts", "metro", "metros"],
  RL: ["rl", "rolo", "rolos"],
  CX: ["cx", "caixa", "caixas"],
  UN: ["un", "und", "unid", "unidade", "unidades"],
};
const units = new Map(
  Object.entries(unitSpellings).flatMap(([unit, spellings]) =>
    spellings.map((spelling) => [spelling, unit] as const),
  ),
);
const maxStoredQuantity = 2_147_483_647;

export function classifyOrderLines({
  lines,
  products,
  searchedCodes,
  catalog: searchable,
  limits,
}: ClassifyOrderLinesInput): ClassifiedOrderLines {
  const catalog = new Map(products.map((product) => [product.code, product]));
  const matches = new Map<string, ProductMatch>();

  const classified = lines.map((extracted, index) => {
    const printedCode = extracted.printedCode?.trim().toUpperCase() ?? "";
    const { candidates, product, suggestion } = chooseProduct(
      extracted,
      catalog.get(printedCode),
      { catalog, searchedCodes, searchable },
    );
    const line: ImportedOrderLine = {
      lineNumber: index + 1,
      printedText: clean(extracted.printedText),
      productCode: suggestion?.code ?? null,
      quantity: positiveInteger(extracted.quantity),
      unit: clean(extracted.printedUnit ?? "").trim() || null,
      printedUnitPriceCents: extracted.printedUnitPriceCents,
      status: candidates.length === 0 ? "not_found" : "needs_review",
    };
    if (!product) return line;

    const match = matches.get(product.code) ?? {
      product,
      lines: [],
      quantity: 0,
    };
    matches.set(product.code, match);
    match.lines.push(line);
    const unknownPrintedCode = printedCode !== "" && !catalog.has(printedCode);
    if (!unknownPrintedCode && isEligible(line, product, limits)) {
      match.quantity += line.quantity ?? 0;
      if (unitOf(product.unit) !== "M") line.status = "matched";
    }
    return line;
  });

  return { lines: classified, items: selectItems(matches.values(), limits) };
}

// A printed code of the catalog wins over the proposed ones, but only a code
// supported by the line's own text chooses a product (RN-10). Any other single
// candidate stays on the line as a suggestion.
function chooseProduct(
  line: ExtractedOrderLine,
  printed: OrderLineProduct | undefined,
  {
    catalog,
    searchedCodes,
    searchable,
  }: {
    catalog: ReadonlyMap<string, OrderLineProduct>;
    searchedCodes: ReadonlySet<string>;
    searchable: SearchableProduct[];
  },
): {
  candidates: OrderLineProduct[];
  /** Undefined unless the line may add this product to the draft. */
  product: OrderLineProduct | undefined;
  suggestion: OrderLineProduct | undefined;
} {
  if (printed) {
    const supported = describesProduct(line.printedText, printed);
    return {
      candidates: [printed],
      product: supported ? printed : undefined,
      suggestion: supported ? printed : undefined,
    };
  }
  // Only codes the search returned count.
  const candidates = [...new Set(line.candidateCodes)]
    .filter((code) => searchedCodes.has(code))
    .flatMap((code) => catalog.get(code) ?? []);
  const only = candidates.length === 1 ? candidates[0] : undefined;
  // A shared connector or number alone is not evidence of the product.
  const supported =
    only !== undefined &&
    describesProduct(line.printedText, only) &&
    bestCatalogMatch(line.printedText, searchable) === only.code;
  return {
    candidates,
    product: supported ? only : undefined,
    suggestion: only,
  };
}

function isEligible(
  { quantity, unit }: ImportedOrderLine,
  product: OrderLineProduct,
  limits: OrderLineLimits,
): boolean {
  return (
    product.active &&
    quantity !== null &&
    quantity <= limits.maxQuantity &&
    unitAgrees(unit, product.unit)
  );
}

// Takes products in order of appearance and marks for review the lines of a
// product that is left out or printed more than once.
function selectItems(
  matches: Iterable<ProductMatch>,
  limits: OrderLineLimits,
): ClassifiedOrderLines["items"] {
  const items: ClassifiedOrderLines["items"] = [];
  let totalCents = 0;
  let position = 0;
  for (const { product, lines, quantity } of matches) {
    let added = false;
    if (quantity > 0) {
      position += 1;
      const cents = quantity * product.listPriceCents;
      added =
        position <= limits.maxLines &&
        quantity <= limits.maxQuantity &&
        totalCents + cents <= limits.maxTotalCents;
      if (added) {
        totalCents += cents;
        items.push({ productCode: product.code, quantity });
      }
    }
    if (!added || lines.length > 1) {
      for (const line of lines) line.status = "needs_review";
    }
  }
  return items;
}

function clean(text: string): string {
  return text.replace(/\p{Cc}/gu, "");
}

function positiveInteger(quantity: number | null): number | null {
  return quantity !== null &&
    Number.isInteger(quantity) &&
    quantity > 0 &&
    quantity <= maxStoredQuantity
    ? quantity
    : null;
}

function unitOf(spelling: string): string | undefined {
  return units.get(spelling.toLowerCase());
}

function unitAgrees(printed: string | null, productUnit: string): boolean {
  const expected = unitOf(productUnit);
  if (printed === null) return expected === "UN";
  return expected !== undefined && unitOf(printed) === expected;
}
