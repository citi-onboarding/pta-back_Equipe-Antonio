import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerChurnRiskOpenApi } from "./churn-risk.openapi.js";

interface Operation {
  security?: unknown;
  requestBody?: unknown;
  parameters?: {
    name: string;
    in: string;
    schema: Record<string, unknown>;
  }[];
  responses: Record<
    string,
    { content?: Record<string, { schema: unknown }> } | undefined
  >;
}

function generate() {
  const registry = new OpenAPIRegistry();
  registerChurnRiskOpenApi(registry, "sessionScheme");
  const document = createOpenApiDocument(registry);
  const paths = document.paths as unknown as Record<
    string,
    { get?: Operation; post?: Operation; delete?: Operation } | undefined
  >;
  return {
    list: paths["/api/v1/churn-risk"]?.get,
    contact: paths["/api/v1/churn-risk/{customerCode}/contact"]?.post,
    unmark: paths["/api/v1/churn-risk/{customerCode}/contact"]?.delete,
  };
}

const statusesOf = (operation: Operation | undefined) =>
  Object.keys(operation?.responses ?? {}).sort();

const bodyOf = (operation: Operation | undefined, status: string) =>
  operation?.responses[status]?.content?.["application/json"]?.schema;

describe("registerChurnRiskOpenApi (T16)", () => {
  it("documents both routes behind the session scheme with their errors", () => {
    const { list, contact } = generate();

    expect(list?.security).toEqual([{ sessionScheme: [] }]);
    expect(contact?.security).toEqual([{ sessionScheme: [] }]);
    expect(statusesOf(list)).toEqual(["200", "400", "401", "403", "500"]);
    expect(statusesOf(contact)).toEqual([
      "201",
      "400",
      "401",
      "403",
      "404",
      "500",
    ]);
  });

  it("documents the filters and the customer code, with no request body", () => {
    const { list, contact } = generate();

    expect(
      Object.fromEntries(
        (list?.parameters ?? []).map((entry) => [entry.name, entry.schema]),
      ),
    ).toMatchObject({
      seller: { type: "string", minLength: 1, maxLength: 120 },
      segment: { type: "string", minLength: 1, maxLength: 120 },
      band: { enum: ["high", "medium"] },
    });
    expect(contact?.parameters).toMatchObject([
      { name: "customerCode", in: "path", schema: { maxLength: 64 } },
    ]);
    expect(contact?.requestBody).toBeUndefined();
  });

  it("documents the response fields, with the two nullable ones", () => {
    const { list, contact } = generate();

    expect(bodyOf(list, "200")).toMatchObject({
      required: ["asOf", "source", "scoredOn", "counts", "customers"],
      properties: {
        source: { enum: ["model", "days_rule"] },
        customers: {
          items: {
            required: [
              "customerCode",
              "companyName",
              "seller",
              "segment",
              "band",
              "mainReason",
              "lastPurchaseOn",
              "revenue12mCents",
              "contactedAt",
            ],
            properties: {
              band: { enum: ["high", "medium"] },
              lastPurchaseOn: { type: ["string", "null"] },
              contactedAt: { type: ["string", "null"] },
            },
          },
        },
      },
    });
    expect(bodyOf(contact, "201")).toMatchObject({
      required: ["customerCode", "contactedAt"],
    });
  });
});

describe("registerChurnRiskOpenApi unmark (T18)", () => {
  it("documents the unmark with the mark's errors, no body and a null contact", () => {
    const { unmark } = generate();

    expect(unmark?.security).toEqual([{ sessionScheme: [] }]);
    expect(statusesOf(unmark)).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "500",
    ]);
    expect(unmark?.parameters).toMatchObject([
      { name: "customerCode", in: "path", schema: { maxLength: 64 } },
    ]);
    expect(unmark?.requestBody).toBeUndefined();
    expect(bodyOf(unmark, "200")).toMatchObject({
      required: ["customerCode", "contactedAt"],
      properties: { contactedAt: { type: "null" } },
    });
  });
});
