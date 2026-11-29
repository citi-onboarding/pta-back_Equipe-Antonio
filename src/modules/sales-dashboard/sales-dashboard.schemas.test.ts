import { describe, expect, it } from "vitest";

import { weeklyRevenueQuerySchema } from "./sales-dashboard.schemas.js";

describe("weeklyRevenueQuerySchema", () => {
  it("accepts a missing weekStart", () => {
    expect(weeklyRevenueQuerySchema.parse({})).toEqual({});
  });

  it("accepts a Monday and ignores unknown parameters", () => {
    expect(
      weeklyRevenueQuerySchema.parse({ weekStart: "2026-11-23", other: "x" }),
    ).toEqual({ weekStart: "2026-11-23" });
  });

  it.each([
    ["a Wednesday", "2026-11-25"],
    ["a short day", "2026-11-2"],
    ["a Brazilian date", "23/11/2026"],
    ["text", "abc"],
    ["an empty value", ""],
    ["a non-existent date", "2026-02-30"],
    ["a repeated parameter", ["2026-11-09", "2026-11-16"]],
  ])("rejects %s", (_label, weekStart) => {
    expect(weeklyRevenueQuerySchema.safeParse({ weekStart }).success).toBe(
      false,
    );
  });
});
