import express from "express";
import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { expect, it, vi } from "vitest";

import {
  captureLog,
  expectOneSafeResponseFault,
} from "../../../tests/support/captured-log.js";
import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
import { problemHandler } from "../../shared/http/problem.js";
import type { DocumentTriageRepository } from "./document-triage.repository.js";
import { createDocumentTriageRouter } from "./document-triage.router.js";

it("answers a generic 500 and logs nothing of the document when a triage result breaks its schema", async () => {
  const log = captureLog();
  const fileName = "private-triage-file.pdf";
  const storedId = "private-stored-id";
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const content = Buffer.from(await pdf.save());
  const repository = {
    begin: vi.fn().mockResolvedValue({
      id: storedId,
      fileName,
      createdAt: new Date("2026-12-06T12:00:00.000Z"),
    }),
    finishUnreadable: vi.fn().mockResolvedValue(undefined),
  } as unknown as DocumentTriageRepository;
  const app = express();
  app.use((req, res, next) => {
    req.id = "triage-request-id";
    Object.assign(req, { log: log.logger });
    Object.assign(res.locals, {
      authenticatedUser: {
        id: "00000000-0000-4000-8000-000000000001",
        role: "SELLER",
      },
    });
    next();
  });
  app.use(
    createDocumentTriageRouter({
      repository,
      execution: {
        analyzer: {
          analyze: vi.fn().mockResolvedValue({ kind: "unreadable" }),
        },
        governance: {
          assertCanStart: vi.fn().mockResolvedValue(undefined),
          execute: vi.fn(
            (_context, operation: (events: AiRunEvents) => Promise<unknown>) =>
              operation({
                beforeModelCall: vi.fn().mockResolvedValue(undefined),
                recordModelUsage: vi.fn().mockResolvedValue(undefined),
                authorizeTool: vi.fn().mockResolvedValue(true),
              }),
          ),
        },
        customers: {
          findByCnpj: vi.fn().mockResolvedValue([]),
          searchByName: vi.fn().mockResolvedValue([]),
        },
      },
      uploadLimiter: (_req, _res, next) => {
        next();
      },
      now: () => new Date("2026-12-06T12:00:00.000Z"),
      logger: log.logger,
    }),
  );
  app.use(problemHandler);

  const response = await request(app)
    .post("/")
    .attach("file", content, fileName);

  expect(response.status).toBe(500);
  expect(response.type).toBe("application/problem+json");
  expect(response.body).toMatchObject({
    title: "Internal Server Error",
    detail: "An unexpected error occurred.",
    requestId: "triage-request-id",
  });
  expect(repository.finishUnreadable).not.toHaveBeenCalled();
  expectOneSafeResponseFault(
    log,
    [fileName, storedId, "fileName", "Não foi possível ler"],
    "A triage result did not match its schema.",
  );
});
