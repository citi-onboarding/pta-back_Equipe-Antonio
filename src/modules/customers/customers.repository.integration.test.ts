import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import type { CustomerStatus } from "../../shared/database/generated/enums.js";
import { createCustomersRepository } from "./customers.repository.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

beforeEach(async () => {
  await db().receivable.deleteMany();
  await db().customer.deleteMany();
  await db().user.deleteMany();
});

let sequence = 0;

async function insertCustomer(
  overrides: {
    erpCode?: string;
    companyName?: string;
    cnpj?: string;
    sellerCode?: string;
    status?: CustomerStatus;
    segment?: string;
    creditLimitCents?: number;
  } = {},
) {
  sequence += 1;
  return db().customer.create({
    data: {
      erpCode: `C${String(sequence).padStart(4, "0")}`,
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 5_000_000,
      sellerCode: "Juliana Freitas",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...overrides,
    },
  });
}

async function insertReceivable(
  customerCode: string,
  overrides: {
    erpNumber?: number;
    amountCents?: number;
    dueOn?: string;
    paidOn?: string | null;
    status?: "PAGO" | "EM_ABERTO" | "VENCIDO";
  } = {},
) {
  sequence += 1;
  const { dueOn = "2026-11-17", paidOn = null, ...rest } = overrides;
  return db().receivable.create({
    data: {
      erpNumber: 1000 + sequence,
      customerCode,
      erpOrderNumber: 1,
      installment: "1/1",
      amountCents: 600_000,
      issuedOn: new Date("2026-10-05T00:00:00Z"),
      dueOn: new Date(`${dueOn}T00:00:00Z`),
      paidOn: paidOn === null ? null : new Date(`${paidOn}T00:00:00Z`),
      status: "EM_ABERTO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...rest,
    },
  });
}

describe("findSellerCode", () => {
  it("returns the stored seller code, null when there is none and null for an unknown user", async () => {
    const repository = createCustomersRepository(db());
    const withCode = await db().user.create({
      data: {
        email: "juliana@example.com",
        passwordHash: "x",
        role: "SELLER",
        sellerCode: "Juliana Freitas",
      },
    });
    const withoutCode = await db().user.create({
      data: { email: "nocode@example.com", passwordHash: "x", role: "SELLER" },
    });

    await expect(repository.findSellerCode(withCode.id)).resolves.toBe(
      "Juliana Freitas",
    );
    await expect(repository.findSellerCode(withoutCode.id)).resolves.toBeNull();
    await expect(
      repository.findSellerCode("00000000-0000-4000-8000-000000000000"),
    ).resolves.toBeNull();
  });

  it("reads the code again on every call", async () => {
    const repository = createCustomersRepository(db());
    const user = await db().user.create({
      data: {
        email: "juliana@example.com",
        passwordHash: "x",
        role: "SELLER",
        sellerCode: "Juliana Freitas",
      },
    });

    await expect(repository.findSellerCode(user.id)).resolves.toBe(
      "Juliana Freitas",
    );
    await db().user.update({
      where: { id: user.id },
      data: { sellerCode: "Carla Menezes" },
    });

    await expect(repository.findSellerCode(user.id)).resolves.toBe(
      "Carla Menezes",
    );
  });
});

describe("listCustomers", () => {
  it("lists every customer without a portfolio and only the seller's customers with one", async () => {
    const repository = createCustomersRepository(db());
    const hers = await insertCustomer({ sellerCode: "Juliana Freitas" });
    const other = await insertCustomer({
      sellerCode: "Carla Menezes",
      companyName: "Maracatu Norte Ltda",
    });

    const everyone = await repository.listCustomers(undefined);
    const portfolio = await repository.listCustomers("Juliana Freitas");

    expect(everyone.map((customer) => customer.code).sort()).toEqual(
      [hers.erpCode, other.erpCode].sort(),
    );
    expect(portfolio.map((customer) => customer.code)).toEqual([hers.erpCode]);
  });

  it("compares the seller code exactly", async () => {
    const repository = createCustomersRepository(db());
    await insertCustomer({ sellerCode: "Juliana Freitas" });

    await expect(repository.listCustomers("juliana freitas")).resolves.toEqual(
      [],
    );
    await expect(repository.listCustomers("Juliana Freitas ")).resolves.toEqual(
      [],
    );
  });

  it("returns only the summary fields with the stored values", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer({ status: "BLOQUEADO" });

    const [customer] = await repository.listCustomers(undefined);

    expect(customer).toEqual({
      code: stored.erpCode,
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      seller: "Juliana Freitas",
      status: "BLOQUEADO",
    });
  });
});

describe("findCustomer", () => {
  it("finds a customer of the portfolio and returns the segment and the credit limit", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer({
      segment: "Industrial",
      creditLimitCents: 7_000_000,
    });

    await expect(
      repository.findCustomer(stored.erpCode, "Juliana Freitas"),
    ).resolves.toEqual({
      code: stored.erpCode,
      companyName: "Construtora Maracatu",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Industrial",
      seller: "Juliana Freitas",
      status: "ATIVO",
      access: "FULL",
      creditLimitCents: 7_000_000,
    });
  });

  it("does not find a customer of another seller, but finds it without a portfolio", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer({ sellerCode: "Carla Menezes" });

    await expect(
      repository.findCustomer(stored.erpCode, "Juliana Freitas"),
    ).resolves.toBeNull();
    await expect(
      repository.findCustomer(stored.erpCode, undefined),
    ).resolves.toMatchObject({ code: stored.erpCode });
  });

  it("matches the code exactly", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer({ erpCode: "C0001" });

    await expect(
      repository.findCustomer(stored.erpCode.toLowerCase(), undefined),
    ).resolves.toBeNull();
    await expect(
      repository.findCustomer("C0001 ", undefined),
    ).resolves.toBeNull();
  });
});

describe("customerExists", () => {
  it("is true for a customer of any seller and false for an unknown code", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer({ sellerCode: "Carla Menezes" });

    await expect(repository.customerExists(stored.erpCode)).resolves.toBe(true);
    await expect(repository.customerExists("NOPE")).resolves.toBe(false);
    await expect(
      repository.customerExists(stored.erpCode.toLowerCase()),
    ).resolves.toBe(false);
  });
});

describe("listUnpaidReceivables", () => {
  it("ignores the stored ERP status and keeps only the receivables without a paid date", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer();
    const paidButOverdue = await insertReceivable(stored.erpCode, {
      status: "VENCIDO",
      paidOn: "2026-11-10",
    });
    const unpaidButMarkedOpen = await insertReceivable(stored.erpCode, {
      status: "EM_ABERTO",
      dueOn: "2026-10-20",
    });
    const unpaidButMarkedPaid = await insertReceivable(stored.erpCode, {
      status: "PAGO",
      dueOn: "2026-12-30",
    });

    const receivables = await repository.listUnpaidReceivables(stored.erpCode);

    expect(receivables.map((item) => item.number).sort()).toEqual(
      [unpaidButMarkedOpen.erpNumber, unpaidButMarkedPaid.erpNumber].sort(),
    );
    expect(receivables.map((item) => item.number)).not.toContain(
      paidButOverdue.erpNumber,
    );
  });

  it("does not return the receivables of another customer", async () => {
    const repository = createCustomersRepository(db());
    const first = await insertCustomer();
    const second = await insertCustomer();
    await insertReceivable(second.erpCode);

    await expect(
      repository.listUnpaidReceivables(first.erpCode),
    ).resolves.toEqual([]);
  });

  it("returns the number, the amount and the stored calendar day", async () => {
    const repository = createCustomersRepository(db());
    const stored = await insertCustomer();
    const receivable = await insertReceivable(stored.erpCode, {
      amountCents: 600_000,
      dueOn: "2026-11-17",
    });

    await expect(
      repository.listUnpaidReceivables(stored.erpCode),
    ).resolves.toEqual([
      {
        number: receivable.erpNumber,
        amountCents: 600_000,
        dueOn: "2026-11-17",
      },
    ]);
  });

  describe("the due date in different process time zones", () => {
    const originalTimeZone = process.env.TZ;

    afterEach(() => {
      if (originalTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTimeZone;
      }
    });

    it.each(["America/Recife", "UTC", "Pacific/Auckland"])(
      "keeps 2026-11-17 when the process runs in %s",
      async (timeZone) => {
        const repository = createCustomersRepository(db());
        const stored = await insertCustomer();
        await insertReceivable(stored.erpCode, { dueOn: "2026-11-17" });
        process.env.TZ = timeZone;

        const [receivable] = await repository.listUnpaidReceivables(
          stored.erpCode,
        );

        expect(receivable?.dueOn).toBe("2026-11-17");
      },
    );
  });
});
