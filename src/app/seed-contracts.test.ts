import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildSeedContracts } from "../../prisma/seed-contracts.js";
import { describeContract } from "../modules/contracts/contracts.service.js";

const warningDays = 30;
const days = ["2026-11-30", "2027-06-15"];
const cnpjPattern = /\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;
const seedSource = readFileSync(
  new URL("../../prisma/seed-contracts.ts", import.meta.url),
  "utf8",
);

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

  it("holds no real number, CNPJ or CNPJ field (T20)", () => {
    expect(contracts.some((contract) => "cnpj" in contract)).toBe(false);
    for (const contract of contracts) {
      expect(contract.number).not.toMatch(/^CF-/);
    }
    expect(JSON.stringify(contracts)).not.toMatch(cnpjPattern);
  });
});

describe("the seed source", () => {
  it("holds no real contract number or CNPJ (T20)", () => {
    expect(seedSource).not.toMatch(/CF-/);
    expect(seedSource).not.toMatch(cnpjPattern);
    expect(seedSource.toLowerCase()).not.toContain("cnpj");
  });
});
