import type { Database } from "../../shared/database/create-database.js";
import type { ProductsRepository } from "./products.service.js";

class ProductsStorageError extends Error {
  override readonly name = "ProductsStorageError";

  constructor() {
    super("Product data could not be read.");
  }
}

// A database error message can carry values of the query, and the shared error
// handler logs it. Rethrow a generic error with no message of the original and
// no cause.
async function readOrFail<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new ProductsStorageError();
  }
}

export function createProductsRepository(
  database: Database,
): ProductsRepository {
  return {
    listActiveProducts: () =>
      readOrFail(async () => {
        const products = await database.product.findMany({
          where: { active: true },
          select: {
            erpCode: true,
            description: true,
            unit: true,
            listPriceCents: true,
          },
        });
        return products.map((product) => ({
          code: product.erpCode,
          description: product.description,
          unit: product.unit,
          listPriceCents: product.listPriceCents,
        }));
      }),
  };
}
