import { describe, expect, it, vi } from "vitest";

import { HttpProblem } from "../../shared/http/problem.js";
import type { UnpaidReceivable } from "../../shared/credit/credit.js";
import { createCustomersService } from "./customers.service.js";
import type {
  CustomerRow,
  CustomersRepository,
  CustomerSummary,
} from "./customers.service.js";

const now = () => new Date("2026-11-29T15:00:00Z");

function receivable(
  number: number,
  amountCents: number,
  dueOn: string,
): UnpaidReceivable {
  return { number, amountCents, dueOn };
}

function customerRow(
  overrides: Partial<Extract<CustomerRow, { access: "FULL" }>> = {},
): CustomerRow {
  return {
    code: "C0001",
    companyName: "Construtora Maracatu",
    cnpj: "12.345.678/0001-90",
    city: "Recife",
    state: "PE",
    segment: "Construtoras",
    seller: "Juliana Freitas",
    status: "ATIVO",
    access: "FULL",
    creditLimitCents: 5_000_000,
    ...overrides,
  };
}

function fakeRepository(
  overrides: Partial<CustomersRepository> = {},
): CustomersRepository {
  const repository: CustomersRepository = {
    withRecordSnapshot: (read) => read(repository),
    findSellerCode: vi.fn(() => Promise.resolve("Juliana Freitas")),
    listCustomers: vi.fn(() => Promise.resolve([])),
    listRecentCustomers: vi.fn(() => Promise.resolve([])),
    listUnpaidDueDates: vi.fn(() => Promise.resolve([])),
    findCustomer: vi.fn(() => Promise.resolve(customerRow())),
    customerExists: vi.fn(() => Promise.resolve(true)),
    listTitles: vi.fn(() => Promise.resolve([])),
    listUnpaidReceivables: vi.fn(() => Promise.resolve([])),
    findDataAsOf: vi.fn(() => Promise.resolve(null)),
    ...overrides,
  };
  return repository;
}

describe("customers service record", () => {
  const manager = { id: "manager-1", role: "MANAGER" } as const;
  const finance = { id: "finance-1", role: "FINANCE" } as const;
  const seller = { id: "seller-1", role: "SELLER" } as const;

  it("builds the record from the customer and its unpaid receivables", async () => {
    const repository = fakeRepository({
      findDataAsOf: vi.fn(() =>
        Promise.resolve(new Date("2026-11-29T13:00:00Z")),
      ),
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
      access: "FULL",
      creditLimitCents: 5_000_000,
      titles: [],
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
      dataAsOf: "2026-11-29T13:00:00.000Z",
    });
    expect(repository.listUnpaidReceivables).toHaveBeenCalledWith(
      "C0001",
      undefined,
    );
  });

  it("reads only scoped titles when the customer is outside the current portfolio", async () => {
    const title = {
      ...receivable(1, 600_000, "2026-11-17"),
      issuedOn: "2026-11-01",
      paidOn: null,
    };
    const repository = fakeRepository({
      findCustomer: vi.fn<CustomersRepository["findCustomer"]>(() =>
        Promise.resolve({
          ...customerRow({ seller: "Patrícia" }),
          access: "FORMER_SELLER",
          creditLimitCents: null,
        }),
      ),
      listTitles: vi.fn(() => Promise.resolve([title])),
    });
    const service = createCustomersService(repository, now);

    await expect(service.getRecord(seller, "C0001")).resolves.toMatchObject({
      access: "FORMER_SELLER",
      titles: [title],
      creditLimitCents: null,
      openCents: null,
      overdueCents: null,
      availableCents: null,
      overdueReceivables: null,
      newOrder: null,
      dataAsOf: null,
    });
    expect(repository.listTitles).toHaveBeenCalledWith(
      "C0001",
      "Juliana Freitas",
    );
    expect(repository.listUnpaidReceivables).not.toHaveBeenCalled();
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

  it("answers 404 for a customer of another seller, as for a missing one, and reads no receivable", async () => {
    const repository = fakeRepository({
      findCustomer: vi.fn(() => Promise.resolve(null)),
      customerExists: vi.fn(() => Promise.resolve(true)),
    });
    const service = createCustomersService(repository, now);

    const failure = await service
      .getRecord(seller, "C0001")
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(HttpProblem);
    expect(failure).toMatchObject({ status: 404 });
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

function summary(overrides: Partial<CustomerSummary> = {}): CustomerSummary {
  return {
    code: "C0001",
    companyName: "Construtora Maracatu",
    cnpj: "12.345.678/0001-90",
    city: "Recife",
    state: "PE",
    seller: "Juliana Freitas",
    status: "ATIVO",
    ...overrides,
  };
}

describe("customer summary overdue flags", () => {
  const manager = { id: "manager-1", role: "MANAGER" } as const;

  it.each([
    { instant: "2026-11-30T02:59:59Z", hasOverdue: false },
    { instant: "2026-11-30T03:00:00Z", hasOverdue: true },
  ])(
    "uses the Recife due day in search at $instant",
    async ({ instant, hasOverdue }) => {
      const customer = summary();
      const repository = fakeRepository({
        listCustomers: vi.fn().mockResolvedValue([customer]),
        listUnpaidDueDates: vi
          .fn()
          .mockResolvedValue([
            { customerCode: customer.code, dueOn: "2026-11-29" },
          ]),
      });
      const service = createCustomersService(
        repository,
        () => new Date(instant),
      );

      await expect(service.search(manager, "Maracatu")).resolves.toEqual({
        customers: [{ ...customer, hasOverdue }],
      });
    },
  );

  it.each([
    { instant: "2026-11-30T02:59:59Z", hasOverdue: false },
    { instant: "2026-11-30T03:00:00Z", hasOverdue: true },
  ])(
    "uses the Recife due day for recent customers at $instant",
    async ({ instant, hasOverdue }) => {
      const customer = summary();
      const repository = fakeRepository({
        listRecentCustomers: vi.fn().mockResolvedValue([customer]),
        listUnpaidDueDates: vi
          .fn()
          .mockResolvedValue([
            { customerCode: customer.code, dueOn: "2026-11-29" },
          ]),
      });
      const service = createCustomersService(
        repository,
        () => new Date(instant),
      );

      expect(service).toHaveProperty("recent", expect.any(Function));
      await expect(service.recent(manager)).resolves.toEqual({
        customers: [{ ...customer, hasOverdue }],
      });
    },
  );

  it("reads due dates only for the selected search results and skips reads for no matches", async () => {
    const candidates = Array.from({ length: 25 }, (_, index) => {
      const number = String(25 - index).padStart(2, "0");
      return summary({
        code: `C${number}`,
        companyName: `Comercial ${number}`,
      });
    });
    const listUnpaidDueDates = vi.fn().mockResolvedValue([
      { customerCode: "C01", dueOn: "2026-11-28" },
      { customerCode: "C20", dueOn: "2026-11-29" },
    ]);
    const repository = fakeRepository({
      listCustomers: vi.fn().mockResolvedValue(candidates),
      listUnpaidDueDates,
    });
    const service = createCustomersService(repository, now);

    await expect(service.search(manager, "missing")).resolves.toEqual({
      customers: [],
    });
    expect(listUnpaidDueDates).not.toHaveBeenCalled();

    const selected = candidates.slice(5).reverse();
    await expect(service.search(manager, "comercial")).resolves.toEqual({
      customers: selected.map((customer) => ({
        ...customer,
        hasOverdue: customer.code === "C01",
      })),
    });
    expect(listUnpaidDueDates).toHaveBeenCalledExactlyOnceWith(
      selected.map(({ code }) => code),
      undefined,
    );
  });
});

async function searchNames(
  customers: CustomerSummary[],
  text: string,
): Promise<string[]> {
  const service = createCustomersService(
    fakeRepository({ listCustomers: vi.fn(() => Promise.resolve(customers)) }),
    now,
  );
  const result = await service.search({ id: "m", role: "MANAGER" }, text);
  return result.customers.map((customer) => customer.companyName);
}

describe("customers service search matching", () => {
  const eletrica = summary({
    code: "C0100",
    companyName: "Elétrica São João",
    cnpj: "12.345.678/0001-90",
  });
  const cabos = summary({
    code: "C0101",
    companyName: "Cabos Ltda",
    cnpj: "98765432000110",
  });
  const fios = summary({
    code: "C0007",
    companyName: "Fios do Norte",
    cnpj: "11.111.111/0001-11",
  });
  const eletricaNorte = summary({
    code: "C0102",
    companyName: "Eletrica Norte",
    cnpj: "22.222.222/0001-22",
  });
  const construcao = summary({
    code: "C0103",
    companyName: "Construção Ltda",
    cnpj: "33.333.333/0001-33",
  });
  const base = [eletrica, cabos, fios, eletricaNorte, construcao];

  it.each([
    { text: "eletrica sao", expected: ["Elétrica São João"] },
    { text: "ELÉTRICA SÃO", expected: ["Elétrica São João"] },
    { text: "ELÉTRICA", expected: ["Eletrica Norte", "Elétrica São João"] },
    { text: "c0007", expected: ["Fios do Norte"] },
    { text: "construcao", expected: ["Construção Ltda"] },
    { text: "CONSTRUÇÃO", expected: ["Construção Ltda"] },
    { text: "12345678000190", expected: ["Elétrica São João"] },
    { text: "12.345.678/0001-90", expected: ["Elétrica São João"] },
    { text: "345.678", expected: ["Elétrica São João"] },
    { text: "98.765.432/0001-10", expected: ["Cabos Ltda"] },
    { text: "98765432000110", expected: ["Cabos Ltda"] },
  ])("finds $expected for the text $text", async ({ text, expected }) => {
    await expect(searchNames(base, text)).resolves.toEqual(expected);
  });

  it.each(["Elétrica 345", "C0007 12345678"])(
    "does not compare the CNPJ when the text %s is not purely numeric",
    async (text) => {
      await expect(searchNames(base, text)).resolves.toEqual([]);
    },
  );

  it.each(["%%", "__", "m_racatu", "--", "' OR 1=1 --"])(
    "treats %s as plain text and finds nothing",
    async (text) => {
      await expect(searchNames(base, text)).resolves.toEqual([]);
    },
  );

  it("matches a short numeric text only where the name, the code or the CNPJ digits contain it", async () => {
    const names = await searchNames(
      [
        summary({
          code: "C0200",
          companyName: "Loja 45",
          cnpj: "55.555.555/0001-55",
        }),
        summary({
          code: "C0201",
          companyName: "Alfa",
          cnpj: "14.500.000/0001-00",
        }),
        summary({
          code: "C0245",
          companyName: "Beta",
          cnpj: "77.777.777/0001-77",
        }),
        summary({
          code: "C0300",
          companyName: "Gama",
          cnpj: "66.666.666/0001-66",
        }),
      ],
      "45",
    );

    expect(names).toEqual(["Alfa", "Beta", "Loja 45"]);
  });

  it("does not let a customer code be drowned by CNPJ matches", async () => {
    const crowd = Array.from({ length: 25 }, (_, index) =>
      summary({
        code: `K${String(index + 1).padStart(2, "0")}`,
        companyName: `Alfa ${String(index + 1).padStart(2, "0")}`,
        cnpj: `10.000.000/0001-${String(index + 10)}`,
      }),
    );
    const zeta = summary({
      code: "C0001",
      companyName: "Zeta Comercial",
      cnpj: "99.999.999/0002-99",
    });

    await expect(searchNames([...crowd, zeta], "C0001")).resolves.toEqual([
      "Zeta Comercial",
    ]);

    const numeric = await searchNames([...crowd, zeta], "0001");
    expect(numeric).toHaveLength(20);
    expect(numeric[0]).toBe("Alfa 01");
    expect(numeric[19]).toBe("Alfa 20");
  });

  it("caps the result at 20 and orders by company name ignoring accents and case, then by code", async () => {
    const crowd = Array.from({ length: 24 }, (_, index) =>
      summary({
        code: `Z${String(index + 1).padStart(2, "0")}`,
        companyName: `Comercial ${String(index + 1).padStart(2, "0")}`,
      }),
    );
    const alamo = summary({ code: "Z99", companyName: "Álamo Comercial" });

    const names = await searchNames([...crowd, alamo], "comercial");

    expect(names).toHaveLength(20);
    expect(names[0]).toBe("Álamo Comercial");
    expect(names[1]).toBe("Comercial 01");
    expect(names[19]).toBe("Comercial 19");
  });

  it("breaks a tie between equal names by customer code", async () => {
    const service = createCustomersService(
      fakeRepository({
        listCustomers: vi.fn(() =>
          Promise.resolve([
            summary({ code: "B2", companyName: "Gemea" }),
            summary({ code: "B1", companyName: "Gemea" }),
          ]),
        ),
      }),
      now,
    );

    const result = await service.search({ id: "m", role: "MANAGER" }, "gemea");

    expect(result.customers.map((customer) => customer.code)).toEqual([
      "B1",
      "B2",
    ]);
  });

  it("returns only the documented summary fields with the stored values", async () => {
    const service = createCustomersService(
      fakeRepository({
        listCustomers: vi.fn(() => Promise.resolve([eletrica])),
      }),
      now,
    );

    const result = await service.search(
      { id: "m", role: "MANAGER" },
      "eletrica",
    );

    expect(result.customers).toEqual([
      {
        code: "C0100",
        companyName: "Elétrica São João",
        cnpj: "12.345.678/0001-90",
        city: "Recife",
        state: "PE",
        seller: "Juliana Freitas",
        status: "ATIVO",
        hasOverdue: false,
      },
    ]);
  });
});
