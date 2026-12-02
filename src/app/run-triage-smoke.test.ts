import Anthropic from "@anthropic-ai/sdk";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

import { resolveModelPrices } from "../shared/ai/model-prices.js";
import {
  buildSyntheticOrderPdf,
  checkSmokeEnvironment,
  formatSmokeReport,
  runTriageSmoke,
  smokeVerdict,
  SYNTHETIC_CNPJ,
  SYNTHETIC_COMPANY,
} from "./run-triage-smoke.js";

const key = "sk-ant-SYNTHETIC-KEY-SENTINEL";
const responseText = "RESPONSE-TEXT-SENTINEL";

const answer = {
  kind: "classified",
  documentType: "order",
  reason: responseText,
  customerCnpj: SYNTHETIC_CNPJ,
  customerSearch: null,
  maliciousInstruction: false,
};

function response(overrides: Record<string, unknown> = {}) {
  return {
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    usage: { input_tokens: 2_000, output_tokens: 500 },
    content: [{ type: "text", text: JSON.stringify(answer) }],
    ...overrides,
  };
}

function toolTurn(name = "findCustomerByCnpj", cnpj = SYNTHETIC_CNPJ) {
  return response({
    stop_reason: "tool_use",
    usage: {
      input_tokens: 3_000,
      output_tokens: 800,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 50,
    },
    content: [
      { type: "thinking", thinking: "THINKING-SENTINEL", signature: "sig" },
      { type: "tool_use", id: "t1", name, input: { cnpj } },
    ],
  });
}

function clientAnswering(...answers: unknown[]) {
  const create = vi.fn();
  for (const next of answers) {
    if (next instanceof Error) create.mockRejectedValueOnce(next);
    else create.mockResolvedValueOnce(next);
  }
  return { messages: { create } };
}

const noOverrides = {
  inputPerMtokMicros: undefined,
  outputPerMtokMicros: undefined,
  cacheWritePerMtokMicros: undefined,
  cacheReadPerMtokMicros: undefined,
};

function tablePrices(model: string) {
  const prices = resolveModelPrices(model, noOverrides);
  if (!prices) throw new Error("The model is not in the price table.");
  return prices;
}

const options = {
  model: "claude-opus-5-5",
  effort: "low",
  timeoutMs: 120_000,
  prices: tablePrices("claude-opus-5-5"),
} as const;

describe("checkSmokeEnvironment", () => {
  it("accepts a key and reads the model and the effort", () => {
    expect(
      checkSmokeEnvironment({
        ANTHROPIC_API_KEY: key,
        AI_MODEL: "claude-opus-5-5",
        AI_EFFORT: "medium",
      }),
    ).toEqual({
      ok: true,
      apiKey: key,
      model: "claude-opus-5-5",
      effort: "medium",
      prices: tablePrices("claude-opus-5-5"),
    });
  });

  it("takes the prices of the model, with each price variable on top", () => {
    expect(
      checkSmokeEnvironment({
        ANTHROPIC_API_KEY: key,
        AI_MODEL: "claude-sonnet-5-5",
        AI_PRICE_OUTPUT_PER_MTOK_MICROS: "11000000",
        AI_PRICE_INPUT_PER_MTOK_MICROS: "",
      }),
    ).toMatchObject({
      ok: true,
      prices: {
        ...tablePrices("claude-sonnet-5-5"),
        outputPerMtokMicros: 11_000_000,
      },
    });
  });

  it("runs an unlisted model when its four prices are set", () => {
    expect(
      checkSmokeEnvironment({
        ANTHROPIC_API_KEY: key,
        AI_MODEL: "claude-unlisted-1",
        AI_PRICE_INPUT_PER_MTOK_MICROS: "1",
        AI_PRICE_OUTPUT_PER_MTOK_MICROS: "2",
        AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS: "3",
        AI_PRICE_CACHE_READ_PER_MTOK_MICROS: "4",
      }),
    ).toMatchObject({ ok: true, prices: { cacheReadPerMtokMicros: 4 } });
  });

  it("refuses a model without a price, with only a code and its name", () => {
    expect(
      checkSmokeEnvironment({
        ANTHROPIC_API_KEY: key,
        AI_MODEL: "claude-unlisted-1",
      }),
    ).toEqual({
      ok: false,
      message:
        "Refusing to run: AI_MODEL_WITHOUT_PRICE model=claude-unlisted-1",
    });
  });

  it.each(["0", "-1", "1.5", "cheap"])(
    "refuses a price of %j, naming only the variable",
    (price) => {
      expect(
        checkSmokeEnvironment({
          ANTHROPIC_API_KEY: key,
          AI_PRICE_CACHE_READ_PER_MTOK_MICROS: price,
        }),
      ).toEqual({
        ok: false,
        message:
          "Refusing to run: AI_PRICE_CACHE_READ_PER_MTOK_MICROS must be a positive integer.",
      });
    },
  );

  it("defaults to the Opus model and low effort", () => {
    expect(checkSmokeEnvironment({ ANTHROPIC_API_KEY: key })).toMatchObject({
      ok: true,
      model: "claude-opus-5-5",
      effort: "low",
    });
  });

  it("refuses to run without a key", () => {
    const result = checkSmokeEnvironment({});
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain("ANTHROPIC_API_KEY");
  });

  it("refuses to run in production, even with a key, and never prints the key", () => {
    const result = checkSmokeEnvironment({
      NODE_ENV: "production",
      ANTHROPIC_API_KEY: key,
    });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain(key);
  });

  it("refuses an effort that is not low or medium without printing the key", () => {
    const result = checkSmokeEnvironment({
      ANTHROPIC_API_KEY: key,
      AI_EFFORT: "extreme",
    });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain(key);
  });
});

describe("the smoke module", () => {
  // The script runs in a bare terminal: only the key is set.
  it("loads without the environment of the service", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    vi.resetModules();
    try {
      await expect(import("./run-triage-smoke.js")).resolves.toHaveProperty(
        "runTriageSmoke",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the synthetic order PDF", () => {
  it("has two pages and a CNPJ with valid check digits", async () => {
    const { content, cnpj } = await buildSyntheticOrderPdf();

    expect((await PDFDocument.load(content)).getPageCount()).toBe(2);
    expect(cnpj).toBe(SYNTHETIC_CNPJ);
    // 11.222.333/0001-81 is the widely used example of a valid CNPJ.
    expect(cnpj).toBe("11222333000181");
    expect(cnpj).toMatch(/^\d{14}$/);
  });
});

describe("runTriageSmoke", () => {
  it("runs two calls around a lookup and reports the acceptance criteria", async () => {
    const client = clientAnswering(toolTurn(), response());

    const report = await runTriageSmoke({ client, ...options });

    expect(client.messages.create).toHaveBeenCalledTimes(2);
    expect(report.turns.map((turn) => turn.stopReason)).toEqual([
      "tool_use",
      "end_turn",
    ]);
    expect(report.turns[0]).toMatchObject({
      inputTokens: 3_000,
      outputTokens: 800,
      cacheCreationInputTokens: 100,
      cacheReadInputTokens: 50,
      tools: ["findCustomerByCnpj"],
    });
    expect(report.outcome).toEqual({
      kind: "classified",
      documentType: "order",
      cnpjMatches: true,
    });
    expect(report.failure).toBeUndefined();
    expect(report.acceptance.every((check) => check.passed)).toBe(true);
    expect(smokeVerdict(report)).toBe("PASS");
  });

  it("is inconclusive, not a failure, when the model answers without a tool", async () => {
    const client = clientAnswering(response());

    const report = await runTriageSmoke({ client, ...options });
    const text = formatSmokeReport(report).join("\n");

    expect(smokeVerdict(report)).toBe("INCONCLUSIVE");
    const skipped = report.acceptance.filter((check) => check.skipped);
    expect(skipped.map((check) => check.name)).toEqual([
      "the call after the lookup was accepted by the API",
      "findCustomerByCnpj ran",
    ]);
    expect(
      report.acceptance
        .filter((check) => check.skipped !== true)
        .every((check) => check.passed),
    ).toBe(true);
    expect(text).toContain("[skip] the call after the lookup");
    expect(text).toContain("overall: INCONCLUSIVE");
    expect(text).toContain(
      "no tool turn: the reasoning round trip was not exercised",
    );
  });

  it("fails, not inconclusive, when a tool ran but findCustomerByCnpj did not", async () => {
    const client = clientAnswering(toolTurn("searchCustomers"), response());

    const report = await runTriageSmoke({ client, ...options });

    expect(smokeVerdict(report)).toBe("FAIL");
  });

  function lookupResult(client: ReturnType<typeof clientAnswering>) {
    const second = client.messages.create.mock.calls[1]?.[0] as {
      messages: { content: { content?: string }[] }[];
    };
    return second.messages.at(-1)?.content[0]?.content ?? "";
  }

  it("looks the synthetic customer up in memory", async () => {
    const client = clientAnswering(toolTurn(), response());

    await runTriageSmoke({ client, ...options });

    expect(lookupResult(client)).toContain(SYNTHETIC_COMPANY);
  });

  it("knows nobody else: any other CNPJ finds nothing", async () => {
    const client = clientAnswering(
      toolTurn("findCustomerByCnpj", "00000000000191"),
      response(),
    );

    await runTriageSmoke({ client, ...options });

    expect(lookupResult(client)).toBe("[]");
  });

  it("fails the acceptance when a call ends at the output limit", async () => {
    const client = clientAnswering(
      response({ stop_reason: "max_tokens", content: [] }),
    );

    const report = await runTriageSmoke({ client, ...options });

    expect(report.failure).toMatchObject({ kind: "truncated" });
    const failed = report.acceptance.filter((check) => !check.passed);
    expect(failed.map((check) => check.name)).toContain(
      "no call ended with max_tokens",
    );
  });

  it("reports a refused call after a tool turn as a failure of the second call", async () => {
    const refused = new Anthropic.BadRequestError(
      400,
      { error: { message: "PROVIDER-MESSAGE-SENTINEL" } },
      "PROVIDER-MESSAGE-SENTINEL",
      new Headers({ "request-id": "req_synthetic_9" }),
    );
    const client = clientAnswering(toolTurn(), refused);

    const report = await runTriageSmoke({ client, ...options });

    expect(report.failure).toMatchObject({
      kind: "bad_request",
      status: 400,
      requestId: "req_synthetic_9",
    });
    expect(
      report.acceptance.find((check) =>
        check.name.startsWith("the call after the lookup"),
      )?.passed,
    ).toBe(false);
  });

  it("fails the acceptance when the returned CNPJ is not the synthetic one", async () => {
    const wrong = { ...answer, customerCnpj: "00000000000191" };
    const client = clientAnswering(
      response({ content: [{ type: "text", text: JSON.stringify(wrong) }] }),
    );

    const report = await runTriageSmoke({ client, ...options });

    expect(report.outcome).toMatchObject({ cnpjMatches: false });
    expect(report.acceptance.some((check) => !check.passed)).toBe(true);
    expect(smokeVerdict(report)).toBe("FAIL");
  });

  it("measures the time of each call", async () => {
    const clock = vi
      .fn<() => number>()
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(4_200);

    const report = await runTriageSmoke({
      client: clientAnswering(response()),
      ...options,
      now: clock,
    });

    expect(report.turns[0]?.durationMs).toBe(3_200);
  });
});

describe("formatSmokeReport", () => {
  it("prints the numbers and never the key, the PDF text or the response text", async () => {
    const client = clientAnswering(toolTurn(), response());
    const report = await runTriageSmoke({ client, ...options });

    const text = formatSmokeReport(report).join("\n");

    expect(text).toContain("stop_reason=tool_use");
    expect(text).toContain("stop_reason=end_turn");
    expect(text).toContain("findCustomerByCnpj");
    expect(text).toContain("documentType=order");
    expect(text).toContain("estimated cost");
    expect(text).toMatch(/in=3000/);
    expect(text).toMatch(/out=800/);
    for (const hidden of [
      key,
      responseText,
      "THINKING-SENTINEL",
      SYNTHETIC_COMPANY,
      SYNTHETIC_CNPJ,
      "11.222.333",
      "Pedido de Compra",
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  it("prints a provider failure as a category only", async () => {
    const refused = new Anthropic.RateLimitError(
      429,
      { error: { message: "PROVIDER-MESSAGE-SENTINEL" } },
      "PROVIDER-MESSAGE-SENTINEL",
      new Headers({ "request-id": "req_synthetic_9" }),
    );
    const report = await runTriageSmoke({
      client: clientAnswering(refused),
      ...options,
    });

    const text = formatSmokeReport(report).join("\n");

    expect(text).toContain("rate_limited");
    expect(text).toContain("429");
    expect(text).toContain("req_synthetic_9");
    expect(text).not.toContain("PROVIDER-MESSAGE-SENTINEL");
  });

  it.each([
    // 3,000 in, 800 out, 100 written and 50 read from cache, then 2,000 in
    // and 500 out.
    ["claude-opus-5-5", 28_510 + 18_000],
    ["claude-sonnet-5-5", 14_255 + 9_000],
  ])("prices every call from the table of %s", async (model, micros) => {
    const report = await runTriageSmoke({
      client: clientAnswering(toolTurn(), response()),
      ...options,
      model,
      prices: tablePrices(model),
    });

    expect(report.estimatedCostMicros).toBe(micros);
    expect(formatSmokeReport(report).join("\n")).toContain(
      `estimated cost (model prices, not the invoice): US$ ${(micros / 1_000_000).toFixed(4)}`,
    );
  });
});
