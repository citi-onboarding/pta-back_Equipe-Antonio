import express from "express";
import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { expect, it, vi } from "vitest";

import { captureLog } from "../../../tests/support/captured-log.js";
import type { AiRunEvents } from "../../shared/ai/ai-run-events.js";
import { problemHandler } from "../../shared/http/problem.js";
import type { DocumentTriageRepository } from "./document-triage.repository.js";
import type { DocumentOrderDrafts } from "./document-triage.order-drafts.js";
import {
  createDocumentTriageRouter,
  createOrderImportLinesRouter,
} from "./document-triage.router.js";

it("answers a generic 500 and logs nothing of the document when a triage result breaks its schema", async () => {
  const log = captureLog();
  const fileName = "private-triage-file.pdf";
  const storedId = "00000000-0000-4000-8000-000000000002";
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const content = Buffer.from(await pdf.save());
  const repository = {
    begin: vi.fn().mockResolvedValue({
      id: storedId,
      fileName: null,
      createdAt: new Date("2026-12-06T12:00:00.000Z"),
    }),
    finishUnreadable: vi.fn().mockResolvedValue(undefined),
    failInvalidResult: vi.fn().mockResolvedValue(undefined),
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
  expect(repository.failInvalidResult).toHaveBeenCalledExactlyOnceWith(
    storedId,
  );
  const lines = log.output().trim().split("\n");
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
    code: "TRIAGE_RESULT_SCHEMA_INVALID",
    documentId: storedId,
    paths: [["fileName"]],
  });
  expect(log.output()).not.toContain(fileName);
  expect(log.output()).not.toContain("Não foi possível ler");
  expect(log.error).not.toHaveBeenCalled();
});

it.each([
  { role: undefined, status: 401 },
  { role: "FINANCE" as const, status: 403 },
])(
  "keeps upload authorization while disabled for role $role",
  async ({ role, status }) => {
    const app = express();
    const uploadLimiter = vi.fn();
    app.use((_req, res, next) => {
      if (role) {
        res.locals.authenticatedUser = {
          id: "00000000-0000-4000-8000-000000000001",
          email: "finance@example.test",
          role,
        };
      }
      next();
    });
    app.use(
      createDocumentTriageRouter({
        repository: {} as DocumentTriageRepository,
        execution: undefined,
        uploadLimiter,
        now: () => new Date(),
        logger: captureLog().logger,
      }),
    );
    app.use(problemHandler);
    expect(
      (await request(app).post("/").send("synthetic document")).status,
    ).toBe(status);
    expect(uploadLimiter).not.toHaveBeenCalled();
  },
);

it("serves import lines whose printed text is null after the PDF retention expires", async () => {
  const orderId = "00000000-0000-4000-8000-000000000010";
  const payload = {
    orderId,
    lines: [
      {
        lineNumber: 1,
        printedText: null,
        productCode: "P00001",
        quantity: 2,
        unit: "un",
        erpUnitPriceCents: 4490,
        printedUnitPriceCents: 4100,
        status: "matched" as const,
        decision: null,
        decidedProductCode: null,
      },
    ],
    review: null,
  };
  const orderDrafts: DocumentOrderDrafts = {
    create: vi.fn(),
    lines: vi.fn().mockResolvedValue(payload),
    review: vi.fn(),
  };
  const app = express();
  app.use((_req, res, next) => {
    res.locals.authenticatedUser = {
      id: "00000000-0000-4000-8000-000000000001",
      email: "seller@example.test",
      role: "SELLER",
    };
    next();
  });
  app.use(createOrderImportLinesRouter(orderDrafts));
  app.use(problemHandler);

  const response = await request(app).get(`/${orderId}/import-lines`);

  expect(response.status).toBe(200);
  expect(response.body).toEqual(payload);
});
