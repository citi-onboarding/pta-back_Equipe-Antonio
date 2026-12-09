import express from "express";
import request from "supertest";
import { expect, it } from "vitest";

import {
  captureLog,
  expectOneSafeResponseFault,
} from "../../../tests/support/captured-log.js";
import { problemHandler } from "../../shared/http/problem.js";
import { createNoticesRouter } from "./notices.router.js";
import type { NoticesResponse } from "./notices.schemas.js";

it("returns and logs a generic error when the output fails validation", async () => {
  const privateText = "Private fictional customer name";
  const malformed = {
    asOf: "invalid",
    notices: [{ detail: privateText }],
  } as unknown as NoticesResponse;
  const log = captureLog();
  const app = express();
  app.use((req, response, next) => {
    Object.assign(req, { log: log.logger });
    response.locals.authenticatedUser = {
      id: "00000000-0000-4000-8000-000000000001",
      email: "manager@example.test",
      role: "MANAGER",
    };
    next();
  });
  app.use(
    "/notices",
    createNoticesRouter({ list: () => Promise.resolve(malformed) }),
  );
  app.use(problemHandler);

  const result = await request(app).get("/notices").expect(500);
  expect(result.body).toEqual({
    type: "about:blank",
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected error occurred.",
    instance: "/notices",
  });
  expect(result.text).not.toContain(privateText);
  expectOneSafeResponseFault(log, [privateText, "invalid"]);
});
