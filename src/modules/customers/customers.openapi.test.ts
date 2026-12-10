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
    | Record<string, { get?: Operation; post?: Operation } | undefined>
    | undefined;
  return {
    refresh: paths?.["/api/v1/customers/{code}/refresh"]?.post,
    search: paths?.["/api/v1/customers"]?.get,
    recent: paths?.["/api/v1/customers/recent"]?.get,
    record: paths?.["/api/v1/customers/{code}"]?.get,
    schemas: document.components?.schemas as
      Record<string, Record<string, unknown> | undefined> | undefined,
  };
}

describe("registerCustomersOpenApi", () => {
  it("documents recent customers behind the session with a five-customer limit and its response statuses", () => {
    const { recent, schemas } = generate();
    expect(recent?.security).toEqual([{ sessionScheme: [] }]);
    expect(recent?.parameters ?? []).toEqual([]);
    expect(Object.keys(recent?.responses ?? {}).sort()).toEqual([
      "200",
      "401",
      "403",
      "500",
    ]);
    expect(recent?.responses["200"]?.content?.["application/json"]).toEqual({
      schema: { $ref: "#/components/schemas/CustomerRecentResult" },
    });
    expect(schemas?.CustomerRecentResult?.properties).toMatchObject({
      customers: {
        type: "array",
        maxItems: 5,
        items: { $ref: "#/components/schemas/CustomerSummary" },
      },
    });
    for (const status of ["401", "403", "500"]) {
      expect(Object.keys(recent?.responses[status]?.content ?? {})).toEqual([
        "application/problem+json",
      ]);
    }
  });

  it("requires the overdue boolean in customer summaries", () => {
    const { schemas } = generate();
    expect(schemas?.CustomerSummary?.properties).toMatchObject({
      hasOverdue: { type: "boolean" },
    });
    expect(schemas?.CustomerSummary?.required).toContain("hasOverdue");
  });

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

  it("documents the record as one schema per access mode, discriminated by access", () => {
    const { schemas } = generate();
    expect(schemas?.CustomerRecord).toEqual({
      oneOf: [
        { $ref: "#/components/schemas/CustomerRecordFull" },
        { $ref: "#/components/schemas/CustomerRecordFormerSeller" },
      ],
      discriminator: {
        propertyName: "access",
        mapping: {
          FULL: "#/components/schemas/CustomerRecordFull",
          FORMER_SELLER: "#/components/schemas/CustomerRecordFormerSeller",
        },
      },
    });
    const creditFields = [
      "creditLimitCents",
      "openCents",
      "overdueCents",
      "availableCents",
      "overdueReceivables",
      "newOrder",
    ];
    const full = schemas?.CustomerRecordFull?.properties as
      Record<string, unknown> | undefined;
    const former = schemas?.CustomerRecordFormerSeller?.properties as
      Record<string, unknown> | undefined;
    expect(full?.access).toMatchObject({ enum: ["FULL"] });
    expect(former?.access).toMatchObject({ enum: ["FORMER_SELLER"] });
    for (const field of creditFields) {
      expect(JSON.stringify(full?.[field])).not.toMatch(/"null"/);
      expect(former?.[field]).toEqual({ type: "null" });
    }
    for (const variant of ["CustomerRecordFull", "CustomerRecordFormerSeller"])
      expect(
        [
          ...((schemas?.[variant]?.required as string[] | undefined) ?? []),
        ].sort(),
      ).toEqual(Object.keys(full ?? {}).sort());
    expect(Object.keys(former ?? {}).sort()).toEqual(
      Object.keys(full ?? {}).sort(),
    );
  });

  it("documents the complete record, titles and nullable credit contract", () => {
    const { schemas } = generate();
    const properties = schemas?.CustomerRecordFull?.properties as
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
      "dataAsOf",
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
    expect(properties?.titles).toMatchObject({ type: "array" });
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

  it("documents the refresh behind the session scheme with every answer", () => {
    const { refresh } = generate();

    expect(refresh?.security).toEqual([{ sessionScheme: [] }]);
    expect(refresh?.parameters).toMatchObject([{ name: "code", in: "path" }]);
    expect(Object.keys(refresh?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "429",
      "500",
      "503",
    ]);
  });

  it("documents the refreshed record and what the 429 and the 503 carry", () => {
    const { refresh } = generate();
    const body = (status: string, type: string) =>
      JSON.stringify(refresh?.responses[status]?.content?.[type]?.schema);

    expect(body("200", "application/json")).toContain("refreshedAt");
    expect(body("429", "application/problem+json")).toContain("retryAfter");
    expect(body("503", "application/problem+json")).toContain("record");
  });

  it("documents dataAsOf as a nullable date-time in both access modes", () => {
    const { schemas } = generate();

    for (const variant of ["CustomerRecordFull", "CustomerRecordFormerSeller"])
      expect(schemas?.[variant]?.properties).toHaveProperty("dataAsOf", {
        type: ["string", "null"],
        format: "date-time",
      });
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
