import { z } from "../../shared/http/openapi-zod.js";

export const contractSituationSchema = z
  .enum([
    "on_track",
    "notify_by",
    "notice_overdue",
    "expired",
    "renewed_automatically",
  ])
  .openapi("ContractSituation", {
    description:
      "on_track: more than the warning window to the notice deadline. notify_by: the warning window or less. notice_overdue: the deadline passed and the contract is still in force. expired: the validity ended without automatic renewal. renewed_automatically: the recorded validity ended with automatic renewal; the recorded end and deadline are unchanged.",
  });

const contractItemSchema = z
  .object({
    number: z.string().openapi({ example: "DEMO-001" }),
    customer: z.object({
      code: z.string().openapi({ example: "C0001" }),
      companyName: z.string(),
    }),
    endsOn: z.iso.date().openapi({
      description:
        "Last day of validity (the latest amendment's end date when there is an amendment).",
    }),
    noticeDeadline: z.iso.date().openapi({
      description: "Last day to give notice: endsOn minus the notice days.",
    }),
    situation: contractSituationSchema,
    hasAmendment: z.boolean(),
  })
  .openapi("ContractItem");

export const contractListResponseSchema = z
  .object({
    asOf: z.iso.date().openapi({
      description: "Today's civil date in Recife, used for every situation.",
    }),
    contracts: z.array(contractItemSchema).openapi({
      description: "Ordered by ascending notice deadline, then by number.",
    }),
  })
  .openapi("ContractList");
