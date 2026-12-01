import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createProductsRepository } from "./products.repository.js";
import { createProductsRouter } from "./products.router.js";
import { createProductsService } from "./products.service.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let role: "SELLER" | "MANAGER" | "FINANCE" | "ADMIN" = "SELLER";

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

function app() {
  const server = express();
  server.use(
    (
      _request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      response.locals.authenticatedUser = {
        id: "user-1",
        email: "u@example.com",
        role,
      };
      next();
    },
  );
  server.use(
    "/products",
    createProductsRouter(createProductsService(createProductsRepository(db()))),
  );
  server.use(problemHandler);
  return server;
}

async function insertProduct(
  code: string,
  description: string,
  overrides: { active?: boolean; unit?: string; listPriceCents?: number } = {},
) {
  await db().product.create({
    data: {
      erpCode: code,
      description,
      category: "Cabos",
      unit: "UN",
      listPriceCents: 1890,
      active: true,
      erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      ...overrides,
    },
  });
}

beforeEach(async () => {
  role = "SELLER";
  await db().product.deleteMany();
});

describe("GET /products against a real database", () => {
  it("returns only active matches with the four documented keys", async () => {
    await insertProduct("P00031", "Cabo Flexível 2,5mm", { unit: "M" });
    await insertProduct("p00012", "Disjuntor 20A");
    await insertProduct("P00040", "Cabo Antigo", { active: false });

    for (const asRole of ["SELLER", "MANAGER", "FINANCE"] as const) {
      role = asRole;
      const response = await request(app())
        .get("/products")
        .query({ search: "flexivel" });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        products: [
          {
            code: "P00031",
            description: "Cabo Flexível 2,5mm",
            unit: "M",
            listPriceCents: 1890,
          },
        ],
      });
    }

    const byCode = await request(app())
      .get("/products")
      .query({ search: "P0001" });
    expect(
      byCode.body.products.map((item: { code: string }) => item.code),
    ).toEqual(["p00012"]);
    const inactive = await request(app())
      .get("/products")
      .query({ search: "antigo" });
    expect(inactive.body).toEqual({ products: [] });
  });

  it("returns exactly 20 of 25 matches, ordered by description", async () => {
    for (let index = 0; index < 25; index += 1) {
      await insertProduct(
        `P${String(index).padStart(5, "0")}`,
        `Cabo ${String(index).padStart(2, "0")}`,
      );
    }

    const response = await request(app())
      .get("/products")
      .query({ search: "cabo" });

    expect(response.status).toBe(200);
    expect(response.body.products).toHaveLength(20);
    expect(response.body.products[0].description).toBe("Cabo 00");
    expect(response.body.products[19].description).toBe("Cabo 19");
  });

  it("treats wildcard characters as plain text", async () => {
    await insertProduct("P00001", "Cabo 100");

    const response = await request(app())
      .get("/products")
      .query({ search: "%%" });

    expect(response.body).toEqual({ products: [] });
  });

  it("refuses an ADMIN with 403", async () => {
    role = "ADMIN";

    const response = await request(app())
      .get("/products")
      .query({ search: "cabo" });

    expect(response.status).toBe(403);
  });
});
