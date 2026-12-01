import { afterEach, describe, expect, it } from "vitest";

import {
  addDays,
  databaseDateToIsoDay,
  daysBetween,
  isCivilDate,
  isMonday,
  lastClosedWeek,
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
