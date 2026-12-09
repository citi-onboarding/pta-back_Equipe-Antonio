import { describe, expect, it } from "vitest";

import { rankCatalog } from "./document-triage.catalog-search.js";

function product(code: string, description: string, active = true) {
  return { code, description, unit: "UN", active, listPriceCents: 4490 };
}

const catalog = [
  product("P00001", "Disjuntor monopolar 16A"),
  product("P00002", "Disjuntor caixa moldada 100A"),
  product("P00003", "Disjuntor caixa moldada 1000A"),
  product("P00004", "Cabo flexível 2,5mm² azul"),
  product("P00005", "Luminária de emergência"),
];

function codes(query: string) {
  return rankCatalog(query, catalog).map(({ code }) => code);
}

describe("catalog search for the order agent", () => {
  it("ranks a printed plural description by the words it matches", () => {
    expect(codes("20 disjuntores caixa moldada 100A")).toEqual([
      "P00002",
      "P00003",
      "P00001",
    ]);
  });

  it.each([
    ["luminarias emergencia", "P00005"],
    ["CABO FLEXIVEL 2,5MM2", "P00004"],
    ["p00004", "P00004"],
  ])("ignores case, accents and plural in %s", (query, first) => {
    expect(codes(query)[0]).toBe(first);
  });

  it("returns nothing when no word matches", () => {
    expect(codes("parafuso sextavado")).toEqual([]);
  });

  it("returns only code, description and unit", () => {
    expect(rankCatalog("luminaria", catalog)).toEqual([
      { code: "P00005", description: "Luminária de emergência", unit: "UN" },
    ]);
  });

  it("returns at most 8 active products", () => {
    const many = [
      product("P00000", "Tomada simples", false),
      ...Array.from({ length: 10 }, (_, index) =>
        product(`P1000${String(index)}`, "Tomada simples"),
      ),
    ];

    const found = rankCatalog("tomada", many);

    expect(found).toHaveLength(8);
    expect(found.map(({ code }) => code)).not.toContain("P00000");
  });
});
