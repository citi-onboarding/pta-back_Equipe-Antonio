export type ErpFailureKind =
  | "rate_limited"
  | "unavailable"
  | "rejected_credentials"
  | "invalid_request"
  | "invalid_payload"
  | "timeout";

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

export class ErpRequestError extends Error {
  override readonly name = "ErpRequestError";
  readonly kind: ErpFailureKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    message: string,
    details: {
      kind: ErpFailureKind;
      status: number | undefined;
      retryAfterMs: number | undefined;
    },
  ) {
    super(message);
    this.kind = details.kind;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
  }
}
