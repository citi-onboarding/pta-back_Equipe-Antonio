import { Router } from "express";
import type { RequestHandler } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { validate } from "../../shared/http/validate.js";
import { loginRequestSchema, loginResponseSchema } from "./auth.schemas.js";
import type { LoginRequest } from "./auth.schemas.js";
import type { createAuthService } from "./auth.service.js";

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

  return router;
}
