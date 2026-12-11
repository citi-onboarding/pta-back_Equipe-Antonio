import { describe, expect, it } from "vitest";

import { runOrderLinesEval } from "./run-order-lines-eval.js";

const secret = "Obra Sigilosa";

const catalog = [
  {
    code: "P00001",
    description: "Disjuntor bipolar 20A",
    unit: "UN",
    listPriceCents: 1000,
    active: true,
  },
  {
    code: "P00002",
    description: "Cabo flexivel azul",
    unit: "RL",
    listPriceCents: 2000,
    active: true,
  },
];

const readings = {
  catalog,
  documents: [
    {
      label: "pedido 01",
      calls: 2,
      costMicros: 12_000,
      durationMs: 8_400,
      humanCorrections: 1,
      searchedCodes: ["P00001", "P00002"],
      lines: [
        {
          printedText: `Disjuntor bipolar 20A ${secret}`,
          printedCode: null,
          quantity: 3,
          printedUnit: "un",
          printedUnitPriceCents: null,
          candidateCodes: ["P00001"],
        },
        {
          printedText: "Cabo",
          printedCode: null,
          quantity: 5,
          printedUnit: "m",
          printedUnitPriceCents: null,
          candidateCodes: ["P00002"],
        },
      ],
    },
  ],
};

const answers = {
  documents: [
    {
      label: "pedido 01",
      lines: [
        {
          productCode: "P00001",
          quantity: 3,
          unit: "un",
          excerpt: `Disjuntor bipolar 20A ${secret}`,
        },
        {
          productCode: "P00001",
          quantity: 50,
          unit: "m",
          excerpt: "Cabo flexivel azul",
        },
      ],
    },
  ],
};

async function run(answerSheet: unknown, recorded: unknown) {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runOrderLinesEval({
    answers: () => Promise.resolve(JSON.stringify(answerSheet)),
    readings: () => Promise.resolve(JSON.stringify(recorded)),
    write: (line) => output.push(line),
    writeError: (line) => errors.push(line),
  });
  return { code, report: output.join("\n"), errors: errors.join("\n") };
}

describe("evaluation of recorded order readings", () => {
  it("counts what matched the human answer sheet, without document text", async () => {
    const { code, report } = await run(answers, readings);

    expect(code).toBe(0);
    expect(report).toContain(
      "pedido 01: lines 2/2, product 1/2, quantity 1/2, unit 2/2, excerpt 1/2, wrong matched 0, human corrections 1, time 8400 ms, calls 2, cost 12000",
    );
    expect(report).toContain("total: ");
    expect(report).not.toContain(secret);
    expect(report).not.toContain("Cabo");
  });

  it("counts a matched line the answer sheet does not have as wrong", async () => {
    const sheet = {
      documents: [
        { label: "pedido 01", lines: answers.documents[0]?.lines.slice(1) },
      ],
    };

    const { report } = await run(sheet, {
      catalog,
      documents: [
        {
          ...readings.documents[0],
          lines: [...(readings.documents[0]?.lines ?? [])].reverse(),
        },
      ],
    });

    expect(report).toContain("pedido 01: lines 2/1");
    expect(report).toContain("wrong matched 1,");
  });

  it("flags a document whose line count differs from the answer sheet", async () => {
    const first = readings.documents[0]?.lines[0];
    const { report } = await run(answers, {
      catalog,
      documents: [
        {
          ...readings.documents[0],
          lines: [...(readings.documents[0]?.lines ?? []), first],
        },
      ],
    });
    const [line, total] = report.split("\n");

    expect(line).toMatch(/^pedido 01: lines 3\/2, .* \(misaligned\)$/);
    expect(total).not.toContain("misaligned");
  });

  it("does not flag a document with as many lines as the answer sheet", async () => {
    const { report } = await run(answers, readings);

    expect(report).not.toContain("misaligned");
  });

  it.each([
    [
      "a missing cost",
      answers,
      {
        catalog,
        documents: [{ ...readings.documents[0], costMicros: undefined }],
      },
    ],
    [
      "a missing excerpt",
      {
        documents: [
          {
            label: "pedido 01",
            lines: [{ productCode: null, quantity: null, unit: null }],
          },
        ],
      },
      readings,
    ],
    [
      "a document without a reading",
      {
        documents: [{ ...answers.documents[0], label: "pedido 02" }],
      },
      readings,
    ],
  ])("refuses %s and prints no report", async (_name, sheet, recorded) => {
    const { code, report, errors } = await run(sheet, recorded);

    expect(code).toBe(2);
    expect(report).toBe("");
    expect(errors).not.toBe("");
    expect(errors).not.toContain(secret);
  });
});
