import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { problemHandler } from "../../shared/http/problem.js";
import { createLoginRouter, createSessionRouter } from "./auth.router.js";
const body = { email: "seller@example.com", password: "test password" };
async function loginRequest(outcome: object) {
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

it("answers a generic 500 and logs no credentials when login builds an invalid user", async () => {
  const logError = vi.fn();
  const token = "private-login-token";
  const email = "private@example.com";
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.id = "login-request-id";
    Object.assign(req, { log: { error: logError } });
    next();
  });
  app.use(
    createLoginRouter({
      login: vi.fn().mockResolvedValue({
        outcome: "success",
        token,
        user: { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", email },
      }),
    }),
  );
  app.use(problemHandler);

  const response = await request(app).post("/login").send(body);

  expect(response.status).toBe(500);
  expect(response.type).toBe("application/problem+json");
  expect(response.body).toEqual({
    type: "about:blank",
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected error occurred.",
    instance: "/login",
    requestId: "login-request-id",
  });
  expect(logError).toHaveBeenCalledOnce();
  expect((logError.mock.calls[0]?.[0] as { err: Error }).err.message).toBe(
    "A response did not match its schema.",
  );
  const logged = JSON.stringify(logError.mock.calls);
  expect(logged).not.toContain(token);
  expect(logged).not.toContain(email);
  expect(logged).not.toContain(body.password);
  expect(logged).not.toContain("role");
});

it("answers a generic 500 and logs no email when current user response is invalid", async () => {
  const logError = vi.fn();
  const email = "private@example.com";
  const app = express();
  app.use((req, res, next) => {
    req.id = "me-request-id";
    Object.assign(req, { log: { error: logError } });
    Object.assign(res.locals, {
      authenticatedUser: {
        id: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        email,
      },
    });
    next();
  });
  app.use(createSessionRouter({ logout: vi.fn() }));
  app.use(problemHandler);

  const response = await request(app).get("/me");

  expect(response.status).toBe(500);
  expect(response.body).toMatchObject({
    title: "Internal Server Error",
    detail: "An unexpected error occurred.",
    requestId: "me-request-id",
  });
  expect(logError).toHaveBeenCalledOnce();
  expect((logError.mock.calls[0]?.[0] as { err: Error }).err.message).toBe(
    "A response did not match its schema.",
  );
  expect(JSON.stringify(logError.mock.calls)).not.toContain(email);
  expect(JSON.stringify(logError.mock.calls)).not.toContain("role");
});

it("keeps an invalid login request at 400 without calling the service", async () => {
  const login = vi.fn();
  const app = express();
  app.use(express.json(), createLoginRouter({ login }), problemHandler);

  const response = await request(app).post("/login").send({ email: "bad" });

  expect(response.status).toBe(400);
  expect(login).not.toHaveBeenCalled();
});
