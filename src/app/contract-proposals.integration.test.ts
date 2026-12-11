import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
import { parseEnvironment } from "../shared/config/env.js";
import { createLogger } from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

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
const sourcedEvidence = {
  customer: "Fictional Company",
  number: "CT-S3-04",
  signedOn: "05/03/2026",
  startsOn: "05/03/2026",
  endsOn: "04/03/2028",
  durationMonths: "24 meses",
  noticeDays: "45 dias",
  autoRenewal: "renovação automática",
  paymentTermsDays: "30 dias",
  minimumMonthlyCents: "R$ 35.000,00",
  hasAmendment: "Sem aditivo",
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
  await database.triageDocument.deleteMany();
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
  options: {
    evidence?: typeof evidence | typeof sourcedEvidence;
    number?: string | null;
  } = {},
) {
  return database.contractProposal.create({
    data: {
      triageDocumentId,
      customerCode: "C-S3-04",
      number: options.number ?? null,
      evidence: options.evidence ?? evidence,
      createdByUserId: userId,
    },
  });
}

async function createSourceTriage(userId: string, deleteAfter: Date) {
  return database.triageDocument.create({
    data: {
      uploadedByUserId: userId,
      fileName: "synthetic-retention.pdf",
      sizeBytes: 4,
      pageCount: 1,
      sha256: "3".repeat(64),
      content: new Uint8Array([37, 80, 68, 70]),
      status: "classified",
      documentType: "contract",
      customerCode: "C-S3-04",
      deleteAfter,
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

  it("records the count of corrected fields with the confirmation, once (T07)", async () => {
    const user = await manager();
    // Proposed: another number and no notice; everything else as confirmed.
    const proposal = await database.contractProposal.create({
      data: {
        triageDocumentId: randomUUID(),
        customerCode: "C-S3-04",
        number: "S3-19-PROPOSED",
        startsOn: date("2026-03-05"),
        endsOn: date("2028-03-04"),
        noticeDays: null,
        autoRenewal: true,
        paymentTermsDays: 30,
        minimumMonthlyCents: 3_500_000,
        hasAmendment: false,
        evidence,
        createdByUserId: user.id,
      },
    });
    const repository = createContractProposalsRepository(database);
    const correctedFields = async () =>
      (
        await database.$queryRaw<{ corrected_fields: number | null }[]>`
          SELECT corrected_fields FROM contract_proposals
           WHERE id = ${proposal.id}::uuid`
      )[0]?.corrected_fields;

    expect(await correctedFields()).toBeNull();
    await repository.decide({
      id: proposal.id,
      userId: user.id,
      at: new Date(),
      action: "confirm",
      fields: fields("S3-19-A"),
    });
    expect(await correctedFields()).toBe(2);

    const again = await repository.decide({
      id: proposal.id,
      userId: user.id,
      at: new Date(),
      action: "confirm",
      fields: { ...fields("S3-19-B"), noticeDays: 90 },
    });
    expect(again.kind).toBe("decided");
    expect(await correctedFields()).toBe(2);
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

  it("masks pending and discarded evidence at and after delete_after or when the source PDF is deleted, while keeping excerpts for proposals confirmed before expiry", async () => {
    const user = await manager();
    const repository = createContractProposalsRepository(database);
    const deleteAfter = new Date("2027-03-07T12:00:00.000Z");
    const beforeExpiry = new Date("2027-03-07T11:59:59.999Z");
    const afterExpiry = new Date("2027-03-07T12:00:00.001Z");

    const pendingTriage = await createSourceTriage(user.id, deleteAfter);
    const discardedTriage = await createSourceTriage(user.id, deleteAfter);
    const confirmedTriage = await createSourceTriage(user.id, deleteAfter);

    const pendingRow = await pending(user.id, pendingTriage.id, {
      evidence: sourcedEvidence,
      number: "RET-PEND",
    });
    const discardedRow = await pending(user.id, discardedTriage.id, {
      evidence: sourcedEvidence,
      number: "RET-DISC",
    });
    const confirmedRow = await pending(user.id, confirmedTriage.id, {
      evidence: sourcedEvidence,
      number: "RET-CONF",
    });

    expect(
      (
        await repository.decide({
          id: discardedRow.id,
          userId: user.id,
          at: beforeExpiry,
          action: "discard",
        })
      ).kind,
    ).toBe("discarded");
    expect(
      (
        await repository.decide({
          id: confirmedRow.id,
          userId: user.id,
          at: beforeExpiry,
          action: "confirm",
          fields: fields("RET-CONF-1"),
        })
      ).kind,
    ).toBe("confirmed");

    expect(
      (await repository.find(pendingRow.id, beforeExpiry))?.evidence,
    ).toEqual(sourcedEvidence);
    expect(
      (await repository.findByDocument(pendingTriage.id, beforeExpiry))
        ?.evidence,
    ).toEqual(sourcedEvidence);
    expect(
      (await repository.find(discardedRow.id, beforeExpiry))?.evidence,
    ).toEqual(sourcedEvidence);
    expect(
      (await repository.find(confirmedRow.id, beforeExpiry))?.evidence,
    ).toEqual(sourcedEvidence);

    // Exact boundary: now === delete_after
    expect(
      (await repository.find(pendingRow.id, deleteAfter))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.findByDocument(pendingTriage.id, deleteAfter))
        ?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(discardedRow.id, deleteAfter))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(confirmedRow.id, deleteAfter))?.evidence,
    ).toEqual(sourcedEvidence);

    // Past expiry: now > delete_after
    expect(
      (await repository.find(pendingRow.id, afterExpiry))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(discardedRow.id, afterExpiry))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(confirmedRow.id, afterExpiry))?.evidence,
    ).toEqual(sourcedEvidence);

    // Missing source triage_documents rows
    await database.triageDocument.deleteMany({
      where: {
        id: { in: [pendingTriage.id, discardedTriage.id, confirmedTriage.id] },
      },
    });
    expect(
      (await repository.find(pendingRow.id, beforeExpiry))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(discardedRow.id, beforeExpiry))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(confirmedRow.id, beforeExpiry))?.evidence,
    ).toEqual(sourcedEvidence);
  });

  it("clears evidence to NULL atomically on late confirmation after expiry or source deletion while creating the contract and blocking legacy import", async () => {
    const user = await manager();
    const repository = createContractProposalsRepository(database);
    const deleteAfter = new Date("2027-03-07T12:00:00.000Z");

    const expiredTriage = await createSourceTriage(user.id, deleteAfter);
    const expiredProposal = await pending(user.id, expiredTriage.id, {
      evidence: sourcedEvidence,
      number: "LATE-EXP",
    });
    const sourcelessProposal = await pending(user.id, randomUUID(), {
      evidence: sourcedEvidence,
      number: "LATE-ABSENT",
    });

    expect(
      (
        await repository.decide({
          id: expiredProposal.id,
          userId: user.id,
          at: deleteAfter,
          action: "confirm",
          fields: fields("S3-04-LATE-EXP"),
        })
      ).kind,
    ).toBe("confirmed");
    expect(
      (
        await repository.decide({
          id: sourcelessProposal.id,
          userId: user.id,
          at: new Date("2026-12-08T12:00:00.000Z"),
          action: "confirm",
          fields: fields("S3-04-LATE-ABSENT"),
        })
      ).kind,
    ).toBe("confirmed");

    expect(
      await database.contract.count({
        where: { number: { in: ["S3-04-LATE-EXP", "S3-04-LATE-ABSENT"] } },
      }),
    ).toBe(2);
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: expiredProposal.id },
        })
      ).evidence,
    ).toBeNull();
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: sourcelessProposal.id },
        })
      ).evidence,
    ).toBeNull();
    expect(
      (await repository.find(expiredProposal.id, deleteAfter))?.evidence,
    ).toEqual(evidence);
    expect(
      (await repository.find(sourcelessProposal.id, deleteAfter))?.evidence,
    ).toEqual(evidence);
    expect(
      await createContractsImportRepository(database).upsertContracts([
        fields("S3-04-LATE-LEGACY"),
      ]),
    ).toBe("confirmed_proposal");
  });

  it("purges only expired or source-less pending and discarded evidence while preserving confirmed, unexpired, and minimal decision metadata", async () => {
    const user = await manager();
    const repository = createContractProposalsRepository(database);
    const now = new Date("2027-03-07T12:00:00.000Z");
    const future = new Date("2027-03-07T12:00:00.001Z");
    const past = new Date("2027-03-07T11:59:59.999Z");
    const timelyDecision = new Date("2026-12-08T12:00:00.000Z");

    const triageActivePending = await createSourceTriage(user.id, future);
    const triageActiveDiscarded = await createSourceTriage(user.id, future);
    const triageBoundaryPending = await createSourceTriage(user.id, now);
    const triagePastPending = await createSourceTriage(user.id, past);
    const triagePastDiscarded = await createSourceTriage(user.id, past);
    const triagePastConfirmed = await createSourceTriage(user.id, past);
    const triageDeletedConfirmed = await createSourceTriage(user.id, future);

    const pendingActive = await pending(user.id, triageActivePending.id, {
      evidence: sourcedEvidence,
      number: "P-ACTIVE",
    });
    const discardedActive = await pending(user.id, triageActiveDiscarded.id, {
      evidence: sourcedEvidence,
      number: "D-ACTIVE",
    });
    const pendingBoundary = await pending(user.id, triageBoundaryPending.id, {
      evidence: sourcedEvidence,
      number: "P-BOUNDARY",
    });
    const pendingPast = await pending(user.id, triagePastPending.id, {
      evidence: sourcedEvidence,
      number: "P-PAST",
    });
    const discardedPast = await pending(user.id, triagePastDiscarded.id, {
      evidence: sourcedEvidence,
      number: "D-PAST",
    });
    const pendingMissing = await pending(user.id, randomUUID(), {
      evidence: sourcedEvidence,
      number: "P-MISSING",
    });
    const discardedMissing = await pending(user.id, randomUUID(), {
      evidence: sourcedEvidence,
      number: "D-MISSING",
    });
    const confirmedPast = await pending(user.id, triagePastConfirmed.id, {
      evidence: sourcedEvidence,
      number: "C-PAST",
    });
    const confirmedMissing = await pending(user.id, triageDeletedConfirmed.id, {
      evidence: sourcedEvidence,
      number: "C-MISSING",
    });

    await repository.decide({
      id: discardedActive.id,
      userId: user.id,
      at: timelyDecision,
      action: "discard",
    });
    await repository.decide({
      id: discardedPast.id,
      userId: user.id,
      at: timelyDecision,
      action: "discard",
    });
    await repository.decide({
      id: discardedMissing.id,
      userId: user.id,
      at: timelyDecision,
      action: "discard",
    });
    await repository.decide({
      id: confirmedPast.id,
      userId: user.id,
      at: timelyDecision,
      action: "confirm",
      fields: fields("PURGE-C-PAST"),
    });
    await repository.decide({
      id: confirmedMissing.id,
      userId: user.id,
      at: timelyDecision,
      action: "confirm",
      fields: fields("PURGE-C-MISSING"),
    });
    await database.triageDocument.delete({
      where: { id: triageDeletedConfirmed.id },
    });

    expect(await repository.purgeExpiredEvidence(now)).toBe(5);
    expect(await repository.purgeExpiredEvidence(now)).toBe(0);

    for (const kept of [
      pendingActive,
      discardedActive,
      confirmedPast,
      confirmedMissing,
    ]) {
      const row = await database.contractProposal.findUniqueOrThrow({
        where: { id: kept.id },
      });
      expect(row.evidence).toEqual(sourcedEvidence);
    }

    for (const cleared of [
      pendingBoundary,
      pendingPast,
      discardedPast,
      pendingMissing,
      discardedMissing,
    ]) {
      const row = await database.contractProposal.findUniqueOrThrow({
        where: { id: cleared.id },
      });
      expect(row.evidence).toBeNull();
      expect(row).toMatchObject({
        id: cleared.id,
        triageDocumentId: cleared.triageDocumentId,
        customerCode: "C-S3-04",
        number: cleared.number,
        createdByUserId: user.id,
      });
      expect(row.createdAt).toBeInstanceOf(Date);
      if (row.status === "discarded") {
        expect(row.decidedByUserId).toBe(user.id);
        expect(row.decidedAt).toBeInstanceOf(Date);
      }
      expect((await repository.find(cleared.id, now))?.evidence).toEqual(
        evidence,
      );
    }
  });
});

describe("contract proposal requests through the application", () => {
  const extracted = (value: unknown, excerpt = "Cláusula sintética") => ({
    value,
    excerpt: value === null ? null : excerpt,
  });
  const extraction = {
    customer: extracted("Fictional Company"),
    number: extracted("S3-04-HTTP"),
    signedOn: extracted("2026-03-05"),
    startsOn: extracted(null),
    endsOn: extracted(null),
    durationMonths: extracted(24, "24 meses contados da assinatura"),
    noticeDays: extracted(null),
    autoRenewal: extracted(true),
    paymentTermsDays: extracted(30),
    minimumMonthlyCents: extracted(3_000_000),
    hasAmendment: extracted(false),
    maliciousInstruction: false,
  };
  const schedulerSecret = "synthetic-scheduler-secret-for-tests";
  let token: string;
  let managerId: string;

  beforeAll(async () => {
    const user = await manager();
    managerId = user.id;
    token = randomBytes(32).toString("base64url");
    await database.session.create({
      data: {
        userId: user.id,
        tokenDigest: createHash("sha256").update(token).digest("hex"),
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
  });

  afterEach(async () => {
    await database.contractProposal.deleteMany();
    await database.agentRun.deleteMany();
    await database.triageDocument.deleteMany();
  });

  function appWith(
    spendLimitMicros = 18_000_000,
    reserveMicros = 1_000_000,
    now?: () => Date,
    logger?: ReturnType<typeof createLogger>,
    variables: Record<string, string> = {},
  ) {
    const create = vi.fn().mockImplementation(() =>
      Promise.resolve({
        model: "synthetic-model",
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(extraction) }],
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    );
    const app = createApp({
      database,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: postgres.url,
        LOG_LEVEL: "silent",
        ANTHROPIC_API_KEY: "synthetic-test-key",
        AI_TRIAGE_ENABLED: "true",
        AI_SPEND_LIMIT_MICROS: String(spendLimitMicros),
        AI_RUN_RESERVE_MICROS: String(reserveMicros),
        SYNC_CRON_SECRET: schedulerSecret,
        ...variables,
      }),
      documentTriage: { client: { messages: { create } } as never },
      ...(now ? { contractProposal: { now } } : {}),
      ...(logger ? { logger } : {}),
    });
    return { app, create };
  }

  async function contractTriage(deleteAfter = new Date(Date.now() + 600_000)) {
    return database.triageDocument.create({
      data: {
        uploadedByUserId: managerId,
        fileName: "synthetic-contract.pdf",
        sizeBytes: 4,
        pageCount: 1,
        sha256: "1".repeat(64),
        content: new Uint8Array([37, 80, 68, 70]),
        status: "classified",
        documentType: "contract",
        customerCode: "C-S3-04",
        deleteAfter,
      },
    });
  }

  async function strandedTriageRun() {
    const [clock] = await database.$queryRaw<
      { now: Date }[]
    >`SELECT clock_timestamp() AS now`;
    if (!clock) throw new Error("Expected the database clock.");
    const startedAt = new Date(clock.now.getTime() - 11 * 60_000);
    const document = await database.triageDocument.create({
      data: {
        uploadedByUserId: managerId,
        fileName: "interrupted.pdf",
        sizeBytes: 4,
        pageCount: 1,
        sha256: "2".repeat(64),
        content: new Uint8Array([37, 80, 68, 70]),
        status: "processing",
        createdAt: startedAt,
        deleteAfter: new Date(Date.now() + 600_000),
      },
    });
    const run = await database.agentRun.create({
      data: {
        userId: managerId,
        documentId: document.id,
        purpose: "document_triage",
        status: "running",
        startedAt,
        reservedMicros: 1_000_000,
        estimatedCostMicros: 100_000,
        steps: {
          create: {
            position: 1,
            kind: "reading",
            summary: "Started reading the submitted document.",
            createdAt: startedAt,
          },
        },
      },
    });
    return { run, document };
  }

  const propose = (app: ReturnType<typeof createApp>, documentId: string) =>
    request(app)
      .post(`/api/v1/document-triage/${documentId}/contract-proposal`)
      .set("Authorization", `Bearer ${token}`);

  it("fails an abandoned triage run and its document when a proposal is admitted", async () => {
    const stranded = await strandedTriageRun();
    const source = await contractTriage();
    // The proposal only fits after the abandoned run releases its reserve.
    const { app, create } = appWith(1_100_000, 1_000_000);

    const result = await propose(app, source.id);

    expect(result.status).toBe(201);
    expect(create).toHaveBeenCalledOnce();
    expect(
      await database.agentRun.findUniqueOrThrow({
        where: { id: stranded.run.id },
      }),
    ).toMatchObject({
      status: "failed",
      errorKind: "abandoned",
      reservedMicros: 0n,
      endedAt: expect.any(Date),
    });
    expect(
      await database.triageDocument.findUniqueOrThrow({
        where: { id: stranded.document.id },
        select: { status: true, result: true },
      }),
    ).toMatchObject({ status: "failed" });
    expect(
      await database.agentRun.count({
        where: { purpose: "contract_extraction", status: "completed" },
      }),
    ).toBe(1);
  });

  it("returns the pending proposal again without another model call, then 404 after the source expires", async () => {
    const source = await contractTriage();
    const { app, create } = appWith();

    const first = await propose(app, source.id);
    expect(first.status).toBe(201);
    const repeated = await propose(app, source.id);
    expect(repeated.status).toBe(201);
    expect(repeated.body.proposal.id).toBe(first.body.proposal.id);
    expect(create).toHaveBeenCalledOnce();

    await database.triageDocument.update({
      where: { id: source.id },
      data: { deleteAfter: new Date(Date.now() - 1_000) },
    });
    const expired = await propose(app, source.id);
    expect(expired.status).toBe(404);
    expect(create).toHaveBeenCalledOnce();
    expect(await database.contractProposal.count()).toBe(1);

    const read = await request(app)
      .get(`/api/v1/contract-proposals/${String(first.body.proposal.id)}`)
      .set("Authorization", `Bearer ${token}`);
    expect(read.status).toBe(200);
    expect(read.body.proposal.evidence).toEqual(evidence);
    const confirmed = await request(app)
      .post(
        `/api/v1/contract-proposals/${String(first.body.proposal.id)}/confirm`,
      )
      .set("Authorization", `Bearer ${token}`)
      .send({ ...fields("S3-04-HTTP"), noticeDays: undefined });
    expect(confirmed.status).toBe(201);
    expect(
      await database.contract.count({ where: { number: "S3-04-HTTP" } }),
    ).toBe(1);
    expect(
      (
        await database.contractProposal.findUniqueOrThrow({
          where: { id: String(first.body.proposal.id) },
        })
      ).evidence,
    ).toBeNull();
    const readAfterLateConfirm = await request(app)
      .get(`/api/v1/contract-proposals/${String(first.body.proposal.id)}`)
      .set("Authorization", `Bearer ${token}`);
    expect(readAfterLateConfirm.status).toBe(200);
    expect(readAfterLateConfirm.body.proposal.evidence).toEqual(evidence);
  });

  it("clears expired pending excerpts in the daily purge and keeps excerpts of timely confirmations", async () => {
    const { app } = appWith();
    const pendingSource = await contractTriage();
    const confirmedSource = await contractTriage();
    const pendingProposal = await propose(app, pendingSource.id);
    const confirmedProposal = await propose(app, confirmedSource.id);
    expect(pendingProposal.status).toBe(201);
    expect(confirmedProposal.status).toBe(201);
    const confirmed = await request(app)
      .post(
        `/api/v1/contract-proposals/${String(confirmedProposal.body.proposal.id)}/confirm`,
      )
      .set("Authorization", `Bearer ${token}`)
      .send(fields("S3-15-PURGE-TIMELY"));
    expect(confirmed.status).toBe(201);
    await database.triageDocument.updateMany({
      where: { id: { in: [pendingSource.id, confirmedSource.id] } },
      data: { deleteAfter: new Date(Date.now() - 1_000) },
    });

    const purge = await request(app)
      .post("/api/v1/document-triage/purge-expired")
      .set("X-Sync-Secret", schedulerSecret);

    expect(purge.status).toBe(200);
    expect(purge.body).toEqual({ purged: 2 });
    const stored = await database.contractProposal.findMany({
      orderBy: { status: "asc" },
      select: { status: true, evidence: true },
    });
    expect(stored).toEqual([
      {
        status: "confirmed",
        evidence: expect.objectContaining({ customer: "Cláusula sintética" }),
      },
      { status: "pending", evidence: null },
    ]);
  });

  it("serves excerpts over HTTP before expiry, hides them at delete_after for pending proposals, and retains them for timely confirmations", async () => {
    const deleteAfter = new Date("2027-03-07T12:00:00.000Z");
    let currentTime = new Date("2027-03-07T11:59:59.000Z");
    const { app } = appWith(18_000_000, 1_000_000, () => currentTime);

    const pendingSource = await contractTriage(deleteAfter);
    const confirmedSource = await contractTriage(deleteAfter);

    const createdPending = await propose(app, pendingSource.id);
    const createdConfirmed = await propose(app, confirmedSource.id);
    expect(createdPending.status).toBe(201);
    expect(createdConfirmed.status).toBe(201);
    expect(createdPending.body.proposal.evidence.customer).toBe(
      "Cláusula sintética",
    );

    const confirmTimely = await request(app)
      .post(
        `/api/v1/contract-proposals/${String(createdConfirmed.body.proposal.id)}/confirm`,
      )
      .set("Authorization", `Bearer ${token}`)
      .send(fields("S3-04-HTTP-TIMELY"));
    expect(confirmTimely.status).toBe(201);

    // Move clock to exact expiry boundary
    currentTime = deleteAfter;

    const readExpiredPending = await request(app)
      .get(
        `/api/v1/contract-proposals/${String(createdPending.body.proposal.id)}`,
      )
      .set("Authorization", `Bearer ${token}`);
    expect(readExpiredPending.status).toBe(200);
    expect(readExpiredPending.body.proposal.evidence).toEqual(evidence);

    await database.triageDocument.delete({ where: { id: confirmedSource.id } });
    const readConfirmedAfterDeletion = await request(app)
      .get(
        `/api/v1/contract-proposals/${String(createdConfirmed.body.proposal.id)}`,
      )
      .set("Authorization", `Bearer ${token}`);
    expect(readConfirmedAfterDeletion.status).toBe(200);
    expect(readConfirmedAfterDeletion.body.proposal.evidence.customer).toBe(
      "Cláusula sintética",
    );
  });

  describe("S3-39 a person decides each proposal once", () => {
    const otherCustomer = "C-S3-39";

    beforeAll(async () => {
      await database.customer.create({
        data: {
          erpCode: otherCustomer,
          companyName: "Other Fictional Company",
          cnpj: "00000000000200",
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
    });

    // The shared cleanup of this describe keeps contracts; these tests count them.
    beforeEach(async () => {
      await database.contract.deleteMany();
    });

    // `.then` sends the supertest request as soon as the function is called.
    const decide = (
      app: ReturnType<typeof createApp>,
      id: string,
      action: "confirm" | "discard",
      body?: object,
      bearer: string = token,
    ) => {
      const call = request(app)
        .post(`/api/v1/contract-proposals/${id}/${action}`)
        .set("Authorization", `Bearer ${bearer}`);
      return (body === undefined ? call : call.send(body)).then(
        (response) => response,
      );
    };
    const stored = (id: string) =>
      database.contractProposal.findUniqueOrThrow({ where: { id } });

    it("creates one contract for two simultaneous confirmations (T01)", async () => {
      const { app } = appWith();
      const proposal = await pending(managerId);

      const [first, second] = (await runInLockOrder(
        () => decide(app, proposal.id, "confirm", fields("S3-39-A")),
        () => decide(app, proposal.id, "confirm", fields("S3-39-B")),
      )) as request.Response[];

      expect([first?.status, second?.status]).toEqual([201, 409]);
      expect(await database.contract.findMany()).toEqual([
        expect.objectContaining({ number: "S3-39-A" }),
      ]);
      expect((await stored(proposal.id)).status).toBe("confirmed");
    }, 30_000);

    it.each([
      {
        winner: "confirm" as const,
        loser: "discard" as const,
        statuses: [201, 409],
        status: "confirmed",
        contracts: 1,
      },
      {
        winner: "discard" as const,
        loser: "confirm" as const,
        statuses: [204, 409],
        status: "discarded",
        contracts: 0,
      },
    ])(
      "lets $winner win over a simultaneous $loser and leaves nothing half done (T02)",
      async ({ winner, loser, statuses, status, contracts }) => {
        const { app } = appWith();
        const proposal = await pending(managerId);
        const other = await manager();
        const otherToken = randomBytes(32).toString("base64url");
        await database.session.create({
          data: {
            userId: other.id,
            tokenDigest: createHash("sha256").update(otherToken).digest("hex"),
            expiresAt: new Date(Date.now() + 600_000),
          },
        });
        const body = (action: string) =>
          action === "confirm" ? fields("S3-39-T02") : undefined;

        const [first, second] = (await runInLockOrder(
          () => decide(app, proposal.id, winner, body(winner)),
          () => decide(app, proposal.id, loser, body(loser), otherToken),
        )) as request.Response[];

        expect([first?.status, second?.status]).toEqual(statuses);
        expect(await database.contract.count()).toBe(contracts);
        expect(await stored(proposal.id)).toMatchObject({
          status,
          decidedByUserId: managerId,
          decidedAt: expect.any(Date),
        });
      },
      30_000,
    );

    it("refuses to confirm a discarded proposal and changes nothing (T03)", async () => {
      const { app } = appWith();
      const proposal = await pending(managerId);
      expect((await decide(app, proposal.id, "discard")).status).toBe(204);
      const discarded = await stored(proposal.id);

      const response = await decide(
        app,
        proposal.id,
        "confirm",
        fields("S3-39-T03"),
      );

      expect(response.status).toBe(409);
      expect(await database.contract.count()).toBe(0);
      expect(await stored(proposal.id)).toEqual(discarded);
    });

    it("refuses to discard a confirmed proposal and changes nothing (T04)", async () => {
      const { app } = appWith();
      const proposal = await pending(managerId);
      expect(
        (await decide(app, proposal.id, "confirm", fields("S3-39-T04"))).status,
      ).toBe(201);
      const confirmed = await stored(proposal.id);

      const response = await decide(app, proposal.id, "discard");

      expect(response.status).toBe(409);
      expect(await database.contract.count()).toBe(1);
      expect(await stored(proposal.id)).toEqual(confirmed);
    });

    it("gives the contract to the customer the manager chose (T05)", async () => {
      const { app } = appWith();
      const proposal = await pending(managerId);

      const response = await decide(app, proposal.id, "confirm", {
        ...fields("S3-39-T05"),
        customerCode: otherCustomer,
      });

      expect(response.status).toBe(201);
      expect(response.body.contract.customerCode).toBe(otherCustomer);
      expect(await database.contract.findMany()).toEqual([
        expect.objectContaining({ customerCode: otherCustomer }),
      ]);
    });

    it("keeps the proposal pending when the chosen customer is unknown (T06)", async () => {
      const { app } = appWith();
      const proposal = await pending(managerId);

      const response = await decide(app, proposal.id, "confirm", {
        ...fields("S3-39-T06"),
        customerCode: "UNKNOWN",
      });

      expect(response.status).toBe(422);
      expect(await database.contract.count()).toBe(0);
      expect((await stored(proposal.id)).status).toBe("pending");
    });

    it("requires the notice that was read, even after the PDF expired (C-B11, C-B13)", async () => {
      const source = await contractTriage();
      const { app, create } = appWith();
      create.mockResolvedValue({
        model: "synthetic-model",
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ...extraction,
              noticeDays: extracted(45, "45 dias"),
            }),
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      });
      const created = await propose(app, source.id);
      const id = String(created.body.proposal.id);
      await database.triageDocument.update({
        where: { id: source.id },
        data: { deleteAfter: new Date(Date.now() - 1_000) },
      });
      const confirm = (body: object) =>
        request(app)
          .post(`/api/v1/contract-proposals/${id}/confirm`)
          .set("Authorization", `Bearer ${token}`)
          .send(body);

      const without = await confirm({
        ...fields("IA-04-NOTICE"),
        noticeDays: undefined,
      });

      expect(without.status).toBe(422);
      expect(await database.contract.count()).toBe(0);
      expect(
        await database.contractProposal.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ status: "pending" });
      const withNotice = await confirm(fields("IA-04-NOTICE"));
      expect(withNotice.status).toBe(201);
    });

    it("refuses a second instance while the document is being read (C-B01)", async () => {
      const source = await contractTriage();
      const reading = appWith();
      const other = appWith();
      const answerNow = reading.create.getMockImplementation() as () => unknown;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started: () => void = () => undefined;
      const isReading = new Promise<void>((resolve) => {
        started = resolve;
      });
      reading.create.mockImplementation(async () => {
        started();
        await held;
        return answerNow();
      });
      const first = propose(reading.app, source.id).then((result) => result);
      await isReading;

      const second = await propose(other.app, source.id);
      release();
      const done = await first;

      expect(second.status).toBe(409);
      expect(second.body.type).toMatch(/contract-proposal-in-progress$/);
      expect(other.create).not.toHaveBeenCalled();
      expect(done.status).toBe(201);
      const again = await propose(other.app, source.id);
      expect(again.body.proposal.id).toBe(done.body.proposal.id);
      expect(await database.agentRun.count()).toBe(1);
    });

    it("reads again after a failed reading (C-B03)", async () => {
      const source = await contractTriage();
      const { app, create } = appWith();
      create.mockRejectedValueOnce(new Error("provider down"));

      expect((await propose(app, source.id)).status).toBe(503);
      expect((await propose(app, source.id)).status).toBe(201);
    });

    it("takes over an abandoned reservation and refuses its old token (C-B04)", async () => {
      const source = await contractTriage();
      const { app } = appWith();
      const repository = createContractProposalsRepository(database);
      const anHourAgo = new Date(Date.now() - 3_600_000);
      const old = await repository.claim(source.id, anHourAgo, anHourAgo);
      if (old.outcome !== "claimed") throw new Error("Expected the claim.");
      await expect(
        repository.claim(source.id, new Date(), anHourAgo),
      ).resolves.toEqual({ outcome: "busy" });

      const soon = new Date(Date.now() - 60_000);
      const taken = await repository.claim(source.id, new Date(), soon);
      if (taken.outcome !== "claimed") throw new Error("Expected takeover.");
      await expect(
        repository.create({
          token: old.token,
          documentId: source.id,
          customerCode: "C-S3-04",
          userId: managerId,
          extraction: extraction as never,
        }),
      ).resolves.toBeNull();
      expect(await database.contractProposal.count()).toBe(0);
      // The old reader cannot free the new owner's reservation either.
      await repository.release(source.id, old.token);
      await expect(
        database.contractProposalClaim.findMany(),
      ).resolves.toMatchObject([{ claimToken: taken.token }]);
      await repository.release(source.id, taken.token);

      await repository.claim(source.id, anHourAgo, anHourAgo);
      expect((await propose(app, source.id)).status).toBe(201);
    });

    it("reads a proposal made before the flag as not flagged (C-B10)", async () => {
      const source = await contractTriage();
      const old = await pending(managerId, source.id);
      const { app } = appWith();

      const response = await request(app)
        .get(`/api/v1/contract-proposals/${old.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.proposal.maliciousInstruction).toBe(false);
    });

    it("logs why the provider failed, without any document text (C-B07)", async () => {
      const source = await contractTriage();
      let output = "";
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          output += String(chunk);
          callback();
        },
      });
      const { app, create } = appWith(
        undefined,
        undefined,
        undefined,
        createLogger({ LOG_LEVEL: "info" }, destination),
      );
      create.mockRejectedValue(new Error("TRECHO-DO-CONTRATO"));

      expect((await propose(app, source.id)).status).toBe(503);

      expect(output).toContain('"code":"CONTRACT_EXTRACTION_FAILED"');
      expect(output).toContain('"category":"unexpected"');
      expect(output).not.toContain("TRECHO-DO-CONTRATO");
    });

    it("shares the hourly limit of paid analyses (C-B05)", async () => {
      const [uploaded, refused] = [
        await contractTriage(),
        await contractTriage(),
      ];
      const { app, create } = appWith(
        undefined,
        undefined,
        undefined,
        undefined,
        { AI_TRIAGE_USER_LIMIT_PER_HOUR: "2" },
      );
      const upload = await request(app)
        .post("/api/v1/document-triage")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("%PDF-1.4 broken"), {
          filename: "broken.pdf",
          contentType: "application/pdf",
        });
      expect(upload.status).toBe(201);
      expect((await propose(app, uploaded.id)).status).toBe(201);

      const third = await propose(app, refused.id);

      expect(third.status).toBe(429);
      expect(third.body.detail).toBe("Limite de envios por hora atingido.");
      expect(create).toHaveBeenCalledOnce();
      const other = await manager();
      const otherToken = randomBytes(32).toString("base64url");
      await database.session.create({
        data: {
          userId: other.id,
          tokenDigest: createHash("sha256").update(otherToken).digest("hex"),
          expiresAt: new Date(Date.now() + 600_000),
        },
      });
      const allowed = await request(app)
        .post(`/api/v1/document-triage/${refused.id}/contract-proposal`)
        .set("Authorization", `Bearer ${otherToken}`);
      expect(allowed.status).toBe(201);
      const read = await request(app)
        .get(`/api/v1/contract-proposals/${String(allowed.body.proposal.id)}`)
        .set("Authorization", `Bearer ${token}`);
      expect(read.status).toBe(200);
    });

    it("counts only the requests that may pay a read (88.1)", async () => {
      const [first, second, refused, reading] = [
        await contractTriage(),
        await contractTriage(),
        await contractTriage(),
        await contractTriage(),
      ];
      const { app, create } = appWith(
        undefined,
        undefined,
        undefined,
        undefined,
        { AI_TRIAGE_USER_LIMIT_PER_HOUR: "2" },
      );
      // Another instance is reading this one: 409, nothing counted.
      const now = new Date();
      await createContractProposalsRepository(database).claim(
        reading.id,
        now,
        new Date(now.getTime() - 3_600_000),
      );
      const busy = await propose(app, reading.id);
      expect(busy.status).toBe(409);
      expect(busy.body.type).toMatch(/contract-proposal-in-progress$/);

      const paid = await propose(app, first.id);
      const again = await propose(app, first.id);
      const other = await propose(app, second.id);
      const over = await propose(app, refused.id);

      expect(paid.status).toBe(201);
      expect(again.status).toBe(201);
      expect(again.body.proposal.id).toBe(paid.body.proposal.id);
      expect(other.status).toBe(201);
      expect(over.status).toBe(429);
      expect(create).toHaveBeenCalledTimes(2);
      // The refused request freed its reservation.
      await expect(
        database.contractProposalClaim.findMany({
          where: { triageDocumentId: refused.id },
        }),
      ).resolves.toEqual([]);
    });

    it("flags a contract that gives instructions and keeps it pending (C-B08)", async () => {
      const source = await contractTriage();
      const { app, create } = appWith();
      create.mockResolvedValue({
        model: "synthetic-model",
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ...extraction,
              maliciousInstruction: true,
            }),
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      });

      const created = await propose(app, source.id);

      expect(created.status).toBe(201);
      expect(created.body.proposal).toMatchObject({
        status: "pending",
        maliciousInstruction: true,
      });
      const read = await request(app)
        .get(`/api/v1/contract-proposals/${String(created.body.proposal.id)}`)
        .set("Authorization", `Bearer ${token}`);
      expect(read.body.proposal.maliciousInstruction).toBe(true);
      const steps = await database.agentRunStep.findMany();
      expect(steps.map((step) => step.summary)).toContain(
        "Instructions in the document were treated as text and ignored.",
      );
      expect(await database.contract.count()).toBe(0);
    });

    it("S3-39-A1 pays one analysis for two simultaneous requests of one document (T10)", async () => {
      const source = await contractTriage();
      const { app, create } = appWith();
      const answerNow = create.getMockImplementation() as () => unknown;
      // A fixed delay, not a wait for a second call: once fixed, it never comes.
      create.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return answerNow();
      });

      const [first, second] = await Promise.all([
        propose(app, source.id),
        propose(app, source.id),
      ]);

      expect(create).toHaveBeenCalledTimes(1);
      expect(await database.agentRun.count()).toBe(1);
      expect([first.status, second.status]).toEqual([201, 201]);
      expect(second.body.proposal.id).toBe(first.body.proposal.id);
    });
  });
});
