import { Router } from "express";
import type { RequestHandler } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { validate } from "../../shared/http/validate.js";
import {
  bearerAuthorizationSchema,
  currentUserSchema,
  loginRequestSchema,
  loginResponseSchema,
} from "./auth.schemas.js";
import type { LoginRequest } from "./auth.schemas.js";
import type { createAuthService } from "./auth.service.js";

function invalidSession(): HttpProblem {
  return new HttpProblem(401, "Unauthorized", "A valid session is required.");
}

function readBearerToken(authorization: string | undefined): string {
  const parsed = bearerAuthorizationSchema.safeParse(authorization);
  if (!parsed.success) throw invalidSession();
  return parsed.data;
}

export function createAuthRouter(
  service: ReturnType<typeof createAuthService>,
): Router {
  const router = Router();
  const login: RequestHandler<
    Record<string, never>,
    unknown,
    LoginRequest
  > = async (request, response) => {
    const result = await service.login(request.body);
    if (!result) {
      throw new HttpProblem(401, "Unauthorized", "E-mail ou senha incorretos");
    }

    response.status(200).json(loginResponseSchema.parse(result));
  };

  router.post("/login", validate({ body: loginRequestSchema }), login);
  router.get("/me", async (request, response) => {
    const user = await service.currentUser(
      readBearerToken(request.get("Authorization")),
    );
    if (!user) throw invalidSession();

    response.json(currentUserSchema.parse(user));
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
