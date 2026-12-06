import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerCustomersOpenApi } from "./customers.openapi.js";

interface Operation {
  security?: unknown;
  parameters?: {
    name: string;
    in: string;
    required?: boolean;
    schema?: Record<string, unknown>;
  }[];
  responses: Record<string, { content?: Record<string, { schema?: unknown }> }>;
}

function generate() {
  const registry = new OpenAPIRegistry();
  registerCustomersOpenApi(registry, "sessionScheme");
  const document = createOpenApiDocument(registry);
  const paths = document.paths as
    Record<string, { get?: Operation } | undefined> | undefined;
  return {
    search: paths?.["/api/v1/customers"]?.get,
    record: paths?.["/api/v1/customers/{code}"]?.get,
    schemas: document.components?.schemas as
      Record<string, Record<string, unknown> | undefined> | undefined,
  };
}

describe("registerCustomersOpenApi", () => {
  it("documents the search and the record as GET routes behind the session scheme", () => {
    const { search, record } = generate();

    expect(search).toBeDefined();
    expect(record).toBeDefined();
    expect(search?.security).toEqual([{ sessionScheme: [] }]);
    expect(record?.security).toEqual([{ sessionScheme: [] }]);
  });

  it("documents the search text as a required query parameter of 2 to 100 characters", () => {
    const { search } = generate();

    expect(search?.parameters).toHaveLength(1);
    expect(search?.parameters?.[0]).toMatchObject({
      name: "search",
      in: "query",
      required: true,
      schema: expect.objectContaining({
        type: "string",
        minLength: 2,
        maxLength: 100,
      }),
    });
  });

  it("documents the customer code as a required path parameter of 1 to 64 characters", () => {
    const { record } = generate();

    expect(record?.parameters).toHaveLength(1);
    expect(record?.parameters?.[0]).toMatchObject({
      name: "code",
      in: "path",
      required: true,
      schema: expect.objectContaining({
        type: "string",
        minLength: 1,
        maxLength: 64,
      }),
    });
  });

  it("answers 200, 400, 401 and 403 on the search and also 404 only on the record", () => {
    const { search, record } = generate();

    expect(Object.keys(search?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
    expect(Object.keys(record?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "500",
    ]);
  });

  it("returns the documented result schemas as JSON and the errors as problem+json", () => {
    const { search, record } = generate();

    expect(search?.responses["200"]?.content?.["application/json"]).toEqual({
      schema: { $ref: "#/components/schemas/CustomerSearchResult" },
    });
    expect(record?.responses["200"]?.content?.["application/json"]).toEqual({
      schema: { $ref: "#/components/schemas/CustomerRecord" },
    });
    for (const operation of [search, record]) {
      for (const status of ["400", "401", "403", "404"]) {
        const response = operation?.responses[status];
        if (response === undefined) continue;
        expect(Object.keys(response.content ?? {})).toEqual([
          "application/problem+json",
        ]);
      }
    }
  });

  it("documents the complete record, titles and nullable credit contract", () => {
    const { schemas } = generate();
    const properties = schemas?.CustomerRecord?.properties as
      Record<string, unknown> | undefined;
    expect(Object.keys(properties ?? {}).sort()).toEqual([
      "access",
      "asOf",
      "availableCents",
      "city",
      "cnpj",
      "code",
      "companyName",
      "creditLimitCents",
      "newOrder",
      "openCents",
      "overdueCents",
      "overdueReceivables",
      "segment",
      "seller",
      "state",
      "status",
      "titles",
    ]);
    expect(properties?.access).toMatchObject({
      enum: ["FULL", "FORMER_SELLER"],
    });
    expect(properties?.titles).toMatchObject({ type: "array" });
    for (const field of [
      "creditLimitCents",
      "openCents",
      "overdueCents",
      "availableCents",
      "overdueReceivables",
      "newOrder",
    ]) {
      expect(JSON.stringify(properties?.[field])).toMatch(/"null"/);
    }
    const items = (properties?.titles as { items: Record<string, unknown> })
      .items;
    const ref = items.$ref;
    const title =
      typeof ref === "string" ? schemas?.[ref.split("/").at(-1) ?? ""] : items;
    expect(title?.properties).toMatchObject({
      number: { type: "integer" },
      amountCents: { type: "integer" },
      issuedOn: { type: "string", format: "date" },
      dueOn: { type: "string", format: "date" },
      paidOn: { type: ["string", "null"], format: "date" },
    });
    expect(Object.keys(title?.properties ?? {}).sort()).toEqual([
      "amountCents",
      "dueOn",
      "issuedOn",
      "number",
      "paidOn",
    ]);
  });

  it("registers the schemas with the status and the new-order reasons", () => {
    const { schemas } = generate();

    expect(Object.keys(schemas ?? {})).toEqual(
      expect.arrayContaining([
        "CustomerSearchResult",
        "CustomerSummary",
        "CustomerRecord",
        "OverdueReceivable",
        "CustomerNewOrder",
        "CustomerStatus",
      ]),
    );
    expect(schemas?.CustomerStatus).toMatchObject({
      enum: ["ATIVO", "BLOQUEADO", "INATIVO"],
    });
    expect(JSON.stringify(schemas?.CustomerNewOrder)).toContain(
      '"enum":["OVERDUE_RECEIVABLES","CUSTOMER_BLOCKED","CUSTOMER_INACTIVE"]',
    );
  });
});
