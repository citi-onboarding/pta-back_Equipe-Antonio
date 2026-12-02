export class AiSpendLimitError extends Error {
  constructor() {
    super("AI spending limit reached.");
  }
}

export class ClaudeAnalysisError extends Error {
  constructor(
    public readonly kind:
      | "refusal"
      | "invalid_output"
      | "unknown_tool"
      | "truncated"
      | "unavailable",
  ) {
    super("Document analysis failed.");
  }
}
