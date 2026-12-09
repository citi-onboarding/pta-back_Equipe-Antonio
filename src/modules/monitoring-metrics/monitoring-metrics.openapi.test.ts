import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerMonitoringMetricsOpenApi } from "./monitoring-metrics.openapi.js";

interface Operation {
  description?: string;
  security?: unknown;
  requestBody?: unknown;
  parameters?: { name: string; in: string; required?: boolean }[];
  responses: Record<
    string,
    { content?: Record<string, { schema: unknown }> } | undefined
  >;
}

function generate() {
  const registry = new OpenAPIRegistry();
  registerMonitoringMetricsOpenApi(registry, "sessionScheme");
  const document = createOpenApiDocument(registry);
  const paths = document.paths as unknown as Record<
    string,
    { get?: Operation } | undefined
  >;
  return {
    operation: paths["/api/v1/monitoring-metrics"]?.get,
    schemas: document.components?.schemas ?? {},
  };
}

describe("registerMonitoringMetricsOpenApi (T13)", () => {
  it("documents the route behind the session scheme with its errors", () => {
    const { operation } = generate();

    expect(operation?.security).toEqual([{ sessionScheme: [] }]);
    expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
    expect(operation?.requestBody).toBeUndefined();
  });

  it("documents the optional period as the query of the module schema", () => {
    const { operation } = generate();

    expect(
      operation?.parameters?.map(({ name, in: where, required }) => ({
        name,
        where,
        required: required ?? false,
      })),
    ).toEqual([
      { name: "from", where: "query", required: false },
      { name: "to", where: "query", required: false },
    ]);
  });

  it("answers 200 with the registered MonitoringMetrics schema", () => {
    const { operation, schemas } = generate();

    expect(
      operation?.responses["200"]?.content?.["application/json"]?.schema,
    ).toEqual({ $ref: "#/components/schemas/MonitoringMetrics" });
    expect(Object.keys(schemas)).toContain("MonitoringMetrics");
  });

  it("describes the default period, the manager-only access and the 12-month limit", () => {
    const { operation } = generate();

    expect(operation?.description).toContain("last closed month");
    expect(operation?.description).toContain("manager");
    expect(operation?.description).toContain("12 months");
  });

  it("documents the 400 with the problem body and the future_month reason", () => {
    const { operation } = generate();

    expect(
      operation?.responses["400"]?.content?.["application/problem+json"],
    ).toBeDefined();
    expect(JSON.stringify(operation?.responses["400"])).toContain(
      "future_month",
    );
  });

  it("states that blocked orders are only the blocks by the credit limit alone", () => {
    const { schemas } = generate();
    const description = JSON.stringify(schemas.MonitoringMetrics);

    expect(description).toContain("blocked by the credit limit alone");
    expect(description).toContain("is not counted");
  });
});
