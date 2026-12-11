import type { AiCatalogProduct } from "../../shared/ai/catalog-lookup.js";

const MAX_PRODUCTS = 8;

// Without case, accents or a plural "s"; "²" reads as "2".
function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => word.replace(/s$/, ""))
    .filter((word) => word.length > 0);
}

// A longer word also matches by prefix ("disjuntores" and "disjuntor"). A word
// with a number is a measure and has to be equal.
function sameWord(left: string, right: string): boolean {
  if (left === right) return true;
  const comparable = [left, right].every(
    (word) => word.length >= 4 && !/\d/.test(word),
  );
  return comparable && (left.startsWith(right) || right.startsWith(left));
}

export type SearchableProduct = AiCatalogProduct & { active: boolean };

// Active products sharing a word with the query, best score first.
function scoreCatalog(query: string, products: SearchableProduct[]) {
  const wanted = [...new Set(words(query))];
  return products
    .filter((product) => product.active)
    .map((product) => {
      const known = words(`${product.code} ${product.description}`);
      const score = wanted.filter((word) =>
        known.some((other) => sameWord(word, other)),
      ).length;
      return { product, score };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.product.code.localeCompare(right.product.code),
    );
}

export function rankCatalog(
  query: string,
  products: SearchableProduct[],
): AiCatalogProduct[] {
  return scoreCatalog(query, products)
    .slice(0, MAX_PRODUCTS)
    .map(({ product: { code, description, unit } }) => ({
      code,
      description,
      unit,
    }));
}

/** The code of the product that scores alone at the top, if there is one. */
export function bestCatalogMatch(
  query: string,
  products: SearchableProduct[],
): string | undefined {
  const [first, second] = scoreCatalog(query, products);
  return first && first.score > (second?.score ?? 0)
    ? first.product.code
    : undefined;
}

const stopWords = new Set(["com", "sem", "por", "para"]);

/**
 * Whether the printed text names the product: a word of its description, not a
 * number or measure, not a connector and not the product code.
 */
export function describesProduct(
  printedText: string,
  { code, description }: { code: string; description: string },
): boolean {
  const ignored = new Set(words(code));
  const evidence = (word: string) =>
    word.length >= 3 &&
    !/\d/.test(word) &&
    !stopWords.has(word) &&
    !ignored.has(word);
  const known = words(description).filter(evidence);
  return words(printedText)
    .filter(evidence)
    .some((word) => known.some((other) => sameWord(word, other)));
}
