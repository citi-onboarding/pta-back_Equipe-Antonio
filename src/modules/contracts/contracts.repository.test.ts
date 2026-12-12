import { describe, expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import { createContractsRepository } from "./contracts.repository.js";

function databaseWith(findMany: ReturnType<typeof vi.fn>): Database {
  return { contract: { findMany } } as unknown as Database;
}

describe("contracts repository", () => {
  it("reads contracts with their customer in one query and maps database dates to days", async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        number: "T-001",
        startsOn: new Date("2026-02-16T00:00:00Z"),
        endsOn: new Date("2027-02-15T00:00:00Z"),
        noticeDays: 60,
        autoRenewal: true,
        hasAmendment: true,
        customer: { erpCode: "C0001", companyName: "Fictional Company" },
      },
    ]);

    const rows = await createContractsRepository(
      databaseWith(findMany),
    ).listContracts();

    expect(findMany).toHaveBeenCalledOnce();
    expect(rows).toEqual([
      {
        number: "T-001",
        customer: { code: "C0001", companyName: "Fictional Company" },
        startsOn: "2026-02-16",
        endsOn: "2027-02-15",
        noticeDays: 60,
        autoRenewal: true,
        hasAmendment: true,
      },
    ]);
  });

  it("rethrows a database failure as a generic error without its message or cause", async () => {
    const findMany = vi
      .fn()
      .mockRejectedValue(
        new Error('Unique violation on company "Fictional Company"'),
      );

    const failure = await createContractsRepository(databaseWith(findMany))
      .listContracts()
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain("Fictional Company");
    expect((failure as Error).cause).toBeUndefined();
  });
});
