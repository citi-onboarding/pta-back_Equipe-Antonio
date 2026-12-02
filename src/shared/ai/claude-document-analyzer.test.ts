import type Anthropic from "@anthropic-ai/sdk";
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
