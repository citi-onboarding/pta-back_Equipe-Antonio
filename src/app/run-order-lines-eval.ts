import { z } from "zod";

import {
  classifyOrderLines,
  type ImportedOrderLine,
} from "../modules/document-triage/document-triage.order-lines.js";
import {
  maxLines,
  maxQuantity,
  maxTotalCents,
} from "../modules/orders/orders.service.js";
import { orderExtractionSchema } from "../shared/ai/claude-order-extractor.js";

const label = z.string().min(1).max(80);
const code = z.string().min(1).max(64);
const count = z.number().int().nonnegative();

/** Written by a person before the run, from the PDFs. */
const answerSheetSchema = z.strictObject({
  documents: z
    .array(
      z.strictObject({
        label,
        lines: z.array(
          z.strictObject({
            productCode: code.nullable(),
            quantity: z.number().int().positive().nullable(),
            unit: z.string().max(20).nullable(),
            excerpt: z.string().min(1).max(500),
          }),
        ),
      }),
    )
    .min(1),
});

/** Recorded from a run; this command never calls the model. */
const readingsSchema = z.strictObject({
  catalog: z.array(
    z.strictObject({
      code,
      description: z.string(),
      unit: z.string(),
      listPriceCents: count,
      active: z.boolean(),
    }),
  ),
  documents: z.array(
    z.strictObject({
      label,
      lines: orderExtractionSchema.shape.lines,
      searchedCodes: z.array(code),
      calls: count,
      costMicros: count,
      durationMs: count,
      /** Lines the seller changed during the review. */
      humanCorrections: count,
    }),
  ),
});

type Expected = z.infer<
  typeof answerSheetSchema
>["documents"][number]["lines"][number];

export interface OrderLinesEvalCommand {
  answers: () => Promise<string>;
  readings: () => Promise<string>;
  write: (line: string) => void;
  writeError: (line: string) => void;
}

// Counts and labels only: neither error text nor the report quotes the PDF.
async function read<T>(
  source: () => Promise<string>,
  schema: z.ZodType<T>,
  name: string,
): Promise<T> {
  try {
    return schema.parse(JSON.parse(await source()));
  } catch {
    throw new Error(`The ${name} file is missing or invalid.`);
  }
}

function score(expected: Expected[], lines: ImportedOrderLine[]) {
  const pairs = expected.map((wanted, index) => ({
    wanted,
    got: lines[index],
  }));
  const hits = (same: (pair: (typeof pairs)[number]) => boolean) =>
    pairs.filter(same).length;
  return {
    lines: lines.length,
    expected: expected.length,
    product: hits(({ wanted, got }) => got?.productCode === wanted.productCode),
    quantity: hits(({ wanted, got }) => got?.quantity === wanted.quantity),
    unit: hits(({ wanted, got }) => got?.unit === wanted.unit),
    excerpt: hits(({ wanted, got }) => got?.printedText === wanted.excerpt),
    // The dangerous case: matched, and not what the person expected, even in a
    // line the answer sheet does not have.
    wrongMatched: lines.filter(
      (got, index) =>
        got.status === "matched" &&
        got.productCode !== expected[index]?.productCode,
    ).length,
  };
}

const empty = {
  lines: 0,
  expected: 0,
  product: 0,
  quantity: 0,
  unit: 0,
  excerpt: 0,
  wrongMatched: 0,
  humanCorrections: 0,
  durationMs: 0,
  calls: 0,
  costMicros: 0,
};

function format(name: string, result: typeof empty) {
  const of = (hits: number) => `${String(hits)}/${String(result.expected)}`;
  return `${name}: lines ${of(result.lines)}, product ${of(result.product)}, quantity ${of(result.quantity)}, unit ${of(result.unit)}, excerpt ${of(result.excerpt)}, wrong matched ${String(result.wrongMatched)}, human corrections ${String(result.humanCorrections)}, time ${String(result.durationMs)} ms, calls ${String(result.calls)}, cost ${String(result.costMicros)}`;
}

export async function runOrderLinesEval({
  answers,
  readings,
  write,
  writeError,
}: OrderLinesEvalCommand): Promise<number> {
  let report: string[];
  try {
    const sheet = await read(answers, answerSheetSchema, "answers");
    const recorded = await read(readings, readingsSchema, "readings");
    const total = { ...empty };
    report = sheet.documents.map((document) => {
      const reading = recorded.documents.find(
        ({ label: found }) => found === document.label,
      );
      if (!reading) {
        throw new Error(`No recorded reading for ${document.label}.`);
      }
      const { lines } = classifyOrderLines({
        lines: reading.lines,
        products: recorded.catalog,
        searchedCodes: new Set(reading.searchedCodes),
        catalog: recorded.catalog,
        limits: { maxQuantity, maxLines, maxTotalCents },
      });
      const result = {
        ...score(document.lines, lines),
        humanCorrections: reading.humanCorrections,
        durationMs: reading.durationMs,
        calls: reading.calls,
        costMicros: reading.costMicros,
      };
      for (const key of Object.keys(total) as (keyof typeof total)[]) {
        total[key] += result[key];
      }
      // Lines are paired by position: one line more or less shifts every line
      // after it, so the counts of that document are not comparable.
      const misaligned = lines.length !== document.lines.length;
      return `${format(document.label, result)}${misaligned ? " (misaligned)" : ""}`;
    });
    report.push(format("total", total));
  } catch (error) {
    writeError(error instanceof Error ? error.message : "Evaluation failed.");
    return 2;
  }
  for (const line of report) write(line);
  return 0;
}
