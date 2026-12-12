import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createTestSession,
  malformedBearer,
  type TestSession,
} from "../../tests/support/test-sessions.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import { createApp } from "./create-app.js";

// S3-33: one row per operation of openapi.json. A new route without a row
// fails the first test, so every route gets an explicit access decision.

const roles = ["SELLER", "MANAGER", "FINANCE", "ADMIN"] as const;
type Method = "get" | "post" | "put" | "patch" | "delete";

type Access =
  /** No credentials at all: login. */
  | { kind: "public" }
  /** A session of one of these roles; any other role gets 403. */
  | { kind: "session"; roles: readonly Role[] }
  /** Only the scheduler secret; a session never opens it. */
  | { kind: "scheduler" }
  /** The scheduler secret or an ADMIN session. */
  | { kind: "scheduler-or-admin" };

interface Row {
  access: Access;
  /** Query string for a request that passes validation for every allowed role. */
  query?: (role: Role) => string;
}

const anySignedIn: Access = { kind: "session", roles };
const only = (...allowed: Role[]): Access => ({
  kind: "session",
  roles: allowed,
});

const expectedAccess: Record<string, Row> = {
  "POST /api/v1/auth/login": { access: { kind: "public" } },
  "GET /api/v1/auth/me": { access: anySignedIn },
  "POST /api/v1/auth/logout": { access: anySignedIn },
  "GET /api/v1/agent-runs": { access: only("ADMIN") },
  "GET /api/v1/agent-runs/{id}": { access: only("ADMIN") },
  "GET /api/v1/erp-sync/status": { access: anySignedIn },
  "POST /api/v1/erp-sync/run": { access: { kind: "scheduler-or-admin" } },
  "GET /api/v1/erp-sync/runs": { access: only("ADMIN") },
  "GET /api/v1/customers": {
    access: only("SELLER", "MANAGER", "FINANCE"),
    query: () => "?q=abc",
  },
  "GET /api/v1/customers/recent": {
    access: only("SELLER", "MANAGER", "FINANCE"),
  },
  "GET /api/v1/customers/{code}": {
    access: only("SELLER", "MANAGER", "FINANCE"),
  },
  "POST /api/v1/customers/{code}/refresh": {
    access: only("SELLER", "MANAGER", "FINANCE"),
  },
  "GET /api/v1/contracts": { access: only("MANAGER") },
  "POST /api/v1/document-triage/{id}/contract-proposal": {
    access: only("MANAGER"),
  },
  "GET /api/v1/contract-proposals/{id}": { access: only("MANAGER") },
  "POST /api/v1/contract-proposals/{id}/confirm": { access: only("MANAGER") },
  "POST /api/v1/contract-proposals/{id}/discard": { access: only("MANAGER") },
  "GET /api/v1/churn-risk": { access: only("SELLER", "MANAGER") },
  "POST /api/v1/churn-risk/{customerCode}/contact": {
    access: only("SELLER", "MANAGER"),
  },
  "DELETE /api/v1/churn-risk/{customerCode}/contact": {
    access: only("SELLER", "MANAGER"),
  },
  "POST /api/v1/document-triage/purge-expired": {
    access: { kind: "scheduler" },
  },
  "POST /api/v1/document-triage": { access: only("SELLER", "MANAGER") },
  "GET /api/v1/document-triage": { access: only("SELLER", "MANAGER") },
  "GET /api/v1/document-triage/{id}": { access: only("SELLER", "MANAGER") },
  "GET /api/v1/document-triage/{id}/file": {
    access: only("SELLER", "MANAGER"),
  },
  "POST /api/v1/document-triage/{id}/order-draft": { access: only("SELLER") },
  "PUT /api/v1/orders/{id}/import-review": { access: only("SELLER") },
  "GET /api/v1/orders/{id}/import-lines": {
    access: only("SELLER", "MANAGER"),
  },
  "POST /api/v1/document-forwards": { access: only("SELLER", "MANAGER") },
  // The box also limits the role: `sent` is for whoever can send (SELLER,
  // MANAGER) and `received` for a destination role (MANAGER, FINANCE).
  "GET /api/v1/document-forwards": {
    access: only("SELLER", "MANAGER", "FINANCE"),
    query: (role) => (role === "FINANCE" ? "?box=received" : "?box=sent"),
  },
  "GET /api/v1/document-forwards/{documentId}": {
    access: only("SELLER", "MANAGER"),
  },
  "GET /api/v1/document-forwards/{documentId}/file": {
    access: only("SELLER", "MANAGER", "FINANCE"),
  },
  "GET /api/v1/products": {
    access: only("SELLER", "MANAGER", "FINANCE"),
    query: () => "?q=abc",
  },
  "GET /api/v1/notices": { access: only("SELLER", "MANAGER", "FINANCE") },
  "POST /api/v1/orders": { access: only("SELLER") },
  "GET /api/v1/orders": { access: only("SELLER", "MANAGER", "FINANCE") },
  "GET /api/v1/orders/{id}": { access: only("SELLER", "MANAGER", "FINANCE") },
  "PUT /api/v1/orders/{id}/items": { access: only("SELLER") },
  "POST /api/v1/orders/{id}/submit": { access: only("SELLER") },
  "POST /api/v1/orders/{id}/retry": { access: only("SELLER") },
  "POST /api/v1/orders/{id}/forward": { access: only("SELLER") },
  "GET /api/v1/finance-queue": { access: only("FINANCE", "MANAGER") },
  "POST /api/v1/orders/{id}/back-to-draft": { access: only("SELLER") },
  "POST /api/v1/orders/{id}/approve": { access: only("FINANCE", "MANAGER") },
  "POST /api/v1/orders/{id}/reject": { access: only("FINANCE", "MANAGER") },
  "GET /api/v1/sales-dashboard/weekly-revenue": {
    access: only("MANAGER", "FINANCE"),
  },
  "GET /api/v1/sales-dashboard/monthly-revenue": {
    access: only("MANAGER", "FINANCE"),
  },
  "GET /api/v1/sales-dashboard/monthly-revenue/{month}": {
    access: only("MANAGER", "FINANCE"),
  },
  "GET /api/v1/sales-dashboard/overdue-customers": {
    access: only("SELLER", "MANAGER", "FINANCE"),
  },
  "GET /api/v1/history-load/report": { access: only("ADMIN") },
  "GET /api/v1/history-load/issues": { access: only("ADMIN") },
  "GET /api/v1/monitoring-metrics": { access: only("MANAGER") },
  "GET /api/v1/users": { access: only("ADMIN") },
};

interface Operation {
  key: string;
  method: Method;
  path: string;
}

function readContractOperations(): Operation[] {
  const contract = JSON.parse(
    readFileSync(new URL("../../openapi.json", import.meta.url), "utf8"),
  ) as { paths: Record<string, Partial<Record<string, unknown>>> };
  const methods: Method[] = ["get", "post", "put", "patch", "delete"];
  return Object.entries(contract.paths).flatMap(([path, item]) =>
    methods
      .filter((method) => item[method] !== undefined)
      .map((method) => ({
        key: `${method.toUpperCase()} ${path}`,
        method,
        path,
      })),
  );
}

const operations = readContractOperations();
const missingId = randomUUID();
const missingCode = "S3-33-MISSING";

/** A concrete URL for the template, with path values no record has. */
function concrete(path: string): string {
  return path
    .replace("{month}", "2026-11")
    .replace(/\{(code|customerCode)\}/, missingCode)
    .replace(/\{[A-Za-z]+\}/, missingId);
}

const schedulerSecret = randomBytes(32).toString("base64url");
let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
let expired: TestSession;

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  expired = await createTestSession(db(), {
    role: "ADMIN",
    expiresInMs: -60_000,
  });
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
      SYNC_CRON_SECRET: schedulerSecret,
    }),
    // A run would call the ERP; the matrix only checks who may start one.
    erpSync: { runRound: () => Promise.resolve({ status: "completed" }) },
    documentTriage: { purge: () => Promise.resolve(0) },
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function send(
  operation: Operation,
  headers: Record<string, string> = {},
  query = "",
) {
  let pending = request(app)[operation.method](
    `${concrete(operation.path)}${query}`,
  );
  for (const [name, value] of Object.entries(headers))
    pending = pending.set(name, value);
  return pending;
}

/** A fresh user per request, so logout and the per-user limits stay apart. */
async function bearerFor(role: Role): Promise<Record<string, string>> {
  const session = await createTestSession(db(), {
    role,
    sellerCode: role === "SELLER" ? `S3-33 ${role}` : null,
  });
  return { Authorization: `Bearer ${session.token}` };
}

function rowOf(operation: Operation): Row {
  const row = expectedAccess[operation.key];
  if (row === undefined)
    throw new Error(`operação sem classificação: ${operation.key}`);
  return row;
}

function expectReachedRoute(response: request.Response): void {
  expect(response.status).not.toBe(401);
  expect(response.status).not.toBe(403);
  // A 404 from the router fallback means the URL matched no route at all.
  expect(String(response.body?.detail ?? "")).not.toMatch(/^Route /);
}

it("classifies every operation of the contract and nothing else", () => {
  const unclassified = operations
    .filter((operation) => expectedAccess[operation.key] === undefined)
    .map((operation) => `operação sem classificação: ${operation.key}`);
  const contractKeys = new Set(operations.map((operation) => operation.key));
  const stale = Object.keys(expectedAccess)
    .filter((key) => !contractKeys.has(key))
    .map((key) => `linha sem operação no contrato: ${key}`);

  expect([...unclassified, ...stale]).toEqual([]);
});

describe.each(operations)("$key", (operation) => {
  const bearerOperation = !["public", "scheduler"].includes(
    expectedAccess[operation.key]?.access.kind ?? "",
  );

  it.each(roles)("answers a %s session by its role", async (role) => {
    const row = rowOf(operation);
    const response = await send(
      operation,
      await bearerFor(role),
      row.query?.(role) ?? "",
    );

    switch (row.access.kind) {
      case "public":
        expectReachedRoute(response);
        break;
      case "scheduler":
        expect(response.status).toBe(401);
        break;
      case "scheduler-or-admin":
        if (role === "ADMIN") expectReachedRoute(response);
        else expect(response.status).toBe(403);
        break;
      case "session":
        if (row.access.roles.includes(role)) expectReachedRoute(response);
        else expect(response.status).toBe(403);
    }
  });

  it("answers 401 without a session", async () => {
    const row = rowOf(operation);
    const response = await send(operation, {}, row.query?.("MANAGER") ?? "");
    if (row.access.kind === "public") expectReachedRoute(response);
    else expect(response.status).toBe(401);
  });

  it.runIf(bearerOperation)("answers 401 to a malformed token", async () => {
    await send(operation, { Authorization: malformedBearer }).expect(401);
  });

  it.runIf(bearerOperation)("answers 401 to an expired session", async () => {
    await send(operation, {
      Authorization: `Bearer ${expired.token}`,
    }).expect(401);
  });
});

describe("scheduler secret", () => {
  const routes = [
    "/api/v1/erp-sync/run",
    "/api/v1/document-triage/purge-expired",
  ];

  it.each(routes)("%s answers 401 without the secret", async (url) => {
    await request(app).post(url).expect(401);
  });

  it.each(routes)("%s answers 401 to a wrong secret", async (url) => {
    await request(app)
      .post(url)
      .set("X-Sync-Secret", randomBytes(32).toString("base64url"))
      .expect(401);
  });

  it.each(routes)("%s answers 200 to the right secret", async (url) => {
    await request(app)
      .post(url)
      .set("X-Sync-Secret", schedulerSecret)
      .expect(200);
  });

  it("starts an ERP run for an ADMIN session without the secret", async () => {
    await request(app)
      .post("/api/v1/erp-sync/run")
      .set(await bearerFor("ADMIN"))
      .expect(200);
  });

  it("never lets an ADMIN session purge without the secret", async () => {
    await request(app)
      .post("/api/v1/document-triage/purge-expired")
      .set(await bearerFor("ADMIN"))
      .expect(401);
  });
});

// RN-08: a record of another seller's portfolio must look exactly like a
// record that does not exist, so its existence does not leak.
describe("portfolio (RN-08)", () => {
  const otherCustomer = "S3-33-B-CUSTOMER";
  let sellerA: Record<string, string>;
  let sellerB: TestSession;
  let otherOrderId: string;
  let otherDocumentId: string;
  let ownOrderDocumentId: string;

  beforeAll(async () => {
    const sessionA = await createTestSession(db(), {
      role: "SELLER",
      sellerCode: "S3-33 Seller A",
    });
    sellerA = { Authorization: `Bearer ${sessionA.token}` };
    sellerB = await createTestSession(db(), {
      role: "SELLER",
      sellerCode: "S3-33 Seller B",
    });
    await db().customer.create({
      data: {
        erpCode: otherCustomer,
        companyName: "Cliente Fictício B",
        cnpj: "00000000000000",
        city: "Recife",
        state: "PE",
        segment: "Teste",
        creditLimitCents: 0,
        sellerCode: "S3-33 Seller B",
        registeredOn: new Date("2026-01-01"),
        status: "ATIVO",
        erpUpdatedAt: new Date(),
      },
    });
    otherOrderId = (
      await db().order.create({
        data: {
          customerCode: otherCustomer,
          createdByUserId: sellerB.userId,
          sellerCode: "S3-33 Seller B",
        },
      })
    ).id;
    otherDocumentId = (
      await db().triageDocument.create({
        data: {
          uploadedByUserId: sellerB.userId,
          fileName: "fictício.pdf",
          sizeBytes: 4,
          sha256: "0".repeat(64),
          content: Buffer.from("%PDF"),
          status: "classified",
          documentType: "other",
          deleteAfter: new Date(Date.now() + 86_400_000),
        },
      })
    ).id;
    // Seller A's own order document, with no customer found by the triage.
    ownOrderDocumentId = randomUUID();
    const createdAt = new Date();
    await db().triageDocument.create({
      data: {
        id: ownOrderDocumentId,
        uploadedByUserId: sessionA.userId,
        fileName: "pedido-fictício.pdf",
        sizeBytes: 4,
        sha256: "1".repeat(64),
        content: Buffer.from("%PDF"),
        status: "classified",
        documentType: "order",
        createdAt,
        deleteAfter: new Date(Date.now() + 86_400_000),
        result: {
          id: ownOrderDocumentId,
          fileName: "pedido-fictício.pdf",
          createdAt: createdAt.toISOString(),
          status: "classified",
          documentType: "order",
          reason: null,
          customer: null,
          customerOptions: [],
          observations: [],
          steps: [],
        },
      },
    });
  });

  interface Answer {
    status: number;
    type: unknown;
    title: unknown;
    detail: unknown;
  }

  // The whole answer counts, not only the status: a 404 whose detail names the
  // record would still tell that it exists. `instance` changes with the URL.
  async function answerOf(
    method: Method,
    url: string,
    body?: object,
  ): Promise<Answer> {
    let pending = request(app)[method](url).set(sellerA);
    if (body !== undefined) pending = pending.send(body);
    const response = await pending;
    const problem = (response.body ?? {}) as Record<string, unknown>;
    return {
      status: response.status,
      type: problem.type,
      title: problem.title,
      detail: problem.detail,
    };
  }

  async function expectLikeMissing(
    method: Method,
    template: (value: string) => string,
    other: string,
    missing: string,
    body?: object,
  ): Promise<void> {
    const outside = await answerOf(method, template(other), body);
    const absent = await answerOf(method, template(missing), body);
    expect(absent.status).toBe(404);
    expect(outside).toEqual(absent);
  }

  it("S3-33-A1 answers 404 for a customer outside the portfolio", async () => {
    await expectLikeMissing(
      "get",
      (code) => `/api/v1/customers/${code}`,
      otherCustomer,
      missingCode,
    );
  });

  // A1: a new order for a code outside the portfolio must not tell that the
  // code exists. The refusal comes before any model call.
  it.each([
    ["POST /orders", (): string => "/api/v1/orders"],
    [
      "POST /document-triage/{id}/order-draft",
      (): string => `/api/v1/document-triage/${ownOrderDocumentId}/order-draft`,
    ],
  ] as const)(
    "answers %s for a customer outside the portfolio like a missing one",
    async (_name, url) => {
      const outside = await answerOf("post", url(), {
        customerCode: otherCustomer,
      });
      const absent = await answerOf("post", url(), {
        customerCode: missingCode,
      });
      expect(absent.status).toBe(404);
      expect(outside).toEqual(absent);
    },
  );

  it("answers a customer refresh outside the portfolio like a missing one", async () => {
    await expectLikeMissing(
      "post",
      (code) => `/api/v1/customers/${code}/refresh`,
      otherCustomer,
      missingCode,
    );
  });

  it("answers a churn contact outside the portfolio like a missing one", async () => {
    await expectLikeMissing(
      "post",
      (code) => `/api/v1/churn-risk/${code}/contact`,
      otherCustomer,
      missingCode,
    );
  });

  it("answers a churn contact unmark outside the portfolio like a missing one", async () => {
    await expectLikeMissing(
      "delete",
      (code) => `/api/v1/churn-risk/${code}/contact`,
      otherCustomer,
      missingCode,
    );
  });

  it("answers an order read outside the portfolio like a missing one", async () => {
    await expectLikeMissing(
      "get",
      (id) => `/api/v1/orders/${id}`,
      otherOrderId,
      missingId,
    );
  });

  it.each([
    ["put", "items", { items: [] }],
    ["post", "submit", {}],
    ["post", "retry", {}],
    ["post", "forward", { justification: "Justificativa fictícia de teste." }],
  ] as const)(
    "S3-33-A1 answers 404 for an order outside the portfolio (%s %s)",
    async (method, action, body) => {
      await expectLikeMissing(
        method,
        (id) => `/api/v1/orders/${id}/${action}`,
        otherOrderId,
        missingId,
        body,
      );
    },
  );

  it("answers a return to draft outside the portfolio like a missing one", async () => {
    await expectLikeMissing(
      "post",
      (id) => `/api/v1/orders/${id}/back-to-draft`,
      otherOrderId,
      missingId,
    );
  });

  it("answers the import lines of an order outside the portfolio like a missing one", async () => {
    await expectLikeMissing(
      "get",
      (id) => `/api/v1/orders/${id}/import-lines`,
      otherOrderId,
      missingId,
    );
  });

  it.each([
    ["get", ""],
    ["get", "/file"],
  ] as const)(
    "answers another seller's triage (%s %s) like a missing one",
    async (method, suffix) => {
      await expectLikeMissing(
        method,
        (id) => `/api/v1/document-triage/${id}${suffix}`,
        otherDocumentId,
        missingId,
      );
    },
  );

  it("answers an order draft from another seller's triage like a missing one", async () => {
    await expectLikeMissing(
      "post",
      (id) => `/api/v1/document-triage/${id}/order-draft`,
      otherDocumentId,
      missingId,
    );
  });

  it.each(["", "/file"])(
    "answers another seller's forward (GET%s) like a missing one",
    async (suffix) => {
      await expectLikeMissing(
        "get",
        (id) => `/api/v1/document-forwards/${id}${suffix}`,
        otherDocumentId,
        missingId,
      );
    },
  );
});
