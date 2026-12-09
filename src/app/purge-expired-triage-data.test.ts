import { expect, it, vi } from "vitest";

import { purgeExpiredTriageData } from "./purge-expired-triage-data.js";

it("clears expired PDF line text and proposal excerpts before PDF bytes and counts only PDFs", async () => {
  const now = new Date("2027-03-08T03:00:00.000Z");
  const calls: string[] = [];
  const imports = {
    purgeExpiredPrintedText: vi.fn(() => {
      calls.push("text");
      return Promise.resolve(3);
    }),
  };
  const proposals = {
    purgeExpiredEvidence: vi.fn(() => {
      calls.push("evidence");
      return Promise.resolve(4);
    }),
  };
  const documents = {
    purgeExpired: vi.fn(() => {
      calls.push("pdf");
      return Promise.resolve(2);
    }),
  };

  await expect(
    purgeExpiredTriageData({ documents, imports, proposals }, now),
  ).resolves.toBe(2);
  expect(calls).toEqual(["text", "evidence", "pdf"]);
  expect(proposals.purgeExpiredEvidence).toHaveBeenCalledExactlyOnceWith(now);
  expect(imports.purgeExpiredPrintedText).toHaveBeenCalledExactlyOnceWith(now);
  expect(documents.purgeExpired).toHaveBeenCalledExactlyOnceWith(now);
});

it("does not purge PDF bytes when printed text cleanup fails", async () => {
  const documents = { purgeExpired: vi.fn() };
  const imports = {
    purgeExpiredPrintedText: vi.fn().mockRejectedValue(new Error("database")),
  };
  const proposals = { purgeExpiredEvidence: vi.fn() };

  await expect(
    purgeExpiredTriageData({ documents, imports, proposals }, new Date()),
  ).rejects.toThrow("database");
  expect(proposals.purgeExpiredEvidence).not.toHaveBeenCalled();
  expect(documents.purgeExpired).not.toHaveBeenCalled();
});

it("does not purge PDF bytes when proposal excerpt cleanup fails", async () => {
  const documents = { purgeExpired: vi.fn() };
  const imports = { purgeExpiredPrintedText: vi.fn().mockResolvedValue(0) };
  const proposals = {
    purgeExpiredEvidence: vi.fn().mockRejectedValue(new Error("database")),
  };

  await expect(
    purgeExpiredTriageData({ documents, imports, proposals }, new Date()),
  ).rejects.toThrow("database");
  expect(documents.purgeExpired).not.toHaveBeenCalled();
});
