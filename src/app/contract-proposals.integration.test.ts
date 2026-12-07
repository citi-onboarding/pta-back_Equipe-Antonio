import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createContractsImportRepository } from "../modules/contracts/contracts.repository.js";
import { createContractProposalsRepository } from "../modules/contract-proposals/contract-proposals.repository.js";

let postgres: TestPostgres;
let database: Database;
const date = (value: string) => new Date(`${value}T00:00:00Z`);
const evidence = {
  customer: null,
  number: null,
  signedOn: null,
  startsOn: null,
  endsOn: null,
  durationMonths: null,
  noticeDays: null,
  autoRenewal: null,
  paymentTermsDays: null,
  minimumMonthlyCents: null,
  hasAmendment: null,
};

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  await database.customer.create({
    data: {
      erpCode: "C-S3-04",
      companyName: "Fictional Company",
      cnpj: "00000000000100",
      city: "Recife",
      state: "PE",
      segment: "Revenda",
      creditLimitCents: 100_000,
      sellerCode: "Seller",
      registeredOn: date("2026-01-01"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-12-07T12:00:00Z"),
    },
  });
}, 120_000);

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

beforeEach(async () => {
  await database.contractProposal.deleteMany();
  await database.contract.deleteMany();
});

async function manager() {
  return database.user.create({
    data: {
      email: `${randomUUID()}@example.test`,
      passwordHash: "test-only-hash",
      role: "MANAGER",
    },
  });
}

async function pending(
  userId: string,
  triageDocumentId: string = randomUUID(),
) {
  return database.contractProposal.create({
    data: {
      triageDocumentId,
      customerCode: "C-S3-04",
      evidence,
      createdByUserId: userId,
    },
  });
}

function fields(number: string) {
  return {
    customerCode: "C-S3-04",
    number,
    startsOn: "2026-03-05",
    endsOn: "2028-03-04",
    noticeDays: 45,
    autoRenewal: true,
    paymentTermsDays: 30,
    minimumMonthlyCents: 3_500_000,
    hasAmendment: false,
  };
}

async function waitForAdvisoryWaiters(expected: number): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const [row] = await database.$queryRaw<{ waiting: number }[]>`
      SELECT COUNT(*)::int AS waiting FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted`;
    if (row?.waiting === expected) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Expected ${String(expected)} advisory-lock waiters.`);
}

/** Hold the write lock, then prove the order in which both writers queue. */
async function runInLockOrder(
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
): Promise<[unknown, unknown]> {
  let release: () => void = () => undefined;
  let markHeld: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = () => {
      resolve();
    };
  });
  const lockHeld = new Promise<void>((resolve) => {
    markHeld = () => {
      resolve();
    };
  });
  const holder = database.$transaction(
    async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(1158080903)`;
      markHeld();
      await held;
    },
    { timeout: 20_000 },
  );
  await Promise.race([
    lockHeld,
    holder.then(() => {
      throw new Error(
        "The advisory lock was released before the test started.",
      );
    }),
  ]);
  let firstPromise: Promise<unknown> | undefined;
  let secondPromise: Promise<unknown> | undefined;
  try {
    firstPromise = first();
    await waitForAdvisoryWaiters(1);
    secondPromise = second();
    await waitForAdvisoryWaiters(2);
  } finally {
    release();
    await holder;
  }
  if (firstPromise === undefined || secondPromise === undefined)
    throw new Error("A write did not queue.");
  return Promise.all([firstPromise, secondPromise]);
}

describe("contract proposal transaction", () => {
  it("commits one contract and decision, then refuses legacy import", async () => {
    const user = await manager();
    const triage = await database.triageDocument.create({
      data: {
        uploadedByUserId: user.id,
        fileName: "fixture.pdf",
        sizeBytes: 4,
        pageCount: 1,
        sha256: "0".repeat(64),
        content: new Uint8Array([37, 80, 68, 70]),
        status: "classified",
        documentType: "contract",
        customerCode: "C-S3-04",
        deleteAfter: new Date("2027-12-07T12:00:00Z"),
      },
    });
    const proposal = await pending(user.id, triage.id);
    const repository = createContractProposalsRepository(database);

    expect(
      (
        await repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: fields("S3-04-A"),
        })
      ).kind,
    ).toBe("confirmed");
    expect(
      await database.contract.count({ where: { number: "S3-04-A" } }),
    ).toBe(1);
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: proposal.id },
        })
      ).status,
    ).toBe("confirmed");
    expect(
      (
        await repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: fields("S3-04-B"),
        })
      ).kind,
    ).toBe("decided");
    expect(
      await database.contract.count({ where: { number: "S3-04-B" } }),
    ).toBe(0);

    await database.triageDocument.delete({ where: { id: triage.id } });
    const importResult = await createContractsImportRepository(
      database,
    ).upsertContracts([
      {
        ...fields("S3-04-A"),
        customerCode: "C-S3-04",
      },
    ]);
    expect(importResult).toBe("confirmed_proposal");
    expect(
      (
        await database.contract.findUniqueOrThrow({
          where: { number: "S3-04-A" },
        })
      ).minimumMonthlyCents,
    ).toBe(3_500_000);
  });

  it("refuses an import queued after confirmation", async () => {
    const user = await manager();
    const proposal = await pending(user.id);
    const repository = createContractProposalsRepository(database);
    const importer = createContractsImportRepository(database);
    const [decision, imported] = await runInLockOrder(
      () =>
        repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: fields("S3-04-CONCURRENT"),
        }),
      () => importer.upsertContracts([fields("S3-04-LEGACY")]),
    );
    expect(decision).toMatchObject({ kind: "confirmed" });
    expect(imported).toBe("confirmed_proposal");
    expect(
      await database.contract.count({ where: { number: "S3-04-CONCURRENT" } }),
    ).toBe(1);
    expect(
      await database.contract.count({ where: { number: "S3-04-LEGACY" } }),
    ).toBe(0);
    expect(await importer.upsertContracts([fields("S3-04-LATER")])).toBe(
      "confirmed_proposal",
    );
  }, 30_000);

  it("allows an import queued before confirmation, then blocks later imports", async () => {
    const user = await manager();
    const proposal = await pending(user.id);
    const repository = createContractProposalsRepository(database);
    const importer = createContractsImportRepository(database);
    const [imported, decision] = await runInLockOrder(
      () => importer.upsertContracts([fields("S3-04-LEGACY-FIRST")]),
      () =>
        repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: fields("S3-04-CONFIRMED-SECOND"),
        }),
    );
    expect(imported).toBe("written");
    expect(decision).toMatchObject({ kind: "confirmed" });
    expect(
      await database.contract.count({
        where: { number: "S3-04-LEGACY-FIRST" },
      }),
    ).toBe(1);
    expect(
      await database.contract.count({
        where: { number: "S3-04-CONFIRMED-SECOND" },
      }),
    ).toBe(1);
    expect(await importer.upsertContracts([fields("S3-04-LATER")])).toBe(
      "confirmed_proposal",
    );
  }, 30_000);

  it("keeps a pending proposal for an unknown customer or duplicate number", async () => {
    const user = await manager();
    const proposal = await pending(user.id);
    const repository = createContractProposalsRepository(database);
    expect(
      (
        await repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: { ...fields("S3-04-UNKNOWN"), customerCode: "UNKNOWN" },
        })
      ).kind,
    ).toBe("customer_missing");
    await database.contract.create({
      data: {
        number: "S3-04-DUPLICATE",
        customerCode: "C-S3-04",
        startsOn: date("2026-01-01"),
        endsOn: date("2027-01-01"),
        noticeDays: 30,
        autoRenewal: false,
        paymentTermsDays: 30,
        minimumMonthlyCents: 100,
        hasAmendment: false,
      },
    });
    expect(
      (
        await repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: fields("S3-04-DUPLICATE"),
        })
      ).kind,
    ).toBe("duplicate");
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: proposal.id },
        })
      ).status,
    ).toBe("pending");
    expect(await database.contract.count()).toBe(1);
  });

  it("rolls back contract creation when the decision update fails", async () => {
    const user = await manager();
    const proposal = await pending(user.id);
    const repository = createContractProposalsRepository(database);

    await expect(
      repository.decide({
        id: proposal.id,
        userId: randomUUID(),
        at: new Date(),
        action: "confirm",
        fields: fields("S3-04-ROLLBACK"),
      }),
    ).rejects.toThrow("Contract proposal storage failed.");
    expect(
      await database.contract.count({ where: { number: "S3-04-ROLLBACK" } }),
    ).toBe(0);
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: proposal.id },
        })
      ).status,
    ).toBe("pending");
  });

  it("discards without creating a contract", async () => {
    const user = await manager();
    const proposal = await pending(user.id);
    const repository = createContractProposalsRepository(database);

    expect(
      (
        await repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "discard",
        })
      ).kind,
    ).toBe("discarded");
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: proposal.id },
        })
      ).status,
    ).toBe("discarded");
    expect(
      (
        await repository.decide({
          id: proposal.id,
          userId: user.id,
          at: new Date(),
          action: "confirm",
          fields: fields("S3-04-DISCARDED"),
        })
      ).kind,
    ).toBe("decided");
    expect(
      await database.contract.count({ where: { number: "S3-04-DISCARDED" } }),
    ).toBe(0);
  });
});
