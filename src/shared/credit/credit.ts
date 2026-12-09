import type { CustomerStatus } from "../database/generated/enums.js";
import { daysBetween } from "../time/business-date.js";

export interface UnpaidReceivable {
  number: number;
  amountCents: number;
  dueOn: string;
}

export interface OverdueReceivable extends UnpaidReceivable {
  daysOverdue: number;
}

export type NewOrderReason =
  "OVERDUE_RECEIVABLES" | "CUSTOMER_BLOCKED" | "CUSTOMER_INACTIVE";

export interface NewOrder {
  allowed: boolean;
  reasons: NewOrderReason[];
}

export interface CustomerCredit {
  openCents: number;
  overdueCents: number;
  availableCents: number;
  overdueReceivables: OverdueReceivable[];
}

export function isOverdue(dueOn: string, asOf: string): boolean {
  return dueOn < asOf;
}

export function calculateCredit(
  creditLimitCents: number,
  unpaidReceivables: UnpaidReceivable[],
  asOf: string,
): CustomerCredit {
  let openCents = 0;
  let overdueCents = 0;
  const overdueReceivables: OverdueReceivable[] = [];

  for (const receivable of unpaidReceivables) {
    if (isOverdue(receivable.dueOn, asOf)) {
      overdueCents += receivable.amountCents;
      overdueReceivables.push({
        ...receivable,
        daysOverdue: daysBetween(receivable.dueOn, asOf),
      });
    } else {
      openCents += receivable.amountCents;
    }
  }

  overdueReceivables.sort(
    (left, right) =>
      left.dueOn.localeCompare(right.dueOn) || left.number - right.number,
  );

  return {
    openCents,
    overdueCents,
    availableCents: creditLimitCents - openCents - overdueCents,
    overdueReceivables,
  };
}

export function decideNewOrder(
  status: CustomerStatus,
  hasOverdueReceivables: boolean,
): NewOrder {
  const reasons: NewOrderReason[] = [];
  if (hasOverdueReceivables) {
    reasons.push("OVERDUE_RECEIVABLES");
  }
  if (status === "BLOQUEADO") {
    reasons.push("CUSTOMER_BLOCKED");
  }
  if (status === "INATIVO") {
    reasons.push("CUSTOMER_INACTIVE");
  }
  return { allowed: reasons.length === 0, reasons };
}
