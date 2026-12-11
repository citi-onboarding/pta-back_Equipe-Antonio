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

describe("document forwarding OpenAPI contract", () => {
  const contract = createApiContract();
  const paths = contract.paths;
  const post = paths?.["/api/v1/document-forwards"]?.post;
  const list = paths?.["/api/v1/document-forwards"]?.get;
  const state = paths?.["/api/v1/document-forwards/{documentId}"]?.get;
  const file = paths?.["/api/v1/document-forwards/{documentId}/file"]?.get;
  const statuses = (operation: { responses?: object } | undefined) =>
    Object.keys(operation?.responses ?? {}).sort();

  it("documents the four routes with session security and their answers", () => {
    for (const operation of [post, list, state, file]) {
      expect(operation?.security).toEqual([{ bearerAuth: [] }]);
    }
    expect(statuses(post)).toEqual([
      "200",
      "201",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
      "500",
    ]);
    expect(statuses(list)).toEqual(["200", "400", "401", "403", "500"]);
    expect(statuses(state)).toEqual(["200", "400", "401", "403", "404", "500"]);
    expect(statuses(file)).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "410",
      "500",
    ]);
  });

  it("documents the body, the box and page query, and the PDF answer", () => {
    expect(post?.requestBody).toMatchObject({
      required: true,
      content: { "application/json": expect.any(Object) },
    });
    const query = list?.parameters as
      | { name: string; in: string; required?: boolean; schema?: object }[]
      | undefined;
    expect(query?.map((parameter) => parameter.name).sort()).toEqual([
      "box",
      "page",
    ]);
    expect(query?.find((parameter) => parameter.name === "box")).toMatchObject({
      in: "query",
      required: true,
      schema: { type: "string", enum: ["received", "sent"] },
    });
    expect(file?.responses?.["200"]?.content).toHaveProperty("application/pdf");
    expect(file?.responses?.["410"]?.description).toMatch(/90 days/);
  });

  it("names both problem types and the answer of a repeat", () => {
    const conflict = post?.responses?.["409"]?.description ?? "";
    expect(conflict).toContain("document-not-forwardable");
    expect(conflict).toContain("document-already-forwarded");
    expect(post?.responses?.["200"]?.description).toMatch(/repeat/i);
    expect(post?.responses?.["201"]?.description).toMatch(/new/i);
    expect(post?.description).toMatch(/never forwards on its own|suggest/i);
  });

  it("shares one forward schema between the answers and the queue", () => {
    const schemas = contract.components?.schemas;
    for (const name of [
      "DocumentForward",
      "DocumentForwardRequest",
      "DocumentForwardList",
      "DocumentForwardState",
    ]) {
      expect(schemas).toHaveProperty(name);
    }
    const reference = (response: { content?: Record<string, unknown> }) =>
      JSON.stringify(response.content?.["application/json"]);
    expect(reference(post?.responses?.["201"] as never)).toContain(
      "DocumentForward",
    );
    expect(reference(post?.responses?.["200"] as never)).toContain(
      "DocumentForward",
    );
    expect(reference(list?.responses?.["200"] as never)).toContain(
      "DocumentForwardList",
    );
    expect(reference(state?.responses?.["200"] as never)).toContain(
      "DocumentForwardState",
    );
  });

  it("adds an optional forwarding to the triage result without requiring it", () => {
    const result = contract.components?.schemas?.DocumentTriageResult as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(result.properties).toHaveProperty("forwarding");
    expect(result.required).not.toContain("forwarding");
    expect(JSON.stringify(result.properties?.forwarding)).toContain(
      "suggestedDestination",
    );
  });
});

describe("PDF line review OpenAPI contract", () => {
  it("documents the stored review of imported lines", () => {
    const operation =
      createApiContract().paths?.["/api/v1/orders/{id}/import-review"]?.put;

    expect(operation?.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "415",
      "422",
      "500",
    ]);
    expect(operation?.responses?.["409"]).toMatchObject({
      description: expect.stringContaining("import-review-stale-items"),
    });
  });
});
