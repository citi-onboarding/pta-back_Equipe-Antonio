import { createHash, randomBytes, randomUUID } from "node:crypto";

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
  };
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

  function appWith(spendLimitMicros = 18_000_000, reserveMicros = 1_000_000) {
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
      }),
      documentTriage: { client: { messages: { create } } as never },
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
  });
});
