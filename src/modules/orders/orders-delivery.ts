import type { OrderStatus } from "../../shared/database/generated/enums.js";
import type { ErpListedOrder } from "../../shared/erp/erp-order.js";

const staleSendingAfterMs = 120_000;
const failedRetryAfterMs = 30_000;

/**
 * D2: a delivery that entered SENDING before this moment can be taken over,
 * that is, one SENDING for more than 2 minutes.
 */
export function staleSendingBefore(at: Date): Date {
  return new Date(at.getTime() - staleSendingAfterMs);
}

/**
 * D65: a SEND_ERROR stored before this moment can be retried, that is, 30
 * seconds after the failure, so a retry does not post while the ERP may still
 * be creating the order of the failed attempt.
 */
export function retryableFailureBefore(at: Date): Date {
  return new Date(at.getTime() - failedRetryAfterMs);
}

// 8.4: the synthetic SEND_ERROR of a takeover is the system's, not the
// seller's who clicked.
export const takeoverNote =
  "Registrado pelo sistema: o envio anterior ficou sem resposta e foi retomado.";

// D4: the history says the values changed, never by how much.
export const erpValuesAppliedNote =
  "O ERP aplicou preços diferentes dos do portal; os valores do pedido foram atualizados.";

/**
 * One search of the ERP orders by the portal reference: what it listed, or
 * that it failed. A retry searches before the customer check (D68) and hands
 * the result to the sender, so the ERP orders are read once.
 */
export type ErpSearch =
  { kind: "listed"; orders: ErpListedOrder[] } | { kind: "failed" };

export interface UnitPrice {
  productCode: string;
  unitPriceCents: number;
}

/** What one delivery attempt sends, read once from the stored order. */
export interface SendSnapshot {
  status: OrderStatus;
  customerCode: string;
  erpOrderNumber: number | null;
  /** Sorted by product code, so every attempt sends the same bytes. */
  items: (UnitPrice & { quantity: number })[];
  totalCents: number;
  /** When the current claim was taken; fences refusals and failures. */
  claimedAt: Date;
  /** How many times the order entered SENDING. */
  sendingCount: number;
}

export interface StatusWrite {
  orderId: string;
  changedByUserId: string;
  changedAt: Date;
}

export interface SendClaim extends StatusWrite {
  /** `retry` takes SEND_ERROR or a stale SENDING; `approved` only APPROVED. */
  source: "retry" | "approved";
}

export interface AcceptedDelivery extends StatusWrite {
  erpOrderNumber: number;
  unitPrices: UnitPrice[];
  totalCents: number;
}

export interface FailedDelivery extends StatusWrite {
  claimedAt: Date;
}

export interface RefusedDelivery extends FailedDelivery {
  note: string;
}

export type AcceptedResult =
  | { kind: "stored"; valuesDiffer: boolean }
  | { kind: "already_sent"; erpOrderNumber: number }
  | { kind: "stale" };

export interface OrderDeliveryRepository {
  readSendSnapshot(orderId: string): Promise<SendSnapshot | null>;
  /** Moves the order into SENDING; false when it could not be claimed. */
  claimForSending(claim: SendClaim): Promise<boolean>;
  /** Proof from the ERP: it also applies over a later SEND_ERROR (D4). */
  markSent(delivery: AcceptedDelivery): Promise<AcceptedResult>;
  /** SENDING to DRAFT; false when the claim is no longer the current one. */
  markRefused(refusal: RefusedDelivery): Promise<boolean>;
  /** SENDING to SEND_ERROR; false when the claim is no longer current. */
  markSendFailed(failure: FailedDelivery): Promise<boolean>;
}
