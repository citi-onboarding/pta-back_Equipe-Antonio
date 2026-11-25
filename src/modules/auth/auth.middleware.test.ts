import { existsSync } from "node:fs";
import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { problemHandler } from "../../shared/http/problem.js";

const token = "a".repeat(43);
const user = { id: "user", email: "user@example.com", role: "SELLER" as const };
async function setup() {
  const path = "./auth.middleware.js";
  const middleware = existsSync(
    new URL("./auth.middleware.ts", import.meta.url),
  )
    ? await import(path)
    : undefined;
  expect(middleware?.createAuthenticate).toBeTypeOf("function");
  const authenticate = vi.fn().mockResolvedValue(user);
  const executed = vi.fn();
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { log: { error: vi.fn() } });
    next();
  });
  app.use(middleware.createAuthenticate({ authenticate }));
  app.get("/", (_req, res) => {
    executed();
    res.json(res.locals.authenticatedUser);
  });
  app.use(problemHandler);
  return { app, authenticate, executed };
}
it.each([
  undefined,
  "Basic abc",
  "Bearer " + token.slice(1),
  "Bearer " + token + " extra",
])("rejects invalid authorization %j", async (header) => {
  const { app, authenticate, executed } = await setup();
  const call = request(app).get("/");
  if (header) call.set("Authorization", header);
  await call.expect(401).expect("Content-Type", /problem\+json/);
  expect(authenticate).not.toHaveBeenCalled();
  expect(executed).not.toHaveBeenCalled();
});
it("rejects an unknown session", async () => {
  const { app, authenticate } = await setup();
  authenticate.mockResolvedValue(null);
  await request(app)
    .get("/")
    .set("Authorization", "Bearer " + token)
    .expect(401);
});
it("passes the authenticated user to the route", async () => {
  const { app, authenticate } = await setup();
  await request(app)
    .get("/")
    .set("Authorization", "Bearer " + token)
    .expect(200, user);
  expect(authenticate).toHaveBeenCalledWith(token);
});
it("hides authentication errors", async () => {
  const { app, authenticate } = await setup();
  authenticate.mockRejectedValue(new Error("private diagnostic"));
  const response = await request(app)
    .get("/")
    .set("Authorization", "Bearer " + token)
    .expect(500)
    .expect("Content-Type", /problem\+json/);
  expect(response.text).not.toContain("private diagnostic");
});
