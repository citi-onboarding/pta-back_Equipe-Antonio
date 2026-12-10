import { Router } from "express";
import type { Response } from "express";

import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  customerCodeParamSchema,
  customerRecentResponseSchema,
  customerRecordResponseSchema,
  customerRefreshResponseSchema,
  customerSearchResponseSchema,
  customerSessionSchema,
  searchQuerySchema,
} from "./customers.schemas.js";
import type {
  createCustomersService,
  CustomerRecord,
  CustomerSession,
} from "./customers.service.js";

type CustomersService = ReturnType<typeof createCustomersService>;

// Only the id and the role reach the service; the e-mail is dropped. The
// session was set by the server, so a mismatch is a server fault (500, logged
// with a fixed message), never a client validation error.
function sessionOf(response: Response) {
  const session = customerSessionSchema.safeParse(
    response.locals.authenticatedUser,
  );
  if (!session.success) {
    throw new Error("The session did not match the customers session schema.");
  }
  return session.data;
}

export function createCustomersRouter(service: CustomersService): Router {
  const router = Router();
  const allowCustomerReaders = requireRole("SELLER", "MANAGER", "FINANCE");

  // `request.query` is parsed here because Express 5 does not let a
  // middleware assign it.
  router.get("/", allowCustomerReaders, async (request, response) => {
    const { search } = searchQuerySchema.parse(request.query);
    const result = await service.search(sessionOf(response), search);

    sendValidated(response, customerSearchResponseSchema, result);
  });

  router.get("/recent", allowCustomerReaders, async (_request, response) => {
    const result = await service.recent(sessionOf(response));

    sendValidated(response, customerRecentResponseSchema, result);
  });

  router.get("/:code", allowCustomerReaders, async (request, response) => {
    const { code } = customerCodeParamSchema.parse(request.params);
    const record = await service.getRecord(sessionOf(response), code);

    sendValidated(response, customerRecordResponseSchema, record);
  });

  return router;
}

export type RefreshCustomer = (
  session: CustomerSession,
  code: string,
) => Promise<CustomerRecord & { refreshedAt: string }>;

export function createCustomerRefreshRouter(refresh: RefreshCustomer): Router {
  const router = Router();

  router.post(
    "/:code/refresh",
    requireRole("SELLER", "MANAGER", "FINANCE"),
    async (request, response) => {
      const { code } = customerCodeParamSchema.parse(request.params);
      const record = await refresh(sessionOf(response), code);

      sendValidated(response, customerRefreshResponseSchema, record);
    },
  );

  return router;
}
