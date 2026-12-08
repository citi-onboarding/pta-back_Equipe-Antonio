import { describe, expect, it, vi } from "vitest";

import type { Database } from "../../shared/database/create-database.js";
import type { ContractExtraction } from "../../shared/ai/contract-extraction.js";
import { createContractProposalsRepository } from "./contract-proposals.repository.js";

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
} satisfies ContractExtraction;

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
    const database = { contractProposal: { create } } as unknown as Database;
    const proposal = await createContractProposalsRepository(database).create({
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
    const repository = createContractProposalsRepository({
      contractProposal: { create },
    } as unknown as Database);
    const result = await repository.create({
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

    expect(result.signedOn).toBe("2026-01-15");
    expect(result.startsOn).toBe("2026-01-15");
    expect(result.endsOn).toBe("2027-01-14");
    expect(result.evidence.signedOn).toBe(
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
      const result = await createContractProposalsRepository({
        contractProposal: { create },
      } as unknown as Database).create({
        documentId: id,
        customerCode: "C1",
        userId: id,
        extraction: { ...extraction, startsOn },
      });

      expect(result.startsOn).toBe(expected.startsOn);
      expect(result.evidence.startsOn).toBe(expected.excerpt);
      expect(result.signedOn).toBe("2026-03-05");
      expect(result.endsOn).toBe("2028-03-04");
      expect(result.endsOnCalculated).toBe(true);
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
    const repository = createContractProposalsRepository({
      contractProposal: { create },
    } as unknown as Database);
    const result = await repository.create({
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
          return Promise.resolve({ status: "pending" });
        }),
        update: vi.fn().mockImplementation(() => {
          order.push("decision");
          return Promise.resolve();
        }),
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
});
