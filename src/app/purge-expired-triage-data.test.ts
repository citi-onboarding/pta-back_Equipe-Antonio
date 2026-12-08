import { expect, it, vi } from "vitest";

import { purgeExpiredTriageData } from "./purge-expired-triage-data.js";

it("clears expired PDF line text before PDF bytes and counts only PDFs", async () => {
  const now = new Date("2027-03-08T03:00:00.000Z");
  const calls: string[] = [];
  const imports = {
    purgeExpiredPrintedText: vi.fn(() => {
      calls.push("text");
      return Promise.resolve(3);
    }),
  };
  const documents = {
    purgeExpired: vi.fn(() => {
      calls.push("pdf");
      return Promise.resolve(2);
    }),
  };

  await expect(
    purgeExpiredTriageData({ documents, imports }, now),
  ).resolves.toBe(2);
  expect(calls).toEqual(["text", "pdf"]);
  expect(imports.purgeExpiredPrintedText).toHaveBeenCalledExactlyOnceWith(now);
  expect(documents.purgeExpired).toHaveBeenCalledExactlyOnceWith(now);
});

it("does not purge PDF bytes when printed text cleanup fails", async () => {
  const documents = { purgeExpired: vi.fn() };
  const imports = {
    purgeExpiredPrintedText: vi.fn().mockRejectedValue(new Error("database")),
  };

  await expect(
    purgeExpiredTriageData({ documents, imports }, new Date()),
  ).rejects.toThrow("database");
  expect(documents.purgeExpired).not.toHaveBeenCalled();
});
