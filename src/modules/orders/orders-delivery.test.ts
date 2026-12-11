import { describe, expect, it } from "vitest";

import { erpRetryNotBefore } from "./orders-delivery.js";
import { retryTooEarly } from "./orders-delivery.service.js";

const at = new Date("2026-12-11T12:00:00.000Z");
const dayMs = 24 * 60 * 60 * 1000;

describe("erpRetryNotBefore", () => {
  it("keeps a wait within 24 hours as the ERP asked", () => {
    expect(erpRetryNotBefore(at, 3_600_000)).toEqual(
      new Date(at.getTime() + 3_600_000),
    );
    expect(erpRetryNotBefore(at, dayMs)).toEqual(
      new Date(at.getTime() + dayMs),
    );
  });

  // 84.1 (D1 of Antonio, 2026-12-11).
  it("caps a longer wait at 24 hours", () => {
    const tenYearsMs = 10 * 365 * dayMs;

    expect(erpRetryNotBefore(at, tenYearsMs)).toEqual(
      new Date(at.getTime() + dayMs),
    );
  });

  it("treats a wait past year 9999 as no wait, before the cap", () => {
    expect(erpRetryNotBefore(at, 999_999_999_999_000)).toBeUndefined();
    expect(erpRetryNotBefore(at, undefined)).toBeUndefined();
  });
});

describe("retryTooEarly", () => {
  it("asks for a few seconds up to one minute", () => {
    const problem = retryTooEarly(60_000);

    expect(problem.message).toBe(
      "Aguarde alguns segundos para tentar de novo.",
    );
    expect(problem.headers).toEqual({ "Retry-After": "60" });
  });

  // 84.2: a longer wait says roughly how many minutes are left.
  it("says how many minutes are left past one minute", () => {
    const problem = retryTooEarly(3_569_000);

    expect(problem.message).toBe(
      "Aguarde cerca de 60 minutos para tentar de novo.",
    );
    expect(problem.headers).toEqual({ "Retry-After": "3569" });
  });
});
