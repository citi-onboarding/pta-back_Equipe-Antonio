import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import {
  captureLog,
  expectOneSafeResponseFault,
  type CapturedLog,
} from "../../../tests/support/captured-log.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createUsersRouter } from "./users.router.js";

const admin = {
  id: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  email: "admin@example.test",
  role: "ADMIN" as const,
  sellerCode: null,
};
const seller = {
  id: "9b2c7d4e-1f3a-4c5b-8d6e-0a1b2c3d4e5f",
  email: "seller@example.test",
  role: "SELLER" as const,
  sellerCode: "Juliana Freitas",
};

function setup(log?: CapturedLog) {
  const reader = { listUsers: vi.fn().mockResolvedValue([admin, seller]) };
  const app = express();
  app.use((req, res, next) => {
    if (log) {
      req.id = "users-request-id";
      Object.assign(req, { log: log.logger });
    }
    const role = req.get("x-test-role");
    if (role)
      res.locals.authenticatedUser = {
        id: "test-user",
        email: "caller@example.test",
        role: role as "ADMIN" | "SELLER" | "MANAGER" | "FINANCE",
      };
    next();
  });
  app.use("/api/v1/users", createUsersRouter(reader));
  app.use(problemHandler);
  const list = (role?: string) => {
    const call = request(app).get("/api/v1/users");
    return role ? call.set("x-test-role", role) : call;
  };
  return { reader, list };
}

describe("user list route", () => {
  it("answers an empty list when there is no account", async () => {
    const { reader, list } = setup();
    reader.listUsers.mockResolvedValue([]);

    const response = await list("ADMIN").expect(200);

    expect(response.body).toEqual({ users: [] });
  });

  it("drops extra keys and returns stored values unchanged", async () => {
    const { reader, list } = setup();
    const odd = { ...admin, email: "sem-arroba" };
    const withoutCode = { ...seller, sellerCode: null };
    const accented = {
      ...seller,
      id: "3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f",
      email: "other@example.test",
      sellerCode: "João d'Ávila  Sá",
    };
    reader.listUsers.mockResolvedValue(
      [odd, withoutCode, accented].map((user) => ({
        ...user,
        passwordHash: "private-hash",
        sessions: [{ tokenDigest: "private-digest" }],
      })),
    );

    const response = await list("ADMIN").expect(200);

    expect(response.body).toEqual({ users: [odd, withoutCode, accented] });
    expect(response.text).not.toMatch(/private-|passwordHash|sessions/);
  });
});

describe("user list access", () => {
  it.each(["SELLER", "MANAGER", "FINANCE"])(
    "refuses %s without reading any account",
    async (role) => {
      const { reader, list } = setup();

      const response = await list(role).expect(403);

      expect(response.type).toBe("application/problem+json");
      expect(response.text).not.toContain(admin.email);
      expect(reader.listUsers).not.toHaveBeenCalled();
    },
  );

  it("refuses a caller without a session without reading any account", async () => {
    const { reader, list } = setup();

    const response = await list().expect(401);

    expect(response.type).toBe("application/problem+json");
    expect(reader.listUsers).not.toHaveBeenCalled();
  });
});

describe("user list failures", () => {
  it("answers a generic 500 and logs no email when an account breaks the contract", async () => {
    const log = captureLog();
    const { reader, list } = setup(log);
    reader.listUsers.mockResolvedValue([{ ...admin, role: "ROOT" }, seller]);

    const response = await list("ADMIN").expect(500);

    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({
      detail: "An unexpected error occurred.",
    });
    expect(response.text).not.toContain("@example.test");
    expectOneSafeResponseFault(log, [admin.email, seller.email, "ROOT"]);
  });

  it("answers a generic 500 with no email when reading fails", async () => {
    const log = captureLog();
    const { reader, list } = setup(log);
    reader.listUsers.mockRejectedValue(new Error("connection lost"));

    const response = await list("ADMIN").expect(500);

    expect(response.type).toBe("application/problem+json");
    expect(response.body).toMatchObject({
      detail: "An unexpected error occurred.",
    });
    expect(response.text).not.toMatch(/@example\.test|connection lost/);
  });
});
