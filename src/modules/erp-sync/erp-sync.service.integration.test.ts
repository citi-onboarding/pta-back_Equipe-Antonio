import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Client } from "pg";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { createErpClient } from "../../shared/erp/erp-client.js";
import { createErpSyncRepository } from "./erp-sync.repository.js";
import { createErpSyncService } from "./erp-sync.service.js";

let postgres: TestPostgres;
let database: Database;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

beforeEach(async () => {
  await database.$transaction([
    database.customer.deleteMany(),
    database.customerSellerChange.deleteMany(),
    database.product.deleteMany(),
    database.receivable.deleteMany(),
    database.syncState.deleteMany(),
    database.erpSyncStatus.deleteMany(),
    database.erpSyncLease.deleteMany(),
    database.syncRun.deleteMany(),
  ]);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

const customer = {
  codigo: "C0098",
  razaoSocial: "Synthetic Round Customer",
  cnpj: "00000000000191",
  cidade: "Recife",
  uf: "PE",
  segmento: "Revenda",
  limiteCreditoCentavos: 123_456,
  vendedor: "V01",
  dataCadastro: "2026-10-01",
  status: "ATIVO",
  atualizadoEm: "2026-11-25T12:00:00Z",
};
const product = {
  codigo: "P00098",
  descricao: "Synthetic Round Product",
  categoria: "Cabos",
  unidade: "UN",
  precoTabelaCentavos: 2_345,
  ativo: true,
  atualizadoEm: "2026-11-25T12:00:00Z",
};
const receivable = {
  numero: 900298,
  cliente: customer.codigo,
  pedidoErp: 42098,
  parcela: "1/1",
  valorCentavos: 6_789,
  emissao: "2026-11-25",
  vencimento: "2026-12-25",
  pagamento: null,
  status: "EM_ABERTO",
  atualizadoEm: "2026-11-25T12:00:00Z",
};

function page(data: unknown[], number = 1, pages = 1) {
  return Response.json({
    dados: data,
    pagina: number,
    tamanho: 1,
    total: pages,
    totalPaginas: pages,
  });
}

function service(
  transport: typeof fetch,
  now: () => number,
  repository = createErpSyncRepository(database, now),
) {
  return Promise.resolve(
    createErpSyncService({
      client: createErpClient({
        baseUrl: "https://erp.example.test",
        apiKey: "synthetic-key",
        fetch: transport,
      }),
      repository,
      now,
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
    }),
  );
}

function expireBeforeScanning(start: number) {
  let clock = start;
  const now = () => clock;
  const repository = createErpSyncRepository(database, now);
  let statusReads = 0;
  return {
    now,
    repository: {
      ...repository,
      async findStatus(deadlineMs?: number) {
        const status = await repository.findStatus(deadlineMs);
        statusReads += 1;
        if (statusReads === 2) clock = start + 290_000;
        return status;
      },
    },
  };
}

it("does not complete a scan whose changing pages omit a customer", async () => {
  const first = { ...customer, codigo: "C0071" };
  const omitted = { ...customer, codigo: "C0072" };
  const last = { ...customer, codigo: "C0073" };
  const requests: number[] = [];
  let listingChanged = false;
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    if (url.pathname !== "/v1/clientes") return Promise.resolve(page([]));
    const number = Number(url.searchParams.get("pagina"));
    requests.push(number);
    if (!listingChanged) {
      listingChanged = true;
      return Promise.resolve(page([first], 1, 3));
    }
    // The first record disappears. The remaining records shift back one page.
    return Promise.resolve(page([last], number, 2));
  };

  const result = await (await service(transport, Date.now)).run();

  expect(result).toEqual({ status: "interrupted" });
  expect(requests).toEqual([1, 2]);
  expect(
    await database.customer.findUnique({ where: { erpCode: omitted.codigo } }),
  ).toBeNull();
  expect(
    await database.erpSyncStatus.findUnique({ where: { id: 1 } }),
  ).toMatchObject({ lastSucceededAt: null });
  expect(
    await createErpSyncRepository(database).findSyncState("customers"),
  ).toMatchObject({ completedSince: null });
});

it("copies every page of all resources in the initial round", async () => {
  const requests: string[] = [];
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    const number = Number(url.searchParams.get("pagina"));
    requests.push(url.pathname + ":" + String(number));
    expect(url.searchParams.has("atualizadoDesde")).toBe(false);
    const data =
      url.pathname === "/v1/clientes"
        ? { ...customer, codigo: "C009" + String(number) }
        : url.pathname === "/v1/produtos"
          ? { ...product, codigo: "P0009" + String(number) }
          : { ...receivable, numero: 900290 + number };
    return Promise.resolve(page([data], number, 2));
  };
  const round = await service(transport, Date.now);
  expect(await round.run()).toMatchObject({ status: "completed" });
  expect(requests).toEqual([
    "/v1/clientes:1",
    "/v1/clientes:2",
    "/v1/produtos:1",
    "/v1/produtos:2",
    "/v1/titulos:1",
    "/v1/titulos:2",
  ]);
  expect(await database.customer.count()).toBe(2);
  expect(await database.product.count()).toBe(2);
  expect(await database.receivable.count()).toBe(2);
});

it("ends a round while a later customer page waits on a PostgreSQL lock", async () => {
  // Seed the stored customer under a lease of its own, then free the lease
  // so the round below takes its turn as it would in production.
  const seeder = createErpSyncRepository(database);
  const seedAt = new Date();
  expect(
    await seeder.acquireLease(
      "seed",
      seedAt,
      new Date(seedAt.getTime() + 60_000),
    ),
  ).toBe(true);
  await seeder.saveCustomers(
    [{ ...customer, codigo: "C0099", status: "ATIVO" }],
    undefined,
    { owner: "seed", at: seedAt },
  );
  await seeder.releaseLease("seed");
  const blocker = new Client({ connectionString: postgres.url });
  await blocker.connect();
  await blocker.query("BEGIN");
  await blocker.query(
    "SELECT erp_code FROM customers WHERE erp_code = $1 FOR UPDATE",
    ["C0099"],
  );

  const requests: number[] = [];
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    if (url.pathname !== "/v1/clientes") return Promise.resolve(page([]));
    const number = Number(url.searchParams.get("pagina"));
    requests.push(number);
    const item =
      number === 1
        ? customer
        : { ...customer, codigo: "C0099", limiteCreditoCentavos: 999_999 };
    return Promise.resolve(page([item], number, 2));
  };
  const round = createErpSyncService({
    client: createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic-key",
      fetch: transport,
    }),
    repository: createErpSyncRepository(database),
    now: Date.now,
    maxDurationMs: 1_000,
    overlapMs: 1_000,
    pageSize: 1,
  });
  const run = round.run();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      run,
      new Promise<"late">((resolve) => {
        timer = setTimeout(() => {
          resolve("late");
        }, 2_500);
      }),
    ]);
    expect(result).not.toBe("late");
    expect(result).not.toEqual({ status: "completed" });
    expect(requests).toEqual([1, 2]);
    expect(await database.customer.count()).toBe(2);
    expect(
      await database.syncState.findUnique({ where: { resource: "customers" } }),
    ).toMatchObject({
      nextPage: 2,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await blocker.query("ROLLBACK");
    await blocker.end();
    await run.catch(() => undefined);
  }
  expect(
    await database.customer.findUnique({ where: { erpCode: "C0099" } }),
  ).toMatchObject({ creditLimitCents: customer.limiteCreditoCentavos });
});

it("uses the prior round boundary with overlap and replays an incremental update", async () => {
  const started = Date.now();
  let now = started;
  let roundNumber = 0;
  const filters: (string | null)[] = [];
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    filters.push(url.searchParams.get("atualizadoDesde"));
    const data =
      url.pathname === "/v1/clientes"
        ? {
            ...customer,
            limiteCreditoCentavos: roundNumber ? 987_654 : 123_456,
          }
        : url.pathname === "/v1/produtos"
          ? product
          : receivable;
    return Promise.resolve(page([data]));
  };
  const round = await service(transport, () => now);
  await round.run();
  roundNumber = 1;
  now += 60_000;
  await round.run();
  expect(filters.slice(0, 3)).toEqual([null, null, null]);
  // Customers are read in full on every round; the others stay incremental.
  expect(filters.slice(3)).toEqual([
    null,
    ...Array(2).fill(new Date(started - 1_000).toISOString()),
  ]);
  now += 60_000;
  await round.run();
  expect(await database.customer.count()).toBe(1);
  expect(
    await database.customer.findUnique({ where: { erpCode: customer.codigo } }),
  ).toMatchObject({ creditLimitCents: 987_654 });
});

it("records a seller change whose ERP modification time did not change", async () => {
  const started = Date.now();
  let now = started;
  let seller = "V01";
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    const since = url.searchParams.get("atualizadoDesde");
    const data =
      url.pathname === "/v1/clientes"
        ? { ...customer, vendedor: seller }
        : url.pathname === "/v1/produtos"
          ? product
          : receivable;
    // Like the ERP, return only records modified since the filter.
    const visible =
      since === null || Date.parse(data.atualizadoEm) >= Date.parse(since);
    return Promise.resolve(visible ? page([data]) : page([], 1, 0));
  };
  const round = await service(transport, () => now);
  expect(await round.run()).toEqual({ status: "completed" });

  seller = "V02";
  now += 60_000;
  expect(await round.run()).toEqual({ status: "completed" });

  expect(
    await database.customer.findUnique({
      where: { erpCode: customer.codigo },
      select: { sellerCode: true },
    }),
  ).toEqual({ sellerCode: "V02" });
  expect(
    await database.customerSellerChange.findMany({
      where: { customerCode: customer.codigo },
      select: { previousSellerCode: true, newSellerCode: true },
    }),
  ).toEqual([{ previousSellerCode: "V01", newSellerCode: "V02" }]);
});

it("resumes an interrupted page using a new service instance", async () => {
  const requests: number[] = [];
  let fail = true;
  const transport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    if (url.pathname !== "/v1/clientes") return Promise.resolve(page([]));
    const number = Number(url.searchParams.get("pagina"));
    requests.push(number);
    if (number === 2 && fail)
      return Promise.resolve(new Response(null, { status: 500 }));
    return Promise.resolve(
      page([{ ...customer, codigo: "C009" + String(number) }], number, 2),
    );
  };
  expect(await (await service(transport, Date.now)).run()).toEqual({
    status: "failed",
    kind: "unexpected",
  });
  expect(await database.customer.count()).toBe(1);
  expect(
    await createErpSyncRepository(database).findCheckpoint("customers"),
  ).toMatchObject({ nextPage: 2 });
  fail = false;
  expect(await (await service(transport, Date.now)).run()).toMatchObject({
    status: "completed",
  });
  expect(requests).toEqual([1, 2, 2]);
  expect(await database.customer.count()).toBe(2);
});

it("stops before requesting a page when the round budget is exhausted", async () => {
  const start = Date.now();
  let requests = 0;
  const transport: typeof fetch = () => {
    requests += 1;
    return Promise.resolve(page([customer], 1, 2));
  };
  const timed = expireBeforeScanning(start);
  const timedRound = await service(transport, timed.now, timed.repository);
  expect(await timedRound.run()).toMatchObject({ status: "interrupted" });
  expect(await database.customer.count()).toBe(0);
  expect(requests).toBe(0);
});

function emptyRound(): typeof fetch {
  return () => Promise.resolve(page([]));
}

it("records the finish time of a completed round as the last success", async () => {
  const finishedAt = Date.now();
  const round = await service(emptyRound(), () => finishedAt);

  expect(await round.run()).toEqual({ status: "completed" });

  const status = await createErpSyncRepository(database).findStatus();
  expect(status).toMatchObject({
    lastSucceededAt: new Date(finishedAt),
    lastAttemptAt: new Date(finishedAt),
    lastOutcome: "completed",
    lastFailureKind: null,
    cooldownUntil: null,
  });
});

it("keeps the last success when a later round runs out of time", async () => {
  const firstFinish = Date.now();
  await (await service(emptyRound(), () => firstFinish)).run();

  const secondStart = firstFinish + 3_600_000;
  const timed = expireBeforeScanning(secondStart);
  const timedRound = await service(emptyRound(), timed.now, timed.repository);

  expect(await timedRound.run()).toEqual({ status: "interrupted" });
  expect(await createErpSyncRepository(database).findStatus()).toMatchObject({
    lastSucceededAt: new Date(firstFinish),
    lastOutcome: "interrupted",
  });
});

it("records a rejected key as a failed round without touching the last success", async () => {
  const attemptAt = Date.now();
  const rejected: typeof fetch = () =>
    Promise.resolve(
      Response.json(
        { title: "Invalid key", status: 401 },
        {
          status: 401,
          headers: { "Content-Type": "application/problem+json" },
        },
      ),
    );

  expect(await (await service(rejected, () => attemptAt)).run()).toEqual({
    status: "failed",
    kind: "rejected_credentials",
  });
  expect(await createErpSyncRepository(database).findStatus()).toMatchObject({
    lastSucceededAt: null,
    lastAttemptAt: new Date(attemptAt),
    lastOutcome: "failed",
    lastFailureKind: "rejected_credentials",
    cooldownUntil: null,
  });
});

it("keeps a long rate-limit delay across invocations and skips the ERP until it ends", async () => {
  const start = Date.now();
  let limited = true;
  let requests = 0;
  const transport: typeof fetch = () => {
    requests += 1;
    return Promise.resolve(
      limited
        ? new Response(null, { status: 429, headers: { "Retry-After": "600" } })
        : page([]),
    );
  };

  expect(await (await service(transport, () => start)).run()).toEqual({
    status: "failed",
    kind: "rate_limited",
  });
  expect(requests).toBe(1);
  expect(await createErpSyncRepository(database).findStatus()).toMatchObject({
    lastOutcome: "failed",
    lastFailureKind: "rate_limited",
    cooldownUntil: new Date(start + 600_000),
  });

  limited = false;
  expect(await (await service(transport, () => start + 60_000)).run()).toEqual({
    status: "cooling_down",
    until: new Date(start + 600_000),
  });
  expect(requests).toBe(1);

  expect(await (await service(transport, () => start + 600_000)).run()).toEqual(
    { status: "completed" },
  );
  expect(requests).toBeGreaterThan(1);
  expect(await createErpSyncRepository(database).findStatus()).toMatchObject({
    lastSucceededAt: new Date(start + 600_000),
    lastOutcome: "completed",
    cooldownUntil: null,
  });
});

it.each([
  {
    scenario: "an undocumented ERP status",
    transport: () => Promise.resolve(new Response(null, { status: 500 })),
    kind: "unexpected",
  },
  {
    scenario: "a transport failure",
    transport: () => Promise.reject(new TypeError("fetch failed")),
    kind: "unexpected",
  },
])(
  "records $scenario as an unexpected failure",
  async ({ transport, kind }) => {
    const attemptAt = Date.now();

    expect(await (await service(transport, () => attemptAt)).run()).toEqual({
      status: "failed",
      kind,
    });
    expect(await createErpSyncRepository(database).findStatus()).toMatchObject({
      lastOutcome: "failed",
      lastFailureKind: kind,
      lastSucceededAt: null,
    });
  },
);

function gate() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    opened,
    open: () => {
      open();
    },
  };
}

it("lets only one of two overlapping rounds contact the ERP", async () => {
  const hold = gate();
  let requests = 0;
  const transport: typeof fetch = async () => {
    requests += 1;
    if (requests === 1) await hold.opened;
    return page([]);
  };

  const first = (await service(transport, Date.now)).run();
  await vi.waitFor(() => {
    expect(requests).toBe(1);
  });

  expect(await (await service(transport, Date.now)).run()).toEqual({
    status: "already_running",
  });
  expect(requests).toBe(1);

  hold.open();
  expect(await first).toEqual({ status: "completed" });
  expect(await database.erpSyncLease.count()).toBe(0);
});

it("reports a second trigger as already running while the round holds the lease row lock", async () => {
  // The running round locks the lease row inside each page transaction
  // (assertLease). A page write slower than the lock wait used to turn a
  // second trigger into a 55P03 lock timeout and an HTTP 500.
  const blocker = new Client({ connectionString: postgres.url });
  await blocker.connect();
  let requests = 0;
  try {
    await blocker.query(
      "INSERT INTO erp_sync_lease (id, owner, expires_at) VALUES (1, 'running-round', now() + interval '5 minutes')",
    );
    await blocker.query("BEGIN");
    await blocker.query("UPDATE erp_sync_lease SET owner = owner WHERE id = 1");

    const result = await (
      await service(() => {
        requests += 1;
        return Promise.resolve(page([]));
      }, Date.now)
    ).run();

    expect(result).toEqual({ status: "already_running" });
    expect(requests).toBe(0);
  } finally {
    await blocker.query("ROLLBACK").catch(() => undefined);
    await blocker.end();
  }
});

it("lets a round take over an expired lease and stops the abandoned round from writing", async () => {
  const start = Date.now();
  const hold = gate();
  let abandonedRequests = 0;
  const abandonedTransport: typeof fetch = async (input) => {
    const url = new URL(new Request(input).url);
    if (url.pathname === "/v1/clientes") {
      abandonedRequests += 1;
      await hold.opened;
      return page([{ ...customer, codigo: "C0081" }]);
    }
    return page([]);
  };
  const takeoverTransport: typeof fetch = (input) => {
    const url = new URL(new Request(input).url);
    return Promise.resolve(
      url.pathname === "/v1/clientes"
        ? page([{ ...customer, codigo: "C0082" }])
        : page([]),
    );
  };

  const abandoned = (await service(abandonedTransport, () => start)).run();
  await vi.waitFor(() => {
    expect(abandonedRequests).toBe(1);
  });

  const takeoverAt = start + 400_000;
  expect(
    await (await service(takeoverTransport, () => takeoverAt)).run(),
  ).toEqual({ status: "completed" });

  hold.open();
  expect(await abandoned).toEqual({ status: "failed", kind: "lease_lost" });

  const codes = (await database.customer.findMany()).map((row) => row.erpCode);
  expect(codes).toEqual(["C0082"]);
  expect(await createErpSyncRepository(database).findStatus()).toMatchObject({
    lastSucceededAt: new Date(takeoverAt),
    lastOutcome: "completed",
  });
  expect(
    await createErpSyncRepository(database).findCheckpoint("customers"),
  ).toMatchObject({ nextPage: 1 });
});

describe("synchronization run records with the real ERP client", () => {
  const sentinelKey = "sentinel-team-key-7781";
  const sentinelToken = "sentinel-session-token-7781";
  const sentinelCustomer = "Sentinel Customer Name 7781";

  /** A round whose client and service share a fake clock and wait. */
  function recordedRound(
    transport: typeof fetch,
    clock: { now: number },
    apiKey = "synthetic-key",
  ) {
    const now = () => clock.now;
    const wait = (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    };
    return createErpSyncService({
      client: createErpClient({
        baseUrl: "https://erp.example.test",
        apiKey,
        fetch: transport,
        now,
        wait,
      }),
      repository: createErpSyncRepository(database, now),
      now,
      wait,
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
    });
  }

  async function runRecords() {
    return (
      await createErpSyncRepository(database).listRuns({
        page: 1,
        pageSize: 20,
      })
    ).items;
  }

  /** Customers come from `customerAnswer`; products and receivables are empty. */
  function erp(
    customerAnswer: (page: number, call: number) => Response,
  ): typeof fetch {
    let calls = 0;
    return (input) => {
      const url = new URL(new Request(input).url);
      if (url.pathname !== "/v1/clientes") return Promise.resolve(page([]));
      calls += 1;
      return Promise.resolve(
        customerAnswer(Number(url.searchParams.get("pagina")), calls),
      );
    };
  }

  it("records a completed round after waiting for the rate limit", async () => {
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };
    const transport = erp((_page, call) =>
      call === 1
        ? new Response(null, { status: 429, headers: { "Retry-After": "1" } })
        : page([customer]),
    );

    expect(await recordedRound(transport, clock).run()).toEqual({
      status: "completed",
    });
    expect(await runRecords()).toMatchObject([
      {
        kind: "erp_sync",
        result: "completed",
        failureKind: null,
        failureHttpStatus: null,
        customersSaved: 1,
        rateLimitWaits: 1,
        outageRetries: 0,
        startedAt: new Date("2026-11-28T14:00:00Z"),
        endedAt: new Date("2026-11-28T14:00:01Z"),
      },
    ]);
  });

  it("records a completed round after an outage clears", async () => {
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };
    const transport = erp((_page, call) =>
      call === 1 ? new Response(null, { status: 503 }) : page([customer]),
    );

    expect(await recordedRound(transport, clock).run()).toEqual({
      status: "completed",
    });
    expect(await runRecords()).toMatchObject([
      {
        result: "completed",
        customersSaved: 1,
        rateLimitWaits: 0,
        outageRetries: 1,
      },
    ]);
  });

  it("records a failed round with the outage code and keeps the pages saved before it", async () => {
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };
    const transport = erp((number) =>
      number === 1
        ? page([customer], 1, 2)
        : new Response(null, { status: 503 }),
    );

    expect(await recordedRound(transport, clock).run()).toEqual({
      status: "failed",
      kind: "unavailable",
    });
    // Each of the service's three attempts includes the client's own retry.
    expect(await runRecords()).toMatchObject([
      {
        result: "failed",
        failureKind: "unavailable",
        failureHttpStatus: 503,
        customersSaved: 1,
        outageRetries: 5,
      },
    ]);
    expect(
      (await database.customer.findMany()).map((row) => row.erpCode),
    ).toEqual([customer.codigo]);
  });

  it("records a failed round when the rate limit outlives it and keeps the cooldown", async () => {
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };
    const transport = erp((number) =>
      number === 1
        ? page([customer], 1, 2)
        : new Response(null, {
            status: 429,
            headers: { "Retry-After": "36000" },
          }),
    );

    expect(await recordedRound(transport, clock).run()).toEqual({
      status: "failed",
      kind: "rate_limited",
    });
    expect(await runRecords()).toMatchObject([
      {
        result: "failed",
        failureKind: "rate_limited",
        failureHttpStatus: 429,
        customersSaved: 1,
        rateLimitWaits: 0,
      },
    ]);
    expect(
      (await createErpSyncRepository(database).findStatus())?.cooldownUntil,
    ).toEqual(new Date(Date.parse("2026-11-28T14:00:00Z") + 36_000_000));
  });

  it("keeps one record per round and leaves the earlier one unchanged", async () => {
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };
    const transport = erp(() => page([customer]));

    await recordedRound(transport, clock).run();
    const [first] = await runRecords();
    clock.now = Date.parse("2026-11-28T15:00:00Z");
    await recordedRound(transport, clock).run();

    const records = await runRecords();
    expect(records).toHaveLength(2);
    expect(records[1]).toEqual(first);
    expect(records[0]).toMatchObject({
      result: "completed",
      startedAt: new Date("2026-11-28T15:00:00Z"),
    });
  });

  it("closes the record left open by a crashed round when the next round starts", async () => {
    const crashedAt = new Date("2026-11-28T13:00:00Z");
    const repository = createErpSyncRepository(database);
    expect(
      await repository.acquireLease(
        "crashed-round",
        crashedAt,
        new Date(crashedAt.getTime() + 1_000),
      ),
    ).toBe(true);
    const crashed = await repository.openRun(crashedAt, {
      owner: "crashed-round",
      at: crashedAt,
    });
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };

    expect(
      await recordedRound(
        erp(() => page([customer])),
        clock,
      ).run(),
    ).toEqual({ status: "completed" });

    expect(await runRecords()).toMatchObject([
      { result: "completed" },
      {
        id: crashed,
        result: "interrupted",
        failureKind: "abandoned",
        endedAt: new Date("2026-11-28T14:00:00Z"),
      },
    ]);
  });

  it("keeps no key, token, body or customer data in the record of a failed round", async () => {
    const clock = { now: Date.parse("2026-11-28T14:00:00Z") };
    const transport = erp(
      () =>
        new Response(
          JSON.stringify({
            title: "Rejected",
            detail: `key ${sentinelKey} token ${sentinelToken} for ${sentinelCustomer}`,
          }),
          {
            status: 401,
            headers: {
              "Content-Type": "application/problem+json",
              "X-Echo": sentinelToken,
            },
          },
        ),
    );

    expect(await recordedRound(transport, clock, sentinelKey).run()).toEqual({
      status: "failed",
      kind: "rejected_credentials",
    });

    const records = await runRecords();
    expect(records).toMatchObject([
      {
        result: "failed",
        failureKind: "rejected_credentials",
        failureHttpStatus: 401,
      },
    ]);
    const stored = JSON.stringify(
      await database.$queryRaw`SELECT * FROM sync_runs`,
    );
    for (const sentinel of [sentinelKey, sentinelToken, sentinelCustomer]) {
      expect(stored).not.toContain(sentinel);
    }
  });
});
