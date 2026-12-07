/**
 * A database or BigInt sum as a JSON number. A sum beyond 2^53 − 1 throws,
 * so the client gets a generic 500 instead of an inexact figure.
 */
export function exactInteger(value: bigint): number {
  const integer = Number(value);
  if (!Number.isSafeInteger(integer))
    throw new RangeError("A sum exceeds the safe integer range.");
  return integer;
}
