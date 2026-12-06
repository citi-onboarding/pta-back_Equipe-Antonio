import { assert, describe, expect, it, vi } from "vitest";

import type { ErpListedOrder, ErpOrder } from "../../shared/erp/erp-order.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
  type ErpFailureKind,
  type ErpOrderRefusal,
} from "../../shared/erp/erp-request-error.js";
import type {
  AcceptedResult,
  ErpSearch,
  OrderDeliveryRepository,
  SendSnapshot,
} from "./orders-delivery.js";
import {
  createOrderSender,
  searchErpOrders,
  type OrderSenderErp,
} from "./orders.sender.js";

const orderId = "0b6f3f0e-3c57-4a52-9d2e-7a2b9f1c6d10";
const userId = "11111111-1111-4111-8111-111111111111";
const at = new Date("2026-12-04T15:00:00.000Z");
const claimedAt = new Date("2026-12-04T14:59:59.000Z");
// 35.1: the first entry into SENDING, and the search anchor 10 minutes before.
const firstSendingAt = new Date("2026-12-04T14:00:00.000Z");
const anchor = new Date("2026-12-04T13:50:00.000Z");
const anchoredSearch = { deadlineMs: at.getTime() + 15_000, notBefore: anchor };

const snapshot: SendSnapshot = {
  status: "SENDING",
  customerCode: "C0010",
  erpOrderNumber: null,
  items: [
    { productCode: "P00012", quantity: 2, unitPriceCents: 1_890 },
    { productCode: "P00099", quantity: 1, unitPriceCents: 500 },
  ],
  totalCents: 4_280,
  claimedAt,
  firstSendingAt,
  sendErrorCount: 0,
};

const erpOrder: ErpOrder = {
  numero: 70_001,
  cliente: "C0010",
  itens: [
    { produto: "P00012", quantidade: 2, precoUnitarioCentavos: 1_890 },
    { produto: "P00099", quantidade: 1, precoUnitarioCentavos: 500 },
  ],
  valorTotalCentavos: 4_280,
  referenciaPortal: orderId,
};

const listed = (overrides: Partial<ErpListedOrder> = {}): ErpListedOrder => ({
  ...erpOrder,
  numero: 70_002,
  status: "RECEBIDO",
  ...overrides,
});

const otherContent = listed({
  itens: erpOrder.itens.map((item) => ({ ...item, quantidade: 9 })),
});

function erpError(
  kind: ErpFailureKind,
  status?: number,
  refusal?: ErpOrderRefusal,
) {
  return new ErpRequestError("synthetic ERP failure", {
    kind,
    status,
    retryAfterMs: undefined,
    ...(refusal === undefined ? {} : { refusal }),
  });
}

function setup(stored: Partial<SendSnapshot> = {}) {
  const createOrder = vi
    .fn<OrderSenderErp["createOrder"]>()
    .mockResolvedValue(erpOrder);
  const findOrdersByReference = vi
    .fn<OrderSenderErp["findOrdersByReference"]>()
    .mockResolvedValue({ orders: [], pages: 1 });
  const repository = {
    readSendSnapshot: vi
      .fn<OrderDeliveryRepository["readSendSnapshot"]>()
      .mockResolvedValue({ ...snapshot, ...stored }),
    markSent: vi
      .fn<OrderDeliveryRepository["markSent"]>()
      .mockResolvedValue({ kind: "stored", valuesDiffer: false }),
    markRefused: vi
      .fn<OrderDeliveryRepository["markRefused"]>()
      .mockResolvedValue(true),
    markSendFailed: vi
      .fn<OrderDeliveryRepository["markSendFailed"]>()
      .mockResolvedValue(true),
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const sender = createOrderSender({
    erp: { createOrder, findOrdersByReference },
    repository,
    logger,
    now: () => at,
  });
  const codes = (level: "warn" | "error") =>
    logger[level].mock.calls.map(([entry]) => (entry as { code: string }).code);
  return {
    send: (searched?: ErpSearch) => sender.send(orderId, userId, searched),
    createOrder,
    findOrdersByReference,
    repository,
    logger,
    codes,
  };
}

const writtenSent = (erpOrderNumber: number) => ({
  orderId,
  changedByUserId: userId,
  changedAt: at,
  erpOrderNumber,
  unitPrices: [
    { productCode: "P00012", unitPriceCents: 1_890 },
    { productCode: "P00099", unitPriceCents: 500 },
  ],
  totalCents: 4_280,
});

const writtenFailure = {
  orderId,
  claimedAt,
  changedByUserId: userId,
  changedAt: at,
};

describe("first attempt", () => {
  it("posts the stored content under the order id and stores SENT", async () => {
    const { send, createOrder, findOrdersByReference, repository, logger } =
      setup();

    await expect(send()).resolves.toEqual({
      kind: "sent",
      erpOrderNumber: 70_001,
      valuesChanged: false,
    });

    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(createOrder).toHaveBeenCalledExactlyOnceWith(
      {
        idempotencyKey: orderId,
        customerCode: "C0010",
        items: [
          { productCode: "P00012", quantity: 2 },
          { productCode: "P00099", quantity: 1 },
        ],
        portalReference: orderId,
      },
      { deadlineMs: at.getTime() + 20_000 },
    );
    expect(repository.markSent).toHaveBeenCalledExactlyOnceWith(
      writtenSent(70_001),
    );
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("answers a delivered order from storage without calling the ERP", async () => {
    const { send, createOrder, findOrdersByReference, repository } = setup({
      status: "SENT",
      erpOrderNumber: 70_005,
    });

    await expect(send()).resolves.toEqual({
      kind: "sent",
      erpOrderNumber: 70_005,
      valuesChanged: false,
    });
    expect(createOrder).not.toHaveBeenCalled();
    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(repository.markSent).not.toHaveBeenCalled();
  });

  it.each(["DRAFT", "SEND_ERROR", "APPROVED"] as const)(
    "refuses to deliver a %s order",
    async (status) => {
      const { send, createOrder } = setup({ status });

      await expect(send()).rejects.toThrow(
        "Only an order in SENDING can be sent.",
      );
      expect(createOrder).not.toHaveBeenCalled();
    },
  );

  it("refuses to deliver an unknown order", async () => {
    const { send, createOrder, repository } = setup();
    repository.readSendSnapshot.mockResolvedValue(null);

    await expect(send()).rejects.toThrow(
      "Only an order in SENDING can be sent.",
    );
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe("a new attempt checks the ERP first", () => {
  // 35.2: an earlier attempt may have created the order only if it ended
  // without an answer, which the history shows as SEND_ERROR.
  const retried = { sendErrorCount: 1 };

  it("posts without a search when the earlier attempts were only refused", async () => {
    const { send, createOrder, findOrdersByReference } = setup({
      sendErrorCount: 0,
    });

    await expect(send()).resolves.toMatchObject({ kind: "sent" });

    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(createOrder).toHaveBeenCalledOnce();
  });

  // D68: the retry searched before checking the customer; the sender uses
  // that search instead of reading the ERP orders again.
  it("adopts the order of a search made before the claim, without searching again", async () => {
    const { send, createOrder, findOrdersByReference, repository } =
      setup(retried);

    await expect(send({ kind: "listed", orders: [listed()] })).resolves.toEqual(
      {
        kind: "sent",
        erpOrderNumber: 70_002,
        valuesChanged: false,
      },
    );

    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
    expect(repository.markSent).toHaveBeenCalledExactlyOnceWith(
      writtenSent(70_002),
    );
  });

  it("posts once after a search made before the claim found nothing", async () => {
    const { send, createOrder, findOrdersByReference } = setup(retried);

    await expect(send({ kind: "listed", orders: [] })).resolves.toMatchObject({
      kind: "sent",
      erpOrderNumber: 70_001,
    });

    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(createOrder).toHaveBeenCalledOnce();
  });

  it("stores the failure of a search made before the claim, without posting", async () => {
    const { send, createOrder, findOrdersByReference, repository } =
      setup(retried);

    await expect(send({ kind: "failed" })).resolves.toEqual({
      kind: "failed",
    });

    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
    expect(repository.markSendFailed).toHaveBeenCalledOnce();
  });

  it("adopts a matching order without posting", async () => {
    const { send, createOrder, findOrdersByReference, repository } =
      setup(retried);
    findOrdersByReference.mockResolvedValue({ orders: [listed()], pages: 1 });

    await expect(send()).resolves.toEqual({
      kind: "sent",
      erpOrderNumber: 70_002,
      valuesChanged: false,
    });

    expect(findOrdersByReference).toHaveBeenCalledExactlyOnceWith(
      orderId,
      anchoredSearch,
    );
    expect(createOrder).not.toHaveBeenCalled();
    expect(repository.markSent).toHaveBeenCalledExactlyOnceWith(
      writtenSent(70_002),
    );
  });

  it("posts after a conclusive absence", async () => {
    const { send, createOrder, findOrdersByReference } = setup(retried);

    await expect(send()).resolves.toMatchObject({ kind: "sent" });

    expect(findOrdersByReference).toHaveBeenCalledOnce();
    expect(createOrder).toHaveBeenCalledOnce();
    expect(findOrdersByReference.mock.invocationCallOrder[0]).toBeLessThan(
      createOrder.mock.invocationCallOrder[0] ?? 0,
    );
  });

  // 35.1, rule 3: without an entry into SENDING there is no anchor.
  it("reads every page when the history has no entry into SENDING", async () => {
    const { send, findOrdersByReference } = setup({
      ...retried,
      firstSendingAt: null,
    });

    await expect(send()).resolves.toMatchObject({ kind: "sent" });

    expect(findOrdersByReference).toHaveBeenCalledExactlyOnceWith(orderId, {
      deadlineMs: at.getTime() + 15_000,
    });
  });

  it.each([
    ["an unavailable ERP", erpError("unavailable", 503)],
    ["a deadline", erpError("timeout")],
    ["inconsistent pages", erpError("invalid_payload", 200)],
    ["an unexpected status", new ErpUnexpectedStatusError("synthetic", 500)],
  ])("does not post when the search fails with %s", async (_case, failure) => {
    const { send, createOrder, findOrdersByReference, repository, codes } =
      setup(retried);
    findOrdersByReference.mockRejectedValue(failure);

    await expect(send()).resolves.toEqual({ kind: "failed" });

    expect(createOrder).not.toHaveBeenCalled();
    expect(repository.markSendFailed).toHaveBeenCalledExactlyOnceWith(
      writtenFailure,
    );
    expect(codes("warn")).toEqual(["ORDER_ERP_SEARCH_FAILED"]);
  });

  it.each([
    ["different content", [otherContent], "ORDER_ERP_MISMATCH"],
    [
      "two orders",
      [listed(), listed({ numero: 70_003 })],
      "ORDER_ERP_DUPLICATE",
    ],
  ])("does not post when the ERP holds %s", async (_case, found, code) => {
    const { send, createOrder, findOrdersByReference, repository, codes } =
      setup(retried);
    findOrdersByReference.mockResolvedValue({ orders: found, pages: 1 });

    await expect(send()).resolves.toEqual({ kind: "failed" });

    expect(createOrder).not.toHaveBeenCalled();
    expect(repository.markSent).not.toHaveBeenCalled();
    expect(repository.markSendFailed).toHaveBeenCalledOnce();
    expect(codes("error")).toEqual([code]);
  });
});

describe("outcome of the post", () => {
  it.each([
    [
      { productCodes: ["P00099"], customer: false },
      "O ERP recusou o produto P00099.",
    ],
    [
      { productCodes: ["P00012", "P00099"], customer: false },
      "O ERP recusou os produtos P00012, P00099.",
    ],
    [
      { productCodes: [], customer: true },
      "O ERP recusou o cliente do pedido.",
    ],
    [
      { productCodes: [], customer: false },
      "O ERP recusou o pedido. Revise os itens e envie de novo.",
    ],
  ])("returns a refused order to draft: %o", async (refusal, reason) => {
    const { send, createOrder, findOrdersByReference, repository } = setup();
    createOrder.mockRejectedValue(erpError("invalid_request", 422, refusal));

    await expect(send()).resolves.toEqual({
      kind: "refused",
      reason,
      productCodes: refusal.productCodes,
    });

    expect(repository.markRefused).toHaveBeenCalledExactlyOnceWith({
      ...writtenFailure,
      note: reason,
    });
    expect(findOrdersByReference).not.toHaveBeenCalled();
  });

  it.each([
    ["rate_limited", 429],
    ["rejected_credentials", 401],
    ["invalid_request", 400],
  ] as const)("fails without searching on %s (%i)", async (kind, status) => {
    const { send, createOrder, findOrdersByReference, repository, logger } =
      setup();
    createOrder.mockRejectedValue(erpError(kind, status));

    await expect(send()).resolves.toEqual({ kind: "failed" });

    expect(createOrder).toHaveBeenCalledOnce();
    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(repository.markRefused).not.toHaveBeenCalled();
    expect(repository.markSendFailed).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_SEND_ERP_FAILED", orderId, kind, status },
      expect.any(String),
    );
  });

  it("raises an alert without order content on a key conflict", async () => {
    const { send, createOrder, findOrdersByReference, logger } = setup();
    createOrder.mockRejectedValue(erpError("key_conflict", 409));

    await expect(send()).resolves.toEqual({ kind: "failed" });

    expect(findOrdersByReference).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_ERP_KEY_CONFLICT", orderId, status: 409 },
      expect.any(String),
    );
  });

  it.each([503, 502, 504, 500, undefined])(
    "adopts the order found after an uncertain answer (%s)",
    async (status) => {
      const { send, createOrder, findOrdersByReference, repository } = setup();
      createOrder.mockRejectedValue(erpError("uncertain", status));
      findOrdersByReference.mockResolvedValue({ orders: [listed()], pages: 1 });

      await expect(send()).resolves.toEqual({
        kind: "sent",
        erpOrderNumber: 70_002,
        valuesChanged: false,
      });

      expect(createOrder).toHaveBeenCalledOnce();
      expect(findOrdersByReference).toHaveBeenCalledExactlyOnceWith(
        orderId,
        anchoredSearch,
      );
      expect(repository.markSent).toHaveBeenCalledExactlyOnceWith(
        writtenSent(70_002),
      );
    },
  );

  it.each([
    ["nothing", () => Promise.resolve({ orders: [], pages: 1 })],
    [
      "different content",
      () => Promise.resolve({ orders: [otherContent], pages: 1 }),
    ],
    [
      "two orders",
      () =>
        Promise.resolve({
          orders: [listed(), listed({ numero: 70_003 })],
          pages: 1,
        }),
    ],
    ["a failure", () => Promise.reject(erpError("timeout"))],
  ])(
    "fails without a second post when the search after an uncertain answer gives %s",
    async (_case, result) => {
      const { send, createOrder, findOrdersByReference, repository } = setup();
      createOrder.mockRejectedValue(erpError("uncertain", 504));
      findOrdersByReference.mockImplementation(result);

      await expect(send()).resolves.toEqual({ kind: "failed" });

      expect(createOrder).toHaveBeenCalledOnce();
      expect(findOrdersByReference).toHaveBeenCalledOnce();
      expect(repository.markSent).not.toHaveBeenCalled();
      expect(repository.markSendFailed).toHaveBeenCalledOnce();
    },
  );

  it("does not hide an error that is not an ERP failure", async () => {
    const { send, createOrder, repository } = setup();
    createOrder.mockRejectedValue(new TypeError("a bug"));

    await expect(send()).rejects.toThrow("a bug");
    expect(repository.markSendFailed).not.toHaveBeenCalled();
  });
});

// 35.1, rule 4: a 201 for an order created before the anchor means the
// search from the end could have missed it.
describe("an order created before the search anchor", () => {
  const createdAt = (criadoEm: string) => ({ ...erpOrder, criadoEm });

  it("stores it and raises an alert with only the order id and number", async () => {
    const { send, createOrder, repository, logger, codes } = setup();
    createOrder.mockResolvedValue(createdAt("2026-12-04T13:49:59.999Z"));

    await expect(send()).resolves.toMatchObject({
      kind: "sent",
      erpOrderNumber: 70_001,
    });

    expect(repository.markSent).toHaveBeenCalledExactlyOnceWith(
      writtenSent(70_001),
    );
    expect(codes("error")).toEqual(["ORDER_ERP_SEARCH_MISSED"]);
    expect(logger.error).toHaveBeenCalledWith(
      { code: "ORDER_ERP_SEARCH_MISSED", orderId, erpOrderNumber: 70_001 },
      expect.any(String),
    );
  });

  it.each([
    ["at the anchor", createdAt("2026-12-04T13:50:00.000Z")],
    [
      "with an offset, after the anchor",
      createdAt("2026-12-04T10:55:00-03:00"),
    ],
    ["without a creation time", erpOrder],
    [
      "with a creation time without an offset",
      createdAt("2026-12-04T13:00:00"),
    ],
  ])("raises no alert for an order %s", async (_case, order) => {
    const { send, createOrder, logger } = setup();
    createOrder.mockResolvedValue(order);

    await expect(send()).resolves.toMatchObject({ kind: "sent" });

    expect(logger.error).not.toHaveBeenCalled();
  });

  it("raises no alert without an anchor", async () => {
    const { send, createOrder, logger } = setup({ firstSendingAt: null });
    createOrder.mockResolvedValue(createdAt("2026-12-01T00:00:00Z"));

    await expect(send()).resolves.toMatchObject({ kind: "sent" });

    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("storing the outcome", () => {
  // D67: the seller is told that the ERP applied other values.
  it("says the ERP values differ and warns without figures", async () => {
    const { send, repository, logger } = setup();
    repository.markSent.mockResolvedValue({
      kind: "stored",
      valuesDiffer: true,
    });

    await expect(send()).resolves.toEqual({
      kind: "sent",
      erpOrderNumber: 70_001,
      valuesChanged: true,
    });

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_ERP_TOTAL_DIFFERS", orderId },
      expect.any(String),
    );
  });

  it("answers with the number already stored", async () => {
    const { send, repository } = setup();
    repository.markSent.mockResolvedValue({
      kind: "already_sent",
      erpOrderNumber: 70_009,
    });

    await expect(send()).resolves.toEqual({
      kind: "sent",
      erpOrderNumber: 70_009,
      valuesChanged: false,
    });
  });

  const stale: [string, (context: ReturnType<typeof setup>) => void][] = [
    [
      "acceptance",
      ({ repository }) => {
        repository.markSent.mockResolvedValue({
          kind: "stale",
        } satisfies AcceptedResult);
      },
    ],
    [
      "refusal",
      ({ createOrder, repository }) => {
        createOrder.mockRejectedValue(
          erpError("invalid_request", 422, {
            productCodes: [],
            customer: false,
          }),
        );
        repository.markRefused.mockResolvedValue(false);
      },
    ],
    [
      "failure",
      ({ createOrder, repository }) => {
        createOrder.mockRejectedValue(erpError("rate_limited", 429));
        repository.markSendFailed.mockResolvedValue(false);
      },
    ],
  ];

  // The portal no longer tracks an order the ERP holds: someone must look.
  it("raises an alert when the ERP accepted an order the portal had already returned", async () => {
    const context = setup();
    context.repository.markSent.mockResolvedValue({ kind: "stale" });

    await expect(context.send()).resolves.toEqual({ kind: "failed" });

    expect(context.logger.error).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_ERP_ACCEPTED_UNTRACKED", orderId, erpOrderNumber: 70_001 },
      expect.any(String),
    );
    expect(context.codes("warn")).not.toContain("ORDER_SEND_OUTCOME_STALE");
  });

  it.each(stale.filter(([name]) => name !== "acceptance"))(
    "reports a superseded %s as failed",
    async (_case, arrange) => {
      const context = setup();
      arrange(context);

      await expect(context.send()).resolves.toEqual({ kind: "failed" });
      expect(context.codes("warn")).toContain("ORDER_SEND_OUTCOME_STALE");
    },
  );

  it("lets a storage failure reach the caller", async () => {
    const { send, createOrder, repository } = setup();
    repository.markSent.mockRejectedValue(new Error("storage"));

    await expect(send()).rejects.toThrow("storage");
    expect(createOrder).toHaveBeenCalledOnce();
    expect(repository.markSendFailed).not.toHaveBeenCalled();
  });
});

describe("logs", () => {
  it("tell how many pages a search read and how long it took, without the reference", async () => {
    const times = [at, new Date(at.getTime() + 1_250)];
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const findOrdersByReference = vi
      .fn<OrderSenderErp["findOrdersByReference"]>()
      .mockResolvedValue({ orders: [listed()], pages: 4 });

    await expect(
      searchErpOrders(
        { findOrdersByReference },
        orderId,
        logger,
        () => times.shift() ?? at,
      ),
    ).resolves.toEqual({ kind: "listed", orders: [listed()] });

    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      { code: "ORDER_ERP_SEARCH_PAGES", pages: 4, durationMs: 1_250 },
      expect.any(String),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(
      new RegExp(`${orderId}|C0010|P000|1890|4280`),
    );
  });

  it("passes the anchor to the ERP search", async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const findOrdersByReference = vi
      .fn<OrderSenderErp["findOrdersByReference"]>()
      .mockResolvedValue({ orders: [], pages: 2 });

    await searchErpOrders(
      { findOrdersByReference },
      orderId,
      logger,
      () => at,
      anchor,
    );

    expect(findOrdersByReference).toHaveBeenCalledExactlyOnceWith(
      orderId,
      anchoredSearch,
    );
  });

  it.each([
    ["uncertain", 503],
    ["key_conflict", 409],
    ["rejected_credentials", 401],
  ] as const)("carry only safe fields after %s", async (kind, status) => {
    const { send, createOrder, findOrdersByReference, logger } = setup();
    createOrder.mockRejectedValue(erpError(kind, status));
    findOrdersByReference.mockRejectedValue(erpError("unavailable", 503));

    await send();

    const entries = [...logger.warn.mock.calls, ...logger.error.mock.calls];
    assert.isNotEmpty(entries);
    for (const [entry, message] of entries) {
      expect(
        Object.keys(entry as object).filter(
          (key) => !["code", "orderId", "kind", "status"].includes(key),
        ),
      ).toEqual([]);
      expect(JSON.stringify([entry, message])).not.toMatch(
        /C0010|P000|1890|4280|synthetic/,
      );
    }
  });
});
