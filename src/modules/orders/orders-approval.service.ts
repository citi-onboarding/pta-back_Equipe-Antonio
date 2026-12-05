import {
  calculateCredit,
  type UnpaidReceivable,
} from "../../shared/credit/credit.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { todayInRecife } from "../../shared/time/business-date.js";
import type { OrderApprovalRepository } from "./orders-approval.js";
import {
  beingSent,
  submitUnavailable,
  type createDeliveryUseCases,
} from "./orders-delivery.service.js";
import {
  orderNotAwaitingFinanceType,
  orderNotForwardableType,
} from "./orders.schemas.js";
import type {
  OrderCustomer,
  OrderSession,
  OrdersRepository,
  OrderSubmissionDependencies,
  StoredOrder,
} from "./orders.service.js";

/** The way of a credit-blocked order through finance (RN-03, RN-12). */
export function createApprovalUseCases({
  repository,
  now,
  loadOwnOrder,
  loadOrder,
  submission,
  recheckCustomer,
  transferred,
  deliver,
}: {
  repository: OrderApprovalRepository & Pick<OrdersRepository, "findCustomer">;
  now: () => Date;
  submission: OrderSubmissionDependencies | undefined;
  /** Throws when the ERP no longer lets the customer get the order. */
  recheckCustomer: (
    order: StoredOrder,
    customer: OrderCustomer,
    submission: OrderSubmissionDependencies,
    reassigned: () => HttpProblem,
  ) => Promise<void>;
  /** The refusal of an order whose creator no longer holds the customer. */
  transferred: () => HttpProblem;
  deliver: ReturnType<typeof createDeliveryUseCases>["deliver"];
  /** The order, only when the seller may change it (RN-08). */
  loadOwnOrder: (
    session: OrderSession,
    id: string,
  ) => Promise<{ order: StoredOrder }>;
  /** Any order, for the roles that decide on all of them. */
  loadOrder: (id: string) => Promise<StoredOrder>;
}) {
  return {
    // D5: computed on read from the synchronized data, without the ERP.
    async listFinanceQueue() {
      const { orders, unpaidReceivables, inTransitCents } =
        await repository.readFinanceQueue();
      const asOf = todayInRecife(now());
      const receivablesOf = new Map<string, UnpaidReceivable[]>();
      for (const { customerCode, ...receivable } of unpaidReceivables) {
        const list = receivablesOf.get(customerCode);
        if (list) list.push(receivable);
        else receivablesOf.set(customerCode, [receivable]);
      }
      const waiting = [...orders].sort(
        (left, right) =>
          left.forwardedAt.getTime() - right.forwardedAt.getTime() ||
          (left.id < right.id ? -1 : 1),
      );

      return {
        orders: waiting.map(({ customer, sellerCode, ...order }) => {
          const credit = calculateCredit(
            customer.creditLimitCents,
            receivablesOf.get(customer.code) ?? [],
            asOf,
          );
          const availableCents =
            credit.availableCents - (inTransitCents.get(customer.code) ?? 0);
          return {
            id: order.id,
            customer: {
              code: customer.code,
              companyName: customer.companyName,
            },
            seller: sellerCode,
            totalCents: order.totalCents,
            availableCents,
            exceedsCents: Math.max(0, order.totalCents - availableCents),
            justification: order.justification,
            forwardedAt: order.forwardedAt.toISOString(),
          };
        }),
      };
    },

    // D1 to D4: the customer is checked again, never the limit or the prices.
    async approveOrder(
      id: string,
      session: OrderSession,
      authorizedBy: string | undefined,
    ) {
      const order = await loadOrder(id);
      // Even after a role change, nobody approves an own order.
      if (order.createdByUserId === session.id) throw ownOrder();
      if (order.status === "SENDING") throw beingSent();
      if (order.status !== "AWAITING_FINANCE") throw notAwaitingFinance();
      if (!submission) throw submitUnavailable();

      // D2: after a failed send only the creator can retry.
      const sellerCode = await repository.findSellerPortfolio(
        order.createdByUserId,
      );
      const customer =
        sellerCode === null
          ? null
          : await repository.findCustomer(order.customerCode, sellerCode);
      if (customer === null) throw transferred();
      await recheckCustomer(order, customer, submission, transferred);

      const claimedAt = now();
      const result = await repository.approveWaiting({
        orderId: order.id,
        creatorId: order.createdByUserId,
        sellerCode: customer.sellerCode,
        changedByUserId: session.id,
        changedAt: claimedAt,
        authorizedBy,
      });
      if (result === "transferred") throw transferred();
      if (result === "lost") {
        const current = await loadOrder(order.id);
        throw current.status === "SENDING" ? beingSent() : notAwaitingFinance();
      }
      return deliver(submission, order.id, session.id, claimedAt);
    },

    // Needs neither the ERP nor the order delivery.
    async rejectOrder(id: string, session: OrderSession, reason: string) {
      const order = await loadOrder(id);
      if (order.status !== "AWAITING_FINANCE") throw notAwaitingFinance();
      const rejected = await repository.rejectWaiting({
        orderId: order.id,
        changedByUserId: session.id,
        changedAt: now(),
        reason,
      });
      if (!rejected) throw notAwaitingFinance();
      return { status: "REJECTED" as const };
    },

    // CREDIT_BLOCKED is only stored for a block by the limit alone (ADR-0019),
    // so the status is the whole eligibility check. No ERP read (D1).
    async forwardOrder(
      id: string,
      session: OrderSession,
      justification: string,
    ) {
      const { order } = await loadOwnOrder(session, id);
      if (order.status !== "CREDIT_BLOCKED") throw notForwardable();
      const forwarded = await repository.forwardToFinance({
        orderId: order.id,
        changedByUserId: session.id,
        changedAt: now(),
        justification,
      });
      if (!forwarded) throw notForwardable();
      return { status: "AWAITING_FINANCE" as const };
    },
  };
}

function ownOrder(): HttpProblem {
  return new HttpProblem(403, "Forbidden", "Nobody can approve an own order.");
}

function notAwaitingFinance(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an order waiting for finance can be decided.",
    orderNotAwaitingFinanceType,
  );
}

function notForwardable(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an order blocked by the credit limit can be forwarded to finance.",
    orderNotForwardableType,
  );
}
