import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  fakeCustomerErp,
  type ErpTitle,
} from "../../tests/support/fake-customer-erp.js";
import { captureLog } from "../../tests/support/captured-log.js";
import { gate } from "../../tests/support/fake-orders-erp.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import type { createLogger } from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";
import { createErpSyncRound } from "./create-erp-sync-round.js";

const tooSoonType =
  "https://node-boilerplate.dev/problems/customer-refresh-too-soon";
const seller = "Juliana Freitas";
const start = Date.parse("2026-12-07T13:05:00.000Z");

let postgres: TestPostgres | undefined;
let database: Database | undefined;
const sessions = {} as Record<
  "juliana" | "noCode" | "manager" | "finance" | "admin",
  string
>;
let sequence = 0;
let nowMs = start;

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

function environmentFor(erpConfigured: boolean) {
  if (postgres === undefined) throw new Error("Database was not started.");
  return parseEnvironment({
    NODE_ENV: "test",
    DATABASE_URL: postgres.url,
    LOG_LEVEL: "silent",
    ...(erpConfigured
      ? {
          ERP_API_URL: "https://erp.test",
          ERP_API_KEY: "synthetic-erp-key",
        }
      : {}),
  });
}

/** One running instance of the API; two of them share the database. */
function startInstance(
  erp: ReturnType<typeof fakeCustomerErp>,
  options: {
    logger?: ReturnType<typeof createLogger>;
    erpConfigured?: boolean;
  } = {},
) {
  const { logger, erpConfigured = true } = options;
  const environment = environmentFor(erpConfigured);
  return createApp({
    database: db(),
    environment,
    // The default round reads the real clock and would take over a turn dated
    // by the test clock.
    erpSync: {
      runRound: createErpSyncRound(db(), environment, { now: () => nowMs }),
    },
    ...(logger ? { logger } : {}),
    customerRefresh: { fetch: erp.transport, now: () => new Date(nowMs) },
  });
}

function refresh(
  app: ReturnType<typeof createApp>,
  code: string,
  token = sessions.juliana,
) {
  return request(app)
    .post(`/api/v1/customers/${code}/refresh`)
    .set("Authorization", `Bearer ${token}`);
}

/** A refresh with no session at all. */
function anonymousRefresh(app: ReturnType<typeof createApp>, code: string) {
  return request(app).post(`/api/v1/customers/${code}/refresh`);
}

async function insertCustomer(sellerCode = seller): Promise<string> {
  sequence += 1;
  const code = `R${String(sequence).padStart(4, "0")}`;
  await db().customer.create({
    data: {
      erpCode: code,
      companyName: "Comercial Surubim",
      cnpj: "12.345.678/0001-90",
      city: "Surubim",
      state: "PE",
      segment: "Revendas",
      creditLimitCents: 5_000_000,
      sellerCode,
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-12-07T13:00:00Z"),
    },
  });
  return code;
}

async function createSession(
  role: Role,
  sellerCode: string | null,
): Promise<string> {
  sequence += 1;
  const user = await db().user.create({
    data: {
      email: `${role.toLowerCase()}-${String(sequence)}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await db().session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  return token;
}

function storedCustomer(code: string) {
  return db().customer.findUnique({ where: { erpCode: code } });
}

async function attemptedAt(code: string): Promise<Date[]> {
  const rows = await db().$queryRaw<{ attempted_at: Date }[]>`
    SELECT attempted_at FROM customer_refreshes WHERE customer_code = ${code}`;
  return rows.map((row) => row.attempted_at);
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  sessions.juliana = await createSession("SELLER", seller);
  sessions.noCode = await createSession("SELLER", null);
  sessions.manager = await createSession("MANAGER", null);
  sessions.finance = await createSession("FINANCE", null);
  sessions.admin = await createSession("ADMIN", null);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  nowMs = start;
  await db().customerRefreshUserLimit.deleteMany();
});

describe("usage limit per customer", () => {
  it("refuses a second refresh on another instance until 120 seconds have passed", async () => {
    const erp = fakeCustomerErp(seller);
    const first = startInstance(erp);
    const second = startInstance(erp);
    const code = await insertCustomer();

    await refresh(first, code).expect(200);
    expect(await attemptedAt(code)).toEqual([new Date(start)]);
    const reads = erp.calls.length;

    nowMs = start + 60_000;
    const refused = await refresh(second, code).expect(429);
    expect(refused.type).toBe("application/problem+json");
    expect(refused.body).toMatchObject({ type: tooSoonType, retryAfter: 60 });
    expect(refused.headers["retry-after"]).toBe("60");

    nowMs = start + 119_500;
    const almost = await refresh(second, code).expect(429);
    expect(almost.body).toMatchObject({ retryAfter: 1 });
    expect(erp.calls).toHaveLength(reads);

    nowMs = start + 120_000;
    await refresh(second, code).expect(200);
    expect(erp.calls).toHaveLength(reads * 2);
    expect(await attemptedAt(code)).toEqual([new Date(start + 120_000)]);
  });

  it("honours an attempt stored in the database by no running instance", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    await db().$executeRaw`
      INSERT INTO customer_refreshes (customer_code, attempted_at)
      VALUES (${code}, ${new Date(start - 60_000)})`;

    const refused = await refresh(startInstance(erp), code).expect(429);

    expect(refused.body).toMatchObject({ type: tooSoonType, retryAfter: 60 });
    expect(erp.calls).toEqual([]);
  });

  it("lets only one of two simultaneous requests read the ERP", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();

    const answers = await Promise.all([
      refresh(startInstance(erp), code),
      refresh(startInstance(erp), code),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 429]);
    expect(erp.calls).toEqual([`/v1/clientes/${code}`, "/v1/titulos"]);
  });
});

describe("who can refresh", () => {
  const otherSeller = "Carla Menezes";

  /** The refusal left no trace: no ERP read, no attempt, no change. */
  async function expectUntouched(
    erp: ReturnType<typeof fakeCustomerErp>,
    code: string,
    before: Awaited<ReturnType<typeof storedCustomer>>,
  ) {
    expect(erp.calls).toEqual([]);
    expect(await attemptedAt(code)).toEqual([]);
    expect(await storedCustomer(code)).toEqual(before);
  }

  it.each([
    {
      name: "a seller on another portfolio",
      who: "juliana" as const,
      arrange: () => insertCustomer(otherSeller),
    },
    {
      name: "a seller on a customer they used to serve",
      who: "juliana" as const,
      arrange: async () => {
        const code = await insertCustomer(otherSeller);
        await db().customerSellerChange.create({
          data: {
            customerCode: code,
            previousSellerCode: seller,
            newSellerCode: otherSeller,
            erpChangedAt: new Date("2026-12-01T12:00:00Z"),
            detectedAt: new Date("2026-12-01T13:00:00Z"),
          },
        });
        return code;
      },
    },
    {
      name: "a seller without a seller code",
      who: "noCode" as const,
      arrange: () => insertCustomer(),
    },
    {
      name: "a seller on an unknown code",
      who: "juliana" as const,
      arrange: () => Promise.resolve("UNKNOWN-1"),
    },
    {
      name: "a manager on an unknown code",
      who: "manager" as const,
      arrange: () => Promise.resolve("UNKNOWN-2"),
    },
  ])("answers 404 to $name", async ({ who, arrange }) => {
    const erp = fakeCustomerErp(seller);
    const code = await arrange();
    const before = await storedCustomer(code);

    const refused = await refresh(startInstance(erp), code, sessions[who]);

    expect(refused.status).toBe(404);
    expect(refused.type).toBe("application/problem+json");
    await expectUntouched(erp, code, before);
  });

  it("answers 403 to an administrator and 401 without a session", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    const before = await storedCustomer(code);

    await refresh(app, code, sessions.admin).expect(403);
    await anonymousRefresh(app, code).expect(401);

    await expectUntouched(erp, code, before);
  });
});

function day(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function erpTitle(
  code: string,
  numero: number,
  fields: Partial<ErpTitle> = {},
): ErpTitle {
  return {
    numero,
    cliente: code,
    pedidoErp: 1,
    parcela: "1/1",
    valorCentavos: 600_000,
    emissao: "2026-11-05",
    vencimento: "2026-12-20",
    pagamento: null,
    status: "EM_ABERTO",
    atualizadoEm: "2026-12-07T10:02:00-03:00",
    ...fields,
  };
}

/** The portal's copy of a title, as the last synchronization left it. */
async function storeTitle(title: ErpTitle) {
  await db().receivable.create({
    data: {
      erpNumber: title.numero,
      customerCode: title.cliente,
      erpOrderNumber: title.pedidoErp,
      installment: title.parcela,
      amountCents: title.valorCentavos,
      issuedOn: day(title.emissao),
      dueOn: day(title.vencimento),
      paidOn: null,
      status: title.status,
      erpUpdatedAt: new Date("2026-12-07T13:00:00Z"),
    },
  });
}

describe("what a refresh stores", () => {
  it("S3-40-A3 removes a title omitted by the next complete ERP snapshot", async () => {
    const code = await insertCustomer();
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const removed = erpTitle(code, 95_001);
    const retained = erpTitle(code, 95_002);
    const otherCustomer = await insertCustomer();
    const otherTitle = erpTitle(otherCustomer, 95_003);
    const outsideCoverage = erpTitle(code, 95_004, { emissao: "2026-09-30" });
    await storeTitle(otherTitle);
    erp.setTitles([removed, retained]);
    const original = await refresh(app, code).expect(200);
    expect(original.body).toHaveProperty("titles", [
      expect.objectContaining({ number: retained.numero }),
      expect.objectContaining({ number: removed.numero }),
    ]);

    nowMs += 120_000;
    erp.setTitles([retained]);
    const updated = await refresh(app, code).expect(200);
    expect(updated.body).toMatchObject({
      dataAsOf: new Date(nowMs).toISOString(),
    });
    expect(await readRecord(app, code)).toHaveProperty("titles", [
      expect.objectContaining({
        number: retained.numero,
        amountCents: retained.valorCentavos,
      }),
    ]);

    nowMs += 120_000;
    await storeTitle(outsideCoverage);
    erp.setTitles([]);
    await refresh(app, code).expect(200);
    expect(
      await db().receivable.findMany({
        where: {
          erpNumber: {
            in: [
              removed.numero,
              retained.numero,
              otherTitle.numero,
              outsideCoverage.numero,
            ],
          },
        },
        orderBy: { erpNumber: "asc" },
        select: { erpNumber: true },
      }),
    ).toEqual([
      { erpNumber: otherTitle.numero },
      { erpNumber: outsideCoverage.numero },
    ]);
  });

  it("raises the available credit when the ERP shows a title as paid", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    const open = erpTitle(code, 90_001, { valorCentavos: 1_000_000 });
    const paying = erpTitle(code, 90_002);
    await storeTitle(open);
    await storeTitle(paying);
    erp.setTitles([
      open,
      { ...paying, pagamento: "2026-12-07", status: "PAGO" },
    ]);

    const answer = await refresh(startInstance(erp), code).expect(200);

    expect(answer.body).toMatchObject({
      availableCents: 4_000_000,
      openCents: 1_000_000,
      refreshedAt: new Date(start).toISOString(),
      dataAsOf: new Date(start).toISOString(),
    });
    expect(answer.body).toHaveProperty(
      "titles",
      expect.arrayContaining([
        expect.objectContaining({ number: 90_002, paidOn: "2026-12-07" }),
      ]),
    );
    expect(
      await db().receivable.findUnique({ where: { erpNumber: 90_002 } }),
    ).toMatchObject({ paidOn: day("2026-12-07"), status: "PAGO" });
    expect(
      await db().$queryRaw`
        SELECT attempted_at, refreshed_at FROM customer_refreshes
        WHERE customer_code = ${code}`,
    ).toEqual([
      { attempted_at: new Date(start), refreshed_at: new Date(start) },
    ]);
    expect(
      erp.requests.map(({ method, url, apiKey }) => ({
        method,
        path: url.pathname,
        pageSize: url.searchParams.get("tamanho"),
        apiKey,
      })),
    ).toEqual([
      {
        method: "GET",
        path: `/v1/clientes/${code}`,
        pageSize: null,
        apiKey: "synthetic-erp-key",
      },
      {
        method: "GET",
        path: "/v1/titulos",
        pageSize: "50",
        apiKey: "synthetic-erp-key",
      },
    ]);
  });

  it("lowers the available credit with a new title that fell due yesterday", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    erp.setTitles([
      erpTitle(code, 90_003, {
        valorCentavos: 123_456,
        vencimento: "2026-12-06",
        status: "VENCIDO",
      }),
    ]);

    const answer = await refresh(startInstance(erp), code).expect(200);

    expect(answer.body).toMatchObject({
      availableCents: 4_876_544,
      overdueCents: 123_456,
      overdueReceivables: [
        { number: 90_003, amountCents: 123_456, dueOn: "2026-12-06" },
      ],
    });
    expect(
      await db().receivable.findUnique({ where: { erpNumber: 90_003 } }),
    ).toMatchObject({
      customerCode: code,
      amountCents: 123_456,
      issuedOn: day("2026-11-05"),
      dueOn: day("2026-12-06"),
      paidOn: null,
    });
  });

  it("stores the registration the ERP now has", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    erp.changeCustomer({
      limiteCreditoCentavos: 6_000_000,
      status: "BLOQUEADO",
    });

    const answer = await refresh(startInstance(erp), code).expect(200);

    expect(answer.body).toMatchObject({
      creditLimitCents: 6_000_000,
      status: "BLOQUEADO",
      newOrder: { allowed: false, reasons: ["CUSTOMER_BLOCKED"] },
    });
    expect(await storedCustomer(code)).toMatchObject({
      creditLimitCents: 6_000_000,
      status: "BLOQUEADO",
    });
  });
});

const unavailableType =
  "https://node-boilerplate.dev/problems/customer-refresh-unavailable";

function erpFailure(status: number) {
  return new Response(JSON.stringify({ detail: "synthetic-upstream-secret" }), {
    status,
    headers: {
      "Content-Type": "application/problem+json",
      "Retry-After": "0",
    },
  });
}

function isTitlePage(url: URL, page: number) {
  return (
    url.pathname === "/v1/titulos" &&
    url.searchParams.get("pagina") === String(page)
  );
}

function titlesOf(code: string, count: number, first: number) {
  return Array.from({ length: count }, (_, index) =>
    erpTitle(code, first + index, { valorCentavos: 100 }),
  );
}

/** What the portal stores about one customer. */
async function storedData(code: string) {
  return {
    customer: await storedCustomer(code),
    titles: await db().receivable.findMany({
      where: { customerCode: code },
      orderBy: { erpNumber: "asc" },
    }),
  };
}

async function readRecord(
  app: ReturnType<typeof createApp>,
  code: string,
  token = sessions.juliana,
) {
  const answer = await request(app)
    .get(`/api/v1/customers/${code}`)
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  return answer.body as unknown;
}

describe("when the ERP cannot be used", () => {
  type FakeErp = ReturnType<typeof fakeCustomerErp>;

  it.each<{
    name: string;
    reads: number;
    arrange: (erp: FakeErp, code: string) => void;
  }>([
    {
      name: "answers another customer",
      reads: 1,
      arrange: (erp) => {
        erp.changeCustomer({ codigo: "SOMEONE-ELSE" });
      },
    },
    {
      name: "answers an invalid payload",
      reads: 1,
      arrange: (erp) => {
        erp.changeCustomer({ limiteCreditoCentavos: "a lot" });
      },
    },
    {
      name: "does not know the customer",
      reads: 1,
      arrange: (erp) => {
        erp.answerWith(() => erpFailure(404));
      },
    },
    {
      name: "is down on the customer read",
      reads: 2,
      arrange: (erp) => {
        erp.answerWith(() => erpFailure(503));
      },
    },
    {
      name: "lists a title of another customer",
      reads: 2,
      arrange: (erp) => {
        erp.setTitles([erpTitle("SOMEONE-ELSE", 91_000)]);
      },
    },
    {
      name: "is down on the second page of titles",
      reads: 4,
      arrange: (erp, code) => {
        erp.setTitles(titlesOf(code, 51, 91_100));
        erp.answerWith((url) =>
          isTitlePage(url, 2) ? erpFailure(503) : undefined,
        );
      },
    },
  ])(
    "answers 503 with the stored record and writes nothing when it $name",
    async ({ reads, arrange }) => {
      const erp = fakeCustomerErp(seller);
      const app = startInstance(erp);
      const code = await insertCustomer();
      erp.changeCustomer({ limiteCreditoCentavos: 9_000_000 });
      arrange(erp, code);
      const record = await readRecord(app, code);
      const before = await storedData(code);

      const answer = await refresh(app, code).expect(503);

      expect(answer.type).toBe("application/problem+json");
      expect(answer.body).toMatchObject({ type: unavailableType });
      expect(answer.body).toHaveProperty("record", record);
      expect(erp.calls).toHaveLength(reads);
      expect(await storedData(code)).toEqual(before);

      // The attempt reached the ERP, so the window stays taken.
      nowMs = start + 60_000;
      const again = await refresh(app, code).expect(429);
      expect(again.body).toMatchObject({ retryAfter: 60 });
      expect(erp.calls).toHaveLength(reads);
    },
  );

  it("retains stored titles and freshness when the second ERP page is incomplete", async () => {
    const code = await insertCustomer();
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    erp.setTitles(titlesOf(code, 2, 94_300));
    await refresh(app, code).expect(200);
    const before = await storedData(code);
    const record = await readRecord(app, code);

    nowMs = start + 120_000;
    erp.setTitles(titlesOf(code, 51, 94_400));
    erp.answerWith((url) =>
      isTitlePage(url, 2)
        ? Response.json({
            dados: [],
            pagina: 2,
            tamanho: 50,
            total: 51,
            totalPaginas: 2,
          })
        : undefined,
    );

    const answer = await refresh(app, code).expect(503);
    expect(answer.body).toHaveProperty("record", record);
    expect(await readRecord(app, code)).toEqual(record);
    expect(await storedData(code)).toEqual(before);
  });

  it("answers 503 with the stored record, keeping the window, when it is not configured", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp, { erpConfigured: false });
    const code = await insertCustomer();
    const record = await readRecord(app, code);

    const answer = await refresh(app, code).expect(503);

    expect(answer.body).toMatchObject({ type: unavailableType });
    expect(answer.body).toHaveProperty("record", record);
    expect(await attemptedAt(code)).toEqual([]);
    expect(erp.calls).toEqual([]);
  });

  it.each([
    { read: "customer", page: undefined, first: 91_400 },
    { read: "receivables", page: 2, first: 91_500 },
  ])(
    "logs a failed $read read without the ERP body, the key or customer data",
    async ({ read, page, first }) => {
      const erp = fakeCustomerErp(seller);
      const log = captureLog();
      const app = startInstance(erp, { logger: log.logger });
      const code = await insertCustomer();
      erp.setTitles(titlesOf(code, 51, first));
      erp.answerWith((url) =>
        (page ? isTitlePage(url, page) : url.pathname !== "/v1/titulos")
          ? erpFailure(503)
          : undefined,
      );

      await refresh(app, code).expect(503);

      const written = log.output();
      const failures = written
        .split("\n")
        .filter((line) => line.includes("CUSTOMER_REFRESH_ERP_FAILED"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        level: 40,
        read,
        kind: "unavailable",
        status: 503,
        ...(page ? { page } : {}),
      });
      expect(written).not.toMatch(
        /synthetic-upstream-secret|synthetic-erp-key|Comercial Surubim|12\.345\.678/,
      );
    },
  );
});

describe("reads per refresh", () => {
  it("reads the customer and 3 pages of titles, and stores every title", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    erp.setTitles(titlesOf(code, 101, 92_000));

    await refresh(startInstance(erp), code).expect(200);

    expect(erp.calls).toHaveLength(4);
    expect(await db().receivable.count({ where: { customerCode: code } })).toBe(
      101,
    );
  });

  it("reads 160 titles on four pages and stores every title", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    erp.setTitles(titlesOf(code, 160, 92_200));

    await refresh(startInstance(erp), code).expect(200);

    expect(erp.calls).toHaveLength(5);
    expect(await db().receivable.count({ where: { customerCode: code } })).toBe(
      160,
    );
  });

  it("succeeds when one temporary failure clears on the retry", async () => {
    const erp = fakeCustomerErp(seller);
    const code = await insertCustomer();
    let failures = 0;
    erp.answerWith(() => {
      if (failures > 0) return undefined;
      failures += 1;
      return new Response(null, {
        status: 503,
        headers: { "Retry-After": "1" },
      });
    });

    await refresh(startInstance(erp), code).expect(200);

    expect(erp.calls).toHaveLength(3);
  });

  it("answers 400 to a code of 65 characters and 404 to an unknown code of 64", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);

    await refresh(app, "x".repeat(65), sessions.manager).expect(400);
    await refresh(app, "x".repeat(64), sessions.manager).expect(404);

    expect(erp.calls).toEqual([]);
  });
});

describe("when the database fails", () => {
  it.each([
    { budget: "within", status: 200 },
    { budget: "over", status: 500 },
  ])(
    "preserves atomicity for writes $budget the ten-second budget",
    async ({ budget, status }) => {
      const code = await insertCustomer();
      const erp = fakeCustomerErp(seller);
      const app = startInstance(erp);
      erp.setTitles(titlesOf(code, 1, 97_100));
      await refresh(app, code).expect(200);
      const before = await storedData(code);
      const record = await readRecord(app, code);

      nowMs = start + 120_000;
      erp.changeCustomer({ limiteCreditoCentavos: 7_000_000 });
      erp.setTitles(titlesOf(code, 51, 97_000));
      await db().$executeRawUnsafe(`
      CREATE FUNCTION s340_slow_write() RETURNS trigger AS $$
      BEGIN
        IF NEW.erp_number IN (97000, 97050) OR
           (TG_ARGV[0] = 'over' AND NEW.erp_number IN (97001, 97049)) THEN
          PERFORM pg_sleep(2.65);
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
      try {
        await db().$executeRawUnsafe(`
        CREATE TRIGGER s340_slow_write BEFORE INSERT ON receivables
        FOR EACH ROW EXECUTE FUNCTION s340_slow_write('${budget}')`);
        try {
          await refresh(app, code).expect(status);
        } finally {
          await db().$executeRawUnsafe(
            "DROP TRIGGER s340_slow_write ON receivables",
          );
        }
      } finally {
        await db().$executeRawUnsafe("DROP FUNCTION s340_slow_write()");
      }

      if (status === 500) {
        expect(await storedData(code)).toEqual(before);
        expect(await readRecord(app, code)).toEqual(record);
      } else {
        expect(await readRecord(app, code)).toMatchObject({
          creditLimitCents: 7_000_000,
          dataAsOf: new Date(nowMs).toISOString(),
        });
        const { titles } = await storedData(code);
        expect(titles.map(({ erpNumber }) => erpNumber)).toEqual(
          Array.from({ length: 51 }, (_, index) => 97_000 + index),
        );
      }
    },
  );

  it("S3-40-A2 preserves the entire stored record when the second title batch fails", async () => {
    const code = await insertCustomer();
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const existing = erpTitle(code, 96_000);
    erp.setTitles([existing]);
    await refresh(app, code).expect(200);
    const before = await readRecord(app, code, sessions.manager);
    expect(before).toMatchObject({
      dataAsOf: new Date(start).toISOString(),
      seller,
      creditLimitCents: 5_000_000,
    });
    const originalCustomer = await storedCustomer(code);
    const originalTitles = await db().receivable.findMany({
      where: { customerCode: code },
    });
    nowMs += 120_000;
    erp.changeCustomer({
      limiteCreditoCentavos: 7_000_000,
      vendedor: "Carla Menezes",
      atualizadoEm: "2026-12-07T10:06:00-03:00",
    });
    erp.setTitles(
      Array.from({ length: 120 }, (_, index) =>
        erpTitle(code, 96_000 + index, {
          valorCentavos: 110_000,
        }),
      ),
    );
    await db().$executeRawUnsafe("CREATE SEQUENCE refresh_second_batch");
    try {
      await db().$executeRawUnsafe(`
        CREATE FUNCTION fail_second_title_batch() RETURNS trigger AS $$
        BEGIN
          IF NEW.erp_number = 96050 AND EXISTS (
            SELECT 1 FROM receivables
            WHERE customer_code = NEW.customer_code AND erp_number = 96049
          ) THEN
            PERFORM nextval('refresh_second_batch');
            RAISE EXCEPTION 'Synthetic second batch failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql`);
      try {
        await db().$executeRawUnsafe(`
          CREATE TRIGGER fail_second_title_batch BEFORE INSERT ON receivables
          FOR EACH ROW EXECUTE FUNCTION fail_second_title_batch()`);
        try {
          await refresh(app, code, sessions.manager).expect(500);
          const [failure] = await db().$queryRaw<{ is_called: boolean }[]>`
            SELECT is_called FROM refresh_second_batch`;
          expect(
            failure?.is_called,
            "the second batch failed after the first was written",
          ).toBe(true);
        } finally {
          await db().$executeRawUnsafe(
            "DROP TRIGGER fail_second_title_batch ON receivables",
          );
        }
      } finally {
        await db().$executeRawUnsafe("DROP FUNCTION fail_second_title_batch()");
      }
    } finally {
      await db().$executeRawUnsafe("DROP SEQUENCE refresh_second_batch");
    }
    expect(
      await db().customerRefresh.findUnique({
        where: { customerCode: code },
      }),
    ).toMatchObject({ refreshedAt: new Date(start) });
    expect(await readRecord(app, code, sessions.manager)).toEqual(before);
    expect(await storedCustomer(code)).toEqual(originalCustomer);
    expect(
      await db().receivable.findMany({ where: { customerCode: code } }),
    ).toEqual(originalTitles);
    expect(
      await db().customerSellerChange.count({
        where: { customerCode: code },
      }),
    ).toBe(0);
  });

  it("S3-40-A3 restores an omitted title when dating the refresh fails after its removal", async () => {
    const code = await insertCustomer();
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const kept = erpTitle(code, 97_001);
    const omitted = erpTitle(code, 97_002);
    erp.setTitles([kept, omitted]);
    await refresh(app, code).expect(200);
    const originalTitles = await db().receivable.findMany({
      where: { customerCode: code },
      orderBy: { erpNumber: "asc" },
    });
    expect(originalTitles.map(({ erpNumber }) => erpNumber)).toEqual([
      kept.numero,
      omitted.numero,
    ]);
    nowMs += 120_000;
    erp.setTitles([kept]);
    const reads = erp.calls.length;

    await db().$executeRawUnsafe("CREATE SEQUENCE refresh_title_removed");
    try {
      await db().$executeRawUnsafe(`
        CREATE FUNCTION note_title_removal() RETURNS trigger AS $$
        BEGIN
          PERFORM nextval('refresh_title_removed');
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql`);
      await db().$executeRawUnsafe(`
        CREATE FUNCTION fail_refresh_dating() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'Synthetic dating failure'; END;
        $$ LANGUAGE plpgsql`);
      try {
        await db().$executeRawUnsafe(`
          CREATE TRIGGER note_title_removal BEFORE DELETE ON receivables
          FOR EACH ROW EXECUTE FUNCTION note_title_removal()`);
        // The claim also updates this row; only the final dating changes refreshed_at.
        await db().$executeRawUnsafe(`
          CREATE TRIGGER fail_refresh_dating BEFORE UPDATE ON customer_refreshes
          FOR EACH ROW
          WHEN (OLD.refreshed_at IS DISTINCT FROM NEW.refreshed_at)
          EXECUTE FUNCTION fail_refresh_dating()`);
        try {
          await refresh(app, code).expect(500);
          expect(erp.calls.slice(reads)).toEqual([
            `/v1/clientes/${code}`,
            "/v1/titulos",
          ]);
          const [removal] = await db().$queryRaw<{ is_called: boolean }[]>`
            SELECT is_called FROM refresh_title_removed`;
          expect(
            removal?.is_called,
            "the omitted title was removed before the dating failed",
          ).toBe(true);
        } finally {
          await db().$executeRawUnsafe(
            "DROP TRIGGER fail_refresh_dating ON customer_refreshes",
          );
          await db().$executeRawUnsafe(
            "DROP TRIGGER note_title_removal ON receivables",
          );
        }
      } finally {
        await db().$executeRawUnsafe("DROP FUNCTION fail_refresh_dating()");
        await db().$executeRawUnsafe("DROP FUNCTION note_title_removal()");
      }
    } finally {
      await db().$executeRawUnsafe("DROP SEQUENCE refresh_title_removed");
    }
    expect(
      await db().receivable.findMany({
        where: { customerCode: code },
        orderBy: { erpNumber: "asc" },
      }),
    ).toEqual(originalTitles);
    expect(
      await db().customerRefresh.findUnique({
        where: { customerCode: code },
      }),
    ).toMatchObject({ refreshedAt: new Date(start) });
  });

  /** Makes a write fail with a message that quotes the customer. */
  async function failing(
    event: string,
    table: string,
    run: () => Promise<void>,
  ) {
    await db().$executeRawUnsafe(`
      CREATE FUNCTION fail_refresh() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'Comercial Surubim 12.345.678/0001-90'; END;
      $$ LANGUAGE plpgsql`);
    await db().$executeRawUnsafe(`
      CREATE TRIGGER fail_refresh BEFORE ${event} ON ${table}
      FOR EACH ROW EXECUTE FUNCTION fail_refresh()`);
    try {
      await run();
    } finally {
      await db().$executeRawUnsafe(`DROP TRIGGER fail_refresh ON ${table}`);
      await db().$executeRawUnsafe("DROP FUNCTION fail_refresh()");
    }
  }

  it("rolls back new titles and customer changes when deleting an omitted title fails", async () => {
    const code = await insertCustomer();
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    erp.setTitles(titlesOf(code, 1, 94_600));
    await refresh(app, code).expect(200);
    const before = await storedData(code);
    const record = await readRecord(app, code);

    nowMs = start + 120_000;
    erp.changeCustomer({ limiteCreditoCentavos: 7_000_000 });
    erp.setTitles(titlesOf(code, 1, 94_601));

    await failing("DELETE", "receivables", async () => {
      await refresh(app, code).expect(500);
    });

    expect(await readRecord(app, code)).toEqual(record);
    expect(await storedData(code)).toEqual(before);
  });

  it.each([
    {
      name: "saving a title",
      event: "INSERT",
      table: "receivables",
      number: 93_000,
    },
    {
      name: "dating the refresh",
      event: "UPDATE",
      table: "customer_refreshes",
      number: 93_001,
    },
  ])(
    "answers 500 and logs no customer data when $name fails",
    async ({ event, table, number }) => {
      const erp = fakeCustomerErp(seller);
      const log = captureLog();
      const app = startInstance(erp, { logger: log.logger });
      const code = await insertCustomer();
      erp.setTitles([erpTitle(code, number)]);

      await failing(event, table, async () => {
        const answer = await refresh(app, code).expect(500);
        expect(JSON.stringify(answer.body)).not.toMatch(/Surubim|12\.345/);
      });

      expect(log.output()).toContain("Unhandled request error");
      expect(log.output()).not.toMatch(/Comercial Surubim|12\.345\.678/);
      expect(
        await db().customerRefresh.findUnique({
          where: { customerCode: code },
        }),
      ).toMatchObject({ refreshedAt: null });
      expect(await db().erpSyncLease.count()).toBe(0);
    },
  );
});

describe("beside the synchronization", () => {
  beforeEach(async () => {
    await db().erpSyncLease.deleteMany();
    await db().syncRun.deleteMany();
    await db().syncState.deleteMany();
    await db().erpSyncStatus.deleteMany();
  });

  async function syncStatus(cooldownUntil: Date | null) {
    await db().erpSyncStatus.create({
      data: {
        id: 1,
        lastSucceededAt: new Date(start - 300_000),
        lastAttemptAt: new Date(start - 300_000),
        lastOutcome: "completed",
        cooldownUntil,
      },
    });
  }

  /** Everything a round keeps about itself. */
  async function syncBookkeeping() {
    return {
      state: await db().syncState.findMany(),
      runs: await db().syncRun.findMany(),
      status: await db().erpSyncStatus.findMany(),
    };
  }

  /** Starts a refresh and stops it inside its read of the titles. */
  async function heldRefresh(
    erp: ReturnType<typeof fakeCustomerErp>,
    app: ReturnType<typeof createApp>,
    code: string,
  ) {
    const reached = gate();
    const resume = gate();
    erp.holdBefore(async (url) => {
      if (url.pathname !== "/v1/titulos") return;
      reached.open();
      await resume.opened;
    });
    const answer = refresh(app, code).then((response) => response);
    await reached.opened;
    return { answer, resume: resume.open };
  }

  async function expectUnavailable(
    erp: ReturnType<typeof fakeCustomerErp>,
    app: ReturnType<typeof createApp>,
    code: string,
  ) {
    const record = await readRecord(app, code);
    const answer = await refresh(app, code).expect(503);
    expect(answer.body).toMatchObject({ type: unavailableType });
    expect(answer.body).toHaveProperty("record", record);
    expect(erp.calls).toEqual([]);
  }

  it("lets distinct customers retry after a busy turn while keeping the winner's 120-second window", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const winner = await insertCustomer();
    const firstRefused = await insertCustomer();
    const secondRefused = await insertCustomer();
    await syncStatus(null);
    const held = await heldRefresh(erp, app, winner);

    try {
      const contender = startInstance(erp);
      const refused = await Promise.all([
        refresh(contender, firstRefused).expect(503),
        refresh(contender, secondRefused).expect(503),
      ]);
      for (const [index, answer] of refused.entries())
        expect(answer.body).toMatchObject({
          type: unavailableType,
          record: { code: [firstRefused, secondRefused][index] },
        });
      expect([...erp.calls]).toEqual([`/v1/clientes/${winner}`]);
    } finally {
      held.resume();
      expect((await held.answer).status).toBe(200);
    }

    await refresh(app, firstRefused).expect(200);
    await refresh(app, secondRefused).expect(200);
    nowMs = start + 119_000;
    const tooSoon = await refresh(app, winner).expect(429);
    expect(tooSoon.body).toMatchObject({ type: tooSoonType, retryAfter: 1 });
    nowMs = start + 120_000;
    await refresh(app, winner).expect(200);
  });

  it("makes no ERP read during a cooldown and does not take the window", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    await syncStatus(new Date(start + 600_000));

    await expectUnavailable(erp, app, code);
    expect(await db().erpSyncLease.count()).toBe(0);

    await db().erpSyncStatus.update({
      where: { id: 1 },
      data: { cooldownUntil: null },
    });
    await refresh(app, code).expect(200);
  });

  it("makes no ERP read while a round holds the turn, which it keeps", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    const turn = {
      id: 1,
      owner: "a-round",
      expiresAt: new Date(start + 60_000),
    };
    await db().erpSyncLease.create({ data: turn });

    await expectUnavailable(erp, app, code);
    expect(await db().erpSyncLease.findMany()).toEqual([turn]);

    await db().erpSyncLease.deleteMany();
    await refresh(app, code).expect(200);
  });

  it.each([
    { name: "successful", status: 200 },
    { name: "failed", status: 503 },
  ])(
    "frees the turn and leaves the round's records after a $name refresh",
    async ({ status }) => {
      const erp = fakeCustomerErp(seller);
      const code = await insertCustomer();
      await syncStatus(null);
      await db().syncState.create({
        data: { resource: "customers", nextPage: 3 },
      });
      if (status === 503) erp.answerWith(() => erpFailure(404));
      const before = await syncBookkeeping();

      await refresh(startInstance(erp), code).expect(status);

      expect(await db().erpSyncLease.count()).toBe(0);
      expect(await syncBookkeeping()).toEqual(before);
    },
  );

  it("records the seller change and answers as to a former seller", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    erp.changeCustomer({ vendedor: "Carla Menezes" });

    const answer = await refresh(app, code).expect(200);

    expect(answer.body).toMatchObject({
      access: "FORMER_SELLER",
      creditLimitCents: null,
      availableCents: null,
    });
    expect(
      await db().customerSellerChange.findMany({
        where: { customerCode: code },
      }),
    ).toMatchObject([
      { previousSellerCode: seller, newSellerCode: "Carla Menezes" },
    ]);

    nowMs = start + 120_000;
    await refresh(app, code).expect(404);
  });

  it("makes a round triggered during a refresh report it is already running", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    await syncStatus(null);
    const before = await syncBookkeeping();
    const held = await heldRefresh(erp, app, code);
    const roundFetch = vi.spyOn(globalThis, "fetch");

    try {
      const round = await request(app)
        .post("/api/v1/erp-sync/run")
        .set("Authorization", `Bearer ${sessions.admin}`)
        .expect(409);

      expect(round.body).toEqual({ status: "already_running" });
      expect(roundFetch).not.toHaveBeenCalled();
      expect(await syncBookkeeping()).toEqual(before);
    } finally {
      roundFetch.mockRestore();
      held.resume();
    }
    expect((await held.answer).status).toBe(200);
  });

  it("writes nothing when it loses the turn during the ERP read", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    erp.changeCustomer({ limiteCreditoCentavos: 9_000_000 });
    erp.setTitles([erpTitle(code, 94_000)]);
    const record = await readRecord(app, code);
    const before = await storedData(code);
    const held = await heldRefresh(erp, app, code);

    await db().erpSyncLease.deleteMany();
    held.resume();
    const answer = await held.answer;

    expect(answer.status).toBe(503);
    expect(answer.body).toMatchObject({ type: unavailableType });
    expect(answer.body).toHaveProperty("record", record);
    expect(await storedData(code)).toEqual(before);
    expect(
      await db().customerRefresh.findUnique({ where: { customerCode: code } }),
    ).toMatchObject({ refreshedAt: null });
  });

  it("still answers 200 when the turn cannot be released", async () => {
    const erp = fakeCustomerErp(seller);
    const log = captureLog();
    const app = startInstance(erp, { logger: log.logger });
    const code = await insertCustomer();
    await db().$executeRawUnsafe(`
      CREATE FUNCTION fail_release() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'Comercial Surubim 12.345.678/0001-90'; END;
      $$ LANGUAGE plpgsql`);
    await db().$executeRawUnsafe(`
      CREATE TRIGGER fail_release BEFORE DELETE ON erp_sync_lease
      FOR EACH ROW EXECUTE FUNCTION fail_release()`);

    try {
      await refresh(app, code).expect(200);
    } finally {
      await db().$executeRawUnsafe(
        "DROP TRIGGER fail_release ON erp_sync_lease",
      );
      await db().$executeRawUnsafe("DROP FUNCTION fail_release()");
      // The turn stayed taken, as it would until it expires.
      await db().erpSyncLease.deleteMany();
    }

    const warnings = log
      .output()
      .split("\n")
      .filter((line) => line.includes('"level":40'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("CUSTOMER_REFRESH_TURN_NOT_RELEASED");
    expect(log.output()).not.toMatch(/Comercial Surubim|12\.345\.678/);
  });

  it("gives the window back when the turn cannot be taken", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    const code = await insertCustomer();
    await db().$executeRawUnsafe(`
      CREATE FUNCTION fail_take() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'synthetic lease failure'; END;
      $$ LANGUAGE plpgsql`);
    await db().$executeRawUnsafe(`
      CREATE TRIGGER fail_take BEFORE INSERT ON erp_sync_lease
      FOR EACH ROW EXECUTE FUNCTION fail_take()`);

    try {
      await refresh(app, code).expect(500);
      expect(erp.calls).toEqual([]);
    } finally {
      await db().$executeRawUnsafe("DROP TRIGGER fail_take ON erp_sync_lease");
      await db().$executeRawUnsafe("DROP FUNCTION fail_take()");
    }

    // Same clock: no ERP read was made, so the window was not spent.
    await refresh(app, code).expect(200);
  });

  function rateLimited(retryAfter: string) {
    return () =>
      new Response("{}", {
        status: 429,
        headers: { "Retry-After": retryAfter },
      });
  }

  function storedStatus() {
    return db().erpSyncStatus.findUniqueOrThrow({ where: { id: 1 } });
  }

  it("records the ERP's wait after a 429, so neither a refresh nor a round calls the ERP until it ends", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    await syncStatus(null);
    const first = await insertCustomer();
    const second = await insertCustomer();
    // 30 seconds is beyond the 15-second read deadline: the client does not
    // repeat the read.
    erp.answerWith(rateLimited("30"));
    const before = await storedStatus();

    await refresh(app, first).expect(503);

    expect(erp.calls).toHaveLength(1);
    expect(await storedStatus()).toEqual({
      ...before,
      cooldownUntil: new Date(start + 30_000),
    });

    await refresh(app, second).expect(503);
    expect(erp.calls).toHaveLength(1);

    // On purpose (decision D2, 09/12/2026): a round triggered within the wait
    // a refresh recorded is skipped, instead of calling the ERP again.
    const roundFetch = vi.spyOn(globalThis, "fetch");
    try {
      const round = await request(app)
        .post("/api/v1/erp-sync/run")
        .set("Authorization", `Bearer ${sessions.admin}`)
        .expect(200);
      expect(round.body).toMatchObject({ status: "cooling_down" });
      expect(roundFetch).not.toHaveBeenCalled();
    } finally {
      roundFetch.mockRestore();
    }
    expect(erp.calls).toHaveLength(1);

    // The second customer's window was not spent.
    erp.answerWith(() => undefined);
    await db().erpSyncStatus.update({
      where: { id: 1 },
      data: { cooldownUntil: null },
    });
    await refresh(app, second).expect(200);
  });

  it("caps the recorded wait at 5 minutes", async () => {
    const erp = fakeCustomerErp(seller);
    const app = startInstance(erp);
    await syncStatus(null);
    const code = await insertCustomer();
    erp.answerWith(rateLimited("86400"));

    await refresh(app, code).expect(503);

    expect(await storedStatus()).toMatchObject({
      cooldownUntil: new Date(start + 300_000),
    });
  });

  it("still answers 503 when the wait cannot be recorded", async () => {
    const erp = fakeCustomerErp(seller);
    const log = captureLog();
    const app = startInstance(erp, { logger: log.logger });
    await syncStatus(null);
    const code = await insertCustomer();
    erp.answerWith(rateLimited("30"));
    await db().$executeRawUnsafe(`
      CREATE FUNCTION fail_wait() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'Comercial Surubim 12.345.678/0001-90'; END;
      $$ LANGUAGE plpgsql`);
    await db().$executeRawUnsafe(`
      CREATE TRIGGER fail_wait BEFORE UPDATE ON erp_sync_status
      FOR EACH ROW EXECUTE FUNCTION fail_wait()`);

    try {
      const answer = await refresh(app, code).expect(503);
      expect(answer.body).toMatchObject({ type: unavailableType });
    } finally {
      await db().$executeRawUnsafe("DROP TRIGGER fail_wait ON erp_sync_status");
      await db().$executeRawUnsafe("DROP FUNCTION fail_wait()");
    }

    expect(await storedStatus()).toMatchObject({ cooldownUntil: null });
    expect(await db().erpSyncLease.count()).toBe(0);
    expect(log.output()).toContain("CUSTOMER_REFRESH_COOLDOWN_NOT_RECORDED");
    expect(log.output()).not.toMatch(/Comercial Surubim|12\.345\.678/);
  });
});

describe("an ERP that errs or is too slow", () => {
  it.each([
    {
      name: "answers 500",
      kind: "unexpected_status",
      answer: () => erpFailure(500),
    },
    {
      name: "answers after the 15 second deadline",
      kind: "timeout",
      answer: () => {
        nowMs = start + 15_001;
        return undefined;
      },
    },
  ])(
    "answers 503 and writes nothing when it $name",
    async ({ kind, answer }) => {
      const erp = fakeCustomerErp(seller);
      const log = captureLog();
      const app = startInstance(erp, { logger: log.logger });
      const code = await insertCustomer();
      erp.changeCustomer({ limiteCreditoCentavos: 9_000_000 });
      const record = await readRecord(app, code);
      const before = await storedData(code);
      erp.answerWith(answer);

      const refused = await refresh(app, code).expect(503);

      expect(refused.body).toMatchObject({ type: unavailableType });
      expect(refused.body).toHaveProperty("record", record);
      expect(await storedData(code)).toEqual(before);
      const failures = log
        .output()
        .split("\n")
        .filter((line) => line.includes("CUSTOMER_REFRESH_ERP_FAILED"));
      expect(failures).toHaveLength(1);
      expect(JSON.parse(failures[0] ?? "{}")).toMatchObject({ kind });
    },
  );
});

describe("manager and finance", () => {
  it.each(["manager", "finance"] as const)(
    "lets %s refresh a customer of any seller",
    async (who) => {
      const erp = fakeCustomerErp("Carla Menezes");
      const code = await insertCustomer("Carla Menezes");

      await refresh(startInstance(erp), code, sessions[who]).expect(200);
    },
  );
});

describe("the time of the data", () => {
  beforeEach(async () => {
    await db().erpSyncStatus.deleteMany();
  });

  const earlier = new Date(start - 600_000);
  const later = new Date(start - 60_000);

  it.each([
    { name: "neither exists", synced: null, refreshed: null, expected: null },
    {
      name: "only a sync",
      synced: earlier,
      refreshed: null,
      expected: earlier,
    },
    {
      name: "only a refresh",
      synced: null,
      refreshed: earlier,
      expected: earlier,
    },
    {
      name: "the sync is later",
      synced: later,
      refreshed: earlier,
      expected: later,
    },
    {
      name: "the refresh is later",
      synced: earlier,
      refreshed: later,
      expected: later,
    },
  ])(
    "is the later of the last sync and the last refresh: $name",
    async ({ synced, refreshed, expected }) => {
      const app = startInstance(fakeCustomerErp(seller));
      const code = await insertCustomer();
      const former = await insertCustomer("Carla Menezes");
      await db().customerSellerChange.create({
        data: {
          customerCode: former,
          previousSellerCode: seller,
          newSellerCode: "Carla Menezes",
          erpChangedAt: new Date("2026-12-01T12:00:00Z"),
          detectedAt: new Date("2026-12-01T13:00:00Z"),
        },
      });
      if (synced) {
        await db().erpSyncStatus.create({
          data: {
            id: 1,
            lastSucceededAt: synced,
            lastAttemptAt: synced,
            lastOutcome: "completed",
          },
        });
      }
      for (const customerCode of refreshed ? [code, former] : []) {
        await db().customerRefresh.create({
          data: {
            customerCode,
            attemptedAt: new Date(start),
            refreshedAt: refreshed,
          },
        });
      }
      const dataAsOf = expected?.toISOString() ?? null;

      expect(await readRecord(app, code)).toMatchObject({
        access: "FULL",
        dataAsOf,
      });
      expect(await readRecord(app, former)).toMatchObject({
        access: "FORMER_SELLER",
        dataAsOf,
      });
    },
  );
});
