import Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, Tool } from "@anthropic-ai/sdk/resources/messages";

import { ClaudeAnalysisError } from "./ai-errors.js";
import type { AiRunEvents } from "./ai-run-events.js";
import { InvalidStructuredOutputError } from "./structured-output.js";

// Reasoning cannot be turned off on this model and counts inside max_tokens, so
// a small limit cuts the answer before the JSON. This is the value the API
// reference recommends for a call without streaming.
const MAX_OUTPUT_TOKENS = 16_000;

// Classified by the type of the SDK error, never by its message. The order
// matters: a timeout is also a connection error, and a server error is any 5xx.
export function providerFailure(error: unknown): ClaudeAnalysisError {
  const details: { status?: number; requestId?: string } = {};
  if (error instanceof Anthropic.APIError) {
    if (typeof error.status === "number") details.status = error.status;
    if (typeof error.requestID === "string") {
      details.requestId = error.requestID;
    }
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new ClaudeAnalysisError("auth", details);
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new ClaudeAnalysisError("forbidden", details);
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new ClaudeAnalysisError("not_found", details);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ClaudeAnalysisError("rate_limited", details);
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ClaudeAnalysisError("timeout", details);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ClaudeAnalysisError("connection", details);
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new ClaudeAnalysisError("bad_request", details);
  }
  if (
    error instanceof Anthropic.APIError &&
    error.status !== undefined &&
    error.status >= 500
  ) {
    return new ClaudeAnalysisError("provider_error", details);
  }
  return new ClaudeAnalysisError("unexpected", details);
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
}

// A fixed text: the model corrects the argument on its next call, and nothing
// the model sent is echoed back.
export const invalidToolInput: ToolOutcome = {
  content: "Invalid input for this tool.",
  isError: true,
};

// A failed lookup keeps its category and nothing of the original error.
export async function readLocal<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new ClaudeAnalysisError("tool_failed");
  }
}

export interface ClaudeModelOptions {
  model: string;
  effort: "low" | "medium";
  timeoutMs: number;
}

/**
 * Reads one PDF with the declared read-only tools and returns the parsed JSON of
 * the final answer, which the caller still has to validate.
 */
export async function runClaudeToolLoop(
  client: Pick<Anthropic, "messages">,
  options: ClaudeModelOptions,
  {
    content,
    instructions,
    tools,
    outputSchema,
    events,
    callTool,
  }: {
    content: Buffer;
    instructions: string;
    tools: Tool[];
    outputSchema: Record<string, unknown>;
    events: AiRunEvents;
    callTool: (name: string, input: unknown) => Promise<ToolOutcome>;
  },
): Promise<unknown> {
  const messages: MessageParam[] = [
    {
      role: "user",
      content: [
        {
          type: "document",
          // A fixed title: the file name is text from the user and is never
          // sent to the model.
          title: "Submitted PDF",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: content.toString("base64"),
          },
          // From the second call of the tool loop, and in the retry, the PDF
          // is read from the cache at a fraction of the input price.
          cache_control: { type: "ephemeral" },
        },
        {
          type: "text",
          text: instructions,
        },
      ],
    },
  ];

  for (let turn = 0; turn < 4; turn += 1) {
    // Outside the try below: a refusal here is not a provider failure.
    const assertCurrent = await events.beforeModelCall();
    assertCurrent?.();
    let response;
    try {
      response = await client.messages.create(
        {
          model: options.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          messages,
          tools,
          tool_choice: { type: "auto" },
          output_config: {
            effort: options.effort,
            format: { type: "json_schema", schema: outputSchema },
          },
        },
        { timeout: options.timeoutMs, maxRetries: 0 },
      );
    } catch (error) {
      throw providerFailure(error);
    }

    await events.recordModelUsage({
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
      cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
    });

    // The call was paid for and its usage is recorded above. A cut-off
    // answer is not repeated: it would be cut off again and cost twice.
    if (
      response.stop_reason === "max_tokens" ||
      response.stop_reason === "model_context_window_exceeded"
    ) {
      throw new ClaudeAnalysisError("truncated");
    }
    if (response.stop_reason === "refusal") {
      throw new ClaudeAnalysisError("refusal");
    }
    const uses = response.content.filter((block) => block.type === "tool_use");
    if (uses.length > 0) {
      if (uses.length > 4) {
        throw new ClaudeAnalysisError("too_many_tool_calls");
      }
      const results = [];
      for (const use of uses) {
        const declared = tools.some((tool) => tool.name === use.name);
        const allowed = await events.authorizeTool(use.name, declared);
        if (!declared || !allowed) {
          throw new ClaudeAnalysisError("unknown_tool");
        }
        const outcome = await callTool(use.name, use.input);
        results.push({
          type: "tool_result" as const,
          tool_use_id: use.id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        });
      }
      // The answer goes back exactly as the API returned it. Reasoning
      // blocks (and any block type added later) must not be edited, so the
      // history is never rebuilt block by block.
      messages.push({ role: "assistant", content: response.content });
      messages.push({ role: "user", content: results });
      continue;
    }

    // An answer that did not end normally is not asked for again. Only a
    // final text that is not the expected JSON is.
    if (
      response.stop_reason !== "end_turn" &&
      response.stop_reason !== "stop_sequence"
    ) {
      throw new ClaudeAnalysisError("invalid_output");
    }
    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new InvalidStructuredOutputError();
    }
  }
  // Four calls ended with a tool request each. Repeating this would cost
  // the same again with no better chance, so it is not an invalid output.
  throw new ClaudeAnalysisError("too_many_turns");
}
