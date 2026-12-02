import { Router } from "express";

import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  productSearchResponseSchema,
  searchQuerySchema,
} from "./products.schemas.js";
import type { createProductsService } from "./products.service.js";

type ProductsService = ReturnType<typeof createProductsService>;

export function createProductsRouter(service: ProductsService): Router {
  const router = Router();

  // `request.query` is parsed here because Express 5 does not let a
  // middleware assign it.
  router.get(
    "/",
    requireRole("SELLER", "MANAGER", "FINANCE"),
    async (request, response) => {
      const { search } = searchQuerySchema.parse(request.query);
      const result = await service.search(search);

      sendValidated(response, productSearchResponseSchema, result);
    },
  );

  return router;
}
