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
    const signed = { value: "2026-03-05", excerpt: "assinado em 05/03/2026" };
    expect(
      startsOnFromExtraction(signed, { value: null, excerpt: null }),
    ).toEqual(signed);
    expect(
      startsOnFromExtraction(signed, {
        value: "2026-04-01",
        excerpt: "vigência a partir de 01/04/2026",
      }),
    ).toEqual({
      value: "2026-04-01",
      excerpt: "vigência a partir de 01/04/2026",
    });
    expect(
      startsOnFromExtraction(
        { value: null, excerpt: null },
        { value: null, excerpt: null },
      ),
    ).toEqual({ value: null, excerpt: null });
  });

  it("keeps an ambiguous start clause empty with its own excerpt", () => {
    expect(
      startsOnFromExtraction(
        { value: "2026-03-05", excerpt: "assinado em 05/03/2026" },
        { value: null, excerpt: "vigência a partir da entrega da obra" },
      ),
    ).toEqual({ value: null, excerpt: "vigência a partir da entrega da obra" });
  });

  it("refuses a calculated date outside the supported civil range", () => {
    expect(() => endsOnForMonths("9999-12-31", 1)).toThrow(RangeError);
    expect(() => endsOnForMonths("0000-01-01", 1)).toThrow(RangeError);
  });
});
