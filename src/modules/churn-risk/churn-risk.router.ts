import { type Response, Router } from "express";

import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  churnContactClearedResponseSchema,
  churnContactParamsSchema,
  churnContactResponseSchema,
  churnRiskListResponseSchema,
  churnRiskQuerySchema,
  churnRiskSessionSchema,
} from "./churn-risk.schemas.js";
import type { createChurnRiskService } from "./churn-risk.service.js";

type ChurnRiskService = ReturnType<typeof createChurnRiskService>;

function sessionOf(response: Response) {
  const session = churnRiskSessionSchema.safeParse(
    response.locals.authenticatedUser,
  );
  if (!session.success) {
    throw new Error("The session did not match the churn risk session schema.");
  }
  return session.data;
}

export function createChurnRiskRouter(service: ChurnRiskService): Router {
  const router = Router();
  const allowRiskReaders = requireRole("SELLER", "MANAGER");

  router.get("/", allowRiskReaders, async (request, response) => {
    const query = churnRiskQuerySchema.parse(request.query);
    const list = await service.list(sessionOf(response), query);

    sendValidated(response, churnRiskListResponseSchema, list);
  });

  router.post(
    "/:customerCode/contact",
    allowRiskReaders,
    async (request, response) => {
      const { customerCode } = churnContactParamsSchema.parse(request.params);
      const contact = await service.recordContact(
        sessionOf(response),
        customerCode,
      );

      response.status(201);
      sendValidated(response, churnContactResponseSchema, contact);
    },
  );

  router.delete(
    "/:customerCode/contact",
    allowRiskReaders,
    async (request, response) => {
      const { customerCode } = churnContactParamsSchema.parse(request.params);
      const cleared = await service.clearContact(
        sessionOf(response),
        customerCode,
      );

      sendValidated(response, churnContactClearedResponseSchema, cleared);
    },
  );

  return router;
}
