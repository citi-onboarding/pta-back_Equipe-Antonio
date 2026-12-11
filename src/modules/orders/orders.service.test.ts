import { describe, expect, it, vi } from "vitest";

import { ErpRequestError } from "../../shared/erp/erp-request-error.js";
import { HttpProblem } from "../../shared/http/problem.js";
import type {
  ErpCustomer,
  ErpReceivable,
} from "../../shared/erp/erp-client.js";
import { noOrderImports } from "../../../tests/support/no-order-imports.js";
import { createOrdersService, orderItemsDigest } from "./orders.service.js";
import type {
  OrderCustomer,
  OrderSubmissionDependencies,
  OrdersRepository,
  ProductForOrder,
  StoredOrder,
  StoredOrderDetail,
  SubmissionDecision,
  SubmitOrderOptions,
} from "./orders.service.js";

const now = () => new Date("2026-11-29T15:00:00Z");
// 35.1: the first entry into SENDING; the ERP search starts 10 minutes before.
const firstSendingAt = new Date("2026-11-29T14:59:00Z");
const searchAnchor = new Date("2026-11-29T14:49:00Z");
const seller = { id: "user-patricia", role: "SELLER" } as const;

function customer(overrides: Partial<OrderCustomer> = {}): OrderCustomer {
  return {
    code: "C0007",
    companyName: "Construtora Maracatu",
    sellerCode: "Patrícia Lins",
    status: "ATIVO",
    creditLimitCents: 2_000_000,
    ...overrides,
  };
}

function storedOrder(overrides: Partial<StoredOrder> = {}): StoredOrder {
  return {
    id: "order-1",
    status: "DRAFT",
    customerCode: "C0007",
    createdByUserId: "user-patricia",
    totalCents: 0,
    items: [],
    ...overrides,
  };
}

function visibleOrder(
  overrides: Partial<StoredOrderDetail> = {},
): StoredOrderDetail {
  return {
    id: "order-1",
    status: "DRAFT",
    createdByUserId: "user-patricia",
    totalCents: 0,
    erpOrderNumber: null,
    items: [],
    customer: customer(),
    history: [],
    ...overrides,
  };
}

function product(
  code: string,
  overrides: Partial<ProductForOrder> = {},
): ProductForOrder {
  return {
    code,
    description: `Produto ${code}`,
    unit: "UN",
    listPriceCents: 1890,
    active: true,
    ...overrides,
  };
}

function fakeRepository(
  overrides: Partial<OrdersRepository> = {},
): OrdersRepository {
  return {
    findSellerCode: vi.fn(() => Promise.resolve("Patrícia Lins")),
    findCustomer: vi.fn(() => Promise.resolve(customer())),
    listUnpaidReceivables: vi.fn(() => Promise.resolve([])),
    readOrderCredit: vi.fn(() =>
      Promise.resolve({
        creditLimitCents: 2_000_000,
        unpaidReceivables: [],
        inTransitCents: 0,
      }),
    ),
    createDraft: vi.fn(() => Promise.resolve({ id: "order-1" })),
    createLinkedDraft: vi.fn(() => Promise.resolve({ id: "order-1" })),
    fillImportedItems: vi.fn(() => Promise.resolve("filled" as const)),
    withLockedDraftItems: vi.fn(() => Promise.resolve("not_draft" as const)),
    findOrder: vi.fn(() => Promise.resolve(storedOrder())),
    findProducts: vi.fn((codes: string[]) =>
      Promise.resolve(codes.map((code) => product(code))),
    ),
    replaceItems: vi.fn(() => Promise.resolve(true)),
    claimForSending: vi.fn(() => Promise.resolve(true)),
    markSendFailed: vi.fn(() => Promise.resolve(true)),
    readFirstSendingAt: vi.fn(() => Promise.resolve(firstSendingAt)),
    returnToDraft: vi.fn(() => Promise.resolve("returned" as const)),
    readApprovalFigures: vi.fn(() => Promise.resolve(null)),
    readFinanceQueue: vi.fn(() =>
      Promise.resolve({
        orders: [],
        unpaidReceivables: [],
        inTransitCents: new Map<string, number>(),
      }),
    ),
    forwardToFinance: vi.fn(() => Promise.resolve(true)),
    rejectWaiting: vi.fn(() => Promise.resolve(true)),
    findSellerPortfolio: vi.fn(() => Promise.resolve("Patrícia Lins")),
    approveWaiting: vi.fn(() => Promise.resolve("approved" as const)),
    commitSubmission: vi.fn(() => Promise.resolve("not_draft" as const)),
    listOrders: vi.fn(() => Promise.resolve({ orders: [], count: 0 })),
    findVisibleOrder: vi.fn(() => Promise.resolve(visibleOrder())),
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<HttpProblem> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpProblem) return error;
    throw error;
  }
  throw new Error("Expected the call to be rejected.");
}

const sent = {
  kind: "sent",
  erpOrderNumber: 70_001,
  valuesChanged: false,
} as const;

describe("orders service submitOrder", () => {
  const productCode = "P00012";
  const orderId = "order-1";
  const draft = storedOrder({
    totalCents: 1_890,
    items: [
      {
        productCode,
        description: "Synthetic item",
        unit: "UN",
        quantity: 1,
        unitPriceCents: 1_890,
        needsReview: false,
      },
    ],
  });
  const liveCustomer: ErpCustomer = {
    codigo: "C0007",
    razaoSocial: "Synthetic customer",
    cnpj: "00000000000191",
    cidade: "Recife",
    uf: "PE",
    segmento: "Commercial",
    limiteCreditoCentavos: 5_000,
    vendedor: "Patrícia Lins",
    dataCadastro: "2026-10-01",
    status: "ATIVO",
    atualizadoEm: "2026-11-29T00:00:00Z",
  };
  const title: ErpReceivable = {
    numero: 1,
    cliente: liveCustomer.codigo,
    pedidoErp: 1,
    parcela: "1/1",
    valorCentavos: 1_000,
    emissao: "2026-10-01",
    vencimento: "2026-11-29",
    pagamento: null,
    status: "EM_ABERTO",
    atualizadoEm: "2026-11-29T00:00:00Z",
  };
  // 27.6: the repository sums the orders in transit and calls decide inside
  // the transaction; the fake applies `inTransitCents` and keeps what decide
  // returned.
  const decisions: SubmissionDecision[] = [];
  let inTransitCents = 0;
  function setup(
    at = now,
    reviews: Parameters<typeof createOrdersService>[2] = noOrderImports,
  ) {
    decisions.length = 0;
    inTransitCents = 0;
    const findOrder = vi
      .fn<OrdersRepository["findOrder"]>()
      .mockResolvedValue(draft);
    const findProducts = vi
      .fn<OrdersRepository["findProducts"]>()
      .mockResolvedValue([product(productCode)]);
    const repository = {
      ...fakeRepository({
        findCustomer: vi
          .fn()
          .mockResolvedValue(
            customer({ status: "BLOQUEADO", creditLimitCents: 0 }),
          ),
      }),
      findOrder,
      findProducts,
      commitSubmission: vi
        .fn<OrdersRepository["commitSubmission"]>()
        .mockImplementation((input) => {
          const decision = input.decide(inTransitCents);
          decisions.push(decision);
          return Promise.resolve(decision);
        }),
    };
    const erp = {
      getCustomer: vi
        .fn<OrderSubmissionDependencies["erp"]["getCustomer"]>()
        .mockResolvedValue(liveCustomer),
      listCustomerReceivables: vi
        .fn<OrderSubmissionDependencies["erp"]["listCustomerReceivables"]>()
        .mockResolvedValue([]),
      findOrdersByReference: vi
        .fn<OrderSubmissionDependencies["erp"]["findOrdersByReference"]>()
        .mockResolvedValue({ orders: [], pages: 1 }),
    };
    const sender = {
      send: vi
        .fn<OrderSubmissionDependencies["sender"]["send"]>()
        .mockResolvedValue(sent),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const dependencies = {
      erp,
      sender,
      quoteSecret: "synthetic-test-secret-for-order-quotes",
      logger,
    };
    const service = createOrdersService(repository, at, reviews, dependencies);
    const submit = (options: SubmitOrderOptions = {}) =>
      service.submitOrder(orderId, seller, options);
    return { repository, erp, sender, submit, logger };
  }

  describe("the stored review of a PDF order", () => {
    const currentDigest = orderItemsDigest(draft.items);
    const reviewed = (itemsDigest: string | null) => ({
      importReview: vi.fn(() => Promise.resolve({ itemsDigest })),
    });

    it.each([
      [
        "no review",
        null,
        "missing",
        "Revise as linhas do PDF antes de enviar.",
      ],
      [
        "a review of other items",
        orderItemsDigest([{ productCode, quantity: 9 }]),
        "stale",
        "Os itens mudaram depois da revisão. Revise de novo.",
      ],
    ])(
      "refuses %s before any ERP read, even when confirmed",
      async (_name, digest, reason, detail) => {
        const { submit, erp, repository } = setup(now, reviewed(digest));

        await expect(submit({ reviewConfirmed: true })).rejects.toMatchObject({
          status: 409,
          type: problemType("import-review-required"),
          message: detail,
          extensions: { reason },
        });
        expect(erp.getCustomer).not.toHaveBeenCalled();
        expect(repository.findProducts).not.toHaveBeenCalled();
        expect(repository.commitSubmission).not.toHaveBeenCalled();
      },
    );

    it("sends a current review without asking for a confirmation", async () => {
      const { submit, repository, sender } = setup(
        now,
        reviewed(currentDigest),
      );
      repository.findOrder.mockResolvedValue({
        ...draft,
        items: draft.items.map((item) => ({ ...item, needsReview: true })),
      });

      await expect(submit()).resolves.toEqual(sent);
      expect(sender.send).toHaveBeenCalledOnce();
    });

    it("answers an empty PDF cart before the review", async () => {
      const reviews = reviewed(null);
      const { submit, repository } = setup(now, reviews);
      repository.findOrder.mockResolvedValue({ ...draft, items: [] });

      await expect(submit()).rejects.toMatchObject({ status: 422 });
      expect(reviews.importReview).not.toHaveBeenCalled();
    });

    it("checks the draft state before the review", async () => {
      const reviews = reviewed(null);
      const { submit, repository } = setup(now, reviews);
      repository.findOrder.mockResolvedValue({ ...draft, status: "SENT" });

      await expect(submit()).rejects.toMatchObject({
        status: 409,
        type: problemType("order-not-draft"),
      });
      expect(reviews.importReview).not.toHaveBeenCalled();
    });

    // RN-10 with sending off: the stored review outlives the switch, so a PDF
    // order without a current review hears the 409 first; with one, the 503.
    it.each([
      [
        "without a review",
        null,
        {
          status: 409,
          type: problemType("import-review-required"),
          extensions: { reason: "missing" },
        },
      ],
      ["with a current review", currentDigest, { status: 503 }],
    ])(
      "answers a PDF order %s when sending is off",
      async (_name, digest, problem) => {
        const { repository } = setup(now, reviewed(digest));

        await expect(
          createOrdersService(repository, now, reviewed(digest)).submitOrder(
            orderId,
            seller,
            { reviewConfirmed: true },
          ),
        ).rejects.toMatchObject(problem);
        expect(repository.commitSubmission).not.toHaveBeenCalled();
      },
    );
  });

  // S3-39 70.8: with sending off, the order answers 503 even when it has
  // lines to review; the review check only matters when the order can leave.
  it("answers 503 before asking for the review when sending is off (S3-39 70.8)", async () => {
    const { repository } = setup();
    repository.findOrder.mockResolvedValue(
      storedOrder({
        totalCents: 1_890,
        items: [
          {
            productCode,
            description: "Synthetic cable",
            unit: "M",
            quantity: 1,
            unitPriceCents: 1_890,
            needsReview: true,
          },
        ],
      }),
    );

    await expect(
      createOrdersService(repository, now, noOrderImports).submitOrder(
        orderId,
        seller,
        {},
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(repository.commitSubmission).not.toHaveBeenCalled();
  });

  it("uses current ERP credit at equality and awaits handoff after the committed transition", async () => {
    const { repository, erp, sender, submit } = setup();
    erp.getCustomer.mockResolvedValue({
      ...liveCustomer,
      limiteCreditoCentavos: 2_890,
    });
    erp.listCustomerReceivables.mockResolvedValue([title]);
    let notifyHandoff: () => void = vi.fn();
    let acknowledge: () => void = vi.fn();
    const handoffStarted = new Promise<void>((resolve) => {
      notifyHandoff = resolve;
    });
    const handoffAcknowledged = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    sender.send.mockImplementation(() => {
      expect(repository.commitSubmission).toHaveBeenCalledOnce();
      notifyHandoff();
      return handoffAcknowledged.then(() => sent);
    });
    const settled = vi.fn();

    const outcome = submit().then((result) => {
      settled();
      return result;
    });
    await Promise.race([handoffStarted, outcome]);
    expect(settled).not.toHaveBeenCalled();
    acknowledge();
    await expect(outcome).resolves.toEqual(sent);
    // 27.5 (D34): every submission read shares one 15-second deadline.
    expect(erp.getCustomer).toHaveBeenCalledExactlyOnceWith("C0007", {
      deadlineMs: now().getTime() + 15_000,
    });
    expect(erp.listCustomerReceivables).toHaveBeenCalledExactlyOnceWith(
      "C0007",
      {
        deadlineMs: now().getTime() + 15_000,
      },
    );
    expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
    expect(sender.send).toHaveBeenCalledExactlyOnceWith(orderId, seller.id);
  });

  it.each([
    { availableCents: 1_889, exceedsCents: 1 },
    { availableCents: -50, exceedsCents: 1_940 },
  ])(
    "blocks $exceedsCents cents above live available credit",
    async ({ availableCents, exceedsCents }) => {
      const { repository, erp, sender, submit } = setup();
      erp.getCustomer.mockResolvedValue({
        ...liveCustomer,
        limiteCreditoCentavos: 1_000 + availableCents,
      });
      erp.listCustomerReceivables.mockResolvedValue([title]);
      const credit = { availableCents, totalCents: 1_890, exceedsCents };

      await expect(submit()).resolves.toMatchObject({
        kind: "blocked",
        reasons: ["CREDIT_LIMIT"],
        credit,
      });
      expect(repository.commitSubmission).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ totalCents: 1_890 }),
      );
      expect(decisions.map((decision) => decision.status)).toEqual([
        "CREDIT_BLOCKED",
      ]);
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: "INATIVO", reasons: ["CUSTOMER_INACTIVE"], titles: [] },
    { status: "BLOQUEADO", reasons: ["CUSTOMER_BLOCKED"], titles: [] },
    {
      status: "ATIVO",
      reasons: ["OVERDUE_RECEIVABLES"],
      titles: [{ ...title, vencimento: "2026-11-27" }],
    },
  ] as const)(
    "returns $reasons despite sufficient live credit",
    async ({ status, reasons, titles }) => {
      const { erp, sender, submit } = setup();
      erp.getCustomer.mockResolvedValue({ ...liveCustomer, status });
      erp.listCustomerReceivables.mockResolvedValue([...titles]);

      await expect(submit()).resolves.toMatchObject({
        kind: "blocked",
        reasons,
      });
      expect(decisions.map((decision) => decision.status)).toEqual([
        "REVALIDATE",
      ]);
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: "INATIVO", reason: "CUSTOMER_INACTIVE", titles: [] },
    { status: "BLOQUEADO", reason: "CUSTOMER_BLOCKED", titles: [] },
    {
      status: "ATIVO",
      reason: "OVERDUE_RECEIVABLES",
      titles: [{ ...title, vencimento: "2026-11-27" }],
    },
  ] as const)(
    "keeps DRAFT when $reason comes with the limit (27.2)",
    async ({ status, reason, titles }) => {
      const { erp, sender, submit } = setup();
      erp.getCustomer.mockResolvedValue({
        ...liveCustomer,
        status,
        limiteCreditoCentavos: 1_000,
      });
      erp.listCustomerReceivables.mockResolvedValue([...titles]);

      await expect(submit()).resolves.toMatchObject({
        kind: "blocked",
        reasons: [reason, "CREDIT_LIMIT"],
      });
      expect(decisions.map((decision) => decision.status)).toEqual([
        "REVALIDATE",
      ]);
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: "the limit alone",
      status: "ATIVO",
      limit: 5_000,
      result: {
        kind: "blocked",
        reasons: ["CREDIT_LIMIT"],
        credit: { availableCents: 1_800, totalCents: 1_890, exceedsCents: 90 },
      },
      decision: "CREDIT_BLOCKED",
    },
    {
      name: "a block that records nothing",
      status: "INATIVO",
      limit: 10_000,
      result: {
        kind: "blocked",
        reasons: ["CUSTOMER_INACTIVE"],
        credit: { availableCents: 6_800, totalCents: 1_890, exceedsCents: 0 },
      },
      decision: "REVALIDATE",
    },
    {
      name: "a handoff",
      status: "ATIVO",
      limit: 5_090,
      result: { kind: "sent", erpOrderNumber: 70_001, valuesChanged: false },
      decision: "SENDING",
    },
  ] as const)(
    "discounts the orders in transit in $name (27.6)",
    async ({ status, limit, result, decision }) => {
      const { erp, submit } = setup();
      erp.getCustomer.mockResolvedValue({
        ...liveCustomer,
        status,
        limiteCreditoCentavos: limit,
      });
      inTransitCents = 3_200;

      await expect(submit()).resolves.toEqual(result);
      expect(decisions.map((entry) => entry.status)).toEqual([decision]);
    },
  );

  it("passes the ERP order number of every title read to the commit (27.6)", async () => {
    const { repository, erp, submit } = setup();
    erp.listCustomerReceivables.mockResolvedValue([
      { ...title, numero: 1, pedidoErp: 11 },
      {
        ...title,
        numero: 2,
        pedidoErp: 12,
        pagamento: "2026-11-20",
        status: "PAGO",
      },
    ]);

    await submit();
    expect(repository.commitSubmission).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ erpOrderNumbers: [11, 12] }),
    );
  });

  it("uses the Recife date and payment date when evaluating titles", async () => {
    const { repository, erp, submit } = setup(
      () => new Date("2026-11-29T02:59:00Z"),
    );
    erp.getCustomer.mockResolvedValue({
      ...liveCustomer,
      limiteCreditoCentavos: 2_500,
    });
    erp.listCustomerReceivables.mockResolvedValue([
      { ...title, vencimento: "2026-11-28", status: "VENCIDO" },
      {
        ...title,
        numero: 2,
        vencimento: "2026-11-27",
        pagamento: "2026-11-27",
        status: "VENCIDO",
      },
      { ...title, numero: 3, emissao: "2026-09-30", vencimento: "2026-11-27" },
    ]);

    await expect(submit()).resolves.toMatchObject({
      kind: "blocked",
      reasons: ["CREDIT_LIMIT"],
      credit: { availableCents: 1_500, totalCents: 1_890, exceedsCents: 390 },
    });
    expect(repository.commitSubmission).toHaveBeenCalledOnce();
  });

  it.each([
    {
      name: "another seller's order",
      order: { ...draft, createdByUserId: "another" },
      outsidePortfolio: true,
      status: 404,
    },
    {
      name: "an order the seller reads but did not create",
      order: { ...draft, createdByUserId: "another" },
      status: 403,
    },
    { name: "an unknown order", order: null, status: 404 },
    {
      name: "a non-draft",
      order: { ...draft, status: "SENDING" as const },
      status: 409,
    },
    { name: "an empty draft", order: storedOrder(), status: 422 },
  ])(
    "refuses $name before making ERP calls",
    async ({ order, outsidePortfolio, status }) => {
      const { repository, erp, sender, submit } = setup();
      repository.findOrder.mockResolvedValue(order);
      if (outsidePortfolio === true) {
        vi.mocked(repository.findCustomer).mockResolvedValue(null);
      }

      await expect(submit()).rejects.toMatchObject({ status });
      expect(erp.getCustomer).not.toHaveBeenCalled();
      expect(erp.listCustomerReceivables).not.toHaveBeenCalled();
      expect(repository.commitSubmission).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it("refuses an inactive product before making ERP calls", async () => {
    const { repository, erp, sender, submit } = setup();
    repository.findProducts.mockResolvedValue([
      product(productCode, { active: false }),
    ]);

    await expect(submit()).rejects.toMatchObject({ status: 422 });
    expect(erp.getCustomer).not.toHaveBeenCalled();
    expect(repository.commitSubmission).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("refuses a change of live seller even when the local portfolio still matches", async () => {
    const { repository, erp, sender, submit } = setup();
    erp.getCustomer.mockResolvedValue({
      ...liveCustomer,
      vendedor: "another seller",
    });

    await expect(submit()).rejects.toMatchObject({ status: 403 });
    expect(repository.commitSubmission).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  // 27.8: only an ERP failure becomes the 503, with a warning that names the
  // order, the read, the page, the kind and the status.
  it.each([
    { read: "getCustomer", name: "customer", page: undefined },
    { read: "listCustomerReceivables", name: "receivables", page: 2 },
  ] as const)(
    "turns an ERP $read failure into a safe 503 with no mutation or handoff",
    async ({ read, name, page }) => {
      const { repository, erp, sender, submit, logger } = setup();
      const upstream = new ErpRequestError("synthetic sensitive ERP data", {
        kind: "unavailable",
        status: 503,
        retryAfterMs: undefined,
        ...(page === undefined ? {} : { page }),
      });
      erp[read].mockRejectedValue(upstream);

      const error = await rejection(submit());
      expect(error.status).toBe(503);
      expect(error.message).not.toContain(upstream.message);
      expect(repository.commitSubmission).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          orderId,
          read: name,
          page,
          kind: "unavailable",
          status: 503,
        }),
        expect.any(String),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
        upstream.message,
      );
    },
  );

  it("lets an error that is not an ERP failure surface as a 500 (27.8)", async () => {
    const { erp, sender, submit, logger } = setup();
    const bug = new TypeError("synthetic bug");
    erp.listCustomerReceivables.mockRejectedValue(bug);

    await expect(submit()).rejects.toBe(bug);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("blocks a customer missing in the ERP with a null credit (27.8)", async () => {
    const { repository, erp, sender, submit } = setup();
    erp.getCustomer.mockRejectedValue(
      new ErpRequestError("synthetic missing customer", {
        kind: "not_found",
        status: 404,
        retryAfterMs: undefined,
      }),
    );

    await expect(submit()).resolves.toEqual({
      kind: "blocked",
      reasons: ["CUSTOMER_NOT_FOUND"],
      credit: null,
    });
    expect(erp.listCustomerReceivables).not.toHaveBeenCalled();
    expect(repository.commitSubmission).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("requires the matching current quote before booking a block on the repriced total", async () => {
    const { repository, erp, sender, submit } = setup();
    repository.findProducts.mockResolvedValue([
      product(productCode, { listPriceCents: 1_940 }),
    ]);
    erp.getCustomer.mockResolvedValue({
      ...liveCustomer,
      limiteCreditoCentavos: 1_920,
    });

    const preview = await submit();
    expect(preview).toMatchObject({
      kind: "prices_changed",
      items: [
        { productCode, oldUnitPriceCents: 1_890, newUnitPriceCents: 1_940 },
      ],
      newTotalCents: 1_940,
    });
    if (preview.kind !== "prices_changed")
      throw new Error("Expected a preview.");
    await expect(submit({ confirmPrices: true })).resolves.toEqual(preview);
    await expect(
      submit({ confirmPrices: true, priceQuote: "stale" }),
    ).resolves.toEqual(preview);
    expect(decisions.map((decision) => decision.status)).toEqual([
      "REVALIDATE",
      "REVALIDATE",
      "REVALIDATE",
    ]);

    await expect(
      submit({ confirmPrices: true, priceQuote: preview.quote }),
    ).resolves.toMatchObject({
      kind: "blocked",
      reasons: ["CREDIT_LIMIT"],
      credit: { availableCents: 1_920, totalCents: 1_940, exceedsCents: 20 },
    });
    expect(erp.getCustomer).toHaveBeenCalledTimes(4);
    expect(decisions[3]?.status).toBe("CREDIT_BLOCKED");
    expect(repository.commitSubmission).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        items: [
          expect.objectContaining({ productCode, unitPriceCents: 1_940 }),
        ],
      }),
    );
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("returns a block that records nothing before a price preview (27.3)", async () => {
    const { repository, erp, sender, submit } = setup();
    repository.findProducts.mockResolvedValue([
      product(productCode, { listPriceCents: 1_940 }),
    ]);
    erp.getCustomer.mockResolvedValue({ ...liveCustomer, status: "INATIVO" });

    await expect(submit()).resolves.toMatchObject({
      kind: "blocked",
      reasons: ["CUSTOMER_INACTIVE"],
    });
    expect(erp.getCustomer).toHaveBeenCalledOnce();
    expect(erp.listCustomerReceivables).toHaveBeenCalledOnce();
    expect(decisions.map((decision) => decision.status)).toEqual([
      "REVALIDATE",
    ]);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("offers a fresh quote after a reversion to the draft price", async () => {
    const { repository, sender, submit } = setup();
    repository.findProducts.mockResolvedValueOnce([
      product(productCode, { listPriceCents: 1_940 }),
    ]);
    const preview = await submit();
    if (preview.kind !== "prices_changed")
      throw new Error("Expected a preview.");

    const current = await submit({
      confirmPrices: true,
      priceQuote: preview.quote,
    });
    expect(current).toMatchObject({
      kind: "prices_changed",
      items: [],
      newTotalCents: 1_890,
    });
    if (current.kind !== "prices_changed")
      throw new Error("Expected a fresh preview.");
    expect(current.quote).not.toBe(preview.quote);
    expect(decisions.map((decision) => decision.status)).toEqual([
      "REVALIDATE",
      "REVALIDATE",
    ]);
    expect(sender.send).not.toHaveBeenCalled();
    await expect(
      submit({ confirmPrices: true, priceQuote: current.quote }),
    ).resolves.toEqual(sent);
  });

  it("never hands off when the checked draft could not be committed", async () => {
    const { repository, sender, submit } = setup();
    repository.commitSubmission.mockResolvedValue("stale");

    await expect(submit()).rejects.toMatchObject({ status: 409 });
    expect(sender.send).not.toHaveBeenCalled();
  });

  // 27.7 (D31): the sender failure becomes SEND_ERROR and a 503.
  it("stores SEND_ERROR and answers 503 when the sender fails after commit, without a retry", async () => {
    const { repository, sender, submit } = setup();
    const failure = new Error("synthetic sensitive sender failure");
    sender.send.mockRejectedValue(failure);

    const error = await rejection(submit());
    expect(error.status).toBe(503);
    expect(error.type).toBe(
      "https://node-boilerplate.dev/problems/order-send-failed",
    );
    expect(error.message).not.toContain(failure.message);
    expect(repository.commitSubmission).toHaveBeenCalledOnce();
    expect(repository.markSendFailed).toHaveBeenCalledExactlyOnceWith({
      orderId,
      claimedAt: now(),
      changedByUserId: seller.id,
      changedAt: now(),
    });
    expect(sender.send).toHaveBeenCalledExactlyOnceWith(orderId, seller.id);
  });

  it("logs the name of the sender failure, never its message (27.8)", async () => {
    const { sender, submit, logger } = setup();
    sender.send.mockRejectedValue(new RangeError("synthetic private detail"));

    await rejection(submit());
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ orderId, error: "RangeError" }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(
      "synthetic private detail",
    );
  });

  it("still answers 503 when SEND_ERROR cannot be stored (27.7)", async () => {
    const { repository, sender, submit, logger } = setup();
    sender.send.mockRejectedValue(new Error("synthetic sender failure"));
    vi.mocked(repository.markSendFailed).mockRejectedValue(
      new Error("synthetic storage failure"),
    );

    const error = await rejection(submit());
    expect(error.status).toBe(503);
    expect(sender.send).toHaveBeenCalledOnce();
    // 27.8: the order stays SENDING, and the log says so.
    expect(logger.error).toHaveBeenCalledTimes(2);
  });
  const problemType = (name: string) =>
    `https://node-boilerplate.dev/problems/${name}`;
  const beingSent = {
    status: 409,
    type: problemType("order-being-sent"),
    message: "Este pedido já está sendo enviado.",
  };
  const stuckSince = (ms: number) => ({
    ...draft,
    status: "SENDING" as const,
    updatedAt: new Date(now().getTime() - ms),
  });
  const listedInErp = {
    numero: 70_002,
    status: "RECEBIDO",
    cliente: "C0007",
    itens: [
      { produto: productCode, quantidade: 1, precoUnitarioCentavos: 1_890 },
    ],
    valorTotalCentavos: 1_890,
    referenciaPortal: orderId,
  };
  // D65: a retry from SEND_ERROR waits 30 seconds after the failure.
  const failedSince = (ms: number) => ({
    ...draft,
    status: "SEND_ERROR" as const,
    updatedAt: new Date(now().getTime() - ms),
  });
  const failedOrder = failedSince(30_000);

  function setupDelivery() {
    const context = setup();
    const service = createOrdersService(
      context.repository,
      now,
      noOrderImports,
      {
        erp: context.erp,
        sender: context.sender,
        quoteSecret: "synthetic-test-secret-for-order-quotes",
        logger: context.logger,
      },
    );
    const deliveries = {
      submit: () => context.submit(),
      retry: () => service.retryOrder(orderId, seller),
    };
    return { ...context, service, deliveries };
  }

  describe.each(["submit", "retry"] as const)("outcome of a %s", (route) => {
    function arrange() {
      const context = setupDelivery();
      if (route === "retry") {
        context.repository.findOrder.mockResolvedValue(failedOrder);
      }
      return { ...context, deliver: context.deliveries[route] };
    }

    it("returns the ERP number", async () => {
      const { deliver } = arrange();

      await expect(deliver()).resolves.toEqual(sent);
    });

    it("answers a refusal with the Portuguese reason and the products", async () => {
      const { deliver, sender, repository } = arrange();
      sender.send.mockResolvedValue({
        kind: "refused",
        reason: "O ERP recusou o produto P00099.",
        productCodes: ["P00099"],
      });

      await expect(deliver()).rejects.toMatchObject({
        status: 422,
        type: problemType("order-refused-by-erp"),
        message: "O ERP recusou o produto P00099.",
        extensions: { productCodes: ["P00099"] },
      });
      expect(repository.markSendFailed).not.toHaveBeenCalled();
    });

    it("answers 503 for a failure the sender already stored", async () => {
      const { deliver, sender, repository } = arrange();
      sender.send.mockResolvedValue({ kind: "failed" });

      await expect(deliver()).rejects.toMatchObject({
        status: 503,
        type: problemType("order-send-failed"),
      });
      expect(repository.markSendFailed).not.toHaveBeenCalled();
    });

    it("stores SEND_ERROR when the sender throws", async () => {
      const { deliver, sender, repository } = arrange();
      sender.send.mockRejectedValue(new Error("synthetic sender failure"));

      await expect(deliver()).rejects.toMatchObject({
        status: 503,
        type: problemType("order-send-failed"),
      });
      expect(repository.markSendFailed).toHaveBeenCalledOnce();
    });
  });

  it.each(["submit", "retry"] as const)(
    "stores the failure of a thrown %s only over its own claim",
    async (route) => {
      let ticks = 0;
      // Every reading of the clock is one second later than the one before.
      const clock = () => new Date(now().getTime() + 1_000 * ticks++);
      const { repository, erp, sender, logger } = setup(clock);
      if (route === "retry") {
        repository.findOrder.mockResolvedValue(failedOrder);
      }
      sender.send.mockRejectedValue(new Error("synthetic sender failure"));
      const service = createOrdersService(repository, clock, noOrderImports, {
        erp,
        sender,
        quoteSecret: "synthetic-test-secret-for-order-quotes",
        logger,
      });

      await rejection(
        route === "submit"
          ? service.submitOrder(orderId, seller, {})
          : service.retryOrder(orderId, seller),
      );

      const claimedAt =
        route === "submit"
          ? vi.mocked(repository.commitSubmission).mock.calls[0]?.[0].changedAt
          : vi.mocked(repository.claimForSending).mock.calls[0]?.[0].changedAt;
      expect(claimedAt).toBeInstanceOf(Date);
      expect(repository.markSendFailed).toHaveBeenCalledExactlyOnceWith({
        orderId,
        claimedAt,
        changedByUserId: seller.id,
        changedAt: expect.any(Date),
      });
      expect(
        vi.mocked(repository.markSendFailed).mock.calls[0]?.[0].changedAt,
      ).not.toEqual(claimedAt);
    },
  );

  it("says that an order in SENDING is being sent", async () => {
    const { repository, submit, erp } = setupDelivery();
    repository.findOrder.mockResolvedValue(stuckSince(600_000));

    await expect(submit()).rejects.toMatchObject(beingSent);
    expect(erp.getCustomer).not.toHaveBeenCalled();
  });

  it("says the same to the loser of the commit race", async () => {
    const { repository, submit, sender } = setupDelivery();
    repository.commitSubmission.mockResolvedValue("being_sent");

    await expect(submit()).rejects.toMatchObject(beingSent);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it.each([
    ["a failed order", failedOrder],
    ["a delivery stuck for more than 2 minutes", stuckSince(120_001)],
  ])(
    "retries %s after reading the customer from the ERP again",
    async (_case, order) => {
      const { repository, erp, sender, deliveries } = setupDelivery();
      repository.findOrder.mockResolvedValue(order);

      await expect(deliveries.retry()).resolves.toEqual(sent);

      // D68: the customer is checked again; prices and the limit are not.
      const deadline = { deadlineMs: now().getTime() + 15_000 };
      expect(erp.getCustomer).toHaveBeenCalledExactlyOnceWith(
        "C0007",
        deadline,
      );
      expect(erp.listCustomerReceivables).toHaveBeenCalledExactlyOnceWith(
        "C0007",
        deadline,
      );
      expect(repository.claimForSending).toHaveBeenCalledExactlyOnceWith({
        orderId,
        changedByUserId: seller.id,
        changedAt: now(),
      });
      // The search before the customer check is handed to the sender, so
      // the ERP orders are read once.
      // 35.1: from the first entry into SENDING, less 10 minutes.
      expect(repository.readFirstSendingAt).toHaveBeenCalledExactlyOnceWith(
        orderId,
      );
      expect(erp.findOrdersByReference).toHaveBeenCalledExactlyOnceWith(
        orderId,
        { deadlineMs: now().getTime() + 15_000, notBefore: searchAnchor },
      );
      expect(sender.send).toHaveBeenCalledExactlyOnceWith(orderId, seller.id, {
        kind: "listed",
        orders: [],
      });
      expect(repository.findProducts).not.toHaveBeenCalled();
      expect(repository.commitSubmission).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "the ERP holds the order",
      (erp: ReturnType<typeof setupDelivery>["erp"]) => {
        erp.findOrdersByReference.mockResolvedValue({
          orders: [listedInErp],
          pages: 1,
        });
      },
      { kind: "listed", orders: [listedInErp] },
    ],
    [
      "the ERP orders cannot be searched",
      (erp: ReturnType<typeof setupDelivery>["erp"]) => {
        erp.findOrdersByReference.mockRejectedValue(
          new ErpRequestError("synthetic", {
            kind: "timeout",
            status: undefined,
            retryAfterMs: undefined,
          }),
        );
      },
      { kind: "failed" },
    ],
  ])(
    "does not check the customer again when %s",
    async (_case, arrange, searched) => {
      const { repository, erp, sender, deliveries } = setupDelivery();
      repository.findOrder.mockResolvedValue(failedOrder);
      erp.getCustomer.mockResolvedValue({
        ...liveCustomer,
        status: "BLOQUEADO",
      });
      arrange(erp);

      await expect(deliveries.retry()).resolves.toEqual(sent);

      expect(erp.getCustomer).not.toHaveBeenCalled();
      expect(erp.listCustomerReceivables).not.toHaveBeenCalled();
      expect(repository.claimForSending).toHaveBeenCalledOnce();
      expect(sender.send).toHaveBeenCalledExactlyOnceWith(
        orderId,
        seller.id,
        searched,
      );
    },
  );

  // 35.1, rule 3: without an entry into SENDING, every page is read.
  it("searches every ERP page when the history has no entry into SENDING", async () => {
    const { repository, erp, deliveries } = setupDelivery();
    repository.findOrder.mockResolvedValue(failedOrder);
    vi.mocked(repository.readFirstSendingAt).mockResolvedValue(null);

    await expect(deliveries.retry()).resolves.toEqual(sent);

    expect(erp.findOrdersByReference).toHaveBeenCalledExactlyOnceWith(orderId, {
      deadlineMs: now().getTime() + 15_000,
    });
  });

  describe("customer checked again on a retry (D68)", () => {
    const overdue = {
      ...title,
      vencimento: "2026-11-28",
      pagamento: null,
      status: "VENCIDO" as const,
    };

    it.each([
      [
        "blocked",
        { ...liveCustomer, status: "BLOQUEADO" as const },
        [],
        ["CUSTOMER_BLOCKED"],
      ],
      [
        "inactive",
        { ...liveCustomer, status: "INATIVO" as const },
        [],
        ["CUSTOMER_INACTIVE"],
      ],
      ["overdue", liveCustomer, [overdue], ["OVERDUE_RECEIVABLES"]],
    ])(
      "keeps SEND_ERROR for a customer the ERP now has as %s",
      async (_case, live, titles, reasons) => {
        const { repository, erp, sender, deliveries } = setupDelivery();
        repository.findOrder.mockResolvedValue(failedOrder);
        erp.getCustomer.mockResolvedValue(live);
        erp.listCustomerReceivables.mockResolvedValue(titles);

        await expect(deliveries.retry()).rejects.toMatchObject({
          status: 409,
          type: problemType("customer-not-eligible"),
          extensions: { reasons },
        });
        expect(repository.claimForSending).not.toHaveBeenCalled();
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it("keeps SEND_ERROR for a customer the ERP no longer has", async () => {
      const { repository, erp, sender, deliveries } = setupDelivery();
      repository.findOrder.mockResolvedValue(failedOrder);
      erp.getCustomer.mockRejectedValue(
        new ErpRequestError("synthetic", {
          kind: "not_found",
          status: 404,
          retryAfterMs: undefined,
        }),
      );

      await expect(deliveries.retry()).rejects.toMatchObject({
        status: 409,
        type: problemType("customer-not-eligible"),
        extensions: { reasons: ["CUSTOMER_NOT_FOUND"] },
      });
      expect(erp.listCustomerReceivables).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("refuses a retry when the ERP moved the customer to another seller", async () => {
      const { repository, erp, sender, deliveries } = setupDelivery();
      repository.findOrder.mockResolvedValue(failedOrder);
      erp.getCustomer.mockResolvedValue({
        ...liveCustomer,
        vendedor: "Juliana Freitas",
      });

      await expect(deliveries.retry()).rejects.toMatchObject({ status: 403 });
      expect(repository.claimForSending).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
    });

    it("answers 503 without a type and keeps SEND_ERROR when the ERP cannot be read", async () => {
      const { repository, erp, sender, deliveries, logger } = setupDelivery();
      repository.findOrder.mockResolvedValue(failedOrder);
      erp.listCustomerReceivables.mockRejectedValue(
        new ErpRequestError("synthetic", {
          kind: "unavailable",
          status: 503,
          retryAfterMs: undefined,
        }),
      );

      const error = await rejection(deliveries.retry());

      expect(error).toMatchObject({ status: 503 });
      expect(error.type).toBe("about:blank");
      expect(repository.claimForSending).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          code: "ORDER_SUBMIT_ERP_FAILED",
          orderId,
          read: "receivables",
        }),
        expect.any(String),
      );
    });
  });

  // 35.3: the same type, a detail of its own and how long to wait.
  it.each([
    [0, "30"],
    [10_000, "20"],
    [29_999, "1"],
  ])(
    "asks to wait after a failure of %i ms ago, without reading the ERP",
    async (ms, seconds) => {
      const { repository, erp, sender, deliveries } = setupDelivery();
      repository.findOrder.mockResolvedValue(failedSince(ms));

      await expect(deliveries.retry()).rejects.toMatchObject({
        status: 409,
        type: problemType("order-being-sent"),
        message: "Aguarde alguns segundos para tentar de novo.",
        headers: { "Retry-After": seconds },
      });
      expect(repository.claimForSending).not.toHaveBeenCalled();
      expect(erp.getCustomer).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it("does not take over a delivery of 2 minutes or less", async () => {
    const { repository, sender, deliveries } = setupDelivery();
    repository.findOrder.mockResolvedValue(stuckSince(120_000));

    await expect(deliveries.retry()).rejects.toMatchObject({
      ...beingSent,
      headers: {},
    });
    expect(repository.claimForSending).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it.each([
    "DRAFT",
    "SENT",
    "APPROVED",
    "CREDIT_BLOCKED",
    "AWAITING_FINANCE",
    "REJECTED",
  ] as const)("does not retry a %s order", async (status) => {
    const { repository, sender, deliveries } = setupDelivery();
    repository.findOrder.mockResolvedValue({ ...draft, status });

    await expect(deliveries.retry()).rejects.toMatchObject({
      status: 409,
      type: problemType("order-not-retryable"),
      message:
        "Only an order in SEND_ERROR, or stuck in SENDING, can be sent again.",
    });
    expect(repository.claimForSending).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("does not send when another retry claimed the order", async () => {
    const { repository, sender, deliveries } = setupDelivery();
    repository.findOrder.mockResolvedValue(failedOrder);
    vi.mocked(repository.claimForSending).mockResolvedValue(false);

    await expect(deliveries.retry()).rejects.toMatchObject(beingSent);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it.each([
    [
      "another seller's order",
      { ...failedOrder, createdByUserId: "another" },
      false,
      404,
    ],
    [
      "an order the seller reads but did not create",
      { ...failedOrder, createdByUserId: "another" },
      true,
      403,
    ],
    ["an unknown order", null, true, 404],
  ])("refuses a retry of %s", async (_case, order, inPortfolio, status) => {
    const { repository, deliveries } = setupDelivery();
    repository.findOrder.mockResolvedValue(order);
    if (!inPortfolio)
      vi.mocked(repository.findCustomer).mockResolvedValue(null);

    await expect(deliveries.retry()).rejects.toMatchObject({ status });
    expect(repository.claimForSending).not.toHaveBeenCalled();
  });

  it("does not claim a retry without a configured delivery", async () => {
    const { repository } = setupDelivery();
    repository.findOrder.mockResolvedValue(failedOrder);

    await expect(
      createOrdersService(repository, now, noOrderImports).retryOrder(
        orderId,
        seller,
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(repository.claimForSending).not.toHaveBeenCalled();
  });

  describe("return to draft", () => {
    it("does not look up the ERP before the failure wait window expires", async () => {
      const { service, repository, erp } = setupDelivery();
      repository.findOrder.mockResolvedValue(failedSince(29_999));

      await expect(
        service.returnToDraft(orderId, seller),
      ).rejects.toMatchObject({
        status: 409,
        type: problemType("order-being-sent"),
      });
      expect(erp.findOrdersByReference).not.toHaveBeenCalled();
      expect(repository.returnToDraft).not.toHaveBeenCalled();
    });

    it.each([
      [true, 403],
      [false, 404],
    ] as const)(
      "answers a rejected order of another creator, customer in portfolio %s, with %s",
      async (inPortfolio, status) => {
        const repository = fakeRepository({
          findOrder: vi.fn(() =>
            Promise.resolve(
              storedOrder({
                status: "REJECTED",
                createdByUserId: "other-seller",
              }),
            ),
          ),
          ...(inPortfolio
            ? {}
            : { findCustomer: vi.fn(() => Promise.resolve(null)) }),
        });

        await expect(
          createOrdersService(repository, now, noOrderImports).returnToDraft(
            orderId,
            seller,
          ),
        ).rejects.toMatchObject({ status });
        expect(repository.returnToDraft).not.toHaveBeenCalled();
      },
    );

    it("answers 403 to the creator whose portfolio lost the customer", async () => {
      const repository = fakeRepository({
        findOrder: vi.fn(() =>
          Promise.resolve(storedOrder({ status: "REJECTED" })),
        ),
        findCustomer: vi.fn(() => Promise.resolve(null)),
      });

      await expect(
        createOrdersService(repository, now, noOrderImports).returnToDraft(
          orderId,
          seller,
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(repository.returnToDraft).not.toHaveBeenCalled();
    });

    it("rejects a second return when the order is already a draft", async () => {
      const repository = fakeRepository();
      await expect(
        createOrdersService(repository, now, noOrderImports).returnToDraft(
          orderId,
          seller,
        ),
      ).rejects.toMatchObject({
        status: 409,
        type: problemType("order-not-returnable"),
      });
      expect(repository.returnToDraft).not.toHaveBeenCalled();
    });
  });
  describe("approval", () => {
    const waiting = storedOrder({ ...draft, status: "AWAITING_FINANCE" });
    const finance = { id: "user-finance", role: "FINANCE" } as const;

    function arrange() {
      const context = setupDelivery();
      context.repository.findOrder.mockResolvedValue(waiting);
      return {
        ...context,
        approve: () =>
          context.service.approveOrder(orderId, finance, "Diretoria"),
      };
    }

    it("returns only the credit figures when the repository refuses an approval at the ceiling", async () => {
      const { approve, repository, sender } = arrange();
      const figures = {
        creditLimitCents: 100,
        totalCents: 121,
        exceedsCents: 21,
        exceedsBasisPoints: 2100,
      };
      vi.mocked(repository.approveWaiting).mockResolvedValue({
        kind: "over_ceiling",
        ...figures,
      });
      await expect(approve()).rejects.toMatchObject({
        status: 409,
        type: problemType("order-over-approval-ceiling"),
        extensions: figures,
      });
      expect(sender.send).not.toHaveBeenCalled();
    });
    it("claims the order and hands it to the sender as the approver", async () => {
      const { approve, repository, sender } = arrange();

      await expect(approve()).resolves.toEqual(sent);

      expect(repository.approveWaiting).toHaveBeenCalledExactlyOnceWith({
        orderId,
        creatorId: "user-patricia",
        sellerCode: "Patrícia Lins",
        changedByUserId: "user-finance",
        changedAt: now(),
        authorizedBy: "Diretoria",
        expectedFinanceRevision: null,
        erpOrderNumbers: [],
        decide: expect.any(Function),
      });
      expect(sender.send).toHaveBeenCalledExactlyOnceWith(
        orderId,
        "user-finance",
      );
    });

    it.each([
      { found: "SENDING", type: "order-being-sent" },
      { found: "REJECTED", type: "order-not-awaiting-finance" },
    ] as const)(
      "sends nothing after losing the claim to $found",
      async ({ found, type }) => {
        const { approve, repository, sender } = arrange();
        repository.findOrder
          .mockResolvedValueOnce(waiting)
          .mockResolvedValue({ ...waiting, status: found });
        vi.mocked(repository.approveWaiting).mockResolvedValue("lost");

        await expect(approve()).rejects.toMatchObject({
          status: 409,
          type: problemType(type),
        });
        expect(sender.send).not.toHaveBeenCalled();
      },
    );

    it("sends nothing when the customer moved before the commit", async () => {
      const { approve, repository, sender } = arrange();
      vi.mocked(repository.approveWaiting).mockResolvedValue("transferred");

      await expect(approve()).rejects.toMatchObject({
        status: 409,
        type: problemType("customer-not-eligible"),
        extensions: { reasons: ["CUSTOMER_TRANSFERRED"] },
      });
      expect(sender.send).not.toHaveBeenCalled();
    });
  });
});

describe("orders service createDraft", () => {
  it("creates an empty draft for an eligible customer of the portfolio", async () => {
    // The credit shown comes from the same reading as the detail: titles
    // since the receivables coverage and orders in transit.
    const repository = fakeRepository({
      readOrderCredit: vi.fn(() =>
        Promise.resolve({
          creditLimitCents: 2_000_000,
          unpaidReceivables: [
            { number: 1, amountCents: 300_000, dueOn: "2026-12-20" },
          ],
          inTransitCents: 200_000,
        }),
      ),
    });

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).createDraft(seller, "C0007");

    expect(order).toEqual({
      id: "order-1",
      status: "DRAFT",
      customer: { code: "C0007", companyName: "Construtora Maracatu" },
      items: [],
      totalCents: 0,
      credit: { availableCents: 1_500_000, exceedsCents: 0 },
    });
    expect(repository.findCustomer).toHaveBeenCalledWith(
      "C0007",
      "Patrícia Lins",
    );
    expect(repository.createDraft).toHaveBeenCalledWith({
      customerCode: "C0007",
      createdByUserId: "user-patricia",
      sellerCode: "Patrícia Lins",
      createdAt: now(),
    });
    expect(repository.readOrderCredit).toHaveBeenCalledWith(
      "order-1",
      "C0007",
      "synced-receivables",
    );
  });

  it("refuses a seller without a seller code, even for an unknown customer", async () => {
    const repository = fakeRepository({
      findSellerCode: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(
      createOrdersService(repository, now, noOrderImports).createDraft(
        seller,
        "C9999",
      ),
    );

    expect(problem.status).toBe(403);
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "refuses a %s without reading anything",
    async (role) => {
      const repository = fakeRepository();

      const problem = await rejection(
        createOrdersService(repository, now, noOrderImports).createDraft(
          { id: "user-x", role },
          "C0007",
        ),
      );

      expect(problem.status).toBe(403);
      expect(repository.findSellerCode).not.toHaveBeenCalled();
      expect(repository.createDraft).not.toHaveBeenCalled();
    },
  );

  it("answers a customer outside the portfolio like an unknown one", async () => {
    const repository = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(
      createOrdersService(repository, now, noOrderImports).createDraft(
        seller,
        "C0008",
      ),
    );

    expect(problem.status).toBe(404);
    expect(problem.message).toBe("Customer was not found.");
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "overdue receivables, with credit left",
      status: "ATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES"],
    },
    {
      name: "a blocked customer",
      status: "BLOQUEADO",
      overdue: false,
      reasons: ["CUSTOMER_BLOCKED"],
    },
    {
      name: "an inactive customer",
      status: "INATIVO",
      overdue: false,
      reasons: ["CUSTOMER_INACTIVE"],
    },
    {
      name: "a blocked and overdue customer",
      status: "BLOQUEADO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"],
    },
  ] as const)(
    "answers 409 customer-not-eligible with the reasons for $name",
    async ({ status, overdue, reasons }) => {
      const repository = fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(customer({ status }))),
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve(
            overdue
              ? [{ number: 3, amountCents: 100, dueOn: "2026-11-17" }]
              : [],
          ),
        ),
      });

      const problem = await rejection(
        createOrdersService(repository, now, noOrderImports).createDraft(
          seller,
          "C0007",
        ),
      );

      expect(problem.status).toBe(409);
      expect(problem.type).toBe(
        "https://node-boilerplate.dev/problems/customer-not-eligible",
      );
      expect(problem.extensions).toEqual({ reasons });
      expect(repository.createDraft).not.toHaveBeenCalled();
    },
  );

  it("keeps a negative available credit and counts it in exceedsCents", async () => {
    // exceedsCents = max(0, total - available); a new draft has total 0.
    const repository = fakeRepository({
      readOrderCredit: vi.fn(() =>
        Promise.resolve({
          creditLimitCents: 100,
          unpaidReceivables: [
            { number: 1, amountCents: 150, dueOn: "2026-12-30" },
          ],
          inTransitCents: 0,
        }),
      ),
    });

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).createDraft(seller, "C0007");

    expect(order.credit).toEqual({ availableCents: -50, exceedsCents: 50 });
  });
});

describe("orders service getOrder", () => {
  const item = (
    productCode: string,
    quantity: number,
    unitPriceCents: number,
  ) => ({
    productCode,
    description: `Produto ${productCode}`,
    unit: "UN",
    quantity,
    unitPriceCents,
    needsReview: false,
  });

  const reading = (
    order: Partial<StoredOrderDetail> = {},
    overrides: Partial<OrdersRepository> = {},
  ) =>
    fakeRepository({
      findVisibleOrder: vi.fn(() => Promise.resolve(visibleOrder(order))),
      ...overrides,
    });

  const withReceivable = (
    amountCents: number,
    dueOn = "2026-12-20",
    creditLimitCents = 2_000_000,
  ) => ({
    readOrderCredit: vi.fn(() =>
      Promise.resolve({
        creditLimitCents,
        unpaidReceivables: [{ number: 1, amountCents, dueOn }],
        inTransitCents: 0,
      }),
    ),
  });

  it("returns the order with items by product code, subtotals and history", async () => {
    const repository = reading({
      totalCents: 108_000,
      items: [item("P00031", 3, 4500), item("P00012", 50, 1890)],
      history: [
        {
          fromStatus: null,
          toStatus: "DRAFT",
          changedBy: { role: "SELLER", sellerCode: "Patrícia Lins" },
          changedAt: new Date("2026-11-27T13:00:00Z"),
          note: null,
        },
        {
          fromStatus: "DRAFT",
          toStatus: "AWAITING_FINANCE",
          changedBy: { role: "FINANCE", sellerCode: null },
          changedAt: new Date("2026-11-28T13:00:00Z"),
          note: "Em análise",
        },
      ],
    });

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(order).toEqual({
      id: "order-1",
      status: "DRAFT",
      customer: { code: "C0007", companyName: "Construtora Maracatu" },
      items: [
        { ...item("P00012", 50, 1890), subtotalCents: 94_500 },
        { ...item("P00031", 3, 4500), subtotalCents: 13_500 },
      ],
      totalCents: 108_000,
      erpOrderNumber: null,
      credit: { availableCents: 2_000_000, exceedsCents: 0, source: "synced" },
      history: [
        {
          fromStatus: null,
          toStatus: "DRAFT",
          changedBy: { name: "Patrícia Lins", role: "SELLER" },
          changedAt: "2026-11-27T13:00:00.000Z",
          note: null,
        },
        {
          fromStatus: "DRAFT",
          toStatus: "AWAITING_FINANCE",
          changedBy: { name: null, role: "FINANCE" },
          changedAt: "2026-11-28T13:00:00.000Z",
          note: "Em análise",
        },
      ],
      isOwner: true,
      canReturnToDraft: false,
      submissionEnabled: false,
    });
    expect(repository.findVisibleOrder).toHaveBeenCalledWith("order-1", {
      userId: "user-patricia",
      sellerCode: "Patrícia Lins",
    });
  });

  it("returns the ERP number of a sent order (8.2)", async () => {
    const repository = reading({ status: "SENT", erpOrderNumber: 70_001 });

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(order).toMatchObject({ status: "SENT", erpOrderNumber: 70_001 });
  });

  it.each(["MANAGER", "FINANCE"] as const)(
    "reads any order with its credit position for a %s",
    async (role) => {
      const repository = reading(
        { totalCents: 1_500_001 },
        withReceivable(500_000),
      );

      const order = await createOrdersService(
        repository,
        now,
        noOrderImports,
      ).getOrder({ id: "user-x", role }, "order-1");

      expect(order.credit).toEqual({
        availableCents: 1_500_000,
        exceedsCents: 1,
        source: "synced",
      });
      expect(repository.findVisibleOrder).toHaveBeenCalledWith("order-1", null);
      expect(repository.findSellerCode).not.toHaveBeenCalled();
    },
  );

  it.each([
    { total: 1_500_000, exceeds: 0 },
    { total: 1_500_001, exceeds: 1 },
    { total: 0, exceeds: 0 },
  ])(
    "gives exceedsCents $exceeds for a total of $total with 1,500,000 available",
    async ({ total, exceeds }) => {
      const repository = reading(
        { totalCents: total },
        withReceivable(500_000),
      );

      const order = await createOrdersService(
        repository,
        now,
        noOrderImports,
      ).getOrder(seller, "order-1");

      expect(order.credit).toEqual({
        availableCents: 1_500_000,
        exceedsCents: exceeds,
        source: "synced",
      });
    },
  );

  it("counts a negative available credit in exceedsCents", async () => {
    const repository = reading(
      {
        totalCents: 1000,
        customer: customer({ creditLimitCents: 100_000 }),
      },
      withReceivable(600_000, "2026-11-17", 100_000),
    );

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(order.credit).toEqual({
      availableCents: -500_000,
      exceedsCents: 501_000,
      source: "synced",
    });
  });

  it("still returns the order of a blocked customer with an overdue receivable", async () => {
    const repository = reading(
      { customer: customer({ status: "BLOQUEADO" }) },
      withReceivable(100, "2026-11-17"),
    );

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(order.status).toBe("DRAFT");
  });

  it("gives a seller no credit, and reads no receivable, outside the own portfolio", async () => {
    const repository = reading({
      customer: customer({ sellerCode: "Juliana Freitas" }),
    });

    const order = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(order.credit).toBeNull();
    expect(repository.readOrderCredit).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a SENT order", order: { status: "SENT" } },
    { name: "an order in SEND_ERROR", order: { status: "SEND_ERROR" } },
    {
      name: "a draft of a blocked customer",
      order: { customer: customer({ status: "BLOQUEADO" }) },
    },
  ] as const)("says that the seller owns $name", async ({ order }) => {
    const detail = await createOrdersService(
      reading(order),
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(detail.isOwner).toBe(true);
  });

  it.each([
    {
      name: "the creator now reading as a MANAGER",
      session: { id: "user-patricia", role: "MANAGER" },
      order: {},
    },
    {
      name: "a seller reading a colleague's order",
      session: seller,
      order: { createdByUserId: "user-juliana" },
    },
    {
      name: "the creator whose portfolio lost the customer",
      session: seller,
      order: { customer: customer({ sellerCode: "Juliana Freitas" }) },
    },
  ] as const)("denies ownership to $name", async ({ session, order }) => {
    const detail = await createOrdersService(
      reading(order),
      now,
      noOrderImports,
    ).getOrder(session, "order-1");

    expect(detail.isOwner).toBe(false);
  });

  it("says that submission is off without the order delivery", async () => {
    const detail = await createOrdersService(
      reading(),
      now,
      noOrderImports,
    ).getOrder(seller, "order-1");

    expect(detail.submissionEnabled).toBe(false);
  });

  it.each([
    { name: "the owner", session: seller, order: {} },
    {
      name: "a seller reading a colleague's order",
      session: seller,
      order: { createdByUserId: "user-juliana" },
    },
    {
      name: "a MANAGER",
      session: { id: "user-marcos", role: "MANAGER" },
      order: {},
    },
    {
      name: "FINANCE",
      session: { id: "user-fernanda", role: "FINANCE" },
      order: {},
    },
  ] as const)(
    "says that submission is on with the order delivery, for $name, without calling the ERP",
    async ({ session, order }) => {
      const erp = {
        getCustomer: vi.fn<OrderSubmissionDependencies["erp"]["getCustomer"]>(),
        listCustomerReceivables:
          vi.fn<
            OrderSubmissionDependencies["erp"]["listCustomerReceivables"]
          >(),
        findOrdersByReference:
          vi.fn<OrderSubmissionDependencies["erp"]["findOrdersByReference"]>(),
      };
      const sender = {
        send: vi.fn<OrderSubmissionDependencies["sender"]["send"]>(),
      };
      const service = createOrdersService(
        reading({ ...order, status: "SENT" }),
        now,
        noOrderImports,
        {
          erp,
          sender,
          quoteSecret: "synthetic-test-secret-for-order-quotes",
          logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        },
      );

      const detail = await service.getOrder(session, "order-1");

      expect(detail.submissionEnabled).toBe(true);
      expect(erp.getCustomer).not.toHaveBeenCalled();
      expect(erp.listCustomerReceivables).not.toHaveBeenCalled();
      expect(erp.findOrdersByReference).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it("answers 404 for an order that is not visible, without reading receivables", async () => {
    const repository = fakeRepository({
      findVisibleOrder: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(
      createOrdersService(repository, now, noOrderImports).getOrder(
        seller,
        "order-1",
      ),
    );

    expect(problem.status).toBe(404);
    expect(problem.message).toBe("Order was not found.");
    expect(repository.readOrderCredit).not.toHaveBeenCalled();
  });

  it.each([null, "", "  "])(
    "refuses an ADMIN and a seller with seller code %j before reading orders",
    async (sellerCode) => {
      const repository = fakeRepository({
        findSellerCode: vi.fn(() => Promise.resolve(sellerCode)),
      });
      const service = createOrdersService(repository, now, noOrderImports);

      for (const session of [
        { id: "user-x", role: "ADMIN" } as const,
        seller,
      ]) {
        const problem = await rejection(service.getOrder(session, "order-1"));
        expect(problem.status).toBe(403);
      }
      expect(repository.findVisibleOrder).not.toHaveBeenCalled();
      expect(repository.findOrder).not.toHaveBeenCalled();
    },
  );
});

describe("orders service replaceItems", () => {
  const replace = (
    repository: OrdersRepository,
    items: { productCode: string; quantity: number }[],
  ) =>
    createOrdersService(repository, now, noOrderImports).replaceItems(
      seller,
      "order-1",
      items,
    );

  it("sums duplicates, prices from the table and stores the total", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("P00012", { listPriceCents: 1890 }),
          product("P00031", { listPriceCents: 4500 }),
        ]),
      ),
    });

    const order = await replace(repository, [
      { productCode: "P00012", quantity: 40 },
      { productCode: "P00012", quantity: 10 },
      { productCode: "P00031", quantity: 3 },
    ]);

    expect(order.items).toEqual([
      {
        productCode: "P00012",
        description: "Produto P00012",
        unit: "UN",
        quantity: 50,
        unitPriceCents: 1890,
        subtotalCents: 94_500,
        needsReview: false,
      },
      {
        productCode: "P00031",
        description: "Produto P00031",
        unit: "UN",
        quantity: 3,
        unitPriceCents: 4500,
        subtotalCents: 13_500,
        needsReview: false,
      },
    ]);
    expect(order.totalCents).toBe(108_000);
    expect(order.status).toBe("DRAFT");
    expect(repository.findProducts).toHaveBeenCalledWith(["P00012", "P00031"]);
    expect(repository.replaceItems).toHaveBeenCalledWith({
      orderId: "order-1",
      items: [
        {
          productCode: "P00012",
          quantity: 50,
          unitPriceCents: 1890,
          needsReview: false,
        },
        {
          productCode: "P00031",
          quantity: 3,
          unitPriceCents: 4500,
          needsReview: false,
        },
      ],
      totalCents: 108_000,
      changedAt: now(),
    });
  });

  it("flags metre units for review without converting the quantity", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("A", { unit: "M" }),
          product("B", { unit: "MT" }),
          product("C", { unit: "m " }),
          product("D", { unit: "UN" }),
          product("E", { unit: "RL" }),
        ]),
      ),
    });

    const order = await replace(
      repository,
      ["A", "B", "C", "D", "E"].map((productCode) => ({
        productCode,
        quantity: 300,
      })),
    );

    expect(order.items.map((item) => item.needsReview)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(order.items.every((item) => item.quantity === 300)).toBe(true);
    expect(order.totalCents).toBe(5 * 300 * 1890);
  });

  it("empties the draft with an empty list", async () => {
    const repository = fakeRepository();

    const order = await replace(repository, []);

    expect(order.items).toEqual([]);
    expect(order.totalCents).toBe(0);
    expect(repository.replaceItems).toHaveBeenCalledWith(
      expect.objectContaining({ items: [], totalCents: 0 }),
    );
  });

  it("accepts quantities 1 and 9,999 and 50 distinct lines", async () => {
    const repository = fakeRepository();
    const fifty = Array.from({ length: 50 }, (_, index) => ({
      productCode: `P${String(index).padStart(2, "0")}`,
      quantity: 1,
    }));

    await expect(
      replace(repository, [{ productCode: "A", quantity: 9999 }]),
    ).resolves.toMatchObject({ totalCents: 9999 * 1890 });
    await expect(
      replace(repository, [{ productCode: "A", quantity: 1 }]),
    ).resolves.toMatchObject({ totalCents: 1890 });
    await expect(replace(repository, fifty)).resolves.toMatchObject({
      totalCents: 50 * 1890,
    });
  });

  it("refuses with 422 a summed quantity above 9,999", async () => {
    const repository = fakeRepository();

    const problem = await rejection(
      replace(repository, [
        { productCode: "A", quantity: 6000 },
        { productCode: "A", quantity: 6000 },
      ]),
    );

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("refuses with 422 more than 50 lines", async () => {
    const repository = fakeRepository();
    const fiftyOne = Array.from({ length: 51 }, (_, index) => ({
      productCode: `P${String(index).padStart(2, "0")}`,
      quantity: 1,
    }));

    const problem = await rejection(replace(repository, fiftyOne));

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "an inactive product",
      found: [product("A", { active: false })],
    },
    { name: "an unknown product", found: [] },
    {
      name: "an inactive product mixed with a valid one",
      found: [product("A"), product("B", { active: false })],
    },
  ])("refuses with 422 $name", async ({ found }) => {
    const repository = fakeRepository({
      findProducts: vi.fn(() => Promise.resolve(found)),
    });

    const problem = await rejection(
      replace(repository, [
        { productCode: "A", quantity: 1 },
        { productCode: "B", quantity: 1 },
      ]),
    );

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("refuses with 422 a total that does not fit in 2,147,483,647 cents", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([product("A", { listPriceCents: 300_000 })]),
      ),
    });

    const problem = await rejection(
      replace(repository, [{ productCode: "A", quantity: 9999 }]),
    );

    expect(problem.status).toBe(422);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });
});

describe("orders service replaceItems guards", () => {
  const body = [{ productCode: "A", quantity: 1 }];
  const replace = (repository: OrdersRepository) =>
    createOrdersService(repository, now, noOrderImports).replaceItems(
      seller,
      "order-1",
      body,
    );

  it.each([
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "AWAITING_FINANCE",
    "APPROVED",
    "REJECTED",
  ] as const)(
    "answers 409 order-not-draft for an order in %s, even when the customer is overdue",
    async (status) => {
      const repository = fakeRepository({
        findOrder: vi.fn(() => Promise.resolve(storedOrder({ status }))),
        findCustomer: vi.fn(() =>
          Promise.resolve(customer({ status: "BLOQUEADO" })),
        ),
      });

      const problem = await rejection(replace(repository));

      expect(problem.status).toBe(409);
      expect(problem.type).toBe(
        "https://node-boilerplate.dev/problems/order-not-draft",
      );
      expect(repository.findProducts).not.toHaveBeenCalled();
      expect(repository.replaceItems).not.toHaveBeenCalled();
    },
  );

  it("answers 409 order-not-draft when the order left DRAFT while saving", async () => {
    const repository = fakeRepository({
      replaceItems: vi.fn(() => Promise.resolve(false)),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(409);
    expect(problem.type).toBe(
      "https://node-boilerplate.dev/problems/order-not-draft",
    );
  });

  it.each([
    {
      name: "overdue receivables",
      status: "ATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES"],
    },
    {
      name: "a blocked customer",
      status: "BLOQUEADO",
      overdue: false,
      reasons: ["CUSTOMER_BLOCKED"],
    },
    {
      name: "an inactive and overdue customer",
      status: "INATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_INACTIVE"],
    },
  ] as const)(
    "answers 409 customer-not-eligible with the reasons for $name",
    async ({ status, overdue, reasons }) => {
      const repository = fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(customer({ status }))),
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve(
            overdue
              ? [{ number: 3, amountCents: 100, dueOn: "2026-11-17" }]
              : [],
          ),
        ),
      });

      const problem = await rejection(replace(repository));

      expect(problem.status).toBe(409);
      expect(problem.type).toBe(
        "https://node-boilerplate.dev/problems/customer-not-eligible",
      );
      expect(problem.extensions).toEqual({ reasons });
      expect(repository.replaceItems).not.toHaveBeenCalled();
    },
  );

  it("answers 404 for an order of another seller and does not replace", async () => {
    const repository = fakeRepository({
      findOrder: vi.fn(() =>
        Promise.resolve(storedOrder({ createdByUserId: "user-juliana" })),
      ),
      findCustomer: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(404);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  // The seller reads the order through the customer, so a 404 would hide
  // nothing: only the creator writes it.
  it("answers 403 for an order the seller reads but did not create", async () => {
    const repository = fakeRepository({
      findOrder: vi.fn(() =>
        Promise.resolve(storedOrder({ createdByUserId: "user-juliana" })),
      ),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(403);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "FINANCE", "ADMIN"] as const)(
    "answers 403 for %s without reading anything",
    async (role) => {
      const repository = fakeRepository();

      const problem = await rejection(
        createOrdersService(repository, now, noOrderImports).replaceItems(
          { id: "user-x", role },
          "order-1",
          body,
        ),
      );

      expect(problem.status).toBe(403);
      expect(repository.findOrder).not.toHaveBeenCalled();
    },
  );

  it("answers 403 for a seller without a seller code and 404 for an unknown order", async () => {
    const noCode = fakeRepository({
      findSellerCode: vi.fn(() => Promise.resolve(null)),
    });
    const unknown = fakeRepository({
      findOrder: vi.fn(() => Promise.resolve(null)),
    });

    expect((await rejection(replace(noCode))).status).toBe(403);
    expect((await rejection(replace(unknown))).status).toBe(404);
    expect(noCode.replaceItems).not.toHaveBeenCalled();
    expect(unknown.replaceItems).not.toHaveBeenCalled();
  });

  it("answers 403 when the customer left the seller's portfolio", async () => {
    const repository = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(replace(repository));

    expect(problem.status).toBe(403);
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });
});

describe("orders service replaceItems refused product codes", () => {
  const replace = (
    repository: OrdersRepository,
    items: { productCode: string; quantity: number }[],
  ) =>
    createOrdersService(repository, now, noOrderImports).replaceItems(
      seller,
      "order-1",
      items,
    );

  const productType =
    "https://node-boilerplate.dev/problems/product-not-available";
  const quantityType =
    "https://node-boilerplate.dev/problems/quantity-too-large";

  it("names every inactive or unknown product, sorted, and not the valid ones", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("D", { active: false }),
          product("A"),
          product("B", { active: false }),
        ]),
      ),
    });

    const problem = await rejection(
      replace(
        repository,
        ["D", "C", "A", "B"].map((productCode) => ({
          productCode,
          quantity: 1,
        })),
      ),
    );

    expect(problem.status).toBe(422);
    expect(problem.type).toBe(productType);
    expect(problem.extensions).toEqual({ productCodes: ["B", "C", "D"] });
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("reports the refused products even after a line that overflows the total", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([
          product("A", { listPriceCents: 300_000 }),
          product("B", { active: false }),
        ]),
      ),
    });

    const problem = await rejection(
      replace(repository, [
        { productCode: "A", quantity: 9999 },
        { productCode: "B", quantity: 1 },
        { productCode: "C", quantity: 1 },
      ]),
    );

    expect(problem.type).toBe(productType);
    expect(problem.extensions).toEqual({ productCodes: ["B", "C"] });
  });

  it("names every product whose summed quantity is above 9,999, sorted", async () => {
    const repository = fakeRepository();

    const problem = await rejection(
      replace(repository, [
        { productCode: "B", quantity: 5000 },
        { productCode: "A", quantity: 6000 },
        { productCode: "B", quantity: 5000 },
        { productCode: "A", quantity: 6000 },
        { productCode: "C", quantity: 1 },
      ]),
    );

    expect(problem.status).toBe(422);
    expect(problem.type).toBe(quantityType);
    expect(problem.extensions).toEqual({ productCodes: ["A", "B"] });
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("gives no product codes for the 422 about more than 50 lines or the total", async () => {
    const fiftyOne = Array.from({ length: 51 }, (_, index) => ({
      productCode: `P${String(index).padStart(2, "0")}`,
      quantity: 1,
    }));
    const overflow = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([product("A", { listPriceCents: 300_000 })]),
      ),
    });

    const lines = await rejection(replace(fakeRepository(), fiftyOne));
    const total = await rejection(
      replace(overflow, [{ productCode: "A", quantity: 9999 }]),
    );

    expect(lines.status).toBe(422);
    expect(lines.extensions).toEqual({});
    expect(total.status).toBe(422);
    expect(total.extensions).toEqual({});
  });
});

describe("orders service listOrders", () => {
  it.each(["MANAGER", "FINANCE"] as const)(
    "asks for every order for a %s, with the filters and the page",
    async (role) => {
      const repository = fakeRepository();

      await createOrdersService(repository, now, noOrderImports).listOrders(
        { id: "user-x", role },
        { customer: "C0007", status: "SENT", seller: "Marcos Viana", page: 2 },
      );

      expect(repository.listOrders).toHaveBeenCalledTimes(1);
      expect(repository.listOrders).toHaveBeenCalledWith({
        scope: null,
        filters: {
          customer: "C0007",
          status: "SENT",
          seller: "Marcos Viana",
        },
        page: 2,
        pageSize: 20,
      });
      expect(repository.findSellerCode).not.toHaveBeenCalled();
    },
  );

  it("restricts a SELLER to the own creations and the code read now", async () => {
    const repository = fakeRepository();

    await createOrdersService(repository, now, noOrderImports).listOrders(
      seller,
      {
        status: "DRAFT",
        page: 1,
      },
    );

    expect(repository.listOrders).toHaveBeenCalledWith({
      scope: { userId: "user-patricia", sellerCode: "Patrícia Lins" },
      filters: { status: "DRAFT" },
      page: 1,
      pageSize: 20,
    });
  });

  it("answers the orders with the date in ISO 8601", async () => {
    const summary = {
      id: "order-1",
      customer: { code: "C0007", companyName: "Construtora Maracatu" },
      seller: "Patrícia Lins",
      totalCents: 94_500,
      status: "SENT" as const,
      erpOrderNumber: 70_001,
    };
    const repository = fakeRepository({
      listOrders: vi.fn(() =>
        Promise.resolve({
          orders: [{ ...summary, createdAt: new Date("2026-11-27T13:00:00Z") }],
          count: 1,
        }),
      ),
    });

    const result = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).listOrders(seller, { page: 1 });

    expect(result).toEqual({
      orders: [{ ...summary, createdAt: "2026-11-27T13:00:00.000Z" }],
      page: 1,
      totalPages: 1,
    });
  });

  it.each([
    [0, 0],
    [1, 1],
    [20, 1],
    [21, 2],
    [41, 3],
  ])("counts %i orders as %i pages", async (count, totalPages) => {
    const repository = fakeRepository({
      listOrders: vi.fn(() => Promise.resolve({ orders: [], count })),
    });

    const result = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).listOrders(seller, { page: 1 });

    expect(result.totalPages).toBe(totalPages);
  });

  it.each([null, "", "  "])(
    "refuses an ADMIN and a seller with seller code %j before reading orders",
    async (sellerCode) => {
      const repository = fakeRepository({
        findSellerCode: vi.fn(() => Promise.resolve(sellerCode)),
      });
      const service = createOrdersService(repository, now, noOrderImports);

      for (const session of [
        { id: "user-x", role: "ADMIN" } as const,
        seller,
      ]) {
        const problem = await rejection(
          service.listOrders(session, { page: 1 }),
        );
        expect(problem.status).toBe(403);
      }
      expect(repository.listOrders).not.toHaveBeenCalled();
    },
  );
});

describe("orders service drafts made from a document", () => {
  const step = vi.fn(() => Promise.resolve(true));
  const body = [{ productCode: "A", quantity: 2 }];

  it("creates a linked draft under the createDraft rules and passes the step", async () => {
    const repository = fakeRepository();

    const view = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).createLinkedDraft(seller, "C0007", step);

    expect(view).toMatchObject({ id: "order-1", status: "DRAFT", items: [] });
    expect(repository.createLinkedDraft).toHaveBeenCalledWith(
      {
        customerCode: "C0007",
        createdByUserId: "user-patricia",
        sellerCode: "Patrícia Lins",
        createdAt: now(),
      },
      step,
    );
    expect(repository.createDraft).not.toHaveBeenCalled();
  });

  it("answers null when the step refused the linked draft", async () => {
    const repository = fakeRepository({
      createLinkedDraft: vi.fn(() => Promise.resolve(null)),
    });

    await expect(
      createOrdersService(repository, now, noOrderImports).createLinkedDraft(
        seller,
        "C0007",
        step,
      ),
    ).resolves.toBeNull();
  });

  it("refuses a linked draft for a customer outside the portfolio before writing", async () => {
    const repository = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
    });

    const problem = await rejection(
      createOrdersService(repository, now, noOrderImports).createLinkedDraft(
        seller,
        "C0009",
        step,
      ),
    );

    expect(problem.status).toBe(404);
    expect(repository.createLinkedDraft).not.toHaveBeenCalled();
  });

  it("fills the draft at the ERP list price with the step in the same write", async () => {
    const repository = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([product("A", { listPriceCents: 1500 })]),
      ),
    });

    const view = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).fillImportedDraft(seller, "order-1", body, step);

    expect(view?.items).toMatchObject([
      { productCode: "A", quantity: 2, unitPriceCents: 1500 },
    ]);
    expect(repository.fillImportedItems).toHaveBeenCalledWith(
      {
        orderId: "order-1",
        items: [
          {
            productCode: "A",
            quantity: 2,
            unitPriceCents: 1500,
            needsReview: false,
          },
        ],
        totalCents: 3000,
        changedAt: now(),
      },
      step,
    );
    expect(repository.replaceItems).not.toHaveBeenCalled();
  });

  it("returns the items put by hand when the draft kept them", async () => {
    const manual = {
      productCode: "B",
      description: "Produto B",
      unit: "UN",
      quantity: 7,
      unitPriceCents: 900,
      needsReview: false,
    };
    const repository = fakeRepository({
      fillImportedItems: vi.fn(() => Promise.resolve("kept" as const)),
      findOrder: vi
        .fn()
        .mockResolvedValueOnce(storedOrder())
        .mockResolvedValueOnce(
          storedOrder({ totalCents: 6300, items: [manual] }),
        ),
    });

    const view = await createOrdersService(
      repository,
      now,
      noOrderImports,
    ).fillImportedDraft(seller, "order-1", body, step);

    expect(view?.items).toMatchObject([{ productCode: "B", quantity: 7 }]);
    expect(view?.totalCents).toBe(6300);
  });

  it("answers null when the step refused, and 409 when the order left DRAFT", async () => {
    const declined = fakeRepository({
      fillImportedItems: vi.fn(() => Promise.resolve("declined" as const)),
    });
    const left = fakeRepository({
      fillImportedItems: vi.fn(() => Promise.resolve("not_draft" as const)),
    });

    await expect(
      createOrdersService(declined, now, noOrderImports).fillImportedDraft(
        seller,
        "order-1",
        body,
        step,
      ),
    ).resolves.toBeNull();
    const problem = await rejection(
      createOrdersService(left, now, noOrderImports).fillImportedDraft(
        seller,
        "order-1",
        body,
        step,
      ),
    );
    expect(problem.status).toBe(409);
    expect(problem.type).toBe(
      "https://node-boilerplate.dev/problems/order-not-draft",
    );
  });

  it("refuses an inactive product or an overdue customer before writing", async () => {
    const inactive = fakeRepository({
      findProducts: vi.fn(() =>
        Promise.resolve([product("A", { active: false })]),
      ),
    });
    const overdue = fakeRepository({
      listUnpaidReceivables: vi.fn(() =>
        Promise.resolve([{ number: 3, amountCents: 100, dueOn: "2026-11-17" }]),
      ),
    });

    const product422 = await rejection(
      createOrdersService(inactive, now, noOrderImports).fillImportedDraft(
        seller,
        "order-1",
        body,
        step,
      ),
    );
    expect(product422.status).toBe(422);
    expect(inactive.fillImportedItems).not.toHaveBeenCalled();
    const overdue409 = await rejection(
      createOrdersService(overdue, now, noOrderImports).fillImportedDraft(
        seller,
        "order-1",
        body,
        step,
      ),
    );
    expect(overdue409.status).toBe(409);
    expect(overdue.fillImportedItems).not.toHaveBeenCalled();
  });
});
