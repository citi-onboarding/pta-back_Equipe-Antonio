import { AiSpendLimitError } from "./ai-errors.js";

export { AiSpendLimitError as SpendLimitError };

export function assertSpendAvailable(
  spentMicros: number,
  limitMicros: number,
): void {
  if (
    !Number.isSafeInteger(spentMicros) ||
    spentMicros < 0 ||
    !Number.isSafeInteger(limitMicros) ||
    limitMicros <= 0
  ) {
    throw new Error("AI spending configuration is invalid.");
  }
  if (spentMicros >= limitMicros) throw new AiSpendLimitError();
}
