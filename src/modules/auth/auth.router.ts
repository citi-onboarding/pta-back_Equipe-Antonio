import { Router } from "express";
import type { RequestHandler } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import { validate } from "../../shared/http/validate.js";
import {
  currentUserSchema,
  loginRequestSchema,
  loginResponseSchema,
} from "./auth.schemas.js";
import type { LoginRequest } from "./auth.schemas.js";
import { invalidSession, readBearerToken } from "./auth.middleware.js";
import type { AuthService } from "./auth.service.js";

export function createLoginRouter(service: Pick<AuthService, "login">): Router {
  const router = Router();
  const login: RequestHandler<
    Record<string, never>,
    unknown,
    LoginRequest
  > = async (request, response) => {
    const result = await service.login(request.body, {
      clientAddress: request.ip ?? "",
    });
    if (result.outcome === "throttled") {
      request.log.warn({ throttle: result.limit }, "Sign-in throttled");
      response.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpProblem(
        429,
        "Too Many Requests",
        "Muitas tentativas. Tente novamente em alguns minutos.",
      );
    }
    if (result.outcome === "invalid-credentials") {
      throw new HttpProblem(401, "Unauthorized", "E-mail ou senha incorretos");
    }

    sendValidated(response.status(200), loginResponseSchema, {
      token: result.token,
      user: result.user,
    });
  };

  router.post("/login", validate({ body: loginRequestSchema }), login);
  return router;
}
export function createSessionRouter(
  service: Pick<AuthService, "logout">,
): Router {
  const router = Router();
  router.get("/me", (_request, response) => {
    const user = response.locals.authenticatedUser;
    if (user === undefined) throw new Error("The current user is missing.");
    sendValidated(response, currentUserSchema, user);
  });
  router.post("/logout", async (request, response) => {
    const revoked = await service.logout(
      readBearerToken(request.get("Authorization")),
    );
    if (!revoked) throw invalidSession();

    response.status(204).end();
  });

  return router;
}
