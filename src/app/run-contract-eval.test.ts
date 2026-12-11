import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { runContractEval } from "./run-contract-eval.js";

const example = (name: string) =>
  readFile(`scripts/contract-eval-${name}.example.json`, "utf8");

async function run(
  answers: string | (() => Promise<string>),
  readings: string | (() => Promise<string>),
) {
  const output: string[] = [];
  const errors: string[] = [];
  const source = (file: string | (() => Promise<string>)) =>
    typeof file === "string" ? () => Promise.resolve(file) : file;
  const code = await runContractEval({
    answers: source(answers),
    readings: source(readings),
    write: (line) => output.push(line),
    writeError: (line) => errors.push(line),
  });
  return { code, output, errors };
}

describe("contract evaluation", () => {
  it("counts fields, dates, excerpts and cost per contract, with no text", async () => {
    const { code, output, errors } = await run(
      await example("answers"),
      await example("readings"),
    );

    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(output).toEqual([
      "contract-a: fields 9/9, dates right, excerpts 9/9, human corrections 0, time 4000 ms, calls 1, cost 12000",
      "contract-b: fields 7/9 (wrong: endsOn, noticeDays), dates wrong, excerpts 8/8, human corrections 2, time 5000 ms, calls 2, cost 24000",
      "total: fields 16/18, dates right in 1 of 2, excerpts 17/17, human corrections 2, time 9000 ms, calls 3, cost 36000",
    ]);
    expect(output.join("\n")).not.toContain("Synthetic clause");
  });

  it.each(["answers", "readings"])(
    "refuses an invalid %s file and prints no report",
    async (broken) => {
      const files = {
        answers: await example("answers"),
        readings: await example("readings"),
      };
      const parsed = JSON.parse(files[broken as keyof typeof files]) as {
        documents: { label?: string }[];
      };
      delete parsed.documents[0]?.label;
      files[broken as keyof typeof files] = JSON.stringify(parsed);

      const { code, output, errors } = await run(files.answers, files.readings);

      expect(code).toBe(2);
      expect(output).toEqual([]);
      expect(errors).toEqual([
        `CONTRACT_EVAL_${broken.toUpperCase()}: the file does not have the expected format.`,
      ]);
    },
  );

  it("names the category and the variable, never the file text (88.4)", async () => {
    const answers = await example("answers");

    const broken = await run(answers, '{"excerpt":"SEGREDO-X');
    const unreadable = await run(answers, () =>
      Promise.reject(new Error("ENOENT C:/SEGREDO-Y/readings.json")),
    );

    expect(broken.code).toBe(2);
    expect(broken.output).toEqual([]);
    expect(broken.errors).toEqual([
      "CONTRACT_EVAL_READINGS: the file is not valid JSON.",
    ]);
    expect(unreadable.code).toBe(2);
    expect(unreadable.errors).toEqual([
      "CONTRACT_EVAL_READINGS: the file could not be read.",
    ]);
    expect(JSON.stringify([broken, unreadable])).not.toMatch(/SEGREDO/);
  });

  it("refuses a contract without a recorded reading", async () => {
    const readings = JSON.parse(await example("readings")) as {
      documents: unknown[];
    };
    readings.documents.pop();

    const { code, errors } = await run(
      await example("answers"),
      JSON.stringify(readings),
    );

    expect(code).toBe(2);
    expect(errors).toEqual(["No recorded reading for contract-b."]);
  });
});
