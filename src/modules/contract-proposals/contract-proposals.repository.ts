import { randomUUID } from "node:crypto";

import { Prisma } from "../../shared/database/generated/client.js";

import type { Database } from "../../shared/database/create-database.js";
import { databaseDateToIsoDay } from "../../shared/time/business-date.js";
import type { ContractExtraction } from "../../shared/ai/contract-extraction.js";
import {
  endsOnForMonths,
  startsOnFromExtraction,
} from "./contract-proposal-dates.js";
import { proposalEvidenceSchema } from "./contract-proposals.schemas.js";

export const CONTRACT_WRITE_LOCK = 1158080903;

export class ProposalStorageError extends Error {
  constructor() {
    super("Contract proposal storage failed.");
  }
}

const asDate = (value: string | null) =>
  value === null ? null : new Date(`${value}T00:00:00Z`);

const EMPTY_EVIDENCE = {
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
} as const;

interface ProposalRow {
  id: string;
  triageDocumentId: string;
  customerCode: string;
  number: string | null;
  signedOn: Date | null;
  startsOn: Date | null;
  endsOn: Date | null;
  endsOnCalculated: boolean;
  noticeDays: number | null;
  autoRenewal: boolean | null;
  paymentTermsDays: number | null;
  minimumMonthlyCents: number | null;
  hasAmendment: boolean | null;
  evidence: unknown;
  maliciousInstruction: boolean;
  status: string;
  createdByUserId: string;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

function withoutCorrectedFields(row: ProposalRow): ProposalRow {
  const copy: ProposalRow & { correctedFields?: unknown } = { ...row };
  delete copy.correctedFields;
  return copy;
}

function view(stored: ProposalRow, hideEvidence = false) {
  // S3-19: the count of corrected fields is a metric, not part of the proposal.
  const row = withoutCorrectedFields(stored);
  if (!["pending", "confirmed", "discarded"].includes(row.status))
    throw new ProposalStorageError();
  let resolvedEvidence;
  if (hideEvidence || row.evidence === null) {
    resolvedEvidence = { ...EMPTY_EVIDENCE };
  } else {
    const parsed = proposalEvidenceSchema.safeParse(row.evidence);
    if (!parsed.success) throw new ProposalStorageError();
    resolvedEvidence = parsed.data;
  }
  return {
    ...row,
    signedOn: row.signedOn ? databaseDateToIsoDay(row.signedOn) : null,
    startsOn: row.startsOn ? databaseDateToIsoDay(row.startsOn) : null,
    endsOn: row.endsOn ? databaseDateToIsoDay(row.endsOn) : null,
    evidence: resolvedEvidence,
    status: row.status as "pending" | "confirmed" | "discarded",
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function sourceIsUnexpired(
  client: Pick<Database, "triageDocument">,
  triageDocumentId: string,
  at: Date,
) {
  const row = await client.triageDocument.findFirst({
    where: { id: triageDocumentId, deleteAfter: { gt: at } },
    select: { id: true },
  });
  return row !== null;
}

const eligibleSource = (
  id: string,
  at: Date,
): Prisma.TriageDocumentWhereInput => ({
  id,
  status: "classified",
  documentType: "contract",
  customerCode: { not: null },
  deleteAfter: { gt: at },
});

interface ConfirmedFields {
  customerCode: string;
  number: string;
  startsOn: string;
  endsOn: string;
  noticeDays: number;
  autoRenewal: boolean;
  paymentTermsDays: number;
  minimumMonthlyCents: number;
  hasAmendment: boolean;
}

/**
 * S3-19 (D-D): how many of the confirmable fields the person changed from the
 * proposal, a field proposed empty and filled included. Only the count is
 * stored, never a proposed or confirmed value.
 */
function countCorrectedFields(
  proposal: {
    customerCode: string;
    number: string | null;
    startsOn: Date | null;
    endsOn: Date | null;
    noticeDays: number | null;
    autoRenewal: boolean | null;
    paymentTermsDays: number | null;
    minimumMonthlyCents: number | null;
    hasAmendment: boolean | null;
  },
  fields: ConfirmedFields,
): number {
  const pairs: [unknown, unknown][] = [
    [proposal.customerCode, fields.customerCode],
    [proposal.number, fields.number],
    [
      proposal.startsOn ? databaseDateToIsoDay(proposal.startsOn) : null,
      fields.startsOn,
    ],
    [
      proposal.endsOn ? databaseDateToIsoDay(proposal.endsOn) : null,
      fields.endsOn,
    ],
    [proposal.noticeDays, fields.noticeDays],
    [proposal.autoRenewal, fields.autoRenewal],
    [proposal.paymentTermsDays, fields.paymentTermsDays],
    [proposal.minimumMonthlyCents, fields.minimumMonthlyCents],
    [proposal.hasAmendment, fields.hasAmendment],
  ];
  return pairs.filter(([proposed, confirmed]) => proposed !== confirmed).length;
}

export function createContractProposalsRepository(database: Database) {
  async function present(row: ProposalRow, at: Date) {
    if (row.status === "confirmed" || row.evidence === null) {
      return view(row, false);
    }
    const active = await sourceIsUnexpired(database, row.triageDocumentId, at);
    return view(row, !active);
  }

  return {
    async findByDocument(triageDocumentId: string, at: Date) {
      try {
        const row = await database.contractProposal.findUnique({
          where: { triageDocumentId },
        });
        return row ? await present(row, at) : null;
      } catch {
        throw new ProposalStorageError();
      }
    },
    async find(id: string, at: Date) {
      try {
        const row = await database.contractProposal.findUnique({
          where: { id },
        });
        return row ? await present(row, at) : null;
      } catch {
        throw new ProposalStorageError();
      }
    },
    async source(id: string, at: Date) {
      try {
        return await database.triageDocument.findFirst({
          where: eligibleSource(id, at),
          select: { id: true, customerCode: true, content: true },
        });
      } catch {
        throw new ProposalStorageError();
      }
    },
    /** The same eligibility as `source`, without reading the PDF bytes. */
    async sourceIsEligible(id: string, at: Date) {
      try {
        const row = await database.triageDocument.findFirst({
          where: eligibleSource(id, at),
          select: { id: true },
        });
        return row !== null;
      } catch {
        throw new ProposalStorageError();
      }
    },
    /**
     * Reserves the one paid read of a document. A reservation made before
     * `staleBefore` is abandoned: it is taken over and its token can no longer
     * create.
     */
    async claim(
      documentId: string,
      at: Date,
      staleBefore: Date,
    ): Promise<{ outcome: "claimed"; token: string } | { outcome: "busy" }> {
      const token = randomUUID();
      const claimed = { outcome: "claimed", token } as const;
      try {
        await database.contractProposalClaim.create({
          data: {
            triageDocumentId: documentId,
            claimToken: token,
            claimedAt: at,
          },
        });
        return claimed;
      } catch (error) {
        if (!(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ))
          throw new ProposalStorageError();
      }
      try {
        const taken = await database.contractProposalClaim.updateMany({
          where: {
            triageDocumentId: documentId,
            claimedAt: { lt: staleBefore },
          },
          data: { claimToken: token, claimedAt: at },
        });
        return taken.count === 1 ? claimed : { outcome: "busy" };
      } catch {
        throw new ProposalStorageError();
      }
    },
    async release(documentId: string, token: string) {
      try {
        await database.contractProposalClaim.deleteMany({
          where: { triageDocumentId: documentId, claimToken: token },
        });
      } catch {
        throw new ProposalStorageError();
      }
    },
    /** Null when the token lost the reservation and no proposal exists. */
    async create(input: {
      token: string;
      documentId: string;
      customerCode: string;
      userId: string;
      extraction: ContractExtraction;
      at?: Date;
    }) {
      const { extraction } = input;
      const signedOn = extraction.signedOn.value;
      const start = startsOnFromExtraction(
        extraction.signedOn,
        extraction.startsOn,
      );
      const explicitEnd = extraction.endsOn.value;
      const calculated =
        explicitEnd === null &&
        signedOn !== null &&
        extraction.durationMonths.value !== null;
      let endsOn = explicitEnd;
      try {
        if (
          signedOn !== null &&
          explicitEnd === null &&
          extraction.durationMonths.value !== null
        )
          endsOn = endsOnForMonths(signedOn, extraction.durationMonths.value);
        const evidence = {
          customer: extraction.customer.excerpt,
          number: extraction.number.excerpt,
          signedOn: extraction.signedOn.excerpt,
          startsOn: start.excerpt,
          endsOn: calculated
            ? extraction.durationMonths.excerpt
            : extraction.endsOn.excerpt,
          durationMonths: extraction.durationMonths.excerpt,
          noticeDays: extraction.noticeDays.excerpt,
          autoRenewal: extraction.autoRenewal.excerpt,
          paymentTermsDays: extraction.paymentTermsDays.excerpt,
          minimumMonthlyCents: extraction.minimumMonthlyCents.excerpt,
          hasAmendment: extraction.hasAmendment.excerpt,
        };
        // The reservation ends in the transaction that stores the proposal.
        const row = await database.$transaction(async (transaction) => {
          const owned = await transaction.contractProposalClaim.deleteMany({
            where: {
              triageDocumentId: input.documentId,
              claimToken: input.token,
            },
          });
          if (owned.count !== 1) return null;
          return transaction.contractProposal.create({
            data: {
              triageDocumentId: input.documentId,
              customerCode: input.customerCode,
              number: extraction.number.value,
              signedOn: asDate(signedOn),
              startsOn: asDate(start.value),
              endsOn: asDate(endsOn),
              endsOnCalculated: calculated,
              noticeDays: extraction.noticeDays.value,
              autoRenewal: extraction.autoRenewal.value,
              paymentTermsDays: extraction.paymentTermsDays.value,
              minimumMonthlyCents: extraction.minimumMonthlyCents.value,
              hasAmendment: extraction.hasAmendment.value,
              maliciousInstruction: extraction.maliciousInstruction,
              evidence,
              status: "pending",
              createdByUserId: input.userId,
            },
          });
        });
        if (row === null) {
          return await this.findByDocument(
            input.documentId,
            input.at ?? new Date(),
          );
        }
        return view(row);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          const existing = await this.findByDocument(
            input.documentId,
            input.at ?? new Date(),
          );
          if (existing) return existing;
        }
        throw new ProposalStorageError();
      }
    },
    async decide(input: {
      id: string;
      userId: string;
      at: Date;
      action: "confirm" | "discard";
      fields?: ConfirmedFields;
    }) {
      try {
        return await database.$transaction(async (transaction) => {
          await transaction.$executeRaw`SELECT pg_advisory_xact_lock(1158080903)`;
          const proposal = await transaction.contractProposal.findUnique({
            where: { id: input.id },
          });
          if (!proposal) return { kind: "missing" as const };
          if (proposal.status !== "pending")
            return { kind: "decided" as const };
          if (input.action === "discard") {
            await transaction.contractProposal.update({
              where: { id: input.id },
              data: {
                status: "discarded",
                decidedByUserId: input.userId,
                decidedAt: input.at,
              },
            });
            return { kind: "discarded" as const };
          }
          const fields = input.fields;
          if (!fields) throw new ProposalStorageError();
          const customer = await transaction.customer.findUnique({
            where: { erpCode: fields.customerCode },
            select: { erpCode: true },
          });
          if (!customer) return { kind: "customer_missing" as const };
          const existing = await transaction.contract.findUnique({
            where: { number: fields.number },
            select: { id: true },
          });
          if (existing) return { kind: "duplicate" as const };
          const sourceActive = await sourceIsUnexpired(
            transaction,
            proposal.triageDocumentId,
            input.at,
          );
          await transaction.contract.create({
            data: {
              number: fields.number,
              customerCode: fields.customerCode,
              startsOn: new Date(`${fields.startsOn}T00:00:00Z`),
              endsOn: new Date(`${fields.endsOn}T00:00:00Z`),
              noticeDays: fields.noticeDays,
              autoRenewal: fields.autoRenewal,
              paymentTermsDays: fields.paymentTermsDays,
              minimumMonthlyCents: fields.minimumMonthlyCents,
              hasAmendment: fields.hasAmendment,
            },
          });
          await transaction.contractProposal.update({
            where: { id: input.id },
            data: {
              status: "confirmed",
              decidedByUserId: input.userId,
              decidedAt: input.at,
              correctedFields: countCorrectedFields(proposal, fields),
              ...(sourceActive ? {} : { evidence: Prisma.DbNull }),
            },
          });
          return { kind: "confirmed" as const, fields };
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          return { kind: "duplicate" as const };
        throw new ProposalStorageError();
      }
    },
    async purgeExpiredEvidence(now: Date): Promise<number> {
      try {
        return await database.$executeRaw`
          UPDATE contract_proposals
          SET evidence = NULL
          WHERE evidence IS NOT NULL
            AND status IN ('pending', 'discarded')
            AND NOT EXISTS (
              SELECT 1
              FROM triage_documents d
              WHERE d.id = contract_proposals.triage_document_id
                AND d.delete_after > ${now}::timestamptz
            )
        `;
      } catch {
        throw new ProposalStorageError();
      }
    },
  };
}
