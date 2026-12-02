import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerOrdersOpenApi } from "./orders.openapi.js";

interface Operation {
  security?: unknown;
  responses: Record<
    string,
    { content?: Record<string, { schema?: { $ref?: string } }> }
  >;
  requestBody?: { content: Record<string, { schema?: unknown }> };
}

type Schemas = Record<string, Record<string, unknown> | undefined>;

function generate() {
  const registry = new OpenAPIRegistry();
  registerOrdersOpenApi(registry, "sessionScheme");
  const document = createOpenApiDocument(registry);
  const paths = document.paths as
    Record<string, Record<string, Operation> | undefined> | undefined;
  return {
    create: paths?.["/api/v1/orders"]?.post,
    read: paths?.["/api/v1/orders/{id}"]?.get,
    replace: paths?.["/api/v1/orders/{id}/items"]?.put,
    schemas: document.components?.schemas as Schemas | undefined,
  };
}

const statuses = (operation: Operation | undefined) =>
  Object.keys(operation?.responses ?? {}).sort();

describe("registerOrdersOpenApi", () => {
  it("documents the three routes behind the session scheme", () => {
    const { create, read, replace } = generate();

    for (const operation of [create, read, replace]) {
      expect(operation?.security).toEqual([{ sessionScheme: [] }]);
    }
  });

  it("documents the statuses of each route", () => {
    const { create, read, replace } = generate();

    // The routes with a JSON body also document 413 and 415 (an unreadable
    // body, ADR-0014); reading takes no body and documents neither.
    expect(statuses(create)).toEqual([
      "201",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
    ]);
    expect(statuses(read)).toEqual(["200", "400", "401", "403", "404"]);
    expect(statuses(replace)).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
      "422",
    ]);
  });

  it("documents the 409 of the creation with the reasons", () => {
    const { schemas } = generate();

    const reasons = JSON.stringify(schemas?.CustomerNotEligibleProblem);
    expect(reasons).toContain("reasons");
    for (const reason of [
      "OVERDUE_RECEIVABLES",
      "CUSTOMER_BLOCKED",
      "CUSTOMER_INACTIVE",
    ]) {
      expect(reasons).toContain(reason);
    }
  });

  it("documents the eight order statuses", () => {
    const { schemas } = generate();

    expect(schemas?.OrderStatus?.enum).toEqual([
      "DRAFT",
      "SENDING",
      "SENT",
      "SEND_ERROR",
      "CREDIT_BLOCKED",
      "AWAITING_FINANCE",
      "APPROVED",
      "REJECTED",
    ]);
  });

  it("documents request bodies that take no price, subtotal, total or discount", () => {
    const { schemas } = generate();

    const replaceRequest = schemas?.ReplaceOrderItemsRequest;
    const createRequest = schemas?.CreateOrderRequest;
    expect(replaceRequest?.additionalProperties).toBe(false);
    expect(createRequest?.additionalProperties).toBe(false);
    const text = JSON.stringify([replaceRequest, createRequest]).toLowerCase();
    for (const forbidden of ["price", "subtotal", "total", "discount"]) {
      expect(text).not.toContain(forbidden);
    }
    expect(text).toContain("productcode");
    expect(text).toContain("quantity");
  });

  it("documents a 409 of the replacement that does not require the reasons", () => {
    const { replace, create, schemas } = generate();

    const ref = (operation: Operation | undefined) =>
      operation?.responses["409"]?.content?.["application/problem+json"]?.schema
        ?.$ref;
    // Creating always fails with reasons; replacing can also fail because the
    // order is not a DRAFT, which carries no reasons.
    expect(ref(create)).toBe("#/components/schemas/CustomerNotEligibleProblem");
    expect(ref(replace)).toBe("#/components/schemas/OrderConflictProblem");
    const conflict = schemas?.OrderConflictProblem;
    expect(conflict?.required).not.toContain("reasons");
    expect(JSON.stringify(conflict?.properties)).toContain("reasons");
  });

  it("documents the 422 of the replacement with the refused product codes", () => {
    const { replace, schemas } = generate();

    const ref =
      replace?.responses["422"]?.content?.["application/problem+json"]?.schema
        ?.$ref;
    expect(ref).toBe("#/components/schemas/OrderRuleProblem");
    const rule = schemas?.OrderRuleProblem;
    expect(JSON.stringify(rule?.properties)).toContain("productCodes");
    expect(rule?.required).not.toContain("productCodes");
  });
});
