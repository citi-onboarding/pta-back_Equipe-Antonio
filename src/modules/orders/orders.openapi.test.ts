import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerOrdersOpenApi } from "./orders.openapi.js";

interface ResponseSchema {
  $ref?: string;
  anyOf?: ResponseSchema[];
  oneOf?: ResponseSchema[];
}

interface Operation {
  security?: unknown;
  parameters?: unknown[];
  responses: Record<
    string,
    {
      content?: Record<string, { schema?: ResponseSchema }>;
      headers?: Record<string, unknown>;
    }
  >;
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema?: unknown }>;
  };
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
    submit: paths?.["/api/v1/orders/{id}/submit"]?.post,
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

describe("registerOrdersOpenApi order submission", () => {
  it("publishes session security, UUID and quote parameters, and an optional strict body", () => {
    const { submit, schemas } = generate();

    expect(submit?.security).toEqual([{ sessionScheme: [] }]);
    expect(submit?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "id",
          in: "path",
          required: true,
          schema: expect.objectContaining({ format: "uuid" }),
        }),
        expect.objectContaining({
          name: "Order-Price-Quote",
          in: "header",
          schema: expect.objectContaining({ type: "string" }),
        }),
      ]),
    );
    expect(submit?.requestBody?.required).not.toBe(true);
    expect(submit?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/SubmitOrderRequest",
    });
    expect(schemas?.SubmitOrderRequest?.additionalProperties).toBe(false);
    expect(schemas?.SubmitOrderRequest?.required ?? []).toEqual([]);
    expect(schemas?.SubmitOrderRequest?.properties).toEqual({
      confirmPrices: expect.objectContaining({ type: "boolean" }),
    });
  });

  it("publishes 202 and distinguishes submittal conflicts and the response quote", () => {
    const { submit, schemas } = generate();

    expect(statuses(submit)).toEqual([
      "202",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
      "422",
      "500",
      "503",
    ]);
    expect(
      submit?.responses["202"]?.content?.["application/json"]?.schema,
    ).toEqual({
      $ref: "#/components/schemas/SubmitOrderAccepted",
    });
    expect(JSON.stringify(schemas?.SubmitOrderAccepted?.properties)).toContain(
      "SENDING",
    );
    const conflict = submit?.responses["409"];
    expect(conflict?.headers).toHaveProperty("Order-Price-Quote");
    const problem = conflict?.content?.["application/problem+json"]?.schema;
    const variants = (problem?.oneOf ?? problem?.anyOf)?.map((variant) =>
      variant.$ref === undefined
        ? variant
        : schemas?.[variant.$ref.replace("#/components/schemas/", "")],
    );
    expect(variants).toHaveLength(4);
    const variantFor = (type: string) =>
      variants?.find((variant) => JSON.stringify(variant)?.includes(type));
    expect(variantFor("/order-submit-blocked")).toMatchObject({
      required: expect.arrayContaining(["reasons", "credit"]),
    });
    expect(variantFor("/order-prices-changed")).toMatchObject({
      required: expect.arrayContaining(["items", "newTotalCents"]),
    });
    expect(variantFor("/order-not-draft")).toBeDefined();
    expect(variantFor("/order-submission-stale")).toBeDefined();
  });

  it("documents validation and parser 400 responses and the oversized or unsupported body responses", () => {
    const { submit, schemas } = generate();
    const body =
      submit?.responses["400"]?.content?.["application/problem+json"]?.schema;
    const variants = (body?.oneOf ?? body?.anyOf)?.map((variant) =>
      variant.$ref === undefined
        ? variant
        : schemas?.[variant.$ref.replace("#/components/schemas/", "")],
    );
    expect(variants).toHaveLength(2);
    const requiresErrors = variants?.map((variant) => {
      const required: unknown =
        variant && "required" in variant ? variant.required : undefined;
      return Array.isArray(required) && required.includes("errors");
    });
    expect(requiresErrors).toEqual(expect.arrayContaining([true, false]));
    for (const status of ["413", "415"]) {
      expect(
        submit?.responses[status]?.content?.["application/problem+json"]
          ?.schema,
      ).toBeDefined();
    }
  });
});
