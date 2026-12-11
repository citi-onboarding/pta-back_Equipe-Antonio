import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { HttpProblem, problemHandler } from "../../shared/http/problem.js";
import {
  createContractProposalsRouter,
  createProposalFromTriageRouter,
} from "./contract-proposals.router.js";

const id = "00000000-0000-4000-8000-000000000001";
const proposal = {
  id,
  triageDocumentId: id,
  customerCode: "C1",
  number: null,
  signedOn: null,
  startsOn: null,
  endsOn: null,
  endsOnCalculated: false,
  noticeDays: null,
  autoRenewal: null,
  paymentTermsDays: null,
  minimumMonthlyCents: null,
  hasAmendment: null,
  evidence: {
    customer: null,
    number: null,
    signedOn: null,
    startsOn: null,
    endsOn: null,
    durationMonths: null,
    noticeDays: null,
    autoRenewal: null,
    paymentTermsDays: null,
    minimumMonthlyCents: null,
    hasAmendment: null,
  },
  maliciousInstruction: false,
  status: "pending",
  createdByUserId: id,
  decidedByUserId: null,
  decidedAt: null,
  createdAt: "2026-12-07T12:00:00.000Z",
};
const contract = {
  number: "CT-1",
  customerCode: "C1",
  startsOn: "2026-03-05",
  endsOn: "2028-03-04",
  noticeDays: 45,
  noticeDeadline: "2028-01-19",
  autoRenewal: true,
  paymentTermsDays: 30,
  minimumMonthlyCents: 3_500_000,
  hasAmendment: false,
};
const service = () => ({
  // Like the service: the limit is checked right before a paid analysis.
  create: vi.fn(
    async (
      _documentId: string,
      _userId: string,
      options: { beforePaidAnalysis: () => Promise<void> },
    ) => {
      await options.beforePaidAnalysis();
      return proposal;
    },
  ),
  read: vi.fn().mockResolvedValue(proposal),
  confirm: vi.fn().mockResolvedValue(contract),
  discard: vi.fn().mockResolvedValue(undefined),
});

function appFor(role?: "MANAGER" | "SELLER" | "FINANCE" | "ADMIN") {
  const app = express();
  const limiter = vi.fn(
    (_request: unknown, _response: unknown, next: () => void) => {
      next();
    },
  );
  const calls = service();
  app.use(express.json());
  app.use((req, res, next) => {
    req.id = "request-id";
    Object.assign(req, { log: { error: vi.fn() } });
    res.locals.authenticatedUser = role
      ? { id, email: "person@example.com", role }
      : undefined;
    next();
  });
  app.use(
    "/api/v1/document-triage",
    createProposalFromTriageRouter(calls as never, limiter as never),
  );
  app.use(
    "/api/v1/contract-proposals",
    createContractProposalsRouter(calls as never),
  );
  app.use(problemHandler);
  return { app, calls, limiter };
}

describe("contract proposal role boundary", () => {
  const paths = [
    ["post", `/api/v1/document-triage/${id}/contract-proposal`],
    ["get", `/api/v1/contract-proposals/${id}`],
    ["post", `/api/v1/contract-proposals/${id}/confirm`],
    ["post", `/api/v1/contract-proposals/${id}/discard`],
  ] as const;

  it.each(["SELLER", "FINANCE", "ADMIN"] as const)(
    "answers 403 to %s on every route",
    async (role) => {
      const { app, calls } = appFor(role);
      for (const [method, path] of paths) {
        const response = await request(app)[method](path);
        expect(response.status).toBe(403);
        expect(JSON.stringify(response.body)).not.toContain("customerCode");
        expect(JSON.stringify(response.body)).not.toContain("evidence");
      }
      for (const fn of Object.values(calls)) expect(fn).not.toHaveBeenCalled();
    },
  );

  it("counts only a manager's proposal request against the limit", async () => {
    for (const role of ["SELLER", "FINANCE", "ADMIN", undefined] as const) {
      const { app, limiter } = appFor(role);
      for (const [method, path] of paths) await request(app)[method](path);
      expect(limiter).not.toHaveBeenCalled();
    }
    const { app, limiter } = appFor("MANAGER");
    for (const [method, path] of paths) await request(app)[method](path);
    expect(limiter).toHaveBeenCalledOnce();
  });

  it("passes the limiter as the check before a paid analysis (88.1)", async () => {
    const { app, calls, limiter } = appFor("MANAGER");
    calls.create.mockResolvedValueOnce(proposal);
    const stored = await request(app).post(
      `/api/v1/document-triage/${id}/contract-proposal`,
    );
    expect(stored.status).toBe(201);
    expect(limiter).not.toHaveBeenCalled();
    expect(calls.create).toHaveBeenCalledWith(id, id, {
      beforePaidAnalysis: expect.any(Function),
    });

    limiter.mockImplementationOnce((_request, _response, next) => {
      (next as (error: unknown) => void)(
        new HttpProblem(429, "Too Many Requests", "Limit reached."),
      );
    });
    const refused = await request(app).post(
      `/api/v1/document-triage/${id}/contract-proposal`,
    );
    expect(refused.status).toBe(429);
  });

  it("answers 401 without a session on every route", async () => {
    const { app, calls } = appFor();
    for (const [method, path] of paths) {
      const response = await request(app)[method](path);
      expect(response.status).toBe(401);
    }
    for (const fn of Object.values(calls)) expect(fn).not.toHaveBeenCalled();
  });

  it("validates the four manager responses and forwards the final fields", async () => {
    const { app, calls } = appFor("MANAGER");
    const created = await request(app).post(
      `/api/v1/document-triage/${id}/contract-proposal`,
    );
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ proposal });

    const read = await request(app).get(`/api/v1/contract-proposals/${id}`);
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ proposal });

    const confirmed = await request(app)
      .post(`/api/v1/contract-proposals/${id}/confirm`)
      .send(contract);
    expect(confirmed.status).toBe(201);
    expect(confirmed.body).toEqual({ contract });
    expect(calls.confirm).toHaveBeenCalledWith(id, id, contract);

    const discarded = await request(app).post(
      `/api/v1/contract-proposals/${id}/discard`,
    );
    expect(discarded.status).toBe(204);
    expect(calls.discard).toHaveBeenCalledWith(id, id);
  });
});
