import { Router } from "express";
import type { RequestHandler, Response } from "express";
import type { z } from "zod";

import { applyMiddleware } from "../../shared/http/apply-middleware.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import { HttpProblem } from "../../shared/http/problem.js";
import {
  proposalIdParamSchema,
  proposalResponseSchema,
  contractCreatedResponseSchema,
} from "./contract-proposals.schemas.js";
import type { proposalSchema } from "./contract-proposals.schemas.js";

export interface ProposalRouteService {
  create(
    documentId: string,
    userId: string,
    options: {
      /** Awaited right before the paid analysis; rejects over the limit. */
      beforePaidAnalysis: () => Promise<void>;
    },
  ): Promise<z.input<typeof proposalSchema>>;
  read(id: string): Promise<z.input<typeof proposalSchema>>;
  confirm(
    id: string,
    userId: string,
    body: unknown,
  ): Promise<z.input<typeof contractCreatedResponseSchema>["contract"]>;
  discard(id: string, userId: string): Promise<void>;
}

function managerId(response: Response): string {
  const user = response.locals.authenticatedUser;
  if (!user)
    throw new HttpProblem(401, "Unauthorized", "A valid session is required.");
  return user.id;
}

/**
 * `limiter` counts only the request that is about to pay a read of the PDF,
 * like the order draft: a stored proposal or a 409 does not count.
 */
export function createProposalFromTriageRouter(
  service: ProposalRouteService,
  limiter: RequestHandler,
): Router {
  const router = Router();
  router.post(
    "/:id/contract-proposal",
    requireRole("MANAGER"),
    async (request, response) => {
      const { id } = proposalIdParamSchema.parse(request.params);
      const proposal = await service.create(id, managerId(response), {
        beforePaidAnalysis: () => applyMiddleware(limiter, request, response),
      });
      response.status(201);
      sendValidated(response, proposalResponseSchema, { proposal });
    },
  );
  return router;
}

export function createContractProposalsRouter(
  service: ProposalRouteService,
): Router {
  const router = Router();
  router.get("/:id", requireRole("MANAGER"), async (request, response) => {
    const { id } = proposalIdParamSchema.parse(request.params);
    sendValidated(response, proposalResponseSchema, {
      proposal: await service.read(id),
    });
  });
  router.post(
    "/:id/confirm",
    requireRole("MANAGER"),
    async (request, response) => {
      const { id } = proposalIdParamSchema.parse(request.params);
      const contract = await service.confirm(
        id,
        managerId(response),
        request.body,
      );
      response.status(201);
      sendValidated(response, contractCreatedResponseSchema, { contract });
    },
  );
  router.post(
    "/:id/discard",
    requireRole("MANAGER"),
    async (request, response) => {
      const { id } = proposalIdParamSchema.parse(request.params);
      await service.discard(id, managerId(response));
      response.status(204).send();
    },
  );
  return router;
}
