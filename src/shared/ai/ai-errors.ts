export class AiSpendLimitError extends Error {
  constructor() {
    super("AI spending limit reached.");
  }
}

/** The run has spent its reservation; no further model call may be made. */
export class RunBudgetExceededError extends Error {
  constructor() {
    super("AI run budget exceeded.");
  }
}

export const claudeAnalysisErrorKinds = [
  "refusal",
  "invalid_output",
  "unknown_tool",
  "truncated",
  "too_many_tool_calls",
  "too_many_turns",
  "tool_failed",
  "auth",
  "forbidden",
  "not_found",
  "rate_limited",
  "timeout",
  "connection",
  "bad_request",
  "provider_error",
  "unexpected",
] as const;

export type ClaudeAnalysisErrorKind = (typeof claudeAnalysisErrorKinds)[number];

// The request ID is copied from a response header into the logs, so only a
// plain identifier is kept.
const requestIdPattern = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * A failed document analysis. It carries only a category, the HTTP status and
 * the provider request ID. It never carries the provider message or the
 * original error (`cause`), because the message can quote part of the request.
 */
export class ClaudeAnalysisError extends Error {
  readonly status: number | undefined;
  readonly requestId: string | undefined;

  constructor(
    public readonly kind: ClaudeAnalysisErrorKind,
    details: {
      status?: number | undefined;
      requestId?: string | null | undefined;
    } = {},
  ) {
    super("Document analysis failed.");
    this.status = details.status;
    this.requestId =
      typeof details.requestId === "string" &&
      requestIdPattern.test(details.requestId)
        ? details.requestId
        : undefined;
  }
}
