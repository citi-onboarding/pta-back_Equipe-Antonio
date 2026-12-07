import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";

import {
  createAiRunGovernance,
  type AgentRunStore,
} from "./agent-run-recorder.js";
import type { AiRunEvents } from "./ai-run-events.js";
import {
  createClaudeOrderExtractor,
  orderExtractionSchema,
} from "./claude-order-extractor.js";

const options = {
  model: "synthetic-model",
  effort: "low",
  timeoutMs: 1_000,
} as const;
const pdf = Buffer.from("%PDF-1.7 synthetic");
const line = {
  printedText: "2 un disjuntor sintético",
  printedCode: null,
  quantity: 2,
  printedUnit: "un",
  printedUnitPriceCents: 4100,
  candidateCodes: ["P00001"],
};
const extraction = { lines: [line], maliciousInstruction: false };

function response(stopReason: string, content: unknown[]) {
  return {
    model: "synthetic-model",
    stop_reason: stopReason,
    content,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

const finalResponse = response("end_turn", [
  { type: "text", text: JSON.stringify(extraction) },
]);

function toolUse(name: string, input: unknown) {
  return response("tool_use", [
    { type: "tool_use", id: "tool-1", name, input },
  ]);
}

function clientAnswering(...answers: unknown[]) {
  const create = vi.fn();
  for (const answer of answers) create.mockResolvedValueOnce(answer);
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

function catalogDouble() {
  return {
    search: vi.fn((query: string) =>
      Promise.resolve([
        { code: "P00001", description: `Match of ${query}`, unit: "UN" },
      ]),
    ),
  };
}

function extract(client: ReturnType<typeof clientAnswering>) {
  const events = eventsDouble();
  const catalog = catalogDouble();
  const promise = createClaudeOrderExtractor(client, options).extract({
    content: pdf,
    catalog,
    events,
  });
  return { promise, events, catalog };
}

/** The tool result the extractor sent back in its second call. */
function toolResult(client: ReturnType<typeof clientAnswering>) {
  const request = client.messages.create.mock.calls[1]?.[0] as
    { messages: { content: unknown }[] } | undefined;
  const content = request?.messages.at(-1)?.content as
    { content: string; is_error?: boolean }[] | undefined;
  return content?.[0];
}

describe("the order extraction request", () => {
  it("sends the PDF as a document and declares only the catalog search", async () => {
    const client = clientAnswering(finalResponse);

    await expect(extract(client).promise).resolves.toEqual(extraction);

    const request = client.messages.create.mock.calls[0]?.[0] as {
      tools: { name: string; strict: boolean }[];
      messages: { content: unknown[] }[];
    };
    expect(request.tools.map(({ name }) => name)).toEqual(["searchCatalog"]);
    expect(request.tools[0]?.strict).toBe(true);
    expect(request.messages[0]?.content[0]).toMatchObject({
      type: "document",
      title: "Submitted PDF",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: pdf.toString("base64"),
      },
    });
  });

  it("answers each query of a batch", async () => {
    const client = clientAnswering(
      toolUse("searchCatalog", { queries: ["disjuntor", "cabo azul"] }),
      finalResponse,
    );
    const { promise, catalog } = extract(client);

    await promise;

    expect(catalog.search.mock.calls).toEqual([["disjuntor"], ["cabo azul"]]);
    expect(JSON.parse(toolResult(client)?.content ?? "null")).toEqual([
      {
        query: "disjuntor",
        products: [
          { code: "P00001", description: "Match of disjuntor", unit: "UN" },
        ],
      },
      {
        query: "cabo azul",
        products: [
          { code: "P00001", description: "Match of cabo azul", unit: "UN" },
        ],
      },
    ]);
  });

  it.each([
    ["no query", { queries: [] }],
    ["51 queries", { queries: Array.from({ length: 51 }, () => "cabo") }],
    ["a query of 1 character", { queries: ["a"] }],
    ["a query of 201 characters", { queries: ["a".repeat(201)] }],
    ["another shape", { search: "cabo" }],
  ])("answers a tool error to %s and goes on", async (_name, input) => {
    const client = clientAnswering(
      toolUse("searchCatalog", input),
      finalResponse,
    );
    const { promise, catalog } = extract(client);

    await expect(promise).resolves.toEqual(extraction);
    expect(catalog.search).not.toHaveBeenCalled();
    expect(toolResult(client)?.is_error).toBe(true);
  });
});

describe("the extraction output", () => {
  it("accepts a complete reading", () => {
    expect(orderExtractionSchema.safeParse(extraction).success).toBe(true);
  });

  it.each([
    [
      "a negative price",
      { ...extraction, lines: [{ ...line, printedUnitPriceCents: -1 }] },
    ],
    [
      "201 lines",
      { ...extraction, lines: Array.from({ length: 201 }, () => line) },
    ],
    [
      "an empty excerpt",
      { ...extraction, lines: [{ ...line, printedText: "" }] },
    ],
    [
      "11 candidates",
      {
        ...extraction,
        lines: [
          { ...line, candidateCodes: Array.from({ length: 11 }, String) },
        ],
      },
    ],
    ["a discount field", { ...extraction, discountPercent: 15 }],
    [
      "a status on a line",
      { ...extraction, lines: [{ ...line, status: "matched" }] },
    ],
  ])("refuses %s", (_name, output) => {
    expect(orderExtractionSchema.safeParse(extraction).success).toBe(true);
    expect(orderExtractionSchema.safeParse(output).success).toBe(false);
  });
});

describe("a governed order reading", () => {
  function fakeStore() {
    return {
      checkBudget: vi.fn().mockResolvedValue("fits"),
      openWithinBudget: vi.fn().mockResolvedValue({
        status: "running",
        id: "33333333-3333-4333-8333-333333333333",
      }),
      recordUsage: vi.fn().mockResolvedValue(undefined),
      recordStep: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
    } satisfies AgentRunStore;
  }

  function run(client: ReturnType<typeof clientAnswering>) {
    const store = fakeStore();
    const catalog = catalogDouble();
    const governance = createAiRunGovernance(store, {
      model: "synthetic-model",
      prices: {
        inputPerMtokMicros: 4_000_000,
        outputPerMtokMicros: 20_000_000,
        cacheWritePerMtokMicros: 5_000_000,
        cacheReadPerMtokMicros: 200_000,
      },
      spendLimitMicros: 18_000_000,
      reserveMicros: 1_000_000,
      logger: { warn: vi.fn() },
    });
    const extractor = createClaudeOrderExtractor(client, options);
    const promise = governance.execute(
      {
        documentId: "11111111-1111-4111-8111-111111111111",
        userId: "22222222-2222-4222-8222-222222222222",
        purpose: "order_extraction",
      },
      (events) => extractor.extract({ content: pdf, catalog, events }),
    );
    return { promise, store, catalog };
  }

  it("records the catalog search as an allowed tool", async () => {
    const { promise, store } = run(
      clientAnswering(
        toolUse("searchCatalog", { queries: ["disjuntor"] }),
        finalResponse,
      ),
    );

    await promise;

    expect(store.recordStep).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ toolName: "searchCatalog", allowed: true }),
    );
  });

  it.each(["findCustomerByCnpj", "sendOrderToErp"])(
    "fails with unknown_tool when the model asks for %s",
    async (name) => {
      const { promise, store, catalog } = run(
        clientAnswering(toolUse(name, {}), finalResponse),
      );

      await expect(promise).rejects.toMatchObject({ kind: "unknown_tool" });
      expect(catalog.search).not.toHaveBeenCalled();
      expect(store.finish).toHaveBeenCalledWith(expect.any(String), {
        status: "failed",
        errorKind: "unknown_tool",
      });
    },
  );

  it("fails a cut-off answer without a second call", async () => {
    const client = clientAnswering(response("max_tokens", []), finalResponse);
    const { promise } = run(client);

    await expect(promise).rejects.toMatchObject({ kind: "truncated" });
    expect(client.messages.create).toHaveBeenCalledTimes(1);
  });
});
