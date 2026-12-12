import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  calculateCredit,
  decideNewOrder,
  orderCreditPosition,
} from "../../shared/credit/credit.js";
import type { UnpaidReceivable } from "../../shared/credit/credit.js";
import type {
  CustomerStatus,
  OrderStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import type { Logger } from "pino";

import { ERP_RECEIVABLES_START } from "../../shared/erp/erp-receivables-start.js";
import type {
  createErpClient,
  ErpReceivable,
} from "../../shared/erp/erp-client.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
} from "../../shared/erp/erp-request-error.js";
import type { Prisma } from "../../shared/database/generated/client.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { todayInRecife } from "../../shared/time/business-date.js";
import {
  beingSent,
  createDeliveryUseCases,
  submitUnavailable,
} from "./orders-delivery.service.js";
import { createApprovalUseCases } from "./orders-approval.service.js";
import {
  createReturnUseCases,
  type ReturnToDraftResult,
  type ReturnToDraftWrite,
} from "./orders-return.service.js";
import type { OrderApprovalRepository } from "./orders-approval.js";
import type { ErpSearch, OrderDeliveryRepository } from "./orders-delivery.js";
import {
  customerNotEligibleType,
  importReviewRequiredType,
  orderNotDraftType,
  orderReviewRequiredType,
  orderSubmissionStaleType,
} from "./orders.schemas.js";
import type { SubmitOrderResult } from "./orders.schemas.js";

/**
 * The items a seller reviewed, without price: a price change is not a change
 * the seller made to the order.
 */
export function orderItemsDigest(
  items: readonly { productCode: string; quantity: number }[],
): string {
  const lines = items
    .map(({ productCode, quantity }) => `${productCode}:${String(quantity)}`)
    .sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Runs under the draft's row lock, with the items as they are then. */
export type DraftItemsStep<T extends object> = (
  transaction: Prisma.TransactionClient,
  items: { productCode: string; quantity: number }[],
) => Promise<T>;

export interface OrderCustomer {
  code: string;
  companyName: string;
  sellerCode: string;
  status: CustomerStatus;
  creditLimitCents: number;
}

export interface OrderItemView {
  productCode: string;
  description: string;
  unit: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  needsReview: boolean;
}

type OrderItemToView = Omit<OrderItemView, "subtotalCents">;

/** The customer as an order shows it. */
export interface OrderCustomerRef {
  code: string;
  companyName: string;
}

export interface OrderView {
  id: string;
  status: OrderStatus;
  customer: OrderCustomerRef;
  items: OrderItemView[];
  totalCents: number;
  credit: { availableCents: number; exceedsCents: number };
}

export interface StoredOrder {
  id: string;
  status: OrderStatus;
  customerCode: string;
  createdByUserId: string;
  totalCents: number;
  items: OrderItemToView[];
  updatedAt?: Date;
  /** S3-38-A3: no retry or return before this instant. */
  erpRetryNotBefore?: Date | null;
  financeRevision?: number | null;
}

// What a seller may read: the own creations and the orders of the customers in
// the portfolio today. `null` means every order.
export type ReadScope = { userId: string; sellerCode: string } | null;

export interface OrderFilters {
  customer?: string | undefined;
  status?: OrderStatus | undefined;
  seller?: string | undefined;
}

export interface OrderListRequest {
  scope: ReadScope;
  filters: OrderFilters;
  page: number;
  pageSize: number;
}

export interface OrderSummary {
  id: string;
  customer: OrderCustomerRef;
  seller: string;
  createdAt: Date;
  totalCents: number;
  status: OrderStatus;
  erpOrderNumber: number | null;
}

export interface StoredStatusChange {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  changedBy: { role: Role; sellerCode: string | null };
  changedAt: Date;
  note: string | null;
}

/** An order as the reader may see it, with the customer as it is today. */
export interface StoredOrderDetail {
  id: string;
  status: OrderStatus;
  /** Decides the ownership; never part of an answer. */
  createdByUserId: string;
  totalCents: number;
  /** Set when the ERP accepted the order (8.2). */
  erpOrderNumber: number | null;
  items: OrderItemToView[];
  customer: Pick<
    OrderCustomer,
    "code" | "companyName" | "sellerCode" | "creditLimitCents"
  >;
  history: StoredStatusChange[];
}

export interface OrderDetailView extends Omit<OrderView, "credit"> {
  credit: (OrderView["credit"] & { source: "erp" | "synced" }) | null;
  erpOrderNumber: number | null;
  history: {
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    changedBy: { name: string | null; role: Role };
    changedAt: string;
    note: string | null;
  }[];
  /** The ownership that submitting, retrying and replacing items require. */
  isOwner: boolean;
  canReturnToDraft: boolean;
  /** Whether the order delivery exists (ERP_ORDER_WRITES on, D64). */
  submissionEnabled: boolean;
}

export interface ProductForOrder {
  code: string;
  description: string;
  unit: string;
  listPriceCents: number;
  active: boolean;
}

export interface ItemToStore {
  productCode: string;
  quantity: number;
  unitPriceCents: number;
  needsReview: boolean;
}

export interface ItemsReplacement {
  orderId: string;
  items: ItemToStore[];
  totalCents: number;
  changedAt: Date;
}

export interface OrderSession {
  id: string;
  role: Role;
}

export interface NewDraft {
  customerCode: string;
  createdByUserId: string;
  sellerCode: string;
  createdAt: Date;
}

/**
 * A write of another module that must commit with an order write, injected by
 * the application (ADR-0026). It runs inside the same transaction, after the
 * order row is written and locked; false rolls both writes back.
 */
export type OrderTransactionStep = (
  transaction: Prisma.TransactionClient,
  orderId: string,
) => Promise<boolean>;

/**
 * "filled": the items were replaced. "kept": the draft already had items,
 * which stay as they are. "not_draft": nothing was written. "declined": the
 * step refused and nothing was written.
 */
export type ImportedItemsOutcome = "filled" | "kept" | "not_draft" | "declined";

type CreditBlock = Extract<
  SubmitOrderResult,
  { kind: "blocked"; credit: { availableCents: number } }
>;
type CustomerNotFound = Extract<
  SubmitOrderResult,
  { kind: "blocked"; credit: null }
>;
type PricePreview = Extract<SubmitOrderResult, { kind: "prices_changed" }>;

export interface SubmitOrderOptions {
  confirmPrices?: boolean;
  priceQuote?: string;
  /** The seller reviewed the marked lines; never stored. */
  reviewConfirmed?: boolean;
}

/**
 * What a submission does. REVALIDATE writes nothing: the locks and rechecks
 * still run, then the result goes back to the seller.
 */
export type SubmissionDecision =
  | { status: "REVALIDATE"; result: CreditBlock | PricePreview }
  | { status: "CREDIT_BLOCKED"; result: CreditBlock }
  | { status: "SENDING" };

export interface SubmissionCommit {
  order: StoredOrder;
  sellerCode: string;
  products: ProductForOrder[];
  items: ItemToStore[];
  totalCents: number;
  changedAt: Date;
  /** The `pedidoErp` of every title read, paid or not (D29). */
  erpOrderNumbers: number[];
  /**
   * Pure. Called inside the transaction, after the customer row is locked
   * and the orders in transit are summed by a separate statement.
   */
  decide(inTransitCents: number): SubmissionDecision;
}

/** How a delivery to the ERP ended, as already stored. */
export type SendOutcome =
  // D67: whether the ERP applied other values than the confirmed ones.
  | { kind: "sent"; erpOrderNumber: number; valuesChanged: boolean }
  | { kind: "refused"; reason: string; productCodes: string[] }
  | { kind: "failed" };

export interface OrderSender {
  /** Delivers a committed SENDING order and stores how it ended. */
  /** `searched`: the ERP search a retry already made before the claim. */
  send(
    orderId: string,
    initiatingUserId: string,
    searched?: ErpSearch,
  ): Promise<SendOutcome>;
}

export interface OrderSubmissionDependencies {
  erp: Pick<
    ReturnType<typeof createErpClient>,
    "getCustomer" | "listCustomerReceivables" | "findOrdersByReference"
  >;
  sender: OrderSender;
  quoteSecret: string;
  /** Never gets an ERP body, URL query, key or customer data. */
  logger: Pick<Logger, "info" | "warn" | "error">;
}

export interface RecheckedCredit {
  creditLimitCents: number;
  availableCents: number;
  erpOrderNumbers: number[];
}

export interface OrdersRepository
  extends
    Pick<
      OrderDeliveryRepository,
      "claimForSending" | "markSendFailed" | "readFirstSendingAt"
    >,
    OrderApprovalRepository {
  findSellerCode(userId: string): Promise<string | null>;
  findCustomer(code: string, portfolio: string): Promise<OrderCustomer | null>;
  listUnpaidReceivables(customerCode: string): Promise<UnpaidReceivable[]>;
  readOrderCredit(
    orderId: string,
    customerCode: string,
    billedBy: "synced-receivables" | { erpOrderNumbers: number[] },
  ): Promise<{
    creditLimitCents: number;
    unpaidReceivables: UnpaidReceivable[];
    inTransitCents: number;
  }>;
  returnToDraft(write: ReturnToDraftWrite): Promise<ReturnToDraftResult>;
  createDraft(draft: NewDraft): Promise<{ id: string }>;
  /** "not_draft" when the order left DRAFT; the step then never runs. */
  withLockedDraftItems<T extends object>(
    orderId: string,
    step: DraftItemsStep<T>,
  ): Promise<T | "not_draft">;
  /** The draft and the step commit together; null when the step refused. */
  createLinkedDraft(
    draft: NewDraft,
    step: OrderTransactionStep,
  ): Promise<{ id: string } | null>;
  /**
   * Writes imported items only into a DRAFT without items, then runs the step,
   * all in one transaction under the order row lock.
   */
  fillImportedItems(
    replacement: ItemsReplacement,
    step: OrderTransactionStep,
  ): Promise<ImportedItemsOutcome>;
  findOrder(
    id: string,
    options?: { includeFinanceRevision: true },
  ): Promise<StoredOrder | null>;
  findVisibleOrder(
    id: string,
    scope: ReadScope,
  ): Promise<StoredOrderDetail | null>;
  findProducts(codes: string[]): Promise<ProductForOrder[]>;
  replaceItems(replacement: ItemsReplacement): Promise<boolean>;
  listOrders(
    request: OrderListRequest,
  ): Promise<{ orders: OrderSummary[]; count: number }>;
  commitSubmission(
    submission: SubmissionCommit,
  ): Promise<
    SubmissionDecision | "not_draft" | "being_sent" | "stale" | "forbidden"
  >;
}

// ADR-0039: every submission read (customer and all valid title pages)
// shares this deadline; a Retry-After that does not fit fails at once.
const submitErpBudgetMs = 15_000;
export const maxQuantity = 9999;
export const maxLines = 50;
const pageSize = 20;
// Postgres INTEGER, the type of total_cents.
export const maxTotalCents = 2_147_483_647;
// Metre units: the portal never converts them, it only flags the line.
const metreUnits = new Set(["M", "MT"]);

// The 409 types tell the two conflicts apart for the web, which reads the type
// and not the reasons.
const notEligibleType = customerNotEligibleType;
// The 422 about products names every product code that caused it.
const productNotAvailableType =
  "https://node-boilerplate.dev/problems/product-not-available";
const quantityTooLargeType =
  "https://node-boilerplate.dev/problems/quantity-too-large";

/**
 * What another module knows about an order's review, injected by the
 * application (ADR-0026). Required, so the check cannot be left out silently.
 */
export interface OrderReviewSource {
  /**
   * Null for an order without PDF lines; otherwise the digest of the items of
   * its stored review, itself null before any review.
   */
  importReview(orderId: string): Promise<{ itemsDigest: string | null } | null>;
}

export function createOrdersService(
  repository: OrdersRepository,
  now: () => Date,
  reviews: OrderReviewSource,
  submission?: OrderSubmissionDependencies,
) {
  // A seller needs a seller code. It is read on every call, never taken from
  // the session.
  async function sellerCodeOf(session: OrderSession): Promise<string> {
    if (session.role !== "SELLER") {
      throw forbidden();
    }
    const sellerCode = await repository.findSellerCode(session.id);
    if (sellerCode === null || sellerCode.trim() === "") {
      throw forbidden();
    }
    return sellerCode;
  }

  // Reading is wider than writing: MANAGER and FINANCE see every order.
  async function readScopeOf(session: OrderSession): Promise<ReadScope> {
    if (session.role === "MANAGER" || session.role === "FINANCE") {
      return null;
    }
    return { userId: session.id, sellerCode: await sellerCodeOf(session) };
  }

  // To change an order it must belong to this seller and to a customer that
  // is still in the seller's current portfolio.
  async function loadOwnOrder(session: OrderSession, id: string) {
    const sellerCode = await sellerCodeOf(session);

    const order = await repository.findOrder(id);
    if (order === null) {
      throw orderNotFound();
    }
    // Read once, before the creator, so that every 404 makes the same reads.
    const customer = await repository.findCustomer(
      order.customerCode,
      sellerCode,
    );
    if (order.createdByUserId !== session.id) {
      // RN-08 and ADR-0036: an order the seller cannot read looks missing;
      // one read through the current portfolio is only not theirs to change.
      throw customer === null ? orderNotFound() : forbidden();
    }
    // The creator still reads an order whose customer left the portfolio.
    if (customer === null) {
      throw forbidden();
    }
    return { order, customer };
  }

  async function creditOf(
    customer: Pick<OrderCustomer, "code" | "creditLimitCents">,
    at: Date,
  ) {
    return calculateCredit(
      customer.creditLimitCents,
      await repository.listUnpaidReceivables(customer.code),
      todayInRecife(at),
    );
  }

  // The credit of a draft write (creation, items, document fill), read as the
  // detail reads it with synchronized figures: titles since the receivables
  // coverage and orders in transit. It never reads the ERP.
  async function draftCreditPosition(
    orderId: string,
    customerCode: string,
    totalCents: number,
    at: Date,
  ): Promise<CreditPosition> {
    const stored = await repository.readOrderCredit(
      orderId,
      customerCode,
      "synced-receivables",
    );
    return orderCreditPosition(
      calculateCredit(
        stored.creditLimitCents,
        stored.unpaidReceivables,
        todayInRecife(at),
      ).availableCents,
      stored.inTransitCents,
      totalCents,
    );
  }

  // Detail: at most one ERP read per customer per minute (RN-15). A failed
  // read is kept for the minute too, so a spent key is not asked again on
  // every opening. Submission, retry and approval never use this memory.
  const liveCreditMemo = new Map<
    string,
    { readAt: number; value: LiveCredit | null }
  >();

  async function detailLiveCredit(
    orderId: string,
    customerCode: string,
    dependencies: OrderSubmissionDependencies,
    at: Date,
  ): Promise<LiveCredit | null> {
    const kept = liveCreditMemo.get(customerCode);
    if (kept !== undefined) {
      if (at.getTime() - kept.readAt < detailLiveCreditMemoMs) {
        return kept.value;
      }
      liveCreditMemo.delete(customerCode);
    }
    const value = await readLiveCredit(orderId, customerCode, dependencies, at);
    liveCreditMemo.set(customerCode, { readAt: at.getTime(), value });
    return value;
  }

  async function readOrderCredit(
    order: StoredOrderDetail,
  ): Promise<OrderDetailView["credit"]> {
    const live =
      submission && detailReadsLiveCredit(order.status)
        ? await detailLiveCredit(
            order.id,
            order.customer.code,
            submission,
            now(),
          )
        : null;
    const billedBy = live
      ? { erpOrderNumbers: live.titles.map((title) => title.pedidoErp) }
      : "synced-receivables";
    const stored = await repository.readOrderCredit(
      order.id,
      order.customer.code,
      billedBy,
    );
    const availableBeforeTransit = live
      ? liveCreditOf(live.creditLimitCents, live.titles, now()).availableCents
      : calculateCredit(
          stored.creditLimitCents,
          stored.unpaidReceivables,
          todayInRecife(now()),
        ).availableCents;
    return {
      ...orderCreditPosition(
        availableBeforeTransit,
        stored.inTransitCents,
        order.totalCents,
      ),
      source: live ? "erp" : "synced",
    };
  }

  // The customer and its titles as the ERP has them now, read within one
  // deadline; null when the ERP no longer has the customer, and "reassigned",
  // without reading the titles, when the ERP gives it to another seller.
  async function readLiveCustomer(
    order: StoredOrder,
    sellerCode: string,
    { erp, logger }: OrderSubmissionDependencies,
  ) {
    const readOptions = { deadlineMs: now().getTime() + submitErpBudgetMs };
    const readErp = erpReader(order.id, logger);
    const liveCustomer = await readErp("customer", async () => {
      try {
        return await erp.getCustomer(order.customerCode, readOptions);
      } catch (error) {
        // D48: the ERP no longer has the customer; trying again never
        // helps, so it is a block and not an outage.
        if (error instanceof ErpRequestError && error.kind === "not_found") {
          return null;
        }
        throw error;
      }
    });
    if (liveCustomer === null) return null;
    if (liveCustomer.vendedor !== sellerCode) return "reassigned";
    const titles = await readErp("receivables", () =>
      erp.listCustomerReceivables(order.customerCode, readOptions),
    );
    return { liveCustomer, titles };
  }

  // D68: a retry and an approval check the customer again, as the submission
  // does (RN-02).
  // Not the limit: the order is already discounted from it (ADR-0019).
  async function recheckCustomer(
    order: StoredOrder,
    customer: OrderCustomer,
    submission: OrderSubmissionDependencies,
    reassigned: () => HttpProblem = forbidden,
  ): Promise<RecheckedCredit> {
    const live = await readLiveCustomer(order, customer.sellerCode, submission);
    if (live === null) throw notEligible(["CUSTOMER_NOT_FOUND"]);
    if (live === "reassigned") throw reassigned();
    const { liveCustomer, titles } = live;
    const credit = liveCreditOf(
      liveCustomer.limiteCreditoCentavos,
      titles,
      now(),
    );
    const eligibility = decideNewOrder(
      liveCustomer.status,
      credit.overdueReceivables.length > 0,
    );
    if (!eligibility.allowed) throw notEligible(eligibility.reasons);
    return {
      creditLimitCents: liveCustomer.limiteCreditoCentavos,
      availableCents: credit.availableCents,
      erpOrderNumbers: titles.map((title) => title.pedidoErp),
    };
  }

  // RN-10: a manual order with items to review reaches the ERP only with the
  // seller's confirmation. The items priced now count too: a product may have
  // become sold by metre.
  function needsReview(order: StoredOrder, priced: OrderItemToView[]) {
    return [...order.items, ...priced].some((item) => item.needsReview);
  }

  function assertReviewed(reviewed: string | null, order: StoredOrder) {
    if (reviewed === orderItemsDigest(order.items)) return;
    const reason = reviewed === null ? "missing" : "stale";
    throw new HttpProblem(
      409,
      "Conflict",
      reason === "missing"
        ? "Revise as linhas do PDF antes de enviar."
        : "Os itens mudaram depois da revisão. Revise de novo.",
      importReviewRequiredType,
      { reason },
    );
  }

  const delivery = createDeliveryUseCases({
    repository,
    now,
    submission,
    loadOwnOrder,
    recheckCustomer,
  });

  async function loadOrder(
    id: string,
    options?: { includeFinanceRevision: true },
  ) {
    const order = options
      ? await repository.findOrder(id, options)
      : await repository.findOrder(id);
    if (order === null) throw orderNotFound();
    return order;
  }

  const returns = createReturnUseCases({
    repository,
    now,
    submission,
    sellerCodeOf,
  });

  const approval = createApprovalUseCases({
    repository,
    now,
    loadOwnOrder,
    loadOrder,
    submission,
    recheckCustomer,
    transferred: () => notEligible(["CUSTOMER_TRANSFERRED"]),
    deliver: delivery.deliver,
  });

  // Who may get a new order: the seller's own, eligible customer.
  async function draftableCustomer(
    session: OrderSession,
    customerCode: string,
    at: Date,
  ) {
    const sellerCode = await sellerCodeOf(session);

    // RN-08 and ADR-0036: a customer outside the current portfolio is
    // answered like an unknown code, so the codes that exist stay hidden.
    const customer = await repository.findCustomer(customerCode, sellerCode);
    if (customer === null) {
      throw notFound();
    }

    const credit = await creditOf(customer, at);
    assertEligible(customer, credit.overdueReceivables.length > 0);
    return { customer, credit };
  }

  // The rules of every write of a draft's items, by hand or from a document:
  // the seller's own DRAFT, the customer checked again as when the draft was
  // created, the limits, and the list price read by the server (RN-05).
  async function priceDraftItems(
    session: OrderSession,
    id: string,
    requested: { productCode: string; quantity: number }[],
  ) {
    const { order, customer } = await loadOwnOrder(session, id);
    if (order.status !== "DRAFT") {
      throw notDraft();
    }

    const changedAt = now();
    const credit = await creditOf(customer, changedAt);
    assertEligible(customer, credit.overdueReceivables.length > 0);

    const quantities = sumQuantities(requested);
    const codes = [...quantities.keys()].sort(compareText);
    const found =
      codes.length === 0 ? [] : await repository.findProducts(codes);
    const { items, totalCents } = priceItems(codes, quantities, found);
    return { order, customer, credit, changedAt, items, totalCents };
  }

  return {
    returnToDraft: (id: string, session: OrderSession) =>
      returns.returnToDraft(id, session),
    listFinanceQueue: () => approval.listFinanceQueue(),
    approveOrder: (
      id: string,
      session: OrderSession,
      authorizedBy: string | undefined,
    ) => approval.approveOrder(id, session, authorizedBy),
    rejectOrder: (id: string, session: OrderSession, reason: string) =>
      approval.rejectOrder(id, session, reason),
    forwardOrder: (id: string, session: OrderSession, justification: string) =>
      approval.forwardOrder(id, session, justification),
    retryOrder: (id: string, session: OrderSession) =>
      delivery.retryOrder(id, session),

    async submitOrder(
      id: string,
      session: OrderSession,
      options: SubmitOrderOptions,
    ): Promise<SubmitOrderResult> {
      const { order, customer } = await loadOwnOrder(session, id);
      if (order.status === "SENDING") throw beingSent();
      if (order.status !== "DRAFT") throw notDraft();
      if (order.items.length === 0) {
        throw unprocessable(
          "An order must have at least one item to be submitted.",
        );
      }

      // RN-10: an order read from a PDF needs the stored review of its current
      // items, before anything else is read.
      const imported = await reviews.importReview(order.id);
      if (imported !== null) {
        assertReviewed(imported.itemsDigest, order);
      }

      const quantities = sumQuantities(order.items);
      const codes = [...quantities.keys()].sort(compareText);
      const products = await repository.findProducts(codes);
      const priced = priceItems(codes, quantities, products);
      // With sending off, the order cannot leave. A manual order hears the 503
      // before the confirmation check (70.8); a PDF order already heard the 409
      // above when its stored review is missing or stale, since that review
      // outlives the switch.
      if (!submission) throw submitUnavailable();
      if (
        imported === null &&
        options.reviewConfirmed !== true &&
        needsReview(order, priced.items)
      ) {
        throw new HttpProblem(
          422,
          "Unprocessable Content",
          "Confira as linhas marcadas para revisão antes de enviar.",
          orderReviewRequiredType,
        );
      }
      const { quoteSecret } = submission;
      const live = await readLiveCustomer(
        order,
        customer.sellerCode,
        submission,
      );
      if (live === null) return customerNotFound();
      if (live === "reassigned") throw forbidden();
      const { liveCustomer, titles } = live;
      const changedAt = now();
      // Without the orders in transit, which only the transaction can sum.
      const liveCredit = liveCreditOf(
        liveCustomer.limiteCreditoCentavos,
        titles,
        changedAt,
      );

      const items = priced.items.map(toStoredItem);
      const preview = pendingPriceQuote(
        order,
        { items, totalCents: priced.totalCents },
        options,
        quoteSecret,
      );

      const eligibility = decideNewOrder(
        liveCustomer.status,
        liveCredit.overdueReceivables.length > 0,
      );
      const decide = (inTransitCents: number): SubmissionDecision => {
        const credit = {
          ...orderCreditPosition(
            liveCredit.availableCents,
            inTransitCents,
            priced.totalCents,
          ),
          totalCents: priced.totalCents,
        };
        const reasons: CreditBlock["reasons"] = [...eligibility.reasons];
        if (credit.exceedsCents > 0) reasons.push("CREDIT_LIMIT");
        const block: CreditBlock = { kind: "blocked", reasons, credit };
        // Only the limit alone goes to financial approval (D30); any other
        // reason keeps the draft and records nothing. Such a block comes
        // before the price preview, and the preview before CREDIT_BLOCKED.
        const limitOnly = reasons.length === 1 && reasons[0] === "CREDIT_LIMIT";
        if (reasons.length > 0 && !limitOnly) {
          return { status: "REVALIDATE", result: block };
        }
        if (preview) return { status: "REVALIDATE", result: preview };
        if (limitOnly) return { status: "CREDIT_BLOCKED", result: block };
        return { status: "SENDING" };
      };

      const saved = await repository.commitSubmission({
        order,
        sellerCode: customer.sellerCode,
        products,
        items,
        totalCents: priced.totalCents,
        changedAt,
        erpOrderNumbers: titles.map((title) => title.pedidoErp),
        decide,
      });
      if (saved === "forbidden") throw forbidden();
      if (saved === "not_draft") throw notDraft();
      if (saved === "being_sent") throw beingSent();
      if (saved === "stale") {
        throw new HttpProblem(
          409,
          "Conflict",
          "The order or its prices changed during submission. Submit the current draft again.",
          orderSubmissionStaleType,
        );
      }
      if (saved.status !== "SENDING") return saved.result;

      // The commit just claimed the order at `changedAt`.
      return delivery.deliver(submission, order.id, session.id, changedAt);
    },

    async listOrders(
      session: OrderSession,
      { page, ...filters }: OrderFilters & { page: number },
    ) {
      const scope = await readScopeOf(session);
      const { orders, count } = await repository.listOrders({
        scope,
        filters,
        page,
        pageSize,
      });
      return {
        orders: orders.map((order) => ({
          ...order,
          createdAt: order.createdAt.toISOString(),
        })),
        page,
        totalPages: Math.ceil(count / pageSize),
      };
    },

    /** The seller's review of a PDF draft, made on its current items. */
    async reviewImportedDraft<T extends object>(
      session: OrderSession,
      id: string,
      step: DraftItemsStep<T>,
    ): Promise<T> {
      const { order } = await loadOwnOrder(session, id);
      if (order.status !== "DRAFT") throw notDraft();
      const outcome = await repository.withLockedDraftItems(order.id, step);
      if (outcome === "not_draft") throw notDraft();
      return outcome;
    },

    /** Refuses, as createDraft would, without creating anything. */
    async assertCanDraft(
      session: OrderSession,
      customerCode: string,
    ): Promise<void> {
      await draftableCustomer(session, customerCode, now());
    },

    async createDraft(
      session: OrderSession,
      customerCode: string,
    ): Promise<OrderView> {
      const createdAt = now();
      const { customer } = await draftableCustomer(
        session,
        customerCode,
        createdAt,
      );

      const { id } = await repository.createDraft({
        customerCode: customer.code,
        createdByUserId: session.id,
        sellerCode: customer.sellerCode,
        createdAt,
      });

      return toView(
        { id, status: "DRAFT", totalCents: 0, items: [] },
        customer,
        await draftCreditPosition(id, customer.code, 0, createdAt),
      );
    },

    /**
     * As createDraft, with the caller's step in the same transaction (RN-12
     * still records the first status change). Null when the step refused:
     * then no order exists.
     */
    async createLinkedDraft(
      session: OrderSession,
      customerCode: string,
      step: OrderTransactionStep,
    ): Promise<OrderView | null> {
      const createdAt = now();
      const { customer } = await draftableCustomer(
        session,
        customerCode,
        createdAt,
      );

      const created = await repository.createLinkedDraft(
        {
          customerCode: customer.code,
          createdByUserId: session.id,
          sellerCode: customer.sellerCode,
          createdAt,
        },
        step,
      );
      if (created === null) return null;

      return toView(
        { id: created.id, status: "DRAFT", totalCents: 0, items: [] },
        customer,
        await draftCreditPosition(created.id, customer.code, 0, createdAt),
      );
    },

    /**
     * Fills a draft made from a document, under the same rules as
     * replaceItems, and commits the caller's step with it. A draft that
     * already has items keeps them: they were put by hand. Null when the step
     * refused: then nothing was written.
     */
    async fillImportedDraft(
      session: OrderSession,
      id: string,
      requested: { productCode: string; quantity: number }[],
      step: OrderTransactionStep,
    ): Promise<OrderView | null> {
      const { order, customer, changedAt, items, totalCents } =
        await priceDraftItems(session, id, requested);

      const outcome = await repository.fillImportedItems(
        {
          orderId: order.id,
          items: items.map(toStoredItem),
          totalCents,
          changedAt,
        },
        step,
      );
      if (outcome === "not_draft") throw notDraft();
      if (outcome === "declined") return null;
      if (outcome === "filled") {
        return toView(
          { id: order.id, status: order.status, totalCents, items },
          customer,
          await draftCreditPosition(
            order.id,
            customer.code,
            totalCents,
            changedAt,
          ),
        );
      }
      // Kept: what the draft has now, read after the commit.
      const current = await repository.findOrder(order.id);
      if (current === null) throw orderNotFound();
      return toView(
        current,
        customer,
        await draftCreditPosition(
          current.id,
          customer.code,
          current.totalCents,
          changedAt,
        ),
      );
    },

    // Reading never checks eligibility: a draft stays readable after its
    // customer became overdue or blocked.
    async getOrder(
      session: OrderSession,
      id: string,
    ): Promise<OrderDetailView> {
      const scope = await readScopeOf(session);
      const order = await repository.findVisibleOrder(id, scope);
      if (order === null) {
        throw orderNotFound();
      }
      // A seller who sees an order only as its creator gets no credit figure of
      // a customer of another portfolio, and its receivables are not read.
      const { customer } = order;
      const inPortfolio =
        scope !== null && customer.sellerCode === scope.sellerCode;
      const showsCredit = scope === null || inPortfolio;
      const credit = showsCredit ? await readOrderCredit(order) : null;
      const isOwner = inPortfolio && order.createdByUserId === scope.userId;
      const failedOrStuck =
        order.status === "SEND_ERROR" || order.status === "SENDING";
      const blockedOrRejected =
        order.status === "CREDIT_BLOCKED" || order.status === "REJECTED";
      return {
        ...orderBody(order, customer),
        erpOrderNumber: order.erpOrderNumber,
        credit,
        history: order.history.map(toHistoryEntry),
        isOwner,
        canReturnToDraft:
          (inPortfolio && failedOrStuck) || (isOwner && blockedOrRejected),
        // The condition under which submit, retry and approval answer 503.
        submissionEnabled: submission !== undefined,
      };
    },

    async replaceItems(
      session: OrderSession,
      id: string,
      requested: { productCode: string; quantity: number }[],
    ): Promise<OrderView> {
      const { order, customer, changedAt, items, totalCents } =
        await priceDraftItems(session, id, requested);

      const saved = await repository.replaceItems({
        orderId: order.id,
        items: items.map(toStoredItem),
        totalCents,
        changedAt,
      });
      // The order can leave DRAFT between the read and the write.
      if (!saved) {
        throw notDraft();
      }

      return toView(
        { id: order.id, status: order.status, totalCents, items },
        customer,
        await draftCreditPosition(
          order.id,
          customer.code,
          totalCents,
          changedAt,
        ),
      );
    },
  };
}

function toStoredItem(item: OrderItemToView): ItemToStore {
  return {
    productCode: item.productCode,
    quantity: item.quantity,
    unitPriceCents: item.unitPriceCents,
    needsReview: item.needsReview,
  };
}

function priceChanges(order: StoredOrder, items: ItemToStore[]) {
  const savedPrices = new Map(
    order.items.map((item) => [item.productCode, item.unitPriceCents]),
  );
  return items.flatMap(({ productCode, unitPriceCents }) => {
    const oldUnitPriceCents = savedPrices.get(productCode);
    return oldUnitPriceCents === undefined ||
      oldUnitPriceCents === unitPriceCents
      ? []
      : [{ productCode, oldUnitPriceCents, newUnitPriceCents: unitPriceCents }];
  });
}

function pendingPriceQuote(
  order: StoredOrder,
  priced: { items: ItemToStore[]; totalCents: number },
  options: SubmitOrderOptions,
  secret: string,
): PricePreview | undefined {
  const items = priceChanges(order, priced.items);
  if (items.length === 0 && options.priceQuote === undefined) return undefined;

  const quote = priceQuoteFor(order, priced.items, priced.totalCents, secret);
  if (options.confirmPrices && matchesPriceQuote(options.priceQuote, quote)) {
    return undefined;
  }

  return {
    kind: "prices_changed",
    items,
    newTotalCents: priced.totalCents,
    quote,
  };
}

function priceQuoteFor(
  order: StoredOrder,
  items: ItemToStore[],
  totalCents: number,
  secret: string,
) {
  const snapshot = JSON.stringify([
    order.id,
    order.createdByUserId,
    order.customerCode,
    order.updatedAt?.toISOString(),
    order.totalCents,
    [...order.items]
      .sort((left, right) => compareText(left.productCode, right.productCode))
      .map(toStoredItem),
    items,
    totalCents,
  ]);
  return createHmac("sha256", secret).update(snapshot).digest("base64url");
}

function matchesPriceQuote(
  candidate: string | undefined,
  quote: string,
): boolean {
  if (candidate === undefined) return false;
  const input = Buffer.from(candidate, "utf8");
  const expected = Buffer.from(quote, "utf8");
  return input.length === expected.length && timingSafeEqual(input, expected);
}

function customerNotFound(): CustomerNotFound {
  return { kind: "blocked", reasons: ["CUSTOMER_NOT_FOUND"], credit: null };
}

// One line per product: repeated products are summed, then the limits apply.
function sumQuantities(
  requested: { productCode: string; quantity: number }[],
): Map<string, number> {
  const quantities = new Map<string, number>();
  for (const { productCode, quantity } of requested) {
    quantities.set(productCode, (quantities.get(productCode) ?? 0) + quantity);
  }
  if (quantities.size > maxLines) {
    throw unprocessable(`An order has at most ${String(maxLines)} lines.`);
  }
  const tooLarge = [...quantities]
    .filter(([, quantity]) => quantity > maxQuantity)
    .map(([productCode]) => productCode)
    .sort(compareText);
  if (tooLarge.length > 0) {
    throw unprocessable(
      `A product quantity is at most ${String(maxQuantity)}.`,
      quantityTooLargeType,
      tooLarge,
    );
  }
  return quantities;
}

// The price is always the table price read by the server (RN-05). Every
// product is checked before the total is summed, so a refused product is
// reported even after a line that alone would overflow the total.
function priceItems(
  codes: string[],
  quantities: Map<string, number>,
  found: ProductForOrder[],
): { items: OrderItemToView[]; totalCents: number } {
  const products = new Map(found.map((product) => [product.code, product]));
  const available: ProductForOrder[] = [];
  const refused: string[] = [];
  for (const code of codes) {
    const product = products.get(code);
    if (product?.active) {
      available.push(product);
    } else {
      refused.push(code);
    }
  }
  if (refused.length > 0) {
    throw unprocessable(
      "Every product must exist and be active.",
      productNotAvailableType,
      refused,
    );
  }

  let totalCents = 0;
  const items = available.map((product) => {
    const quantity = quantities.get(product.code) ?? 0;
    totalCents += quantity * product.listPriceCents;
    if (totalCents > maxTotalCents) {
      throw unprocessable("The order total is too large.");
    }
    return {
      productCode: product.code,
      description: product.description,
      unit: product.unit,
      quantity,
      unitPriceCents: product.listPriceCents,
      needsReview: metreUnits.has(product.unit.trim().toUpperCase()),
    };
  });
  return { items, totalCents };
}

type OrderToView = Pick<StoredOrder, "id" | "status" | "totalCents" | "items">;

interface CreditPosition {
  availableCents: number;
  exceedsCents: number;
}

function toView(
  order: OrderToView,
  customer: OrderCustomer,
  credit: CreditPosition,
): OrderView {
  return { ...orderBody(order, customer), credit };
}

function orderBody(order: OrderToView, customer: OrderCustomerRef) {
  return {
    id: order.id,
    status: order.status,
    customer: { code: customer.code, companyName: customer.companyName },
    items: [...order.items]
      .sort((left, right) => compareText(left.productCode, right.productCode))
      .map((item) => ({
        ...item,
        subtotalCents: item.quantity * item.unitPriceCents,
      })),
    totalCents: order.totalCents,
  };
}

// The name of who changed the status is the seller code, which only sellers
// have. The e-mail never gets here.
function toHistoryEntry({
  changedBy,
  changedAt,
  ...change
}: StoredStatusChange) {
  return {
    ...change,
    changedBy: { name: changedBy.sellerCode, role: changedBy.role },
    changedAt: changedAt.toISOString(),
  };
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

// Only ERP failures become the 503; any other error is a bug and surfaces as
// the logged 500.
function erpReader(
  orderId: string,
  logger: OrderSubmissionDependencies["logger"],
) {
  return async function readErp<T>(
    read: "customer" | "receivables",
    call: () => Promise<T>,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ErpRequestError) {
        logger.warn(
          {
            code: "ORDER_SUBMIT_ERP_FAILED",
            orderId,
            read,
            page: error.page,
            totalPages: error.totalPages,
            kind: error.kind,
            status: error.status,
          },
          "An ERP read of an order submission failed.",
        );
        throw submitUnavailable();
      }
      if (error instanceof ErpUnexpectedStatusError) {
        logger.warn(
          {
            code: "ORDER_SUBMIT_ERP_FAILED",
            orderId,
            read,
            kind: "unexpected_status",
            status: error.status,
          },
          "An ERP read of an order submission failed.",
        );
        throw submitUnavailable();
      }
      throw error;
    }
  };
}

const detailLiveCreditMemoMs = 60_000;

interface LiveCredit {
  creditLimitCents: number;
  titles: ErpReceivable[];
}

function detailReadsLiveCredit(status: OrderStatus): boolean {
  return (
    status === "DRAFT" ||
    status === "CREDIT_BLOCKED" ||
    status === "AWAITING_FINANCE" ||
    status === "REJECTED"
  );
}

async function readLiveCredit(
  orderId: string,
  customerCode: string,
  { erp, logger }: OrderSubmissionDependencies,
  at: Date,
): Promise<LiveCredit | null> {
  const options = { deadlineMs: at.getTime() + 5_000 };
  try {
    const customer = await erp.getCustomer(customerCode, options);
    const titles = await erp.listCustomerReceivables(customerCode, options);
    return { creditLimitCents: customer.limiteCreditoCentavos, titles };
  } catch (error) {
    if (!(
      error instanceof ErpRequestError ||
      error instanceof ErpUnexpectedStatusError
    )) {
      throw error;
    }
    logger.warn(
      {
        code: "ORDER_DETAIL_ERP_FAILED",
        orderId,
        kind:
          error instanceof ErpRequestError ? error.kind : "unexpected_status",
        status: error.status,
      },
      "An ERP credit read for order detail failed.",
    );
    return null;
  }
}

// Only unpaid titles issued since the receivables coverage count.
function liveCreditOf(limitCents: number, titles: ErpReceivable[], at: Date) {
  return calculateCredit(
    limitCents,
    titles
      .filter(
        (title) =>
          title.pagamento === null && title.emissao >= ERP_RECEIVABLES_START,
      )
      .map((title) => ({
        number: title.numero,
        amountCents: title.valorCentavos,
        dueOn: title.vencimento,
      })),
    todayInRecife(at),
  );
}

function notEligible(reasons: string[]): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "The customer cannot get a new order.",
    notEligibleType,
    { reasons },
  );
}

function assertEligible(
  customer: OrderCustomer,
  hasOverdueReceivables: boolean,
): void {
  const decision = decideNewOrder(customer.status, hasOverdueReceivables);
  if (!decision.allowed) throw notEligible(decision.reasons);
}

function notDraft(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an order in DRAFT can change.",
    orderNotDraftType,
  );
}

function unprocessable(
  detail: string,
  type?: string,
  productCodes?: string[],
): HttpProblem {
  return new HttpProblem(
    422,
    "Unprocessable Entity",
    detail,
    type,
    productCodes === undefined ? {} : { productCodes },
  );
}

function forbidden(): HttpProblem {
  return new HttpProblem(
    403,
    "Forbidden",
    "You do not have access to this customer.",
  );
}

function orderNotFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Order was not found.");
}

function notFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Customer was not found.");
}
