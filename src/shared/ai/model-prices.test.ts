import { describe, expect, it } from "vitest";

import { calculateEstimatedCostMicros } from "./agent-run-recorder.js";
import { resolveModelPrices } from "./model-prices.js";

const noOverride = {
  inputPerMtokMicros: undefined,
  outputPerMtokMicros: undefined,
  cacheWritePerMtokMicros: undefined,
  cacheReadPerMtokMicros: undefined,
};
const opus = {
  inputPerMtokMicros: 4_000_000,
  outputPerMtokMicros: 20_000_000,
  cacheWritePerMtokMicros: 5_000_000,
  cacheReadPerMtokMicros: 200_000,
};
const sonnet = {
  inputPerMtokMicros: 2_000_000,
  outputPerMtokMicros: 10_000_000,
  cacheWritePerMtokMicros: 2_500_000,
  cacheReadPerMtokMicros: 100_000,
};
const usage = {
  inputTokens: 1_000,
  outputTokens: 200,
  cacheCreationInputTokens: 3_000,
  cacheReadInputTokens: 5_000,
};

describe("model price table", () => {
  it.each([
    ["claude-opus-5-5", opus],
    ["claude-sonnet-5-5", sonnet],
    ["claude-sonnet-5-5-20261001", sonnet],
  ])("prices %s from the table", (model, prices) => {
    expect(resolveModelPrices(model, noOverride)).toEqual(prices);
  });

  it("charges the same usage half as much on Sonnet 5.5", () => {
    expect(calculateEstimatedCostMicros(usage, opus)).toBe(24_000);
    expect(calculateEstimatedCostMicros(usage, sonnet)).toBe(12_000);
  });

  it("lets a configured price override the table", () => {
    expect(
      resolveModelPrices("claude-sonnet-5-5", {
        ...noOverride,
        cacheReadPerMtokMicros: 900_000,
      }),
    ).toEqual({ ...sonnet, cacheReadPerMtokMicros: 900_000 });
  });

  it.each([
    "claude-unlisted-1",
    "claude-opus-5",
    "us.anthropic.claude-opus-5-5",
  ])("has no price for %s unless all four are configured", (model) => {
    expect(resolveModelPrices(model, noOverride)).toBeUndefined();
    expect(
      resolveModelPrices(model, { ...opus, cacheReadPerMtokMicros: undefined }),
    ).toBeUndefined();
    expect(resolveModelPrices(model, sonnet)).toEqual(sonnet);
  });
});
