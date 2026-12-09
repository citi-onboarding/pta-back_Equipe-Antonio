import { Router } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import { noticesResponseSchema } from "./notices.schemas.js";
import type { createNoticesService } from "./notices.service.js";

export function createNoticesRouter(
  service: ReturnType<typeof createNoticesService>,
): Router {
  const router = Router();
  router.get(
    "/",
    requireRole("MANAGER", "FINANCE", "SELLER"),
    async (_request, response) => {
      const user = response.locals.authenticatedUser;
      if (
        user?.role !== "MANAGER" &&
        user?.role !== "FINANCE" &&
        user?.role !== "SELLER"
      ) {
        throw new HttpProblem(403, "Forbidden", "Access denied.");
      }
      sendValidated(
        response,
        noticesResponseSchema,
        await service.list(
          user.role === "SELLER"
            ? { role: user.role, userId: user.id }
            : { role: user.role },
        ),
      );
    },
  );
  return router;
}
