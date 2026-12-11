import { HttpProblem } from "../../shared/http/problem.js";
import {
  failedDeliveryWaitMs,
  searchAnchor,
  staleSendingBefore,
  type ErpSearch,
} from "./orders-delivery.js";
import { searchErpOrders } from "./orders.sender.js";
import {
  orderBeingSentType,
  orderNotRetryableType,
  orderRefusedByErpType,
  orderSendFailedType,
} from "./orders.schemas.js";
import type {
  OrderCustomer,
  OrderSession,
  OrdersRepository,
  OrderSubmissionDependencies,
  RecheckedCredit,
  SendOutcome,
  StoredOrder,
} from "./orders.service.js";

/** Submit, retry and the financial approval share one delivery to the ERP. */
export function createDeliveryUseCases({
  repository,
  now,
  submission,
  loadOwnOrder,
  recheckCustomer,
}: {
  repository: Pick<
    OrdersRepository,
    "claimForSending" | "markSendFailed" | "readFirstSendingAt"
  >;
  now: () => Date;
  submission: OrderSubmissionDependencies | undefined;
  /** The order, only when the seller may change it (RN-08). */
  loadOwnOrder: (
    session: OrderSession,
    id: string,
  ) => Promise<{ order: StoredOrder; customer: OrderCustomer }>;
  /** D68: throws when the ERP no longer lets the customer get the order. */
  recheckCustomer: (
    order: StoredOrder,
    customer: OrderCustomer,
    submission: OrderSubmissionDependencies,
  ) => Promise<RecheckedCredit>;
}) {
  // The single handoff of submit, retry and approval. The sender
  // already stored the state of every outcome it returns.
  async function deliver(
    { sender, logger }: OrderSubmissionDependencies,
    orderId: string,
    userId: string,
    claimedAt: Date,
    searched?: ErpSearch,
  ) {
    let outcome: SendOutcome;
    try {
      outcome =
        searched === undefined
          ? await sender.send(orderId, userId)
          : await sender.send(orderId, userId, searched);
    } catch (error) {
      logger.error(
        {
          code: "ORDER_SEND_FAILED",
          orderId,
          error: error instanceof Error ? error.name : typeof error,
        },
        "The order sender failed after the commit.",
      );
      // D31: SEND_ERROR is where a retry sends again from. If even this
      // write fails, the order stays SENDING until a retry takes it over.
      try {
        // Fenced: a superseded attempt writes nothing over a newer claim.
        await repository.markSendFailed({
          orderId,
          claimedAt,
          changedByUserId: userId,
          changedAt: now(),
        });
      } catch {
        logger.error(
          { code: "ORDER_SEND_ERROR_NOT_STORED", orderId },
          "SEND_ERROR could not be stored; the order stays SENDING.",
        );
      }
      throw sendFailed();
    }
    if (outcome.kind === "sent") return outcome;
    if (outcome.kind === "refused") {
      throw new HttpProblem(
        422,
        "Unprocessable Entity",
        outcome.reason,
        orderRefusedByErpType,
        { productCodes: outcome.productCodes },
      );
    }
    throw sendFailed();
  }

  return {
    deliver,

    // D3: a retry resends the approved content, already discounted from the
    // limit, so neither the limit nor the prices are checked again. D68: the
    // customer is (status and overdue titles, read from the ERP).
    async retryOrder(id: string, session: OrderSession) {
      const { order, customer } = await loadOwnOrder(session, id);
      const at = now();
      if (order.status === "SENDING") {
        if ((order.updatedAt ?? at) >= staleSendingBefore(at)) {
          throw beingSent();
        }
      } else if (order.status === "SEND_ERROR") {
        // D65: the ERP may still be creating the order of the failed attempt.
        // S3-38-A3: and it may have asked for a longer wait.
        const waitMs = failedDeliveryWaitMs(
          order.updatedAt ?? at,
          order.erpRetryNotBefore,
          at,
        );
        if (waitMs > 0) throw retryTooEarly(waitMs);
      } else {
        throw notRetryable();
      }
      if (!submission) throw submitUnavailable();
      // D68 bars only an order the ERP does not hold: one it already created
      // (or a doubt about it) goes to the sender, which records it or fails.
      // 35.1: from the first entry into SENDING, like the sender's searches.
      const searched = await searchErpOrders(
        submission.erp,
        order.id,
        submission.logger,
        now,
        searchAnchor(await repository.readFirstSendingAt(order.id)),
      );
      if (searched.kind === "listed" && searched.orders.length === 0) {
        await recheckCustomer(order, customer, submission);
      }
      const claimedAt = now();
      const claimed = await repository.claimForSending({
        orderId: order.id,
        changedByUserId: session.id,
        changedAt: claimedAt,
      });
      if (!claimed) throw beingSent();
      return deliver(submission, order.id, session.id, claimedAt, searched);
    },
  };
}

export function submitUnavailable(): HttpProblem {
  return new HttpProblem(
    503,
    "Service Unavailable",
    "O envio do pedido está temporariamente indisponível.",
  );
}

export function beingSent(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Este pedido já está sendo enviado.",
    orderBeingSentType,
  );
}

/**
 * 35.3: the type of a delivery in progress, so the S2-06 contract holds, with
 * a detail of its own and the whole seconds left until the retry is accepted.
 * 84.2: past one minute the detail says roughly how many minutes are left.
 */
export function retryTooEarly(waitMs: number): HttpProblem {
  const seconds = Math.ceil(waitMs / 1000);
  return new HttpProblem(
    409,
    "Conflict",
    seconds > 60
      ? `Aguarde cerca de ${String(Math.ceil(seconds / 60))} minutos para tentar de novo.`
      : "Aguarde alguns segundos para tentar de novo.",
    orderBeingSentType,
    {},
    { "Retry-After": String(seconds) },
  );
}

function notRetryable(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an order in SEND_ERROR, or stuck in SENDING, can be sent again.",
    orderNotRetryableType,
  );
}

function sendFailed(): HttpProblem {
  return new HttpProblem(
    503,
    "Service Unavailable",
    "The order sender did not acknowledge the handoff.",
    orderSendFailedType,
  );
}
