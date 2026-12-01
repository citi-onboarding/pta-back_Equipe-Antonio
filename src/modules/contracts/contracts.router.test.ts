import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import type { Database } from "../../shared/database/create-database.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createContractsRepository } from "./contracts.repository.js";
import { createContractsRouter } from "./contracts.router.js";
import { createContractsService } from "./contracts.service.js";

type Service = Parameters<typeof createContractsRouter>[0];
type Role = "SELLER" | "MANAGER" | "FINANCE" | "ADMIN";
interface SessionUser {
  id: string;
  email: string;
  role: Role;
}
type LogError = (payload: { err: unknown }, message: string) => void;

const manager: SessionUser = {
  id: "user-1",
  email: "manager@example.com",
  role: "MANAGER",
};

const listed = {
  asOf: "2026-11-30",
  contracts: [
    {
      number: "T-001",
      customer: { code: "C0001", companyName: "Fictional Company" },
      endsOn: "2027-02-15",
      noticeDeadline: "2026-12-17",
      situation: "notify_by" as const,
      hasAmendment: true,
    },
  ],
};

function appWith(
  service: Service,
  user: SessionUser | undefined,
  logError = vi.fn<LogError>(),
) {
  const app = express();
  app.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: logError } });
      res.locals.authenticatedUser = user;
      next();
    },
  );
  app.use("/contracts", createContractsRouter(service));
  app.use(problemHandler);
  return app;
}

function fakeService(list = vi.fn(() => Promise.resolve(listed))): Service {
  return { list };
}

describe("contracts router", () => {
  it("answers a manager with the validated list", async () => {
    const service = fakeService();

    const response = await request(appWith(service, manager)).get("/contracts");

    expect(response.status).toBe(200);
    expect(response.body).toEqual(listed);
  });

  it.each(["SELLER", "FINANCE", "ADMIN"] as Role[])(
    "answers 403 to %s and does not call the service",
    async (role) => {
      const service = fakeService();

      const response = await request(
        appWith(service, { ...manager, role }),
      ).get("/contracts");

      expect(response.status).toBe(403);
      expect(response.type).toBe("application/problem+json");
      expect(service.list).not.toHaveBeenCalled();
      expect(JSON.stringify(response.body)).not.toContain("T-001");
      expect(JSON.stringify(response.body)).not.toContain("Fictional Company");
    },
  );

  it("answers 401 without a session", async () => {
    const service = fakeService();

    const response = await request(appWith(service, undefined)).get(
      "/contracts",
    );

    expect(response.status).toBe(401);
    expect(service.list).not.toHaveBeenCalled();
  });
});

describe("contracts router server faults", () => {
  const genericProblem = {
    type: "about:blank",
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected error occurred.",
  };

  function expectLoggedWithoutData(
    logError: ReturnType<typeof vi.fn<LogError>>,
  ) {
    expect(logError).toHaveBeenCalledOnce();
    const logged = logError.mock.calls[0]?.[0].err;
    expect(logged).toBeInstanceOf(Error);
    expect(logged).not.toBeInstanceOf(ZodError);
    expect((logged as Error).cause).toBeUndefined();
    expect((logged as Error).message).not.toContain("Fictional Company");
  }

  it("answers a generic 500 and logs no name when the database error carries a company name (T13)", async () => {
    const database = {
      contract: {
        findMany: vi
          .fn()
          .mockRejectedValue(new Error('failed for "Fictional Company"')),
      },
    } as unknown as Database;
    const service = createContractsService(
      createContractsRepository(database),
      () => new Date("2026-11-30T12:00:00Z"),
      30,
    );
    const logError = vi.fn<LogError>();

    const response = await request(appWith(service, manager, logError)).get(
      "/contracts",
    );

    expect(response.status).toBe(500);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject(genericProblem);
    expect(JSON.stringify(response.body)).not.toContain("Fictional Company");
    expectLoggedWithoutData(logError);
  });

  it("answers a generic 500, not a 400, when the service answer breaks the response schema", async () => {
    const broken = {
      ...listed,
      contracts: [{ ...listed.contracts[0], situation: "renewed" }],
    };
    const logError = vi.fn<LogError>();
    const service = fakeService(vi.fn(() => Promise.resolve(broken as never)));

    const response = await request(appWith(service, manager, logError)).get(
      "/contracts",
    );

    expect(response.status).toBe(500);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject(genericProblem);
    expectLoggedWithoutData(logError);
  });
});
