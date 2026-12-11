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
import {
  createErpSyncRepository,
  LeaseLostError,
  SyncDeadlineError,
} from "./erp-sync.repository.js";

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

function connectedDatabase(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const leaseStart = new Date("2026-11-24T12:00:00.000Z");

/** Takes the synchronization lease, as a running round does before writing. */
async function holdLease(owner = "test-round", at = leaseStart) {
  const repository = createErpSyncRepository(connectedDatabase());
  const until = new Date(at.getTime() + 60_000);
  expect(await repository.acquireLease(owner, at, until)).toBe(true);
  return { owner, at };
}

// A lease held by one test never blocks the next one.
afterEach(async () => {
  await connectedDatabase().erpSyncLease.deleteMany();
});

const customer = {
  codigo: "C0002",
  razaoSocial: "Synthetic Builder",
  cnpj: "00000000000191",
  cidade: "Recife",
  uf: "PE",
  segmento: "Construtora",
  limiteCreditoCentavos: 5_000_000,
  vendedor: "V01",
  dataCadastro: "2026-10-01",
  status: "ATIVO",
  atualizadoEm: "2026-11-24T10:00:00-03:00",
} as const;

it("resumes the next customer page from a durable per-resource checkpoint", async () => {
  if (!postgres) throw new Error("Database was not started.");
  const writer = createErpSyncRepository(connectedDatabase());
  const lease = await holdLease();
  const record = { ...customer, codigo: "C0091" };
  const checkpoint = {
    updatedSince: new Date("2026-11-23T12:00:00.000Z"),
    nextPage: 2,
  };
  const readDatabase = createDatabase(postgres.url);
  try {
    await writer.saveCustomers([record], checkpoint, lease);

    const reader = createErpSyncRepository(readDatabase);
    expect(await reader.findCustomers()).toContainEqual({
      erpCode: record.codigo,
      creditLimitCents: record.limiteCreditoCentavos,
    });
    const tables = await readDatabase.$queryRaw<{ present: boolean }[]>`
      SELECT to_regclass('public.sync_state') IS NOT NULL AS present
    `;
    expect(tables).toEqual([{ present: true }]);
    expect(await reader.findCheckpoint("customers")).toMatchObject(checkpoint);
    expect(await reader.findCheckpoint("products")).toBeNull();
  } finally {
    try {
      await readDatabase.$transaction([
        readDatabase.customer.deleteMany({ where: { erpCode: record.codigo } }),
        readDatabase.syncState.deleteMany({ where: { resource: "customers" } }),
      ]);
    } finally {
      await readDatabase.$disconnect();
    }
  }
});

it("rolls back the customer page when its checkpoint cannot be saved", async () => {
  if (!postgres) throw new Error("Database was not started.");
  const db = connectedDatabase();
  const writer = createErpSyncRepository(db);
  const lease = await holdLease();
  const existing = { ...customer, codigo: "C0092" };
  const added = { ...customer, codigo: "C0093" };
  const checkpoint = { updatedSince: null, nextPage: 2 };
  const readDatabase = createDatabase(postgres.url);
  try {
    await writer.saveCustomers([existing], checkpoint, lease);
    await db.$executeRaw`
      ALTER TABLE sync_state ADD CONSTRAINT test_reject_customer_page_three
      CHECK (resource <> 'customers' OR next_page <> 3)
    `;
    await expect(
      writer.saveCustomers(
        [{ ...existing, limiteCreditoCentavos: 100 }, added],
        { ...checkpoint, nextPage: 3 },
        lease,
      ),
    ).rejects.toThrow(/test_reject_customer_page_three/);

    const reader = createErpSyncRepository(readDatabase);
    expect(await reader.findCheckpoint("customers")).toEqual(checkpoint);
    const customers = await reader.findCustomers();
    expect(customers).toContainEqual({
      erpCode: existing.codigo,
      creditLimitCents: existing.limiteCreditoCentavos,
    });
    expect(customers.map((row) => row.erpCode)).not.toContain(added.codigo);

    await db.$executeRaw`
      ALTER TABLE sync_state DROP CONSTRAINT test_reject_customer_page_three
    `;
    await writer.saveCustomers(
      [{ ...existing, limiteCreditoCentavos: 100 }, added],
      { ...checkpoint, nextPage: 3 },
      lease,
    );

    expect(await reader.findCheckpoint("customers")).toEqual({
      ...checkpoint,
      nextPage: 3,
    });
    const recovered = await reader.findCustomers();
    expect(recovered).toContainEqual({
      erpCode: existing.codigo,
      creditLimitCents: 100,
    });
    expect(recovered).toContainEqual({
      erpCode: added.codigo,
      creditLimitCents: added.limiteCreditoCentavos,
    });
  } finally {
    try {
      await db.$transaction([
        db.$executeRaw`ALTER TABLE sync_state DROP CONSTRAINT IF EXISTS test_reject_customer_page_three`,
        db.customer.deleteMany({
          where: { erpCode: { in: [existing.codigo, added.codigo] } },
        }),
        db.syncState.deleteMany({ where: { resource: "customers" } }),
      ]);
    } finally {
      await readDatabase.$disconnect();
    }
  }
});

it("keeps one customer per ERP code and replaces its credit limit on replay", async () => {
  const repository = createErpSyncRepository(connectedDatabase());
  const lease = await holdLease();
  const updated = {
    ...customer,
    limiteCreditoCentavos: 9_000_000,
    atualizadoEm: "2026-11-24T10:40:00-03:00",
  };

  await repository.saveCustomers([customer], undefined, lease);
  await repository.saveCustomers([customer], undefined, lease);
  await repository.saveCustomers([updated], undefined, lease);
  await repository.saveCustomers([updated], undefined, lease);

  const stored = await repository.findCustomers();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    erpCode: "C0002",
    creditLimitCents: 9_000_000,
  });
  expect(Number.isInteger(stored[0]?.creditLimitCents)).toBe(true);
});

it("stores every customer field from one page and reads them in code order", async () => {
  const database = connectedDatabase();
  const repository = createErpSyncRepository(database);
  const lease = await holdLease();
  const blocked = {
    codigo: "C0010",
    razaoSocial: "Synthetic Retailer",
    cnpj: "11222333000181",
    cidade: "Natal",
    uf: "RN",
    segmento: "Revenda",
    limiteCreditoCentavos: 1_100_000,
    vendedor: "V03",
    dataCadastro: "2025-01-31",
    status: "BLOQUEADO",
    atualizadoEm: "2026-11-24T10:00:00-03:00",
  } as const;
  const inactive = {
    codigo: "C0003",
    razaoSocial: "Synthetic Installer",
    cnpj: "44555666000199",
    cidade: "Maceio",
    uf: "AL",
    segmento: "Instaladora",
    limiteCreditoCentavos: 60_000_000,
    vendedor: "V05",
    dataCadastro: "2026-12-01",
    status: "INATIVO",
    atualizadoEm: "2026-11-24T23:30:00-03:00",
  } as const;

  await repository.saveCustomers([blocked, inactive], undefined, lease);

  const rows = await database.customer.findMany({
    where: { erpCode: { in: ["C0003", "C0010"] } },
    orderBy: { erpCode: "asc" },
  });
  expect(rows).toEqual([
    {
      erpCode: "C0003",
      companyName: "Synthetic Installer",
      cnpj: "44555666000199",
      city: "Maceio",
      state: "AL",
      segment: "Instaladora",
      creditLimitCents: 60_000_000,
      sellerCode: "V05",
      registeredOn: new Date("2026-12-01T00:00:00.000Z"),
      status: "INATIVO",
      erpUpdatedAt: new Date("2026-11-25T02:30:00.000Z"),
    },
    {
      erpCode: "C0010",
      companyName: "Synthetic Retailer",
      cnpj: "11222333000181",
      city: "Natal",
      state: "RN",
      segment: "Revenda",
      creditLimitCents: 1_100_000,
      sellerCode: "V03",
      registeredOn: new Date("2025-01-31T00:00:00.000Z"),
      status: "BLOQUEADO",
      erpUpdatedAt: new Date("2026-11-24T13:00:00.000Z"),
    },
  ]);

  const codes = (await repository.findCustomers()).map(
    (customer) => customer.erpCode,
  );
  expect(codes.filter((code) => code === "C0003" || code === "C0010")).toEqual([
    "C0003",
    "C0010",
  ]);
  expect(codes).toEqual([...codes].sort());
});

it("resumes the next product page independently of the customer checkpoint", async () => {
  if (!postgres) throw new Error("Database was not started.");
  const db = connectedDatabase();
  const writer = createErpSyncRepository(db);
  const customerCheckpoint = { updatedSince: null, nextPage: 5 };
  const productCheckpoint = {
    updatedSince: new Date("2026-11-24T12:00:00.000Z"),
    nextPage: 2,
  };
  const product = {
    codigo: "P00091",
    descricao: "Synthetic lamp",
    categoria: "Iluminacao",
    unidade: "UN",
    precoTabelaCentavos: 1_250,
    ativo: true,
    atualizadoEm: "2026-11-24T12:30:00Z",
  };
  const readDatabase = createDatabase(postgres.url);
  try {
    await db.syncState.create({
      data: { resource: "customers", ...customerCheckpoint },
    });
    await writer.saveProducts([product], productCheckpoint);

    const reader = createErpSyncRepository(readDatabase);
    expect(await reader.findProducts()).toContainEqual({
      erpCode: product.codigo,
      listPriceCents: product.precoTabelaCentavos,
      active: product.ativo,
    });
    expect(await reader.findCheckpoint("customers")).toEqual(
      customerCheckpoint,
    );
    expect(await reader.findCheckpoint("products")).toEqual(productCheckpoint);
  } finally {
    try {
      await db.$transaction([
        db.product.deleteMany({ where: { erpCode: product.codigo } }),
        db.syncState.deleteMany({
          where: { resource: { in: ["customers", "products"] } },
        }),
      ]);
    } finally {
      await readDatabase.$disconnect();
    }
  }
});

it("keeps one product per ERP code and replaces its price on replay", async () => {
  const repository = createErpSyncRepository(connectedDatabase());
  const activeProduct = {
    codigo: "P00001",
    descricao: "Synthetic cable 2.5 mm",
    categoria: "Cabos",
    unidade: "RL",
    precoTabelaCentavos: 18_990,
    ativo: true,
    atualizadoEm: "2026-11-24T09:00:00-03:00",
  };
  const inactiveProduct = {
    codigo: "P00002",
    descricao: "Synthetic breaker 20 A",
    categoria: "Disjuntores",
    unidade: "UN",
    precoTabelaCentavos: 2_450,
    ativo: false,
    atualizadoEm: "2026-11-24T09:05:00-03:00",
  };
  const repriced = {
    ...activeProduct,
    precoTabelaCentavos: 19_990,
    atualizadoEm: "2026-11-24T10:00:00-03:00",
  };

  await repository.saveProducts([activeProduct, inactiveProduct]);
  await repository.saveProducts([activeProduct, inactiveProduct]);
  await repository.saveProducts([repriced]);
  await repository.saveProducts([repriced]);

  expect(await repository.findProducts()).toEqual([
    { erpCode: "P00001", listPriceCents: 19_990, active: true },
    { erpCode: "P00002", listPriceCents: 2_450, active: false },
  ]);
});

it("stores every product field", async () => {
  const database = connectedDatabase();
  const repository = createErpSyncRepository(database);

  await repository.saveProducts([
    {
      codigo: "P00010",
      descricao: "Synthetic LED panel 24 W",
      categoria: "Iluminacao",
      unidade: "CX",
      precoTabelaCentavos: 7_450,
      ativo: true,
      atualizadoEm: "2026-11-24T23:45:00-03:00",
    },
  ]);

  expect(
    await database.product.findUnique({ where: { erpCode: "P00010" } }),
  ).toEqual({
    erpCode: "P00010",
    description: "Synthetic LED panel 24 W",
    category: "Iluminacao",
    unit: "CX",
    listPriceCents: 7_450,
    active: true,
    erpUpdatedAt: new Date("2026-11-25T02:45:00.000Z"),
  });
});

it("resumes the next receivable page independently of customers and products", async () => {
  if (!postgres) throw new Error("Database was not started.");
  const db = connectedDatabase();
  const writer = createErpSyncRepository(db);
  const customers = { updatedSince: null, nextPage: 5 };
  const products = {
    updatedSince: new Date("2026-11-20T12:00:00Z"),
    nextPage: 3,
  };
  const receivables = {
    updatedSince: new Date("2026-11-23T12:00:00Z"),
    nextPage: 2,
  };
  const title = {
    numero: 900291,
    cliente: "C0002",
    pedidoErp: 42091,
    parcela: "1/1",
    valorCentavos: 15_250,
    emissao: "2026-11-23",
    vencimento: "2026-12-23",
    pagamento: null,
    status: "EM_ABERTO",
    atualizadoEm: "2026-11-24T09:30:00Z",
  } as const;
  const readDatabase = createDatabase(postgres.url);
  try {
    await db.syncState.createMany({
      data: [
        { resource: "customers", ...customers },
        { resource: "products", ...products },
      ],
    });
    await writer.saveReceivables([title], receivables);

    const reader = createErpSyncRepository(readDatabase);
    expect(await reader.findReceivables()).toContainEqual({
      erpNumber: title.numero,
      amountCents: title.valorCentavos,
      paidOn: null,
      status: title.status,
    });
    expect(await reader.findCheckpoint("customers")).toEqual(customers);
    expect(await reader.findCheckpoint("products")).toEqual(products);
    expect(await reader.findCheckpoint("receivables")).toEqual(receivables);
  } finally {
    try {
      await db.$transaction([
        db.receivable.deleteMany({ where: { erpNumber: title.numero } }),
        db.syncState.deleteMany({
          where: { resource: { in: ["customers", "products", "receivables"] } },
        }),
      ]);
    } finally {
      await readDatabase.$disconnect();
    }
  }
});

it("keeps one receivable per ERP number and records its payment on replay", async () => {
  const repository = createErpSyncRepository(connectedDatabase());
  const open = {
    numero: 900101,
    cliente: "C0002",
    pedidoErp: 41001,
    parcela: "1/2",
    valorCentavos: 250_000,
    emissao: "2026-10-05",
    vencimento: "2026-11-04",
    pagamento: null,
    status: "EM_ABERTO",
    atualizadoEm: "2026-11-01T08:00:00-03:00",
  } as const;
  const paid = {
    numero: 900102,
    cliente: "C0002",
    pedidoErp: 41001,
    parcela: "2/2",
    valorCentavos: 250_000,
    emissao: "2026-10-05",
    vencimento: "2026-12-04",
    pagamento: "2026-11-20",
    status: "PAGO",
    atualizadoEm: "2026-11-20T16:00:00-03:00",
  } as const;
  const nowPaid = {
    ...open,
    pagamento: "2026-11-24",
    status: "PAGO",
    atualizadoEm: "2026-11-24T10:00:00-03:00",
  } as const;

  await repository.saveReceivables([open, paid]);
  await repository.saveReceivables([open, paid]);
  await repository.saveReceivables([nowPaid]);
  await repository.saveReceivables([nowPaid]);

  expect(await repository.findReceivables()).toEqual([
    {
      erpNumber: 900101,
      amountCents: 250_000,
      paidOn: new Date("2026-11-24T00:00:00.000Z"),
      status: "PAGO",
    },
    {
      erpNumber: 900102,
      amountCents: 250_000,
      paidOn: new Date("2026-11-20T00:00:00.000Z"),
      status: "PAGO",
    },
  ]);
});

it("stores every receivable field, including overdue titles of customers not yet copied", async () => {
  const database = connectedDatabase();
  const repository = createErpSyncRepository(database);

  await repository.saveReceivables([
    {
      numero: 900201,
      cliente: "C9999",
      pedidoErp: 42001,
      parcela: "3/3",
      valorCentavos: 75_050,
      emissao: "2026-10-31",
      vencimento: "2026-11-30",
      pagamento: null,
      status: "VENCIDO",
      atualizadoEm: "2026-11-30T23:59:00-03:00",
    },
  ]);

  expect(
    await database.customer.findUnique({ where: { erpCode: "C9999" } }),
  ).toBeNull();
  expect(
    await database.receivable.findUnique({ where: { erpNumber: 900201 } }),
  ).toEqual({
    erpNumber: 900201,
    customerCode: "C9999",
    erpOrderNumber: 42001,
    installment: "3/3",
    amountCents: 75_050,
    issuedOn: new Date("2026-10-31T00:00:00.000Z"),
    dueOn: new Date("2026-11-30T00:00:00.000Z"),
    paidOn: null,
    status: "VENCIDO",
    erpUpdatedAt: new Date("2026-12-01T02:59:00.000Z"),
  });
});

describe("customer seller history", () => {
  const detectedAt = Date.parse("2026-11-26T09:15:00.000Z");
  const servedByV01 = {
    ...customer,
    vendedor: "V01",
    atualizadoEm: "2026-11-20T10:00:00-03:00",
  } as const;

  function historyRepository() {
    return createErpSyncRepository(connectedDatabase(), () => detectedAt);
  }

  it("records one change with both sellers, the ERP time and the detection time", async () => {
    const repository = historyRepository();
    const lease = await holdLease();
    const before = { ...servedByV01, codigo: "C0301" };
    const after = {
      ...before,
      vendedor: "V02",
      atualizadoEm: "2026-11-25T16:14:00-03:00",
    };

    await repository.saveCustomers([before], undefined, lease);
    await repository.saveCustomers([after], undefined, lease);

    expect(await repository.findSellerChanges("C0301")).toEqual([
      {
        customerCode: "C0301",
        previousSellerCode: "V01",
        newSellerCode: "V02",
        erpChangedAt: new Date("2026-11-25T19:14:00.000Z"),
        detectedAt: new Date(detectedAt),
      },
    ]);
    expect(
      await connectedDatabase().customer.findUnique({
        where: { erpCode: "C0301" },
        select: { sellerCode: true },
      }),
    ).toEqual({ sellerCode: "V02" });
  });

  it("does not record the change again when the same page is replayed", async () => {
    const repository = historyRepository();
    const lease = await holdLease();
    const before = { ...servedByV01, codigo: "C0302" };
    const after = {
      ...before,
      vendedor: "V02",
      atualizadoEm: "2026-11-25T16:14:00-03:00",
    };

    await repository.saveCustomers([before], undefined, lease);
    await repository.saveCustomers([after], undefined, lease);
    await repository.saveCustomers([after], undefined, lease);
    await repository.saveCustomers([after], undefined, lease);

    expect(await repository.findSellerChanges("C0302")).toHaveLength(1);
  });

  it("records both changes when a seller change is reverted with the same ERP modification time", async () => {
    const repository = historyRepository();
    const lease = await holdLease();
    const before = { ...servedByV01, codigo: "C0306" };
    const toV02 = {
      ...before,
      vendedor: "V02",
      atualizadoEm: "2026-11-25T16:14:00-03:00",
    };
    const backToV01 = { ...toV02, vendedor: "V01" };
    try {
      await repository.saveCustomers([before], undefined, lease);
      await repository.saveCustomers([toV02], undefined, lease);

      await expect(
        repository.saveCustomers(
          [backToV01],
          { updatedSince: null, nextPage: 2 },
          lease,
        ),
      ).resolves.toBeUndefined();

      expect(await repository.findCheckpoint("customers")).toEqual({
        updatedSince: null,
        nextPage: 2,
      });
      expect(
        await connectedDatabase().customer.findUnique({
          where: { erpCode: "C0306" },
          select: { sellerCode: true },
        }),
      ).toEqual({ sellerCode: "V01" });
      expect(
        (await repository.findSellerChanges("C0306")).map(
          ({ previousSellerCode, newSellerCode }) => [
            previousSellerCode,
            newSellerCode,
          ],
        ),
      ).toEqual([
        ["V01", "V02"],
        ["V02", "V01"],
      ]);
    } finally {
      await connectedDatabase().syncState.deleteMany({
        where: { resource: "customers" },
      });
    }
  });

  it("records no change when the page that carries it fails", async () => {
    const repository = historyRepository();
    const lease = await holdLease();
    const before = { ...servedByV01, codigo: "C0303" };
    const after = {
      ...before,
      vendedor: "V02",
      atualizadoEm: "2026-11-25T16:14:00-03:00",
    };
    const outOfRange = {
      ...servedByV01,
      codigo: "C0304",
      limiteCreditoCentavos: 3_000_000_000,
    };
    await repository.saveCustomers([before], undefined, lease);

    await expect(
      repository.saveCustomers([after, outOfRange], undefined, lease),
    ).rejects.toThrow(/out of range/);

    expect(await repository.findSellerChanges("C0303")).toEqual([]);
    expect(
      await connectedDatabase().customer.findUnique({
        where: { erpCode: "C0303" },
        select: { sellerCode: true },
      }),
    ).toEqual({ sellerCode: "V01" });
  });

  it("records no change for a customer copied for the first time", async () => {
    const repository = historyRepository();
    const lease = await holdLease();

    await repository.saveCustomers(
      [{ ...servedByV01, codigo: "C0305" }],
      undefined,
      lease,
    );

    expect(await repository.findSellerChanges("C0305")).toEqual([]);
  });
});

it("keeps seller changes without a unique key other than the primary key", async () => {
  const indexes = await connectedDatabase().$queryRaw<
    { name: string; definition: string }[]
  >`
    SELECT indexname AS name, indexdef AS definition
    FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'customer_seller_changes'
  `;

  expect(
    indexes
      .filter(({ definition }) => definition.startsWith("CREATE UNIQUE INDEX"))
      .map(({ name }) => name),
  ).toEqual(["customer_seller_changes_pkey"]);
  expect(indexes.map(({ definition }) => definition)).toContainEqual(
    expect.stringMatching(
      /^CREATE INDEX \S+ ON (?:public\.)?customer_seller_changes USING btree \(customer_code\)$/,
    ),
  );
});

describe("synchronization run records", () => {
  const runProduct = {
    codigo: "P00401",
    descricao: "Synthetic run product",
    categoria: "Cabos",
    unidade: "UN",
    precoTabelaCentavos: 990,
    ativo: true,
    atualizadoEm: "2026-11-28T12:00:00Z",
  } as const;
  const roundStart = new Date("2026-11-28T14:00:00.000Z");

  async function runTableExists(): Promise<boolean> {
    const rows = await connectedDatabase().$queryRaw<{ present: boolean }[]>`
      SELECT to_regclass('public.sync_runs') IS NOT NULL AS present
    `;
    return rows[0]?.present === true;
  }

  async function clean(): Promise<void> {
    const db = connectedDatabase();
    if (await runTableExists()) await db.$executeRaw`DELETE FROM sync_runs`;
    await db.$transaction([
      db.customer.deleteMany({ where: { erpCode: { startsWith: "C04" } } }),
      db.product.deleteMany({ where: { erpCode: "P00401" } }),
      db.syncState.deleteMany(),
      db.erpSyncStatus.deleteMany(),
      db.erpSyncLease.deleteMany(),
    ]);
  }

  beforeEach(clean);
  afterEach(clean);

  it("creates the sync_runs table", async () => {
    expect(await runTableExists()).toBe(true);
  });

  it("opens a running synchronization record with no end and zero counts", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    const lease = await holdLease("round-a", roundStart);

    const id = await repository.openRun(roundStart, lease);

    expect(await repository.listRuns({ page: 1, pageSize: 20 })).toEqual({
      items: [
        {
          id,
          kind: "erp_sync",
          startedAt: roundStart,
          endedAt: null,
          result: "running",
          failureKind: null,
          failureHttpStatus: null,
          customersSaved: 0,
          productsSaved: 0,
          receivablesSaved: 0,
          rateLimitWaits: 0,
          outageRetries: 0,
        },
      ],
      total: 1,
    });
  });

  it("counts the records of each saved page and rolls the count back with a failed page", async () => {
    const db = connectedDatabase();
    const repository = createErpSyncRepository(db);
    const lease = await holdLease("round-a", roundStart);
    const id = await repository.openRun(roundStart, lease);
    const checkpoint = { updatedSince: null, nextPage: 2 };

    await repository.saveCustomers(
      [
        { ...customer, codigo: "C0401" },
        { ...customer, codigo: "C0402" },
      ],
      checkpoint,
      lease,
      undefined,
      id,
    );
    await repository.saveProducts(
      [runProduct],
      checkpoint,
      lease,
      undefined,
      id,
    );
    await repository.saveCustomers([], checkpoint, lease, undefined, id);
    try {
      await db.$executeRaw`
        ALTER TABLE sync_state ADD CONSTRAINT test_reject_run_page
        CHECK (resource <> 'customers' OR next_page <> 3)
      `;
      await expect(
        repository.saveCustomers(
          [{ ...customer, codigo: "C0403" }],
          { ...checkpoint, nextPage: 3 },
          lease,
          undefined,
          id,
        ),
      ).rejects.toThrow(/test_reject_run_page/);
    } finally {
      await db.$executeRaw`ALTER TABLE sync_state DROP CONSTRAINT IF EXISTS test_reject_run_page`;
    }

    const { items } = await repository.listRuns({ page: 1, pageSize: 20 });
    expect(items).toMatchObject([
      { id, customersSaved: 2, productsSaved: 1, receivablesSaved: 0 },
    ]);
  });

  it("closes the record with the round result in the same transaction as the status", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    const lease = await holdLease("round-a", roundStart);
    const id = await repository.openRun(roundStart, lease);
    await repository.saveProducts(
      [runProduct],
      { updatedSince: null, nextPage: 2 },
      lease,
      undefined,
      id,
    );
    const endedAt = new Date("2026-11-28T14:04:00.000Z");

    await repository.recordOutcome(
      {
        outcome: "failed",
        at: endedAt,
        failureKind: "rate_limited",
        cooldownUntil: new Date("2026-11-28T15:00:00.000Z"),
      },
      lease,
      undefined,
      { id, rateLimitWaits: 2, outageRetries: 1, failureHttpStatus: 429 },
    );

    expect(
      (await repository.listRuns({ page: 1, pageSize: 20 })).items,
    ).toMatchObject([
      {
        id,
        endedAt,
        result: "failed",
        failureKind: "rate_limited",
        failureHttpStatus: 429,
        productsSaved: 1,
        rateLimitWaits: 2,
        outageRetries: 1,
      },
    ]);
    expect(await repository.findStatus()).toMatchObject({
      lastOutcome: "failed",
      lastFailureKind: "rate_limited",
    });
  });

  it("leaves both the record and the status unchanged when closing the record fails", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    const lease = await holdLease("round-a", roundStart);
    const id = await repository.openRun(roundStart, lease);

    await expect(
      repository.recordOutcome(
        { outcome: "completed", at: new Date("2026-11-28T14:04:00.000Z") },
        lease,
        undefined,
        { id, rateLimitWaits: -1, outageRetries: 0 },
      ),
    ).rejects.toThrow();

    expect(
      (await repository.listRuns({ page: 1, pageSize: 20 })).items,
    ).toMatchObject([{ id, result: "running", endedAt: null }]);
    expect(await repository.findStatus()).toBeNull();
  });

  it("closes an earlier running sync record as abandoned when a new round opens and keeps it closed", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    const first = await repository.openRun(
      roundStart,
      await holdLease("round-a", roundStart),
    );
    const takeoverAt = new Date("2026-11-28T15:00:00.000Z");
    const takeoverLease = await holdLease("round-b", takeoverAt);
    const takeoverRepository = createErpSyncRepository(
      connectedDatabase(),
      () => takeoverAt.getTime(),
    );

    const second = await takeoverRepository.openRun(takeoverAt, takeoverLease);
    await takeoverRepository.recordOutcome(
      { outcome: "completed", at: new Date("2026-11-28T15:01:00.000Z") },
      takeoverLease,
      undefined,
      { id: first, rateLimitWaits: 0, outageRetries: 0 },
    );

    expect(
      (await repository.listRuns({ page: 1, pageSize: 20 })).items,
    ).toMatchObject([
      { id: second, result: "running", endedAt: null },
      {
        id: first,
        result: "interrupted",
        failureKind: "abandoned",
        endedAt: takeoverAt,
      },
    ]);
  });

  it("leaves a running history load untouched and lists it with sync records", async () => {
    expect(await runTableExists()).toBe(true);
    const db = connectedDatabase();
    const repository = createErpSyncRepository(db);
    await db.$executeRaw`
      INSERT INTO sync_runs (kind, started_at, result)
      VALUES ('history_load', ${new Date("2026-11-28T13:00:00.000Z")}, 'running')
    `;

    const id = await repository.openRun(
      roundStart,
      await holdLease("round-a", roundStart),
    );

    const listed = await repository.listRuns({ page: 1, pageSize: 20 });
    expect(listed.total).toBe(2);
    expect(listed.items).toMatchObject([
      { id, kind: "erp_sync", result: "running" },
      { kind: "history_load", result: "running", endedAt: null },
    ]);
  });

  it("rejects negative counts", async () => {
    expect(await runTableExists()).toBe(true);
    await expect(
      connectedDatabase().$executeRaw`
        INSERT INTO sync_runs (kind, started_at, result, customers_saved)
        VALUES ('erp_sync', ${roundStart}, 'running', -1)
      `,
    ).rejects.toThrow();
  });

  it("lists records newest first, then by creation order, one page at a time", async () => {
    expect(await runTableExists()).toBe(true);
    const db = connectedDatabase();
    const repository = createErpSyncRepository(db);
    const starts = [
      "2026-11-28T10:00:00.000Z",
      "2026-11-28T12:00:00.000Z",
      "2026-11-28T11:00:00.000Z",
      "2026-11-28T12:00:00.000Z",
      "2026-11-28T09:00:00.000Z",
    ];
    for (const start of starts) {
      await db.$executeRaw`
        INSERT INTO sync_runs (kind, started_at, result)
        VALUES ('erp_sync', ${new Date(start)}, 'completed')
      `;
    }
    const all = await repository.listRuns({ page: 1, pageSize: 20 });
    const ids = all.items.map((run) => run.id);

    const second = await repository.listRuns({ page: 2, pageSize: 2 });
    const beyond = await repository.listRuns({ page: 4, pageSize: 2 });

    expect(all.items.map((run) => run.startedAt.toISOString())).toEqual([
      "2026-11-28T12:00:00.000Z",
      "2026-11-28T12:00:00.000Z",
      "2026-11-28T11:00:00.000Z",
      "2026-11-28T10:00:00.000Z",
      "2026-11-28T09:00:00.000Z",
    ]);
    expect(ids[0]).toBeGreaterThan(ids[1] ?? Number.POSITIVE_INFINITY);
    expect(second).toEqual({ items: all.items.slice(2, 4), total: 5 });
    expect(beyond).toEqual({ items: [], total: 5 });
  });
});

describe("a wait recorded by a customer refresh", () => {
  const status = {
    id: 1,
    lastSucceededAt: new Date("2026-11-24T11:00:00.000Z"),
    lastAttemptAt: new Date("2026-11-24T11:00:00.000Z"),
    lastOutcome: "completed" as const,
    lastFailureKind: null,
    cooldownUntil: null,
  };

  beforeEach(async () => {
    await connectedDatabase().erpSyncStatus.deleteMany();
  });

  function storedStatus() {
    return connectedDatabase().erpSyncStatus.findUnique({ where: { id: 1 } });
  }

  it("extends the cooldown and leaves the round's own fields unchanged", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    await connectedDatabase().erpSyncStatus.create({ data: status });
    const lease = await holdLease();
    const until = new Date(leaseStart.getTime() + 30_000);

    await repository.extendCooldown(until, lease);

    expect(await storedStatus()).toEqual({ ...status, cooldownUntil: until });
  });

  it("never shortens a longer wait already recorded", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    const longer = new Date(leaseStart.getTime() + 600_000);
    await connectedDatabase().erpSyncStatus.create({
      data: { ...status, cooldownUntil: longer },
    });
    const lease = await holdLease();

    await repository.extendCooldown(
      new Date(leaseStart.getTime() + 30_000),
      lease,
    );

    expect(await storedStatus()).toMatchObject({ cooldownUntil: longer });
  });

  it("records nothing when no round has run yet", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    const lease = await holdLease();

    await repository.extendCooldown(
      new Date(leaseStart.getTime() + 30_000),
      lease,
    );

    expect(await storedStatus()).toBeNull();
  });

  it("refuses to record the wait for another holder of the lease", async () => {
    const repository = createErpSyncRepository(connectedDatabase());
    await connectedDatabase().erpSyncStatus.create({ data: status });
    await holdLease("a-round");

    await expect(
      repository.extendCooldown(new Date(leaseStart.getTime() + 30_000), {
        owner: "a-refresh",
        at: leaseStart,
      }),
    ).rejects.toBeInstanceOf(LeaseLostError);
    expect(await storedStatus()).toEqual(status);
  });
});

describe("a customer refresh write that passes its deadline (S3-40)", () => {
  const code = "C0095";
  const previous = { ...customer, codigo: code };
  const refreshed = { ...previous, limiteCreditoCentavos: 7_000_000 };
  const kept = {
    numero: 900301,
    cliente: code,
    pedidoErp: 43001,
    parcela: "1/1",
    valorCentavos: 100_000,
    emissao: "2026-10-10",
    vencimento: "2026-11-10",
    pagamento: null,
    status: "EM_ABERTO",
    atualizadoEm: "2026-11-01T08:00:00-03:00",
  } as const;
  const added = { ...kept, numero: 900302 };
  const refreshedAt = new Date("2026-11-24T11:00:00.000Z");

  /**
   * The repository clock reads `start` once, when the write asks for a
   * connection, and then runs `lateByMs` ahead: the connection came late.
   */
  function lateClock(lateByMs: number) {
    const start = Date.now();
    let first = true;
    return {
      deadlineMs: start + 4_000,
      now: () => {
        if (first) {
          first = false;
          return start;
        }
        return Date.now() + lateByMs;
      },
    };
  }

  async function storedRecord() {
    const db = connectedDatabase();
    return {
      customer: await db.customer.findUnique({ where: { erpCode: code } }),
      titles: await db.receivable.findMany({
        where: { customerCode: code },
        orderBy: { erpNumber: "asc" },
      }),
      refresh: await db.customerRefresh.findUnique({
        where: { customerCode: code },
      }),
    };
  }

  /**
   * 'slow' sleeps 1.5 s on the new title, 'slow-long' 3 s; 'slow-each' sleeps
   * 0.5 s on every new title; 'refuse' fails any title write.
   */
  async function onTitleWrite(
    action: "slow" | "slow-long" | "slow-each" | "refuse",
  ) {
    await connectedDatabase().$executeRawUnsafe(`
      CREATE FUNCTION s340_late_write() RETURNS trigger AS $$
      BEGIN
        IF NEW.customer_code = '${code}' THEN
          IF TG_ARGV[0] = 'refuse' THEN
            RAISE EXCEPTION 's340 title written after the deadline';
          ELSIF TG_ARGV[0] = 'slow-each' THEN
            IF NEW.erp_number <> ${String(kept.numero)} THEN
              PERFORM pg_sleep(0.5);
            END IF;
          ELSIF NEW.erp_number = ${String(added.numero)} THEN
            PERFORM pg_sleep(CASE WHEN TG_ARGV[0] = 'slow-long' THEN 3 ELSE 1.5 END);
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await connectedDatabase().$executeRawUnsafe(`
      CREATE TRIGGER s340_late_write BEFORE INSERT OR UPDATE ON receivables
      FOR EACH ROW EXECUTE FUNCTION s340_late_write('${action}')`);
  }

  beforeEach(async () => {
    const db = connectedDatabase();
    const lease = await holdLease("seed-round");
    const seeder = createErpSyncRepository(db);
    await seeder.saveCustomers([previous], undefined, lease);
    await seeder.saveReceivables([kept]);
    await db.customerRefresh.create({
      data: { customerCode: code, attemptedAt: refreshedAt, refreshedAt },
    });
    await db.erpSyncLease.deleteMany();
  });

  afterEach(async () => {
    const db = connectedDatabase();
    await db.$executeRawUnsafe(
      "DROP TRIGGER IF EXISTS s340_late_write ON receivables",
    );
    await db.$executeRawUnsafe("DROP FUNCTION IF EXISTS s340_late_write()");
    await db.$transaction([
      db.receivable.deleteMany({ where: { customerCode: code } }),
      db.customerRefresh.deleteMany({ where: { customerCode: code } }),
      db.customerSellerChange.deleteMany({ where: { customerCode: code } }),
      db.customer.deleteMany({ where: { erpCode: code } }),
    ]);
  });

  it.each([
    {
      when: "the write ends after the deadline",
      lateByMs: 3_000,
      action: "slow" as const,
    },
    {
      when: "the transaction starts after the deadline",
      lateByMs: 5_000,
      action: "refuse" as const,
    },
  ])(
    "rolls back and keeps the previous record when $when",
    async ({ lateByMs, action }) => {
      const before = await storedRecord();
      const lease = await holdLease("a-refresh");
      const clock = lateClock(lateByMs);
      const repository = createErpSyncRepository(
        connectedDatabase(),
        clock.now,
      );
      await onTitleWrite(action);

      await expect(
        repository.saveCustomerRefresh(
          refreshed,
          [added],
          new Date(leaseStart.getTime() + 1_000),
          lease,
          clock.deadlineMs,
        ),
      ).rejects.toBeInstanceOf(SyncDeadlineError);

      expect(await storedRecord()).toEqual(before);
      expect(before.customer).toMatchObject({ creditLimitCents: 5_000_000 });
      expect(before.titles.map(({ erpNumber }) => erpNumber)).toEqual([
        kept.numero,
      ]);
      expect(before.refresh).toMatchObject({ refreshedAt });
    },
  );

  it("stops a statement at the deadline when the connection came late (S3-50)", async () => {
    const before = await storedRecord();
    const lease = await holdLease("a-refresh");
    // The connection arrives with about 1.2 s of the budget left, and the
    // new title takes 3 s: the write must be cut at the deadline.
    const clock = lateClock(2_800);
    const repository = createErpSyncRepository(connectedDatabase(), clock.now);
    await onTitleWrite("slow-long");

    const startedAt = Date.now();
    await expect(
      repository.saveCustomerRefresh(
        refreshed,
        [added],
        new Date(leaseStart.getTime() + 1_000),
        lease,
        clock.deadlineMs,
      ),
    ).rejects.toBeInstanceOf(SyncDeadlineError);
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(2_000);
    expect(await storedRecord()).toEqual(before);
  });

  it("stops between statements at the deadline when the connection came late (S3-50)", async () => {
    const before = await storedRecord();
    const lease = await holdLease("a-refresh");
    // About 1.2 s of the budget is left and each of the nine new titles takes
    // 0.5 s: no statement is slow enough to hit its own limit, but together
    // they pass the deadline, so the write must be abandoned at the deadline.
    const clock = lateClock(2_800);
    const repository = createErpSyncRepository(connectedDatabase(), clock.now);
    await onTitleWrite("slow-each");

    const startedAt = Date.now();
    await expect(
      repository.saveCustomerRefresh(
        refreshed,
        Array.from({ length: 10 }, (_, index) => ({
          ...added,
          numero: kept.numero + index,
        })),
        new Date(leaseStart.getTime() + 1_000),
        lease,
        clock.deadlineMs,
      ),
    ).rejects.toBeInstanceOf(SyncDeadlineError);
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(2_000);
    expect(await storedRecord()).toEqual(before);
  });
});
