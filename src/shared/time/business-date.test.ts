import { afterEach, describe, expect, it } from "vitest";

import {
  databaseDateToIsoDay,
  daysBetween,
  todayInRecife,
} from "./business-date.js";

describe("todayInRecife", () => {
  it.each([
    { now: "2026-11-30T02:59:59Z", expected: "2026-11-29" },
    { now: "2026-11-30T03:00:00Z", expected: "2026-11-30" },
    { now: "2026-11-30T00:00:00Z", expected: "2026-11-29" },
    { now: "2026-11-30T23:59:59Z", expected: "2026-11-30" },
    { now: "2027-01-01T02:59:59Z", expected: "2026-12-31" },
    { now: "2027-01-01T03:00:00Z", expected: "2027-01-01" },
    { now: "2028-03-01T02:59:59Z", expected: "2028-02-29" },
  ])("returns $expected at $now", ({ now, expected }) => {
    expect(todayInRecife(new Date(now))).toBe(expected);
  });
});

describe("daysBetween", () => {
  it.each([
    { from: "2026-11-17", to: "2026-11-29", expected: 12 },
    { from: "2026-11-29", to: "2026-11-29", expected: 0 },
    { from: "2026-11-29", to: "2026-11-17", expected: -12 },
    { from: "2026-10-25", to: "2026-11-03", expected: 9 },
    { from: "2026-12-30", to: "2027-01-02", expected: 3 },
    { from: "2028-02-28", to: "2028-03-01", expected: 2 },
    { from: "2027-02-28", to: "2027-03-01", expected: 1 },
    { from: "2026-01-01", to: "2027-01-01", expected: 365 },
    { from: "2028-01-01", to: "2029-01-01", expected: 366 },
  ])("counts $expected days from $from to $to", ({ from, to, expected }) => {
    expect(daysBetween(from, to)).toBe(expected);
  });
});

describe("databaseDateToIsoDay", () => {
  const originalTimeZone = process.env.TZ;

  afterEach(() => {
    if (originalTimeZone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTimeZone;
    }
  });

  it.each(["America/Recife", "UTC", "Pacific/Auckland"])(
    "keeps the stored calendar day when the process runs in %s",
    (timeZone) => {
      process.env.TZ = timeZone;

      expect(databaseDateToIsoDay(new Date("2026-11-17T00:00:00.000Z"))).toBe(
        "2026-11-17",
      );
      expect(databaseDateToIsoDay(new Date("2028-02-29T00:00:00.000Z"))).toBe(
        "2028-02-29",
      );
    },
  );
});
