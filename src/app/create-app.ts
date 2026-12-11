import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import Anthropic from "@anthropic-ai/sdk";
import cors from "cors";
import express from "express";
import type { Express } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import swaggerUi from "swagger-ui-express";

import { createAuthRepository } from "../modules/auth/auth.repository.js";
import { createAgentRunsRouter } from "../modules/agent-runs/agent-runs.router.js";
import {
  createAuthenticate,
  invalidSession,
} from "../modules/auth/auth.middleware.js";
import {
  createLoginRouter,
  createSessionRouter,
} from "../modules/auth/auth.router.js";
import { createAuthService } from "../modules/auth/auth.service.js";
import { createChurnRiskRepository } from "../modules/churn-risk/churn-risk.repository.js";
import { createChurnRiskRouter } from "../modules/churn-risk/churn-risk.router.js";
import { createChurnRiskService } from "../modules/churn-risk/churn-risk.service.js";
import { createContractsRepository } from "../modules/contracts/contracts.repository.js";
import { createContractsRouter } from "../modules/contracts/contracts.router.js";
import { createContractsService } from "../modules/contracts/contracts.service.js";
import { createContractProposalsRepository } from "../modules/contract-proposals/contract-proposals.repository.js";
import {
  createContractProposalsRouter,
  createProposalFromTriageRouter,
} from "../modules/contract-proposals/contract-proposals.router.js";
import { createCustomersRepository } from "../modules/customers/customers.repository.js";
import {
  createCustomerRefreshRouter,
  createCustomersRouter,
} from "../modules/customers/customers.router.js";
import { createCustomersService } from "../modules/customers/customers.service.js";
import {
  createDocumentTriagePurgeRouter,
  createDocumentTriageRouter,
  createOrderImportLinesRouter,
} from "../modules/document-triage/document-triage.router.js";
import { createDocumentForwardsRepository } from "../modules/document-triage/document-triage.forwards.repository.js";
import { createDocumentForwardsRouter } from "../modules/document-triage/document-triage.forwards.router.js";
import { createOrderImportRepository } from "../modules/document-triage/document-triage.order-imports.repository.js";
import {
  createDocumentTriageRepository,
  recoverAbandonedTriageDocuments,
} from "../modules/document-triage/document-triage.repository.js";
import type { DocumentTriageExecution } from "../modules/document-triage/document-triage.service.js";
import { createClaudeDocumentAnalyzer } from "../shared/ai/claude-document-analyzer.js";
import { createClaudeContractAnalyzer } from "../shared/ai/claude-contract-analyzer.js";
import { createClaudeOrderExtractor } from "../shared/ai/claude-order-extractor.js";
import {
  createErpSyncRunRouter,
  createErpSyncStatusRouter,
  type ErpSyncHttpDependencies,
} from "../modules/erp-sync/erp-sync.router.js";
import { createHistoryLoadRepository } from "../modules/history-load/history-load.repository.js";
import { createHistoryLoadRouter } from "../modules/history-load/history-load.router.js";
import { createOrdersRepository } from "../modules/orders/orders.repository.js";
import {
  createFinanceQueueRouter,
  createOrdersRouter,
} from "../modules/orders/orders.router.js";
import { orderPriceQuoteHeader } from "../modules/orders/orders.schemas.js";
import { createOrdersService } from "../modules/orders/orders.service.js";
import { createProductsRepository } from "../modules/products/products.repository.js";
import { createProductsRouter } from "../modules/products/products.router.js";
import { createProductsService } from "../modules/products/products.service.js";
import { createMonitoringMetricsRouter } from "../modules/monitoring-metrics/monitoring-metrics.router.js";
import { createSalesDashboardRouter } from "../modules/sales-dashboard/sales-dashboard.router.js";
import { createUsersRepository } from "../modules/users/users.repository.js";
import { createUsersRouter } from "../modules/users/users.router.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import {
  HttpProblem,
  notFoundHandler,
  problemHandler,
} from "../shared/http/problem.js";
import { noStore } from "../shared/http/no-store.js";
import { createLogger } from "../shared/logging/logger.js";
import { createAgentRunRepository } from "../shared/ai/agent-run-repository.js";
import { createAiRunGovernance } from "../shared/ai/agent-run-recorder.js";
import { resolveModelPrices } from "../shared/ai/model-prices.js";
import { createApiContract } from "./create-api-contract.js";
import { createContractProposalService } from "./create-contract-proposal.js";
import {
  createCatalogReader,
  createDocumentOrderDrafts,
  type OrderExtraction,
} from "./create-document-order-draft.js";
import {
  createCustomerRefresh,
  type CustomerRefreshOverrides,
} from "./create-customer-refresh.js";
import { createDocumentTriageCustomers } from "./create-document-triage-customers.js";
import { createNoticesHttp } from "./create-notices-http.js";
import {
  createOrderSubmission,
  type OrderSubmissionOverrides,
} from "./create-order-submission.js";
import { createErpSyncHttpDependencies } from "./create-erp-sync-http.js";
import { purgeExpiredTriageData } from "./purge-expired-triage-data.js";
import {
  createMonitoringMetricsHttpDependencies,
  type MonitoringMetricsOptions,
} from "./create-monitoring-metrics-http.js";
import {
  createSalesDashboardHttpDependencies,
  type SalesDashboardOptions,
} from "./create-sales-dashboard-http.js";

interface DocumentTriageOptions {
  purge?: (now: Date) => Promise<number>;
  governance?: DocumentTriageExecution["governance"];
  customers?: DocumentTriageExecution["customers"];
  analyzer?: DocumentTriageExecution["analyzer"];
  client?: Pick<Anthropic, "messages">;
  now?: () => Date;
}

interface CreateAppOptions {
  database: Database;
  environment: Environment;
  erpSync?: Partial<ErpSyncHttpDependencies>;
  orderSubmission?: OrderSubmissionOverrides;
  salesDashboard?: SalesDashboardOptions;
  monitoringMetrics?: MonitoringMetricsOptions;
  documentTriage?: DocumentTriageOptions;
  contractProposal?: {
    analyzer?: ReturnType<typeof createClaudeContractAnalyzer>;
    governance?: ReturnType<typeof createAiRunGovernance>;
    now?: () => Date;
  };
  churnRisk?: { now?: () => Date };
  customerRefresh?: CustomerRefreshOverrides;
  logger?: ReturnType<typeof createLogger>;
}

export function createApp({
  database,
  environment,
  erpSync = {},
  orderSubmission,
  salesDashboard = {},
  monitoringMetrics = {},
  documentTriage,
  contractProposal,
  churnRisk,
  customerRefresh,
  logger: suppliedLogger,
}: CreateAppOptions): Express {
  const app = express();
  const logger = suppliedLogger ?? createLogger(environment);
  const openApiDocument = createApiContract();

  app.disable("x-powered-by");
  if (environment.TRUST_PROXY_HOPS > 0)
    app.set("trust proxy", environment.TRUST_PROXY_HOPS);
  app.use(helmet());
  // Before everything else under the API, so refusals and errors carry it too.
  app.use("/api/v1", noStore);
  app.use(
    pinoHttp({
      logger,
      genReqId: (request, response) => {
        const requestId =
          request.headers["x-request-id"]?.toString() ?? randomUUID();
        response.setHeader("x-request-id", requestId);
        return requestId;
      },
      serializers: {
        req: (request: IncomingMessage & { id?: unknown }) => ({
          id: request.id,
          method: request.method,
          url: request.url?.startsWith("/api/v1/document-triage")
            ? "/api/v1/document-triage"
            : request.url?.startsWith("/api/v1/document-forwards")
              ? "/api/v1/document-forwards"
              : request.url?.split("?", 1)[0],
        }),
        res: (response: ServerResponse) => ({
          statusCode: response.statusCode,
        }),
      },
    }),
  );
  app.use(
    cors({
      credentials: true,
      // 35.3: Retry-After says how long to wait before a retry.
      exposedHeaders: [orderPriceQuoteHeader, "Retry-After"],
      origin(origin, callback) {
        callback(null, !origin || environment.corsOrigins.includes(origin));
      },
    }),
  );
  // The limiter comes before the body reader, so a body that cannot be read
  // also counts against the limit.
  if (environment.NODE_ENV !== "test") {
    app.use(
      rateLimit({
        windowMs: 60_000,
        limit: 100,
        standardHeaders: "draft-8",
        legacyHeaders: false,
      }),
    );
  }
  // No client compresses a request body. Refusing every content encoding but
  // identity (415) keeps zlib away from bodies sent by anyone, before login.
  const parseJson = express.json({ limit: "1mb", inflate: false });
  app.use((request, response, next) => {
    if (
      !triageExecution &&
      request.method === "POST" &&
      /^\/api\/v1\/document-triage\/?$/i.test(request.path)
    ) {
      next();
      return;
    }
    parseJson(request, response, next);
  });

  app.get("/health/live", (_request, response) =>
    response.json({ status: "ok" }),
  );
  app.get("/health/ready", async (_request, response) => {
    try {
      await database.$queryRaw`SELECT 1`;
      response.json({ status: "ready" });
    } catch {
      response.status(503).json({ status: "not-ready" });
    }
  });
  if (environment.NODE_ENV !== "production") {
    app.get("/openapi.json", (_request, response) =>
      response.json(openApiDocument),
    );
    app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));
  }

  const authService = createAuthService(
    createAuthRepository(database),
    environment.SESSION_TTL_HOURS,
    Date.now,
  );
  const authenticate = createAuthenticate(authService);
  const erpSyncDependencies: ErpSyncHttpDependencies = {
    ...createErpSyncHttpDependencies(
      database,
      environment,
      authenticate,
      logger.child({ module: "erp-sync" }),
    ),
    ...erpSync,
  };
  const triageRepository = createDocumentTriageRepository(database);
  const orderImportRepository = createOrderImportRepository(database);
  const forwardsRepository = createDocumentForwardsRepository(database);
  const contractProposalsRepository =
    createContractProposalsRepository(database);
  app.use("/api/v1/auth", createLoginRouter(authService));
  // The scheduler authenticates with X-Sync-Secret, not a session, so the run
  // route mounts before the session middleware rejects anonymous requests.
  app.use("/api/v1/erp-sync", createErpSyncRunRouter(erpSyncDependencies));
  app.use(
    "/api/v1/document-triage",
    createDocumentTriagePurgeRouter({
      repository: {
        ...triageRepository,
        purgeExpired: (at) =>
          documentTriage?.purge
            ? documentTriage.purge(at)
            : purgeExpiredTriageData(
                {
                  documents: triageRepository,
                  imports: orderImportRepository,
                  proposals: contractProposalsRepository,
                  forwards: forwardsRepository,
                },
                at,
              ),
      },
      now: () => new Date(),
      schedulerSecret: environment.SYNC_CRON_SECRET,
      logger: logger.child({ module: "document-triage" }),
    }),
  );
  app.use("/api/v1", authenticate);
  app.use("/api/v1/auth", createSessionRouter(authService));
  const agentRuns = createAgentRunRepository(
    database,
    recoverAbandonedTriageDocuments,
  );
  app.use(
    "/api/v1/agent-runs",
    createAgentRunsRouter(agentRuns, environment.AI_SPEND_LIMIT_MICROS),
  );
  app.use("/api/v1/erp-sync", createErpSyncStatusRouter(erpSyncDependencies));
  app.use(
    "/api/v1/history-load",
    createHistoryLoadRouter(createHistoryLoadRepository(database)),
  );
  app.use("/api/v1/users", createUsersRouter(createUsersRepository(database)));
  const customersNow = customerRefresh?.now ?? (() => new Date());
  const customersService = createCustomersService(
    createCustomersRepository(database),
    customersNow,
  );
  app.use("/api/v1/customers", createCustomersRouter(customersService));
  app.use(
    "/api/v1/customers",
    createCustomerRefreshRouter(
      createCustomerRefresh({
        database,
        environment,
        records: customersService,
        logger: logger.child({ module: "customer-refresh" }),
        now: customersNow,
        fetch: customerRefresh?.fetch,
      }),
    ),
  );
  const contractsService = createContractsService(
    createContractsRepository(database),
    () => new Date(),
    environment.CONTRACT_NOTICE_WARNING_DAYS,
  );
  app.use(
    "/api/v1/notices",
    createNoticesHttp(database, environment.CONTRACT_NOTICE_WARNING_DAYS),
  );
  app.use("/api/v1/contracts", createContractsRouter(contractsService));
  const churnRiskService = createChurnRiskService(
    createChurnRiskRepository(database),
    churnRisk?.now ?? (() => new Date()),
  );
  app.use("/api/v1/churn-risk", createChurnRiskRouter(churnRiskService));
  const aiModel = environment.AI_MODEL ?? "claude-opus-5-5";
  const aiPrices = resolveModelPrices(aiModel, {
    inputPerMtokMicros: environment.AI_PRICE_INPUT_PER_MTOK_MICROS,
    outputPerMtokMicros: environment.AI_PRICE_OUTPUT_PER_MTOK_MICROS,
    cacheWritePerMtokMicros: environment.AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS,
    cacheReadPerMtokMicros: environment.AI_PRICE_CACHE_READ_PER_MTOK_MICROS,
  });
  const triageRequested = Boolean(
    environment.ANTHROPIC_API_KEY && environment.AI_TRIAGE_ENABLED,
  );
  // A call that cannot be priced would not count against the spending limit.
  if (triageRequested && !aiPrices) {
    logger.error(
      { module: "ai-runs", code: "AI_MODEL_WITHOUT_PRICE", model: aiModel },
      "AI analysis is off: the configured model has no price.",
    );
  }
  // One client, governance and model for both readings of a document.
  const ai =
    triageRequested && aiPrices
      ? {
          client:
            documentTriage?.client ??
            new Anthropic({
              apiKey: environment.ANTHROPIC_API_KEY,
              maxRetries: 0,
              timeout: environment.AI_REQUEST_TIMEOUT_MS ?? 120_000,
            }),
          governance: createAiRunGovernance(agentRuns, {
            model: aiModel,
            logger: logger.child({ module: "ai-runs" }),
            prices: aiPrices,
            spendLimitMicros: environment.AI_SPEND_LIMIT_MICROS,
            reserveMicros: environment.AI_RUN_RESERVE_MICROS,
          }),
          model: {
            model: aiModel,
            effort: environment.AI_EFFORT ?? "low",
            timeoutMs: environment.AI_REQUEST_TIMEOUT_MS ?? 120_000,
          },
        }
      : undefined;
  const triageExecution: DocumentTriageExecution | undefined = ai && {
    governance: documentTriage?.governance ?? ai.governance,
    customers:
      documentTriage?.customers ?? createDocumentTriageCustomers(database),
    analyzer:
      documentTriage?.analyzer ??
      createClaudeDocumentAnalyzer(ai.client, ai.model),
  };
  const orderExtraction: OrderExtraction | undefined = ai && {
    governance: ai.governance,
    extractor: createClaudeOrderExtractor(ai.client, ai.model),
    timeoutMs: ai.model.timeoutMs,
  };
  const proposalExecution =
    ai && aiPrices
      ? {
          governance:
            contractProposal?.governance ??
            // The shared repository carries the triage recovery: admission may
            // close an abandoned triage run, and its document must fail too.
            createAiRunGovernance(agentRuns, {
              model: aiModel,
              logger: logger.child({ module: "ai-runs" }),
              prices: aiPrices,
              spendLimitMicros: environment.AI_SPEND_LIMIT_MICROS,
              reserveMicros: environment.AI_RUN_RESERVE_MICROS,
              purpose: "contract_extraction",
            }),
          analyzer:
            contractProposal?.analyzer ??
            createClaudeContractAnalyzer(ai.client, ai.model),
          timeoutMs: ai.model.timeoutMs,
          logger: logger.child({ module: "contract-proposals" }),
        }
      : undefined;
  // Unlike the general limiter, it is also on in tests. The count lives in the
  // process memory and includes the attempts refused afterwards.
  const uploadLimiter = rateLimit({
    windowMs: 3_600_000,
    limit: environment.AI_TRIAGE_USER_LIMIT_PER_HOUR,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (_request, response) => {
      const user = response.locals.authenticatedUser;
      if (!user) throw invalidSession();
      return user.id;
    },
    handler: (_request, _response, next) => {
      next(
        new HttpProblem(
          429,
          "Too Many Requests",
          "Limite de envios por hora atingido.",
        ),
      );
    },
  });
  const proposalService = createContractProposalService(
    contractProposalsRepository,
    proposalExecution,
    contractProposal?.now ?? (() => new Date()),
  );
  app.use(
    "/api/v1/contract-proposals",
    createContractProposalsRouter(proposalService),
  );
  app.use(
    "/api/v1/document-triage",
    // The same limit as the upload and the order draft: all are paid analyses.
    createProposalFromTriageRouter(proposalService, uploadLimiter),
  );
  app.use(
    "/api/v1/products",
    createProductsRouter(
      createProductsService(createProductsRepository(database)),
    ),
  );
  // D64: whoever starts the server sees whether it creates real ERP orders.
  if (environment.ERP_ORDER_WRITES === "on") {
    logger.info(
      { code: "ERP_ORDER_WRITES", erpOrderWrites: "on" },
      "ERP order writes are ON: every submitted order becomes a real order in the configured ERP.",
    );
  } else {
    logger.info(
      { code: "ERP_ORDER_WRITES", erpOrderWrites: "off" },
      "ERP order writes are off: order submission answers 503.",
    );
  }
  const ordersNow = orderSubmission?.now ?? (() => new Date());
  const orderDependencies = createOrderSubmission(
    database,
    environment,
    logger.child({ module: "orders" }),
    ordersNow,
    orderSubmission,
  );
  // D34: 10 submissions per minute per user, also in tests. Like the upload
  // limiter, the count lives in the process memory.
  const submitLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (_request, response) => {
      const user = response.locals.authenticatedUser;
      if (!user) throw invalidSession();
      return user.id;
    },
    handler: (_request, _response, next) => {
      next(
        new HttpProblem(
          429,
          "Too Many Requests",
          "Muitos envios em pouco tempo. Tente de novo em 1 minuto.",
        ),
      );
    },
  });
  const ordersRepository = createOrdersRepository(database);
  const ordersService = createOrdersService(
    ordersRepository,
    ordersNow,
    {
      importReview: (orderId) => orderImportRepository.reviewState(orderId),
    },
    orderDependencies,
  );
  const triageLogger = logger.child({ module: "document-triage" });
  const triageNow = documentTriage?.now ?? (() => new Date());
  const orderDrafts = createDocumentOrderDrafts({
    documents: triageRepository,
    imports: orderImportRepository,
    orders: ordersService,
    findProducts: (codes) => ordersRepository.findProducts(codes),
    readCatalog: createCatalogReader(database),
    extraction: orderExtraction,
    logger: triageLogger,
    now: triageNow,
  });
  app.use(
    "/api/v1/document-triage",
    createDocumentTriageRouter({
      repository: triageRepository,
      execution: triageExecution,
      uploadLimiter,
      orderDrafts,
      now: triageNow,
      logger: triageLogger,
    }),
  );
  app.use(
    "/api/v1/document-forwards",
    createDocumentForwardsRouter({
      repository: forwardsRepository,
      now: triageNow,
      logger: triageLogger,
    }),
  );
  app.use("/api/v1/orders", createOrderImportLinesRouter(orderDrafts));
  app.use(
    "/api/v1/orders",
    createOrdersRouter(ordersService, { submitLimiter }),
  );
  app.use("/api/v1/finance-queue", createFinanceQueueRouter(ordersService));
  app.use(
    "/api/v1/sales-dashboard",
    createSalesDashboardRouter(
      createSalesDashboardHttpDependencies(database, salesDashboard),
    ),
  );
  app.use(
    "/api/v1/monitoring-metrics",
    createMonitoringMetricsRouter(
      createMonitoringMetricsHttpDependencies(
        database,
        environment,
        monitoringMetrics,
      ),
    ),
  );
  app.use(notFoundHandler);
  app.use(problemHandler);

  return app;
}
