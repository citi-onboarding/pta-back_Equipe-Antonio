import type { Logger } from "pino";

import type { createErpClient } from "../../shared/erp/erp-client.js";
import {
  matchesRequest,
  orderCreatedAtSchema,
  type ErpCreatedOrder,
  type ErpListedOrder,
  type ErpOrder,
  type ErpOrderRequest,
} from "../../shared/erp/erp-order.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
  type ErpOrderRefusal,
} from "../../shared/erp/erp-request-error.js";
import {
  erpRetryNotBefore,
  searchAnchor,
  type ErpSearch,
  type OrderDeliveryRepository,
} from "./orders-delivery.js";
import type { SendOutcome } from "./orders.service.js";

const postBudgetMs = 20_000;
// Each search of the ERP orders has its own deadline.
const searchBudgetMs = 15_000;

export type OrderSenderErp = Pick<
  ReturnType<typeof createErpClient>,
  "createOrder" | "findOrdersByReference"
>;

export interface OrderSenderDependencies {
  erp: OrderSenderErp;
  /** The sender never claims: it works on an order already in SENDING. */
  repository: Omit<
    OrderDeliveryRepository,
    "claimForSending" | "readFirstSendingAt"
  >;
  /** Gets only fixed codes, the order id, the failure kind and the status. */
  logger: Pick<Logger, "info" | "warn" | "error">;
  now: () => Date;
}

type SearchResult =
  | { kind: "found"; order: ErpListedOrder }
  | { kind: "absent" }
  // The search failed, or what it found cannot be adopted.
  | { kind: "unusable" };

function refusalReason({ productCodes, customer }: ErpOrderRefusal): string {
  if (productCodes.length === 1) {
    return `O ERP recusou o produto ${productCodes.join()}.`;
  }
  if (productCodes.length > 1) {
    return `O ERP recusou os produtos ${productCodes.join(", ")}.`;
  }
  return customer
    ? "O ERP recusou o cliente do pedido."
    : "O ERP recusou o pedido. Revise os itens e envie de novo.";
}

/**
 * Lists the ERP orders carrying the reference within the search deadline.
 * Only an ERP failure becomes `failed`, with a warning of fixed fields; any
 * other error is a bug and is thrown. A search that ends logs how many pages
 * it read and how long it took (35.1), with neither the reference nor a body,
 * so the growth of the listing shows before it no longer fits the deadline.
 * `notBefore` is the anchor of the order (`searchAnchor`); without it every
 * page is read.
 */
export async function searchErpOrders(
  erp: Pick<OrderSenderErp, "findOrdersByReference">,
  orderId: string,
  logger: OrderSenderDependencies["logger"],
  now: () => Date,
  notBefore?: Date,
): Promise<ErpSearch> {
  const startedAt = now().getTime();
  try {
    const { orders, pages } = await erp.findOrdersByReference(orderId, {
      deadlineMs: startedAt + searchBudgetMs,
      ...(notBefore === undefined ? {} : { notBefore }),
    });
    logger.info(
      {
        code: "ORDER_ERP_SEARCH_PAGES",
        pages,
        durationMs: Math.max(0, now().getTime() - startedAt),
      },
      "The ERP orders were searched.",
    );
    return { kind: "listed", orders };
  } catch (error) {
    if (
      !(error instanceof ErpRequestError) &&
      !(error instanceof ErpUnexpectedStatusError)
    ) {
      throw error;
    }
    logger.warn(
      {
        code: "ORDER_ERP_SEARCH_FAILED",
        orderId,
        kind:
          error instanceof ErpRequestError ? error.kind : "unexpected_status",
        status: error.status,
      },
      "The ERP orders could not be searched.",
    );
    return { kind: "failed" };
  }
}

/**
 * What the ERP orders carrying the reference allow: only a single order with
 * the content that is being sent can be adopted.
 */
function judge(
  found: ErpListedOrder[],
  request: ErpOrderRequest,
  logger: OrderSenderDependencies["logger"],
): SearchResult {
  const orderId = request.portalReference;
  const [order, ...others] = found;
  if (order === undefined) return { kind: "absent" };
  if (others.length > 0) {
    logger.error(
      { code: "ORDER_ERP_DUPLICATE", orderId },
      "The ERP holds more than one order for a portal order.",
    );
    return { kind: "unusable" };
  }
  if (!matchesRequest(order, request)) {
    logger.error(
      { code: "ORDER_ERP_MISMATCH", orderId },
      "The ERP order of a portal order has other content.",
    );
    return { kind: "unusable" };
  }
  return { kind: "found", order };
}

/**
 * Creates the ERP order of a SENDING order at most once and stores how it
 * ended. A storage failure or a bug is thrown to the caller.
 */
export function createOrderSender({
  erp,
  repository,
  logger,
  now,
}: OrderSenderDependencies) {
  return {
    async send(
      orderId: string,
      initiatingUserId: string,
      searched?: ErpSearch,
    ): Promise<SendOutcome> {
      const snapshot = await repository.readSendSnapshot(orderId);
      if (snapshot?.status === "SENT" && snapshot.erpOrderNumber !== null) {
        return {
          kind: "sent",
          erpOrderNumber: snapshot.erpOrderNumber,
          valuesChanged: false,
        };
      }
      if (snapshot?.status !== "SENDING") {
        throw new Error("Only an order in SENDING can be sent.");
      }
      const { claimedAt, sendErrorCount } = snapshot;
      // 35.1: every search of this delivery starts from the same anchor.
      const notBefore = searchAnchor(snapshot.firstSendingAt);
      // The order id is the idempotency key and the reference of every
      // attempt, and the content is only what the stored order holds.
      const request: ErpOrderRequest = {
        idempotencyKey: orderId,
        customerCode: snapshot.customerCode,
        items: snapshot.items.map(({ productCode, quantity }) => ({
          productCode,
          quantity,
        })),
        portalReference: orderId,
      };
      const write = () => ({
        orderId,
        changedByUserId: initiatingUserId,
        changedAt: now(),
      });

      function superseded(): SendOutcome {
        logger.warn(
          { code: "ORDER_SEND_OUTCOME_STALE", orderId },
          "A superseded delivery attempt stored nothing.",
        );
        return { kind: "failed" };
      }

      async function accept(order: ErpOrder | ErpListedOrder) {
        const stored = await repository.markSent({
          ...write(),
          erpOrderNumber: order.numero,
          unitPrices: order.itens.map((item) => ({
            productCode: item.produto,
            unitPriceCents: item.precoUnitarioCentavos,
          })),
          totalCents: order.valorTotalCentavos,
        });
        if (stored.kind === "stale") {
          // The ERP holds an order the portal already returned or closed.
          logger.error(
            {
              code: "ORDER_ERP_ACCEPTED_UNTRACKED",
              orderId,
              erpOrderNumber: order.numero,
            },
            "The ERP accepted an order the portal no longer tracks as being sent.",
          );
          return { kind: "failed" as const };
        }
        // Another attempt stored it and already answered about the values.
        if (stored.kind === "already_sent") {
          return {
            kind: "sent" as const,
            erpOrderNumber: stored.erpOrderNumber,
            valuesChanged: false,
          };
        }
        if (stored.valuesDiffer) {
          logger.warn(
            { code: "ORDER_ERP_TOTAL_DIFFERS", orderId },
            "The ERP applied other values to an order.",
          );
        }
        return {
          kind: "sent" as const,
          erpOrderNumber: order.numero,
          valuesChanged: stored.valuesDiffer,
        };
      }

      async function fail(retryNotBefore?: Date): Promise<SendOutcome> {
        const stored = await repository.markSendFailed({
          ...write(),
          claimedAt,
          ...(retryNotBefore === undefined ? {} : { retryNotBefore }),
        });
        return stored ? { kind: "failed" } : superseded();
      }

      async function refuse(refusal: ErpOrderRefusal): Promise<SendOutcome> {
        const reason = refusalReason(refusal);
        const stored = await repository.markRefused({
          ...write(),
          claimedAt,
          note: reason,
        });
        return stored
          ? { kind: "refused", reason, productCodes: refusal.productCodes }
          : superseded();
      }

      async function search(done?: ErpSearch): Promise<SearchResult> {
        const result =
          done ?? (await searchErpOrders(erp, orderId, logger, now, notBefore));
        if (result.kind === "failed") return { kind: "unusable" };
        return judge(result.orders, request, logger);
      }

      // 35.2: only an attempt that ended in SEND_ERROR (a failure or a
      // takeover) may have created the ERP order; a refusal created nothing,
      // so an order sent again after refusals only posts. It comes from the
      // history, so it also holds after a crash. A retry already searched
      // before its claim (D68) and is not searched again.
      if (searched !== undefined || sendErrorCount > 0) {
        const earlier = await search(searched);
        if (earlier.kind === "found") return accept(earlier.order);
        if (earlier.kind === "unusable") return fail();
      }

      let created: ErpCreatedOrder;
      try {
        created = await erp.createOrder(request, {
          deadlineMs: now().getTime() + postBudgetMs,
        });
      } catch (error) {
        if (!(error instanceof ErpRequestError)) throw error;
        const { kind, status, refusal } = error;
        if (kind === "key_conflict") {
          // The alert: a key reused with other content is a defect.
          logger.error(
            { code: "ORDER_ERP_KEY_CONFLICT", orderId, status },
            "The ERP refused a reused idempotency key.",
          );
          return fail();
        }
        logger.warn(
          { code: "ORDER_SEND_ERP_FAILED", orderId, kind, status },
          "The ERP did not accept an order.",
        );
        if (refusal !== undefined) return refuse(refusal);
        // S3-38-A3: a 429 keeps the ERP's wait for the manual retry.
        if (kind === "rate_limited") {
          return fail(erpRetryNotBefore(now(), error.retryAfterMs));
        }
        if (kind !== "uncertain") return fail();
        // Never a second request here: only a look at what the ERP holds.
        const outcome = await search();
        return outcome.kind === "found" ? accept(outcome.order) : fail();
      }
      // 35.1, rule 4: an order the ERP created before the anchor is one a
      // search from the end could have missed. It is still the proof.
      const createdAt = orderCreatedAtSchema.safeParse(created.criadoEm);
      if (
        notBefore !== undefined &&
        createdAt.success &&
        Date.parse(createdAt.data) < notBefore.getTime()
      ) {
        logger.error(
          {
            code: "ORDER_ERP_SEARCH_MISSED",
            orderId,
            erpOrderNumber: created.numero,
          },
          "The ERP answered with an order created before the search anchor.",
        );
      }
      return accept(created);
    },
  };
}
