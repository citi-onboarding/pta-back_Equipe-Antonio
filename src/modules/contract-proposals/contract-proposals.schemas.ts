import { z } from "../../shared/http/openapi-zod.js";

export const proposalProblemTypes = {
  inProgress:
    "https://node-boilerplate.dev/problems/contract-proposal-in-progress",
} as const;

const date = z.iso.date();
const optionalDate = date.nullable();
const optionalInt = z.number().int().min(0).nullable();
const evidenceField = z.string().min(1).max(600).nullable();

export const proposalEvidenceSchema = z.strictObject({
  customer: evidenceField,
  number: evidenceField,
  signedOn: evidenceField,
  startsOn: evidenceField,
  endsOn: evidenceField,
  durationMonths: evidenceField,
  noticeDays: evidenceField,
  autoRenewal: evidenceField,
  paymentTermsDays: evidenceField,
  minimumMonthlyCents: evidenceField,
  hasAmendment: evidenceField,
});

export const proposalSchema = z
  .strictObject({
    id: z.uuid(),
    triageDocumentId: z.uuid(),
    customerCode: z.string(),
    number: z.string().nullable(),
    signedOn: optionalDate,
    startsOn: optionalDate,
    endsOn: optionalDate,
    endsOnCalculated: z.boolean(),
    noticeDays: optionalInt,
    autoRenewal: z.boolean().nullable(),
    paymentTermsDays: optionalInt,
    minimumMonthlyCents: optionalInt,
    hasAmendment: z.boolean().nullable(),
    evidence: proposalEvidenceSchema,
    maliciousInstruction: z.boolean().openapi({
      description:
        "The PDF addressed instructions to the system, as the model reported. Check every field against the PDF excerpt before confirming.",
    }),
    status: z.enum(["pending", "confirmed", "discarded"]),
    createdByUserId: z.uuid(),
    decidedByUserId: z.uuid().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("ContractProposal");

export const proposalResponseSchema = z
  .object({ proposal: proposalSchema })
  .openapi("ContractProposalResponse");
export const contractCreatedResponseSchema = z
  .object({
    contract: z.object({
      number: z.string(),
      customerCode: z.string(),
      startsOn: date,
      endsOn: date,
      noticeDays: z.number().int(),
      noticeDeadline: date,
      autoRenewal: z.boolean(),
      paymentTermsDays: z.number().int(),
      minimumMonthlyCents: z.number().int(),
      hasAmendment: z.boolean(),
    }),
  })
  .openapi("ConfirmedContractResponse");

export const confirmBodySchema = z
  .strictObject({
    customerCode: z.string().trim().min(1).max(64),
    number: z.string().trim().min(1).max(64),
    startsOn: date,
    endsOn: date,
    noticeDays: z.number().int().min(0).max(3650).optional().openapi({
      description:
        "Required when the proposal has noticeDays (422 otherwise). When the PDF gave none and it is omitted, 30 days apply.",
    }),
    autoRenewal: z.boolean(),
    paymentTermsDays: z.number().int().min(0).max(3650),
    minimumMonthlyCents: z.number().int().min(0).max(2_147_483_647),
    hasAmendment: z.boolean(),
  })
  .openapi("ConfirmContractProposalBody");

export const proposalIdParamSchema = z.object({ id: z.uuid() });
