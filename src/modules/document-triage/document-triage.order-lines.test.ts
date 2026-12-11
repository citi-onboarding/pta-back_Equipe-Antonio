import { describe, expect, it } from "vitest";

import { classifyOrderLines } from "./document-triage.order-lines.js";
import type {
  ExtractedOrderLine,
  OrderLineProduct,
} from "./document-triage.order-lines.js";

const limits = {
  maxQuantity: 9999,
  maxLines: 50,
  maxTotalCents: 2_147_483_647,
};

function product(
  code: string,
  overrides: Partial<OrderLineProduct> = {},
): OrderLineProduct {
  return {
    code,
    description: `Widget ${code}`,
    unit: "UN",
    listPriceCents: 1000,
    active: true,
    ...overrides,
  };
}

function line(
  candidateCodes: string[],
  overrides: Partial<ExtractedOrderLine> = {},
): ExtractedOrderLine {
  return {
    printedText: `widget ${candidateCodes[0] ?? ""}`,
    printedCode: null,
    quantity: 1,
    printedUnit: "un",
    printedUnitPriceCents: null,
    candidateCodes,
    ...overrides,
  };
}

function classify(
  lines: ExtractedOrderLine[],
  products: OrderLineProduct[],
  searchedCodes = products.map(({ code }) => code),
) {
  return classifyOrderLines({
    lines,
    products,
    searchedCodes: new Set(searchedCodes),
    catalog: products,
    limits,
  });
}

describe("product matching", () => {
  it("matches the single searched candidate and numbers lines in document order", () => {
    const result = classify(
      [
        line(["P2"], { printedText: "widget P2", quantity: 3 }),
        line(["P1", "P1"], {
          printedText: "widget P1",
          printedUnitPriceCents: 4100,
        }),
      ],
      [product("P1"), product("P2")],
    );

    expect(result.lines).toEqual([
      {
        lineNumber: 1,
        printedText: "widget P2",
        productCode: "P2",
        quantity: 3,
        unit: "un",
        printedUnitPriceCents: null,
        status: "matched",
      },
      {
        lineNumber: 2,
        printedText: "widget P1",
        productCode: "P1",
        quantity: 1,
        unit: "un",
        printedUnitPriceCents: 4100,
        status: "matched",
      },
    ]);
    expect(result.items).toEqual([
      { productCode: "P2", quantity: 3 },
      { productCode: "P1", quantity: 1 },
    ]);
  });

  it("lets a printed catalog code win over the proposed candidates", () => {
    const result = classify(
      [line(["P2"], { printedCode: " p1 ", printedText: "widget" })],
      [product("P1"), product("P2")],
      ["P2"],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: "P1",
      status: "matched",
    });
    expect(result.items).toEqual([{ productCode: "P1", quantity: 1 }]);
  });

  it("never chooses between two candidates", () => {
    const result = classify(
      [line(["P1", "P2"])],
      [product("P1"), product("P2")],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: null,
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it("discards a candidate the catalog search never returned", () => {
    const result = classify(
      [line(["P1"], { printedUnitPriceCents: 700 })],
      [product("P1")],
      [],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: null,
      printedUnitPriceCents: 700,
      status: "not_found",
    });
    expect(result.items).toEqual([]);
  });

  it.each([
    [
      "an inactive printed code",
      line([], { printedCode: "P1", printedText: "widget" }),
    ],
    ["an inactive candidate", line(["P1"])],
  ])("keeps %s out of the draft", (_name, extracted) => {
    const result = classify([extracted], [product("P1", { active: false })]);

    expect(result.lines[0]).toMatchObject({
      productCode: "P1",
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it("reviews an unknown printed code even with a single candidate", () => {
    const result = classify(
      [line(["P1"], { printedCode: "P9" })],
      [product("P1")],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: "P1",
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });
});

describe("evidence of the printed text", () => {
  const cable = product("P00009", { description: "Cabo de cobre 2,5 mm" });

  it("reviews a printed code that the description contradicts", () => {
    const result = classify(
      [
        line([], {
          printedCode: "P00009",
          printedText: "Disjuntor bipolar 20A P00009",
        }),
      ],
      [cable],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: null,
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it("accepts a printed code that the description supports", () => {
    const result = classify(
      [
        line([], {
          printedCode: "P00009",
          printedText: "Disjuntor bipolar 20A P00009",
        }),
      ],
      [product("P00009", { description: "Disjuntor DIN 20A" })],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: "P00009",
      status: "matched",
    });
    expect(result.items).toEqual([{ productCode: "P00009", quantity: 1 }]);
  });

  it.each([
    ["only the code", "P00009", "Cabo de cobre"],
    ["only a connector", "Disjuntor de P00009", "Cabo de cobre"],
    ["only measures", "Disjuntor 20A 2,5", "Cabo 20A 2,5mm"],
    ["only a loose number", "Disjuntor 2 polos", "Cabo 2,5 mm"],
    ["only stop words", "Caixa com tampa para uso", "Luva com rosca para tubo"],
  ])("reviews a printed code with %s in common", (_name, text, description) => {
    const result = classify(
      [line([], { printedCode: "P00009", printedText: text })],
      [product("P00009", { description })],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: null,
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it("matches a candidate that is the best result of its own text", () => {
    const result = classify(
      [line(["P1"], { printedText: "Disjuntor bipolar 20A" })],
      [
        product("P1", { description: "Disjuntor bipolar 20A" }),
        product("P2", { description: "Cabo flexível 2,5 mm" }),
      ],
    );

    expect(result.lines[0]?.status).toBe("matched");
    expect(result.items).toEqual([{ productCode: "P1", quantity: 1 }]);
  });

  it("only suggests a candidate that came from another line's search", () => {
    const result = classify(
      [line(["P2"], { printedText: "Cabo flexível 2,5 mm" })],
      [
        product("P1", { description: "Cabo flexível 2,5 mm" }),
        product("P2", { description: "Disjuntor bipolar 20A" }),
      ],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: "P2",
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it.each([
    ["a connector", "100 metros de fio", "Mangueira de passagem"],
    ["a number", "Fio 20", "Mangueira corrugada 20"],
  ])(
    "only suggests a best result that shares just %s with the text",
    (_label, printedText, description) => {
      const result = classify(
        [line(["P1"], { printedText })],
        [
          product("P1", { description }),
          product("P2", { description: "Disjuntor bipolar" }),
        ],
      );

      expect(result.lines[0]).toMatchObject({
        productCode: "P1",
        status: "needs_review",
      });
      expect(result.items).toEqual([]);
    },
  );

  it("only suggests a candidate that ties with another product", () => {
    const result = classify(
      [line(["P2"], { printedText: "Cabo flexível" })],
      [
        product("P1", { description: "Cabo flexível preto" }),
        product("P2", { description: "Cabo flexível azul" }),
      ],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: "P2",
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });
});

describe("units and quantities", () => {
  it.each([
    ["metros", "RL"],
    ["pç", "UN"],
    ["pcs", "UN"],
    ["peça", "UN"],
    ["kg", "UN"],
    [null, "CX"],
    [null, "M"],
  ])("keeps unit %s on a %s product out", (printedUnit, unit) => {
    const result = classify(
      [line(["P1"], { printedUnit })],
      [product("P1", { unit })],
    );

    expect(result.lines[0]).toMatchObject({
      productCode: "P1",
      unit: printedUnit,
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it.each([
    [null, "UN"],
    ["UNIDADES", "UN"],
    ["Rolo", "RL"],
    ["caixas", "CX"],
  ])("matches unit %s on a %s product", (printedUnit, unit) => {
    const result = classify(
      [line(["P1"], { printedUnit })],
      [product("P1", { unit })],
    );

    expect(result.lines[0]?.status).toBe("matched");
    expect(result.items).toHaveLength(1);
  });

  it.each([
    ["m", "M"],
    ["Metros", "MT"],
    ["mts", "M"],
  ])(
    "adds unit %s of a %s product and marks it for review",
    (printedUnit, unit) => {
      const result = classify(
        [line(["P1"], { printedUnit, quantity: 100 })],
        [product("P1", { unit })],
      );

      expect(result.lines[0]?.status).toBe("needs_review");
      expect(result.items).toEqual([{ productCode: "P1", quantity: 100 }]);
    },
  );

  it.each([
    [0, null],
    [2.5, null],
    [null, null],
    [-3, null],
    [3_000_000_000, null],
    [10_000, 10_000],
  ])("keeps quantity %s out and stores %s", (quantity, stored) => {
    const result = classify([line(["P1"], { quantity })], [product("P1")]);

    expect(result.lines[0]).toMatchObject({
      quantity: stored,
      status: "needs_review",
    });
    expect(result.items).toEqual([]);
  });

  it("removes control characters and trims the unit", () => {
    const result = classify(
      [
        line(["P1"], {
          printedText: "widget\u0000 P1\u0007\u009f",
          printedUnit: " un\u0001 ",
        }),
      ],
      [product("P1")],
    );

    expect(result.lines[0]).toMatchObject({
      printedText: "widget P1",
      unit: "un",
      status: "matched",
    });
  });
});

describe("draft limits", () => {
  it("adds a repeated product once and reviews all of its lines", () => {
    const result = classify(
      [line(["P1"], { quantity: 80 }), line(["P1"], { quantity: 40 })],
      [product("P1")],
    );

    expect(result.items).toEqual([{ productCode: "P1", quantity: 120 }]);
    expect(result.lines.map(({ status }) => status)).toEqual([
      "needs_review",
      "needs_review",
    ]);
  });

  it("sums only the eligible lines of a repeated product", () => {
    const result = classify(
      [
        line(["P1"], { quantity: 80 }),
        line(["P1"], { quantity: 40, printedUnit: "pç" }),
      ],
      [product("P1")],
    );

    expect(result.items).toEqual([{ productCode: "P1", quantity: 80 }]);
    expect(result.lines.map(({ status }) => status)).toEqual([
      "needs_review",
      "needs_review",
    ]);
  });

  it("accepts a summed quantity of 9999", () => {
    const result = classify(
      [line(["P1"], { quantity: 9000 }), line(["P1"], { quantity: 999 })],
      [product("P1")],
    );

    expect(result.items).toEqual([{ productCode: "P1", quantity: 9999 }]);
  });

  it("keeps a product whose summed quantity is 10000 out", () => {
    const result = classify(
      [line(["P1"], { quantity: 9000 }), line(["P1"], { quantity: 1000 })],
      [product("P1")],
    );

    expect(result.items).toEqual([]);
    expect(result.lines.map(({ status }) => status)).toEqual([
      "needs_review",
      "needs_review",
    ]);
  });

  it("adds 50 distinct products and lists the 51st for review", () => {
    const products = Array.from({ length: 51 }, (_, index) =>
      product(`P${String(index + 1)}`),
    );

    const result = classify(
      products.map(({ code }) => line([code])),
      products,
    );

    expect(result.items).toHaveLength(50);
    expect(result.items.map(({ productCode }) => productCode)).not.toContain(
      "P51",
    );
    expect(result.lines).toHaveLength(51);
    expect(result.lines[49]?.status).toBe("matched");
    expect(result.lines[50]).toMatchObject({
      productCode: "P51",
      status: "needs_review",
    });
  });

  it("keeps out only the product that would overflow the order total", () => {
    const result = classify(
      [
        line(["P1"], { quantity: 1 }),
        line(["P2"], { quantity: 2 }),
        line(["P3"], { quantity: 1 }),
      ],
      [
        product("P1", { listPriceCents: 2_000_000_000 }),
        product("P2", { listPriceCents: 100_000_000 }),
        product("P3", { listPriceCents: 147_483_647 }),
      ],
    );

    expect(result.items).toEqual([
      { productCode: "P1", quantity: 1 },
      { productCode: "P3", quantity: 1 },
    ]);
    expect(result.lines.map(({ status }) => status)).toEqual([
      "matched",
      "needs_review",
      "matched",
    ]);
  });
});
