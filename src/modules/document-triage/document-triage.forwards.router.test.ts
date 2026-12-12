import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { captureLog } from "../../../tests/support/captured-log.js";
import { problemHandler } from "../../shared/http/problem.js";
import type {
  DocumentForwardsRepository,
  ForwardOutcome,
  ForwardState,
} from "./document-triage.forwards.repository.js";
import { createDocumentForwardsRouter } from "./document-triage.forwards.router.js";
import { TriageStorageError } from "./document-triage.repository.js";

const userId = "00000000-0000-4000-8000-000000000001";
const documentId = "00000000-0000-4000-8000-000000000002";
const at = new Date("2026-12-09T12:00:00.000Z");
const forward = {
  documentId,
  destination: "FINANCE" as const,
  summary: "Resumo sintético.",
  forwardedAt: at.toISOString(),
  forwardedBy: { role: "SELLER" as const },
};

function setup(role: "SELLER" | "MANAGER" | "FINANCE" | "ADMIN" = "SELLER") {
  const log = captureLog();
  const repository = {
    forward: vi.fn<DocumentForwardsRepository["forward"]>(),
    list: vi.fn<DocumentForwardsRepository["list"]>().mockResolvedValue({
      items: [],
      page: 1,
      totalPages: 0,
    }),
    file: vi.fn<DocumentForwardsRepository["file"]>(),
    state: vi.fn<DocumentForwardsRepository["state"]>(),
    purgeExpiredSummaries: vi.fn(),
  } satisfies DocumentForwardsRepository;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.id = "forward-request-id";
    Object.assign(req, { log: log.logger });
    Object.assign(res.locals, { authenticatedUser: { id: userId, role } });
    next();
  });
  app.use(
    createDocumentForwardsRouter({
      repository,
      now: () => at,
      logger: log.logger,
    }),
  );
  app.use(problemHandler);
  return { app, repository, log };
}

const answering = (outcome: ForwardOutcome) => {
  const context = setup();
  context.repository.forward.mockResolvedValue(outcome);
  return context;
};

describe("POST /", () => {
  it("answers 201 for a new forward and 200 for a repeat, sending the sender with the caller's role", async () => {
    const created = answering({ status: "created", forward });
    const repeated = answering({ status: "existing", forward });

    const first = await request(created.app)
      .post("/")
      .send({ documentId, destination: "FINANCE" });
    const second = await request(repeated.app)
      .post("/")
      .send({ documentId, destination: "FINANCE" });

    expect(first.status).toBe(201);
    expect(first.body).toEqual(forward);
    expect(second.status).toBe(200);
    expect(created.repository.forward).toHaveBeenCalledExactlyOnceWith({
      documentId,
      destination: "FINANCE",
      sender: { id: userId, role: "SELLER" },
      at,
    });
  });

  it("passes a manager as a MANAGER sender", async () => {
    const context = setup("MANAGER");
    context.repository.forward.mockResolvedValue({
      status: "created",
      forward: { ...forward, forwardedBy: { role: "MANAGER" } },
    });

    await request(context.app)
      .post("/")
      .send({ documentId, destination: "FINANCE" })
      .expect(201);

    expect(context.repository.forward).toHaveBeenCalledWith(
      expect.objectContaining({ sender: { id: userId, role: "MANAGER" } }),
    );
  });

  it("logs only the code, the document and the destination, and only for a new forward", async () => {
    const created = answering({ status: "created", forward });
    const repeated = answering({ status: "existing", forward });

    await request(created.app)
      .post("/")
      .send({ documentId, destination: "FINANCE" });
    await request(repeated.app)
      .post("/")
      .send({ documentId, destination: "FINANCE" });

    const entries = created.log
      .output()
      .split("\n")
      .filter((line) => line.includes("DOCUMENT_FORWARDED"));
    expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0] ?? "{}")).toMatchObject({
      code: "DOCUMENT_FORWARDED",
      documentId,
      destination: "FINANCE",
    });
    expect(created.log.output()).not.toContain("Resumo sintético");
    expect(repeated.log.output()).not.toContain("DOCUMENT_FORWARDED");
  });

  it.each([
    ["not-found", 404, "about:blank"],
    [
      "not-forwardable",
      409,
      "https://node-boilerplate.dev/problems/document-not-forwardable",
    ],
    [
      "conflict",
      409,
      "https://node-boilerplate.dev/problems/document-already-forwarded",
    ],
  ] as const)("maps %s to %i", async (status, code, type) => {
    const { app } = answering({ status });

    const response = await request(app)
      .post("/")
      .send({ documentId, destination: "FINANCE" });

    expect(response.status).toBe(code);
    expect(response.body.type).toBe(type);
  });

  it("refuses the wrong roles before reading the body", async () => {
    for (const role of ["FINANCE", "ADMIN"] as const) {
      const { app, repository } = setup(role);
      await request(app)
        .post("/")
        .send({ documentId, destination: "FINANCE" })
        .expect(403);
      expect(repository.forward).not.toHaveBeenCalled();
    }
  });

  it("refuses a body that is not JSON with 415 and a bad body with 400", async () => {
    const { app, repository } = setup();

    await request(app)
      .post("/")
      .set("Content-Type", "text/plain")
      .send("documentId")
      .expect(415);
    for (const body of [
      {},
      { documentId: "x", destination: "FINANCE" },
      { documentId, destination: "ADMIN" },
      { documentId, destination: "FINANCE", extra: 1 },
    ]) {
      await request(app).post("/").send(body).expect(400);
    }
    expect(repository.forward).not.toHaveBeenCalled();
  });
});

describe("GET /", () => {
  it.each([
    ["MANAGER", "received", { box: "received", role: "MANAGER" }],
    ["FINANCE", "received", { box: "received", role: "FINANCE" }],
    ["SELLER", "sent", { box: "sent", senderId: userId }],
    ["MANAGER", "sent", { box: "sent", senderId: userId }],
  ] as const)("lets %s read %s", async (role, box, scope) => {
    const { app, repository } = setup(role);

    const response = await request(app).get(`/?box=${box}&page=2`);

    expect(response.status).toBe(200);
    expect(repository.list).toHaveBeenCalledExactlyOnceWith(scope, 2, at);
  });

  it.each([
    ["SELLER", "received"],
    ["FINANCE", "sent"],
    ["ADMIN", "received"],
    ["ADMIN", "sent"],
  ] as const)("refuses %s on %s with 403", async (role, box) => {
    const { app, repository } = setup(role);

    await request(app).get(`/?box=${box}`).expect(403);

    expect(repository.list).not.toHaveBeenCalled();
  });

  it("refuses a bad box or page with 400", async () => {
    const { app } = setup("FINANCE");

    await request(app).get("/?box=other").expect(400);
    await request(app).get("/").expect(400);
    await request(app).get("/?box=received&page=0").expect(400);
  });

  it("stops the page at 10000 (S3-43-A1)", async () => {
    const { app, repository } = setup("FINANCE");

    await request(app).get("/?box=received&page=10001").expect(400);
    expect(repository.list).not.toHaveBeenCalled();
    await request(app).get("/?box=received&page=10000").expect(200);
    expect(repository.list).toHaveBeenCalledExactlyOnceWith(
      { box: "received", role: "FINANCE" },
      10_000,
      at,
    );
  });
});

describe("GET /:documentId/file", () => {
  it("sends the PDF as an attachment", async () => {
    const { app, repository } = setup("FINANCE");
    repository.file.mockResolvedValue({
      content: Buffer.from("%PDF-synthetic"),
      fileName: "comprovante.pdf",
    });

    const response = await request(app).get(`/${documentId}/file`);

    expect(response.status).toBe(200);
    expect(response.type).toBe("application/pdf");
    expect(response.headers["content-disposition"]).toContain(
      'filename="comprovante.pdf"',
    );
    expect(repository.file).toHaveBeenCalledExactlyOnceWith(
      documentId,
      { id: userId, role: "FINANCE" },
      at,
    );
  });

  it("answers 404 for a reader outside the forward and 410 once purged", async () => {
    const { app, repository } = setup("MANAGER");
    repository.file.mockResolvedValueOnce(null);
    repository.file.mockResolvedValueOnce({ purged: true });

    await request(app).get(`/${documentId}/file`).expect(404);
    const gone = await request(app).get(`/${documentId}/file`);

    expect(gone.status).toBe(410);
    expect(gone.body.detail).toBe("O arquivo foi apagado depois de 90 dias");
  });

  it("refuses ADMIN and a bad ID", async () => {
    await request(setup("ADMIN").app).get(`/${documentId}/file`).expect(403);
    await request(setup().app).get("/not-a-uuid/file").expect(400);
  });
});

describe("GET /:documentId", () => {
  it("answers the forward state of an own triage", async () => {
    const { app, repository } = setup();
    const state: ForwardState = {
      canForward: false,
      forward: { destination: "FINANCE", forwardedAt: at.toISOString() },
    };
    repository.state.mockResolvedValue(state);

    const response = await request(app).get(`/${documentId}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(state);
    expect(repository.state).toHaveBeenCalledExactlyOnceWith(
      documentId,
      userId,
      at,
    );
  });

  it("answers 404 for a triage that is not the caller's and 403 to FINANCE and ADMIN", async () => {
    const { app, repository } = setup("MANAGER");
    repository.state.mockResolvedValue(null);

    await request(app).get(`/${documentId}`).expect(404);
    for (const role of ["FINANCE", "ADMIN"] as const) {
      await request(setup(role).app).get(`/${documentId}`).expect(403);
    }
  });
});

describe("a storage failure", () => {
  it("is logged by code and kept out of the answer", async () => {
    const { app, repository, log } = setup();
    repository.state.mockRejectedValue(new TriageStorageError());

    const response = await request(app).get(`/${documentId}`);

    expect(response.status).toBe(500);
    expect(log.output()).toContain("TRIAGE_STORAGE_FAILED");
    expect(JSON.stringify(response.body)).not.toContain("storage failed");
  });
});
