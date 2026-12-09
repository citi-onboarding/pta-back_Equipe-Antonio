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

export function rankCatalog(
  query: string,
  products: (AiCatalogProduct & { active: boolean })[],
): AiCatalogProduct[] {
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
    )
    .slice(0, MAX_PRODUCTS)
    .map(({ product: { code, description, unit } }) => ({
      code,
      description,
      unit,
    }));
}
