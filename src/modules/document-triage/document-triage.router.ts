import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import type { output } from "zod";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  TriageStorageError,
  type DocumentTriageRepository,
} from "./document-triage.repository.js";
import {
  createDocumentTriageService,
  unreadableTriageResult,
  validateTriageResult,
  type DocumentTriageExecution,
} from "./document-triage.service.js";
import {
  triageIdParamSchema,
  triageListResponseSchema,
  triagePageQuerySchema,
  triageResultSchema,
  triageSessionSchema,
} from "./document-triage.schemas.js";
import {
  attachmentDisposition,
  discardDisabledUpload,
  readPdfUpload,
} from "./document-triage.upload.js";

interface DocumentTriageRouterDependencies {
  repository: DocumentTriageRepository;
  execution: DocumentTriageExecution | undefined;
  uploadLimiter: RequestHandler;
  now: () => Date;
  logger: Pick<Logger, "warn">;
}

function sessionOf(response: Response) {
  const parsed = triageSessionSchema.safeParse(
    response.locals.authenticatedUser,
  );
  if (!parsed.success) throw new Error("The triage session is invalid.");
  return parsed.data;
}

/** Runs a middleware from inside a handler and fails with what it passes on. */
function applyMiddleware(
  middleware: RequestHandler,
  request: Request,
  response: Response,
): Promise<void> {
  return new Promise((resolve, reject) => {
    void middleware(request, response, (error?: unknown) => {
      if (error === undefined) resolve();
      else if (error instanceof Error) reject(error);
      else reject(new Error("The request was not let through."));
    });
  });
}

function notFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Document triage was not found.");
}

export function createDocumentTriageRouter({
  repository,
  execution,
  uploadLimiter,
  now,
  logger,
}: DocumentTriageRouterDependencies): Router {
  const router = Router();
  const service = execution
    ? createDocumentTriageService(repository, execution, logger)
    : undefined;
  const readStored = async <T>(
    operation: () => Promise<T>,
    documentId?: string,
  ): Promise<T> => {
    const startedAt = Date.now();
    try {
      return await operation();
    } catch (error) {
      if (error instanceof TriageStorageError) {
        logger.warn(
          {
            code: "TRIAGE_STORAGE_FAILED",
            documentId,
            durationMs: Math.max(0, Date.now() - startedAt),
          },
          "Document triage storage failed",
        );
      }
      throw error;
    }
  };

  router.post(
    "/",
    requireRole("SELLER", "MANAGER"),
    async (request, response) => {
      if (!service) {
        if (!(await discardDisabledUpload(request))) {
          response.setHeader("Connection", "close");
          throw new HttpProblem(
            413,
            "Content Too Large",
            "Upload body exceeds the byte limit.",
          );
        }
        throw new HttpProblem(
          503,
          "Service Unavailable",
          "Document triage is not available.",
        );
      }
      const upload = await readPdfUpload(request);
      // Only after the file is read: refusing a client that is still sending a
      // large one resets the connection, and the 429 never arrives. Nothing is
      // written before this.
      await applyMiddleware(uploadLimiter, request, response);
      if (upload.pageCount === null) {
        const user = response.locals.authenticatedUser;
        if (user === undefined) {
          throw new HttpProblem(
            401,
            "Unauthorized",
            "A valid session is required.",
          );
        }
        const saved = await readStored(() =>
          repository.saveUnreadable(upload, user.id, now()),
        );
        const result = await readStored(
          () =>
            validateTriageResult(
              repository,
              logger,
              saved.id,
              unreadableTriageResult(saved),
            ),
          saved.id,
        );
        response.status(201);
        sendValidated(response, triageResultSchema, result);
        return;
      }
      const result = await service.classify(upload, sessionOf(response), now());
      response.status(201);
      sendValidated(response, triageResultSchema, result);
    },
  );

  const allowReaders = requireRole("SELLER", "MANAGER");
  router.get("/", allowReaders, async (request, response) => {
    const { page } = triagePageQuerySchema.parse(request.query);
    const result = await readStored(() =>
      repository.list(sessionOf(response), page, now()),
    );
    sendValidated(response, triageListResponseSchema, result);
  });

  router.get("/:id/file", allowReaders, async (request, response) => {
    const { id } = triageIdParamSchema.parse(request.params);
    const result = await readStored(
      () => repository.file(sessionOf(response), id, now()),
      id,
    );
    if (result === null) throw notFound();
    response.setHeader(
      "Content-Disposition",
      attachmentDisposition(result.fileName),
    );
    response.type("application/pdf").send(result.content);
  });

  router.get("/:id", allowReaders, async (request, response) => {
    const { id } = triageIdParamSchema.parse(request.params);
    const result = await readStored(
      () => repository.detail(sessionOf(response), id, now()),
      id,
    );
    if (result === null) throw notFound();
    // The stored result is read back as unknown, so only the runtime check in
    // sendValidated can vouch for it; a mismatch answers a 500.
    sendValidated(
      response,
      triageResultSchema,
      result as output<typeof triageResultSchema>,
    );
  });

  return router;
}
