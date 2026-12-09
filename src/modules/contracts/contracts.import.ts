import { z } from "zod";

import { daysBetween, isCivilDate } from "../../shared/time/business-date.js";

const maxRows = 1000;
// The first day of the four-digit civil-date range (PostgreSQL has no year 0).
const earliestCivilDate = "0001-01-01";
const postgresIntegerMax = 2_147_483_647;

const civilDate = z.string().refine(isCivilDate);

// Strict: a key the file format does not know is an error, not ignored.
const contractImportRowSchema = z
  .strictObject({
    number: z.string().trim().min(1).max(64),
    customerCode: z.string().min(1).max(64),
    startsOn: civilDate.refine((value) => value >= earliestCivilDate),
    endsOn: civilDate,
    noticeDays: z.number().int().min(0).max(3650),
    autoRenewal: z.boolean(),
    paymentTermsDays: z.number().int().min(0).max(3650),
    minimumMonthlyCents: z.number().int().min(0).max(postgresIntegerMax),
    hasAmendment: z.boolean(),
  })
  .refine((row) => row.endsOn >= row.startsOn, { path: ["endsOn"] })
  .refine(
    (row) =>
      !isCivilDate(row.endsOn) ||
      (row.endsOn >= earliestCivilDate &&
        row.noticeDays <= daysBetween(earliestCivilDate, row.endsOn)),
    { path: ["noticeDays"] },
  );

const contractImportFileSchema = z
  .array(contractImportRowSchema)
  .min(1)
  .max(maxRows)
  .superRefine((rows, context) => {
    const seen = new Set<string>();
    rows.forEach((row, index) => {
      if (seen.has(row.number)) {
        context.addIssue({ code: "custom", path: [index, "number"] });
      }
      seen.add(row.number);
    });
  });

export type ContractImportRow = z.output<typeof contractImportRowSchema>;

export type ContractImportParse =
  { ok: true; rows: ContractImportRow[] } | { ok: false; issues: string[] };

/**
 * Validates the whole file. A failure carries only field paths (`0.startsOn`,
 * or `(file)` for a problem with the file as a whole), never a value: the
 * file holds real contract data.
 */
export function parseContractImport(input: unknown): ContractImportParse {
  const result = contractImportFileSchema.safeParse(input);
  if (result.success) {
    return { ok: true, rows: result.data };
  }
  const paths = result.error.issues.map((issue) =>
    issue.path.length === 0 ? "(file)" : issue.path.join("."),
  );
  return { ok: false, issues: [...new Set(paths)] };
}

export interface ContractsImportRepository {
  findExistingCustomerCodes(codes: string[]): Promise<string[]>;
  upsertContracts(
    rows: ContractImportRow[],
  ): Promise<"written" | "confirmed_proposal">;
}

export type ContractImportResult =
  | { ok: true; written: number }
  | { ok: false; unknownCustomers: number }
  | { ok: false; confirmedProposal: true };

/** Writes nothing unless every customer of the file exists. */
export async function importContracts(
  repository: ContractsImportRepository,
  rows: ContractImportRow[],
): Promise<ContractImportResult> {
  const codes = [...new Set(rows.map((row) => row.customerCode))];
  const existing = new Set(await repository.findExistingCustomerCodes(codes));
  const unknownCustomers = codes.filter((code) => !existing.has(code)).length;
  if (unknownCustomers > 0) {
    return { ok: false, unknownCustomers };
  }

  const write = await repository.upsertContracts(rows);
  if (write === "confirmed_proposal")
    return { ok: false, confirmedProposal: true };
  return { ok: true, written: rows.length };
}
