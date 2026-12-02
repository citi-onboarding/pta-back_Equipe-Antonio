import { AiSpendLimitError } from "./ai-errors.js";

export { AiSpendLimitError as SpendLimitError };

/**
 * The admission rule: what is already spent or reserved, plus the reservation of
 * one more run, fits the limit.
 */
export function hasRoomForRun(
  committedMicros: number,
  reserveMicros: number,
  limitMicros: number,
): boolean {
  if (
    !Number.isSafeInteger(committedMicros) ||
    committedMicros < 0 ||
    !Number.isSafeInteger(reserveMicros) ||
    reserveMicros <= 0 ||
    !Number.isSafeInteger(limitMicros) ||
    limitMicros <= 0
  ) {
    throw new Error("AI spending configuration is invalid.");
  }
  return BigInt(committedMicros) + BigInt(reserveMicros) <= BigInt(limitMicros);
}
