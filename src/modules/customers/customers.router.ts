import { Router } from "express";

import { requireRole } from "../../shared/http/require-role.js";
import {
  customerCodeParamSchema,
  customerRecordResponseSchema,
  customerSearchResponseSchema,
  customerSessionSchema,
  searchQuerySchema,
} from "./customers.schemas.js";
import type { createCustomersService } from "./customers.service.js";

type CustomersService = ReturnType<typeof createCustomersService>;

export function createCustomersRouter(service: CustomersService): Router {
  const router = Router();
  const allowCustomerReaders = requireRole("SELLER", "MANAGER", "FINANCE");

  // `request.query` is parsed here because Express 5 does not let a
  // middleware assign it.
  router.get("/", allowCustomerReaders, async (request, response) => {
    const { search } = searchQuerySchema.parse(request.query);
    const session = customerSessionSchema.parse(
      response.locals.authenticatedUser,
    );

    const result = await service.search(session, search);

    response.json(customerSearchResponseSchema.parse(result));
  });

  router.get("/:code", allowCustomerReaders, async (request, response) => {
    const { code } = customerCodeParamSchema.parse(request.params);
    const session = customerSessionSchema.parse(
      response.locals.authenticatedUser,
    );

    const record = await service.getRecord(session, code);

    response.json(customerRecordResponseSchema.parse(record));
  });

  return router;
}
