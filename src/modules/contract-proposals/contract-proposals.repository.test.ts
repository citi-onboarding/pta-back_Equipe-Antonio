import { describe, expect, it, vi } from "vitest";

import { Prisma } from "../../shared/database/generated/client.js";
import type { Database } from "../../shared/database/create-database.js";
import type { ContractExtraction } from "../../shared/ai/contract-extraction.js";
import {
  ProposalStorageError,
  createContractProposalsRepository,
} from "./contract-proposals.repository.js";

const id = "00000000-0000-4000-8000-000000000001";
const field = <T>(
  value: T | null,
  excerpt: string | null = value === null ? null : "PDF text",
) => ({ value, excerpt });
const extraction = {
  customer: field("Fictitious Ltd"),
  number: field("CT-1"),
  signedOn: field("2026-03-05", "assinatura em 5 de março de 2026"),
  startsOn: field<string>(null),
  endsOn: field<string>(null),
  durationMonths: field(24, "24 meses contados da assinatura"),
  noticeDays: field<number>(null),
  autoRenewal: field(true),
  paymentTermsDays: field<number>(null, "30 e 60 dias"),
  minimumMonthlyCents: field(3_000_000),
  hasAmendment: field(false),
  maliciousInstruction: false,
} satisfies ContractExtraction;

// Stores only while the caller still owns the reservation.
function creationDatabase(create: unknown, owned = 1): Database {
  const client = {
    contractProposal: { create },
    contractProposalClaim: {
      deleteMany: vi.fn().mockResolvedValue({ count: owned }),
    },
  };
  return {
    ...client,
    $transaction: (step: (transaction: typeof client) => unknown) =>
      step(client),
  } as unknown as Database;
}

describe("contract proposal persistence", () => {
  it("calculates end from signature and keeps missing and ambiguous terms empty", async () => {
    const create = vi
      .fn()
      .mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id,
          triageDocumentId: id,
          customerCode: "C1",
          ...args.data,
          createdAt: new Date("2026-12-07T12:00:00Z"),
          decidedAt: null,
          decidedByUserId: null,
        }),
      );
    const database = creationDatabase(create);
    const proposal = await createContractProposalsRepository(database).create({
      token: "token-1",
      documentId: id,
      customerCode: "C1",
      userId: id,
      extraction,
    });

    expect(proposal).toMatchObject({
      startsOn: "2026-03-05",
      endsOn: "2028-03-04",
      endsOnCalculated: true,
      noticeDays: null,
      paymentTermsDays: null,
      evidence: {
        signedOn: "assinatura em 5 de março de 2026",
        startsOn: "assinatura em 5 de março de 2026",
        endsOn: "24 meses contados da assinatura",
        noticeDays: null,
        paymentTermsDays: "30 e 60 dias",
      },
    });
    expect(create).toHaveBeenCalledOnce();
  });

  it("keeps a written-out signature date as evidence for its normalized civil date", async () => {
    const create = vi
      .fn()
      .mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id,
          triageDocumentId: id,
          customerCode: "C1",
          ...args.data,
          createdAt: new Date("2026-12-07T12:00:00Z"),
          decidedAt: null,
          decidedByUserId: null,
        }),
      );
    const repository = createContractProposalsRepository(
      creationDatabase(create),
    );
    const result = await repository.create({
      token: "token-1",
      documentId: id,
      customerCode: "C1",
      userId: id,
      extraction: {
        ...extraction,
        signedOn: field(
          "2026-01-15",
          "quinze de janeiro de dois mil e vinte e seis",
        ),
        durationMonths: field(12, "12 meses"),
      },
    });

    expect(result?.signedOn).toBe("2026-01-15");
    expect(result?.startsOn).toBe("2026-01-15");
    expect(result?.endsOn).toBe("2027-01-14");
    expect(result?.evidence.signedOn).toBe(
      "quinze de janeiro de dois mil e vinte e seis",
    );
  });

  it.each([
    {
      clause: "an ambiguous start clause",
      startsOn: field<string>(null, "vigência a partir da entrega da obra"),
      expected: {
        startsOn: null,
        excerpt: "vigência a partir da entrega da obra",
      },
    },
    {
      clause: "an absent start clause",
      startsOn: field<string>(null),
      expected: {
        startsOn: "2026-03-05",
        excerpt: "assinatura em 5 de março de 2026",
      },
    },
    {
      clause: "an explicit start clause",
      startsOn: field("2026-04-01", "início em 01/04/2026"),
      expected: { startsOn: "2026-04-01", excerpt: "início em 01/04/2026" },
    },
  ])(
    "stores $clause with matching start evidence and an end from the signature",
    async ({ startsOn, expected }) => {
      const create = vi
        .fn()
        .mockImplementation((args: { data: Record<string, unknown> }) =>
          Promise.resolve({
            id,
            triageDocumentId: id,
            customerCode: "C1",
            ...args.data,
            createdAt: new Date("2026-12-07T12:00:00Z"),
            decidedAt: null,
            decidedByUserId: null,
          }),
        );
      const result = await createContractProposalsRepository(
        creationDatabase(create),
      ).create({
        token: "token-1",
        documentId: id,
        customerCode: "C1",
        userId: id,
        extraction: { ...extraction, startsOn },
      });

      expect(result?.startsOn).toBe(expected.startsOn);
      expect(result?.evidence.startsOn).toBe(expected.excerpt);
      expect(result?.signedOn).toBe("2026-03-05");
      expect(result?.endsOn).toBe("2028-03-04");
      expect(result?.endsOnCalculated).toBe(true);
    },
  );

  it("persists the latest amendment's explicit end and volume excerpts", async () => {
    const create = vi
      .fn()
      .mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id,
          triageDocumentId: id,
          customerCode: "C1",
          ...args.data,
          createdAt: new Date("2026-12-07T12:00:00Z"),
          decidedAt: null,
          decidedByUserId: null,
        }),
      );
    const repository = createContractProposalsRepository(
      creationDatabase(create),
    );
    const result = await repository.create({
      token: "token-1",
      documentId: id,
      customerCode: "C1",
      userId: id,
      extraction: {
        ...extraction,
        endsOn: field("2029-03-04", "Aditivo 2: vigência até 04/03/2029"),
        minimumMonthlyCents: field(
          3_500_000,
          "Aditivo 2: volume mínimo de R$ 35.000,00",
        ),
        hasAmendment: field(true, "Aditivo 2"),
      },
    });

    expect(result).toMatchObject({
      endsOn: "2029-03-04",
      endsOnCalculated: false,
      minimumMonthlyCents: 3_500_000,
      hasAmendment: true,
      evidence: {
        endsOn: "Aditivo 2: vigência até 04/03/2029",
        minimumMonthlyCents: "Aditivo 2: volume mínimo de R$ 35.000,00",
      },
    });
  });

  it("checks the pending decision under the shared transaction lock", async () => {
    const order: string[] = [];
    const transaction = {
      $executeRaw: vi.fn().mockImplementation(() => {
        order.push("lock");
        return Promise.resolve();
      }),
      contractProposal: {
        findUnique: vi.fn().mockImplementation(() => {
          order.push("read");
          return Promise.resolve(storedRow());
        }),
        update: vi.fn().mockImplementation(() => {
          order.push("decision");
          return Promise.resolve();
        }),
      },
      triageDocument: {
        findFirst: vi.fn().mockResolvedValue({ id }),
      },
      customer: { findUnique: vi.fn().mockResolvedValue({ erpCode: "C1" }) },
      contract: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(() => {
          order.push("contract");
          return Promise.resolve();
        }),
      },
    };
    const database = {
      $transaction: vi
        .fn()
        .mockImplementation(
          (operation: (tx: typeof transaction) => Promise<unknown>) =>
            operation(transaction),
        ),
    } as unknown as Database;
    const fields = {
      customerCode: "C1",
      number: "CT-1",
      startsOn: "2026-03-05",
      endsOn: "2028-03-04",
      noticeDays: 45,
      autoRenewal: true,
      paymentTermsDays: 30,
      minimumMonthlyCents: 3_500_000,
      hasAmendment: false,
    };
    const result = await createContractProposalsRepository(database).decide({
      id,
      userId: id,
      at: new Date(),
      action: "confirm",
      fields,
    });

    expect(result.kind).toBe("confirmed");
    expect(order).toEqual(["lock", "read", "contract", "decision"]);
  });

  const populatedEvidence = {
    customer: "Fictitious Ltd",
    number: "CT-1",
    signedOn: "assinatura em 5 de março de 2026",
    startsOn: "assinatura em 5 de março de 2026",
    endsOn: "24 meses contados da assinatura",
    durationMonths: "24 meses contados da assinatura",
    noticeDays: null,
    autoRenewal: "renovação automática",
    paymentTermsDays: "30 e 60 dias",
    minimumMonthlyCents: "R$ 30.000,00",
    hasAmendment: null,
  };
  const emptyEvidence = {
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
  const storedRow = (
    overrides: Partial<{
      status: string;
      evidence: unknown;
      decidedByUserId: string | null;
      decidedAt: Date | null;
    }> = {},
  ) => ({
    id,
    triageDocumentId: id,
    customerCode: "C1",
    number: "CT-1",
    signedOn: new Date("2026-03-05T00:00:00Z"),
    startsOn: new Date("2026-03-05T00:00:00Z"),
    endsOn: new Date("2028-03-04T00:00:00Z"),
    endsOnCalculated: true,
    noticeDays: null,
    autoRenewal: true,
    paymentTermsDays: null,
    minimumMonthlyCents: 3_000_000,
    hasAmendment: false,
    evidence: populatedEvidence,
    status: "pending",
    createdByUserId: id,
    decidedByUserId: null,
    decidedAt: null,
    createdAt: new Date("2026-12-07T12:00:00Z"),
    ...overrides,
  });

  it("masks evidence to eleven null fields on find and findByDocument when source is expired or absent for pending or discarded proposals", async () => {
    const at = new Date("2027-03-07T12:00:00Z");
    for (const status of ["pending", "discarded"] as const) {
      const findUnique = vi.fn().mockResolvedValue(
        storedRow({
          status,
          decidedByUserId: status === "discarded" ? id : null,
          decidedAt: status === "discarded" ? at : null,
        }),
      );
      const findFirst = vi.fn().mockResolvedValue(null);
      const repository = createContractProposalsRepository({
        contractProposal: { findUnique },
        triageDocument: { findFirst },
      } as unknown as Database);

      const byId = await repository.find(id, at);
      const byDoc = await repository.findByDocument(id, at);

      expect(byId?.evidence).toEqual(emptyEvidence);
      expect(byDoc?.evidence).toEqual(emptyEvidence);
      expect(byId).toMatchObject({
        id,
        triageDocumentId: id,
        customerCode: "C1",
        number: "CT-1",
        status,
        createdByUserId: id,
      });
      expect(findFirst).toHaveBeenCalledWith({
        where: { id, deleteAfter: { gt: at } },
        select: { id: true },
      });
    }
  });

  it("returns stored evidence for pending or discarded proposals while the source PDF is unexpired", async () => {
    const at = new Date("2026-12-08T12:00:00Z");
    const findUnique = vi.fn().mockResolvedValue(storedRow());
    const findFirst = vi.fn().mockResolvedValue({ id });
    const repository = createContractProposalsRepository({
      contractProposal: { findUnique },
      triageDocument: { findFirst },
    } as unknown as Database);

    const proposal = await repository.find(id, at);
    expect(proposal?.evidence).toEqual(populatedEvidence);
  });

  it("returns stored evidence for confirmed proposals even without checking source PDF expiry, and eleven nulls when stored evidence is NULL", async () => {
    const at = new Date("2027-06-07T12:00:00Z");
    const findFirst = vi.fn();
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(
        storedRow({
          status: "confirmed",
          decidedByUserId: id,
          decidedAt: new Date("2026-12-08T12:00:00Z"),
        }),
      )
      .mockResolvedValueOnce(
        storedRow({
          status: "confirmed",
          evidence: null,
          decidedByUserId: id,
          decidedAt: at,
        }),
      );
    const repository = createContractProposalsRepository({
      contractProposal: { findUnique },
      triageDocument: { findFirst },
    } as unknown as Database);

    const timelyConfirmed = await repository.find(id, at);
    const lateConfirmed = await repository.find(id, at);

    expect(timelyConfirmed?.evidence).toEqual(populatedEvidence);
    expect(lateConfirmed?.evidence).toEqual(emptyEvidence);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns eleven nulls without querying triageDocument when stored evidence is already NULL on a pending proposal", async () => {
    const at = new Date("2026-12-08T12:00:00Z");
    const findFirst = vi.fn();
    const findUnique = vi.fn().mockResolvedValue(storedRow({ evidence: null }));
    const repository = createContractProposalsRepository({
      contractProposal: { findUnique },
      triageDocument: { findFirst },
    } as unknown as Database);

    const proposal = await repository.find(id, at);
    expect(proposal?.evidence).toEqual(emptyEvidence);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("clears evidence to Prisma.DbNull inside the confirmation transaction when the source PDF is expired or absent", async () => {
    const at = new Date("2027-03-08T12:00:00Z");
    const update = vi.fn().mockResolvedValue(undefined);
    const findFirst = vi.fn().mockResolvedValue(null);
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(undefined),
      contractProposal: {
        findUnique: vi.fn().mockResolvedValue(storedRow()),
        update,
      },
      triageDocument: { findFirst },
      customer: { findUnique: vi.fn().mockResolvedValue({ erpCode: "C1" }) },
      contract: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(undefined),
      },
    };
    const database = {
      $transaction: vi
        .fn()
        .mockImplementation(
          (operation: (tx: typeof transaction) => Promise<unknown>) =>
            operation(transaction),
        ),
    } as unknown as Database;

    const result = await createContractProposalsRepository(database).decide({
      id,
      userId: id,
      at,
      action: "confirm",
      fields: {
        customerCode: "C1",
        number: "CT-1",
        startsOn: "2026-03-05",
        endsOn: "2028-03-04",
        noticeDays: 45,
        autoRenewal: true,
        paymentTermsDays: 30,
        minimumMonthlyCents: 3_500_000,
        hasAmendment: false,
      },
    });

    expect(result.kind).toBe("confirmed");
    expect(findFirst).toHaveBeenCalledWith({
      where: { id, deleteAfter: { gt: at } },
      select: { id: true },
    });
    expect(update).toHaveBeenCalledWith({
      where: { id },
      data: {
        status: "confirmed",
        decidedByUserId: id,
        decidedAt: at,
        // Notice and payment terms proposed empty and filled, minimum changed.
        correctedFields: 3,
        evidence: Prisma.DbNull,
      },
    });
  });

  it("preserves evidence during confirmation when the source PDF is still unexpired", async () => {
    const at = new Date("2026-12-08T12:00:00Z");
    const update = vi.fn().mockResolvedValue(undefined);
    const transaction = {
      $executeRaw: vi.fn().mockResolvedValue(undefined),
      contractProposal: {
        findUnique: vi.fn().mockResolvedValue(storedRow()),
        update,
      },
      triageDocument: { findFirst: vi.fn().mockResolvedValue({ id }) },
      customer: { findUnique: vi.fn().mockResolvedValue({ erpCode: "C1" }) },
      contract: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(undefined),
      },
    };
    const database = {
      $transaction: vi
        .fn()
        .mockImplementation(
          (operation: (tx: typeof transaction) => Promise<unknown>) =>
            operation(transaction),
        ),
    } as unknown as Database;

    const result = await createContractProposalsRepository(database).decide({
      id,
      userId: id,
      at,
      action: "confirm",
      fields: {
        customerCode: "C1",
        number: "CT-1",
        startsOn: "2026-03-05",
        endsOn: "2028-03-04",
        noticeDays: 45,
        autoRenewal: true,
        paymentTermsDays: 30,
        minimumMonthlyCents: 3_500_000,
        hasAmendment: false,
      },
    });

    expect(result.kind).toBe("confirmed");
    expect(update).toHaveBeenCalledWith({
      where: { id },
      data: {
        status: "confirmed",
        decidedByUserId: id,
        decidedAt: at,
        correctedFields: 3,
      },
    });
  });

  it.each([
    [
      "one changed field and one empty field filled",
      { noticeDays: null, minimumMonthlyCents: 3_000_001 },
      2,
    ],
    ["no difference", { noticeDays: 30, minimumMonthlyCents: 3_000_000 }, 0],
  ] as const)(
    "records only how many fields the person corrected: %s",
    async (_label, proposed, expected) => {
      const at = new Date("2026-12-08T12:00:00Z");
      const update = vi.fn().mockResolvedValue(undefined);
      const transaction = {
        $executeRaw: vi.fn().mockResolvedValue(undefined),
        contractProposal: {
          findUnique: vi.fn().mockResolvedValue({
            ...storedRow(),
            noticeDays: proposed.noticeDays,
            paymentTermsDays: 30,
            minimumMonthlyCents: proposed.minimumMonthlyCents,
          }),
          update,
        },
        triageDocument: { findFirst: vi.fn().mockResolvedValue({ id }) },
        customer: { findUnique: vi.fn().mockResolvedValue({ erpCode: "C1" }) },
        contract: {
          findUnique: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue(undefined),
        },
      };
      const database = {
        $transaction: vi
          .fn()
          .mockImplementation(
            (operation: (tx: typeof transaction) => Promise<unknown>) =>
              operation(transaction),
          ),
      } as unknown as Database;

      await createContractProposalsRepository(database).decide({
        id,
        userId: id,
        at,
        action: "confirm",
        fields: {
          customerCode: "C1",
          number: "CT-1",
          startsOn: "2026-03-05",
          endsOn: "2028-03-04",
          noticeDays: 30,
          autoRenewal: true,
          paymentTermsDays: 30,
          minimumMonthlyCents: 3_000_000,
          hasAmendment: false,
        },
      });

      // A count only: no proposed or confirmed value reaches the update.
      expect(update).toHaveBeenCalledWith({
        where: { id },
        data: {
          status: "confirmed",
          decidedByUserId: id,
          decidedAt: at,
          correctedFields: expected,
        },
      });
    },
  );

  it("purges expired pending and discarded evidence via parameterized $executeRaw and maps errors to ProposalStorageError", async () => {
    const at = new Date("2027-03-08T12:00:00Z");
    const executeRaw = vi
      .fn()
      .mockResolvedValueOnce(3)
      .mockRejectedValueOnce(new Error("db down"));
    const repository = createContractProposalsRepository({
      $executeRaw: executeRaw,
    } as unknown as Database);

    expect(await repository.purgeExpiredEvidence(at)).toBe(3);
    expect(executeRaw).toHaveBeenCalledOnce();
    const [strings, param] = executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      Date,
    ];
    const sql = strings.join("?");
    expect(sql).toContain("UPDATE contract_proposals");
    expect(sql).toContain("SET evidence = NULL");
    expect(sql).toContain("status IN ('pending', 'discarded')");
    expect(sql).toContain("NOT EXISTS");
    expect(sql).toContain("triage_documents");
    expect(param).toBe(at);

    await expect(repository.purgeExpiredEvidence(at)).rejects.toBeInstanceOf(
      ProposalStorageError,
    );
  });
});
