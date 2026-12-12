import type { OrderStatus } from "../../shared/database/generated/enums.js";
import { HttpProblem } from "../../shared/http/problem.js";
import {
  beingSent,
  retryTooEarly,
  submitUnavailable,
} from "./orders-delivery.service.js";
import {
  failedDeliveryWaitMs,
  searchAnchor,
  staleSendingBefore,
  takeoverNote,
} from "./orders-delivery.js";
import {
  orderErpPresenceUnknownType,
  orderInErpType,
  orderNotReturnableType,
} from "./orders.schemas.js";
import { searchErpOrders } from "./orders.sender.js";
import type {
  OrderSession,
  OrdersRepository,
  OrderSubmissionDependencies,
} from "./orders.service.js";

export interface ReturnToDraftWrite {
  orderId: string;
  changedByUserId: string;
  changedAt: Date;
  expectedStatus: OrderStatus;
  expectedUpdatedAt: Date;
  sellerCode: string;
  requireCreator: boolean;
  notes: { returned: string | null; takeover: string | null };
}

export type ReturnToDraftResult = "returned" | "being_sent" | "lost";

function orderNotFound() {
  return new HttpProblem(404, "Not Found", "Order was not found.");
}

function forbidden() {
  return new HttpProblem(
    403,
    "Forbidden",
    "You do not have access to this customer.",
  );
}

function notReturnable() {
  return new HttpProblem(
    409,
    "Conflict",
    "Este pedido não pode voltar ao rascunho.",
    orderNotReturnableType,
  );
}

function assertRecoveryWindow(
  status: OrderStatus,
  updatedAt: Date,
  retryNotBefore: Date | null | undefined,
  at: Date,
) {
  if (status === "SENDING" && updatedAt >= staleSendingBefore(at)) {
    throw beingSent();
  }
  if (status === "SEND_ERROR") {
    // S3-38-A3: a return cannot bypass the ERP's wait either.
    const waitMs = failedDeliveryWaitMs(updatedAt, retryNotBefore, at);
    if (waitMs > 0) throw retryTooEarly(waitMs);
  }
}
export function createReturnUseCases({
  repository,
  now,
  submission,
  sellerCodeOf,
}: {
  repository: Pick<
    OrdersRepository,
    "findOrder" | "findCustomer" | "readFirstSendingAt" | "returnToDraft"
  >;
  now: () => Date;
  submission: OrderSubmissionDependencies | undefined;
  sellerCodeOf: (session: OrderSession) => Promise<string>;
}) {
  return {
    async returnToDraft(id: string, session: OrderSession) {
      const sellerCode = await sellerCodeOf(session);
      const order = await repository.findOrder(id);
      if (!order) throw orderNotFound();

      const recoveringDelivery =
        order.status === "SEND_ERROR" || order.status === "SENDING";
      const requireCreator = !recoveringDelivery;
      const isCreator = order.createdByUserId === session.id;
      // Read once, before the creator, so that every 404 makes the same reads.
      // ADR-0036: who cannot read the order gets 404; who reads it (creator or
      // current portfolio) but may not return it gets 403.
      const inPortfolio =
        (await repository.findCustomer(order.customerCode, sellerCode)) !==
        null;
      if (!inPortfolio && !isCreator) throw orderNotFound();
      if (!inPortfolio || (requireCreator && !isCreator)) throw forbidden();
      if (
        requireCreator &&
        order.status !== "CREDIT_BLOCKED" &&
        order.status !== "REJECTED"
      ) {
        throw notReturnable();
      }
      const expectedUpdatedAt = order.updatedAt;
      if (!expectedUpdatedAt) throw notReturnable();

      if (recoveringDelivery) {
        if (!submission) throw submitUnavailable();
        assertRecoveryWindow(
          order.status,
          expectedUpdatedAt,
          order.erpRetryNotBefore,
          now(),
        );
        const searched = await searchErpOrders(
          submission.erp,
          order.id,
          submission.logger,
          now,
          searchAnchor(await repository.readFirstSendingAt(order.id)),
        );
        if (searched.kind === "failed") {
          throw new HttpProblem(
            409,
            "Conflict",
            "Ainda não dá para saber se o pedido está no ERP.",
            orderErpPresenceUnknownType,
          );
        }
        if (searched.orders.length !== 0) {
          throw new HttpProblem(
            409,
            "Conflict",
            "O pedido está no ERP. Use Tentar de novo para registrá-lo.",
            orderInErpType,
          );
        }
      }

      const result = await repository.returnToDraft({
        orderId: order.id,
        changedByUserId: session.id,
        changedAt: now(),
        expectedStatus: order.status,
        expectedUpdatedAt,
        sellerCode,
        requireCreator,
        notes: {
          returned: recoveringDelivery
            ? "Conferido no ERP: o pedido não está lá."
            : null,
          takeover: order.status === "SENDING" ? takeoverNote : null,
        },
      });
      if (result === "being_sent") throw beingSent();
      if (result === "lost") throw notReturnable();
      return { status: "DRAFT" as const };
    },
  };
}
