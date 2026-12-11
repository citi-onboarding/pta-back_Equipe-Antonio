import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";

import {
  createAiRunGovernance,
  type AgentRunStore,
} from "./agent-run-recorder.js";
import { ClaudeAnalysisError, claudeAnalysisErrorKinds } from "./ai-errors.js";
import { createClaudeDocumentAnalyzer } from "./claude-document-analyzer.js";
import { InvalidStructuredOutputError } from "./structured-output.js";
import { SpendLimitError } from "./spend-guard.js";

const prices = {
  inputPerMtokMicros: 4_000_000,
  outputPerMtokMicros: 20_000_000,
  cacheWritePerMtokMicros: 5_000_000,
  cacheReadPerMtokMicros: 200_000,
};
const warn = vi.fn();
const options = {
  model: "synthetic-model",
  prices,
  spendLimitMicros: 18_000_000,
  reserveMicros: 1_000_000,
  logger: { warn },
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
    checkBudget: vi.fn().mockResolvedValue("fits"),
    openWithinBudget: vi.fn().mockResolvedValue({
      status: "running",
      id: "33333333-3333-4333-8333-333333333333",
    }),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    recordStep: vi.fn().mockResolvedValue(undefined),
    finish: vi.fn().mockResolvedValue(undefined),
  } satisfies AgentRunStore;
  return store;
}

describe("AI run governance", () => {
  it("audits contract extraction under its own purpose with no allowed tools", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      ...options,
      purpose: "contract_extraction",
    });
    await governance.assertCanStart({ userId: context.userId });
    await expect(
      governance.execute(context, async (events) => {
        expect(await events.authorizeTool("findCustomerByCnpj", true)).toBe(
          false,
        );
        return null;
      }),
    ).rejects.toThrow("AI execution failed.");
    expect(store.checkBudget).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "contract_extraction" }),
    );
    expect(store.openWithinBudget).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "contract_extraction" }),
    );
    expect(store.recordStep).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: "tool", allowed: false }),
    );
    expect(store.finish).toHaveBeenCalledWith(expect.any(String), {
      status: "failed",
      errorKind: "unknown_tool",
    });
  });
  it("opens before the model operation and records safe steps, usage, and completion", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
    const operation = vi.fn(async (events) => {
      expect(store.openWithinBudget).toHaveBeenCalledWith({
        ...context,
        purpose: "document_triage",
        reserveMicros: 1_000_000,
        limitMicros: 18_000_000,
      });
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

  it("refuses without invoking the model when the run does not fit the budget", async () => {
    const store = fakeStore();
    store.openWithinBudget.mockResolvedValue({ status: "refused" });
    const operation = vi.fn();
    const governance = createAiRunGovernance(store, options);

    await expect(governance.execute(context, operation)).rejects.toBeInstanceOf(
      SpendLimitError,
    );
    expect(operation).not.toHaveBeenCalled();
    expect(store.finish).not.toHaveBeenCalled();
  });

  it("never starts the model if the run cannot be opened", async () => {
    const store = fakeStore();
    store.openWithinBudget.mockRejectedValue(
      new Error("database connection details"),
    );
    const operation = vi.fn();
    const governance = createAiRunGovernance(store, options);

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(operation).not.toHaveBeenCalled();
  });

  it("keeps one run and both usage events for one invalid-output retry", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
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
    expect(store.openWithinBudget).toHaveBeenCalledTimes(1);
    expect(store.recordUsage).toHaveBeenCalledTimes(2);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "completed", errorKind: null },
    );
  });

  it("ends after two invalid results without a business result", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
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

  it("records the requested name of a denied tool", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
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
        toolName: "sendOrderToErp",
        allowed: false,
      }),
    );
  });

  it("fails closed if an operation ignores a denied tool decision", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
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
    const governance = createAiRunGovernance(store, options);
    const nextCall = vi.fn();
    const operation = vi.fn(async (events) => {
      await events.recordModelUsage(usage);
      nextCall();
    });

    await expect(governance.execute(context, operation)).rejects.toThrow();
    expect(nextCall).not.toHaveBeenCalled();
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "recording_error", heldMicros: 1_000_000 },
    );
  });

  // The response is paid for even when it cannot be written down.
  it("holds the known cost when it already passed the reservation", async () => {
    const store = fakeStore();
    store.recordUsage
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("database unavailable"));
    const governance = createAiRunGovernance(store, options);
    // 45,000 output tokens at the Opus price: 900,000 micros each.
    const expensive = { ...usage, inputTokens: 0, outputTokens: 45_000 };
    const operation = vi.fn(async (events) => {
      await events.recordModelUsage(expensive);
      await events.recordModelUsage(expensive);
    });

    await expect(governance.execute(context, operation)).rejects.toThrow();

    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "recording_error", heldMicros: 1_800_000 },
    );
  });

  it("does not report success when the caller swallows a recording failure", async () => {
    const store = fakeStore();
    store.recordUsage.mockRejectedValue(new Error("database unavailable"));
    const governance = createAiRunGovernance(store, options);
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
      { status: "failed", errorKind: "recording_error", heldMicros: 1_000_000 },
    );
  });

  it("does not report success when the caller swallows invalid usage", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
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
      { status: "failed", errorKind: "invalid_usage", heldMicros: 1_000_000 },
    );
  });

  it("marks recording_error when conclusion step persistence fails", async () => {
    const store = fakeStore();
    store.recordStep
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("storage lost"));
    const governance = createAiRunGovernance(store, options);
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
    const governance = createAiRunGovernance(store, options);
    const operation = vi.fn().mockResolvedValue({ documentType: "order" });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
  });

  it("retains usage, does not retry, and hides sensitive provider errors on failure", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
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
    const governance = createAiRunGovernance(store, options);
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

  it("prices a cached response and lets the next run start", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
    const operation = vi.fn(async (events) => {
      await events.recordModelUsage({
        ...usage,
        cacheCreationInputTokens: 3_000,
        cacheReadInputTokens: 5_000,
      });
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).resolves.toEqual({
      documentType: "order",
    });
    await expect(governance.execute(context, operation)).resolves.toEqual({
      documentType: "order",
    });
    // 22,680 for input and output, plus 3,000 x 5 and 5,000 x 0.2.
    expect(store.recordUsage).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      expect.objectContaining({ estimatedCostMicros: 38_680 }),
    );
  });

  it.each([
    ["spent exactly", 140],
    ["passed", 100],
  ])(
    "makes no further call once the run has %s its reservation",
    async (_name, reserveMicros) => {
      const store = fakeStore();
      const governance = createAiRunGovernance(store, {
        ...options,
        reserveMicros,
      });
      const create = vi.fn().mockResolvedValue(lookupRequest);

      await expect(analyzeGoverned(governance, create)).rejects.toThrow(
        "AI execution failed.",
      );

      // 10 input and 5 output tokens cost 140 micros.
      expect(create).toHaveBeenCalledTimes(1);
      expect(store.recordUsage).toHaveBeenCalledTimes(1);
      expect(store.finish).toHaveBeenCalledWith(
        "33333333-3333-4333-8333-333333333333",
        { status: "failed", errorKind: "run_budget_exceeded" },
      );
    },
  );

  it("keeps calling while the run is below its reservation", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      ...options,
      reserveMicros: 141,
    });
    const create = vi.fn().mockResolvedValue(lookupRequest);

    await expect(analyzeGoverned(governance, create)).rejects.toThrow();

    expect(create).toHaveBeenCalledTimes(2);
  });

  it("returns an answer already paid for even when it passes the reservation", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      ...options,
      reserveMicros: 1,
    });
    const create = vi
      .fn()
      .mockResolvedValue(
        recordedResponse("end_turn", [{ type: "text", text: '{"ok":true}' }]),
      );

    await expect(analyzeGoverned(governance, create)).resolves.toEqual({
      ok: true,
    });
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "completed", errorKind: null },
    );
  });

  it("counts both attempts and does not call again for a retry without budget", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      ...options,
      reserveMicros: 100,
    });
    const create = vi
      .fn()
      .mockResolvedValue(
        recordedResponse("end_turn", [{ type: "text", text: "not json" }]),
      );

    await expect(analyzeGoverned(governance, create)).rejects.toMatchObject({
      message: "AI execution failed.",
      runBudgetExceeded: true,
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "run_budget_exceeded" },
    );
  });

  it("does not report success when the caller swallows the budget stop", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, {
      ...options,
      reserveMicros: 1,
    });
    const operation = vi.fn(async (events) => {
      await events.recordModelUsage(usage);
      try {
        await events.beforeModelCall();
      } catch {
        // The run boundary must still know that it ran out of budget.
      }
      return { documentType: "order" };
    });

    await expect(governance.execute(context, operation)).rejects.toThrow(
      "AI execution failed.",
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "run_budget_exceeded" },
    );
  });

  it.each(["max_tokens", "model_context_window_exceeded"])(
    "pays once for an answer cut by %s and records it as truncated",
    async (stopReason) => {
      const store = fakeStore();
      const governance = createAiRunGovernance(store, options);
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
    const governance = createAiRunGovernance(store, options);
    const create = vi.fn().mockResolvedValue(lookupRequest);

    await expect(analyzeGoverned(governance, create)).rejects.toThrow();

    expect(create).toHaveBeenCalledTimes(4);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "too_many_turns" },
    );
  });
});

describe("AI run failure categories", () => {
  it.each(claudeAnalysisErrorKinds)(
    "records %s as the error kind and rethrows the same failure",
    async (kind) => {
      const store = fakeStore();
      const governance = createAiRunGovernance(store, options);
      const failure = new ClaudeAnalysisError(kind, {
        status: 429,
        requestId: "req_synthetic",
      });
      const operation = vi.fn().mockRejectedValue(failure);

      await expect(governance.execute(context, operation)).rejects.toBe(
        failure,
      );
      expect(operation).toHaveBeenCalledTimes(1);
      expect(store.finish).toHaveBeenCalledWith(
        "33333333-3333-4333-8333-333333333333",
        { status: "failed", errorKind: kind },
      );
    },
  );

  it("records a failed customer lookup as tool_failed, with one call", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
    const create = vi.fn().mockResolvedValue(lookupRequest);

    await expect(
      analyzeGoverned(governance, create, {
        findByCnpj: vi
          .fn()
          .mockRejectedValue(new Error("PRIVATE_DATABASE_DETAIL")),
        searchByName: vi.fn(),
      }),
    ).rejects.toMatchObject({ kind: "tool_failed" });

    expect(create).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "tool_failed" },
    );
    expect(JSON.stringify(store.finish.mock.calls)).not.toContain("PRIVATE");
  });

  it("does not repeat an answer with an unexpected stop reason", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);
    const create = vi
      .fn()
      .mockResolvedValue(recordedResponse("pause_turn", []));

    await expect(analyzeGoverned(governance, create)).rejects.toMatchObject({
      kind: "invalid_output",
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "failed", errorKind: "invalid_output" },
    );
  });
});

describe("the budget check made before a PDF is stored", () => {
  const caller = { userId: context.userId };

  it("asks with the same limit and reservation and opens no run", async () => {
    const store = fakeStore();

    await createAiRunGovernance(store, options).assertCanStart(caller);

    expect(store.checkBudget).toHaveBeenCalledWith({
      ...caller,
      purpose: "document_triage",
      reserveMicros: 1_000_000,
      limitMicros: 18_000_000,
    });
    expect(store.openWithinBudget).not.toHaveBeenCalled();
  });

  it("refuses when no run fits", async () => {
    const store = fakeStore();
    store.checkBudget.mockResolvedValue("refused");

    await expect(
      createAiRunGovernance(store, options).assertCanStart(caller),
    ).rejects.toBeInstanceOf(SpendLimitError);
  });

  it("fails closed, without the storage detail, when it cannot read", async () => {
    const store = fakeStore();
    store.checkBudget.mockRejectedValue(
      new Error("database connection details"),
    );

    await expect(
      createAiRunGovernance(store, options).assertCanStart(caller),
    ).rejects.toThrow("AI execution failed.");
  });
});

describe("a response from another model", () => {
  async function recordFrom(model: string) {
    const logger = { warn: vi.fn() };
    const store = fakeStore();
    const governance = createAiRunGovernance(store, { ...options, logger });

    await governance.execute(context, async (events) => {
      await events.recordModelUsage({ ...usage, model });
      return { documentType: "order" };
    });

    return { logger, store };
  }

  it("is priced all the same and reported with both model names only", async () => {
    const { logger, store } = await recordFrom("synthetic-other-model");

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toEqual({
      code: "AI_MODEL_PRICE_MISMATCH",
      configuredModel: "synthetic-model",
      responseModel: "synthetic-other-model",
    });
    // 4,120 x 4 plus 310 x 20, with the configured prices.
    expect(store.recordUsage).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      expect.objectContaining({ estimatedCostMicros: 22_680 }),
    );
    expect(store.finish).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      { status: "completed", errorKind: null },
    );
  });

  it.each(["synthetic-model", "synthetic-model-20260101"])(
    "is not reported for %s",
    async (model) => {
      const { logger } = await recordFrom(model);

      expect(logger.warn).not.toHaveBeenCalled();
    },
  );
});

it("requires recorded activity before calls, including the retry", async () => {
  const store = fakeStore();
  const governance = createAiRunGovernance(store, options);
  const operation = vi
    .fn()
    .mockImplementationOnce(async (events) => {
      await events.beforeModelCall();
      await events.beforeModelCall();
      throw new InvalidStructuredOutputError();
    })
    .mockImplementationOnce(async (events) => {
      await events.beforeModelCall();
      return "synthetic result";
    });
  await expect(governance.execute(context, operation)).resolves.toBe(
    "synthetic result",
  );
  expect(
    store.recordStep.mock.calls.filter(
      ([, step]) => step.summary === "Authorized a model call.",
    ),
  ).toHaveLength(3);
});

it("stops before the provider if recording model-call activity fails", async () => {
  const store = fakeStore();
  store.recordStep
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Run already abandoned."));
  const governance = createAiRunGovernance(store, options);
  const create = vi.fn();
  await expect(analyzeGoverned(governance, create)).rejects.toThrow(
    "AI execution failed.",
  );
  expect(create).not.toHaveBeenCalled();
});

it("does not start a paid call when the worker resumes with expired activity", async () => {
  const store = fakeStore();
  const time = vi.spyOn(Date, "now").mockReturnValue(1_000);
  store.recordStep.mockImplementation((_id, step) => {
    if (step.summary === "Authorized a model call.")
      time.mockReturnValue(601_001);
    return Promise.resolve();
  });
  const create = vi.fn().mockResolvedValue(lookupRequest);
  await expect(
    analyzeGoverned(createAiRunGovernance(store, options), create),
  ).rejects.toThrow("AI execution failed.");
  expect(create).not.toHaveBeenCalled();
});

describe("the purpose of a run", () => {
  const reported =
    "The model reported instructions to the system in the document.";
  const instructionStep = {
    kind: "conclusion",
    toolName: null,
    summary: reported,
    allowed: null,
  };
  const reportedInstruction = (result: unknown) =>
    (result as { maliciousInstruction: boolean }).maliciousInstruction;

  it("is passed to the store when the run is checked and opened", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);

    await governance.assertCanStart({
      userId: context.userId,
      purpose: "order_extraction",
    });
    await governance.execute({ ...context, purpose: "order_extraction" }, () =>
      Promise.resolve({}),
    );

    expect(store.checkBudget).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "order_extraction" }),
    );
    expect(store.openWithinBudget).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "order_extraction" }),
    );
  });

  it("stays document_triage when none is given", async () => {
    const store = fakeStore();
    const governance = createAiRunGovernance(store, options);

    await governance.assertCanStart({ userId: context.userId });
    await governance.execute(context, () => Promise.resolve({}));

    expect(store.checkBudget).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "document_triage" }),
    );
    expect(store.openWithinBudget).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "document_triage" }),
    );
  });

  it("records the fixed step when the result reports an instruction", async () => {
    const store = fakeStore();

    await createAiRunGovernance(store, options).execute(
      context,
      () => Promise.resolve({ maliciousInstruction: true }),
      { reportedInstruction },
    );

    expect(store.recordStep).toHaveBeenCalledWith(
      expect.any(String),
      instructionStep,
    );
  });

  it("records no such step otherwise", async () => {
    const store = fakeStore();
    const asked = vi.fn(reportedInstruction);

    await createAiRunGovernance(store, options).execute(
      context,
      () => Promise.resolve({ maliciousInstruction: false }),
      { reportedInstruction: asked },
    );

    expect(asked).toHaveBeenCalledTimes(1);
    expect(store.recordStep).not.toHaveBeenCalledWith(
      expect.any(String),
      instructionStep,
    );
  });
});
