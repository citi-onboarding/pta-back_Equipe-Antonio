import { HttpProblem } from "../../shared/http/problem.js";
import {
  retryableFailureBefore,
  staleSendingBefore,
  type ErpSearch,
} from "./orders-delivery.js";
import { searchErpOrders } from "./orders.sender.js";
import {
  orderBeingSentType,
  orderNotApprovedType,
  orderNotRetryableType,
  orderRefusedByErpType,
  orderSendFailedType,
} from "./orders.schemas.js";
import type {
  OrderCustomer,
  OrderSession,
  OrdersRepository,
  OrderSubmissionDependencies,
  SendOutcome,
  StoredOrder,
} from "./orders.service.js";

/** Submit, retry and the approved send share one delivery to the ERP. */
export function createDeliveryUseCases({
  repository,
  now,
  submission,
  loadOwnOrder,
  recheckCustomer,
}: {
  repository: Pick<OrdersRepository, "claimForSending" | "markSendFailed">;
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
  ) => Promise<void>;
}) {
  // The single handoff of submit, retry and the approved send. The sender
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

  async function claimAndDeliver(
    dependencies: OrderSubmissionDependencies,
    orderId: string,
    source: "retry" | "approved",
    userId: string,
    lostClaim: () => HttpProblem,
    searched?: ErpSearch,
  ) {
    const claimedAt = now();
    const claimed = await repository.claimForSending({
      orderId,
      source,
      changedByUserId: userId,
      changedAt: claimedAt,
    });
    if (!claimed) throw lostClaim();
    return deliver(dependencies, orderId, userId, claimedAt, searched);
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
        if ((order.updatedAt ?? at) > retryableFailureBefore(at)) {
          throw beingSent();
        }
      } else {
        throw notRetryable();
      }
      if (!submission) throw submitUnavailable();
      // D68 bars only an order the ERP does not hold: one it already created
      // (or a doubt about it) goes to the sender, which records it or fails.
      const searched = await searchErpOrders(
        submission.erp,
        order.id,
        submission.logger,
        now,
      );
      if (searched.kind === "listed" && searched.orders.length === 0) {
        await recheckCustomer(order, customer, submission);
      }
      return claimAndDeliver(
        submission,
        order.id,
        "retry",
        session.id,
        beingSent,
        searched,
      );
    },

    // For the financial approval, which authorizes the caller itself.
    async sendApprovedOrder(id: string, initiatingUserId: string) {
      if (!submission) throw submitUnavailable();
      return claimAndDeliver(
        submission,
        id,
        "approved",
        initiatingUserId,
        notApproved,
      );
    },
  };
}

export function submitUnavailable(): HttpProblem {
  return new HttpProblem(
    503,
    "Service Unavailable",
    "Order submission is temporarily unavailable.",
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

function notRetryable(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an order in SEND_ERROR, or stuck in SENDING, can be sent again.",
    orderNotRetryableType,
  );
}

function notApproved(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an APPROVED order can be sent after an approval.",
    orderNotApprovedType,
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
