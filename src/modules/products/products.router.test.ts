import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { problemHandler } from "../../shared/http/problem.js";
import { createProductsRouter } from "./products.router.js";

type Service = Parameters<typeof createProductsRouter>[0];

type Role = "SELLER" | "MANAGER" | "FINANCE" | "ADMIN";

const found = {
  code: "P00012",
  description: "Disjuntor 20A",
  unit: "UN",
  listPriceCents: 1890,
};

function fakeService(overrides: Partial<Service> = {}): Service {
  return {
    search: vi.fn(() => Promise.resolve({ products: [found] })),
    ...overrides,
  };
}

function appWith(service: Service, role: Role | undefined) {
  const app = express();
  app.use(
    (
      _request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      response.locals.authenticatedUser =
        role === undefined
          ? undefined
          : { id: "user-1", email: "u@example.com", role };
      next();
    },
  );
  app.use("/products", createProductsRouter(service));
  app.use(problemHandler);
  return app;
}

describe("products router", () => {
  it.each([
    { name: "missing", url: "/products" },
    { name: "one character", url: "/products?search=a" },
    { name: "one character with spaces", url: "/products?search=%20a%20" },
    { name: "101 characters", url: `/products?search=${"x".repeat(101)}` },
  ])(
    "answers 400 and does not search when the text is $name",
    async ({ url }) => {
      const service = fakeService();

      const response = await request(appWith(service, "SELLER")).get(url);

      expect(response.status).toBe(400);
      expect(response.type).toBe("application/problem+json");
      expect(service.search).not.toHaveBeenCalled();
    },
  );

  it.each(["SELLER", "MANAGER", "FINANCE"] as const)(
    "lets %s search and searches the trimmed text",
    async (role) => {
      const service = fakeService();

      const response = await request(appWith(service, role))
        .get("/products")
        .query({ search: " cabo " });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ products: [found] });
      expect(service.search).toHaveBeenCalledWith("cabo");
    },
  );

  it("answers 403 for ADMIN without searching", async () => {
    const service = fakeService();

    const response = await request(appWith(service, "ADMIN")).get(
      "/products?search=cabo",
    );

    expect(response.status).toBe(403);
    expect(service.search).not.toHaveBeenCalled();
  });

  it("answers 500 with a generic detail when the answer breaks its schema", async () => {
    const service = fakeService({
      search: vi.fn(() =>
        Promise.resolve({
          products: [{ ...found, listPriceCents: 18.9 }],
        }),
      ),
    });

    const response = await request(appWith(service, "SELLER")).get(
      "/products?search=cabo",
    );

    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("Disjuntor");
  });
});
