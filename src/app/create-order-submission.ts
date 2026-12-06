import type { Logger } from "pino";

import { createOrdersDeliveryRepository } from "../modules/orders/orders-delivery.repository.js";
import { createOrderSender } from "../modules/orders/orders.sender.js";
import type {
  OrderSender,
  OrderSubmissionDependencies,
} from "../modules/orders/orders.service.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createErpClient } from "../shared/erp/erp-client.js";

/** Test overrides of the order delivery; the server passes none. */
export interface OrderSubmissionOverrides {
  sender?: OrderSender;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * The order delivery, on only when ERP_ORDER_WRITES is "on" (D64), which the
 * environment accepts only with the ERP address, the key and the quote
 * secret. One ERP client serves the reads and the writes.
 */
export function createOrderSubmission(
  database: Database,
  environment: Environment,
  logger: Pick<Logger, "info" | "warn" | "error">,
  now: () => Date,
  overrides: OrderSubmissionOverrides = {},
): OrderSubmissionDependencies | undefined {
  const {
    ERP_ORDER_WRITES,
    ERP_API_URL,
    ERP_API_KEY,
    ORDER_PRICE_QUOTE_SECRET,
  } = environment;
  if (
    ERP_ORDER_WRITES !== "on" ||
    !ERP_API_URL ||
    !ERP_API_KEY ||
    !ORDER_PRICE_QUOTE_SECRET
  ) {
    return undefined;
  }
  const erp = createErpClient({
    baseUrl: ERP_API_URL,
    apiKey: ERP_API_KEY,
    fetch: overrides.fetch ?? globalThis.fetch,
    // The deadlines are set and measured with the same clock.
    now: () => now().getTime(),
  });
  return {
    erp,
    sender:
      overrides.sender ??
      createOrderSender({
        erp,
        repository: createOrdersDeliveryRepository(database),
        logger,
        now,
      }),
    quoteSecret: ORDER_PRICE_QUOTE_SECRET,
    logger,
  };
}
