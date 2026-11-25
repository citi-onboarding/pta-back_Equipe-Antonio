import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { problemHandler } from "../../shared/http/problem.js";
import * as routers from "./auth.router.js";
const body = { email: "seller@example.com", password: "test password" };
async function loginRequest(outcome: object) {
  const path = "./auth.router.js";
  const { createLoginRouter } = await import(path);
  expect(routers).toHaveProperty("createLoginRouter");
  const login = vi.fn().mockResolvedValue(outcome);
  const app = express();
  let address: string | undefined;
  app.use(
    express.json(),
    (
      req: express.Request,
      _res: express.Response,
      next: express.NextFunction,
    ) => {
      address = req.ip;
      Object.assign(req, { log: { warn: vi.fn() } });
      next();
    },
    createLoginRouter({ login }),
    problemHandler,
  );
  const response = await request(app).post("/login").send(body);
  return { login, address, response };
}
it("returns throttling details and retry time", async () => {
  const { response } = await loginRequest({
    outcome: "throttled",
    limit: "email",
    retryAfterSeconds: 120,
  });
  expect(response.status).toBe(429);
  expect(response.type).toBe("application/problem+json");
  expect(response.headers["retry-after"]).toBe("120");
  expect(response.body).toMatchObject({
    title: "Too Many Requests",
    detail: "Muitas tentativas. Tente novamente em alguns minutos.",
  });
});
it("passes the client address and preserves the invalid credentials detail", async () => {
  const { login, address, response } = await loginRequest({
    outcome: "invalid-credentials",
  });
  expect(address).toBeTruthy();
  expect(login).toHaveBeenCalledWith(body, { clientAddress: address });
  expect(response.status).toBe(401);
  expect(response.body.detail).toBe("E-mail ou senha incorretos");
});
