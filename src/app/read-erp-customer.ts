import type { Logger } from "pino";

import type {
  createErpClient,
  ErpCustomer,
  ErpReceivable,
} from "../shared/erp/erp-client.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
} from "../shared/erp/erp-request-error.js";

/**
 * What a refresh read from the ERP. A failure carries the wait the ERP asked
 * for, when it answered 429 with one.
 */
export type ErpCustomerRead =
  | { ok: true; customer: ErpCustomer; titles: ErpReceivable[] }
  | { ok: false; retryAfterMs?: number };

type Attempt<T> = { ok: true; value: T } | { ok: false; retryAfterMs?: number };

/**
 * The customer and its titles, as a refresh reads them: every read finishes
 * before anything is returned, within one deadline. A failed read is logged
 * and answers a failure.
 */
export async function readErpCustomer(
  client: ReturnType<typeof createErpClient>,
  logger: Pick<Logger, "warn">,
  code: string,
  { deadlineMs }: { deadlineMs: number },
): Promise<ErpCustomerRead> {
  // Only the failure's own metadata is logged: never an ERP body or a record.
  async function attempt<T>(
    read: "customer" | "receivables",
    call: () => Promise<T>,
  ): Promise<Attempt<T>> {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      if (
        !(error instanceof ErpRequestError) &&
        !(error instanceof ErpUnexpectedStatusError)
      ) {
        throw error;
      }
      logger.warn(
        {
          code: "CUSTOMER_REFRESH_ERP_FAILED",
          read,
          status: error.status,
          ...(error instanceof ErpRequestError
            ? {
                kind: error.kind,
                page: error.page,
                totalPages: error.totalPages,
              }
            : { kind: "unexpected_status" }),
        },
        "An ERP read of a customer refresh failed.",
      );
      return error instanceof ErpRequestError &&
        error.kind === "rate_limited" &&
        error.retryAfterMs !== undefined
        ? { ok: false, retryAfterMs: error.retryAfterMs }
        : { ok: false };
    }
  }

  const customer = await attempt("customer", () =>
    client.getCustomer(code, { deadlineMs }),
  );
  if (!customer.ok) return customer;
  const titles = await attempt("receivables", () =>
    client.listCustomerReceivables(code, { deadlineMs }),
  );
  if (!titles.ok) return titles;
  return { ok: true, customer: customer.value, titles: titles.value };
}
