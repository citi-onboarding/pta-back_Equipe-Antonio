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
  const orders = {
    assertCanDraft: vi.fn(() => Promise.resolve()),
    createLinkedDraft: vi.fn(),
    fillImportedDraft: vi.fn(),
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
    },
    orders,
    findProducts: vi.fn(),
    readCatalog: vi.fn(),
    extraction: {
      governance: { execute } as unknown as OrderExtraction["governance"],
      extractor: { extract },
      timeoutMs: 1_000,
    },
    logger: { warn: vi.fn() },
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
