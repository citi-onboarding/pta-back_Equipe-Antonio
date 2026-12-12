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
  parameters?: {
    name: string;
    in: string;
    required?: boolean;
    schema?: Record<string, unknown>;
  }[];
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
    list: paths?.["/api/v1/orders"]?.get,
    create: paths?.["/api/v1/orders"]?.post,
    read: paths?.["/api/v1/orders/{id}"]?.get,
    replace: paths?.["/api/v1/orders/{id}/items"]?.put,
    submit: paths?.["/api/v1/orders/{id}/submit"]?.post,
    backToDraft: paths?.["/api/v1/orders/{id}/back-to-draft"]?.post,
    retry: paths?.["/api/v1/orders/{id}/retry"]?.post,
    forward: paths?.["/api/v1/orders/{id}/forward"]?.post,
    approve: paths?.["/api/v1/orders/{id}/approve"]?.post,
    reject: paths?.["/api/v1/orders/{id}/reject"]?.post,
    queue: paths?.["/api/v1/finance-queue"]?.get,
    schemas: document.components?.schemas as Schemas | undefined,
  };
}

const statuses = (operation: Operation | undefined) =>
  Object.keys(operation?.responses ?? {}).sort();

interface JsonSchema {
  $ref?: string;
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  minimum?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
}

const component = (schemas: Schemas | undefined, name: string) =>
  schemas?.[name] as JsonSchema | undefined;

const keys = (schema: JsonSchema | undefined) =>
  Object.keys(schema?.properties ?? {}).sort();

const responseRef = (operation: Operation | undefined) =>
  operation?.responses["200"]?.content?.["application/json"]?.schema?.$ref;

// OpenAPI 3.1 says nullable with the "null" type, directly or in a union.
const allowsNull = (schema: JsonSchema | undefined) =>
  JSON.stringify(schema ?? {}).includes('"null"');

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
      "500",
    ]);
    expect(statuses(read)).toEqual(["200", "400", "401", "403", "404", "500"]);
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
      "500",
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

  it("documents the order list behind the session scheme with its statuses", () => {
    const { list } = generate();

    expect(list?.security).toEqual([{ sessionScheme: [] }]);
    expect(statuses(list)).toEqual(["200", "400", "401", "403", "500"]);
  });

  it("documents the four optional query parameters of the list and their limits", () => {
    const { list } = generate();

    const parameters = Object.fromEntries(
      (list?.parameters ?? []).map((parameter) => [parameter.name, parameter]),
    );
    expect(Object.keys(parameters).sort()).toEqual([
      "customer",
      "page",
      "seller",
      "status",
    ]);
    for (const parameter of Object.values(parameters)) {
      expect(parameter.in).toBe("query");
      expect(parameter.required ?? false).toBe(false);
    }
    expect(parameters.customer?.schema).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 64,
    });
    expect(parameters.seller?.schema).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 100,
    });
    expect(parameters.status?.schema).toMatchObject({
      $ref: "#/components/schemas/OrderStatus",
    });
    expect(parameters.page?.schema).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 100_000,
      default: 1,
    });
  });

  it("documents the body of the order list", () => {
    const { list, schemas } = generate();

    expect(responseRef(list)).toBe("#/components/schemas/OrderList");
    const body = component(schemas, "OrderList");
    expect(keys(body)).toEqual(["orders", "page", "totalPages"]);
    expect(body?.properties?.page?.minimum).toBe(1);
    expect(body?.properties?.totalPages?.minimum).toBe(0);

    const order = body?.properties?.orders?.items;
    const fields = [
      "createdAt",
      "customer",
      "erpOrderNumber",
      "id",
      "seller",
      "status",
      "totalCents",
    ];
    expect(keys(order)).toEqual(fields);
    expect([...(order?.required ?? [])].sort()).toEqual(fields);
    expect(keys(order?.properties?.customer)).toEqual(["code", "companyName"]);
    expect(order?.properties?.createdAt?.format).toBe("date-time");
    expect(allowsNull(order?.properties?.erpOrderNumber)).toBe(true);
  });

  it("documents the order detail with the history and a nullable credit", () => {
    const { read, schemas } = generate();

    expect(responseRef(read)).toBe("#/components/schemas/OrderDetail");
    const detail = component(schemas, "OrderDetail");
    expect(keys(detail)).toEqual([
      "canReturnToDraft",
      "credit",
      "customer",
      "erpOrderNumber",
      "history",
      "id",
      "isOwner",
      "items",
      "status",
      "submissionEnabled",
      "totalCents",
    ]);
    // 8.2: the screen shows "Enviado ao ERP" with the number after a reload.
    expect(detail?.required).toContain("erpOrderNumber");
    expect(allowsNull(detail?.properties?.erpOrderNumber)).toBe(true);
    expect(detail?.required).toContain("credit");
    expect(detail?.required).toContain("history");
    expect(allowsNull(detail?.properties?.credit)).toBe(true);
    expect(detail?.required).toContain("canReturnToDraft");
    expect(detail?.properties?.canReturnToDraft?.type).toBe("boolean");
    expect(detail?.properties?.credit?.properties?.source?.enum).toEqual([
      "erp",
      "synced",
    ]);

    const entry = detail?.properties?.history?.items;
    expect(keys(entry)).toEqual([
      "changedAt",
      "changedBy",
      "fromStatus",
      "note",
      "toStatus",
    ]);
    expect(entry?.properties?.changedAt?.format).toBe("date-time");
    expect(allowsNull(entry?.properties?.fromStatus)).toBe(true);
    expect(allowsNull(entry?.properties?.note)).toBe(true);
    // Who made the change: a name and a role, never an e-mail.
    const changedBy = entry?.properties?.changedBy;
    expect(keys(changedBy)).toEqual(["name", "role"]);
    expect(allowsNull(changedBy?.properties?.name)).toBe(true);
    expect(changedBy?.properties?.role?.enum).toEqual([
      "SELLER",
      "MANAGER",
      "FINANCE",
      "ADMIN",
    ]);
  });

  it("documents isOwner as a required boolean of the detail only", () => {
    const { schemas } = generate();

    const detail = component(schemas, "OrderDetail");
    expect(detail?.properties?.isOwner?.type).toBe("boolean");
    expect(detail?.required).toContain("isOwner");
    expect(keys(component(schemas, "Order"))).not.toContain("isOwner");
    expect(
      keys(component(schemas, "OrderList")?.properties?.orders?.items),
    ).not.toContain("isOwner");
  });

  it("documents submissionEnabled as a required boolean of the detail only", () => {
    const { schemas } = generate();

    const detail = component(schemas, "OrderDetail");
    expect(detail?.properties?.submissionEnabled?.type).toBe("boolean");
    expect(detail?.required).toContain("submissionEnabled");
    expect(keys(component(schemas, "Order"))).not.toContain(
      "submissionEnabled",
    );
    expect(
      keys(component(schemas, "OrderList")?.properties?.orders?.items),
    ).not.toContain("submissionEnabled");
  });

  it("keeps the body of creating and replacing without history and with a credit", () => {
    const { create, replace, schemas } = generate();

    for (const [operation, status] of [
      [create, "201"],
      [replace, "200"],
    ] as const) {
      expect(
        operation?.responses[status]?.content?.["application/json"]?.schema
          ?.$ref,
      ).toBe("#/components/schemas/Order");
    }
    const order = component(schemas, "Order");
    expect(keys(order)).not.toContain("history");
    expect(order?.required).toContain("credit");
    expect(allowsNull(order?.properties?.credit)).toBe(false);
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
      reviewConfirmed: expect.objectContaining({ type: "boolean" }),
    });
  });

  it("publishes the SENT answer and distinguishes submittal conflicts and the response quote", () => {
    const { submit, schemas } = generate();

    expect(statuses(submit)).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
      "422",
      // 27.9 (D34): the per-user submission limit.
      "429",
      "500",
      "503",
    ]);
    expect(
      submit?.responses["200"]?.content?.["application/json"]?.schema,
    ).toEqual({ $ref: "#/components/schemas/SubmitOrderSent" });
    expect(JSON.stringify(schemas?.SubmitOrderSent?.properties)).toContain(
      "erpOrderNumber",
    );
    // D67: whether the ERP applied other prices than the confirmed ones.
    const sentBody = component(schemas, "SubmitOrderSent");
    expect(keys(sentBody)).toEqual([
      "erpOrderNumber",
      "status",
      "valuesChanged",
    ]);
    expect(sentBody?.required).toContain("valuesChanged");
    expect(sentBody?.properties?.valuesChanged?.type).toBe("boolean");
    expect(schemas?.SubmitOrderAccepted).toBeUndefined();
    expect(
      JSON.stringify(
        submit?.responses["422"]?.content?.["application/problem+json"],
      ),
    ).toMatch(/Refused/);
    expect(
      JSON.stringify(
        submit?.responses["422"]?.content?.["application/problem+json"],
      ),
    ).toMatch(/OrderReviewRequiredProblem/);
    const conflict = submit?.responses["409"];
    expect(conflict?.headers).toHaveProperty("Order-Price-Quote");
    const problem = conflict?.content?.["application/problem+json"]?.schema;
    // 27.8 (D48): the members exclude each other, so the union is a oneOf;
    // the CUSTOMER_NOT_FOUND block is its own member, with a null credit.
    expect(problem?.anyOf).toBeUndefined();
    const variants = problem?.oneOf?.map((variant) =>
      variant.$ref === undefined
        ? variant
        : schemas?.[variant.$ref.replace("#/components/schemas/", "")],
    );
    expect(variants).toHaveLength(7);
    const variantFor = (type: string) =>
      variants?.find((variant) => JSON.stringify(variant)?.includes(type));
    // IA-04: the PDF review that is missing or out of date.
    expect(variantFor("/import-review-required")).toMatchObject({
      required: expect.arrayContaining(["reason"]),
    });
    expect(variantFor("/order-submit-blocked")).toMatchObject({
      required: expect.arrayContaining(["reasons", "credit"]),
    });
    const notFound = component(schemas, "OrderSubmitCustomerNotFoundProblem");
    expect(notFound?.required).toEqual(
      expect.arrayContaining(["reasons", "credit"]),
    );
    expect(notFound?.properties?.reasons?.items?.enum).toEqual([
      "CUSTOMER_NOT_FOUND",
    ]);
    expect(allowsNull(notFound?.properties?.credit)).toBe(true);
    expect(
      JSON.stringify(
        component(schemas, "OrderSubmitBlockedProblem")?.properties?.reasons,
      ),
    ).not.toContain("CUSTOMER_NOT_FOUND");
    expect(variantFor("/order-prices-changed")).toMatchObject({
      required: expect.arrayContaining(["items", "newTotalCents"]),
    });
    expect(variantFor("/order-not-draft")).toBeDefined();
    expect(variantFor("/order-being-sent")).toBeDefined();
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

describe("registerOrdersOpenApi order retry", () => {
  it("publishes the retry route without a body field", () => {
    const { retry, schemas } = generate();

    expect(retry?.security).toEqual([{ sessionScheme: [] }]);
    expect(statuses(retry)).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
      "422",
      "429",
      "500",
      "503",
    ]);
    expect(
      retry?.responses["200"]?.content?.["application/json"]?.schema,
    ).toEqual({ $ref: "#/components/schemas/SubmitOrderSent" });
    const conflict = JSON.stringify({
      response: retry?.responses["409"],
      schemas,
    });
    expect(conflict).toContain("/order-being-sent");
    expect(conflict).toContain("/order-not-retryable");
    expect(conflict).toContain("/order-refused-by-erp");
    // 35.3: the wait after a failure of less than 30 seconds.
    expect(retry?.responses["409"]?.headers).toHaveProperty("Retry-After");
    expect(retry?.requestBody?.required).not.toBe(true);
  });

  // D68: the customer is checked again, and a refusal names the reasons.
  it("documents the retry refused for the customer", () => {
    const { retry, schemas } = generate();

    const members = retry?.responses["409"]?.content?.[
      "application/problem+json"
    ]?.schema?.oneOf?.map((member) => member.$ref);
    expect(members).toContain(
      "#/components/schemas/OrderRetryCustomerNotEligibleProblem",
    );
    const refused = component(schemas, "OrderRetryCustomerNotEligibleProblem");
    expect(refused?.required).toEqual(
      expect.arrayContaining(["type", "reasons"]),
    );
    expect(JSON.stringify(refused?.properties?.type)).toContain(
      "/customer-not-eligible",
    );
    expect(refused?.properties?.reasons?.items?.enum).toEqual([
      "OVERDUE_RECEIVABLES",
      "CUSTOMER_BLOCKED",
      "CUSTOMER_INACTIVE",
      "CUSTOMER_NOT_FOUND",
    ]);
  });
});

describe("registerOrdersOpenApi financial approval", () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const bodySchema = (operation: Operation | undefined) =>
    operation?.requestBody?.content["application/json"]?.schema;

  // The response schema and every component it names, as one text.
  function described(
    operation: Operation | undefined,
    status: string,
    schemas: Schemas | undefined,
  ) {
    const response = JSON.stringify(
      operation?.responses[status]?.content ?? {},
    );
    const documents = [response];
    const visited = new Set<string>();
    for (const document of documents) {
      for (const [, name] of document.matchAll(
        /#\/components\/schemas\/(\w+)/g,
      )) {
        if (name === undefined || visited.has(name)) continue;
        visited.add(name);
        documents.push(JSON.stringify(schemas?.[name] ?? {}));
      }
    }
    return documents.join("");
  }

  it.each([
    {
      route: "forward",
      codes: ["200", "400", "401", "403", "404", "409", "413", "415", "500"],
      request: "ForwardOrderRequest",
      answer: "OrderAwaitingFinance",
      conflicts: ["/order-not-forwardable"],
    },
    {
      route: "reject",
      codes: ["200", "400", "401", "403", "404", "409", "413", "415", "500"],
      request: "RejectOrderRequest",
      answer: "OrderRejected",
      conflicts: ["/order-not-awaiting-finance"],
    },
    {
      route: "approve",
      codes: [
        "200",
        "400",
        "401",
        "403",
        "404",
        "409",
        "413",
        "415",
        "422",
        "429",
        "500",
        "503",
      ],
      request: "ApproveOrderRequest",
      answer: "SubmitOrderSent",
      conflicts: [
        "/order-not-awaiting-finance",
        "/order-being-sent",
        "/customer-not-eligible",
        "/order-over-approval-ceiling",
        "CUSTOMER_TRANSFERRED",
      ],
    },
  ] as const)(
    "publishes the $route route",
    ({ route, codes, request, answer, conflicts }) => {
      const document = generate();
      const operation = document[route];

      expect(operation?.security).toEqual([{ sessionScheme: [] }]);
      expect(statuses(operation)).toEqual(codes);
      expect(bodySchema(operation)).toEqual(ref(request));
      expect(responseRef(operation)).toBe(ref(answer).$ref);
      const conflict = described(operation, "409", document.schemas);
      for (const fragment of conflicts) expect(conflict).toContain(fragment);
    },
  );

  it("publishes the back-to-draft route and every return conflict", () => {
    const { backToDraft, schemas } = generate();

    expect(backToDraft?.security).toEqual([{ sessionScheme: [] }]);
    expect(statuses(backToDraft)).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "415",
      "429",
      "503",
    ]);
    expect(backToDraft?.requestBody?.required).not.toBe(true);
    expect(bodySchema(backToDraft)).toEqual(ref("ReturnToDraftRequest"));
    expect(keys(component(schemas, "ReturnToDraftRequest"))).toEqual([]);
    expect(responseRef(backToDraft)).toBe(ref("ReturnToDraft").$ref);
    expect(keys(component(schemas, "ReturnToDraft"))).toEqual(["status"]);

    const conflict = described(backToDraft, "409", schemas);
    for (const type of [
      "/order-being-sent",
      "/order-not-returnable",
      "/order-in-erp",
      "/order-erp-presence-unknown",
    ]) {
      expect(conflict).toContain(type);
    }
  });
  it("requires the forward and reject bodies, and not the approval body", () => {
    const { forward, reject, approve, schemas } = generate();

    expect(forward?.requestBody?.required).toBe(true);
    expect(reject?.requestBody?.required).toBe(true);
    expect(approve?.requestBody?.required).not.toBe(true);
    expect(component(schemas, "ForwardOrderRequest")?.required).toEqual([
      "justification",
    ]);
    expect(component(schemas, "RejectOrderRequest")?.required).toEqual([
      "reason",
    ]);
    expect(component(schemas, "ApproveOrderRequest")?.required ?? []).toEqual(
      [],
    );
  });

  it("describes the ERP refusal and the failed send of an approval", () => {
    const { approve, schemas } = generate();

    expect(described(approve, "422", schemas)).toContain(
      "/order-refused-by-erp",
    );
    expect(approve?.responses["503"]).toMatchObject({
      description: expect.stringContaining("order-send-failed") as string,
    });
  });

  it("publishes the finance queue with the credit limit and ceiling figures", () => {
    const { queue, schemas } = generate();

    expect(queue?.security).toEqual([{ sessionScheme: [] }]);
    expect(statuses(queue)).toEqual(["200", "401", "403", "500"]);
    expect(responseRef(queue)).toBe(ref("FinanceQueue").$ref);
    expect(keys(component(schemas, "FinanceQueueItem"))).toEqual([
      "availableCents",
      "creditLimitCents",
      "customer",
      "exceedsBasisPoints",
      "exceedsCents",
      "forwardedAt",
      "id",
      "justification",
      "seller",
      "totalCents",
      "withinApprovalCeiling",
    ]);
  });

  it.each(["submit", "retry", "approve"] as const)(
    "says the limit of the %s route counts approvals",
    (route) => {
      expect(generate()[route]?.responses["429"]).toMatchObject({
        description: expect.stringContaining("approvals") as string,
      });
    },
  );
});
