import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  approveOrderBodySchema,
  createOrderBodySchema,
  financeQueueResponseSchema,
  forwardOrderBodySchema,
  forwardOrderResponseSchema,
  listOrdersQuerySchema,
  orderDetailResponseSchema,
  orderIdParamSchema,
  orderListResponseSchema,
  orderPriceQuoteHeader,
  orderPricesChangedType,
  orderResponseSchema,
  orderSessionSchema,
  type OrderSentResult,
  orderSubmitBlockedType,
  orderSentResultSchema,
  rejectOrderBodySchema,
  rejectOrderResponseSchema,
  replaceItemsBodySchema,
  retryOrderBodySchema,
  returnToDraftBodySchema,
  returnToDraftResponseSchema,
  submitOrderBodySchema,
  submitOrderResultSchema,
  submitOrderSentSchema,
} from "./orders.schemas.js";
import { submitUnavailable } from "./orders-delivery.service.js";
import type { createOrdersService } from "./orders.service.js";

type Service = ReturnType<typeof createOrdersService>;
type Delivery = "submitOrder" | "retryOrder" | "approveOrder";
// The queue has its own router, below. The document import composes the
// draft steps in the application.
type OrdersService = Omit<
  Service,
  | Delivery
  | "listFinanceQueue"
  | "assertCanDraft"
  | "createLinkedDraft"
  | "fillImportedDraft"
> &
  Partial<Pick<Service, Delivery>>;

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

// A body, even an optional one, is never of another media type.
function assertJsonIfPresent(request: Request) {
  const carriesBody =
    Number(request.get("Content-Length") ?? 0) > 0 ||
    request.get("Transfer-Encoding") !== undefined;
  if (carriesBody && !request.is("application/json")) {
    throw new HttpProblem(
      415,
      "Unsupported Media Type",
      "The request body must use application/json.",
    );
  }
}

// The same 503 as a submission that cannot read the ERP in time.
const deliveryUnavailable = submitUnavailable;

function sendSent(
  response: Response,
  { erpOrderNumber, valuesChanged }: OrderSentResult,
) {
  sendValidated(response, submitOrderSentSchema, {
    status: "SENT",
    erpOrderNumber,
    valuesChanged,
  });
}

// Who decides on a credit-blocked order; there is no board role (RN-03).
const deciders = requireRole("FINANCE", "MANAGER");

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

  router.post("/:id/forward", sellersOnly, async (request, response) => {
    const { id } = orderIdParamSchema.parse(request.params);
    assertJsonIfPresent(request);
    const { justification } = forwardOrderBodySchema.parse(request.body);
    const result = await service.forwardOrder(
      id,
      sessionOf(response),
      justification,
    );

    sendValidated(response, forwardOrderResponseSchema, result);
  });

  router.post("/:id/reject", deciders, async (request, response) => {
    const { id } = orderIdParamSchema.parse(request.params);
    assertJsonIfPresent(request);
    const { reason } = rejectOrderBodySchema.parse(request.body);
    const result = await service.rejectOrder(id, sessionOf(response), reason);

    sendValidated(response, rejectOrderResponseSchema, result);
  });

  router.post(
    "/:id/submit",
    sellersOnly,
    submitLimiter,
    async (request, response) => {
      const { id } = orderIdParamSchema.parse(request.params);
      assertJsonIfPresent(request);
      const { confirmPrices, reviewConfirmed } = submitOrderBodySchema.parse(
        request.body === undefined ? {} : request.body,
      );
      const user = sessionOf(response);
      if (service.submitOrder === undefined) throw deliveryUnavailable();

      const priceQuote = request.get(orderPriceQuoteHeader);
      const result = submitOrderResultSchema.safeParse(
        await service.submitOrder(id, user, {
          ...(confirmPrices === undefined ? {} : { confirmPrices }),
          ...(reviewConfirmed === undefined ? {} : { reviewConfirmed }),
          ...(priceQuote === undefined ? {} : { priceQuote }),
        }),
      );
      if (!result.success) {
        throw new Error("An order submission result did not match its schema.");
      }

      switch (result.data.kind) {
        case "sent":
          sendSent(response, result.data);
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

  // The same limiter instance: a user has one budget for every route that
  // reads the ERP to send an order.
  router.post(
    "/:id/retry",
    sellersOnly,
    submitLimiter,
    async (request, response) => {
      const { id } = orderIdParamSchema.parse(request.params);
      assertJsonIfPresent(request);
      retryOrderBodySchema.parse(
        request.body === undefined ? {} : request.body,
      );
      const user = sessionOf(response);
      if (service.retryOrder === undefined) throw deliveryUnavailable();

      const result = orderSentResultSchema.safeParse(
        await service.retryOrder(id, user),
      );
      if (!result.success) {
        throw new Error("An order retry result did not match its schema.");
      }
      sendSent(response, result.data);
    },
  );

  router.post(
    "/:id/back-to-draft",
    sellersOnly,
    submitLimiter,
    async (request, response) => {
      const { id } = orderIdParamSchema.parse(request.params);
      assertJsonIfPresent(request);
      returnToDraftBodySchema.parse(
        request.body === undefined ? {} : request.body,
      );
      sendValidated(
        response,
        returnToDraftResponseSchema,
        await service.returnToDraft(id, sessionOf(response)),
      );
    },
  );
  router.post(
    "/:id/approve",
    deciders,
    submitLimiter,
    async (request, response) => {
      const { id } = orderIdParamSchema.parse(request.params);
      assertJsonIfPresent(request);
      const { authorizedBy } = approveOrderBodySchema.parse(
        request.body === undefined ? {} : request.body,
      );
      const user = sessionOf(response);
      if (service.approveOrder === undefined) throw deliveryUnavailable();

      const result = orderSentResultSchema.safeParse(
        await service.approveOrder(id, user, authorizedBy),
      );
      if (!result.success) {
        throw new Error("An order approval result did not match its schema.");
      }
      sendSent(response, result.data);
    },
  );

  return router;
}

/** The queue of the orders waiting for finance, mounted on its own path. */
export function createFinanceQueueRouter(
  service: Pick<Service, "listFinanceQueue">,
): Router {
  const router = Router();

  router.get("/", deciders, async (_request, response) => {
    sendValidated(
      response,
      financeQueueResponseSchema,
      await service.listFinanceQueue(),
    );
  });

  return router;
}
