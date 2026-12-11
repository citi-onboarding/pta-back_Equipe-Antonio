import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { OrderStatus } from "../shared/database/generated/enums.js";
import {
  createDocumentOrderDrafts,
  type OrderExtraction,
} from "./create-document-order-draft.js";

const problem = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;

/**
 * The first read finds no draft; the reservation then brings one, as when an
 * earlier attempt linked it in between. Only that draft's order changes.
 */
function claimBringing(order: {
  isOwner: boolean;
  status: OrderStatus;
  customerCode: string;
}) {
  const documentId = randomUUID();
  const token = randomUUID();
  const extract = vi.fn();
  const execute = vi.fn();
  const release = vi.fn(() => Promise.resolve());
  const readCatalog = vi.fn();
  const findProducts = vi.fn();
  const orders = {
    assertCanDraft: vi.fn(() => Promise.resolve()),
    createLinkedDraft: vi.fn(),
    fillImportedDraft: vi.fn(),
    reviewImportedDraft: vi.fn(),
    getOrder: vi.fn(() =>
      Promise.resolve({
        id: "order-1",
        status: order.status,
        customer: { code: order.customerCode, companyName: "Cliente" },
        items: [],
        totalCents: 0,
        credit: null,
        erpOrderNumber: null,
        history: [],
        isOwner: order.isOwner,
        canReturnToDraft: order.isOwner && order.status === "CREDIT_BLOCKED",
        submissionEnabled: true,
      }),
    ),
  };
  const documents = {
    detail: vi.fn(() =>
      Promise.resolve({
        id: documentId,
        fileName: "synthetic.pdf",
        createdAt: "2026-12-01T12:00:00.000Z",
        status: "classified",
        documentType: "order",
        reason: null,
        customer: { code: "C0001", companyName: "Cliente C0001" },
        customerOptions: [],
        observations: [],
        steps: [],
      }),
    ),
    file: vi.fn(),
  };
  const drafts = createDocumentOrderDrafts({
    documents: documents as never,
    imports: {
      find: vi.fn(() => Promise.resolve(null)),
      claim: vi.fn(() =>
        Promise.resolve({
          outcome: "claimed" as const,
          token,
          orderId: "order-1",
        }),
      ),
      linkOrder: vi.fn(),
      complete: vi.fn(),
      release,
      lines: vi.fn(),
      reviewLines: vi.fn(),
      saveReview: vi.fn(),
      review: vi.fn(() => Promise.resolve(null)),
      reviewState: vi.fn(),
      purgeExpiredPrintedText: vi.fn(),
    },
    orders,
    findProducts,
    readCatalog,
    extraction: {
      governance: { execute } as unknown as OrderExtraction["governance"],
      extractor: { extract },
      timeoutMs: 1_000,
    },
    logger: { warn: vi.fn(), info: vi.fn() },
    now: () => new Date("2026-12-01T12:00:00Z"),
  });
  const create = () =>
    drafts.create({
      session: { id: randomUUID(), role: "SELLER" },
      documentId,
      customerCode: undefined,
      beforePaidAnalysis: () => Promise.resolve(),
    });
  return {
    create,
    documentId,
    token,
    extract,
    execute,
    release,
    orders,
    documents,
    readCatalog,
    findProducts,
  };
}

describe("a reservation that brings a draft the first read did not see", () => {
  it.each([
    {
      name: "answers 403 to a draft the seller no longer owns",
      order: { isOwner: false, status: "DRAFT", customerCode: "C0001" },
      refusal: { status: 403 },
    },
    {
      name: "answers 409 order-not-draft to a draft that left DRAFT",
      order: {
        isOwner: true,
        status: "CREDIT_BLOCKED",
        customerCode: "C0001",
      },
      refusal: { status: 409, type: problem("order-not-draft") },
    },
  ] as const)(
    "$name, without paying the AI, and frees the reservation",
    async ({ order, refusal }) => {
      const claimed = claimBringing(order);

      await expect(claimed.create()).rejects.toMatchObject(refusal);

      expect(claimed.orders.getOrder).toHaveBeenCalledOnce();
      expect(claimed.execute).not.toHaveBeenCalled();
      expect(claimed.extract).not.toHaveBeenCalled();
      expect(claimed.documents.file).not.toHaveBeenCalled();
      expect(claimed.orders.createLinkedDraft).not.toHaveBeenCalled();
      expect(claimed.orders.fillImportedDraft).not.toHaveBeenCalled();
      expect(claimed.release).toHaveBeenCalledExactlyOnceWith(
        claimed.documentId,
        claimed.token,
      );
    },
  );
});

describe("an order draft from a purged PDF", () => {
  it("answers 410 Gone, without paying the AI, and frees the reservation", async () => {
    const claimed = claimBringing({
      isOwner: true,
      status: "DRAFT",
      customerCode: "C0001",
    });
    claimed.documents.file.mockResolvedValue({ purged: true });

    await expect(claimed.create()).rejects.toMatchObject({
      status: 410,
      message: "O arquivo foi apagado depois de 90 dias",
    });

    expect(claimed.release).toHaveBeenCalledExactlyOnceWith(
      claimed.documentId,
      claimed.token,
    );
    expect(claimed.extract).not.toHaveBeenCalled();
    expect(claimed.execute).not.toHaveBeenCalled();
  });
});

describe("reading imported lines when printed text has expired", () => {
  const currentNow = new Date("2027-03-02T12:00:00.000Z");
  const expiredLine = {
    lineNumber: 1,
    printedText: null,
    productCode: "P00001",
    quantity: 3,
    unit: "un",
    printedUnitPriceCents: 4100,
    status: "matched" as const,
    decision: null,
    decidedProductCode: null,
  };

  function setup(mode: "read" | "reused-before-claim" | "reused-at-claim") {
    const documentId = randomUUID();
    const orderId = randomUUID();
    const lines = vi.fn(() => Promise.resolve([expiredLine]));
    const drafts = createDocumentOrderDrafts({
      documents: {
        detail: vi.fn(() =>
          Promise.resolve({
            id: documentId,
            fileName: "synthetic.pdf",
            createdAt: "2026-12-01T12:00:00.000Z",
            status: "classified",
            documentType: "order",
            reason: null,
            customer: { code: "C0001", companyName: "Cliente C0001" },
            customerOptions: [],
            observations: [],
            steps: [],
          }),
        ),
        file: vi.fn(),
      } as never,
      imports: {
        find: vi.fn(() =>
          Promise.resolve(
            mode === "reused-before-claim"
              ? { orderId, completed: true }
              : null,
          ),
        ),
        claim: vi.fn(() =>
          Promise.resolve({ outcome: "completed" as const, orderId }),
        ),
        linkOrder: vi.fn(),
        complete: vi.fn(),
        release: vi.fn(),
        lines,
        reviewLines: vi.fn(),
        saveReview: vi.fn(),
        review: vi.fn(() => Promise.resolve(null)),
        reviewState: vi.fn(),
        purgeExpiredPrintedText: vi.fn(),
      },
      orders: {
        assertCanDraft: vi.fn(() => Promise.resolve()),
        createLinkedDraft: vi.fn(),
        fillImportedDraft: vi.fn(),
        reviewImportedDraft: vi.fn(),
        getOrder: vi.fn(() =>
          Promise.resolve({
            id: orderId,
            status: "DRAFT" as const,
            customer: { code: "C0001", companyName: "Cliente C0001" },
            items: [
              {
                productCode: "P00001",
                description: "Produto P00001",
                unit: "UN",
                quantity: 3,
                unitPriceCents: 4490,
                subtotalCents: 13470,
                needsReview: false,
              },
            ],
            totalCents: 13470,
            credit: null,
            erpOrderNumber: null,
            history: [],
            isOwner: true,
            canReturnToDraft: false,
            submissionEnabled: true,
          }),
        ),
      },
      findProducts: vi.fn(() => Promise.resolve([])),
      readCatalog: vi.fn(),
      extraction: {
        governance: {
          execute: vi.fn(),
        } as unknown as OrderExtraction["governance"],
        extractor: { extract: vi.fn() },
        timeoutMs: 1_000,
      },
      logger: { warn: vi.fn(), info: vi.fn() },
      now: () => currentNow,
    });
    return { drafts, documentId, orderId, lines };
  }

  it.each(["read", "reused-before-claim", "reused-at-claim"] as const)(
    "passes now() to imports.lines and preserves null printedText (%s)",
    async (mode) => {
      const { drafts, documentId, orderId, lines } = setup(mode);
      const session = { id: randomUUID(), role: "SELLER" as const };

      const result =
        mode === "read"
          ? await drafts.lines(session, orderId)
          : await drafts.create({
              session,
              documentId,
              customerCode: undefined,
              beforePaidAnalysis: () => Promise.resolve(),
            });

      expect(lines).toHaveBeenCalledExactlyOnceWith(orderId, currentNow);
      expect(result).toEqual({
        orderId,
        review: null,
        lines: [{ ...expiredLine, erpUnitPriceCents: 4490 }],
      });
    },
  );
});

describe("logging a stored review", () => {
  it("records identifiers and the line count, never the printed text", async () => {
    const orderId = randomUUID();
    const userId = randomUUID();
    const info = vi.fn();
    const items = [{ productCode: "P00001", quantity: 2 }];
    const drafts = createDocumentOrderDrafts({
      documents: {} as never,
      imports: {
        reviewLines: vi.fn(() =>
          Promise.resolve([
            { lineNumber: 1, productCode: "P00001", status: "needs_review" },
          ]),
        ),
        saveReview: vi.fn(() => Promise.resolve()),
        lines: vi.fn(() => Promise.resolve([])),
        review: vi.fn(() => Promise.resolve(null)),
        reviewState: vi.fn(),
      } as never,
      orders: {
        reviewImportedDraft: (
          _session: unknown,
          _id: string,
          step: (transaction: never, locked: typeof items) => Promise<object>,
        ) => step({} as never, items),
        getOrder: vi.fn(() => Promise.resolve({ items: [] })),
      } as never,
      findProducts: vi.fn(),
      readCatalog: vi.fn(),
      extraction: undefined,
      logger: { warn: vi.fn(), info },
      now: () => new Date("2026-12-11T12:00:00Z"),
    });

    await drafts.review({ id: userId, role: "SELLER" }, orderId, {
      items,
      lines: [{ lineNumber: 1, decision: "excluded" }],
    });

    expect(info).toHaveBeenCalledExactlyOnceWith(
      {
        code: "ORDER_IMPORT_REVIEW_SAVED",
        orderId,
        userId,
        lines: 1,
      },
      "Order import review saved",
    );
  });
});

describe("the catalog of one draft", () => {
  it("is read once, by the search during the paid reading and for the lines", async () => {
    const claimed = claimBringing({
      isOwner: true,
      status: "DRAFT",
      customerCode: "C0001",
    });
    const product = {
      code: "P00001",
      description: "Cabo flexivel",
      unit: "UN",
      listPriceCents: 1_000,
      active: true,
    };
    claimed.readCatalog.mockResolvedValue([product]);
    claimed.findProducts.mockResolvedValue([product]);
    claimed.documents.file.mockResolvedValue({
      content: Buffer.from("synthetic"),
      fileName: "synthetic.pdf",
    });
    claimed.execute.mockImplementation(
      (_input: unknown, run: (events: unknown) => Promise<unknown>) => run({}),
    );
    claimed.extract.mockImplementation(
      async ({ catalog }: { catalog: { search: (q: string) => unknown } }) => {
        await catalog.search("cabo flexivel");
        return {
          lines: [
            {
              printedText: "Cabo flexivel 2 un",
              printedCode: null,
              quantity: 2,
              printedUnit: "un",
              printedUnitPriceCents: null,
              candidateCodes: ["P00001"],
            },
          ],
          maliciousInstruction: false,
        };
      },
    );
    claimed.orders.fillImportedDraft.mockResolvedValue({ items: [] });

    await claimed.create();

    expect(claimed.extract).toHaveBeenCalledOnce();
    expect(claimed.readCatalog).toHaveBeenCalledOnce();
  });
});

describe("an excluded line whose product stays in the order", () => {
  const items = [
    { productCode: "P00001", quantity: 2 },
    { productCode: "P00002", quantity: 2 },
  ];
  const stored = [
    { lineNumber: 1, productCode: "P00001", status: "matched" },
    { lineNumber: 2, productCode: "P00002", status: "matched" },
  ];

  function reviewing(locked: typeof items) {
    const saveReview = vi.fn(() => Promise.resolve());
    const drafts = createDocumentOrderDrafts({
      documents: {} as never,
      imports: {
        reviewLines: vi.fn(() => Promise.resolve(stored)),
        saveReview,
        lines: vi.fn(() => Promise.resolve([])),
        review: vi.fn(() => Promise.resolve(null)),
        reviewState: vi.fn(),
      } as never,
      orders: {
        reviewImportedDraft: (
          _session: unknown,
          _id: string,
          step: (transaction: never, current: typeof items) => Promise<object>,
        ) => step({} as never, locked),
        getOrder: vi.fn(() => Promise.resolve({ items: [] })),
      } as never,
      findProducts: vi.fn(),
      readCatalog: vi.fn(),
      extraction: undefined,
      logger: { warn: vi.fn(), info: vi.fn() },
      now: () => new Date("2026-12-11T12:00:00Z"),
    });
    const review = (shown: typeof items) =>
      drafts.review({ id: randomUUID(), role: "SELLER" }, "order-1", {
        items: shown,
        lines: [
          { lineNumber: 1, decision: "included", productCode: "P00001" },
          { lineNumber: 2, decision: "excluded" },
        ],
      });
    return { review, saveReview };
  }

  it("answers 422 while the AI's item is still in the cart", async () => {
    const { review, saveReview } = reviewing(items);

    await expect(review(items)).rejects.toMatchObject({
      status: 422,
      type: problem("import-review-invalid"),
    });
    expect(saveReview).not.toHaveBeenCalled();
  });

  it("stores the review once the item is taken out", async () => {
    const remaining = items.slice(0, 1);
    const { review, saveReview } = reviewing(remaining);

    await review(remaining);

    expect(saveReview).toHaveBeenCalledOnce();
  });
});
