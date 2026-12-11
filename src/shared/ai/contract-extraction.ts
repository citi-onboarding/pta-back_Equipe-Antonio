import { z } from "zod";

import { isCivilDate } from "../time/business-date.js";

const excerpt = z.string().trim().min(1).max(600).nullable();
const sourced = <T extends z.ZodType>(value: T) =>
  z.strictObject({ value: value.nullable(), excerpt });
const day = z
  .string()
  .refine((value) => isCivilDate(value) && value >= "0001-01-01");
const smallInt = z.number().int().min(0).max(3650);

/** Every non-null model value needs a PDF excerpt; ambiguous text may have an excerpt and null value. */
export const contractExtractionSchema = z
  .strictObject({
    customer: sourced(z.string().trim().min(1).max(200)),
    number: sourced(z.string().trim().min(1).max(64)),
    signedOn: sourced(day),
    startsOn: sourced(day),
    endsOn: sourced(day),
    durationMonths: sourced(z.number().int().min(1).max(1200)),
    noticeDays: sourced(smallInt),
    autoRenewal: sourced(z.boolean()),
    paymentTermsDays: sourced(smallInt),
    minimumMonthlyCents: sourced(z.number().int().min(0).max(2_147_483_647)),
    hasAmendment: sourced(z.boolean()),
    /** Whether the PDF addresses instructions to the system; changes no rule. */
    maliciousInstruction: z.boolean(),
  })
  .superRefine((fields, context) => {
    for (const [name, source] of Object.entries(fields)) {
      if (typeof source === "boolean") continue;
      if (source.value !== null && source.excerpt === null)
        context.addIssue({ code: "custom", path: [name, "excerpt"] });
    }
  });

export type ContractExtraction = z.infer<typeof contractExtractionSchema>;
