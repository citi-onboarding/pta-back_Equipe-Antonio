import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildSeedContracts } from "../../prisma/seed-contracts.js";
import { describeContract } from "../modules/contracts/contracts.service.js";
import { addDays, daysBetween } from "../shared/time/business-date.js";

const warningDays = 30;
const days = ["2026-11-30", "2027-06-15"];
// A formatted CNPJ (00.000.000/0000-00) or 14 digits in a row.
const cnpjPattern = /\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;
const realContractNumberPrefix = "CF-";
const seedSources = ["prisma/seed.ts", "prisma/seed-contracts.ts"];

function readSeedSource(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

/** The kinds of real identifier in a text: a CNPJ or a real contract number. */
function realIdentifiers(text: string): string[] {
  const found = [];
  if (cnpjPattern.test(text)) found.push("cnpj");
  if (text.includes(realContractNumberPrefix)) found.push("contract number");
  return found;
}

describe.each(days)("buildSeedContracts on %s", (today) => {
  const contracts = buildSeedContracts(today);

  it("builds 6 fictional contracts for customers C0001 to C0006 (T19)", () => {
    expect(contracts).toHaveLength(6);
    expect(contracts.map((contract) => contract.customerCode)).toEqual([
      "C0001",
      "C0002",
      "C0003",
      "C0004",
      "C0005",
      "C0006",
    ]);
    for (const contract of contracts) {
      expect(contract.number).toMatch(/^DEMO-\d{3}$/);
      expect(contract.endsOn >= contract.startsOn).toBe(true);
      expect(contract.noticeDays).toBeGreaterThanOrEqual(0);
      expect(contract.paymentTermsDays).toBeGreaterThanOrEqual(0);
      expect(contract.minimumMonthlyCents).toBeGreaterThan(0);
      expect(contract.minimumMonthlyCents % 100_000).toBe(0);
    }
    expect(new Set(contracts.map((contract) => contract.number)).size).toBe(6);
  });

  it("covers the four situations, an amendment and an auto-renewal (T19)", () => {
    const situations = new Set(
      contracts.map(
        (contract) => describeContract(contract, today, warningDays).situation,
      ),
    );

    expect(situations).toEqual(
      new Set(["on_track", "notify_by", "notice_overdue", "expired"]),
    );
    expect(contracts.some((contract) => contract.hasAmendment)).toBe(true);
    expect(contracts.some((contract) => contract.autoRenewal)).toBe(true);
  });

  it("includes a contract above BRL 50,000.00 that is notify_by only through the 60-day window", () => {
    const large = contracts.find(
      (contract) => contract.minimumMonthlyCents > 5_000_000,
    );

    expect(large).toBeDefined();
    if (large === undefined) return;
    const noticeDeadline = addDays(large.endsOn, -large.noticeDays);
    expect(describeContract(large, today, warningDays).situation).toBe(
      "notify_by",
    );
    expect(daysBetween(today, noticeDeadline)).toBeGreaterThan(warningDays);
  });

  it("holds no real number, CNPJ or CNPJ field (T20)", () => {
    expect(contracts.some((contract) => "cnpj" in contract)).toBe(false);
    for (const contract of contracts) {
      expect(contract.number).not.toMatch(/^CF-/);
    }
    expect(JSON.stringify(contracts)).not.toMatch(cnpjPattern);
  });
});

describe("the seed sources", () => {
  it.each(seedSources)(
    "%s holds no real contract number or CNPJ (T20)",
    (path) => {
      expect(realIdentifiers(readSeedSource(path))).toEqual([]);
    },
  );

  it.each([
    {
      name: "a formatted CNPJ",
      text: 'cnpj: "00.000.000/0001-91"',
      found: ["cnpj"],
    },
    {
      name: "14 digits in a row",
      text: "const id = 00000000000191;",
      found: ["cnpj"],
    },
    {
      name: "a real contract number",
      text: 'number: "CF-TEST"',
      found: ["contract number"],
    },
    { name: "only the word cnpj", text: "// no cnpj field here", found: [] },
  ])("flags $name in a fixture", ({ text, found }) => {
    expect(realIdentifiers(text)).toEqual(found);
  });
});
