import { Router } from "express";
import type { Request, Response } from "express";
import type { Logger } from "pino";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  TriageStorageError,
  goneProblem,
} from "./document-triage.repository.js";
import type { DocumentForwardsRepository } from "./document-triage.forwards.repository.js";
import {
  forwardBodySchema,
  forwardIdParamSchema,
  forwardListQuerySchema,
  forwardListResponseSchema,
  forwardProblemTypes,
  forwardResponseSchema,
  forwardSessionSchema,
  forwardStateResponseSchema,
} from "./document-triage.forwards.schemas.js";
import { attachmentDisposition } from "./document-triage.upload.js";

interface DocumentForwardsRouterDependencies {
  repository: DocumentForwardsRepository;
  now: () => Date;
  logger: Pick<Logger, "info" | "warn">;
}

function sessionOf(response: Response) {
  const parsed = forwardSessionSchema.safeParse(
    response.locals.authenticatedUser,
  );
  if (!parsed.success) throw new Error("The forward session is invalid.");
  return parsed.data;
}

type Session = ReturnType<typeof sessionOf>;

/** The roles that upload, and so that forward, are never FINANCE. */
function senderOf(session: Session) {
  return {
    id: session.id,
    role:
      session.role === "MANAGER" ? ("MANAGER" as const) : ("SELLER" as const),
  };
}

/** `received` is for the destination roles, `sent` for the uploading ones. */
function boxOf(box: "received" | "sent", session: Session) {
  if (box === "received") {
    if (session.role === "SELLER") return null;
    return { box, role: session.role } as const;
  }
  if (session.role === "FINANCE") return null;
  return { box, senderId: session.id } as const;
}

// A body is never of another media type.
function assertJson(request: Request) {
  const carriesBody =
    Number(request.get("Content-Length") ?? 0) > 0 ||
    request.get("Transfer-Encoding") !== undefined;
  if (carriesBody && !request.is("application/json")) {
    throw new HttpProblem(
      415,
      "Unsupported Media Type",
      "The request body must use application/json.",
    );
  }
}

// The same body for a missing, foreign or expired document: nothing tells them apart.
function notFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Document forward was not found.");
}

export function createDocumentForwardsRouter({
  repository,
  now,
  logger,
}: DocumentForwardsRouterDependencies): Router {
  const router = Router();
  const readStored = async <T>(operation: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    try {
      return await operation();
    } catch (error) {
      if (error instanceof TriageStorageError) {
        logger.warn(
          {
            code: "TRIAGE_STORAGE_FAILED",
            durationMs: Math.max(0, Date.now() - startedAt),
          },
          "Document forward storage failed",
        );
      }
      throw error;
    }
  };

  router.post(
    "/",
    requireRole("SELLER", "MANAGER"),
    async (request, response) => {
      assertJson(request);
      const { documentId, destination } = forwardBodySchema.parse(request.body);
      const session = sessionOf(response);
      const outcome = await readStored(() =>
        repository.forward({
          documentId,
          destination,
          sender: senderOf(session),
          at: now(),
        }),
      );
      if (outcome.status === "not-found") throw notFound();
      if (outcome.status === "not-forwardable") {
        throw new HttpProblem(
          409,
          "Conflict",
          "Só um documento classificado como outro pode ser encaminhado.",
          forwardProblemTypes.notForwardable,
        );
      }
      if (outcome.status === "conflict") {
        throw new HttpProblem(
          409,
          "Conflict",
          "O documento já foi encaminhado a outro destino.",
          forwardProblemTypes.alreadyForwarded,
        );
      }
      if (outcome.status === "created") {
        logger.info(
          { code: "DOCUMENT_FORWARDED", documentId, destination },
          "Document forwarded",
        );
      }
      response.status(outcome.status === "created" ? 201 : 200);
      sendValidated(response, forwardResponseSchema, outcome.forward);
    },
  );

  router.get(
    "/",
    requireRole("SELLER", "MANAGER", "FINANCE"),
    async (request, response) => {
      const { box, page } = forwardListQuerySchema.parse(request.query);
      const session = sessionOf(response);
      const scope = boxOf(box, session);
      if (scope === null)
        throw new HttpProblem(403, "Forbidden", "Access denied.");
      const result = await readStored(() =>
        repository.list(scope, page, now()),
      );
      sendValidated(response, forwardListResponseSchema, result);
    },
  );

  router.get(
    "/:documentId/file",
    requireRole("SELLER", "MANAGER", "FINANCE"),
    async (request, response) => {
      const { documentId } = forwardIdParamSchema.parse(request.params);
      const result = await readStored(() =>
        repository.file(documentId, sessionOf(response), now()),
      );
      if (result === null) throw notFound();
      if ("purged" in result) throw goneProblem();
      response.setHeader(
        "Content-Disposition",
        attachmentDisposition(result.fileName),
      );
      response.type("application/pdf").send(result.content);
    },
  );

  router.get(
    "/:documentId",
    requireRole("SELLER", "MANAGER"),
    async (request, response) => {
      const { documentId } = forwardIdParamSchema.parse(request.params);
      const result = await readStored(() =>
        repository.state(documentId, sessionOf(response).id, now()),
      );
      if (result === null) throw notFound();
      sendValidated(response, forwardStateResponseSchema, result);
    },
  );

  return router;
}
