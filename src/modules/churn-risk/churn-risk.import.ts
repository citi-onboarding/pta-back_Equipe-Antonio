import { z } from "zod";

import {
  type CivilDate,
  isCivilDate,
} from "../../shared/time/business-date.js";

// The header analysis/churn/score.py writes (ADR-0020).
const columns = [
  "customer_code",
  "band",
  "reason",
  "reason_text",
  "computed_on",
] as const;
const maxRows = 10_000;
// One CSV field and its separator; a quoted field doubles its quotes.
const csvField = /("(?:[^"]|"")*"|[^",]*)(,|$)/y;
const unreadableCharacter = /[\p{Cc}\uFFFD]/u;

const rowSchema = z.object({
  customer_code: z.string().min(1).max(64),
  band: z.enum(["high", "medium", "low"]),
  // Validated so a changed producer is noticed; the portal stores the text.
  reason: z.enum([
    "days_without_order",
    "no_recent_order",
    "gap_above_usual",
    "interval_growing",
    "spend_drop",
    "order_count_drop",
    "overdue_titles",
    "overdue_growing",
  ]),
  reason_text: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((text) => !unreadableCharacter.test(text)),
  computed_on: z.string().refine(isCivilDate),
});

export interface ChurnScoreRow {
  customerCode: string;
  band: "high" | "medium" | "low";
  mainReason: string;
  scoredOn: CivilDate;
}

export type ChurnScoresParse =
  { ok: true; rows: ChurnScoreRow[] } | { ok: false; issues: string[] };

function refused(...issues: string[]): ChurnScoresParse {
  return { ok: false, issues: [...new Set(issues)] };
}

/** The fields of one line, or null when its quoting is broken. */
function splitCsvLine(line: string): string[] | null {
  const fields: string[] = [];
  const pattern = new RegExp(csvField);
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    const [, field = "", separator] = match;
    fields.push(
      field.startsWith('"') ? field.slice(1, -1).replaceAll('""', '"') : field,
    );
    if (separator === "") return fields;
  }
  return null;
}

function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase("pt-BR") + text.slice(1);
}

/**
 * Validates the whole file. A failure carries only line numbers and column
 * names (or the part of the file at fault), never a value: the file holds
 * customer data.
 */
export function parseChurnScoresFile(content: Uint8Array): ChurnScoresParse {
  let text: string;
  try {
    // Drops a leading byte order mark.
    text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return refused("(encoding)");
  }
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const [header, ...data] = lines;
  if (header !== columns.join(",")) return refused("(header)");
  if (data.length === 0 || data.length > maxRows) return refused("(rows)");

  const rows: ChurnScoreRow[] = [];
  const issues: string[] = [];
  const codes = new Set<string>();
  data.forEach((line, index) => {
    // The header is line 1.
    const at = `line ${String(index + 2)}`;
    const fields = splitCsvLine(line);
    if (fields === null) {
      issues.push(`${at} quotes`);
      return;
    }
    if (fields.length !== columns.length) {
      issues.push(`${at} columns`);
      return;
    }
    const parsed = rowSchema.safeParse(
      Object.fromEntries(
        columns.map((column, position) => [column, fields[position]]),
      ),
    );
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        issues.push(`${at} ${issue.path.join(".")}`);
      return;
    }
    const row = parsed.data;
    if (codes.has(row.customer_code)) issues.push(`${at} customer_code`);
    codes.add(row.customer_code);
    // The list carries a single calculation date.
    if (rows[0] && rows[0].scoredOn !== row.computed_on)
      issues.push(`${at} computed_on`);
    rows.push({
      customerCode: row.customer_code,
      band: row.band,
      mainReason: capitalized(row.reason_text),
      scoredOn: row.computed_on,
    });
  });
  return issues.length > 0 ? refused(...issues) : { ok: true, rows };
}

export interface ChurnScoresImportRepository {
  findExistingCustomerCodes(codes: string[]): Promise<string[]>;
  /** Swaps every stored score for these, all or nothing. */
  replaceScores(rows: ChurnScoreRow[], loadedAt: Date): Promise<void>;
}

export type ChurnScoresImportResult =
  { ok: true; written: number } | { ok: false; unknownCustomers: number };

/** Writes nothing unless every customer of the file exists. */
export async function importChurnScores(
  repository: ChurnScoresImportRepository,
  rows: ChurnScoreRow[],
  loadedAt: Date,
): Promise<ChurnScoresImportResult> {
  const codes = rows.map((row) => row.customerCode);
  const existing = new Set(await repository.findExistingCustomerCodes(codes));
  const unknownCustomers = codes.filter((code) => !existing.has(code)).length;
  if (unknownCustomers > 0) return { ok: false, unknownCustomers };

  await repository.replaceScores(rows, loadedAt);
  return { ok: true, written: rows.length };
}
