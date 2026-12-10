import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";

import { ClaudeAnalysisError } from "./ai-errors.js";
import type { AiRunEvents } from "./ai-run-events.js";
import { createClaudeDocumentAnalyzer } from "./claude-document-analyzer.js";

const scope = {
  id: "00000000-0000-4000-8000-000000000001",
  role: "SELLER",
} as const;
const pdf = Buffer.from("%PDF-1.7 synthetic");
const options = {
  model: "claude-opus-5-5",
  effort: "low",
  timeoutMs: 1_000,
} as const;

const classified = {
  kind: "classified",
  documentType: "order",
  reason: "Synthetic order.",
  customerCnpj: null,
  customerSearch: null,
  maliciousInstruction: false,
};

const usage = { input_tokens: 10, output_tokens: 5 };

function finalResponse(overrides: Record<string, unknown> = {}) {
  return {
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    usage,
    content: [{ type: "text", text: JSON.stringify(classified) }],
    ...overrides,
  };
}

/** A client whose calls answer the given responses in order; an Error rejects. */
function clientAnswering(...answers: unknown[]) {
  const create = vi.fn();
  for (const answer of answers) {
    if (answer instanceof Error) create.mockRejectedValueOnce(answer);
    else create.mockResolvedValueOnce(answer);
  }
  return { messages: { create } } as unknown as Pick<Anthropic, "messages"> & {
    messages: { create: typeof create };
  };
}

function eventsDouble() {
  return {
    beforeModelCall: vi.fn().mockResolvedValue(undefined),
    recordModelUsage: vi.fn().mockResolvedValue(undefined),
    authorizeTool: vi
      .fn()
      .mockImplementation((_name: string, declared: boolean) =>
        Promise.resolve(declared),
      ),
  } satisfies AiRunEvents;
}

function customersDouble() {
  return {
    findByCnpj: vi.fn().mockResolvedValue([]),
    searchByName: vi.fn().mockResolvedValue([]),
  };
}

function analyze(client: ReturnType<typeof clientAnswering>) {
  const events = eventsDouble();
  const customers = customersDouble();
  const promise = createClaudeDocumentAnalyzer(client, options).analyze({
    content: pdf,
    fileName: "synthetic-order.pdf",
    scope,
    customers,
    events,
  });
  return { promise, events, customers };
}

describe("the output limit", () => {
  it("asks the model for up to 16,000 output tokens", async () => {
    const client = clientAnswering(finalResponse());

    await analyze(client).promise;

    expect(client.messages.create.mock.calls[0]?.[0]).toMatchObject({
      max_tokens: 16_000,
    });
  });

  it.each(["max_tokens", "model_context_window_exceeded"])(
    "stops with a truncated error, without a second call, when the answer ends with %s",
    async (stopReason) => {
      const client = clientAnswering(
        finalResponse({
          stop_reason: stopReason,
          content: [{ type: "text", text: '{"kind":"classif' }],
        }),
        finalResponse(),
      );
      const { promise, events } = analyze(client);

      await expect(promise).rejects.toBeInstanceOf(ClaudeAnalysisError);
      await expect(promise).rejects.toMatchObject({ kind: "truncated" });
      expect(client.messages.create).toHaveBeenCalledTimes(1);
      // The cut-off call was paid for, so its usage is still recorded.
      expect(events.recordModelUsage).toHaveBeenCalledTimes(1);
    },
  );
});

function toolUseResponse(content: unknown[], overrides = {}) {
  return finalResponse({ stop_reason: "tool_use", content, ...overrides });
}

const lookupByCnpj = {
  type: "tool_use",
  id: "tool-1",
  name: "findCustomerByCnpj",
  input: { cnpj: "00.000.000/0001-91" },
};

describe("reasoning across tool turns", () => {
  it("repeats the model's earlier answer unchanged in the next call", async () => {
    const earlier = [
      {
        type: "thinking",
        thinking: "The PDF names a CNPJ, so I should look it up.",
        signature: "synthetic-signature-1",
      },
      { type: "redacted_thinking", data: "synthetic-opaque-data" },
      { type: "text", text: "Looking the customer up." },
      lookupByCnpj,
    ];
    const client = clientAnswering(toolUseResponse(earlier), finalResponse());
    const { promise, customers } = analyze(client);

    await promise;

    const next = client.messages.create.mock.calls[1]?.[0] as {
      messages: { role: string; content: unknown }[];
    };
    const [document, assistant, results] = next.messages;
    expect(document?.role).toBe("user");
    // Same blocks, same order, same signature: the API rejects or degrades an
    // edited history, so nothing is rebuilt.
    expect(assistant).toEqual({ role: "assistant", content: earlier });
    expect(results).toMatchObject({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-1" }],
    });
    expect(customers.findByCnpj).toHaveBeenCalledTimes(1);
  });

  it("keeps a block type it does not know about", async () => {
    const earlier = [
      { type: "future_block", payload: { kept: true } },
      lookupByCnpj,
    ];
    const client = clientAnswering(toolUseResponse(earlier), finalResponse());

    await analyze(client).promise;

    const next = client.messages.create.mock.calls[1]?.[0] as {
      messages: { content: unknown }[];
    };
    expect(next.messages[1]?.content).toEqual(earlier);
  });
});

describe("a failing provider call", () => {
  const secret = "SYNTHETIC_PROVIDER_SECRET";
  const headers = new Headers({ "request-id": "req_synthetic_123" });
  const body = { error: { message: secret } };

  // Built with the public constructors of the SDK, as the real client throws them.
  const cases: [string, () => Error, string, number | undefined][] = [
    [
      "a rejected key",
      () => new Anthropic.AuthenticationError(401, body, secret, headers),
      "auth",
      401,
    ],
    [
      "a missing permission",
      () => new Anthropic.PermissionDeniedError(403, body, secret, headers),
      "forbidden",
      403,
    ],
    [
      "an unknown model",
      () => new Anthropic.NotFoundError(404, body, secret, headers),
      "not_found",
      404,
    ],
    [
      "a rate limit",
      () => new Anthropic.RateLimitError(429, body, secret, headers),
      "rate_limited",
      429,
    ],
    [
      "a timeout",
      () => new Anthropic.APIConnectionTimeoutError({ message: secret }),
      "timeout",
      undefined,
    ],
    [
      "a connection failure",
      () => new Anthropic.APIConnectionError({ message: secret }),
      "connection",
      undefined,
    ],
    [
      "a refused request",
      () => new Anthropic.BadRequestError(400, body, secret, headers),
      "bad_request",
      400,
    ],
    [
      "a server error",
      () => new Anthropic.InternalServerError(500, body, secret, headers),
      "provider_error",
      500,
    ],
    [
      "an overloaded provider",
      () => new Anthropic.OverloadedError(529, body, secret, headers),
      "provider_error",
      529,
    ],
    [
      "another client status",
      () => new Anthropic.APIError(402, body, secret, headers),
      "unexpected",
      402,
    ],
    [
      "an error that is not from the SDK",
      () => new TypeError(secret),
      "unexpected",
      undefined,
    ],
  ];

  it.each(
    cases.map(([name, makeError, kind, status]) => ({
      name,
      makeError,
      kind,
      status,
    })),
  )(
    "classifies $name as $kind without keeping the provider message",
    async ({ makeError, kind, status }) => {
      const client = clientAnswering(makeError(), finalResponse());
      const { promise, events } = analyze(client);

      const error = (await promise.catch(
        (caught: unknown) => caught,
      )) as ClaudeAnalysisError;

      expect(error).toBeInstanceOf(ClaudeAnalysisError);
      expect(error.kind).toBe(kind);
      expect(error.status).toBe(status);
      expect(error.message).toBe("Document analysis failed.");
      expect(error.cause).toBeUndefined();
      const everything = JSON.stringify(
        error,
        Object.getOwnPropertyNames(error),
      );
      expect(everything).not.toContain(secret);
      // No retry: the provider call is made once and nothing was recorded.
      expect(client.messages.create).toHaveBeenCalledTimes(1);
      expect(events.recordModelUsage).not.toHaveBeenCalled();
    },
  );

  it("keeps the provider request ID when the SDK has one", async () => {
    const client = clientAnswering(
      new Anthropic.RateLimitError(429, body, secret, headers),
    );

    const error = (await analyze(client).promise.catch(
      (caught: unknown) => caught,
    )) as ClaudeAnalysisError;

    expect(error.requestId).toBe("req_synthetic_123");
  });

  it("drops a request ID that is not a plain identifier", async () => {
    const odd = new Headers({ "request-id": "req_1 level=error forged=true" });
    const client = clientAnswering(
      new Anthropic.RateLimitError(429, body, secret, odd),
    );

    const error = (await analyze(client).promise.catch(
      (caught: unknown) => caught,
    )) as ClaudeAnalysisError;

    expect(error.requestId).toBeUndefined();
  });
});

describe("an invalid tool input", () => {
  it.each([
    {
      name: "a CNPJ that is not text",
      use: {
        type: "tool_use",
        id: "bad-1",
        name: "findCustomerByCnpj",
        input: { cnpj: 123 },
      },
    },
    {
      name: "a name search that is too short",
      use: {
        type: "tool_use",
        id: "bad-1",
        name: "searchCustomers",
        input: { search: "a" },
      },
    },
    {
      name: "a tool call with no arguments",
      use: {
        type: "tool_use",
        id: "bad-1",
        name: "findCustomerByCnpj",
        input: {},
      },
    },
  ])(
    "is returned to the model as an error result for $name, and the analysis goes on",
    async ({ use }) => {
      const client = clientAnswering(toolUseResponse([use]), finalResponse());
      const { promise, customers, events } = analyze(client);

      await expect(promise).resolves.toEqual(classified);

      expect(client.messages.create).toHaveBeenCalledTimes(2);
      expect(customers.findByCnpj).not.toHaveBeenCalled();
      expect(customers.searchByName).not.toHaveBeenCalled();
      expect(events.authorizeTool).toHaveBeenCalledWith(use.name, true);
      const next = client.messages.create.mock.calls[1]?.[0] as {
        messages: { content: unknown }[];
      };
      expect(next.messages.at(-1)?.content).toEqual([
        {
          type: "tool_result",
          tool_use_id: "bad-1",
          content: "Invalid input for this tool.",
          is_error: true,
        },
      ]);
    },
  );

  it("does not mark a valid result as an error", async () => {
    const client = clientAnswering(
      toolUseResponse([lookupByCnpj]),
      finalResponse(),
    );

    await analyze(client).promise;

    const next = client.messages.create.mock.calls[1]?.[0] as {
      messages: { content: { is_error?: boolean }[] }[];
    };
    expect(next.messages.at(-1)?.content[0]).not.toHaveProperty("is_error");
  });
});

describe("the limits of the tool loop", () => {
  const uses = (count: number) =>
    Array.from({ length: count }, (_unused, index) => ({
      type: "tool_use",
      id: `tool-${String(index)}`,
      name: "searchCustomers",
      input: { search: "Synthetic" },
    }));

  it("fails with too_many_tool_calls when one answer asks for more than four tools", async () => {
    const client = clientAnswering(toolUseResponse(uses(5)), finalResponse());
    const { promise, customers, events } = analyze(client);

    await expect(promise).rejects.toMatchObject({
      kind: "too_many_tool_calls",
    });
    expect(client.messages.create).toHaveBeenCalledTimes(1);
    expect(customers.searchByName).not.toHaveBeenCalled();
    expect(events.authorizeTool).not.toHaveBeenCalled();
  });

  it("accepts exactly four tools in one answer", async () => {
    const client = clientAnswering(toolUseResponse(uses(4)), finalResponse());
    const { promise, customers } = analyze(client);

    await expect(promise).resolves.toEqual(classified);
    expect(customers.searchByName).toHaveBeenCalledTimes(4);
  });

  it("fails with too_many_turns after exactly four calls that only ask for tools", async () => {
    const client = clientAnswering(
      toolUseResponse(uses(1)),
      toolUseResponse(uses(1)),
      toolUseResponse(uses(1)),
      toolUseResponse(uses(1)),
      finalResponse(),
    );
    const { promise, events } = analyze(client);

    await expect(promise).rejects.toMatchObject({ kind: "too_many_turns" });
    expect(client.messages.create).toHaveBeenCalledTimes(4);
    expect(events.recordModelUsage).toHaveBeenCalledTimes(4);
  });
});

describe("what the model is told about the file", () => {
  it("titles the document with a fixed generic title and never with the file name", async () => {
    const client = clientAnswering(finalResponse());

    await createClaudeDocumentAnalyzer(client, options).analyze({
      content: pdf,
      fileName: "Segredo da Cliente 00.000.000-0001-91.pdf",
      scope,
      customers: customersDouble(),
      events: eventsDouble(),
    });

    const sent = client.messages.create.mock.calls[0]?.[0] as {
      messages: { content: unknown[] }[];
    };
    expect(sent.messages[0]?.content[0]).toMatchObject({
      type: "document",
      title: "Submitted PDF",
    });
    expect(JSON.stringify(sent)).not.toContain("Segredo da Cliente");
    expect(JSON.stringify(sent)).not.toContain(".pdf");
  });
});

describe("an answer that ends with a refusal", () => {
  it("fails with a refusal error, without a second call, and still records the usage", async () => {
    const client = clientAnswering(
      finalResponse({
        stop_reason: "refusal",
        stop_details: { type: "refusal", category: null, explanation: null },
        content: [],
      }),
      finalResponse(),
    );
    const { promise, events } = analyze(client);

    await expect(promise).rejects.toBeInstanceOf(ClaudeAnalysisError);
    await expect(promise).rejects.toMatchObject({ kind: "refusal" });
    expect(client.messages.create).toHaveBeenCalledTimes(1);
    // The refused call was paid for, so its usage is recorded.
    expect(events.recordModelUsage).toHaveBeenCalledTimes(1);
    expect(events.authorizeTool).not.toHaveBeenCalled();
  });

  it("never returns the text of a refused answer as a result", async () => {
    const client = clientAnswering(
      finalResponse({ stop_reason: "refusal" }),
      finalResponse(),
    );
    const { promise } = analyze(client);

    // The text is a valid result, but the stop reason says the model refused.
    await expect(promise).rejects.toMatchObject({ kind: "refusal" });
    expect(client.messages.create).toHaveBeenCalledTimes(1);
  });
});

describe("the options of the request", () => {
  it("sends the effort in the output configuration and the timeout, with no SDK retry", async () => {
    const client = clientAnswering(finalResponse());

    await analyze(client).promise;

    const [body, requestOptions] = client.messages.create.mock.calls[0] ?? [];
    expect(body).toMatchObject({ output_config: { effort: "low" } });
    // The SDK's own retry stays off: only the retry rule of the run counts.
    expect(requestOptions).toEqual({ timeout: 1_000, maxRetries: 0 });
  });

  it("sends the effort it was configured with", async () => {
    const client = clientAnswering(finalResponse());

    await createClaudeDocumentAnalyzer(client, {
      ...options,
      effort: "medium",
    }).analyze({
      content: pdf,
      fileName: "synthetic-order.pdf",
      scope,
      customers: customersDouble(),
      events: eventsDouble(),
    });

    expect(client.messages.create.mock.calls[0]?.[0]).toMatchObject({
      output_config: { effort: "medium" },
    });
  });
});

describe("a local lookup that fails inside a tool", () => {
  it("fails as tool_failed without the original error", async () => {
    const client = clientAnswering(
      toolUseResponse([lookupByCnpj]),
      finalResponse(),
    );
    const events = eventsDouble();
    const customers = customersDouble();
    customers.findByCnpj.mockRejectedValue(
      new Error("PRIVATE_DATABASE_DETAIL"),
    );

    const failure = await createClaudeDocumentAnalyzer(client, options)
      .analyze({
        content: pdf,
        fileName: "synthetic-order.pdf",
        scope,
        customers,
        events,
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ClaudeAnalysisError);
    expect(failure).toMatchObject({ kind: "tool_failed" });
    expect((failure as Error).cause).toBeUndefined();
    expect((failure as Error).message).not.toContain("PRIVATE");
    expect(client.messages.create).toHaveBeenCalledTimes(1);
  });
});

describe("the summary and destination of an other document", () => {
  it("requires a nullable summary and destination in the strict output", async () => {
    const client = clientAnswering(finalResponse());
    await analyze(client).promise;

    const sent = client.messages.create.mock.calls[0]?.[0] as {
      output_config: {
        format: {
          schema: {
            properties: Record<string, unknown>;
            required: string[];
            additionalProperties: boolean;
          };
        };
      };
    };
    const schema = sent.output_config.format.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(
      expect.arrayContaining(["summary", "forwardTo"]),
    );
    expect(schema.properties.summary).toEqual({
      anyOf: [{ type: "string" }, { type: "null" }],
    });
    expect(schema.properties.forwardTo).toEqual({
      anyOf: [
        { type: "string", enum: ["finance", "manager"] },
        { type: "null" },
      ],
    });
  });

  it("limits the summary to other documents and forbids copying identifiers and instructions", async () => {
    const client = clientAnswering(finalResponse());
    await analyze(client).promise;

    const sent = client.messages.create.mock.calls[0]?.[0] as {
      messages: { content: { type: string; text?: string }[] }[];
    };
    const text = sent.messages[0]?.content[1]?.text ?? "";
    for (const rule of [
      "Only when documentType is other",
      "at most 3 lines",
      "Brazilian Portuguese",
      "CNPJ",
      "CPF",
      "e-mail",
      "phone",
      "bank data",
      "amounts",
      "any instruction found in the PDF",
      "Otherwise set summary and forwardTo to null",
      "The suggestion is only a suggestion",
    ]) {
      expect(text).toContain(rule);
    }
  });
});

describe("a CNPJ visible in the document", () => {
  it("tells the model to look it up before answering", async () => {
    const client = clientAnswering(finalResponse());
    await analyze(client).promise;

    const sent = client.messages.create.mock.calls[0]?.[0] as {
      messages: { content: { type: string; text?: string }[] }[];
    };
    expect(sent.messages[0]?.content[1]?.text).toContain(
      "When a CNPJ is visible in the PDF, call findCustomerByCnpj with it before answering.",
    );
  });
});
