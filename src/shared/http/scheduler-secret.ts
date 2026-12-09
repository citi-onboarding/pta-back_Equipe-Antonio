import { createHash, timingSafeEqual } from "node:crypto";

export const SCHEDULER_SECRET_HEADER = "X-Sync-Secret";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function matchesSchedulerSecret(
  provided: string | undefined,
  expected: string | undefined,
): boolean {
  if (expected === undefined || provided === undefined) return false;
  return timingSafeEqual(digest(provided), digest(expected));
}
