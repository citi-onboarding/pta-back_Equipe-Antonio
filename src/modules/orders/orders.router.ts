import { Router } from "express";
import type { RequestHandler, Response } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  createOrderBodySchema,
  listOrdersQuerySchema,
  orderDetailResponseSchema,
  orderIdParamSchema,
  orderListResponseSchema,
  orderPriceQuoteHeader,
  orderPricesChangedType,
  orderResponseSchema,
  orderSessionSchema,
  orderSubmitBlockedType,
  replaceItemsBodySchema,
  submitOrderAcceptedSchema,
  submitOrderBodySchema,
  submitOrderResultSchema,
} from "./orders.schemas.js";
import type { createOrdersService } from "./orders.service.js";

type Service = ReturnType<typeof createOrdersService>;
type OrdersService = Omit<Service, "submitOrder"> &
  Partial<Pick<Service, "submitOrder">>;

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

export interface OrdersRouterOptions {
  /** Per-user submission limit (D34), mounted after the role check. */
  submitLimiter?: RequestHandler;
}

const noLimit: RequestHandler = (_request, _response, next) => {
  next();
};

export function createOrdersRouter(
  service: OrdersService,
  { submitLimiter = noLimit }: OrdersRouterOptions = {},
): Router {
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

  router.post(
    "/:id/submit",
    sellersOnly,
    submitLimiter,
    async (request, response) => {
      const { id } = orderIdParamSchema.parse(request.params);
      const carriesBody =
        Number(request.get("Content-Length") ?? 0) > 0 ||
        request.get("Transfer-Encoding") !== undefined;
      if (carriesBody && !request.is("application/json")) {
        throw new HttpProblem(
          415,
          "Unsupported Media Type",
          "The order submission body must use application/json.",
        );
      }
      const { confirmPrices } = submitOrderBodySchema.parse(
        request.body === undefined ? {} : request.body,
      );
      const user = sessionOf(response);
      if (service.submitOrder === undefined) {
        throw new HttpProblem(
          503,
          "Service Unavailable",
          "Order submission is temporarily unavailable.",
        );
      }

      const priceQuote = request.get(orderPriceQuoteHeader);
      const result = submitOrderResultSchema.safeParse(
        await service.submitOrder(id, user, {
          ...(confirmPrices === undefined ? {} : { confirmPrices }),
          ...(priceQuote === undefined ? {} : { priceQuote }),
        }),
      );
      if (!result.success) {
        throw new Error("An order submission result did not match its schema.");
      }

      switch (result.data.kind) {
        case "accepted":
          response.status(202);
          sendValidated(response, submitOrderAcceptedSchema, {
            status: "SENDING",
          });
          return;
        case "blocked": {
          const { reasons, credit } = result.data;
          throw new HttpProblem(
            409,
            "Order Blocked",
            "The order cannot be submitted.",
            orderSubmitBlockedType,
            { reasons, credit },
          );
        }
        case "prices_changed": {
          const { items, newTotalCents, quote } = result.data;
          response.set(orderPriceQuoteHeader, quote);
          throw new HttpProblem(
            409,
            "Order Prices Changed",
            "Confirm the current price quote to submit the order.",
            orderPricesChangedType,
            { items, newTotalCents },
          );
        }
      }
    },
  );

  return router;
}
