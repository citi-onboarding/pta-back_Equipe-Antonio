import { describe, expect, it, vi } from "vitest";
import { HttpProblem } from "../../shared/http/problem.js";

import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
import type { DocumentTriageRepository } from "./document-triage.repository.js";
import {
  createDocumentTriageService,
  type DocumentTriageAnalyzer,
} from "./document-triage.service.js";

const userId = "00000000-0000-4000-8000-000000000001";
const documentId = "00000000-0000-4000-8000-000000000002";

/** A stored row whose id breaks the result schema: a server-side defect. */
function setup(outcome: () => Promise<unknown>) {
  const repository = {
    begin: vi.fn().mockResolvedValue({
      id: documentId,
      fileName: null,
      createdAt: new Date("2026-12-06T12:00:00.000Z"),
    }),
    finishClassified: vi.fn().mockResolvedValue(undefined),
    finishUnreadable: vi.fn().mockResolvedValue(undefined),
    finishFailed: vi.fn().mockResolvedValue(undefined),
    failInvalidResult: vi.fn().mockResolvedValue(undefined),
  } as unknown as DocumentTriageRepository;
  const events = {
    beforeModelCall: vi.fn().mockResolvedValue(undefined),
    recordModelUsage: vi.fn().mockResolvedValue(undefined),
    authorizeTool: vi.fn().mockResolvedValue(true),
  };
  const analyzer = {
    analyze: vi.fn<DocumentTriageAnalyzer["analyze"]>(outcome),
  };
  const logger = { warn: vi.fn() };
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
    logger,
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
  return { repository, classify, logger };
}

async function expectResultFault({
  repository,
  classify,
  logger,
}: ReturnType<typeof setup>) {
  const error: unknown = await classify().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(HttpProblem);
  expect(error).toMatchObject({
    status: 500,
    message: "An unexpected error occurred.",
  });
  expect(
    logger.warn.mock.calls.filter(
      ([payload]) => payload.code === "TRIAGE_RESULT_SCHEMA_INVALID",
    ),
  ).toEqual([
    [
      {
        code: "TRIAGE_RESULT_SCHEMA_INVALID",
        documentId,
        paths: [["fileName"]],
      },
      expect.any(String),
    ],
  ]);
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
    "private-file-name.pdf",
  );
  expect(repository.failInvalidResult).toHaveBeenCalledExactlyOnceWith(
    documentId,
  );
  expect(repository.finishFailed).not.toHaveBeenCalled();
  expect(repository.finishClassified).not.toHaveBeenCalled();
  expect(repository.finishUnreadable).not.toHaveBeenCalled();
}

describe("document triage result validation", () => {
  it("fails with a fixed server error, not a ZodError, on an unreadable result", async () => {
    await expectResultFault(
      setup(() => Promise.resolve({ kind: "unreadable" })),
    );
  });

  it("fails with a fixed server error, not a ZodError, on a failed result", async () => {
    await expectResultFault(
      setup(() => Promise.reject(new Error("synthetic provider failure"))),
    );
  });

  it("falls back to the failed result and its fixed error on a classified result", async () => {
    await expectResultFault(
      setup(() =>
        Promise.resolve({
          kind: "classified",
          documentType: "other",
          reason: "Synthetic reason.",
          customerCnpj: null,
          customerSearch: null,
        }),
      ),
    );
  });
});
