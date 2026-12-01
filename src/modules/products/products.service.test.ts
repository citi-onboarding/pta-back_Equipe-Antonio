import { describe, expect, it, vi } from "vitest";

import { createProductsService } from "./products.service.js";
import type { ProductSummary, ProductsRepository } from "./products.service.js";

function product(overrides: Partial<ProductSummary> = {}): ProductSummary {
  return {
    code: "P00001",
    description: "Disjuntor 20A",
    unit: "UN",
    listPriceCents: 1890,
    ...overrides,
  };
}

function serviceWith(products: ProductSummary[]) {
  const repository: ProductsRepository = {
    listActiveProducts: vi.fn(() => Promise.resolve(products)),
  };
  return { service: createProductsService(repository), repository };
}

describe("products service search", () => {
  it("matches the description and the code, ignoring case and accents", async () => {
    const { service } = serviceWith([
      product({ code: "P00031", description: "Cabo Flexível 2,5mm" }),
      product({ code: "p00012", description: "Disjuntor 20A" }),
      product({ code: "P00099", description: "Tomada" }),
    ]);

    const byDescription = await service.search("FLEXIVEL");
    const byCode = await service.search("P0001");

    expect(byDescription.products.map((item) => item.code)).toEqual(["P00031"]);
    expect(byCode.products.map((item) => item.code)).toEqual(["p00012"]);
  });

  it("orders by description ignoring accents, then by code", async () => {
    const { service } = serviceWith([
      product({ code: "P3", description: "Cabo B" }),
      product({ code: "P2", description: "Cabo A" }),
      product({ code: "P1", description: "Cabo A" }),
      product({ code: "P4", description: "Cábo Z" }),
    ]);

    const result = await service.search("cabo");

    expect(result.products.map((item) => item.code)).toEqual([
      "P1",
      "P2",
      "P3",
      "P4",
    ]);
  });

  it("returns at most 20 products", async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      product({
        code: `P${String(index).padStart(5, "0")}`,
        description: `Cabo ${String(index).padStart(2, "0")}`,
      }),
    );
    const { service } = serviceWith(many);

    const result = await service.search("cabo");

    expect(result.products).toHaveLength(20);
    expect(result.products[0]?.code).toBe("P00000");
  });

  it("keeps only the documented fields", async () => {
    const leaky = { ...product(), active: true, category: "x" };
    const { service } = serviceWith([leaky]);

    const result = await service.search("disj");

    expect(Object.keys(result.products[0] ?? {}).sort()).toEqual([
      "code",
      "description",
      "listPriceCents",
      "unit",
    ]);
  });

  it("treats percent and underscore as ordinary text", async () => {
    const { service } = serviceWith([product()]);

    await expect(service.search("%%")).resolves.toEqual({ products: [] });
    await expect(service.search("__")).resolves.toEqual({ products: [] });
  });
});
