import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { HttpProblem, problemHandler } from "../../shared/http/problem.js";
import type { CustomerRecord } from "./customers.service.js";
import { createCustomersRouter } from "./customers.router.js";

type Service = Parameters<typeof createCustomersRouter>[0];

interface SessionUser {
  id: string;
  email: string;
  role: "SELLER" | "MANAGER" | "FINANCE" | "ADMIN";
}

const summary = {
  code: "C0001",
  companyName: "Construtora Maracatu",
  cnpj: "12.345.678/0001-90",
  city: "Recife",
  state: "PE",
  seller: "Juliana Freitas",
  status: "ATIVO",
} as const;

const record: CustomerRecord = {
  ...summary,
  segment: "Construtoras",
  creditLimitCents: 5_000_000,
  openCents: 1_800_000,
  overdueCents: 600_000,
  availableCents: 2_600_000,
  overdueReceivables: [
    { number: 3, amountCents: 600_000, dueOn: "2026-11-17", daysOverdue: 12 },
  ],
  newOrder: { allowed: false, reasons: ["OVERDUE_RECEIVABLES"] },
  asOf: "2026-11-29",
};

const seller: SessionUser = {
  id: "user-1",
  email: "juliana@example.com",
  role: "SELLER",
};

function fakeService(overrides: Partial<Service> = {}): Service {
  return {
    search: vi.fn(() => Promise.resolve({ customers: [summary] })),
    getRecord: vi.fn(() => Promise.resolve(record)),
    ...overrides,
  };
}

function appWith(service: Service, user: SessionUser | undefined) {
  const app = express();
  app.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: vi.fn() } });
      res.locals.authenticatedUser = user;
      next();
    },
  );
  app.use("/customers", createCustomersRouter(service));
  app.use(problemHandler);
  return app;
}

describe("customers router search", () => {
  it.each([
    { name: "missing", url: "/customers" },
    { name: "empty", url: "/customers?search=" },
    { name: "one character", url: "/customers?search=a" },
    { name: "one character with spaces", url: "/customers?search=%20a%20" },
    { name: "one wildcard character", url: "/customers?search=%25" },
    { name: "101 characters", url: `/customers?search=${"x".repeat(101)}` },
    { name: "sent twice", url: "/customers?search=ab&search=cd" },
  ])(
    "answers 400 problem+json and does not search when the text is $name",
    async ({ url }) => {
      const service = fakeService();

      const response = await request(appWith(service, seller)).get(url);

      expect(response.status).toBe(400);
      expect(response.type).toBe("application/problem+json");
      expect(service.search).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "2 characters", sent: "ab", searched: "ab" },
    {
      name: "100 characters",
      sent: "x".repeat(100),
      searched: "x".repeat(100),
    },
    { name: "2 characters with spaces", sent: " ab ", searched: "ab" },
  ])(
    "answers 200 for a text of $name and searches the trimmed text",
    async ({ sent, searched }) => {
      const service = fakeService();

      const response = await request(appWith(service, seller))
        .get("/customers")
        .query({ search: sent });

      expect(response.status).toBe(200);
      expect(service.search).toHaveBeenCalledWith(
        { id: "user-1", role: "SELLER" },
        searched,
      );
    },
  );

  it("answers with the customers returned by the service", async () => {
    const response = await request(appWith(fakeService(), seller))
      .get("/customers")
      .query({ search: "maracatu" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ customers: [summary] });
  });

  it("keeps only the contract keys when the service returns more", async () => {
    const leaky = {
      customers: [
        {
          ...summary,
          sellerEmail: "juliana@example.com",
          registeredOn: "2020",
        },
      ],
      debug: true,
    };
    const service = fakeService({
      search: vi.fn(() => Promise.resolve(leaky)),
    });

    const response = await request(appWith(service, seller))
      .get("/customers")
      .query({ search: "maracatu" });

    expect(response.body).toEqual({ customers: [summary] });
  });
});

describe("customers router record", () => {
  it("answers with the record returned by the service and passes the code as it is", async () => {
    const service = fakeService();

    const response = await request(appWith(service, seller)).get(
      "/customers/c0001",
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(record);
    expect(service.getRecord).toHaveBeenCalledWith(
      { id: "user-1", role: "SELLER" },
      "c0001",
    );
  });

  it("keeps only the contract keys when the service returns more", async () => {
    const leaky = {
      ...record,
      sellerEmail: "juliana@example.com",
      registeredOn: "2020-01-01",
      overdueReceivables: [
        { ...record.overdueReceivables[0], erpStatus: "VENCIDO" },
      ],
    };
    const service = fakeService({
      getRecord: vi.fn(() => Promise.resolve(leaky as CustomerRecord)),
    });

    const response = await request(appWith(service, seller)).get(
      "/customers/C0001",
    );

    expect(response.body).toEqual(record);
  });

  it.each([
    { name: "65 characters", code: "x".repeat(65), status: 400 },
    { name: "64 characters", code: "x".repeat(64), status: 200 },
  ])("answers $status for a code of $name", async ({ code, status }) => {
    const service = fakeService();

    const response = await request(appWith(service, seller)).get(
      `/customers/${code}`,
    );

    expect(response.status).toBe(status);
    if (status === 400) {
      expect(response.type).toBe("application/problem+json");
      expect(service.getRecord).not.toHaveBeenCalled();
    }
  });

  it.each([
    {
      status: 403,
      title: "Forbidden",
      detail: "You do not have access to this customer.",
    },
    { status: 404, title: "Not Found", detail: "Customer was not found." },
  ])(
    "maps a $status from the service to problem+json without customer data",
    async ({ status, title, detail }) => {
      const service = fakeService({
        getRecord: vi.fn(() =>
          Promise.reject(new HttpProblem(status, title, detail)),
        ),
      });

      const response = await request(appWith(service, seller)).get(
        "/customers/C0001",
      );

      expect(response.status).toBe(status);
      expect(response.type).toBe("application/problem+json");
      expect(response.body).toMatchObject({ status, title, detail });
      expect(JSON.stringify(response.body)).not.toContain("Maracatu");
      expect(JSON.stringify(response.body)).not.toContain("12.345.678");
    },
  );
});

describe("customers router access", () => {
  const routes = [
    { name: "search", url: "/customers?search=maracatu" },
    { name: "record", url: "/customers/C0001" },
  ];

  it.each(routes)(
    "answers 403 on the $name route for an ADMIN and does not call the service",
    async ({ url }) => {
      const service = fakeService();

      const response = await request(
        appWith(service, {
          id: "admin-1",
          email: "a@example.com",
          role: "ADMIN",
        }),
      ).get(url);

      expect(response.status).toBe(403);
      expect(response.type).toBe("application/problem+json");
      expect(service.search).not.toHaveBeenCalled();
      expect(service.getRecord).not.toHaveBeenCalled();
    },
  );

  it.each(routes)(
    "answers 401 on the $name route without a session and does not call the service",
    async ({ url }) => {
      const service = fakeService();

      const response = await request(appWith(service, undefined)).get(url);

      expect(response.status).toBe(401);
      expect(response.type).toBe("application/problem+json");
      expect(service.search).not.toHaveBeenCalled();
      expect(service.getRecord).not.toHaveBeenCalled();
    },
  );

  it.each(["SELLER", "MANAGER", "FINANCE"] as const)(
    "lets a %s use both routes",
    async (role) => {
      const app = appWith(fakeService(), {
        id: "user-9",
        email: "u@example.com",
        role,
      });

      const search = await request(app)
        .get("/customers")
        .query({ search: "maracatu" });
      const opened = await request(app).get("/customers/C0001");

      expect(search.status).toBe(200);
      expect(opened.status).toBe(200);
    },
  );
});
