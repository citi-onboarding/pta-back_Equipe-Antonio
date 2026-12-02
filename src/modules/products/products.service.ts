export interface ProductSummary {
  code: string;
  description: string;
  unit: string;
  listPriceCents: number;
}

export interface ProductsRepository {
  listActiveProducts(): Promise<ProductSummary[]>;
}

const maxSearchResults = 20;

// Lower-case and drop accents, so "Flexível" and "FLEXIVEL" compare equal.
function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

// Pick the documented fields so nothing else a repository returns can leak.
function toSummary(product: ProductSummary): ProductSummary {
  return {
    code: product.code,
    description: product.description,
    unit: product.unit,
    listPriceCents: product.listPriceCents,
  };
}

export function createProductsService(repository: ProductsRepository) {
  return {
    async search(text: string): Promise<{ products: ProductSummary[] }> {
      const needle = normalizeText(text);
      const candidates = await repository.listActiveProducts();

      const matches = candidates
        .filter(
          (product) =>
            normalizeText(product.description).includes(needle) ||
            normalizeText(product.code).includes(needle),
        )
        .map((product) => ({
          product,
          sortDescription: normalizeText(product.description),
        }))
        .sort(
          (left, right) =>
            compareText(left.sortDescription, right.sortDescription) ||
            compareText(left.product.code, right.product.code),
        );

      return {
        products: matches
          .slice(0, maxSearchResults)
          .map(({ product }) => toSummary(product)),
      };
    },
  };
}
