import {
  calculateCredit,
  judgeApprovalCeiling,
  orderCreditPosition,
  type UnpaidReceivable,
} from "../../shared/credit/credit.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { todayInRecife } from "../../shared/time/business-date.js";
import type {
  ApprovalCeilingDecision,
  ApprovalCeilingFigures,
  OrderApprovalRepository,
} from "./orders-approval.js";
import {
  beingSent,
  submitUnavailable,
  type createDeliveryUseCases,
} from "./orders-delivery.service.js";
import {
  orderNotAwaitingFinanceType,
  orderNotForwardableType,
  orderOverApprovalCeilingType,
} from "./orders.schemas.js";
import type {
  OrderCustomer,
  OrderSession,
  OrdersRepository,
  OrderSubmissionDependencies,
  RecheckedCredit,
  StoredOrder,
} from "./orders.service.js";

function approvalCeiling({
  creditLimitCents,
  totalCents,
  availableBeforeTransit,
  inTransitCents,
}: {
  creditLimitCents: number;
  totalCents: number;
  availableBeforeTransit: number;
  inTransitCents: number;
}): ApprovalCeilingDecision {
  const { exceedsCents } = orderCreditPosition(
    availableBeforeTransit,
    inTransitCents,
    totalCents,
  );
  const { exceedsBasisPoints, withinCeiling } = judgeApprovalCeiling(
    creditLimitCents,
    exceedsCents,
  );
  return withinCeiling
    ? { withinCeiling: true }
    : {
        withinCeiling: false,
        figures: {
          creditLimitCents,
          totalCents,
          exceedsCents,
          exceedsBasisPoints,
        },
      };
}

function overCeiling({
  creditLimitCents,
  totalCents,
  exceedsCents,
  exceedsBasisPoints,
}: ApprovalCeilingFigures): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Precisa da diretoria: o pedido passa de 20% do limite.",
    orderOverApprovalCeilingType,
    { creditLimitCents, totalCents, exceedsCents, exceedsBasisPoints },
  );
}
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
  ) => Promise<RecheckedCredit>;
  /** The refusal of an order whose creator no longer holds the customer. */
  transferred: () => HttpProblem;
  deliver: ReturnType<typeof createDeliveryUseCases>["deliver"];
  /** The order, only when the seller may change it (RN-08). */
  loadOwnOrder: (
    session: OrderSession,
    id: string,
  ) => Promise<{ order: StoredOrder }>;
  /** Any order, for the roles that decide on all of them. */
  loadOrder: (
    id: string,
    options?: { includeFinanceRevision: true },
  ) => Promise<StoredOrder>;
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
          const position = orderCreditPosition(
            credit.availableCents,
            inTransitCents.get(customer.code) ?? 0,
            order.totalCents,
          );
          const { exceedsBasisPoints, withinCeiling } = judgeApprovalCeiling(
            customer.creditLimitCents,
            position.exceedsCents,
          );
          return {
            id: order.id,
            customer: {
              code: customer.code,
              companyName: customer.companyName,
            },
            seller: sellerCode,
            totalCents: order.totalCents,
            creditLimitCents: customer.creditLimitCents,
            ...position,
            exceedsBasisPoints,
            withinApprovalCeiling: withinCeiling,
            justification: order.justification,
            forwardedAt: order.forwardedAt.toISOString(),
          };
        }),
      };
    },

    // Recheck the customer and credit before handing the stored order to the ERP.
    async approveOrder(
      id: string,
      session: OrderSession,
      authorizedBy: string | undefined,
    ) {
      const order = await loadOrder(id, { includeFinanceRevision: true });
      const expectedFinanceRevision = order.financeRevision ?? null;
      // Even after a role change, nobody approves an own order.
      if (order.createdByUserId === session.id) throw ownOrder();
      if (order.status === "SENDING") throw beingSent();
      if (order.status !== "AWAITING_FINANCE") throw notAwaitingFinance();
      if (!submission) throw submitUnavailable();

      const synced = await repository.readApprovalFigures(id);
      if (synced !== null) {
        if (synced.financeRevision !== expectedFinanceRevision)
          throw notAwaitingFinance();
        const {
          creditLimitCents,
          totalCents,
          unpaidReceivables,
          inTransitCents,
        } = synced;
        const available = calculateCredit(
          creditLimitCents,
          unpaidReceivables,
          todayInRecife(now()),
        ).availableCents;
        const ceiling = approvalCeiling({
          creditLimitCents,
          totalCents,
          availableBeforeTransit: available,
          inTransitCents,
        });
        if (!ceiling.withinCeiling) throw overCeiling(ceiling.figures);
      }
      // D2: after a failed send only the creator can retry.
      const sellerCode = await repository.findSellerPortfolio(
        order.createdByUserId,
      );
      const customer =
        sellerCode === null
          ? null
          : await repository.findCustomer(order.customerCode, sellerCode);
      if (customer === null) throw transferred();
      const live = await recheckCustomer(
        order,
        customer,
        submission,
        transferred,
      );

      const claimedAt = now();
      const result = await repository.approveWaiting({
        orderId: order.id,
        creatorId: order.createdByUserId,
        sellerCode: customer.sellerCode,
        changedByUserId: session.id,
        changedAt: claimedAt,
        authorizedBy,
        expectedFinanceRevision,
        erpOrderNumbers: live.erpOrderNumbers,
        decide: (inTransitCents) =>
          approvalCeiling({
            creditLimitCents: live.creditLimitCents,
            totalCents: order.totalCents,
            availableBeforeTransit: live.availableCents,
            inTransitCents,
          }),
      });
      if (typeof result === "object") {
        throw overCeiling(result);
      }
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
      if (order.createdByUserId === session.id) throw ownRejection();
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

function ownRejection(): HttpProblem {
  return new HttpProblem(403, "Forbidden", "Nobody can reject an own order.");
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
