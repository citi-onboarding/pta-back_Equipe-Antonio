import type { RequestHandler } from "express";
import { HttpProblem } from "../../shared/http/problem.js";
import { bearerAuthorizationSchema } from "./auth.schemas.js";
import type { AuthService } from "./auth.service.js";

export function invalidSession(): HttpProblem {
  return new HttpProblem(401, "Unauthorized", "A valid session is required.");
}

export function readBearerToken(authorization: string | undefined): string {
  const parsed = bearerAuthorizationSchema.safeParse(authorization);
  if (!parsed.success) throw invalidSession();
  return parsed.data;
}

export function createAuthenticate(
  service: Pick<AuthService, "authenticate">,
): RequestHandler {
  return async (request, response, next) => {
    const user = await service.authenticate(
      readBearerToken(request.get("Authorization")),
    );
    if (!user) throw invalidSession();
    response.locals.authenticatedUser = user;
    next();
  };
}
