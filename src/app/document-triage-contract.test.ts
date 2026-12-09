import { describe, expect, it } from "vitest";

import { createApiContract } from "./create-api-contract.js";

describe("document triage OpenAPI contract", () => {
  it("documents upload, list, detail and PDF download with session security", () => {
    const contract = createApiContract();
    const paths = contract.paths;
    const upload = paths?.["/api/v1/document-triage"]?.post;
    const list = paths?.["/api/v1/document-triage"]?.get;
    const detail = paths?.["/api/v1/document-triage/{id}"]?.get;
    const file = paths?.["/api/v1/document-triage/{id}/file"]?.get;

    expect(upload?.security).toEqual([{ bearerAuth: [] }]);
    expect(list?.security).toEqual([{ bearerAuth: [] }]);
    expect(detail?.security).toEqual([{ bearerAuth: [] }]);
    expect(file?.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(upload?.responses ?? {}).sort()).toEqual([
      "201",
      "400",
      "401",
      "403",
      "413",
      "415",
      "429",
      "500",
      "503",
    ]);
    expect(Object.keys(list?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
    expect(Object.keys(detail?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "500",
    ]);
    expect(Object.keys(file?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "410",
    ]);
    expect(upload?.requestBody).toMatchObject({
      content: { "multipart/form-data": expect.any(Object) },
    });
    expect(file?.responses?.["200"]?.content).toHaveProperty("application/pdf");
    expect(
      upload?.responses?.["400"]?.content?.["application/problem+json"]?.schema,
    ).toEqual(
      upload?.responses?.["413"]?.content?.["application/problem+json"]?.schema,
    );
  });
});

it("documents the scheduler-only purge and its validated count", () => {
  const contract = createApiContract();
  const purge = contract.paths?.["/api/v1/document-triage/purge-expired"]?.post;

  expect(purge?.security).toEqual([{ documentTriagePurgeSecret: [] }]);
  expect(
    purge?.responses?.["200"]?.content?.["application/json"],
  ).toBeDefined();
  expect(
    purge?.responses?.["401"]?.content?.["application/problem+json"],
  ).toBeDefined();
  expect(
    contract.components?.securitySchemes?.documentTriagePurgeSecret,
  ).toMatchObject({
    type: "apiKey",
    in: "header",
    name: "X-Sync-Secret",
  });
});

it("documents schema failures and whole-body limits for disabled uploads", () => {
  const responses =
    createApiContract().paths?.["/api/v1/document-triage"]?.post?.responses;
  expect(responses?.["500"]).toMatchObject({
    description: expect.stringMatching(/schema/i),
    content: { "application/problem+json": expect.anything() },
  });
  expect(responses?.["413"]?.description).toMatch(/10,065,536/);
  expect(responses?.["503"]?.description).toMatch(/discard/i);
});
