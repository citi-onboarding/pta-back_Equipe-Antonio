import { afterEach, describe, expect, it } from "vitest";

import {
  addBusinessDays,
  addDays,
  addMonths,
  businessDaysBetween,
  databaseDateToIsoDay,
  daysBetween,
  isCivilDate,
  isMonday,
  isYearMonth,
  lastClosedWeek,
  monthBounds,
  monthOf,
  previousWeek,
  todayInRecife,
  weekStartingOn,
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

describe("addDays", () => {
  it.each([
    { date: "2026-11-30", days: 0, expected: "2026-11-30" },
    { date: "2026-11-30", days: 1, expected: "2026-12-01" },
    { date: "2026-11-30", days: -30, expected: "2026-10-31" },
    { date: "2027-03-01", days: -1, expected: "2027-02-28" },
    { date: "2028-03-01", days: -1, expected: "2028-02-29" },
    { date: "2027-01-15", days: -30, expected: "2026-12-16" },
    { date: "2026-12-31", days: 1, expected: "2027-01-01" },
  ])(
    "adds $days days to $date giving $expected",
    ({ date, days, expected }) => {
      expect(addDays(date, days)).toBe(expected);
    },
  );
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

describe("lastClosedWeek", () => {
  it("excludes the week whose Sunday is today", () => {
    expect(lastClosedWeek("2026-11-29")).toEqual({
      start: "2026-11-16",
      end: "2026-11-22",
    });
  });

  it("returns the week that ended yesterday on a Monday", () => {
    expect(lastClosedWeek("2026-11-30")).toEqual({
      start: "2026-11-23",
      end: "2026-11-29",
    });
  });
});

describe("weekStartingOn and previousWeek", () => {
  it("runs from Monday to Sunday", () => {
    expect(weekStartingOn("2026-11-23")).toEqual({
      start: "2026-11-23",
      end: "2026-11-29",
    });
  });

  it("crosses a month boundary", () => {
    expect(weekStartingOn("2026-10-26")).toEqual({
      start: "2026-10-26",
      end: "2026-11-01",
    });
    expect(previousWeek(weekStartingOn("2026-11-02"))).toEqual({
      start: "2026-10-26",
      end: "2026-11-01",
    });
  });

  it("returns the week before", () => {
    expect(previousWeek(weekStartingOn("2026-11-23"))).toEqual({
      start: "2026-11-16",
      end: "2026-11-22",
    });
  });
});

describe("isMonday", () => {
  it("accepts a Monday and rejects a Wednesday", () => {
    expect(isMonday("2026-11-23")).toBe(true);
    expect(isMonday("2026-11-25")).toBe(false);
  });
});

describe("isCivilDate", () => {
  it("accepts a real YYYY-MM-DD date and rejects anything else", () => {
    expect(isCivilDate("2026-11-23")).toBe(true);
    expect(isCivilDate("2028-02-29")).toBe(true);
    expect(isCivilDate("2026-02-30")).toBe(false);
    expect(isCivilDate("2026-13-01")).toBe(false);
    expect(isCivilDate("2026-11-2")).toBe(false);
    expect(isCivilDate("23/11/2026")).toBe(false);
    expect(isCivilDate("abc")).toBe(false);
    expect(isCivilDate("")).toBe(false);
  });
});

describe("monthOf", () => {
  it.each([
    { date: "2026-12-06", expected: "2026-12" },
    { date: "2025-01-01", expected: "2025-01" },
    { date: "2026-11-30", expected: "2026-11" },
  ])("returns $expected for $date", ({ date, expected }) => {
    expect(monthOf(date)).toBe(expected);
  });
});

describe("addMonths", () => {
  it.each([
    { month: "2026-10", months: -12, expected: "2025-10" },
    { month: "2025-01", months: -1, expected: "2024-12" },
    { month: "2025-12", months: 1, expected: "2026-01" },
    { month: "2026-03", months: 0, expected: "2026-03" },
    { month: "2025-01", months: 23, expected: "2026-12" },
  ])("moves $month by $months to $expected", ({ month, months, expected }) => {
    expect(addMonths(month, months)).toBe(expected);
  });
});

describe("monthBounds", () => {
  it.each([
    { month: "2025-02", expected: { start: "2025-02-01", end: "2025-02-28" } },
    { month: "2028-02", expected: { start: "2028-02-01", end: "2028-02-29" } },
    { month: "2026-12", expected: { start: "2026-12-01", end: "2026-12-31" } },
    { month: "2026-04", expected: { start: "2026-04-01", end: "2026-04-30" } },
  ])("runs from the first to the last day of $month", ({ month, expected }) => {
    expect(monthBounds(month)).toEqual(expected);
  });
});

describe("isYearMonth", () => {
  it("accepts YYYY-MM with a month from 01 to 12 and rejects anything else", () => {
    expect(isYearMonth("2026-03")).toBe(true);
    expect(isYearMonth("2025-01")).toBe(true);
    expect(isYearMonth("2026-12")).toBe(true);
    expect(isYearMonth("2026-13")).toBe(false);
    expect(isYearMonth("2026-00")).toBe(false);
    expect(isYearMonth("2026-3")).toBe(false);
    expect(isYearMonth("2026-03-01")).toBe(false);
    expect(isYearMonth("março")).toBe(false);
    expect(isYearMonth("")).toBe(false);
  });
});

describe("business days", () => {
  it.each([
    ["2026-12-03", "2026-12-07", 2],
    ["2026-12-04", "2026-12-07", 1],
    ["2026-12-04", "2026-12-08", 2],
    ["2026-12-07", "2026-12-07", 0],
  ] as const)("counts weekdays from %s through %s", (from, to, expected) => {
    expect(businessDaysBetween(from, to)).toBe(expected);
  });

  it("adds one weekday to Friday and returns Monday", () => {
    expect(addBusinessDays("2026-12-04", 1)).toBe("2026-12-07");
  });

  it("counts a weekday holiday", () => {
    expect(addBusinessDays("2026-12-24", 1)).toBe("2026-12-25");
  });
});
