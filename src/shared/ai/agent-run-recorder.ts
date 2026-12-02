import { ClaudeAnalysisError } from "./ai-errors.js";
import { assertSpendAvailable, SpendLimitError } from "./spend-guard.js";
import { InvalidStructuredOutputError } from "./structured-output.js";
import { createToolGuard } from "./tool-guard.js";

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export interface AiPrices {
  inputPerMtokMicros: number;
  outputPerMtokMicros: number;
  cacheWritePerMtokMicros: number;
  cacheReadPerMtokMicros: number;
}

export class AiRunExecutionError extends Error {
  constructor() {
    super("AI execution failed.");
  }
}

export interface AiModelUsage extends ModelUsage {
  model: string;
}

export interface AiRunEvents {
  recordModelUsage(usage: AiModelUsage): Promise<void>;
  authorizeTool(name: string, declared: boolean): Promise<boolean>;
}

export interface AgentRunStore {
  spending(): Promise<{ estimatedSpentMicros: number }>;
  open(input: {
    documentId: string;
    userId: string;
    purpose: string;
    status: "running" | "refused";
    errorKind: string | null;
  }): Promise<string>;
  recordUsage(
    id: string,
    usage: AiModelUsage & { estimatedCostMicros: number },
  ): Promise<void>;
  recordStep(
    id: string,
    step: {
      kind: string;
      toolName: string | null;
      summary: string;
      allowed: boolean | null;
    },
  ): Promise<void>;
  finish(
    id: string,
    result: { status: "completed" | "failed"; errorKind: string | null },
  ): Promise<void>;
}

export function createAiRunGovernance(
  store: AgentRunStore,
  options: { prices: AiPrices; spendLimitMicros: number },
) {
  return {
    execute: async (
      context: { documentId: string; userId: string },
      operation: (events: AiRunEvents) => Promise<unknown>,
    ): Promise<unknown> => {
      let spending: Awaited<ReturnType<AgentRunStore["spending"]>>;
      try {
        spending = await store.spending();
      } catch {
        throw new AiRunExecutionError();
      }
      try {
        assertSpendAvailable(
          spending.estimatedSpentMicros,
          options.spendLimitMicros,
        );
      } catch (error) {
        if (error instanceof SpendLimitError) {
          try {
            await store.open({
              ...context,
              purpose: "document_triage",
              status: "refused",
              errorKind: "spend_limit",
            });
          } catch {
            throw new AiRunExecutionError();
          }
        }
        throw error;
      }

      let id: string;
      try {
        id = await store.open({
          ...context,
          purpose: "document_triage",
          status: "running",
          errorKind: null,
        });
      } catch {
        throw new AiRunExecutionError();
      }
      const failureState = {
        deniedTool: false,
        recordingFailed: false,
        invalidUsage: false,
      };
      function assertNoFatalEvent() {
        if (
          failureState.deniedTool ||
          failureState.recordingFailed ||
          failureState.invalidUsage
        ) {
          throw new AiRunExecutionError();
        }
      }
      async function recordLifecycleStep(step: {
        kind: string;
        toolName: string | null;
        summary: string;
        allowed: boolean | null;
      }) {
        try {
          await store.recordStep(id, step);
        } catch {
          failureState.recordingFailed = true;
          throw new AiRunExecutionError();
        }
      }
      const guard = createToolGuard(
        "document_triage",
        ["findCustomerByCnpj", "searchCustomers"],
        async (decision) => {
          await recordLifecycleStep({
            ...decision,
            summary: decision.allowed
              ? "Checked a permitted local source."
              : "Denied an undeclared tool.",
          });
          if (!decision.allowed) failureState.deniedTool = true;
        },
      );
      const events: AiRunEvents = {
        async recordModelUsage(usage) {
          let estimatedCostMicros: number;
          try {
            estimatedCostMicros = calculateEstimatedCostMicros(
              usage,
              options.prices,
            );
          } catch (error) {
            failureState.invalidUsage = true;
            throw error;
          }
          try {
            await store.recordUsage(id, { ...usage, estimatedCostMicros });
          } catch {
            failureState.recordingFailed = true;
            throw new AiRunExecutionError();
          }
        },
        authorizeTool: (name, declared) => guard.authorize(name, declared),
      };

      try {
        await recordLifecycleStep({
          kind: "reading",
          toolName: null,
          summary: "Started reading the submitted document.",
          allowed: null,
        });
        let result: unknown;
        try {
          result = await operation(events);
        } catch (error) {
          assertNoFatalEvent();
          if (!(error instanceof InvalidStructuredOutputError)) throw error;
          result = await operation(events);
        }
        assertNoFatalEvent();
        await recordLifecycleStep({
          kind: "conclusion",
          toolName: null,
          summary: "Completed the provisional analysis.",
          allowed: null,
        });
        try {
          await store.finish(id, { status: "completed", errorKind: null });
        } catch {
          failureState.recordingFailed = true;
          throw new AiRunExecutionError();
        }
        return result;
      } catch (error) {
        // Neither is repeated: the same call would fail again and cost twice.
        const stoppedKind =
          error instanceof ClaudeAnalysisError &&
          (error.kind === "truncated" || error.kind === "too_many_turns")
            ? error.kind
            : undefined;
        const errorKind = failureState.recordingFailed
          ? "recording_error"
          : failureState.invalidUsage
            ? "invalid_usage"
            : error instanceof InvalidStructuredOutputError
              ? "invalid_output"
              : failureState.deniedTool
                ? "unknown_tool"
                : (stoppedKind ?? "unexpected");
        try {
          await store.finish(id, { status: "failed", errorKind });
        } catch {
          // The opened run remains visibly unfinished when storage is unavailable.
        }
        if (
          !failureState.recordingFailed &&
          error instanceof InvalidStructuredOutputError
        ) {
          throw error;
        }
        throw new AiRunExecutionError();
      }
    },
  };
}

export function calculateEstimatedCostMicros(
  usage: ModelUsage,
  prices: AiPrices,
): number {
  const parts = [
    [usage.inputTokens, prices.inputPerMtokMicros],
    [usage.outputTokens, prices.outputPerMtokMicros],
    [usage.cacheCreationInputTokens, prices.cacheWritePerMtokMicros],
    [usage.cacheReadInputTokens, prices.cacheReadPerMtokMicros],
  ] as const;
  const invalid = parts.some(
    ([tokens, price]) =>
      !Number.isSafeInteger(tokens) ||
      tokens < 0 ||
      !Number.isSafeInteger(price) ||
      price <= 0,
  );
  if (invalid) throw new AiRunExecutionError();
  const numerator = parts.reduce(
    (total, [tokens, price]) => total + BigInt(tokens) * BigInt(price),
    0n,
  );
  const micros = (numerator + 999_999n) / 1_000_000n;
  if (micros > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AiRunExecutionError();
  }
  return Number(micros);
}
