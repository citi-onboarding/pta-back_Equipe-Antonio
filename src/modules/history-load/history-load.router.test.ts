import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { problemHandler } from "../../shared/http/problem.js";
import { createHistoryLoadRouter } from "./history-load.router.js";

const generation = "a".repeat(64);
const run = {
  id: 7,
  startedAt: new Date("2026-12-03T13:00:00.000Z"),
  endedAt: new Date("2026-12-03T13:02:30.500Z"),
  generation,
};
const ordersFile = "Pedidos 2025-2026 - Comercial.xlsx";
const report = {
  run,
  files: [
    {
      sourceFile: ordersFile,
      read: 15_359,
      loaded: 15_311,
      corrected: 412,
      discarded: 30,
      pending: 18,
      problems: [
        { action: "corrected" as const, reason: "date_format", count: 412 },
        { action: "discarded" as const, reason: "duplicate_item", count: 30 },
        {
          action: "pending" as const,
          reason: "customer_unmatched",
          count: 18,
        },
      ],
    },
  ],
};
const issues = {
  run: { id: 7, generation },
  items: [
    {
      sourceFile: ordersFile,
      sourceLine: 8_231,
      action: "pending" as const,
      reason: "customer_unmatched",
    },
  ],
  total: 18,
};

function setup() {
  const reader = {
    latestReport: vi.fn().mockResolvedValue(report),
    listIssues: vi.fn().mockResolvedValue(issues),
  };
  const app = express();
  app.use((req, res, next) => {
    const role = req.get("x-test-role");
    if (role)
      res.locals.authenticatedUser = {
        id: "test-user",
        email: "test@example.test",
        role: role as "ADMIN" | "SELLER" | "MANAGER" | "FINANCE",
      };
    next();
  });
  app.use("/api/v1/history-load", createHistoryLoadRouter(reader));
  app.use(problemHandler);
  return { app, reader };
}

const admin = (path: string) =>
  request(setup().app).get(path).set("x-test-role", "ADMIN");

describe("history load summary route", () => {
  it("returns the latest completed load with its counts and problems", async () => {
    const { app, reader } = setup();
    const response = await request(app)
      .get("/api/v1/history-load/report")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(reader.latestReport).toHaveBeenCalledTimes(1);
    expect(response.body).toEqual({
      run: {
        id: 7,
        startedAt: "2026-12-03T13:00:00.000Z",
        endedAt: "2026-12-03T13:02:30.500Z",
        generation,
      },
      files: report.files,
    });
  });

  it("answers success with no run and no file before any completed load", async () => {
    const { app, reader } = setup();
    reader.latestReport.mockResolvedValue(null);

    const response = await request(app)
      .get("/api/v1/history-load/report")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body).toEqual({ run: null, files: [] });
  });

  it("identifies a completed run without counts with no generation", async () => {
    const { app, reader } = setup();
    reader.latestReport.mockResolvedValue({
      run: { ...run, generation: null },
      files: [],
    });

    const response = await request(app)
      .get("/api/v1/history-load/report")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body).toEqual({
      run: {
        id: 7,
        startedAt: "2026-12-03T13:00:00.000Z",
        endedAt: "2026-12-03T13:02:30.500Z",
        generation: null,
      },
      files: [],
    });
  });

  it("drops contact-like fields the stored data carries", async () => {
    const { app, reader } = setup();
    reader.latestReport.mockResolvedValue({
      run: { ...run, operatorEmail: "operator@example.test" },
      files: [
        {
          ...report.files[0],
          contactName: "Private Person",
          contactPhone: "+55 81 99999-0000",
          problems: [
            {
              action: "pending",
              reason: "customer_unmatched",
              count: 18,
              email: "buyer@example.test",
            },
          ],
        },
      ],
    });

    const response = await request(app)
      .get("/api/v1/history-load/report")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.text).not.toMatch(/example\.test|Private Person|99999/);
    expect(Object.keys(response.body.run).sort()).toEqual([
      "endedAt",
      "generation",
      "id",
      "startedAt",
    ]);
    expect(Object.keys(response.body.files[0]).sort()).toEqual([
      "corrected",
      "discarded",
      "loaded",
      "pending",
      "problems",
      "read",
      "sourceFile",
    ]);
    expect(response.body.files[0].problems).toEqual([
      { action: "pending", reason: "customer_unmatched", count: 18 },
    ]);
  });
});

describe("history load issue route", () => {
  it("lists the first page with the default page size and no filter", async () => {
    const { app, reader } = setup();
    const response = await request(app)
      .get("/api/v1/history-load/issues")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(reader.listIssues).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
    expect(response.body).toEqual({
      run: { id: 7, generation },
      items: issues.items,
      page: 1,
      pageSize: 50,
      total: 18,
    });
  });

  it("passes the file, type, page and page size filters", async () => {
    const { app, reader } = setup();
    const response = await request(app)
      .get("/api/v1/history-load/issues")
      .query({
        file: ordersFile,
        type: "customer_unmatched",
        page: "3",
        pageSize: "7",
      })
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(reader.listIssues).toHaveBeenCalledWith({
      file: ordersFile,
      type: "customer_unmatched",
      page: 3,
      pageSize: 7,
    });
    expect(response.body).toMatchObject({ page: 3, pageSize: 7, total: 18 });
  });

  it("answers an empty page with no run before any completed load", async () => {
    const { app, reader } = setup();
    reader.listIssues.mockResolvedValue({ run: null, items: [], total: 0 });

    const response = await request(app)
      .get("/api/v1/history-load/issues")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body).toEqual({
      run: null,
      items: [],
      page: 1,
      pageSize: 50,
      total: 0,
    });
  });

  it("drops contact-like fields from the listed lines", async () => {
    const { app, reader } = setup();
    reader.listIssues.mockResolvedValue({
      run: { id: 7, generation, contactEmail: "operator@example.test" },
      items: [
        {
          ...issues.items[0],
          contactEmail: "buyer@example.test",
          phone: "+55 81 99999-0000",
          companyName: "Private Buyer Ltd",
        },
      ],
      total: 1,
    });

    const response = await request(app)
      .get("/api/v1/history-load/issues")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.text).not.toMatch(/example\.test|99999|Private Buyer/);
    expect(response.body.run).toEqual({ id: 7, generation });
    expect(response.body.items).toEqual(issues.items);
  });

  it.each([
    ["page", "0"],
    ["page", "-1"],
    ["page", "1.5"],
    ["page", "abc"],
    ["page", "100001"],
    ["pageSize", "0"],
    ["pageSize", "101"],
    ["file", ""],
    ["file", "f".repeat(201)],
    ["type", "Customer_unmatched"],
    ["type", "1abc"],
    ["type", "a".repeat(65)],
  ])(
    "refuses %s=%s with a validation problem and reads nothing",
    async (name, value) => {
      const { app, reader } = setup();
      const response = await request(app)
        .get("/api/v1/history-load/issues")
        .query({ [name]: value })
        .set("x-test-role", "ADMIN")
        .expect(400);

      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(reader.listIssues).not.toHaveBeenCalled();
    },
  );

  it.each([
    { page: "100000" },
    { pageSize: "1" },
    { pageSize: "100" },
    { file: "f".repeat(200) },
    { type: "a".repeat(64) },
  ])("accepts the limit %o", async (query) => {
    await admin("/api/v1/history-load/issues").query(query).expect(200);
  });
});

describe("stored values beyond the query limits", () => {
  // The query limits bound what a caller may ask for; the writer stores any
  // reason code and file name the preparation produced, so the responses must
  // not refuse a longer one.
  const longReason = `a${"b".repeat(64)}`;
  const longFile = `${"f".repeat(201)}.csv`;

  it("serves a summary with a 65-character reason and a 205-character file name", async () => {
    const { app, reader } = setup();
    reader.latestReport.mockResolvedValue({
      run,
      files: [
        {
          ...report.files[0],
          sourceFile: longFile,
          problems: [{ action: "pending", reason: longReason, count: 1 }],
        },
      ],
    });

    const response = await request(app)
      .get("/api/v1/history-load/report")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.files[0].sourceFile).toBe(longFile);
    expect(response.body.files[0].problems).toEqual([
      { action: "pending", reason: longReason, count: 1 },
    ]);
  });

  it("lists a line with a 65-character reason and a 205-character file name", async () => {
    const { app, reader } = setup();
    const item = {
      sourceFile: longFile,
      sourceLine: 2,
      action: "pending" as const,
      reason: longReason,
    };
    reader.listIssues.mockResolvedValue({
      run: { id: 7, generation },
      items: [item],
      total: 1,
    });

    const response = await request(app)
      .get("/api/v1/history-load/issues")
      .set("x-test-role", "ADMIN")
      .expect(200);

    expect(response.body.items).toEqual([item]);
  });
});

describe("history load access", () => {
  it.each(["SELLER", "MANAGER", "FINANCE"])(
    "refuses %s on both routes without reading",
    async (role) => {
      const { app, reader } = setup();
      for (const path of ["report", "issues"]) {
        const response = await request(app)
          .get(`/api/v1/history-load/${path}`)
          .set("x-test-role", role)
          .expect(403);
        expect(response.body).toMatchObject({ status: 403 });
      }
      expect(reader.latestReport).not.toHaveBeenCalled();
      expect(reader.listIssues).not.toHaveBeenCalled();
    },
  );

  it("refuses a caller without a session on both routes without reading", async () => {
    const { app, reader } = setup();
    for (const path of ["report", "issues"])
      await request(app).get(`/api/v1/history-load/${path}`).expect(401);
    expect(reader.latestReport).not.toHaveBeenCalled();
    expect(reader.listIssues).not.toHaveBeenCalled();
  });
});
