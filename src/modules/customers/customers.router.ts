import { Router } from "express";
import type { Response } from "express";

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

// Only the id and the role reach the service; the e-mail is dropped.
function sessionOf(response: Response) {
  return customerSessionSchema.parse(response.locals.authenticatedUser);
}

export function createCustomersRouter(service: CustomersService): Router {
  const router = Router();
  const allowCustomerReaders = requireRole("SELLER", "MANAGER", "FINANCE");

  // `request.query` is parsed here because Express 5 does not let a
  // middleware assign it.
  router.get("/", allowCustomerReaders, async (request, response) => {
    const { search } = searchQuerySchema.parse(request.query);
    const result = await service.search(sessionOf(response), search);

    response.json(customerSearchResponseSchema.parse(result));
  });

  router.get("/:code", allowCustomerReaders, async (request, response) => {
    const { code } = customerCodeParamSchema.parse(request.params);
    const record = await service.getRecord(sessionOf(response), code);

    response.json(customerRecordResponseSchema.parse(record));
  });

  return router;
}
