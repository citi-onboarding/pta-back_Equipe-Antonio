import { Router } from "express";

import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import { contractListResponseSchema } from "./contracts.schemas.js";
import type { createContractsService } from "./contracts.service.js";

type ContractsService = ReturnType<typeof createContractsService>;

export function createContractsRouter(service: ContractsService): Router {
  const router = Router();

  // Only the manager reads contracts; the role is checked on the server.
  router.get("/", requireRole("MANAGER"), async (_request, response) => {
    sendValidated(response, contractListResponseSchema, await service.list());
  });

  return router;
}
