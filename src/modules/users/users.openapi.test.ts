import { expect, it } from "vitest";

import { createApiContract } from "../../app/create-api-contract.js";

interface SchemaNode {
  $ref?: string;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
}

it("publishes the ADMIN user list behind the session scheme with four fields", () => {
  const contract = createApiContract();
  const route = contract.paths?.["/api/v1/users"]?.get;
  const schemas = (contract.components?.schemas ?? {}) as Record<
    string,
    SchemaNode
  >;
  const resolve = (node: SchemaNode | undefined) =>
    node?.$ref ? schemas[node.$ref.split("/").pop() ?? ""] : node;

  expect(route).toBeDefined();
  expect(route?.security).toEqual([{ bearerAuth: [] }]);
  expect(Object.keys(route?.responses ?? {}).sort()).toEqual([
    "200",
    "401",
    "403",
    "500",
  ]);
  const success = route?.responses?.["200"] as
    { content?: Record<string, { schema?: SchemaNode }> } | undefined;
  const list = resolve(success?.content?.["application/json"]?.schema);
  const item = resolve(list?.properties?.users?.items);
  expect(Object.keys(list?.properties ?? {})).toEqual(["users"]);
  expect(Object.keys(item?.properties ?? {}).sort()).toEqual([
    "email",
    "id",
    "role",
    "sellerCode",
  ]);
});
