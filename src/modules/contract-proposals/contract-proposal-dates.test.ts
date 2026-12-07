import { describe, expect, it } from "vitest";

import {
  endsOnForMonths,
  startsOnFromExtraction,
} from "./contract-proposal-dates.js";

describe("contract proposal dates", () => {
  it.each([
    ["2026-03-05", 24, "2028-03-04"],
    ["2026-01-31", 1, "2026-02-27"],
    ["2028-01-31", 1, "2028-02-28"],
    ["2026-01-30", 1, "2026-02-27"],
  ])("ends %s plus %i months on %s", (start, months, expected) => {
    expect(endsOnForMonths(start, months)).toBe(expected);
  });

  it("uses signature as start only when no separate start is written", () => {
    expect(startsOnFromExtraction("2026-03-05", null)).toBe("2026-03-05");
    expect(startsOnFromExtraction("2026-03-05", "2026-04-01")).toBe(
      "2026-04-01",
    );
    expect(startsOnFromExtraction(null, null)).toBeNull();
  });

  it("refuses a calculated date outside the supported civil range", () => {
    expect(() => endsOnForMonths("9999-12-31", 1)).toThrow(RangeError);
    expect(() => endsOnForMonths("0000-01-01", 1)).toThrow(RangeError);
  });
});
