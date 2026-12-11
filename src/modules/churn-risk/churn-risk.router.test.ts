import { Writable } from "node:stream";

import express from "express";
import { pino } from "pino";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import type { Role } from "../../shared/database/generated/enums.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createChurnRiskRepository } from "./churn-risk.repository.js";
import { createChurnRiskRouter } from "./churn-risk.router.js";
import {
  type ChurnRiskRepository,
  createChurnRiskService,
} from "./churn-risk.service.js";

const userId = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-07T15:00:00Z");

/** The router over a repository, with the log captured. */
function appWith(repository: ChurnRiskRepository, role: Role) {
  let log = "";
  const logger = pino(
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        log += chunk.toString();
        done();
      },
    }),
  );
  const app = express();
  app.use(pinoHttp({ logger, genReqId: () => "test-request" }));
  app.use((_request, response, next) => {
    response.locals.authenticatedUser = {
      id: userId,
      email: "person@example.com",
      role,
    };
    next();
  });
  app.use(
    "/churn-risk",
    createChurnRiskRouter(createChurnRiskService(repository, () => NOW)),
  );
  app.use(problemHandler);
  return { app, log: () => log };
}

function fakeRepository(found: boolean) {
  return {
    readRisk: vi.fn(),
    recordContact: vi.fn().mockResolvedValue(found),
    clearContact: vi.fn().mockResolvedValue(found),
  };
}

describe("churn risk contact route", () => {
  it("answers 201 with the time of the mark, restricted to the seller (T10)", async () => {
    const repository = fakeRepository(true);
    const { app } = appWith(repository, "SELLER");

    const response = await request(app).post("/churn-risk/C1/contact");

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      customerCode: "C1",
      contactedAt: NOW.toISOString(),
    });
    expect(repository.recordContact).toHaveBeenCalledWith({
      customerCode: "C1",
      userId,
      contactedAt: NOW,
      sellerUserId: userId,
    });
  });

  it("does not restrict the manager to a portfolio (T10)", async () => {
    const repository = fakeRepository(true);
    const { app } = appWith(repository, "MANAGER");

    await request(app).post("/churn-risk/C1/contact").expect(201);

    expect(repository.recordContact).toHaveBeenCalledWith({
      customerCode: "C1",
      userId,
      contactedAt: NOW,
    });
  });

  it("answers 404 when nothing was recorded (T07)", async () => {
    const { app } = appWith(fakeRepository(false), "SELLER");

    const response = await request(app).post("/churn-risk/C1/contact");

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ detail: "Customer was not found." });
  });

  it.each(["FINANCE", "ADMIN"] as const)(
    "answers 403 to %s without recording (T08)",
    async (role) => {
      const repository = fakeRepository(true);
      const { app } = appWith(repository, role);

      await request(app).post("/churn-risk/C1/contact").expect(403);

      expect(repository.recordContact).not.toHaveBeenCalled();
    },
  );
});

describe("churn risk unmark route", () => {
  it("answers 200 with no contact, restricted to the seller (T18)", async () => {
    const repository = fakeRepository(true);
    const { app } = appWith(repository, "SELLER");

    const response = await request(app).delete("/churn-risk/C1/contact");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ customerCode: "C1", contactedAt: null });
    expect(repository.clearContact).toHaveBeenCalledWith({
      customerCode: "C1",
      userId,
      clearedAt: NOW,
      sellerUserId: userId,
    });
  });

  it("does not restrict the manager to a portfolio (T18)", async () => {
    const repository = fakeRepository(true);
    const { app } = appWith(repository, "MANAGER");

    await request(app).delete("/churn-risk/C1/contact").expect(200);

    expect(repository.clearContact).toHaveBeenCalledWith({
      customerCode: "C1",
      userId,
      clearedAt: NOW,
    });
  });

  it("answers 404 when no customer is in reach (T19)", async () => {
    const { app } = appWith(fakeRepository(false), "SELLER");

    const response = await request(app).delete("/churn-risk/C1/contact");

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ detail: "Customer was not found." });
  });

  it.each(["FINANCE", "ADMIN"] as const)(
    "answers 403 to %s without clearing (T19)",
    async (role) => {
      const repository = fakeRepository(true);
      const { app } = appWith(repository, role);

      await request(app).delete("/churn-risk/C1/contact").expect(403);

      expect(repository.clearContact).not.toHaveBeenCalled();
    },
  );
});

describe("churn risk routes on a storage failure (T09)", () => {
  const fail = () =>
    Promise.reject(
      new Error(
        'relation failed for "Comercial Surubim LTDA" with customer C0042',
      ),
    );
  const failing = createChurnRiskRepository({
    $queryRaw: fail,
    $executeRaw: fail,
  } as unknown as Database);

  it.each([
    ["get", "/churn-risk"],
    ["post", "/churn-risk/C0042/contact"],
    ["delete", "/churn-risk/C0042/contact"],
  ] as const)(
    "answers %s %s with a generic 500 and logs no customer data",
    async (method, path) => {
      const { app, log } = appWith(failing, "MANAGER");

      const response = await request(app)[method](path);

      expect(response.status).toBe(500);
      expect(response.body).toMatchObject({
        detail: "An unexpected error occurred.",
      });
      expect(JSON.stringify(response.body)).not.toMatch(
        /Surubim|relation failed/,
      );
      expect(log()).toContain("Unhandled request error");
      // The request line holds the path the caller sent; the error must not
      // add anything from the database.
      const errorLine = log()
        .split("\n")
        .find((line) => line.includes("Unhandled request error"));
      const logged = JSON.parse(errorLine ?? "{}") as { err?: unknown };
      expect(JSON.stringify(logged.err)).not.toMatch(
        /Surubim|C0042|relation failed/,
      );
    },
  );
});

describe("churn risk list response (T16)", () => {
  it("drops anything storage returns beyond the contract", async () => {
    const row = {
      customerCode: "C1",
      companyName: "Synthetic C1",
      seller: "Seller One",
      segment: "Revenda",
      lastPurchaseOn: "2026-09-20",
      revenue12mCents: 100,
      contactedAt: null,
      score: null,
      cnpj: "00000000000191",
    };
    const repository = {
      readRisk: vi.fn().mockResolvedValue({
        modelScoredOn: null,
        customers: [row],
      }),
      recordContact: vi.fn(),
      clearContact: vi.fn(),
    };
    const { app } = appWith(repository, "MANAGER");

    const response = await request(app).get("/churn-risk").expect(200);

    expect(response.text).toContain("Synthetic C1");
    expect(response.text).not.toMatch(/cnpj|00000000000191|score"/);
  });
});
