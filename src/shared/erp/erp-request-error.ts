export type ErpFailureKind =
  | "rate_limited"
  | "unavailable"
  | "rejected_credentials"
  | "not_found"
  | "invalid_request"
  | "invalid_payload"
  | "timeout"
  // The submission reads at most three title pages (S2-04).
  | "too_many_receivables"
  // Order creation only: the idempotency key was used with other content.
  | "key_conflict"
  // Order creation only: the ERP may or may not have created the order.
  | "uncertain";

/** What a refused order names, limited to identifiers the portal sent. */
export interface ErpOrderRefusal {
  productCodes: string[];
  customer: boolean;
}

const failureKindByStatus: Partial<Record<number, ErpFailureKind>> = {
  401: "rejected_credentials",
  422: "invalid_request",
  429: "rate_limited",
  // 502 and 504 come from the proxy in front of the ERP, not from the listing
  // contract. Like 503, the round retries them within its deadline.
  502: "unavailable",
  503: "unavailable",
  504: "unavailable",
};

export function failureKindForStatus(
  status: number,
): ErpFailureKind | undefined {
  return failureKindByStatus[status];
}

/**
 * A listing answered with an HTTP status outside the documented failures. It
 * is not an ErpRequestError, so the round still reports it as unexpected.
 */
export class ErpUnexpectedStatusError extends Error {
  override readonly name = "ErpUnexpectedStatusError";
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class ErpRequestError extends Error {
  override readonly name = "ErpRequestError";
  readonly kind: ErpFailureKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  /** The page being read when a paged read failed. */
  readonly page: number | undefined;
  /** The page count the ERP reported, when it is the reason for the failure. */
  readonly totalPages: number | undefined;
  /** Present only when the ERP refused an order. */
  readonly refusal: ErpOrderRefusal | undefined;

  constructor(
    message: string,
    details: {
      kind: ErpFailureKind;
      status: number | undefined;
      retryAfterMs: number | undefined;
      page?: number;
      totalPages?: number;
      refusal?: ErpOrderRefusal;
    },
  ) {
    super(message);
    this.kind = details.kind;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
    this.page = details.page;
    this.totalPages = details.totalPages;
    this.refusal = details.refusal;
  }
}
