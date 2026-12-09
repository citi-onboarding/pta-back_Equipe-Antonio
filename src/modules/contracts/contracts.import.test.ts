import { describe, expect, it, vi } from "vitest";

import {
  importContracts,
  parseContractImport,
  type ContractImportRow,
  type ContractsImportRepository,
} from "./contracts.import.js";

const validRow = {
  number: "IMP-001",
  customerCode: "C9001",
  startsOn: "2026-01-01",
  endsOn: "2026-12-31",
  noticeDays: 30,
  autoRenewal: false,
  paymentTermsDays: 28,
  minimumMonthlyCents: 100_000,
  hasAmendment: false,
};

function rowNumbered(index: number) {
  return { ...validRow, number: `IMP-${String(index).padStart(4, "0")}` };
}

describe("parseContractImport", () => {
  it("accepts a valid file and trims the contract number (T16)", () => {
    const result = parseContractImport([
      { ...validRow, number: "  IMP-001  " },
      rowNumbered(2),
    ]);

    expect(result).toEqual({
      ok: true,
      rows: [validRow, rowNumbered(2)],
    });
  });

  it.each([
    {
      name: "an impossible calendar date",
      input: [{ ...validRow, startsOn: "2026-02-30" }],
      issues: ["0.startsOn"],
    },
    {
      name: "an unknown key",
      input: [{ ...validRow, extra: "x" }],
      issues: ["0"],
    },
    {
      name: "a minimum volume above the integer maximum",
      input: [{ ...validRow, minimumMonthlyCents: 2_147_483_648 }],
      issues: ["0.minimumMonthlyCents"],
    },
    {
      name: "an end date before the start date",
      input: [{ ...validRow, startsOn: "2026-06-01", endsOn: "2026-05-31" }],
      issues: ["0.endsOn"],
    },
    {
      name: "a repeated number",
      input: [validRow, { ...validRow, customerCode: "C9002" }],
      issues: ["1.number"],
    },
    { name: "an empty file", input: [], issues: ["(file)"] },
    {
      name: "an object instead of a list",
      input: { rows: [validRow] },
      issues: ["(file)"],
    },
    {
      name: "more than 1000 rows",
      input: Array.from({ length: 1001 }, (_, index) => rowNumbered(index)),
      issues: ["(file)"],
    },
  ])("rejects $name with field paths only (T17)", ({ input, issues }) => {
    const result = parseContractImport(input);

    expect(result).toEqual({ ok: false, issues });
  });

  it("never echoes a value from the file in the issues (T17)", () => {
    const result = parseContractImport([
      { ...validRow, number: "SECRET-NUMBER-77", startsOn: "SECRET-DATE-77" },
    ]);

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("SECRET");
  });
});

describe("importContracts", () => {
  const rows = [
    validRow,
    rowNumbered(2),
    { ...rowNumbered(3), customerCode: "C9002" },
  ] as ContractImportRow[];

  function fakeRepository(existing: string[]) {
    return {
      findExistingCustomerCodes: vi.fn(() => Promise.resolve(existing)),
      upsertContracts: vi.fn(() =>
        Promise.resolve<"written" | "confirmed_proposal">("written"),
      ),
    } satisfies ContractsImportRepository;
  }

  it("writes every row in one call when every customer exists (T16)", async () => {
    const repository = fakeRepository(["C9001", "C9002"]);

    const result = await importContracts(repository, rows);

    expect(result).toEqual({ ok: true, written: 3 });
    expect(repository.findExistingCustomerCodes).toHaveBeenCalledWith([
      "C9001",
      "C9002",
    ]);
    expect(repository.upsertContracts).toHaveBeenCalledOnce();
    expect(repository.upsertContracts).toHaveBeenCalledWith(rows);
  });

  it("writes nothing and counts the unknown customers (T17)", async () => {
    const repository = fakeRepository(["C9001"]);

    const result = await importContracts(repository, rows);

    expect(result).toEqual({ ok: false, unknownCustomers: 1 });
    expect(repository.upsertContracts).not.toHaveBeenCalled();
  });

  it("refuses a legacy import after a manager-confirmed proposal", async () => {
    const repository = fakeRepository(["C9001", "C9002"]);
    repository.upsertContracts.mockResolvedValue("confirmed_proposal");

    expect(await importContracts(repository, rows)).toEqual({
      ok: false,
      confirmedProposal: true,
    });
    expect(repository.upsertContracts).toHaveBeenCalledOnce();
  });
});

describe("notice deadline range", () => {
  it("rejects an import whose deadline precedes the supported range", () => {
    expect(
      parseContractImport([
        {
          ...validRow,
          startsOn: "0001-01-01",
          endsOn: "0001-01-01",
          noticeDays: 1,
        },
      ]),
    ).toEqual({ ok: false, issues: ["0.noticeDays"] });
  });

  it("accepts the earliest representable deadline", () => {
    expect(
      parseContractImport([
        {
          ...validRow,
          startsOn: "0001-01-01",
          endsOn: "0001-01-02",
          noticeDays: 1,
        },
      ]).ok,
    ).toBe(true);
  });
});

describe("start date range", () => {
  it("rejects a start date before 0001-01-01 naming only the field", () => {
    const result = parseContractImport([
      { ...validRow, startsOn: "0000-06-01" },
    ]);

    expect(result).toEqual({ ok: false, issues: ["0.startsOn"] });
    expect(JSON.stringify(result)).not.toContain("0000-06-01");
  });

  it("accepts a start date of 0001-01-01", () => {
    expect(
      parseContractImport([{ ...validRow, startsOn: "0001-01-01" }]).ok,
    ).toBe(true);
  });
});
