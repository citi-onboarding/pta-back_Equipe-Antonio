import type { Logger } from "pino";

import { ClaudeAnalysisError, RunBudgetExceededError } from "./ai-errors.js";
import {
  AI_RUN_INACTIVITY_MS,
  type AiModelUsage,
  type AiRunEvents,
} from "./ai-run-events.js";
import { SpendLimitError } from "./spend-guard.js";
import { InvalidStructuredOutputError } from "./structured-output.js";
import { createToolGuard, toolsFor, type AiRunPurpose } from "./tool-guard.js";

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
  /** `runBudgetExceeded`: the run stopped for having spent its reservation. */
  constructor(readonly runBudgetExceeded = false) {
    super("AI execution failed.");
  }
}

export interface AgentRunStore {
  /**
   * The same rule and recovery without opening a run, for before a PDF
   * is stored. A refusal is recorded without a document.
   */
  checkBudget(input: {
    userId: string;
    purpose: string;
    reserveMicros: number;
    limitMicros: number;
  }): Promise<"fits" | "refused">;
  /**
   * In one serialized step: opens the run holding its reservation when it fits
   * the limit, and records it as refused when it does not.
   */
  openWithinBudget(input: {
    documentId: string;
    userId: string;
    purpose: string;
    reserveMicros: number;
    limitMicros: number;
  }): Promise<{ status: "running"; id: string } | { status: "refused" }>;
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
  /**
   * Releases the reservation, unless `heldMicros` says how much the run must keep
   * counting because a received usage could not be added to its cost.
   */
  finish(
    id: string,
    result: {
      status: "completed" | "failed";
      errorKind: string | null;
      heldMicros?: number;
    },
  ): Promise<void>;
}

export function createAiRunGovernance(
  store: AgentRunStore,
  options: {
    /** The configured model, whose prices are the ones below. */
    model: string;
    prices: AiPrices;
    spendLimitMicros: number;
    reserveMicros: number;
    logger: Pick<Logger, "warn">;
    purpose?: AiRunPurpose;
  },
) {
  const defaultPurpose: AiRunPurpose = options.purpose ?? "document_triage";
  return {
    /**
     * Asked before a document is stored. It does not replace the check made when
     * the run is opened, which is the serialized one.
     */
    assertCanStart: async (context: {
      userId: string;
      purpose?: AiRunPurpose;
    }): Promise<void> => {
      let outcome: Awaited<ReturnType<AgentRunStore["checkBudget"]>>;
      try {
        outcome = await store.checkBudget({
          ...context,
          purpose: context.purpose ?? defaultPurpose,
          reserveMicros: options.reserveMicros,
          limitMicros: options.spendLimitMicros,
        });
      } catch {
        throw new AiRunExecutionError();
      }
      if (outcome === "refused") throw new SpendLimitError();
    },
    execute: async (
      context: { documentId: string; userId: string; purpose?: AiRunPurpose },
      operation: (events: AiRunEvents) => Promise<unknown>,
      checks: {
        /** Whether the validated result says the document gave instructions. */
        reportedInstruction?: (result: unknown) => boolean;
      } = {},
    ): Promise<unknown> => {
      const purpose = context.purpose ?? defaultPurpose;
      let admission: Awaited<ReturnType<AgentRunStore["openWithinBudget"]>>;
      try {
        admission = await store.openWithinBudget({
          ...context,
          purpose,
          reserveMicros: options.reserveMicros,
          limitMicros: options.spendLimitMicros,
        });
      } catch {
        throw new AiRunExecutionError();
      }
      if (admission.status === "refused") throw new SpendLimitError();
      const id = admission.id;
      // Both attempts of the run add up here.
      let runCostMicros = 0;
      const failureState = {
        deniedTool: false,
        recordingFailed: false,
        invalidUsage: false,
        budgetExceeded: false,
        // A response was received and its usage is not in the recorded cost.
        usageUncounted: false,
      };
      function assertNoFatalEvent() {
        if (
          failureState.deniedTool ||
          failureState.recordingFailed ||
          failureState.invalidUsage ||
          failureState.budgetExceeded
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
        purpose,
        toolsFor(purpose),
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
        // Checked before a call, never after one: an answer already paid for is
        // not thrown away.
        async beforeModelCall() {
          if (runCostMicros >= options.reserveMicros) {
            failureState.budgetExceeded = true;
            throw new RunBudgetExceededError();
          }
          const startedAt = Date.now();
          await recordLifecycleStep({
            kind: "reading",
            toolName: null,
            summary: "Authorized a model call.",
            allowed: null,
          });
          return () => {
            const elapsed = Date.now() - startedAt;
            if (elapsed < 0 || elapsed >= AI_RUN_INACTIVITY_MS) {
              throw new AiRunExecutionError();
            }
          };
        },
        async recordModelUsage(usage) {
          let estimatedCostMicros: number;
          try {
            estimatedCostMicros = calculateEstimatedCostMicros(
              usage,
              options.prices,
            );
          } catch (error) {
            failureState.invalidUsage = true;
            failureState.usageUncounted = true;
            throw error;
          }
          runCostMicros += estimatedCostMicros;
          // Priced all the same: refusing it would not undo the call.
          if (!usage.model.startsWith(options.model)) {
            options.logger.warn(
              {
                code: "AI_MODEL_PRICE_MISMATCH",
                configuredModel: options.model,
                responseModel: usage.model,
              },
              "Another model answered; the configured prices were applied.",
            );
          }
          try {
            await store.recordUsage(id, { ...usage, estimatedCostMicros });
          } catch {
            failureState.recordingFailed = true;
            failureState.usageUncounted = true;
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
          if (error instanceof ClaudeAnalysisError) throw error;
          assertNoFatalEvent();
          if (!(error instanceof InvalidStructuredOutputError)) throw error;
          result = await operation(events);
        }
        assertNoFatalEvent();
        // A fixed text: the words of the document are never recorded. It is the
        // model's report; nothing proves the reading did not follow it.
        if (checks.reportedInstruction?.(result)) {
          await recordLifecycleStep({
            kind: "conclusion",
            toolName: null,
            summary:
              "The model reported instructions to the system in the document.",
            allowed: null,
          });
        }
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
        const errorKind = failureState.recordingFailed
          ? "recording_error"
          : failureState.invalidUsage
            ? "invalid_usage"
            : failureState.budgetExceeded
              ? "run_budget_exceeded"
              : error instanceof InvalidStructuredOutputError
                ? "invalid_output"
                : failureState.deniedTool
                  ? "unknown_tool"
                  : error instanceof ClaudeAnalysisError
                    ? error.kind
                    : "unexpected";
        try {
          await store.finish(id, {
            status: "failed",
            errorKind,
            // The call is paid for either way: it must not leave the limit.
            ...(failureState.usageUncounted
              ? { heldMicros: Math.max(options.reserveMicros, runCostMicros) }
              : {}),
          });
        } catch {
          // The opened run remains visibly unfinished when storage is unavailable.
        }
        // A categorized failure goes on as it is, so that the caller can log its
        // category, status and request ID. Anything else is reduced to one error.
        if (
          !failureState.recordingFailed &&
          (error instanceof InvalidStructuredOutputError ||
            error instanceof ClaudeAnalysisError)
        ) {
          throw error;
        }
        throw new AiRunExecutionError(
          failureState.budgetExceeded && !failureState.recordingFailed,
        );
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
