import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import type { output } from "zod";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  matchesSchedulerSecret,
  SCHEDULER_SECRET_HEADER,
} from "../../shared/http/scheduler-secret.js";
import {
  goneProblem,
  TriageStorageError,
  type DocumentTriageRepository,
} from "./document-triage.repository.js";
import type { DocumentOrderDrafts } from "./document-triage.order-drafts.js";
import {
  createDocumentTriageService,
  unreadableTriageResult,
  validateTriageResult,
  type DocumentTriageExecution,
} from "./document-triage.service.js";
import {
  importReviewBodySchema,
  orderDraftBodySchema,
  orderImportResponseSchema,
  triageIdParamSchema,
  triageListResponseSchema,
  triagePageQuerySchema,
  triagePurgeResponseSchema,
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
  /** The server always passes it; without it the route does not exist. */
  orderDrafts?: DocumentOrderDrafts;
}

interface PurgeRouterDependencies {
  repository: DocumentTriageRepository;
  now: () => Date;
  schedulerSecret: string | undefined;
  logger: Pick<Logger, "info" | "warn">;
}

export function createDocumentTriagePurgeRouter({
  repository,
  now,
  schedulerSecret,
  logger,
}: PurgeRouterDependencies): Router {
  const router = Router();
  router.post("/purge-expired", async (request, response) => {
    if (
      !matchesSchedulerSecret(
        request.get(SCHEDULER_SECRET_HEADER),
        schedulerSecret,
      )
    ) {
      throw new HttpProblem(
        401,
        "Unauthorized",
        "A valid scheduler secret is required.",
      );
    }
    const at = now();
    let purged: number;
    try {
      purged = await repository.purgeExpired(at);
    } catch (error) {
      // Code and time only: the error can quote SQL or document data.
      logger.warn(
        { code: "TRIAGE_PURGE_FAILED", at: at.toISOString() },
        "Expired triage PDF purge failed",
      );
      throw error;
    }
    logger.info({ purged, at: at.toISOString() }, "Expired triage PDFs purged");
    sendValidated(response, triagePurgeResponseSchema, { purged });
  });
  return router;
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

// A body, even an optional one, is never of another media type.
function assertJsonIfPresent(request: Request) {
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

function notFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Document triage was not found.");
}

export function createDocumentTriageRouter({
  repository,
  execution,
  uploadLimiter,
  now,
  logger,
  orderDrafts,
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

  if (orderDrafts) {
    router.post(
      "/:id/order-draft",
      requireRole("SELLER"),
      async (request, response) => {
        const { id } = triageIdParamSchema.parse(request.params);
        assertJsonIfPresent(request);
        const { customerCode } = orderDraftBodySchema.parse(request.body ?? {});
        const result = await readStored(
          () =>
            orderDrafts.create({
              session: sessionOf(response),
              documentId: id,
              customerCode,
              // The same limit as the upload: both are paid analyses.
              beforePaidAnalysis: () =>
                applyMiddleware(uploadLimiter, request, response),
            }),
          id,
        );
        response.status(201);
        sendValidated(response, orderImportResponseSchema, result);
      },
    );
  }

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
    if ("purged" in result) {
      throw goneProblem();
    }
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

/** Mounted on the orders path: the printed lines of a draft made from a PDF. */
export function createOrderImportLinesRouter(
  orderDrafts: DocumentOrderDrafts,
): Router {
  const router = Router();
  // Not FINANCE: the printed text is document content (ADR-0026).
  router.get(
    "/:id/import-lines",
    requireRole("SELLER", "MANAGER"),
    async (request, response) => {
      const { id } = triageIdParamSchema.parse(request.params);
      sendValidated(
        response,
        orderImportResponseSchema,
        await orderDrafts.lines(sessionOf(response), id),
      );
    },
  );
  router.put(
    "/:id/import-review",
    requireRole("SELLER"),
    async (request, response) => {
      const { id } = triageIdParamSchema.parse(request.params);
      const body = importReviewBodySchema.parse(request.body);
      sendValidated(
        response,
        orderImportResponseSchema,
        await orderDrafts.review(sessionOf(response), id, body),
      );
    },
  );
  return router;
}
