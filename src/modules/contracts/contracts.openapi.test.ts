import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerContractsOpenApi } from "./contracts.openapi.js";
import { contractSituationSchema } from "./contracts.schemas.js";

interface Operation {
  security?: unknown;
  parameters?: unknown[];
  responses: Record<string, unknown>;
}

function generate() {
  const registry = new OpenAPIRegistry();
  registerContractsOpenApi(registry, "sessionScheme");
  const document = createOpenApiDocument(registry);
  const paths = document.paths as
    Record<string, { get?: Operation; post?: unknown } | undefined> | undefined;
  return {
    path: paths?.["/api/v1/contracts"],
    schemas: document.components?.schemas as
      Record<string, Record<string, unknown> | undefined> | undefined,
  };
}

describe("registerContractsOpenApi", () => {
  it("documents the list as a GET route behind the session scheme with no input", () => {
    const { path } = generate();

    expect(path?.get).toBeDefined();
    expect(path?.get?.security).toEqual([{ sessionScheme: [] }]);
    expect(path?.get?.parameters ?? []).toHaveLength(0);
  });

  it("documents the 200, 401 and 403 responses and nothing that writes", () => {
    const { path } = generate();

    expect(Object.keys(path?.get?.responses ?? {}).sort()).toEqual([
      "200",
      "401",
      "403",
      "500",
    ]);
    expect(path?.post).toBeUndefined();
  });

  it("validates and documents the renewed situation with the four existing values", () => {
    const { schemas } = generate();

    expect(
      contractSituationSchema.safeParse("renewed_automatically").success,
    ).toBe(true);
    expect(schemas?.ContractSituation).toMatchObject({
      enum: [
        "on_track",
        "notify_by",
        "notice_overdue",
        "expired",
        "renewed_automatically",
      ],
    });
  });
});
