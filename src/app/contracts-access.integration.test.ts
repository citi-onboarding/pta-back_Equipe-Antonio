import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import { todayInRecife } from "../shared/time/business-date.js";
import { createApp } from "./create-app.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const tokens = {} as Record<"manager" | "seller" | "finance" | "admin", string>;
let sequence = 0;

async function createSession(
  role: Role,
  sellerCode: string | null = null,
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

/** A calendar day relative to today in Recife, as YYYY-MM-DD. */
function dayOffset(days: number): string {
  const today = todayInRecife(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function utcDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

async function insertCustomer(erpCode: string, companyName: string) {
  await db().customer.create({
    data: {
      erpCode,
      companyName,
      cnpj: "00000000000100",
      city: "Recife",
      state: "PE",
      segment: "Revenda",
      creditLimitCents: 5_000_000,
      sellerCode: "Seller One",
      registeredOn: utcDay("2026-01-01"),
      status: "ATIVO",
      erpUpdatedAt: utcDay("2026-11-24"),
    },
  });
}

async function insertContract(
  number: string,
  customerCode: string,
  endsInDays: number,
  options: { noticeDays?: number; hasAmendment?: boolean } = {},
) {
  await db().contract.create({
    data: {
      number,
      customerCode,
      startsOn: utcDay(dayOffset(-365)),
      endsOn: utcDay(dayOffset(endsInDays)),
      noticeDays: options.noticeDays ?? 30,
      autoRenewal: false,
      paymentTermsDays: 28,
      minimumMonthlyCents: 100_000,
      hasAmendment: options.hasAmendment ?? false,
    },
  });
}

function get(token: string | undefined) {
  const call = request(app).get("/api/v1/contracts");
  return token === undefined
    ? call
    : call.set("Authorization", `Bearer ${token}`);
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  tokens.manager = await createSession("MANAGER");
  tokens.seller = await createSession("SELLER", "Seller One");
  tokens.finance = await createSession("FINANCE");
  tokens.admin = await createSession("ADMIN");
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
    }),
  });
}, 120_000);

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  await db().contract.deleteMany();
  await db().customer.deleteMany();
  await insertCustomer("C9001", "Fictional Company A");
  await insertCustomer("C9002", "Fictional Company B");
  // Inserted out of order: one contract per situation, one with an amendment.
  await insertContract("T-004", "C9002", 200); // deadline +170: on_track
  await insertContract("T-002", "C9001", 20); // deadline -10: notice_overdue
  await insertContract("T-003", "C9002", 40, { hasAmendment: true }); // deadline +10: notify_by
  await insertContract("T-001", "C9001", -5); // deadline -35: expired
});

describe("GET /api/v1/contracts", () => {
  it("answers a manager with the contracts ordered by notice deadline (T12)", async () => {
    const response = await get(tokens.manager);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      asOf: todayInRecife(new Date()),
      contracts: [
        {
          number: "T-001",
          customer: { code: "C9001", companyName: "Fictional Company A" },
          endsOn: dayOffset(-5),
          noticeDeadline: dayOffset(-35),
          situation: "expired",
          hasAmendment: false,
        },
        {
          number: "T-002",
          customer: { code: "C9001", companyName: "Fictional Company A" },
          endsOn: dayOffset(20),
          noticeDeadline: dayOffset(-10),
          situation: "notice_overdue",
          hasAmendment: false,
        },
        {
          number: "T-003",
          customer: { code: "C9002", companyName: "Fictional Company B" },
          endsOn: dayOffset(40),
          noticeDeadline: dayOffset(10),
          situation: "notify_by",
          hasAmendment: true,
        },
        {
          number: "T-004",
          customer: { code: "C9002", companyName: "Fictional Company B" },
          endsOn: dayOffset(200),
          noticeDeadline: dayOffset(170),
          situation: "on_track",
          hasAmendment: false,
        },
      ],
    });
    for (const key of ["cnpj", "paymentTermsDays", "minimumMonthlyCents"]) {
      expect(JSON.stringify(response.body)).not.toContain(key);
    }
  });

  it("applies CONTRACT_NOTICE_WARNING_DAYS from the environment to the route", async () => {
    // The shared app uses the default window of 30 days.
    const appWithFiveDays = createApp({
      database: db(),
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: postgres?.url ?? "",
        LOG_LEVEL: "silent",
        CONTRACT_NOTICE_WARNING_DAYS: "5",
      }),
    });
    const situationOfT003 = (body: {
      contracts: { number: string; situation: string }[];
    }) =>
      body.contracts.find((contract) => contract.number === "T-003")?.situation;

    const withFiveDays = await request(appWithFiveDays)
      .get("/api/v1/contracts")
      .set("Authorization", `Bearer ${tokens.manager}`);
    const withDefault = await get(tokens.manager);

    // T-003 has its notice deadline in 10 days.
    expect(withFiveDays.status).toBe(200);
    expect(situationOfT003(withFiveDays.body)).toBe("on_track");
    expect(situationOfT003(withDefault.body)).toBe("notify_by");
  });

  it.each(["seller", "finance", "admin"] as const)(
    "answers 403 to the %s without any contract data (T11)",
    async (role) => {
      const response = await get(tokens[role]);

      expect(response.status).toBe(403);
      expect(response.type).toBe("application/problem+json");
      expect(JSON.stringify(response.body)).not.toContain("T-00");
      expect(JSON.stringify(response.body)).not.toContain("Fictional Company");
    },
  );

  it("answers 401 without a session (T11)", async () => {
    const response = await get(undefined);

    expect(response.status).toBe(401);
  });
});
