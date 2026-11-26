import type { RequestHandler } from "express";

import type { Role } from "../database/generated/enums.js";
import { HttpProblem } from "./problem.js";

export function requireRole(
  ...allowedRoles: [Role, ...Role[]]
): RequestHandler {
  return (_request, response, next) => {
    const user = response.locals.authenticatedUser;
    if (!user) {
      throw new HttpProblem(
        401,
        "Unauthorized",
        "A valid session is required.",
      );
    }
    if (!allowedRoles.includes(user.role)) {
      throw new HttpProblem(403, "Forbidden", "Access denied.");
    }

    next();
  };
}
