export class UnsupportedCacheUsageError extends Error {
  constructor() {
    super("AI usage includes unsupported cache tokens.");
  }
}

import { AiSpendLimitError } from "./ai-errors.js";

export { AiSpendLimitError as SpendLimitError };

export function assertSpendAvailable(
  spentMicros: number,
  limitMicros: number,
  hasUnpricedUsage: boolean,
): void {
  if (
    !Number.isSafeInteger(spentMicros) ||
    spentMicros < 0 ||
    !Number.isSafeInteger(limitMicros) ||
    limitMicros <= 0
  ) {
    throw new Error("AI spending configuration is invalid.");
  }
  if (hasUnpricedUsage) throw new UnsupportedCacheUsageError();
  if (spentMicros >= limitMicros) throw new AiSpendLimitError();
}
