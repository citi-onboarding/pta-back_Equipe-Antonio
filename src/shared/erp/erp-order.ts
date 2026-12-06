import { z } from "zod";

import { int4 } from "./erp-int4.js";
import type { ErpFailureKind, ErpOrderRefusal } from "./erp-request-error.js";

export const orderSchema = z.object({
  numero: int4.positive(),
  cliente: z.string(),
  itens: z.array(
    z.object({
      produto: z.string(),
      quantidade: int4,
      precoUnitarioCentavos: int4.nonnegative(),
    }),
  ),
  valorTotalCentavos: int4.nonnegative(),
  referenciaPortal: z.string(),
});

export type ErpOrder = z.output<typeof orderSchema>;

/**
 * The answer of a creation. `criadoEm` is read only to tell an order created
 * before the search anchor (35.1); its format is checked where it is used,
 * with `orderCreatedAtSchema`, so an answer without it is still the proof.
 */
export const createdOrderSchema = orderSchema.extend({
  criadoEm: z.unknown().optional(),
});

export type ErpCreatedOrder = z.output<typeof createdOrderSchema>;

// Free-text status: a state the ERP adds must not blind the reconciliation.
// Orders created outside the portal have no reference.
export const listedOrderSchema = orderSchema.extend({
  status: z.string(),
  referenciaPortal: z.string().nullish(),
});

/**
 * 8.7: a listing row is first read only for its number and reference, so an
 * order of others without the reference, the items or the totals cannot fail
 * the search; only a row with the searched reference must be complete. A
 * search that reads from the end (35.1) also reads `criadoEm`, with
 * `orderCreatedAtSchema`, on the rows it uses to decide where to stop; a row
 * without it only sends that search back to every page.
 */
export const listingRowSchema = z.looseObject({
  numero: int4.positive(),
  referenciaPortal: z.string().nullish(),
});

/** Creation time of a listed order, with an offset: `2026-12-04T00:00:00Z`. */
export const orderCreatedAtSchema = z.iso.datetime({ offset: true });

export type ErpListedOrder = z.output<typeof listedOrderSchema>;

export interface ErpOrderRequest {
  idempotencyKey: string;
  customerCode: string;
  items: { productCode: string; quantity: number }[];
  portalReference: string;
}

/** The creation body: no price, and nothing beyond the Swagger fields. */
export function orderRequestBody(request: ErpOrderRequest) {
  return {
    cliente: request.customerCode,
    itens: request.items.map((item) => ({
      produto: item.productCode,
      quantidade: item.quantity,
    })),
    referenciaPortal: request.portalReference,
  };
}

// Any other answer leaves the creation uncertain, including 503: the ERP was
// seen creating the order and still answering it.
export const orderFailureKinds: Partial<Record<number, ErpFailureKind>> = {
  400: "invalid_request",
  401: "rejected_credentials",
  409: "key_conflict",
  422: "invalid_request",
  429: "rate_limited",
};

/** The answer must describe the order that was sent, line by line. */
export function matchesRequest(
  order: ErpOrder | ErpListedOrder,
  request: ErpOrderRequest,
): boolean {
  const sent = new Map(
    request.items.map((item) => [item.productCode, item.quantity]),
  );
  return (
    order.cliente === request.customerCode &&
    order.referenciaPortal === request.portalReference &&
    order.itens.length === sent.size &&
    new Set(order.itens.map((item) => item.produto)).size === sent.size &&
    order.itens.every((item) => sent.get(item.produto) === item.quantidade)
  );
}

const refusalBodySchema = z.object({
  detail: z.string().optional(),
  erros: z
    .array(
      z.object({
        campo: z.string().optional(),
        mensagem: z.string().optional(),
      }),
    )
    .optional(),
});

// No ERP text leaves this function: only identifiers that were in the request.
export function refusalOf(
  body: unknown,
  request: ErpOrderRequest,
): ErpOrderRefusal {
  const parsed = refusalBodySchema.safeParse(body);
  const { detail, erros = [] } = parsed.success ? parsed.data : {};
  const words = new Set(
    [detail, ...erros.map((error) => error.mensagem)].flatMap(
      (text) => text?.split(/[^A-Za-z0-9]+/) ?? [],
    ),
  );
  const fields = erros.map((error) => error.campo ?? "");
  const pointed = new Set(
    fields.flatMap((field) => {
      const index = /^itens\.(\d+)(?:\.|$)/.exec(field)?.[1];
      return index === undefined
        ? []
        : (request.items[Number(index)]?.productCode ?? []);
    }),
  );
  return {
    productCodes: request.items
      .map((item) => item.productCode)
      .filter((code) => pointed.has(code) || words.has(code))
      .sort(),
    customer: fields.includes("cliente") || words.has(request.customerCode),
  };
}
