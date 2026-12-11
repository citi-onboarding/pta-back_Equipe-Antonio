import type { Logger } from "pino";
import type { output } from "zod";

import { rankCatalog } from "../modules/document-triage/document-triage.catalog-search.js";
import type {
  DocumentOrderDrafts,
  OrderImportView,
} from "../modules/document-triage/document-triage.order-drafts.js";
import type {
  LineDecision,
  OrderImportRepository,
  ReviewLine,
  StoredImportedOrderLine,
} from "../modules/document-triage/document-triage.order-imports.repository.js";
import { classifyOrderLines } from "../modules/document-triage/document-triage.order-lines.js";
import type {
  DocumentTriageRepository,
  TriageReadScope,
} from "../modules/document-triage/document-triage.repository.js";
import {
  orderDraftProblemTypes,
  purgedFileDetail,
  type importReviewBodySchema,
  triageResultSchema,
} from "../modules/document-triage/document-triage.schemas.js";
import type { OrdersRepository } from "../modules/orders/orders.service.js";
import {
  maxLines,
  maxQuantity,
  maxTotalCents,
  orderItemsDigest,
  type createOrdersService,
} from "../modules/orders/orders.service.js";
import { orderNotDraftType } from "../modules/orders/orders.schemas.js";
import type { createAiRunGovernance } from "../shared/ai/agent-run-recorder.js";
import {
  AiSpendLimitError,
  ClaudeAnalysisError,
} from "../shared/ai/ai-errors.js";
import type { AiCatalogLookup } from "../shared/ai/catalog-lookup.js";
import {
  orderExtractionSchema,
  type createClaudeOrderExtractor,
} from "../shared/ai/claude-order-extractor.js";
import { InvalidStructuredOutputError } from "../shared/ai/structured-output.js";
import type { Database } from "../shared/database/create-database.js";
import { HttpProblem, SafeOperationalError } from "../shared/http/problem.js";

export interface OrderExtraction {
  governance: ReturnType<typeof createAiRunGovernance>;
  extractor: ReturnType<typeof createClaudeOrderExtractor>;
  /** The provider timeout of one call. */
  timeoutMs: number;
}

interface Dependencies {
  documents: DocumentTriageRepository;
  imports: OrderImportRepository;
  orders: Pick<
    ReturnType<typeof createOrdersService>,
    | "assertCanDraft"
    | "createLinkedDraft"
    | "fillImportedDraft"
    | "getOrder"
    | "reviewImportedDraft"
  >;
  findProducts: OrdersRepository["findProducts"];
  readCatalog: () => Promise<Parameters<typeof rankCatalog>[1]>;
  /** Undefined without key, switch or price. */
  extraction: OrderExtraction | undefined;
  logger: Pick<Logger, "info" | "warn">;
  now: () => Date;
}

class CatalogReadError extends SafeOperationalError {
  constructor() {
    super("Local catalog lookup failed.");
  }
}

export function createCatalogReader(database: Database) {
  return async () => {
    try {
      const rows = await database.product.findMany({
        where: { active: true },
        select: {
          erpCode: true,
          description: true,
          unit: true,
          active: true,
        },
      });
      return rows.map(({ erpCode, ...row }) => ({ code: erpCode, ...row }));
    } catch {
      throw new CatalogReadError();
    }
  };
}

const conflict = (detail: string, type: string) =>
  new HttpProblem(409, "Conflict", detail, type);
const documentNotFound = () =>
  new HttpProblem(404, "Not Found", "Document triage was not found.");
const documentPurged = () => new HttpProblem(410, "Gone", purgedFileDetail);
const customerFixed = () =>
  conflict(
    "The draft of this document is for another customer.",
    orderDraftProblemTypes.customerFixed,
  );
const inProgress = () =>
  conflict(
    "A draft is already being created from this document.",
    orderDraftProblemTypes.inProgress,
  );
const forbidden = () =>
  new HttpProblem(403, "Forbidden", "You do not have access to this customer.");

const invalidReview = (detail: string) =>
  new HttpProblem(
    422,
    "Unprocessable Entity",
    detail,
    orderDraftProblemTypes.reviewInvalid,
  );

// One decision for each stored line, and only products the draft has. A line
// the AI matched put its product in the draft: excluding it takes the item out,
// unless another line includes that product.
function checkDecisions(
  decisions: LineDecision[],
  stored: ReviewLine[],
  items: { productCode: string }[],
): string | undefined {
  const expected = new Set(stored.map(({ lineNumber }) => lineNumber));
  const decided = new Set(decisions.map(({ lineNumber }) => lineNumber));
  if (
    decided.size !== decisions.length ||
    decided.size !== expected.size ||
    [...decided].some((lineNumber) => !expected.has(lineNumber))
  ) {
    return "Decide each imported line exactly once.";
  }
  const codes = new Set(items.map((item) => item.productCode));
  if (
    decisions.some(
      (line) => line.decision === "included" && !codes.has(line.productCode),
    )
  ) {
    return "An included line must name a product of the order.";
  }
  const included = new Set(
    decisions.flatMap((line) =>
      line.decision === "included" ? [line.productCode] : [],
    ),
  );
  const excluded = new Set(
    decisions.flatMap(({ lineNumber, decision }) =>
      decision === "excluded" ? [lineNumber] : [],
    ),
  );
  return stored.some(
    ({ lineNumber, productCode, status }) =>
      excluded.has(lineNumber) &&
      status === "matched" &&
      productCode !== null &&
      codes.has(productCode) &&
      !included.has(productCode),
  )
    ? "An excluded line's product is still in the order. Remove the item or include the line."
    : undefined;
}

// The customer the document or its draft already has wins over the body.
function chooseCustomer(
  fixed: string | undefined,
  requested: string | undefined,
): string {
  if (fixed !== undefined && requested !== undefined && requested !== fixed) {
    throw customerFixed();
  }
  const customer = fixed ?? requested;
  if (customer === undefined) {
    throw conflict(
      "Choose the customer of this order.",
      orderDraftProblemTypes.customerRequired,
    );
  }
  return customer;
}

export function createDocumentOrderDrafts({
  documents,
  imports,
  orders,
  findProducts,
  readCatalog,
  extraction,
  logger,
  now,
}: Dependencies): DocumentOrderDrafts {
  // The ERP price is never stored with the lines: the order's own price for a
  // product in it, today's list price for one left out.
  async function view(
    orderId: string,
    lines: StoredImportedOrderLine[],
    items: {
      productCode: string;
      quantity: number;
      unitPriceCents: number;
    }[],
    review: { reviewedAt: Date; itemsDigest: string } | null,
  ): Promise<OrderImportView> {
    const prices = new Map(
      items.map((item) => [item.productCode, item.unitPriceCents]),
    );
    const outside = lines.flatMap(({ productCode }) =>
      productCode === null || prices.has(productCode) ? [] : [productCode],
    );
    if (outside.length > 0) {
      for (const product of await findProducts([...new Set(outside)])) {
        prices.set(product.code, product.listPriceCents);
      }
    }
    return {
      orderId,
      review: review && {
        reviewedAt: review.reviewedAt.toISOString(),
        current: review.itemsDigest === orderItemsDigest(items),
      },
      lines: lines.map((line) => ({
        ...line,
        erpUnitPriceCents:
          line.productCode === null
            ? null
            : (prices.get(line.productCode) ?? null),
      })),
    };
  }

  async function existing(
    session: TriageReadScope,
    orderId: string,
    customerCode: string | undefined,
  ) {
    const order = await orders.getOrder(session, orderId);
    // A former portfolio still reads its order, but may not ask for it here.
    if (!order.isOwner) throw forbidden();
    if (customerCode !== undefined && customerCode !== order.customer.code) {
      throw customerFixed();
    }
    return view(
      orderId,
      await imports.lines(orderId, now()),
      order.items,
      await imports.review(orderId),
    );
  }

  async function assertClaimedDraft(
    session: TriageReadScope,
    orderId: string,
    customer: string,
  ) {
    const order = await orders.getOrder(session, orderId);
    if (!order.isOwner) throw forbidden();
    if (order.customer.code !== customer) throw customerFixed();
    if (order.status !== "DRAFT") {
      throw conflict("Only an order in DRAFT can change.", orderNotDraftType);
    }
  }

  /** The governed AI reading; validated once, inside the run. */
  async function readLines(
    { governance, extractor }: OrderExtraction,
    session: TriageReadScope,
    documentId: string,
    content: Buffer,
  ) {
    const startedAt = Date.now();
    // Only codes the search returned in the accepted attempt can match.
    let searched = new Set<string>();
    // Read at most once per draft, by the first search, and reused for the lines.
    let rows: ReturnType<typeof readCatalog> | undefined;
    let answer: output<typeof orderExtractionSchema> | undefined;
    try {
      await governance.execute(
        { documentId, userId: session.id, purpose: "order_extraction" },
        async (events) => {
          searched = new Set();
          const catalog: AiCatalogLookup = {
            search: async (query) => {
              rows ??= readCatalog();
              const found = rankCatalog(query, await rows);
              for (const { code } of found) searched.add(code);
              return found;
            },
          };
          const parsed = orderExtractionSchema.safeParse(
            await extractor.extract({ content, catalog, events }),
          );
          if (!parsed.success) throw new InvalidStructuredOutputError();
          answer = parsed.data;
          return answer;
        },
        { reportedInstruction: () => answer?.maliciousInstruction === true },
      );
      // A completed run always accepted an answer.
      if (!answer) throw new InvalidStructuredOutputError();
      return { lines: answer.lines, searchedCodes: searched, catalog: rows };
    } catch (error) {
      if (error instanceof AiSpendLimitError) {
        logger.warn(
          { code: "ORDER_EXTRACTION_BUDGET_EXCEEDED", documentId },
          "Order extraction was refused",
        );
        throw new HttpProblem(
          503,
          "Service Unavailable",
          "Limite de uso da IA atingido",
        );
      }
      const failure = error instanceof ClaudeAnalysisError ? error : undefined;
      logger.warn(
        {
          code: "ORDER_EXTRACTION_FAILED",
          documentId,
          category:
            error instanceof InvalidStructuredOutputError
              ? "invalid_output"
              : failure?.kind,
          status: failure?.status,
          requestId: failure?.requestId,
          durationMs: Math.max(0, Date.now() - startedAt),
        },
        "Order extraction failed",
      );
      throw new HttpProblem(
        503,
        "Service Unavailable",
        "The order could not be read from this document.",
        orderDraftProblemTypes.extractionFailed,
      );
    }
  }

  async function fillDraft(
    extraction: OrderExtraction,
    {
      session,
      documentId,
      customer,
      claim,
    }: {
      session: TriageReadScope;
      documentId: string;
      customer: string;
      claim: { token: string; orderId: string | null };
    },
  ): Promise<OrderImportView> {
    const file = await documents.file(session, documentId, now());
    if (file === null) throw documentNotFound();
    if ("purged" in file) throw documentPurged();
    const reading = await readLines(
      extraction,
      session,
      documentId,
      file.content,
    );
    if (reading.lines.length === 0) {
      throw new HttpProblem(
        422,
        "Unprocessable Entity",
        "No order line was found in this document.",
        orderDraftProblemTypes.linesNotFound,
      );
    }
    const codes = reading.lines.flatMap((line) => [
      ...line.candidateCodes,
      ...(line.printedCode ? [line.printedCode.trim().toUpperCase()] : []),
    ]);
    const { lines, items } = classifyOrderLines({
      lines: reading.lines,
      searchedCodes: reading.searchedCodes,
      products:
        codes.length === 0 ? [] : await findProducts([...new Set(codes)]),
      // The paid reading already read it when the model searched.
      catalog: await (reading.catalog ?? readCatalog()),
      limits: { maxQuantity, maxLines, maxTotalCents },
    });

    const { token } = claim;
    // The draft and its link commit together (ADR-0026): a stop between them
    // leaves neither, and a token that lost the claim creates no order.
    let orderId = claim.orderId;
    if (orderId === null) {
      const created = await orders.createLinkedDraft(
        session,
        customer,
        (transaction, id) =>
          imports.linkOrder(transaction, { documentId, token, orderId: id }),
      );
      if (created === null) throw inProgress();
      orderId = created.id;
    }
    const linked = orderId;
    // Items, lines and the end of the import commit together, under the token.
    // Codes and quantities only: the price is the orders' own (RN-05).
    const order = await orders.fillImportedDraft(
      session,
      linked,
      items,
      (transaction) =>
        imports.complete(transaction, {
          documentId,
          token,
          orderId: linked,
          lines,
          at: now(),
        }),
    );
    if (order === null) throw inProgress();
    return view(
      linked,
      lines.map((line) => ({
        ...line,
        decision: null,
        decidedProductCode: null,
      })),
      order.items,
      null,
    );
  }

  return {
    async create({ session, documentId, customerCode, beforePaidAnalysis }) {
      const detail = await documents.detail(session, documentId, now());
      if (detail === null) throw documentNotFound();
      const triage = triageResultSchema.parse(detail);
      if (triage.status !== "classified" || triage.documentType !== "order") {
        throw conflict(
          "The document was not classified as an order.",
          orderDraftProblemTypes.notOrder,
        );
      }

      const previous = await imports.find(documentId);
      if (previous?.completed && previous.orderId !== null) {
        return existing(session, previous.orderId, customerCode);
      }

      const draft = previous?.orderId
        ? await orders.getOrder(session, previous.orderId)
        : undefined;
      // An unfinished draft keeps its customer, so a retry never writes the
      // lines into another customer's order.
      const customer = chooseCustomer(
        draft?.customer.code ?? triage.customer?.code,
        customerCode,
      );

      // Every refusal below comes before the model is paid.
      await orders.assertCanDraft(session, customer);
      if (draft && draft.status !== "DRAFT") {
        throw conflict("Only an order in DRAFT can change.", orderNotDraftType);
      }
      if (!extraction) {
        throw new HttpProblem(
          503,
          "Service Unavailable",
          "Order extraction is not available.",
        );
      }
      await beforePaidAnalysis();

      // Longer than any live reading: 4 turns, 2 attempts, and a margin.
      const takeoverAfterMs = 8 * extraction.timeoutMs + 5 * 60_000;
      const claimedAt = now();
      const claim = await imports.claim(
        documentId,
        claimedAt,
        new Date(claimedAt.getTime() - takeoverAfterMs),
      );
      if (claim.outcome === "completed") {
        return existing(session, claim.orderId, customerCode);
      }
      if (claim.outcome === "in_progress") throw inProgress();
      try {
        // The reservation may carry a draft that the read before it did not
        // see: it must still be this seller's DRAFT for the chosen customer.
        if (claim.orderId !== null) {
          await assertClaimedDraft(session, claim.orderId, customer);
        }
        return await fillDraft(extraction, {
          session,
          documentId,
          customer,
          claim,
        });
      } catch (error) {
        // The first failure is the one to report.
        await imports.release(documentId, claim.token).catch(() => undefined);
        throw error;
      }
    },

    async lines(session, orderId) {
      // The visibility of the order is the visibility of its lines.
      const order = await orders.getOrder(session, orderId);
      return view(
        orderId,
        await imports.lines(orderId, now()),
        order.items,
        await imports.review(orderId),
      );
    },

    async review(
      session,
      orderId,
      body: output<typeof importReviewBodySchema>,
    ) {
      const outcome = await orders.reviewImportedDraft(
        session,
        orderId,
        async (transaction, items) => {
          const stored = await imports.reviewLines(transaction, orderId);
          if (stored.length === 0) return { kind: "no_lines" as const };
          if (orderItemsDigest(body.items) !== orderItemsDigest(items)) {
            return { kind: "stale" as const };
          }
          const problem = checkDecisions(body.lines, stored, items);
          if (problem) return { kind: "invalid" as const, problem };
          await imports.saveReview(transaction, {
            orderId,
            userId: session.id,
            itemsDigest: orderItemsDigest(items),
            at: now(),
            decisions: body.lines,
          });
          return { kind: "saved" as const };
        },
      );
      if (outcome.kind === "no_lines") {
        throw new HttpProblem(
          404,
          "Not Found",
          "This order has no imported PDF lines.",
        );
      }
      if (outcome.kind === "stale") {
        throw conflict(
          "The order items changed. Read the order again.",
          orderDraftProblemTypes.reviewStaleItems,
        );
      }
      if (outcome.kind === "invalid") throw invalidReview(outcome.problem);
      // Identifiers and counts only: the lines hold document content.
      logger.info(
        {
          code: "ORDER_IMPORT_REVIEW_SAVED",
          orderId,
          userId: session.id,
          lines: body.lines.length,
        },
        "Order import review saved",
      );
      return this.lines(session, orderId);
    },
  };
}
