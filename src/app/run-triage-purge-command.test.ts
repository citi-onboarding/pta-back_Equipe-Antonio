import { expect, it, vi } from "vitest";

import { captureLog } from "../../tests/support/captured-log.js";
import { runTriagePurgeCommand } from "./run-triage-purge-command.js";

it("runs the purge and reports only timestamp and count", async () => {
  const at = new Date("2027-03-08T03:00:00.000Z");
  const purge = vi.fn().mockResolvedValue(2);
  const write = vi.fn();
  const log = captureLog();

  const count = await runTriagePurgeCommand({
    purge,
    now: () => at,
    log: log.logger,
    write,
  });

  expect(count).toBe(2);
  expect(purge).toHaveBeenCalledExactlyOnceWith(at);
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "2027-03-08T03:00:00.000Z: purged 2 triage PDFs.",
  );
  const output = log.output();
  expect(output).toContain('"purged":2');
  expect(output).toContain('"at":"2027-03-08T03:00:00.000Z"');
  expect(output).not.toContain("fileName");
  expect(output).not.toContain("content");
});
