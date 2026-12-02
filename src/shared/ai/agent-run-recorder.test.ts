import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";

import {
  createAiRunGovernance,
  type AgentRunStore,
} from "./agent-run-recorder.js";
import { createClaudeDocumentAnalyzer } from "./claude-document-analyzer.js";
import { InvalidStructuredOutputError } from "./structured-output.js";
import { SpendLimitError } from "./spend-guard.js";

const prices = {
  inputPerMtokMicros: 4_000_000,
  outputPerMtokMicros: 20_000_000,
};
const context = {
  documentId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
};
const usage = {
  model: "synthetic-model",
  inputTokens: 4_120,
  outputTokens: 310,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
};

const thinking = {
  type: "thinking",
  thinking: "Synthetic reasoning.",
  signature: "synthetic-signature",
};

function recordedResponse(stopReason: string, content: unknown[]) {
  return {
    model: "synthetic-model",
    stop_reason: stopReason,
    content: [thinking, ...content],
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

const lookupRequest = recordedResponse("tool_use", [
  {
    type: "tool_use",
    id: "toolu_synthetic",
    name: "findCustomerByCnpj",
    input: { cnpj: "00.000.000/0001-91" },
  },
]);

/** The real analyzer running inside the real governance, on recorded answers. */
function analyzeGoverned(
  governance: ReturnType<typeof createAiRunGovernance>,
  create: (...args: unknown[]) => Promise<unknown>,
  customers = {
    findByCnpj: vi.fn().mockResolvedValue([]),
    searchByName: vi.fn().mockResolvedValue([]),
  },
) {
  const analyzer = createClaudeDocumentAnalyzer(
    { messages: { create } } as unknown as Pick<Anthropic, "messages">,
    { model: "synthetic-model", effort: "low", timeoutMs: 1_000 },
  );
  return governance.execute(context, (events) =>
    analyzer.analyze({
      content: Buffer.from("%PDF-synthetic"),
      fileName: "synthetic.pdf",
      scope: { id: context.userId, role: "SELLER" },
      customers,
      events,
    }),
  );
}

function fakeStore() {
  const store = {
    spending: vi
      .fn()
      .mockResolvedValue({ estimatedSpentMicros: 0, hasUnpricedUsage: false }),
    open: vi.fn().mockResolvedValue("33333333-3333-4333-8333-333333333333"),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    recordStep: vi.fn().mockResolvedValue(undefined),
    finish: vi.fn().mockResolvedValue(undefined),
  } satisfies AgentRunStore;
  return store;
}

describe("AI run governance", () => {
  it("opens before the model operation and records safe steps, usage, and completion", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      expect(store.open).toHaveBeenCalledTimes(1);
      await events.recordModelUsage(usage);
      expect(await events.authorizeTool("findCustomerByCnpj", true)).toBe(true);
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).resolves.toEqual({
      documentType: "order",
    });
    expect(store.recordUsage).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      expect.objectContaining({
        model: "synthetic-model",
        estimatedCostMicros: 22_680,
      }),
    );
    expect(store.recordStep).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      expect.objectContaining({
        kind: "tool",
        toolName: "findCustomerByCnpj",
        allowed: true,
      }),
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "completed", errorKind: null },
    );
  });

  it("records a spend refusal without invoking the model", async () => {
    const store = fakeStore();
    store.spending.mockResolvedValue({
      estimatedSpentMicros: 18_000_000,
      hasUnpricedUsage: false,
    });
    const operation = vi.fn();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });

    await expect(governance.execute(context, operation)).rejects.toBeInstanceOf(
      SpendLimitError,
    );
    expect(operation).not.toHaveBeenCalled();
    expect(store.open).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: context.documentId,
        status: "refused",
        errorKind: "spend_limit",
      }),
    );
  });

  it("never starts the model if the run cannot be opened", async () => {
    const store = fakeStore();
    store.open.mockRejectedValue(new Error("database unavailable"));
    const operation = vi.fn();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(operation).not.toHaveBeenCalled();
  });

  it("does not expose a spending query failure or start the model", async () => {
    const store = fakeStore();
    store.spending.mockRejectedValue(new Error("database connection details"));
    const operation = vi.fn();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(operation).not.toHaveBeenCalled();
  });

  it("keeps one run and both usage events for one invalid-output retry", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi
      .fn()
      .mockImplementationOnce(async (events) => {
        await events.recordModelUsage(usage);
        throw new InvalidStructuredOutputError();
      })
      .mockImplementationOnce(async (events) => {
        await events.recordModelUsage(usage);
        return { documentType: "contract" };
      });

    await expect(governance.execute(context, operation)).resolves.toEqual({
      documentType: "contract",
    });
    expect(operation).toHaveBeenCalledTimes(2);
    expect(store.open).toHaveBeenCalledTimes(1);
    expect(store.recordUsage).toHaveBeenCalledTimes(2);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "completed", errorKind: null },
    );
  });

  it("ends after two invalid results without a business result", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi
      .fn()
      .mockRejectedValue(new InvalidStructuredOutputError());

    await expect(governance.execute(context, operation)).rejects.toBeInstanceOf(
      InvalidStructuredOutputError,
    );
    expect(operation).toHaveBeenCalledTimes(2);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "invalid_output" },
    );
  });

  it("records a denied unknown tool with a fixed code", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      expect(await events.authorizeTool("sendOrderToErp", false)).toBe(false);
      throw new Error("tool denied");
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.recordStep).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      expect.objectContaining({
        kind: "tool",
        toolName: "unknown_tool",
        allowed: false,
      }),
    );
  });

  it("fails closed if an operation ignores a denied tool decision", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      expect(await events.authorizeTool("sendOrderToErp", false)).toBe(false);
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "unknown_tool" },
    );
  });

  it("does not continue after usage recording fails", async () => {
    const store = fakeStore();
    store.recordUsage.mockRejectedValue(new Error("database unavailable"));
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const nextCall = vi.fn();
    const operation = vi.fn(async (events) => {
      await events.recordModelUsage(usage);
      nextCall();
    });

    await expect(governance.execute(context, operation)).rejects.toThrow();
    expect(nextCall).not.toHaveBeenCalled();
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "recording_error" },
    );
  });

  it("does not report success when the caller swallows a recording failure", async () => {
    const store = fakeStore();
    store.recordUsage.mockRejectedValue(new Error("database unavailable"));
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      try {
        await events.recordModelUsage(usage);
      } catch {
        // A caller may incorrectly handle a recording error as a model error.
      }
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "recording_error" },
    );
  });

  it("does not report success when the caller swallows unexpected cache usage", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      try {
        await events.recordModelUsage({
          ...usage,
          cacheCreationInputTokens: 1,
        });
      } catch {
        // The run boundary must still know that the usage is unpriced.
      }
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "unsupported_cache_usage" },
    );
  });

  it("does not report success when the caller swallows invalid usage", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      try {
        await events.recordModelUsage({
          ...usage,
          inputTokens: -1,
        });
      } catch {
        // A caller must not turn invalid usage accounting into a completed run.
      }
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "invalid_usage" },
    );
  });

  it("marks recording_error when conclusion step persistence fails", async () => {
    const store = fakeStore();
    store.recordStep
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("storage lost"));
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn().mockResolvedValue({ documentType: "order" });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "recording_error" },
    );
  });

  it("fails safely when completing the run fails after model work", async () => {
    const store = fakeStore();
    store.finish.mockRejectedValue(new Error("storage lost"));
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn().mockResolvedValue({ documentType: "order" });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
  });

  it("retains usage, does not retry, and hides sensitive provider errors on failure", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const operation = vi.fn(async (events) => {
      await events.recordModelUsage(usage);
      throw new Error(
        "provider refusal with raw CNPJ 60.941.423/0001-38 and secret sk-ant-secret",
      );
    });

    const rejected = governance.execute(context, operation);
    await expect(rejected).rejects.toThrow("AI execution failed.");
    await rejected.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain("60.941.423/0001-38");
      expect(message).not.toContain("sk-ant-secret");
    });
    expect(operation).toHaveBeenCalledTimes(1);
    expect(store.recordUsage).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "unexpected" },
    );
  });

  it("does not leak hostile tool names or instructions into audit steps or errors", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const hostileTool = "approveCredit30Percent_CNPJ_60941423000138";
    const operation = vi.fn(async (events) => {
      await events.authorizeTool(hostileTool, false);
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    const stepPayload = JSON.stringify(store.recordStep.mock.calls);
    expect(stepPayload).not.toContain(hostileTool);
    expect(stepPayload).not.toContain("60941423000138");
    expect(store.recordStep).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      expect.objectContaining({
        kind: "tool",
        toolName: "unknown_tool",
        allowed: false,
      }),
    );
  });

  it("blocks subsequent admissions after an unpriced cache response", async () => {
    const store = fakeStore();
    let hasUnpriced = false;
    store.spending.mockImplementation(() =>
      Promise.resolve({
        estimatedSpentMicros: 0,
        hasUnpricedUsage: hasUnpriced,
      }),
    );
    store.recordUsage.mockImplementation((_id, recorded) => {
      if (
        recorded.cacheReadInputTokens > 0 ||
        recorded.estimatedCostMicros === null
      ) {
        hasUnpriced = true;
      }
      return Promise.resolve();
    });
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const firstOperation = vi.fn(async (events) => {
      await events.recordModelUsage({
        ...usage,
        cacheReadInputTokens: 5,
      });
    });
    const secondOperation = vi.fn();

    await expect(governance.execute(context, firstOperation)).rejects.toThrow();
    await expect(
      governance.execute(context, secondOperation),
    ).rejects.toThrow();
    expect(secondOperation).not.toHaveBeenCalled();
  });

  it("allows two concurrent admissions near the limit and refuses the next one", async () => {
    let spent = 17_990_000;
    let nextId = 0;
    let bothAdmitted!: () => void;
    const admittedBoth = new Promise<void>((resolve) => {
      bothAdmitted = resolve;
    });
    let openedCount = 0;

    const store: AgentRunStore = {
      spending: vi.fn(() =>
        Promise.resolve({
          estimatedSpentMicros: spent,
          hasUnpricedUsage: false,
        }),
      ),
      open: vi.fn(() => {
        nextId += 1;
        if (nextId === 2) {
          bothAdmitted();
        }
        return Promise.resolve(`33333333-3333-4333-8333-33333333330${nextId}`);
      }),
      recordUsage: vi.fn((_id, recorded) => {
        spent += recorded.estimatedCostMicros ?? 0;
        return Promise.resolve();
      }),
      recordStep: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
    };
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });

    const concurrentOp = async (events: {
      recordModelUsage: (u: typeof usage) => Promise<void>;
    }) => {
      openedCount += 1;
      if (openedCount < 2) {
        await admittedBoth;
      }
      await events.recordModelUsage(usage);
      return { ok: true };
    };

    const [first, second] = await Promise.all([
      governance.execute(context, concurrentOp),
      governance.execute(context, concurrentOp),
    ]);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(spent).toBe(17_990_000 + 22_680 * 2);

    const thirdOperation = vi.fn();
    await expect(
      governance.execute(context, thirdOperation),
    ).rejects.toBeInstanceOf(SpendLimitError);
    expect(thirdOperation).not.toHaveBeenCalled();
    expect(store.open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "refused",
        errorKind: "spend_limit",
      }),
    );
  });

  it.each(["max_tokens", "model_context_window_exceeded"])(
    "pays once for an answer cut by %s and records it as truncated",
    async (stopReason) => {
      const store = fakeStore();
      const governance = createAiRunGovernance(store, {
        prices,
        spendLimitMicros: 18_000_000,
      });
      const create = vi
        .fn()
        .mockResolvedValue(
          recordedResponse(stopReason, [{ type: "text", text: '{"kind":' }]),
        );

      await expect(analyzeGoverned(governance, create)).rejects.toThrow();

      expect(create).toHaveBeenCalledTimes(1);
      expect(store.recordUsage).toHaveBeenCalledTimes(1);
      expect(store.finish).toHaveBeenCalledWith(
        "33333333-3333-4333-8333-333333333333",
        { status: "failed", errorKind: "truncated" },
      );
    },
  );

  it("stops after four tool turns without repeating them and records too_many_turns", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      prices,
      spendLimitMicros: 18_000_000,
    });
    const create = vi.fn().mockResolvedValue(lookupRequest);

    await expect(analyzeGoverned(governance, create)).rejects.toThrow();

    expect(create).toHaveBeenCalledTimes(4);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "too_many_turns" },
    );
  });
});
