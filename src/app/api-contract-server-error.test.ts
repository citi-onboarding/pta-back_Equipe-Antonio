import { expect, it } from "vitest";

import { createApiContract } from "./create-api-contract.js";

/**
 * Every route whose body passes sendValidated. A body that breaks its schema
 * is answered with a generic 500 problem, so the contract has to list it.
 */
const validatedRoutes = [
  ["post", "/api/v1/auth/login"],
  ["get", "/api/v1/auth/me"],
  ["get", "/api/v1/agent-runs"],
  ["get", "/api/v1/agent-runs/{id}"],
  ["get", "/api/v1/erp-sync/status"],
  ["post", "/api/v1/erp-sync/run"],
  ["get", "/api/v1/erp-sync/runs"],
  ["get", "/api/v1/customers"],
  ["get", "/api/v1/customers/recent"],
  ["get", "/api/v1/customers/{code}"],
  ["get", "/api/v1/contracts"],
  ["post", "/api/v1/document-triage"],
  ["get", "/api/v1/document-triage"],
  ["get", "/api/v1/document-triage/{id}"],
  ["get", "/api/v1/products"],
  ["post", "/api/v1/orders"],
  ["get", "/api/v1/orders"],
  ["get", "/api/v1/orders/{id}"],
  ["put", "/api/v1/orders/{id}/items"],
  ["post", "/api/v1/orders/{id}/submit"],
  ["post", "/api/v1/orders/{id}/retry"],
  ["get", "/api/v1/sales-dashboard/weekly-revenue"],
  ["get", "/api/v1/sales-dashboard/monthly-revenue"],
  ["get", "/api/v1/sales-dashboard/monthly-revenue/{month}"],
  ["get", "/api/v1/sales-dashboard/overdue-customers"],
  ["get", "/api/v1/history-load/report"],
  ["get", "/api/v1/history-load/issues"],
] as const;

it.each(validatedRoutes)(
  "documents the generic 500 problem of %s %s",
  (method, path) => {
    const operation = createApiContract().paths?.[path]?.[method];
    expect(operation).toBeDefined();
    const serverError = operation?.responses?.["500"] as
      { content?: Record<string, { schema?: unknown }> } | undefined;
    expect(serverError).toBeDefined();
    expect(
      serverError?.content?.["application/problem+json"]?.schema,
    ).toBeDefined();
  },
);
