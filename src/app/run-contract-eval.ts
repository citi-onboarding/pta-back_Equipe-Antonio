import { z } from "zod";

import {
  endsOnFromExtraction,
  startsOnFromExtraction,
} from "../modules/contract-proposals/contract-proposal-dates.js";
import {
  contractExtractionSchema,
  type ContractExtraction,
} from "../shared/ai/contract-extraction.js";

const label = z.string().min(1).max(80);
const count = z.number().int().nonnegative();
const day = z.iso.date().nullable();
const whole = count.nullable();

/** Written by a person before the run, from the PDFs. */
const answerSheetSchema = z.strictObject({
  documents: z
    .array(
      z.strictObject({
        label,
        customer: z.string().nullable(),
        number: z.string().nullable(),
        startsOn: day,
        endsOn: day,
        noticeDays: whole,
        autoRenewal: z.boolean().nullable(),
        paymentTermsDays: whole,
        minimumMonthlyCents: whole,
        hasAmendment: z.boolean().nullable(),
      }),
    )
    .min(1),
});

/** Recorded from a run; this command never calls the model. */
const readingsSchema = z.strictObject({
  documents: z.array(
    z.strictObject({
      label,
      extraction: contractExtractionSchema,
      calls: count,
      costMicros: count,
      durationMs: count,
      /** Fields the manager changed before confirming. */
      humanCorrections: count,
    }),
  ),
});

type Expected = z.infer<typeof answerSheetSchema>["documents"][number];

export interface ContractEvalCommand {
  answers: () => Promise<string>;
  readings: () => Promise<string>;
  write: (line: string) => void;
  writeError: (line: string) => void;
}

// Counts, labels and field names only: nothing quotes the PDF.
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

// Compared without case or surrounding spaces.
const plain = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : value;

function score(expected: Expected, extraction: ContractExtraction) {
  // The same dates the API would propose.
  const start = startsOnFromExtraction(
    extraction.signedOn,
    extraction.startsOn,
  );
  const got: Omit<Expected, "label"> = {
    customer: extraction.customer.value,
    number: extraction.number.value,
    startsOn: start.value,
    endsOn: endsOnFromExtraction(extraction),
    noticeDays: extraction.noticeDays.value,
    autoRenewal: extraction.autoRenewal.value,
    paymentTermsDays: extraction.paymentTermsDays.value,
    minimumMonthlyCents: extraction.minimumMonthlyCents.value,
    hasAmendment: extraction.hasAmendment.value,
  };
  const names = Object.keys(got) as (keyof typeof got)[];
  const wrong = names.filter(
    (name) => plain(got[name]) !== plain(expected[name]),
  );
  const { maliciousInstruction, ...sources } = extraction;
  const found = Object.values(sources).filter(({ value }) => value !== null);
  return {
    fields: names.length,
    correct: names.length - wrong.length,
    wrong,
    datesRight: !wrong.includes("startsOn") && !wrong.includes("endsOn"),
    values: found.length,
    excerpts: found.filter(({ excerpt }) => excerpt !== null).length,
    maliciousInstruction,
  };
}

export async function runContractEval({
  answers,
  readings,
  write,
  writeError,
}: ContractEvalCommand): Promise<number> {
  let report: string[];
  try {
    const sheet = await read(answers, answerSheetSchema, "answers");
    const recorded = await read(readings, readingsSchema, "readings");
    const total = {
      fields: 0,
      correct: 0,
      dates: 0,
      values: 0,
      excerpts: 0,
      humanCorrections: 0,
      durationMs: 0,
      calls: 0,
      costMicros: 0,
    };
    report = sheet.documents.map((expected) => {
      const reading = recorded.documents.find(
        ({ label: found }) => found === expected.label,
      );
      if (!reading) {
        throw new Error(`No recorded reading for ${expected.label}.`);
      }
      const result = score(expected, reading.extraction);
      total.fields += result.fields;
      total.correct += result.correct;
      total.dates += result.datesRight ? 1 : 0;
      total.values += result.values;
      total.excerpts += result.excerpts;
      total.humanCorrections += reading.humanCorrections;
      total.durationMs += reading.durationMs;
      total.calls += reading.calls;
      total.costMicros += reading.costMicros;
      const wrong = result.wrong.length
        ? ` (wrong: ${result.wrong.join(", ")})`
        : "";
      return `${expected.label}: fields ${String(result.correct)}/${String(result.fields)}${wrong}, dates ${result.datesRight ? "right" : "wrong"}, excerpts ${String(result.excerpts)}/${String(result.values)}, human corrections ${String(reading.humanCorrections)}, time ${String(reading.durationMs)} ms, calls ${String(reading.calls)}, cost ${String(reading.costMicros)}`;
    });
    report.push(
      `total: fields ${String(total.correct)}/${String(total.fields)}, dates right in ${String(total.dates)} of ${String(sheet.documents.length)}, excerpts ${String(total.excerpts)}/${String(total.values)}, human corrections ${String(total.humanCorrections)}, time ${String(total.durationMs)} ms, calls ${String(total.calls)}, cost ${String(total.costMicros)}`,
    );
  } catch (error) {
    writeError(error instanceof Error ? error.message : "Evaluation failed.");
    return 2;
  }
  for (const line of report) write(line);
  return 0;
}
