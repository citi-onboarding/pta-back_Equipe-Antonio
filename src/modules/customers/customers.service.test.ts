import { describe, expect, it, vi } from "vitest";

import { HttpProblem } from "../../shared/http/problem.js";
import {
  calculateCredit,
  createCustomersService,
  decideNewOrder,
} from "./customers.service.js";
import type {
  CustomerRow,
  CustomersRepository,
  UnpaidReceivable,
} from "./customers.service.js";

const asOf = "2026-11-29";
const now = () => new Date("2026-11-29T15:00:00Z");

function receivable(
  number: number,
  amountCents: number,
  dueOn: string,
): UnpaidReceivable {
  return { number, amountCents, dueOn };
}

function customerRow(overrides: Partial<CustomerRow> = {}): CustomerRow {
  return {
    code: "C0001",
    companyName: "Construtora Maracatu",
    cnpj: "12.345.678/0001-90",
    city: "Recife",
    state: "PE",
    segment: "Construtoras",
    seller: "Juliana Freitas",
    status: "ATIVO",
    creditLimitCents: 5_000_000,
    ...overrides,
  };
}

function fakeRepository(
  overrides: Partial<CustomersRepository> = {},
): CustomersRepository {
  return {
    findSellerCode: vi.fn(() => Promise.resolve("Juliana Freitas")),
    listCustomers: vi.fn(() => Promise.resolve([])),
    findCustomer: vi.fn(() => Promise.resolve(customerRow())),
    customerExists: vi.fn(() => Promise.resolve(true)),
    listUnpaidReceivables: vi.fn(() => Promise.resolve([])),
    ...overrides,
  };
}

describe("calculateCredit", () => {
  it("splits unpaid receivables into open and overdue and keeps the limit left", () => {
    const credit = calculateCredit(
      5_000_000,
      [
        receivable(1, 1_200_000, "2026-12-20"),
        receivable(2, 600_000, "2026-12-05"),
        receivable(3, 600_000, "2026-11-17"),
      ],
      asOf,
    );

    expect(credit).toEqual({
      openCents: 1_800_000,
      overdueCents: 600_000,
      availableCents: 2_600_000,
      overdueReceivables: [
        {
          number: 3,
          amountCents: 600_000,
          dueOn: "2026-11-17",
          daysOverdue: 12,
        },
      ],
    });
  });

  it("treats a receivable due today as open and one due yesterday as overdue by one day", () => {
    const credit = calculateCredit(
      1_000_000,
      [receivable(10, 100, "2026-11-29"), receivable(11, 200, "2026-11-28")],
      asOf,
    );

    expect(credit.openCents).toBe(100);
    expect(credit.overdueCents).toBe(200);
    expect(credit.overdueReceivables).toEqual([
      { number: 11, amountCents: 200, dueOn: "2026-11-28", daysOverdue: 1 },
    ]);
  });

  it("orders overdue receivables by due date and then by number, and sums them", () => {
    const credit = calculateCredit(
      10_000,
      [
        receivable(30, 5, "2026-11-20"),
        receivable(20, 7, "2026-11-10"),
        receivable(10, 11, "2026-11-20"),
      ],
      asOf,
    );

    expect(credit.overdueReceivables.map((item) => item.number)).toEqual([
      20, 10, 30,
    ]);
    expect(credit.overdueCents).toBe(23);
  });

  it("lets the available credit go negative", () => {
    const credit = calculateCredit(
      100,
      [receivable(1, 150, "2026-12-30")],
      asOf,
    );

    expect(credit.availableCents).toBe(-50);
  });

  it("gives zero available credit for a zero limit without receivables", () => {
    expect(calculateCredit(0, [], asOf)).toEqual({
      openCents: 0,
      overdueCents: 0,
      availableCents: 0,
      overdueReceivables: [],
    });
  });
});

describe("decideNewOrder", () => {
  it.each([
    { status: "ATIVO", overdue: false, reasons: [] },
    { status: "ATIVO", overdue: true, reasons: ["OVERDUE_RECEIVABLES"] },
    { status: "BLOQUEADO", overdue: false, reasons: ["CUSTOMER_BLOCKED"] },
    {
      status: "BLOQUEADO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"],
    },
    { status: "INATIVO", overdue: false, reasons: ["CUSTOMER_INACTIVE"] },
    {
      status: "INATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_INACTIVE"],
    },
  ] as const)(
    "gives $reasons for $status with overdue receivables: $overdue",
    ({ status, overdue, reasons }) => {
      expect(decideNewOrder(status, overdue)).toEqual({
        allowed: reasons.length === 0,
        reasons,
      });
    },
  );
});

describe("customers service record", () => {
  const manager = { id: "manager-1", role: "MANAGER" } as const;
  const finance = { id: "finance-1", role: "FINANCE" } as const;
  const seller = { id: "seller-1", role: "SELLER" } as const;

  it("builds the record from the customer and its unpaid receivables", async () => {
    const repository = fakeRepository({
      listUnpaidReceivables: vi.fn(() =>
        Promise.resolve([
          receivable(1, 1_200_000, "2026-12-20"),
          receivable(2, 600_000, "2026-12-05"),
          receivable(3, 600_000, "2026-11-17"),
        ]),
      ),
    });
    const service = createCustomersService(repository, now);

    await expect(service.getRecord(manager, "C0001")).resolves.toEqual({
      code: "C0001",
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      seller: "Juliana Freitas",
      status: "ATIVO",
      creditLimitCents: 5_000_000,
      openCents: 1_800_000,
      overdueCents: 600_000,
      availableCents: 2_600_000,
      overdueReceivables: [
        {
          number: 3,
          amountCents: 600_000,
          dueOn: "2026-11-17",
          daysOverdue: 12,
        },
      ],
      newOrder: { allowed: false, reasons: ["OVERDUE_RECEIVABLES"] },
      asOf: "2026-11-29",
    });
    expect(repository.listUnpaidReceivables).toHaveBeenCalledWith("C0001");
  });

  it("uses the Recife day at the 03:00 UTC boundary for asOf", async () => {
    const lateEvening = createCustomersService(
      fakeRepository({
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve([receivable(1, 100, "2026-11-29")]),
        ),
      }),
      () => new Date("2026-11-30T02:59:59Z"),
    );
    const nextDay = createCustomersService(
      fakeRepository({
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve([receivable(1, 100, "2026-11-29")]),
        ),
      }),
      () => new Date("2026-11-30T03:00:00Z"),
    );

    const before = await lateEvening.getRecord(manager, "C0001");
    const after = await nextDay.getRecord(manager, "C0001");

    expect(before.asOf).toBe("2026-11-29");
    expect(before.overdueReceivables).toEqual([]);
    expect(after.asOf).toBe("2026-11-30");
    expect(after.overdueReceivables).toEqual([
      { number: 1, amountCents: 100, dueOn: "2026-11-29", daysOverdue: 1 },
    ]);
  });

  it("keeps the stored status and allows an active customer with negative credit", async () => {
    const service = createCustomersService(
      fakeRepository({
        findCustomer: vi.fn(() =>
          Promise.resolve(customerRow({ creditLimitCents: 100 })),
        ),
        listUnpaidReceivables: vi.fn(() =>
          Promise.resolve([receivable(1, 150, "2026-12-30")]),
        ),
      }),
      now,
    );

    const record = await service.getRecord(manager, "C0001");

    expect(record.availableCents).toBe(-50);
    expect(record.status).toBe("ATIVO");
    expect(record.newOrder).toEqual({ allowed: true, reasons: [] });
  });

  it("does not filter by portfolio for managers and finance, and never reads the seller code", async () => {
    for (const user of [manager, finance]) {
      const repository = fakeRepository();
      const service = createCustomersService(repository, now);

      await service.getRecord(user, "C0001");

      expect(repository.findSellerCode).not.toHaveBeenCalled();
      expect(repository.findCustomer).toHaveBeenCalledWith("C0001", undefined);
    }
  });

  it("reads the seller code of the session user on every request and filters by it", async () => {
    const findSellerCode = vi
      .fn<CustomersRepository["findSellerCode"]>()
      .mockResolvedValueOnce("Juliana Freitas")
      .mockResolvedValueOnce("Carla Menezes");
    const repository = fakeRepository({ findSellerCode });
    const service = createCustomersService(repository, now);

    await service.getRecord(seller, "C0001");
    await service.getRecord(seller, "C0001");

    expect(findSellerCode).toHaveBeenCalledTimes(2);
    expect(findSellerCode).toHaveBeenCalledWith("seller-1");
    expect(repository.findCustomer).toHaveBeenNthCalledWith(
      1,
      "C0001",
      "Juliana Freitas",
    );
    expect(repository.findCustomer).toHaveBeenNthCalledWith(
      2,
      "C0001",
      "Carla Menezes",
    );
  });

  it("answers 403 for a customer of another seller and reads no receivable", async () => {
    const repository = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
      customerExists: vi.fn(() => Promise.resolve(true)),
    });
    const service = createCustomersService(repository, now);

    const failure = await service
      .getRecord(seller, "C0001")
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(HttpProblem);
    expect(failure).toMatchObject({ status: 403 });
    expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
  });

  it("answers 404 for a missing code, for a seller with a portfolio and for managers and finance", async () => {
    for (const user of [seller, manager, finance]) {
      const repository = fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(null)),
        customerExists: vi.fn(() => Promise.resolve(false)),
      });
      const service = createCustomersService(repository, now);

      const failure = await service
        .getRecord(user, "C0001")
        .catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(HttpProblem);
      expect(failure).toMatchObject({ status: 404 });
      expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
    }
  });

  it("answers 403 for a seller without a seller code, even for a missing code, and reads nothing else", async () => {
    const repository = fakeRepository({
      findSellerCode: vi.fn(() => Promise.resolve(null)),
      customerExists: vi.fn(() => Promise.resolve(false)),
    });
    const service = createCustomersService(repository, now);

    const failure = await service
      .getRecord(seller, "NOPE")
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(HttpProblem);
    expect(failure).toMatchObject({ status: 403 });
    expect(repository.findCustomer).not.toHaveBeenCalled();
    expect(repository.customerExists).not.toHaveBeenCalled();
    expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
  });

  it("keeps customer data out of the 403 and 404 messages", async () => {
    const foreign = createCustomersService(
      fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(null)),
        customerExists: vi.fn(() => Promise.resolve(true)),
      }),
      now,
    );
    const missing = createCustomersService(
      fakeRepository({
        findCustomer: vi.fn(() => Promise.resolve(null)),
        customerExists: vi.fn(() => Promise.resolve(false)),
      }),
      now,
    );

    const forbidden = await foreign
      .getRecord(seller, "C0001")
      .catch((e: unknown) => e);
    const notFound = await missing
      .getRecord(manager, "C0001")
      .catch((e: unknown) => e);

    for (const failure of [forbidden, notFound]) {
      expect(failure).toBeInstanceOf(HttpProblem);
      expect((failure as HttpProblem).message).not.toContain("C0001");
    }
  });
});

describe("customers service search scope", () => {
  it("asks the repository only for the seller's portfolio when the user is a seller", async () => {
    const repository = fakeRepository();
    const service = createCustomersService(repository, now);

    await expect(
      service.search({ id: "seller-1", role: "SELLER" }, "maracatu"),
    ).resolves.toEqual({ customers: [] });

    expect(repository.findSellerCode).toHaveBeenCalledWith("seller-1");
    expect(repository.listCustomers).toHaveBeenCalledWith("Juliana Freitas");
  });

  it("asks for every customer when the user is a manager or finance", async () => {
    for (const role of ["MANAGER", "FINANCE"] as const) {
      const repository = fakeRepository();
      const service = createCustomersService(repository, now);

      await service.search({ id: "user-1", role }, "maracatu");

      expect(repository.findSellerCode).not.toHaveBeenCalled();
      expect(repository.listCustomers).toHaveBeenCalledWith(undefined);
    }
  });

  it("returns an empty list without reading customers for a seller without a seller code", async () => {
    const repository = fakeRepository({
      findSellerCode: vi.fn(() => Promise.resolve(null)),
    });
    const service = createCustomersService(repository, now);

    await expect(
      service.search({ id: "seller-1", role: "SELLER" }, "maracatu"),
    ).resolves.toEqual({ customers: [] });

    expect(repository.listCustomers).not.toHaveBeenCalled();
  });
});
