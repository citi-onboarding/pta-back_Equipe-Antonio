import type { UnpaidReceivable } from "../../shared/credit/credit.js";
import type { StatusWrite } from "./orders-delivery.js";

export interface ForwardWrite extends StatusWrite {
  justification: string;
}

export interface RejectWrite extends StatusWrite {
  reason: string;
}

export interface ApprovalCeilingFigures {
  creditLimitCents: number;
  totalCents: number;
  exceedsCents: number;
  exceedsBasisPoints: number | null;
}

export type ApprovalCeilingDecision =
  | { withinCeiling: true }
  | { withinCeiling: false; figures: ApprovalCeilingFigures };
export interface ApprovalWrite extends StatusWrite {
  /** The creator, who must still be the seller of the customer. */
  creatorId: string;
  sellerCode: string;
  authorizedBy: string | undefined;
  expectedFinanceRevision: number | null;
  erpOrderNumbers: number[];
  decide: (inTransitCents: number) => ApprovalCeilingDecision;
}

/** `lost`: no longer waiting. `transferred`: the creator lost the customer. */
export type ApprovalResult =
  | "approved"
  | "lost"
  | "transferred"
  | ({ kind: "over_ceiling" } & ApprovalCeilingFigures);

export interface WaitingOrder {
  id: string;
  customer: { code: string; companyName: string; creditLimitCents: number };
  sellerCode: string;
  totalCents: number;
  justification: string;
  forwardedAt: Date;
}

/** Everything the queue figures need, read at one moment. */
export interface ApprovalFigures {
  financeRevision: number | null;
  totalCents: number;
  creditLimitCents: number;
  unpaidReceivables: UnpaidReceivable[];
  inTransitCents: number;
}
export interface FinanceQueueSnapshot {
  orders: WaitingOrder[];
  unpaidReceivables: (UnpaidReceivable & { customerCode: string })[];
  /** Per customer, the orders handed off that no receivable carries yet. */
  inTransitCents: Map<string, number>;
}

export interface OrderApprovalRepository {
  /** The seller code of the user; null when not a SELLER with a code. */
  findSellerPortfolio(userId: string): Promise<string | null>;
  /**
   * AWAITING_FINANCE to APPROVED to SENDING in one transaction, so no order
   * is left approved and unsent.
   */
  approveWaiting(approval: ApprovalWrite): Promise<ApprovalResult>;
  readApprovalFigures(orderId: string): Promise<ApprovalFigures | null>;
  readFinanceQueue(): Promise<FinanceQueueSnapshot>;
  /** AWAITING_FINANCE to REJECTED; false when it is no longer waiting. */
  rejectWaiting(rejection: RejectWrite): Promise<boolean>;
  /** CREDIT_BLOCKED to AWAITING_FINANCE; false when it is no longer blocked. */
  forwardToFinance(forward: ForwardWrite): Promise<boolean>;
}
