import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import Anthropic from "@anthropic-ai/sdk";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { calculateEstimatedCostMicros } from "../shared/ai/agent-run-recorder.js";
import { resolveModelPrices } from "../shared/ai/model-prices.js";
import {
  checkEvalEnvironment,
  ESTIMATED_FIXED_INPUT_TOKENS,
  estimateDocumentMicros,
  EVAL_COMBINATIONS,
  formatEvalReport,
  formatPlanCheck,
  loadEvalPlan,
  runEvalCommand,
  runTriageEval,
  summarizeEval,
  type EvalPlan,
} from "./run-triage-eval.js";

// Sentinels: none of them may ever reach the printed output.
const key = "sk-ant-SYNTHETIC-KEY-SENTINEL";
const fileSentinel = "ARQUIVO-SENTINELA";
const companySentinel = "EMPRESA-SENTINELA Ltda";
const reasonSentinel = "MOTIVO-SENTINELA";
// Valid check digits, the widely used example, not a real company.
const cnpj = "11222333000181";
const otherCnpj = "11444777000161";

const customers = [
  { code: "EVAL01", companyName: companySentinel, cnpj },
  { code: "EVAL02", companyName: "Outra Empresa Ltda", cnpj: otherCnpj },
];

async function syntheticPdf(lines: string[], pages = 1): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = pdf.addPage();
    lines.forEach((line, row) => {
      page.drawText(line, { x: 50, y: 780 - row * 22, size: 12, font });
    });
  }
  return Buffer.from(await pdf.save());
}

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "triage-eval-"));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

interface AnswerEntry {
  label: string;
  file: string;
  expectedType: string;
  expectedCustomerCode: string | null;
}

async function writeCase(
  documents: (AnswerEntry & { content?: Buffer })[],
  extra: Record<string, unknown> = {},
): Promise<string> {
  for (const document of documents) {
    await writeFile(
      path.join(folder, document.file),
      document.content ?? (await syntheticPdf(["Documento sintético"])),
    );
  }
  const answersPath = path.join(folder, "answers.json");
  await writeFile(
    answersPath,
    JSON.stringify({
      customers,
      documents: documents.map((document) => ({
        label: document.label,
        file: document.file,
        expectedType: document.expectedType,
        expectedCustomerCode: document.expectedCustomerCode,
      })),
      ...extra,
    }),
  );
  return answersPath;
}

const orderEntry: AnswerEntry = {
  label: "pedido 01",
  // 30.5: the 18 PDFs are copied to one flat folder; the file is a bare name.
  file: `${fileSentinel} 1.pdf`,
  expectedType: "order",
  expectedCustomerCode: "EVAL01",
};

const contractEntry: AnswerEntry = {
  label: "contrato 01",
  file: `${fileSentinel} 2.pdf`,
  expectedType: "contract",
  expectedCustomerCode: "EVAL02",
};

async function planOf(
  documents: (AnswerEntry & { content?: Buffer })[],
): Promise<EvalPlan> {
  const answersPath = await writeCase(documents);
  const loaded = await loadEvalPlan({ folder, answersPath });
  if (!loaded.ok) throw new Error(loaded.message);
  return loaded.plan;
}

// Recorded responses of the model, in the shape the SDK returns.
function answer(overrides: Record<string, unknown> = {}) {
  return {
    kind: "classified",
    documentType: "order",
    reason: reasonSentinel,
    customerCnpj: cnpj,
    customerSearch: null,
    maliciousInstruction: false,
    ...overrides,
  };
}

function finalTurn(
  value: unknown,
  usage: Record<string, number> = { input_tokens: 2_000, output_tokens: 400 },
) {
  return {
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    usage,
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

function toolTurn(name = "findCustomerByCnpj", input: unknown = { cnpj }) {
  return {
    model: "claude-opus-5-5",
    stop_reason: "tool_use",
    usage: {
      input_tokens: 3_000,
      output_tokens: 500,
      cache_creation_input_tokens: 2_500,
      cache_read_input_tokens: 0,
    },
    content: [
      { type: "thinking", thinking: "THINKING-SENTINEL", signature: "sig" },
      { type: "tool_use", id: "t1", name, input },
    ],
  };
}

function clientAnswering(...answers: unknown[]) {
  const create = vi.fn();
  for (const next of answers) {
    if (next instanceof Error) create.mockRejectedValueOnce(next);
    else create.mockResolvedValueOnce(next);
  }
  return { messages: { create } };
}

const opusLow = [{ model: "claude-opus-5-5", effort: "low" }] as const;

function priced(model: string, usage: Record<string, number>) {
  const prices = resolveModelPrices(model, {
    inputPerMtokMicros: undefined,
    outputPerMtokMicros: undefined,
    cacheWritePerMtokMicros: undefined,
    cacheReadPerMtokMicros: undefined,
  });
  if (!prices) throw new Error("The model is not in the price table.");
  return calculateEstimatedCostMicros(
    {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
      cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    },
    prices,
  );
}

const baseRun = {
  timeoutMs: 120_000,
  spendLimitMicros: 10_000_000,
};

const modeList =
  "--check (files only, no call), --estimate (cost estimate, no call, no answers file) or --run (paid calls to the model)";

describe("checkEvalEnvironment", () => {
  const paths = {
    TRIAGE_EVAL_DIR: "/data/pdfs",
    TRIAGE_EVAL_ANSWERS: "/data/answers.json",
  };
  // What a paid run needs besides the paths.
  const paid = {
    ...paths,
    ANTHROPIC_API_KEY: key,
    TRIAGE_EVAL_SPEND_LIMIT_MICROS: "1000000",
    TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED: "yes",
  };

  it("checks the folder and the answers without a key in --check mode", () => {
    expect(checkEvalEnvironment(paths, ["--check"])).toEqual({
      ok: true,
      mode: "check",
      folder: "/data/pdfs",
      answersPath: "/data/answers.json",
    });
  });

  // 30.1: the US$ 10 default is gone; the limit is required and at most US$ 3.
  // 30.4: by default only the production combination, Opus low.
  it("runs only Opus low by default, with a key and the given limit", () => {
    expect(checkEvalEnvironment(paid, ["--run"])).toEqual({
      ok: true,
      mode: "run",
      folder: "/data/pdfs",
      answersPath: "/data/answers.json",
      apiKey: key,
      spendLimitMicros: 1_000_000,
      combinations: [{ model: "claude-opus-5-5", effort: "low" }],
      pricing: {
        model: "claude-opus-5-5",
        overrides: {
          inputPerMtokMicros: undefined,
          outputPerMtokMicros: undefined,
          cacheWritePerMtokMicros: undefined,
          cacheReadPerMtokMicros: undefined,
        },
      },
    });
  });

  // LGPD: real PDFs go to Anthropic only after the authorization (ADR-0010).
  it.each([[undefined], [""], ["no"], ["true"]])(
    "refuses a paid run with TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED=%j",
    (value) => {
      expect(
        checkEvalEnvironment(
          { ...paid, TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED: value },
          ["--run"],
        ),
      ).toEqual({
        ok: false,
        message:
          "Refusing to run: set TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED=yes only after DistriLux and Antonio authorized sending the real PDFs to Anthropic (ADR-0010).",
      });
    },
  );

  it("refuses a paid run with ANTHROPIC_BASE_URL set", () => {
    expect(
      checkEvalEnvironment(
        { ...paid, ANTHROPIC_BASE_URL: "https://proxy.example" },
        ["--run"],
      ),
    ).toEqual({
      ok: false,
      message:
        "Refusing to run: ANTHROPIC_BASE_URL is set; remove it from this window, the evaluation calls Anthropic directly.",
    });
  });

  it("checks and estimates without the authorization", () => {
    expect(checkEvalEnvironment(paths, ["--check"])).toMatchObject({
      ok: true,
    });
    expect(
      checkEvalEnvironment({ TRIAGE_EVAL_DIR: "/data/pdfs" }, ["--estimate"]),
    ).toMatchObject({ ok: true });
  });

  // 30.7: the same four prices and AI_MODEL as the API and the smoke.
  it("reads AI_MODEL and the four AI_PRICE_* as the smoke does", () => {
    expect(
      checkEvalEnvironment(
        {
          ...paid,
          AI_MODEL: "claude-sonnet-5-5",
          AI_PRICE_OUTPUT_PER_MTOK_MICROS: "11000000",
          AI_PRICE_INPUT_PER_MTOK_MICROS: "",
        },
        ["--run"],
      ),
    ).toMatchObject({
      ok: true,
      pricing: {
        model: "claude-sonnet-5-5",
        overrides: {
          inputPerMtokMicros: undefined,
          outputPerMtokMicros: 11_000_000,
        },
      },
    });
  });

  it("refuses a price that is not a positive integer", () => {
    expect(
      checkEvalEnvironment(
        { ...paid, AI_PRICE_CACHE_READ_PER_MTOK_MICROS: "0.5" },
        ["--run"],
      ),
    ).toEqual({
      ok: false,
      message:
        "Refusing to run: AI_PRICE_CACHE_READ_PER_MTOK_MICROS must be a positive integer.",
    });
  });

  it("runs the four combinations with TRIAGE_EVAL_ONLY=all", () => {
    expect(
      checkEvalEnvironment({ ...paid, TRIAGE_EVAL_ONLY: "all" }, ["--run"]),
    ).toMatchObject({ ok: true, combinations: EVAL_COMBINATIONS });
  });

  it("refuses a combination written twice", () => {
    expect(
      checkEvalEnvironment(
        {
          ...paid,
          TRIAGE_EVAL_ONLY: "claude-opus-5-5:low,claude-opus-5-5:low",
        },
        ["--run"],
      ),
    ).toEqual({
      ok: false,
      message: "Refusing to run: TRIAGE_EVAL_ONLY repeats a combination.",
    });
  });

  it.each([[undefined], [""], ["3000001"], ["10000000"]])(
    "refuses a paid run with the spending limit %j",
    (value) => {
      expect(
        checkEvalEnvironment(
          { ...paid, TRIAGE_EVAL_SPEND_LIMIT_MICROS: value },
          ["--run"],
        ),
      ).toEqual({
        ok: false,
        message:
          "Refusing to run: TRIAGE_EVAL_SPEND_LIMIT_MICROS is required (at most 3000000, US$ 3).",
      });
    },
  );

  it("refuses a limit that is not a safe integer", () => {
    expect(
      checkEvalEnvironment(
        { ...paid, TRIAGE_EVAL_SPEND_LIMIT_MICROS: "9".repeat(20) },
        ["--run"],
      ),
    ).toMatchObject({ ok: false });
  });

  it("orders the combinations so that the same model is not run twice in a row", () => {
    expect(EVAL_COMBINATIONS).toEqual([
      { model: "claude-opus-5-5", effort: "low" },
      { model: "claude-sonnet-5-5", effort: "low" },
      { model: "claude-opus-5-5", effort: "medium" },
      { model: "claude-sonnet-5-5", effort: "medium" },
    ]);
  });

  it("runs only some combinations, always in the order of EVAL_COMBINATIONS", () => {
    expect(
      checkEvalEnvironment(
        {
          ...paid,
          TRIAGE_EVAL_ONLY: "claude-sonnet-5-5:medium, claude-opus-5-5:low",
        },
        ["--run"],
      ),
    ).toMatchObject({
      ok: true,
      combinations: [
        { model: "claude-opus-5-5", effort: "low" },
        { model: "claude-sonnet-5-5", effort: "medium" },
      ],
    });
  });

  it("refuses a combination outside the four", () => {
    expect(
      checkEvalEnvironment(
        {
          ...paid,
          TRIAGE_EVAL_ONLY: "claude-opus-5-5:high",
        },
        ["--run"],
      ),
    ).toEqual({
      ok: false,
      message:
        "Refusing to run: TRIAGE_EVAL_ONLY accepts claude-opus-5-5 or claude-sonnet-5-5 with low or medium.",
    });
  });

  it("reads a spending limit in micro-dollars", () => {
    expect(
      checkEvalEnvironment(
        {
          ...paid,
          TRIAGE_EVAL_SPEND_LIMIT_MICROS: "3000000",
        },
        ["--run"],
      ),
    ).toMatchObject({ ok: true, spendLimitMicros: 3_000_000 });
  });

  it.each([["0"], ["-1"], ["1.5"], ["abc"]])(
    "refuses the spending limit %s",
    (value) => {
      expect(
        checkEvalEnvironment(
          {
            ...paid,
            TRIAGE_EVAL_SPEND_LIMIT_MICROS: value,
          },
          ["--run"],
        ),
      ).toEqual({
        ok: false,
        message:
          "Refusing to run: TRIAGE_EVAL_SPEND_LIMIT_MICROS must be a positive integer.",
      });
    },
  );

  it("refuses to run without a key and never names one", () => {
    const checked = checkEvalEnvironment({ ...paid, ANTHROPIC_API_KEY: " " }, [
      "--run",
    ]);
    expect(checked).toEqual({
      ok: false,
      message:
        "Refusing to run: set ANTHROPIC_API_KEY in this terminal window only (no .env file).",
    });
  });

  it.each([["TRIAGE_EVAL_DIR"], ["TRIAGE_EVAL_ANSWERS"]])(
    "refuses to start without %s",
    (variable) => {
      const environment: Record<string, string | undefined> = {
        ...paid,
      };
      environment[variable] = undefined;
      expect(checkEvalEnvironment(environment, ["--run"])).toEqual({
        ok: false,
        message: `Refusing to run: set ${variable}.`,
      });
    },
  );

  // 30.0: a paid run needs --run; anything else is refused (exit code 2).
  it.each([
    ["no mode", []],
    ["a misspelled mode", ["--chek"]],
    ["two modes", ["--check", "--run"]],
    ["an unknown argument", ["--run", "--fast"]],
  ])("refuses %s, before reading TRIAGE_EVAL_DIR", (_case, args) => {
    expect(checkEvalEnvironment({ ANTHROPIC_API_KEY: key }, args)).toEqual({
      ok: false,
      message: `Refusing to run: choose exactly one mode: ${modeList}.`,
    });
  });

  it("estimates with the folder only, without reading the key or the answers", () => {
    expect(
      checkEvalEnvironment(
        { TRIAGE_EVAL_DIR: "/data/pdfs", ANTHROPIC_API_KEY: key },
        ["--estimate"],
      ),
    ).toEqual({
      ok: true,
      mode: "estimate",
      folder: "/data/pdfs",
      pricing: {
        model: "claude-opus-5-5",
        overrides: {
          inputPerMtokMicros: undefined,
          outputPerMtokMicros: undefined,
          cacheWritePerMtokMicros: undefined,
          cacheReadPerMtokMicros: undefined,
        },
      },
    });
  });

  it("ignores a lone -- passed by pnpm", () => {
    expect(checkEvalEnvironment(paths, ["--", "--check"])).toMatchObject({
      ok: true,
      mode: "check",
    });
  });

  it("refuses to run in production", () => {
    expect(
      checkEvalEnvironment({ ...paid, NODE_ENV: "production" }, ["--run"]),
    ).toEqual({
      ok: false,
      message: "Refusing to run: NODE_ENV is production.",
    });
  });
});

describe("loadEvalPlan", () => {
  it("reads every listed PDF with its expected type and customer", async () => {
    const plan = await planOf([contractEntry, orderEntry]);

    // Orders first, then contracts, each by its number.
    expect(plan.documents.map((document) => document.label)).toEqual([
      "pedido 01",
      "contrato 01",
    ]);
    expect(plan.documents[0]).toMatchObject({
      expectedType: "order",
      expectedCustomer: customers[0],
      pageCount: 1,
      upload: "accepted",
    });
    expect(plan.documents[1]?.expectedCustomer).toEqual(customers[1]);
    expect(plan.customers).toEqual(customers);
  });

  it("accepts a document with no expected customer", async () => {
    const plan = await planOf([{ ...orderEntry, expectedCustomerCode: null }]);
    expect(plan.documents[0]?.expectedCustomer).toBeNull();
  });

  it("applies the upload rules of the route before any call", async () => {
    const answersPath = await writeCase([
      { ...orderEntry, content: Buffer.from("not a pdf at all") },
      {
        ...contractEntry,
        content: await syntheticPdf(["Página"], 31),
      },
      {
        label: "pedido 02",
        file: "broken.pdf",
        expectedType: "order",
        expectedCustomerCode: "EVAL01",
        content: Buffer.from("%PDF-1.7 broken body"),
      },
    ]);

    const loaded = await loadEvalPlan({ folder, answersPath });

    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(
      loaded.plan.documents.map(({ label, upload, pageCount }) => ({
        label,
        upload,
        pageCount,
      })),
    ).toEqual([
      { label: "pedido 01", upload: "not_pdf", pageCount: null },
      { label: "pedido 02", upload: "unreadable", pageCount: null },
      { label: "contrato 01", upload: "too_many_pages", pageCount: 31 },
    ]);
  });

  it("refuses a PDF in the folder that the answers file does not list, without naming it", async () => {
    const answersPath = await writeCase([orderEntry]);
    // A PDF in a subfolder counts too.
    await mkdir(path.join(folder, "sub"));
    await writeFile(
      path.join(folder, "sub", `${fileSentinel} solto.pdf`),
      await syntheticPdf(["x"]),
    );

    const loaded = await loadEvalPlan({ folder, answersPath });

    expect(loaded).toEqual({
      ok: false,
      message:
        "The answers file does not list 1 PDF of the folder: every PDF must have an answer.",
    });
  });

  it.each([
    [
      "a label that does not match its type",
      { ...orderEntry, label: "contrato 01" },
      "Answers file: document 1 has a label that does not match its expected type.",
    ],
    [
      "a malformed label",
      { ...orderEntry, label: "pedido 1" },
      'Answers file: invalid (documents.0.label: use "pedido 01" or "contrato 01").',
    ],
    [
      "an unknown customer code",
      { ...orderEntry, expectedCustomerCode: "NOPE" },
      "Answers file: document 1 expects a customer that is not in the customer list.",
    ],
    [
      "a file outside the folder",
      { ...orderEntry, file: "../outside.pdf" },
      "Answers file: document 1 points outside TRIAGE_EVAL_DIR.",
    ],
    [
      "a missing file",
      { ...orderEntry, file: "missing.pdf" },
      "Answers file: document 1 points to a file that does not exist.",
    ],
  ])("refuses %s", async (_case, entry, message) => {
    // The bad entry is written as is; only a real file gets content.
    const answersPath = path.join(folder, "answers.json");
    await writeFile(
      answersPath,
      JSON.stringify({ customers, documents: [entry] }),
    );
    if (!entry.file.includes("missing") && !entry.file.startsWith("..")) {
      await writeFile(path.join(folder, entry.file), await syntheticPdf(["x"]));
    }

    expect(await loadEvalPlan({ folder, answersPath })).toEqual({
      ok: false,
      message,
    });
  });

  it("refuses two documents with the same label or the same file", async () => {
    const answersPath = await writeCase([orderEntry]);
    await writeFile(
      answersPath,
      JSON.stringify({ customers, documents: [orderEntry, orderEntry] }),
    );

    expect(await loadEvalPlan({ folder, answersPath })).toEqual({
      ok: false,
      message: "Answers file: document 2 repeats a label or a file.",
    });
  });

  it("refuses a customer whose CNPJ does not have 14 digits", async () => {
    const answersPath = await writeCase([orderEntry]);
    await writeFile(
      answersPath,
      JSON.stringify({
        customers: [{ ...customers[0], cnpj: "123" }],
        documents: [orderEntry],
      }),
    );

    expect(await loadEvalPlan({ folder, answersPath })).toEqual({
      ok: false,
      message:
        "Answers file: invalid (customers.0.cnpj: a CNPJ has 14 digits).",
    });
  });

  it("refuses an answers file that is not JSON, without quoting it", async () => {
    const answersPath = path.join(folder, "answers.json");
    await writeFile(answersPath, `{ "${companySentinel}" `);

    expect(await loadEvalPlan({ folder, answersPath })).toEqual({
      ok: false,
      message: "Answers file: it is not valid JSON.",
    });
  });
});

describe("runTriageEval", () => {
  it("runs the real triage and records what the reviewer asked for", async () => {
    const plan = await planOf([orderEntry]);
    const lastUsage = {
      input_tokens: 1_000,
      output_tokens: 300,
      cache_read_input_tokens: 2_500,
    };
    const client = clientAnswering(toolTurn(), finalTurn(answer(), lastUsage));
    const ticks = [0, 12_300];

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: opusLow,
      now: () => ticks.shift() ?? 12_300,
    });

    const expectedCost =
      priced("claude-opus-5-5", toolTurn().usage) +
      priced("claude-opus-5-5", lastUsage);
    expect(report.runs).toEqual([
      {
        label: "pedido 01",
        model: "claude-opus-5-5",
        effort: "low",
        expectedType: "order",
        returned: "order",
        typeCorrect: true,
        cnpj: "ok",
        customer: "ok",
        toolUsed: true,
        calls: 2,
        inputTokens: 4_000,
        outputTokens: 800,
        cacheWriteTokens: 2_500,
        cacheReadTokens: 2_500,
        costMicros: expectedCost,
        durationMs: 12_300,
        failure: null,
        cacheFromEarlierRun: false,
        httpStatus: null,
        providerRequestId: null,
        priceMismatch: false,
      },
    ]);
    expect(report.spentMicros).toBe(expectedCost);
    expect(report.stoppedByBudget).toBe(false);
  });

  it("sends the same request as the route: model, effort and no SDK retry", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(toolTurn(), finalTurn(answer()));

    await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: [{ model: "claude-sonnet-5-5", effort: "medium" }],
    });

    const [params, options] = client.messages.create.mock.calls[0] ?? [];
    expect(params).toMatchObject({
      model: "claude-sonnet-5-5",
      output_config: { effort: "medium" },
    });
    expect(options).toEqual({ timeout: 120_000, maxRetries: 0 });
  });

  it("counts a skipped lookup: the service then offers the customer instead of choosing it", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(finalTurn(answer()));

    const [run] = (
      await runTriageEval({ ...baseRun, plan, client, combinations: opusLow })
    ).runs;

    expect(run).toMatchObject({
      returned: "order",
      typeCorrect: true,
      cnpj: "ok",
      customer: "options",
      toolUsed: false,
      calls: 1,
    });
  });

  it("marks a wrong type and a wrong customer", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(
      toolTurn("findCustomerByCnpj", { cnpj: otherCnpj }),
      finalTurn(answer({ documentType: "contract", customerCnpj: otherCnpj })),
    );

    const [run] = (
      await runTriageEval({ ...baseRun, plan, client, combinations: opusLow })
    ).runs;

    expect(run).toMatchObject({
      returned: "contract",
      typeCorrect: false,
      cnpj: "wrong",
      customer: "wrong",
      toolUsed: true,
    });
  });

  it("marks a missing CNPJ and no customer", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(finalTurn(answer({ customerCnpj: null })));

    const [run] = (
      await runTriageEval({ ...baseRun, plan, client, combinations: opusLow })
    ).runs;

    expect(run).toMatchObject({ cnpj: "missing", customer: "missing" });
  });

  it("scores a document with no expected customer by the absence of a chosen one", async () => {
    const plan = await planOf([{ ...orderEntry, expectedCustomerCode: null }]);
    const client = clientAnswering(finalTurn(answer({ customerCnpj: null })));

    const [run] = (
      await runTriageEval({ ...baseRun, plan, client, combinations: opusLow })
    ).runs;

    expect(run).toMatchObject({ cnpj: "n/a", customer: "ok" });
  });

  // A run with no expected customer counts as right only when the model
  // returned a type: a failure or an unreadable file is not a right answer.
  it("does not count a failed or unreadable run as the right customer", async () => {
    const answersPath = await writeCase([
      { ...orderEntry, expectedCustomerCode: null },
      {
        ...contractEntry,
        expectedCustomerCode: null,
        content: Buffer.from("%PDF-1.7 broken body"),
      },
    ]);
    const loaded = await loadEvalPlan({ folder, answersPath });
    if (!loaded.ok) throw new Error(loaded.message);
    const broken = {
      ...finalTurn(answer()),
      content: [{ type: "text", text: "not json" }],
    };

    const report = await runTriageEval({
      ...baseRun,
      plan: loaded.plan,
      client: clientAnswering(broken, broken),
      combinations: opusLow,
    });

    expect(
      report.runs.map(({ returned, customer }) => ({ returned, customer })),
    ).toEqual([
      { returned: "failed", customer: "missing" },
      { returned: "unreadable", customer: "missing" },
    ]);
    expect(summarizeEval(report)[0]?.customerCorrect).toBe(0);
  });

  it("records a provider failure as its category only", async () => {
    const plan = await planOf([orderEntry]);
    const refused = new Anthropic.RateLimitError(
      429,
      { error: { message: "PROVIDER-MESSAGE-SENTINEL" } },
      "PROVIDER-MESSAGE-SENTINEL",
      new Headers({ "request-id": "req_synthetic_9" }),
    );

    const [run] = (
      await runTriageEval({
        ...baseRun,
        plan,
        client: clientAnswering(refused),
        combinations: opusLow,
      })
    ).runs;

    expect(run).toMatchObject({
      returned: "failed",
      typeCorrect: false,
      cnpj: "missing",
      customer: "missing",
      calls: 0,
      failure: "rate_limited",
      // 30.7: what is needed to find the call in the Console.
      httpStatus: 429,
      providerRequestId: "req_synthetic_9",
    });
  });

  it("starts each analysis without the request ID of the previous one", async () => {
    const plan = await planOf([orderEntry, contractEntry]);
    const refused = new Anthropic.RateLimitError(
      429,
      { error: { message: "x" } },
      "x",
      new Headers({ "request-id": "req_synthetic_9" }),
    );

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client: clientAnswering(refused, finalTurn(answer())),
      combinations: opusLow,
    });

    expect(report.runs[1]).toMatchObject({
      returned: "order",
      httpStatus: null,
      providerRequestId: null,
    });
  });

  it("records when another model answered (AI_MODEL_PRICE_MISMATCH)", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering({
      ...finalTurn(answer()),
      model: "claude-sonnet-5-5",
    });

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: opusLow,
    });

    expect(report.runs[0]?.priceMismatch).toBe(true);
    expect(formatEvalReport(report).join("\n")).toContain(
      "1 run(s) were answered by another model (AI_MODEL_PRICE_MISMATCH)",
    );
  });

  it("applies the AI_PRICE_* of the environment to the AI_MODEL combination only", async () => {
    const plan = await planOf([orderEntry]);
    const create = vi.fn();
    create.mockImplementation((params: { model: string }) =>
      Promise.resolve({ ...finalTurn(answer()), model: params.model }),
    );
    const overrides = {
      inputPerMtokMicros: undefined,
      outputPerMtokMicros: 40_000_000,
      cacheWritePerMtokMicros: undefined,
      cacheReadPerMtokMicros: undefined,
    };

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client: { messages: { create } },
      combinations: [
        { model: "claude-opus-5-5", effort: "low" },
        { model: "claude-sonnet-5-5", effort: "low" },
      ],
      pricing: { model: "claude-opus-5-5", overrides },
    });

    // Opus: 2,000 in x 4 + 400 out x 40 (the override); Sonnet: its table.
    expect(report.runs.map((run) => run.costMicros)).toEqual([
      24_000,
      priced("claude-sonnet-5-5", { input_tokens: 2_000, output_tokens: 400 }),
    ]);
    expect(report.reserves.map((reserve) => reserve.reserveMicros)).toEqual([
      8_000 + 640_000 + 15_000,
      4_000 + 160_000 + 7_500,
    ]);
  });

  it("retries an invalid output once, as the governance does, and then fails", async () => {
    const plan = await planOf([orderEntry]);
    const broken = {
      ...finalTurn(answer()),
      content: [{ type: "text", text: "not json" }],
    };
    const client = clientAnswering(broken, broken);

    const [run] = (
      await runTriageEval({ ...baseRun, plan, client, combinations: opusLow })
    ).runs;

    expect(client.messages.create).toHaveBeenCalledTimes(2);
    expect(run).toMatchObject({
      returned: "failed",
      calls: 2,
      failure: "invalid_output",
    });
  });

  it("does not call the model for a file the route would not send", async () => {
    const answersPath = await writeCase([
      { ...orderEntry, content: Buffer.from("%PDF-1.7 broken body") },
    ]);
    const loaded = await loadEvalPlan({ folder, answersPath });
    if (!loaded.ok) throw new Error(loaded.message);
    const client = clientAnswering();

    const [run] = (
      await runTriageEval({
        ...baseRun,
        plan: loaded.plan,
        client,
        combinations: opusLow,
      })
    ).runs;

    expect(client.messages.create).not.toHaveBeenCalled();
    expect(run).toMatchObject({
      returned: "unreadable",
      typeCorrect: false,
      calls: 0,
      costMicros: 0,
    });
  });

  it("stops calling the model once the spending limit leaves no room for a run", async () => {
    const plan = await planOf([orderEntry, contractEntry]);
    const client = clientAnswering(
      finalTurn(answer(), { input_tokens: 400_000, output_tokens: 10_000 }),
    );

    // 30.3: the reserve is now one maximum answer for the largest PDF (US$
    // 0.343 for Opus and one page). The first run costs US$ 1.80, so a US$ 2
    // limit leaves no room for the second one.
    const report = await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: opusLow,
      spendLimitMicros: 2_000_000,
    });

    expect(client.messages.create).toHaveBeenCalledTimes(1);
    expect(report.runs[1]).toMatchObject({
      label: "contrato 01",
      returned: "not_run",
      failure: "spend_limit",
      calls: 0,
    });
    expect(report.stoppedByBudget).toBe(true);
  });

  it("reserves one maximum answer per analysis, so a US$ 1 limit runs several", async () => {
    const entries = [1, 2, 3, 4, 5].map((number) => ({
      ...orderEntry,
      label: `pedido 0${String(number)}`,
      file: `${fileSentinel} ${String(number)}.pdf`,
    }));
    const plan = await planOf(entries);
    const create = vi.fn();
    // US$ 0.20 per analysis with the Opus prices.
    create.mockImplementation(() =>
      Promise.resolve(
        finalTurn(answer(), { input_tokens: 25_000, output_tokens: 5_000 }),
      ),
    );

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client: { messages: { create } },
      combinations: opusLow,
      spendLimitMicros: 1_000_000,
    });

    // 0.80 spent + 0.343 reserved is above US$ 1: the fifth one is not opened.
    expect(create).toHaveBeenCalledTimes(4);
    expect(report.runs.map((run) => run.returned)).toEqual([
      "order",
      "order",
      "order",
      "order",
      "not_run",
    ]);
    expect(report.reserves).toEqual([
      { model: "claude-opus-5-5", effort: "low", reserveMicros: 343_000 },
    ]);
    expect(report.stoppedAt).toEqual(["claude-opus-5-5:low"]);
  });

  it("computes the reserve from the largest PDF of the plan and the model", async () => {
    const plan = await planOf([
      orderEntry,
      { ...contractEntry, content: await syntheticPdf(["Contrato"], 3) },
    ]);
    const create = vi.fn();
    create.mockImplementation((params: { model: string }) =>
      Promise.resolve({ ...finalTurn(answer()), model: params.model }),
    );

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client: { messages: { create } },
      combinations: [
        { model: "claude-opus-5-5", effort: "low" },
        { model: "claude-sonnet-5-5", effort: "low" },
      ],
    });

    // 2,000 fixed input tokens, 16,000 output tokens, 3 pages x 3,000 tokens
    // written to the cache.
    expect(report.reserves).toEqual([
      { model: "claude-opus-5-5", effort: "low", reserveMicros: 373_000 },
      { model: "claude-sonnet-5-5", effort: "low", reserveMicros: 186_500 },
    ]);
  });

  it("lets a medium analysis whose first call costs US$ 0.30 finish with the tool", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(
      {
        ...toolTurn(),
        usage: { input_tokens: 25_000, output_tokens: 10_000 },
      },
      finalTurn(answer()),
    );

    const [run] = (
      await runTriageEval({
        ...baseRun,
        plan,
        client,
        combinations: [{ model: "claude-opus-5-5", effort: "medium" }],
        spendLimitMicros: 1_000_000,
      })
    ).runs;

    expect(client.messages.create).toHaveBeenCalledTimes(2);
    expect(run).toMatchObject({
      returned: "order",
      toolUsed: true,
      failure: null,
    });
  });

  it("flags a run whose first call read a cache written by an earlier run", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(
      finalTurn(answer(), {
        input_tokens: 500,
        output_tokens: 300,
        cache_read_input_tokens: 2_500,
      }),
    );

    const [run] = (
      await runTriageEval({ ...baseRun, plan, client, combinations: opusLow })
    ).runs;

    expect(run?.cacheFromEarlierRun).toBe(true);
  });

  it("runs every document in every combination, combination by combination", async () => {
    const plan = await planOf([orderEntry, contractEntry]);
    const create = vi.fn();
    create.mockImplementation((params: { model: string }) =>
      Promise.resolve({ ...finalTurn(answer()), model: params.model }),
    );

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client: { messages: { create } },
      combinations: EVAL_COMBINATIONS,
    });

    expect(
      report.runs.map((run) => `${run.model}:${run.effort}:${run.label}`),
    ).toEqual([
      "claude-opus-5-5:low:pedido 01",
      "claude-opus-5-5:low:contrato 01",
      "claude-sonnet-5-5:low:pedido 01",
      "claude-sonnet-5-5:low:contrato 01",
      "claude-opus-5-5:medium:pedido 01",
      "claude-opus-5-5:medium:contrato 01",
      "claude-sonnet-5-5:medium:pedido 01",
      "claude-sonnet-5-5:medium:contrato 01",
    ]);
  });
});

describe("summarizeEval", () => {
  it("totals each combination over the documents it ran", async () => {
    const plan = await planOf([orderEntry, contractEntry]);
    const client = clientAnswering(
      toolTurn(),
      finalTurn(answer()),
      finalTurn(answer({ documentType: "contract", customerCnpj: otherCnpj })),
    );
    const ticks = [0, 10_000, 10_000, 14_000];

    const report = await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: opusLow,
      now: () => ticks.shift() ?? 14_000,
    });
    const [summary] = summarizeEval(report);

    expect(summary).toEqual({
      model: "claude-opus-5-5",
      effort: "low",
      documents: 2,
      ran: 2,
      typeCorrect: 2,
      cnpjCorrect: 2,
      cnpjScored: 2,
      customerCorrect: 1,
      toolSkipped: 1,
      failures: 0,
      notRun: 0,
      averageCostMicros: Math.round(report.spentMicros / 2),
      averageDurationMs: 7_000,
      totalCostMicros: report.spentMicros,
      cacheFromEarlierRun: 0,
    });
  });
});

describe("formatPlanCheck", () => {
  it("prints counts, pages and sizes only", async () => {
    const plan = await planOf([orderEntry, contractEntry]);

    const text = formatPlanCheck(plan).join("\n");

    expect(text).toContain("documents=2 orders=1 contracts=1 customers=2");
    expect(text).toMatch(/pedido 01: pages=1 size=\d+ KB upload=accepted/);
    expect(text).not.toContain(fileSentinel);
    expect(text).not.toContain(companySentinel);
    expect(text).not.toContain(cnpj);
    expect(text).not.toContain("EVAL01");
  });
});

describe("formatEvalReport", () => {
  it("prints the per-document and per-combination tables without personal data", async () => {
    const plan = await planOf([orderEntry]);
    const client = clientAnswering(toolTurn(), finalTurn(answer()));
    const report = await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: opusLow,
    });

    const text = formatEvalReport(report).join("\n");

    expect(text).toContain(
      "| pedido 01 | claude-opus-5-5 | low | order | order | ok | ok | yes |",
    );
    expect(text).toContain(
      "| claude-opus-5-5 | low | 1/1 | 1/1 | 1/1 | 1/1 | 0 | 0 |",
    );
    for (const secret of [
      key,
      fileSentinel,
      companySentinel,
      reasonSentinel,
      cnpj,
      "11.222.333",
      "EVAL01",
      "THINKING-SENTINEL",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("says when the limit stopped the evaluation and when a cache crossed runs", async () => {
    const plan = await planOf([orderEntry, contractEntry]);
    const client = clientAnswering(
      finalTurn(answer(), {
        input_tokens: 400_000,
        output_tokens: 10_000,
        cache_read_input_tokens: 100,
      }),
    );
    const report = await runTriageEval({
      ...baseRun,
      plan,
      client,
      combinations: opusLow,
      spendLimitMicros: 2_000_000,
    });

    const text = formatEvalReport(report).join("\n");

    expect(text).toContain(
      "Stopped by the spending limit in claude-opus-5-5:low: 1 run(s) were not made.",
    );
    // 30.5: the evaluation spends outside agent_runs.
    expect(text).toContain(
      `Spent outside the application counter: at least US$ ${(report.spentMicros / 1_000_000).toFixed(4)}. Subtract it from the remaining credit.`,
    );
    expect(text).toContain(
      "Limit per analysis (the reserve, one maximum answer for the largest PDF): claude-opus-5-5:low US$ 0.3430. Production reserves US$ 1.0000",
    );
    expect(text).toContain(
      "1 run(s) read on their first call a cache written by an earlier run",
    );
  });
});

describe("runEvalCommand", () => {
  async function command(
    environment: Record<string, string | undefined>,
    args: string[],
  ) {
    const createClient = vi.fn(() => clientAnswering());
    const out: string[] = [];
    const errors: string[] = [];
    const exitCode = await runEvalCommand({
      environment,
      args,
      createClient,
      write: (line) => out.push(line),
      writeError: (line) => errors.push(line),
      timeoutMs: 120_000,
    });
    return { exitCode, createClient, out, errors };
  }

  const paidEnvironment = () => ({
    TRIAGE_EVAL_DIR: folder,
    ANTHROPIC_API_KEY: key,
    TRIAGE_EVAL_SPEND_LIMIT_MICROS: "1000000",
    TRIAGE_EVAL_REAL_TRANSFER_AUTHORIZED: "yes",
  });

  it.each([[["--estimat"]], [[]], [["--check", "--run"]]])(
    "refuses %j with a key and a limit set, without creating a client",
    async (args) => {
      const answersPath = await writeCase([orderEntry]);

      const result = await command(
        { ...paidEnvironment(), TRIAGE_EVAL_ANSWERS: answersPath },
        args,
      );

      expect(result.exitCode).toBe(2);
      expect(result.createClient).not.toHaveBeenCalled();
      expect(result.out).toEqual([]);
      expect(result.errors).toEqual([
        `Refusing to run: choose exactly one mode: ${modeList}.`,
      ]);
    },
  );

  it("refuses before creating a client when one analysis may cost more than the limit", async () => {
    const answersPath = await writeCase([orderEntry]);

    const result = await command(
      {
        ...paidEnvironment(),
        TRIAGE_EVAL_ANSWERS: answersPath,
        TRIAGE_EVAL_SPEND_LIMIT_MICROS: "343000",
      },
      ["--run"],
    );

    expect(result.exitCode).toBe(2);
    expect(result.createClient).not.toHaveBeenCalled();
    expect(result.errors).toEqual([
      "Refusing to run: one analysis of claude-opus-5-5:low may cost up to US$ 0.3430 (the reserve), which is not below TRIAGE_EVAL_SPEND_LIMIT_MICROS (US$ 0.3430).",
    ]);
  });

  it.each([[["--check"]], [["--", "--check"]]])(
    "checks the files with %j and a key in the window, without creating a client",
    async (args) => {
      const answersPath = await writeCase([orderEntry]);

      const result = await command(
        { ...paidEnvironment(), TRIAGE_EVAL_ANSWERS: answersPath },
        args,
      );

      expect(result.exitCode).toBe(0);
      expect(result.createClient).not.toHaveBeenCalled();
      expect(result.out[0]).toBe(
        "Triage evaluation check: no call to the model",
      );
    },
  );

  it("accepts the example answers file with --check in a flat folder", async () => {
    const example = JSON.parse(
      await readFile(
        path.join(process.cwd(), "scripts", "triage-eval-answers.example.json"),
        "utf8",
      ),
    ) as { documents: { file: string }[] };
    for (const document of example.documents) {
      await writeFile(
        path.join(folder, document.file),
        await syntheticPdf(["Documento sintético"]),
      );
    }

    const result = await command(
      {
        TRIAGE_EVAL_DIR: folder,
        TRIAGE_EVAL_ANSWERS: path.join(
          process.cwd(),
          "scripts",
          "triage-eval-answers.example.json",
        ),
      },
      ["--check"],
    );

    expect(result.errors).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.out).toContain(
      "documents=2 orders=1 contracts=1 customers=1",
    );
  });

  // 30.2: --estimate needs TRIAGE_EVAL_DIR only.
  async function estimateFolder(): Promise<string> {
    const flat = path.join(folder, "flat");
    await mkdir(flat);
    await writeFile(
      path.join(flat, `${fileSentinel} a.pdf`),
      await syntheticPdf(["Pedido"]),
    );
    await writeFile(
      path.join(flat, `${fileSentinel} b.pdf`),
      await syntheticPdf(["Contrato"], 3),
    );
    return flat;
  }

  it("estimates the cost with a key and a limit in the window, without a client or an answers file", async () => {
    const flat = await estimateFolder();

    const result = await command(
      { ...paidEnvironment(), TRIAGE_EVAL_DIR: flat },
      ["--estimate"],
    );

    expect(result.exitCode).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.createClient).not.toHaveBeenCalled();
    const text = result.out.join("\n");
    expect(text).toContain("no call to the model");
    expect(text).toContain("documents=2 accepted=2 pages=4");
    expect(text).toMatch(/documento 01: pages=1 size=\d+ KB upload=accepted/);
    expect(text).toMatch(/documento 02: pages=3 size=\d+ KB upload=accepted/);
    expect(text).toContain("16000");
    expect(text).not.toContain(fileSentinel);
    expect(text).not.toContain(key);
    for (const combination of EVAL_COMBINATIONS) {
      const name = `${combination.model}:${combination.effort}`;
      const line = result.out.find((item) => item.startsWith(`| ${name}`));
      const [floor, upper] = (line ?? "")
        .split("|")
        .slice(3, 5)
        .map((cell) => Number(cell.trim()));
      expect(upper).toBeGreaterThan(floor ?? Infinity);
    }
  });

  it("changes the estimate with the AI_PRICE_* of the environment", async () => {
    const flat = await estimateFolder();
    const opusLine = (out: string[]) =>
      out.find((line) => line.startsWith("| claude-opus-5-5:low"));

    const table = await command({ TRIAGE_EVAL_DIR: flat }, ["--estimate"]);
    const priced = await command(
      { TRIAGE_EVAL_DIR: flat, AI_PRICE_OUTPUT_PER_MTOK_MICROS: "40000000" },
      ["--estimate"],
    );

    expect(opusLine(priced.out)).not.toEqual(opusLine(table.out));
    expect(
      priced.out.find((line) => line.startsWith("| claude-sonnet-5-5:low")),
    ).toEqual(
      table.out.find((line) => line.startsWith("| claude-sonnet-5-5:low")),
    );
  });
});

describe("estimateDocumentMicros", () => {
  const opus = resolveModelPrices("claude-opus-5-5", {
    inputPerMtokMicros: undefined,
    outputPerMtokMicros: undefined,
    cacheWritePerMtokMicros: undefined,
    cacheReadPerMtokMicros: undefined,
  });

  it("writes the PDF to the cache on the first call and reads it on the second", () => {
    if (!opus) throw new Error("No price.");
    const first = calculateEstimatedCostMicros(
      {
        inputTokens: ESTIMATED_FIXED_INPUT_TOKENS,
        outputTokens: 1_500,
        cacheCreationInputTokens: 2 * 3_000,
        cacheReadInputTokens: 0,
      },
      opus,
    );
    const second = calculateEstimatedCostMicros(
      {
        inputTokens: ESTIMATED_FIXED_INPUT_TOKENS,
        outputTokens: 1_500,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 2 * 3_000,
      },
      opus,
    );

    expect(estimateDocumentMicros(2, "low", opus, "upper")).toBe(first);
    expect(estimateDocumentMicros(2, "medium", opus, "upper")).toBe(
      first + second,
    );
    expect(estimateDocumentMicros(2, "low", opus, "floor")).toBeLessThan(first);
  });
});
