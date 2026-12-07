import { describe, expect, it } from "vitest";

import { createApiContract } from "./create-api-contract.js";

describe("churn risk in the API contract (T16)", () => {
  it("publishes both routes", () => {
    expect(Object.keys(createApiContract().paths ?? {})).toEqual(
      expect.arrayContaining([
        "/api/v1/churn-risk",
        "/api/v1/churn-risk/{customerCode}/contact",
      ]),
    );
  });
});
