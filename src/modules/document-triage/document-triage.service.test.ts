import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
import type { DocumentTriageRepository } from "./document-triage.repository.js";
import {
  createDocumentTriageService,
  type DocumentTriageAnalyzer,
} from "./document-triage.service.js";

const userId = "00000000-0000-4000-8000-000000000001";
const resultFault = "A triage result did not match its schema.";

/** A stored row whose id breaks the result schema: a server-side defect. */
function setup(outcome: () => Promise<unknown>) {
  const repository = {
    begin: vi.fn().mockResolvedValue({
      id: "not-a-uuid",
      fileName: "private-file-name.pdf",
      createdAt: new Date("2026-12-06T12:00:00.000Z"),
    }),
    finishClassified: vi.fn().mockResolvedValue(undefined),
    finishUnreadable: vi.fn().mockResolvedValue(undefined),
    finishFailed: vi.fn().mockResolvedValue(undefined),
  } as unknown as DocumentTriageRepository;
  const events = {
    beforeModelCall: vi.fn().mockResolvedValue(undefined),
    recordModelUsage: vi.fn().mockResolvedValue(undefined),
    authorizeTool: vi.fn().mockResolvedValue(true),
  };
  const analyzer = {
    analyze: vi.fn<DocumentTriageAnalyzer["analyze"]>(outcome),
  };
  const service = createDocumentTriageService(
    repository,
    {
      analyzer,
      governance: {
        assertCanStart: vi.fn().mockResolvedValue(undefined),
        execute: vi.fn(
          (_context, operation: (events: AiRunEvents) => Promise<unknown>) =>
            operation(events),
        ),
      },
      customers: {
        findByCnpj: vi.fn().mockResolvedValue([]),
        searchByName: vi.fn().mockResolvedValue([]),
      },
    },
    { warn: vi.fn() },
  );
  const classify = () =>
    service.classify(
      {
        content: Buffer.from("%PDF-synthetic"),
        fileName: "private-file-name.pdf",
        pageCount: 1,
      },
      { id: userId, role: "SELLER" },
      new Date("2026-12-06T12:00:00.000Z"),
    );
  return { repository, classify };
}

async function expectResultFault(run: () => Promise<unknown>) {
  const error: unknown = await run().then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(ZodError);
  expect((error as Error).message).toBe(resultFault);
  expect((error as Error).cause).toBeUndefined();
}

describe("document triage result validation", () => {
  it("fails with a fixed server error, not a ZodError, on an unreadable result", async () => {
    const { repository, classify } = setup(() =>
      Promise.resolve({ kind: "unreadable" }),
    );
    await expectResultFault(classify);
    expect(repository.finishUnreadable).not.toHaveBeenCalled();
  });

  it("fails with a fixed server error, not a ZodError, on a failed result", async () => {
    const { repository, classify } = setup(() =>
      Promise.reject(new Error("synthetic provider failure")),
    );
    await expectResultFault(classify);
    expect(repository.finishFailed).not.toHaveBeenCalled();
  });

  it("falls back to the failed result and its fixed error on a classified result", async () => {
    const { repository, classify } = setup(() =>
      Promise.resolve({
        kind: "classified",
        documentType: "other",
        reason: "Synthetic reason.",
        customerCnpj: null,
        customerSearch: null,
      }),
    );
    await expectResultFault(classify);
    expect(repository.finishClassified).not.toHaveBeenCalled();
    expect(repository.finishFailed).not.toHaveBeenCalled();
  });
});
