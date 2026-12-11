import { randomBytes } from "node:crypto";

import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { fakeCustomerErp } from "../../tests/support/fake-customer-erp.js";
import { fakeErp, gate } from "../../tests/support/fake-orders-erp.js";
import { createTestSession } from "../../tests/support/test-sessions.js";
import { customerRefreshUserRateLimitType } from "../modules/customers/customers.schemas.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";
import { createErpSyncRound } from "./create-erp-sync-round.js";

const minuteMs = 60_000;
// Card S3-42: the ERP allows about 20 calls per minute for the whole company.
const erpQuotaPerMinute = 20;
// A customer refresh reads the customer and one page of titles (the fake
// measures it below); paged titles or retries cost more, until the ERP's 429.
const callsPerRefresh = 2;
// S3-42 D2 (Antonio, 2026-12-11): five refreshes per user per minute, so one
// user's typical burst stays under the shared quota.
const userRefreshLimit = 5;
const start = Date.parse("2026-12-07T13:05:00Z");
const sellerCode = "Synthetic quota seller";
const cronSecret = randomBytes(32).toString("hex");
const roundOperations = [
  "/v1/clientes",
  "/v1/produtos",
  "/v1/titulos",
  "/v1/pedidos",
];

let postgres: TestPostgres | undefined;
let database: Database;
let nowMs: number;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

beforeEach(async () => {
  nowMs = start;
  await database.erpSyncLease.deleteMany();
  await database.erpSyncStatus.deleteMany();
  await database.erpOrderCountState.deleteMany();
  await database.syncState.deleteMany();
  await database.syncRun.deleteMany();
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function setup(
  beforeRoundAnswer: () => Promise<void> = () => Promise.resolve(),
) {
  const calls: { operation: string; minute: number }[] = [];
  const customerErp = fakeCustomerErp(sellerCode);
  const ordersErp = fakeErp();
  ordersErp.setCustomerSeller(sellerCode);
  const customerCalls: typeof calls = [];
  const orderCalls: typeof calls = [];
  function record(fetcher: typeof fetch, ledger: typeof calls): typeof fetch {
    return (input, init) => {
      const outgoing = new Request(input, init);
      ledger.push({
        operation: `${outgoing.method} ${new URL(outgoing.url).pathname}`,
        minute: Math.floor(nowMs / minuteMs),
      });
      return fetcher(input, init);
    };
  }
  const roundFetch: typeof fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({
      operation: url.pathname,
      minute: Math.floor(nowMs / minuteMs),
    });
    await beforeRoundAnswer();
    return Response.json({
      dados: [],
      pagina: Number(url.searchParams.get("pagina")),
      tamanho: Number(url.searchParams.get("tamanho")),
      total: 0,
      totalPaginas: 0,
    });
  };
  vi.stubGlobal("fetch", roundFetch);
  const environment = parseEnvironment({
    NODE_ENV: "test",
    DATABASE_URL: postgres?.url,
    LOG_LEVEL: "silent",
    ERP_API_URL: "https://erp.test",
    ERP_API_KEY: "synthetic-erp-key",
    SYNC_CRON_SECRET: cronSecret,
    ERP_ORDER_WRITES: "on",
    ORDER_PRICE_QUOTE_SECRET: "synthetic-quota-order-quote-secret",
  });
  const app = createApp({
    database,
    environment,
    erpSync: {
      runRound: createErpSyncRound(database, environment, { now: () => nowMs }),
    },
    customerRefresh: {
      fetch: record(customerErp.transport, customerCalls),
      now: () => new Date(nowMs),
    },
    orderSubmission: {
      fetch: record(ordersErp.transport, orderCalls),
      now: () => new Date(nowMs),
    },
  });

  return {
    calls,
    customerCalls,
    orderCalls,
    submit(id: string, token: string) {
      return request(app)
        .post(`/api/v1/orders/${id}/submit`)
        .set("Authorization", `Bearer ${token}`);
    },
    customerErp,
    run(headers: Record<string, string>) {
      return request(app).post("/api/v1/erp-sync/run").set(headers);
    },
    refresh(code: string, token: string) {
      return request(app)
        .post(`/api/v1/customers/${code}/refresh`)
        .set("Authorization", `Bearer ${token}`);
    },
  };
}

async function insertCustomer(code: string) {
  await database.customer.create({
    data: {
      erpCode: code,
      companyName: "Synthetic quota customer",
      cnpj: "12.345.678/0001-90",
      city: "Recife",
      state: "PE",
      segment: "Revendas",
      creditLimitCents: 5_000_000,
      sellerCode,
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date(start - minuteMs),
    },
  });
}

function expectRoundsInMinute(
  calls: ReturnType<typeof setup>["calls"],
  count: number,
) {
  expect(calls.map(({ operation }) => operation).sort()).toEqual(
    Array.from({ length: count }, () => roundOperations)
      .flat()
      .sort(),
  );
  expect([...new Set(calls.map(({ minute }) => minute))]).toEqual([
    Math.floor(start / minuteMs),
  ]);
}

it.each(["admin", "scheduler"] as const)(
  "serializes five overlapping %s attempts and applies origin-specific limits after release",
  async (origin) => {
    const entered = gate();
    const resume = gate();
    const { calls, run } = setup(async () => {
      entered.open();
      await resume.opened;
    });
    const admin = await createTestSession(database, { role: "ADMIN" });
    const headers: Record<string, string> =
      origin === "admin"
        ? { Authorization: `Bearer ${admin.token}` }
        : { "X-Sync-Secret": cronSecret };
    const active = run(headers).then((response) => response);
    try {
      await Promise.race([
        entered.opened,
        active.then(({ status }) => {
          throw new Error(`Round answered ${status} before calling the ERP`);
        }),
      ]);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const blocked = await run(headers).expect(409);
        expect(blocked.body).toEqual({ status: "already_running" });
      }
      expect(
        await database.syncRun.count({ where: { result: "running" } }),
      ).toBe(1);
      expect(calls).toHaveLength(1);
    } finally {
      resume.open();
      await active;
    }

    expect(await active).toMatchObject({
      status: 200,
      body: { status: "completed" },
    });
    expect(await database.erpSyncLease.count()).toBe(0);
    const expectedRounds = origin === "admin" ? 1 : 2;
    const next = await run(headers).expect(origin === "admin" ? 429 : 200);
    if (origin === "admin") {
      expect(next.headers["retry-after"]).toBe("300");
    } else {
      expect(next.body).toEqual({ status: "completed" });
    }
    expect(
      await database.syncRun.count({ where: { result: "completed" } }),
    ).toBe(expectedRounds);
    expectRoundsInMinute(calls, expectedRounds);
  },
);

it("lets the next scheduler beat run after a burst during a customer refresh", async () => {
  const entered = gate();
  const resume = gate();
  const { calls, customerCalls, customerErp, refresh, run } = setup();
  const seller = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const codes = ["QBURST1", "QBURST2", "QBURST3"];
  for (const code of codes) await insertCustomer(code);
  customerErp.holdBefore(async () => {
    entered.open();
    await resume.opened;
  });
  const headers = { "X-Sync-Secret": cronSecret };
  const active = refresh("QBURST1", seller.token).then((response) => response);
  try {
    await Promise.race([
      entered.opened,
      active.then(({ status }) => {
        throw new Error(`Refresh answered ${status} before calling the ERP`);
      }),
    ]);
    const [round] = await Promise.all([
      run(headers).expect(409),
      refresh("QBURST2", seller.token).expect(503),
      refresh("QBURST3", seller.token).expect(503),
    ]);
    expect(round.body).toEqual({ status: "already_running" });
    expect(await database.erpSyncLease.count()).toBe(1);
    expect(calls).toEqual([]);
    expect(customerCalls).toEqual([
      {
        operation: "GET /v1/clientes/QBURST1",
        minute: Math.floor(start / minuteMs),
      },
    ]);
  } finally {
    resume.open();
    await active;
  }

  expect((await active).status).toBe(200);
  expect(customerErp.calls).toEqual(["/v1/clientes/QBURST1", "/v1/titulos"]);
  expect(await database.erpSyncLease.count()).toBe(0);

  nowMs += 30 * minuteMs;
  const next = await run(headers).expect(200);
  expect(next.body).toEqual({ status: "completed" });
  expect(calls.map(({ operation }) => operation).sort()).toEqual(
    [...roundOperations].sort(),
  );
  expect([...new Set(calls.map(({ minute }) => minute))]).toEqual([
    Math.floor(nowMs / minuteMs),
  ]);
  expect(await database.erpSyncLease.count()).toBe(0);
});

it("lets the scheduler run once a turn that was never released expires", async () => {
  const { calls, run } = setup();
  const headers = { "X-Sync-Secret": cronSecret };
  // A refresh whose instance died while holding the turn (leaseMs = 60 s).
  const stale = {
    id: 1,
    owner: "a-vanished-refresh",
    expiresAt: new Date(nowMs + minuteMs),
  };
  await database.erpSyncLease.create({ data: stale });

  nowMs += minuteMs - 1;
  const blocked = await run(headers).expect(409);
  expect(blocked.body).toEqual({ status: "already_running" });
  expect(calls).toEqual([]);
  expect(await database.erpSyncLease.findMany()).toEqual([stale]);

  nowMs += 1;
  const recovered = await run(headers).expect(200);
  expect(recovered.body).toEqual({ status: "completed" });
  expect(calls.map(({ operation }) => operation).sort()).toEqual(
    [...roundOperations].sort(),
  );
  expect(await database.erpSyncLease.count()).toBe(0);
});

async function quotaCustomers(prefix: string, count: number) {
  const codes = Array.from(
    { length: count },
    (_, index) => `${prefix}${index + 1}`,
  );
  for (const code of codes) await insertCustomer(code);
  return codes;
}

it("measures the three ERP flows and the reach of a persisted upstream wait", async () => {
  const {
    calls,
    customerCalls,
    orderCalls,
    customerErp,
    run,
    refresh,
    submit,
  } = setup();
  const seller = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const secondSeller = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const cooldownUser = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const headers = { "X-Sync-Secret": cronSecret };
  const codes = await quotaCustomers("QWAIT", 12);
  await insertCustomer("C0010");
  await database.product.create({
    data: {
      erpCode: "QPROD",
      description: "Synthetic quota product",
      category: "Cabos",
      unit: "UN",
      listPriceCents: 1_890,
      active: true,
      erpUpdatedAt: new Date(start),
    },
  });
  async function draft() {
    return database.order.create({
      data: {
        customerCode: "C0010",
        createdByUserId: seller.userId,
        sellerCode,
        status: "DRAFT",
        totalCents: 3_780,
        items: {
          create: {
            productCode: "QPROD",
            quantity: 2,
            unitPriceCents: 1_890,
            needsReview: false,
          },
        },
      },
    });
  }
  const firstOrder = await draft();
  const secondOrder = await draft();
  const recoveryOrder = await draft();

  await run(headers).expect(200);
  // Ten refreshes in the minute, from two users within their own limit.
  for (const [index, code] of codes.slice(0, 10).entries()) {
    const user = index < userRefreshLimit ? seller : secondSeller;
    await refresh(code, user.token).expect(200);
  }
  await submit(firstOrder.id, seller.token).expect(200);

  customerErp.answerWith(
    () =>
      new Response("{}", {
        status: 429,
        headers: { "Retry-After": "60" },
      }),
  );
  await refresh("QWAIT11", cooldownUser.token).expect(503);
  const until = new Date(start + minuteMs);
  expect(
    await database.erpSyncStatus.findUniqueOrThrow({ where: { id: 1 } }),
  ).toMatchObject({ cooldownUntil: until });

  const blockedRound = await run(headers).expect(200);
  expect(blockedRound.body).toEqual({
    status: "cooling_down",
    until: until.toISOString(),
  });
  await refresh("QWAIT12", cooldownUser.token).expect(503);
  expectRoundsInMinute(calls, 1);
  expect(customerCalls.map(({ operation }) => operation)).toEqual([
    ...codes
      .slice(0, 10)
      .flatMap((code) => [`GET /v1/clientes/${code}`, "GET /v1/titulos"]),
    "GET /v1/clientes/QWAIT11",
  ]);
  const submissionOperations = [
    "GET /v1/clientes/C0010",
    "GET /v1/titulos",
    "POST /v1/pedidos",
  ];
  expect(orderCalls.map(({ operation }) => operation)).toEqual(
    submissionOperations,
  );

  // S3-42 D1 (Antonio, 2026-12-11): an order submission does not wait for the
  // recorded ERP wait; the A1 and A2 limits keep quota for it (ADR-0019).
  await submit(secondOrder.id, seller.token).expect(200);
  expect(orderCalls.map(({ operation }) => operation)).toEqual([
    ...submissionOperations,
    ...submissionOperations,
  ]);
  const firstMinute = [...calls, ...customerCalls, ...orderCalls];
  expect(firstMinute).toHaveLength(
    roundOperations.length + 10 * 2 + 1 + 2 * submissionOperations.length,
  );
  expect([...new Set(firstMinute.map(({ minute }) => minute))]).toEqual([
    Math.floor(start / minuteMs),
  ]);

  nowMs = until.getTime();
  customerErp.answerWith(() => undefined);
  const resumed = await run(headers).expect(200);
  expect(resumed.body).toEqual({ status: "completed" });
  await refresh("QWAIT12", cooldownUser.token).expect(200);
  await submit(recoveryOrder.id, seller.token).expect(200);
  expect(orderCalls.slice(-submissionOperations.length)).toEqual(
    submissionOperations.map((operation) => ({
      operation,
      minute: Math.floor(nowMs / minuteMs),
    })),
  );
  expect(customerCalls.slice(-2)).toEqual([
    {
      operation: "GET /v1/clientes/QWAIT12",
      minute: Math.floor(nowMs / minuteMs),
    },
    { operation: "GET /v1/titulos", minute: Math.floor(nowMs / minuteMs) },
  ]);
});

it("S3-42-A1 enforces five minutes between session starts", async () => {
  const { calls, run } = setup();
  const admin = await createTestSession(database, { role: "ADMIN" });
  const headers = { Authorization: `Bearer ${admin.token}` };
  const first = await run(headers).expect(200);
  expect(first.body).toEqual({ status: "completed" });
  expect(await database.erpSyncLease.count()).toBe(0);

  nowMs += 5 * minuteMs - 1;
  const otherAdmin = await createTestSession(database, { role: "ADMIN" });
  const next = await run({
    Authorization: `Bearer ${otherAdmin.token}`,
  }).expect(429);
  expect(next.headers["retry-after"]).toBe("1");
  expect({
    completed: await database.syncRun.count({ where: { result: "completed" } }),
    newErpCalls: calls.length - roundOperations.length,
  }).toEqual({ completed: 1, newErpCalls: 0 });
  const scheduled = await run({ "X-Sync-Secret": cronSecret }).expect(200);
  expect(scheduled.body).toEqual({ status: "completed" });

  nowMs += 1;
  const available = await run(headers).expect(200);
  expect(available.body).toEqual({ status: "completed" });
});

it("S3-42-A2 keeps one user's refreshes under the ERP quota without spending another user's", async () => {
  const { customerCalls, refresh, run } = setup();
  const seller = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const otherUser = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const codes = await quotaCustomers("QUSER", userRefreshLimit + 2);
  const over = codes[userRefreshLimit] ?? "";
  for (const code of codes.slice(0, userRefreshLimit))
    await refresh(code, seller.token).expect(200);
  expect(customerCalls).toHaveLength(userRefreshLimit * callsPerRefresh);
  expect(customerCalls.length).toBeLessThan(erpQuotaPerMinute);
  const otherInstance = setup();
  const response = await otherInstance.refresh(over, seller.token);
  const chargedCalls = otherInstance.customerCalls.length;
  await refresh(codes[userRefreshLimit + 1] ?? "", otherUser.token).expect(200);
  const scheduled = await run({ "X-Sync-Secret": cronSecret }).expect(200);
  expect(scheduled.body).toEqual({ status: "completed" });
  expect({
    status: response.status,
    retryAfter: response.headers["retry-after"],
    chargedCalls,
  }).toEqual({ status: 429, retryAfter: "60", chargedCalls: 0 });
  nowMs += minuteMs - 1;
  const stillBlocked = await otherInstance
    .refresh(over, seller.token)
    .expect(429);
  expect(stillBlocked.headers["retry-after"]).toBe("1");
  expect(otherInstance.customerCalls).toHaveLength(0);
  nowMs += 1;
  await otherInstance.refresh(over, seller.token).expect(200);
  expect(otherInstance.customerCalls).toHaveLength(2);
});

it("S3-42-A2 refuses a user over the limit before taking the synchronization turn", async () => {
  const { customerCalls, refresh } = setup();
  const seller = await createTestSession(database, {
    role: "SELLER",
    sellerCode,
  });
  const codes = await quotaCustomers("QTURN", userRefreshLimit + 1);
  const over = codes[userRefreshLimit] ?? "";
  for (const code of codes.slice(0, userRefreshLimit))
    await refresh(code, seller.token).expect(200);
  const callsBefore = customerCalls.length;
  // A round holds the turn: a refused click must not take it from the round.
  const turn = {
    id: 1,
    owner: "a-round",
    expiresAt: new Date(nowMs + minuteMs),
  };
  await database.erpSyncLease.create({ data: turn });

  const response = await refresh(over, seller.token);

  expect({
    status: response.status,
    type: (response.body as { type?: string }).type,
    retryAfter: response.headers["retry-after"],
  }).toEqual({
    status: 429,
    type: customerRefreshUserRateLimitType,
    retryAfter: "60",
  });
  expect(await database.erpSyncLease.findMany()).toEqual([turn]);
  expect(
    await database.customerRefresh.count({ where: { customerCode: over } }),
  ).toBe(0);
  expect(customerCalls).toHaveLength(callsBefore);
});
