import { expect, it } from "vitest";

import { createApiContract } from "../../app/create-api-contract.js";

it("publishes both ADMIN run-reading routes from their runtime schemas", () => {
  const contract = createApiContract();
  const list = contract.paths?.["/api/v1/agent-runs"]?.get;
  const detail = contract.paths?.["/api/v1/agent-runs/{id}"]?.get;

  expect(list).toBeDefined();
  expect(detail).toBeDefined();
  for (const route of [list, detail]) {
    expect(route?.security).toEqual([{ bearerAuth: [] }]);
    expect(route?.responses).toHaveProperty("200");
    expect(route?.responses).toHaveProperty("400");
    expect(route?.responses).toHaveProperty("401");
    expect(route?.responses).toHaveProperty("403");
  }
  expect(detail?.responses).toHaveProperty("404");
  const agentRunSchema = contract.components?.schemas?.AgentRun as
    { properties?: { purpose?: { enum?: string[] } } } | undefined;
  expect(agentRunSchema?.properties?.purpose?.enum).toEqual([
    "document_triage",
    "order_extraction",
    "contract_extraction",
  ]);
});
