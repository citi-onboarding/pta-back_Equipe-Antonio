import { expect, it } from "vitest";

import { createApiContract } from "../../app/create-api-contract.js";

const CONTACT_PROPERTY = /contact|phone|telefone|whatsapp|e-?mail|^name$/i;

function propertyNames(
  schema: unknown,
  schemas: Record<string, unknown>,
): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const node = schema as Record<string, unknown>;
  if (typeof node.$ref === "string") {
    const name = node.$ref.split("/").pop() ?? "";
    return propertyNames(schemas[name], schemas);
  }
  const own = Object.keys(
    (node.properties as Record<string, unknown> | undefined) ?? {},
  );
  return [
    ...own,
    ...Object.values(node).flatMap((child) =>
      Array.isArray(child)
        ? child.flatMap((item) => propertyNames(item, schemas))
        : propertyNames(child, schemas),
    ),
  ];
}

it("publishes both ADMIN history load routes behind the session scheme", () => {
  const contract = createApiContract();
  const report = contract.paths?.["/api/v1/history-load/report"]?.get;
  const issues = contract.paths?.["/api/v1/history-load/issues"]?.get;

  expect(report).toBeDefined();
  expect(issues).toBeDefined();
  for (const route of [report, issues]) {
    expect(route?.security).toEqual([{ bearerAuth: [] }]);
    expect(route?.responses).toHaveProperty("200");
    expect(route?.responses).toHaveProperty("401");
    expect(route?.responses).toHaveProperty("403");
  }
  expect(issues?.responses).toHaveProperty("400");
  expect(
    (issues?.parameters ?? []).map((parameter) =>
      "name" in parameter ? parameter.name : undefined,
    ),
  ).toEqual(["file", "type", "page", "pageSize"]);
});

it("declares no contact field in either response", () => {
  const contract = createApiContract();
  const schemas = (contract.components?.schemas ?? {}) as Record<
    string,
    unknown
  >;
  for (const path of [
    "/api/v1/history-load/report",
    "/api/v1/history-load/issues",
  ]) {
    const response = contract.paths?.[path]?.get?.responses?.["200"] as
      { content?: Record<string, { schema?: unknown }> } | undefined;
    const names = propertyNames(
      response?.content?.["application/json"]?.schema,
      schemas,
    );

    expect(names).toContain("sourceFile");
    expect(names.filter((name) => CONTACT_PROPERTY.test(name))).toEqual([]);
  }
});
