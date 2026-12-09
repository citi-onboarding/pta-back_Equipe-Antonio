import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { captureLog } from "../../../tests/support/captured-log.js";
import { problemHandler } from "../../shared/http/problem.js";
import {
  TriageStorageError,
  type DocumentTriageRepository,
} from "./document-triage.repository.js";
import {
  createDocumentTriagePurgeRouter,
  createDocumentTriageRouter,
} from "./document-triage.router.js";

const documentId = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000001";
const secret = "test-scheduler-secret";

function appWith(
  repository: DocumentTriageRepository,
  headerSecret?: string,
  logger = captureLog().logger,
) {
  const app = express();
  app.use(
    createDocumentTriagePurgeRouter({
      repository,
      now: () => new Date("2027-03-08T00:00:00.000Z"),
      schedulerSecret: headerSecret,
      logger,
    }),
  );
  app.use((_request, response, next) => {
    response.locals.authenticatedUser = {
      id: userId,
      email: "seller@example.test",
      role: "SELLER",
    };
    next();
  });
  app.use(
    createDocumentTriageRouter({
      repository,
      execution: undefined,
      uploadLimiter: (_request, _response, next) => {
        next();
      },
      now: () => new Date("2027-03-08T00:00:00.000Z"),
      logger: captureLog().logger,
    }),
  );
  app.use(problemHandler);
  return app;
}

describe("triage PDF retention HTTP contract", () => {
  it("rejects a missing or wrong scheduler secret without purging", async () => {
    const repository = {
      purgeExpired: vi.fn().mockResolvedValue(1),
    } as unknown as DocumentTriageRepository;
    const app = appWith(repository, secret);

    for (const supplied of [undefined, "wrong"]) {
      const call = request(app).post("/purge-expired");
      const response = await (supplied
        ? call.set("X-Sync-Secret", supplied)
        : call);
      expect(response.status).toBe(401);
      expect(response.type).toBe("application/problem+json");
    }
    expect(repository.purgeExpired).not.toHaveBeenCalled();
  });

  it("purges with the scheduler secret and returns a validated count", async () => {
    const repository = {
      purgeExpired: vi.fn().mockResolvedValue(2),
    } as unknown as DocumentTriageRepository;

    const response = await request(appWith(repository, secret))
      .post("/purge-expired")
      .set("X-Sync-Secret", secret);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ purged: 2 });
    expect(repository.purgeExpired).toHaveBeenCalledExactlyOnceWith(
      new Date("2027-03-08T00:00:00.000Z"),
    );
  });

  it("rejects even a supplied secret when the server secret is unconfigured", async () => {
    const repository = {
      purgeExpired: vi.fn().mockResolvedValue(1),
    } as unknown as DocumentTriageRepository;
    const response = await request(appWith(repository))
      .post("/purge-expired")
      .set("X-Sync-Secret", secret);
    expect(response.status).toBe(401);
    expect(repository.purgeExpired).not.toHaveBeenCalled();
  });

  it("logs only the purge count and timestamp", async () => {
    const log = captureLog();
    const repository = {
      purgeExpired: vi.fn().mockResolvedValue(1),
    } as unknown as DocumentTriageRepository;
    await request(appWith(repository, secret, log.logger))
      .post("/purge-expired")
      .set("X-Sync-Secret", secret)
      .expect(200);
    const output = log.output();
    expect(output).toContain('"purged":1');
    expect(output).toContain('"at":"2027-03-08T00:00:00.000Z"');
    expect(output).not.toContain(secret);
    expect(output).not.toContain("fileName");
    expect(output).not.toContain("content");
    expect(output).not.toContain(documentId);
  });

  it("logs a failed purge with its code and time only", async () => {
    const log = captureLog();
    const repository = {
      purgeExpired: vi.fn().mockRejectedValue(new TriageStorageError()),
    } as unknown as DocumentTriageRepository;

    const response = await request(appWith(repository, secret, log.logger))
      .post("/purge-expired")
      .set("X-Sync-Secret", secret);

    expect(response.status).toBe(500);
    const output = log.output();
    expect(output).toContain('"code":"TRIAGE_PURGE_FAILED"');
    expect(output).toContain('"at":"2027-03-08T00:00:00.000Z"');
    expect(output).not.toContain("fileName");
    expect(output).not.toContain("content");
    expect(output).not.toContain(secret);
    expect(output).not.toContain(documentId);
  });

  it("returns the prescribed 410 problem for an authorized purged file", async () => {
    const repository = {
      file: vi.fn().mockResolvedValue({ purged: true }),
    } as unknown as DocumentTriageRepository;

    const response = await request(appWith(repository)).get(
      `/${documentId}/file`,
    );

    expect(response.status).toBe(410);
    expect(response.type).toBe("application/problem+json");
    expect(response.body.detail).toBe(
      "O arquivo foi apagado depois de 90 dias",
    );
    expect(response.text).not.toContain("%PDF");
  });
});
