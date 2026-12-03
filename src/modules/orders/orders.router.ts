import { Router } from "express";
import type { Response } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  createOrderBodySchema,
  listOrdersQuerySchema,
  orderDetailResponseSchema,
  orderIdParamSchema,
  orderListResponseSchema,
  orderResponseSchema,
  orderSessionSchema,
  replaceItemsBodySchema,
} from "./orders.schemas.js";
import type { createOrdersService } from "./orders.service.js";

type OrdersService = ReturnType<typeof createOrdersService>;

// Only the id and the role reach the service; the e-mail is dropped. The
// session was set by the server, so a mismatch is a server fault (500, logged
// with a fixed message), never a client validation error.
function sessionOf(response: Response) {
  const session = orderSessionSchema.safeParse(
    response.locals.authenticatedUser,
  );
  if (!session.success) {
    throw new Error("The session did not match the orders session schema.");
  }
  return session.data;
}

export function createOrdersRouter(service: OrdersService): Router {
  const router = Router();
  const sellersOnly = requireRole("SELLER");
  const readers = requireRole("SELLER", "MANAGER", "FINANCE");

  router.get("/", readers, async (request, response) => {
    const query = listOrdersQuerySchema.parse(request.query);
    const session = sessionOf(response);
    // The seller never chooses whose portfolio is read.
    if (session.role === "SELLER" && query.seller !== undefined) {
      throw new HttpProblem(
        400,
        "Bad Request",
        "A seller cannot filter by seller.",
      );
    }
    const list = await service.listOrders(session, query);

    sendValidated(response, orderListResponseSchema, list);
  });

  // The role check is a middleware, so it runs before the body is parsed:
  // another role gets 403 and never learns anything from a 400.
  router.post("/", sellersOnly, async (request, response) => {
    const { customerCode } = createOrderBodySchema.parse(request.body);
    const order = await service.createDraft(sessionOf(response), customerCode);

    response.status(201);
    sendValidated(response, orderResponseSchema, order);
  });

  router.get("/:id", readers, async (request, response) => {
    const { id } = orderIdParamSchema.parse(request.params);
    const order = await service.getOrder(sessionOf(response), id);

    sendValidated(response, orderDetailResponseSchema, order);
  });

  router.put("/:id/items", sellersOnly, async (request, response) => {
    const { id } = orderIdParamSchema.parse(request.params);
    const { items } = replaceItemsBodySchema.parse(request.body);
    const order = await service.replaceItems(sessionOf(response), id, items);

    sendValidated(response, orderResponseSchema, order);
  });

  return router;
}
