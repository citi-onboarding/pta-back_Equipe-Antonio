import Anthropic from "@anthropic-ai/sdk";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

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

const options = {
  model: "claude-opus-5-5",
  effort: "low",
  timeoutMs: 120_000,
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
    });
  });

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

  it("estimates the cost with the default prices", () => {
    const text = formatSmokeReport({
      model: "claude-opus-5-5",
      effort: "low",
      turns: [
        {
          stopReason: "end_turn",
          inputTokens: 1_000_000,
          outputTokens: 1_000_000,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          tools: [],
          durationMs: 1_000,
        },
      ],
      toolCalls: [],
      outcome: { kind: "classified", documentType: "order", cnpjMatches: true },
      estimatedCostMicros: 24_000_000,
      acceptance: [],
    }).join("\n");

    expect(text).toContain("US$ 24.0000");
  });
});
