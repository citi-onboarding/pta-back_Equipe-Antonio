import type { Logger } from "pino";

import type { createErpClient } from "../shared/erp/erp-client.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
} from "../shared/erp/erp-request-error.js";

/**
 * The customer and its titles, as a refresh reads them: every read finishes
 * before anything is returned, within one deadline. A failed read is logged
 * and answers undefined.
 */
export async function readErpCustomer(
  client: ReturnType<typeof createErpClient>,
  logger: Pick<Logger, "warn">,
  code: string,
  { deadlineMs }: { deadlineMs: number },
) {
  // Only the failure's own metadata is logged: never an ERP body or a record.
  async function attempt<T>(
    read: "customer" | "receivables",
    call: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await call();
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
      return undefined;
    }
  }

  const customer = await attempt("customer", () =>
    client.getCustomer(code, { deadlineMs }),
  );
  if (!customer) return undefined;
  const titles = await attempt("receivables", () =>
    client.listCustomerReceivables(code, { deadlineMs }),
  );
  return titles && { customer, titles };
}
