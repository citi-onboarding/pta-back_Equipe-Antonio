export class InvalidStructuredOutputError extends Error {
  constructor() {
    super("AI structured output is invalid.");
  }
}
