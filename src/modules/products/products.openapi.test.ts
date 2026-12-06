import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerProductsOpenApi } from "./products.openapi.js";

interface Operation {
  security?: unknown;
  parameters?: {
    name: string;
    in: string;
    required?: boolean;
    schema?: Record<string, unknown>;
  }[];
  responses: Record<string, unknown>;
}

function search(): Operation | undefined {
  const registry = new OpenAPIRegistry();
  registerProductsOpenApi(registry, "sessionScheme");
  const paths = createOpenApiDocument(registry).paths as
    Record<string, { get?: Operation } | undefined> | undefined;
  return paths?.["/api/v1/products"]?.get;
}

describe("registerProductsOpenApi", () => {
  it("documents the search as a GET route behind the session scheme", () => {
    expect(search()?.security).toEqual([{ sessionScheme: [] }]);
  });

  it("documents the search text as a required query parameter of 2 to 100 characters", () => {
    expect(search()?.parameters).toHaveLength(1);
    expect(search()?.parameters?.[0]).toMatchObject({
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

  it("documents the answers 200, 400, 401 and 403", () => {
    expect(Object.keys(search()?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
  });
});
