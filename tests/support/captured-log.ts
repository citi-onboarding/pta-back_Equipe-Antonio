import { Writable } from "node:stream";

import { expect, vi } from "vitest";

import { createLogger } from "../../src/shared/logging/logger.js";

/**
 * A real application logger whose JSON lines stay in memory, so a test reads
 * what production would write, after pino serializes the error with its
 * causes, and not only the object handed to `log.error`.
 */
export function captureLog() {
  let output = "";
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  const logger = createLogger({ LOG_LEVEL: "info" }, destination);
  const error = vi.spyOn(logger, "error");
  return { logger, error, output: () => output };
}

export type CapturedLog = ReturnType<typeof captureLog>;

const responseFault = "A response did not match its schema.";
const machineFields = new Set(["hostname", "pid", "time"]);

/**
 * Asserts that a response that broke its schema was logged once, as written
 * by the real logger, with the fixed message, no cause and none of the given
 * fragments. The machine fields pino adds to every line (hostname, pid, time)
 * are left out of the search, so a host name cannot make the test flaky.
 * Another fixed message can be given for a result checked before the router.
 */
export function expectOneSafeResponseFault(
  log: CapturedLog,
  forbidden: readonly string[],
  message: string = responseFault,
) {
  const entries = log
    .output()
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const written = JSON.stringify(
    entries.map((entry) =>
      Object.fromEntries(
        Object.entries(entry).filter(([key]) => !machineFields.has(key)),
      ),
    ),
  );
  for (const fragment of forbidden) {
    expect(written).not.toContain(fragment);
  }
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    level: 50,
    err: { type: "Error", message },
  });
  expect(log.error).toHaveBeenCalledOnce();
  const { err } = log.error.mock.calls[0]?.[0] as { err: Error };
  expect(err.message).toBe(message);
  expect(err.cause).toBeUndefined();
}
