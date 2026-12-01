export class AiSpendLimitError extends Error {
  constructor() {
    super("AI spending limit reached.");
  }
}
