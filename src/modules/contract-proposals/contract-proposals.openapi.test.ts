import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { expect, it } from "vitest";

import { createOpenApiDocument } from "../../shared/http/openapi.js";
import { registerContractProposalsOpenApi } from "./contract-proposals.openapi.js";

it("documents all manager operations and their decision/error responses", () => {
  const registry = new OpenAPIRegistry();
  registerContractProposalsOpenApi(registry, "sessionScheme");
  const paths = createOpenApiDocument(registry).paths;
  const operations = [
    [
      "/api/v1/document-triage/{id}/contract-proposal",
      "post",
      ["201", "400", "401", "403", "404", "409", "429", "500", "503"],
    ],
    [
      "/api/v1/contract-proposals/{id}",
      "get",
      ["200", "400", "401", "403", "404", "500"],
    ],
    [
      "/api/v1/contract-proposals/{id}/confirm",
      "post",
      ["201", "400", "401", "403", "404", "409", "413", "415", "422", "500"],
    ],
    [
      "/api/v1/contract-proposals/{id}/discard",
      "post",
      ["204", "400", "401", "403", "404", "409", "500"],
    ],
  ] as const;
  for (const [path, method, expectedResponses] of operations) {
    const operation = paths?.[path]?.[method];
    expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
    expect(operation?.security).toEqual([{ sessionScheme: [] }]);
    expect(Object.keys(operation?.responses ?? {}).sort()).toEqual(
      expectedResponses,
    );
  }
});

it("documents that a notice read from the PDF must be sent", () => {
  const registry = new OpenAPIRegistry();
  registerContractProposalsOpenApi(registry, "sessionScheme");
  const paths = createOpenApiDocument(registry).paths;
  const confirm = paths?.["/api/v1/contract-proposals/{id}/confirm"]?.post;
  expect(confirm?.description).toContain(
    "When the proposal has noticeDays, the body must send noticeDays (422 otherwise); without one, 30 days apply",
  );
  const propose =
    paths?.["/api/v1/document-triage/{id}/contract-proposal"]?.post;
  expect(JSON.stringify(propose?.responses?.["409"])).toContain(
    "contract-proposal-in-progress",
  );
});
