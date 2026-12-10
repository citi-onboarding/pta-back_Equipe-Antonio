import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import type { CustomerRecord } from "../modules/customers/customers.service.js";
import { parseEnvironment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { HttpProblem } from "../shared/http/problem.js";
import { createCustomerRefresh } from "./create-customer-refresh.js";

describe("the record sent with a 503", () => {
  it("fails with a fixed message when it breaks its schema", async () => {
    const broken = {
      access: "FULL",
      companyName: "Comercial Surubim",
      availableCents: 1.5,
    } as unknown as CustomerRecord;
    // Without ERP configuration the refresh answers 503 before it reaches the
    // database.
    const refresh = createCustomerRefresh({
      database: {} as Database,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://unused:unused@localhost:5432/unused",
      }),
      records: { getRecord: () => Promise.resolve(broken) },
      logger: { warn: vi.fn() },
      now: () => new Date("2026-12-07T13:05:00Z"),
    });

    const failure = await refresh(
      { id: "user-1", role: "MANAGER" },
      "C0001",
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ZodError);
    expect(failure).not.toBeInstanceOf(HttpProblem);
    const { message, cause } = failure as Error;
    expect(message).toBe(
      "The stored customer record did not match its schema.",
    );
    expect(cause).toBeUndefined();
  });
});
