import { describe, expect, it, vi } from "vitest";

import { calculateEstimatedCostMicros } from "./agent-run-recorder.js";
import { createToolGuard } from "./tool-guard.js";
import { hasRoomForRun } from "./spend-guard.js";

const prices = {
  inputPerMtokMicros: 4_000_000,
  outputPerMtokMicros: 20_000_000,
  cacheWritePerMtokMicros: 5_000_000,
  cacheReadPerMtokMicros: 200_000,
};

describe("agent cost accounting", () => {
  it("charges every uncached model response in integer micros", () => {
    expect(
      calculateEstimatedCostMicros(
        {
          inputTokens: 4_120,
          outputTokens: 310,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
        },
        prices,
      ),
    ).toBe(22_680);
    expect(
      calculateEstimatedCostMicros(
        {
          inputTokens: 1,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
        },
        { ...prices, inputPerMtokMicros: 1, outputPerMtokMicros: 1 },
      ),
    ).toBe(1);
  });

  it.each([
    {
      inputTokens: -1,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    {
      inputTokens: 1.5,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    {
      inputTokens: Number.NaN,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    {
      inputTokens: Number.MAX_SAFE_INTEGER + 1,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
  ])("refuses invalid usage rather than counting it as zero: %j", (usage) => {
    expect(() => calculateEstimatedCostMicros(usage, prices)).toThrow();
  });

  it.each([
    { ...prices, inputPerMtokMicros: 0 },
    { ...prices, outputPerMtokMicros: 0 },
    { ...prices, cacheWritePerMtokMicros: 0 },
    { ...prices, cacheReadPerMtokMicros: 0 },
    { ...prices, inputPerMtokMicros: -1 },
    { ...prices, inputPerMtokMicros: Number.NaN },
  ])("refuses invalid configured prices: %j", (badPrices) => {
    expect(() =>
      calculateEstimatedCostMicros(
        {
          inputTokens: 10,
          outputTokens: 2,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
        },
        badPrices,
      ),
    ).toThrow();
  });

  it("prices cache writes and cache reads with their own prices", () => {
    // 1,000 x 4 + 200 x 20 + 3,000 x 5 + 5,000 x 0.2 micros.
    expect(
      calculateEstimatedCostMicros(
        {
          inputTokens: 1_000,
          outputTokens: 200,
          cacheCreationInputTokens: 3_000,
          cacheReadInputTokens: 5_000,
        },
        prices,
      ),
    ).toBe(24_000);
  });

  it("rounds the sum of the four parts up to a whole micro", () => {
    expect(
      calculateEstimatedCostMicros(
        {
          inputTokens: 0,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 1,
        },
        prices,
      ),
    ).toBe(1);
  });
});

describe("tool admission", () => {
  it("records allowed declared customer lookup tools", async () => {
    const recordDecision = vi.fn().mockResolvedValue(undefined);
    const guard = createToolGuard(
      "document_triage",
      ["findCustomerByCnpj", "searchCustomers"],
      recordDecision,
    );

    await expect(guard.authorize("findCustomerByCnpj", true)).resolves.toBe(
      true,
    );
    await expect(guard.authorize("searchCustomers", true)).resolves.toBe(true);
    expect(recordDecision).toHaveBeenNthCalledWith(1, {
      kind: "tool",
      toolName: "findCustomerByCnpj",
      allowed: true,
    });
    expect(recordDecision).toHaveBeenNthCalledWith(2, {
      kind: "tool",
      toolName: "searchCustomers",
      allowed: true,
    });
  });

  it("denies an undeclared tool or undeclared call, naming it, with no execution", async () => {
    const recordDecision = vi.fn().mockResolvedValue(undefined);
    const execute = vi.fn();
    const guard = createToolGuard(
      "document_triage",
      ["findCustomerByCnpj"],
      recordDecision,
    );

    if (await guard.authorize("sendOrderToErp", false)) execute();
    if (await guard.authorize("findCustomerByCnpj", false)) execute();

    expect(execute).not.toHaveBeenCalled();
    expect(recordDecision).toHaveBeenNthCalledWith(1, {
      kind: "tool",
      toolName: "sendOrderToErp",
      allowed: false,
    });
    expect(recordDecision).toHaveBeenNthCalledWith(2, {
      kind: "tool",
      toolName: "findCustomerByCnpj",
      allowed: false,
    });
  });

  // The model writes the name while reading a document that may be hostile.
  it.each([
    ["send order; DROP TABLE <x>\n", "sendorderDROPTABLEx"],
    ["a".repeat(80), "a".repeat(64)],
    ["delete-customer_1234567", "delete-customer_1234567"],
    ["ç ã () ;", "unknown_tool"],
    ["", "unknown_tool"],
    ["pay_60941423000138", "unknown_tool"],
    ["pay 60.941.423/0001-38", "unknown_tool"],
    [`${"a".repeat(62)}60941423`, "unknown_tool"],
  ])("records the denied name %j as %j", async (requested, recorded) => {
    const recordDecision = vi.fn().mockResolvedValue(undefined);
    const guard = createToolGuard(
      "document_triage",
      ["findCustomerByCnpj"],
      recordDecision,
    );

    await expect(guard.authorize(requested, false)).resolves.toBe(false);

    expect(recordDecision).toHaveBeenCalledWith({
      kind: "tool",
      toolName: recorded,
      allowed: false,
    });
  });
});

describe("spending admission", () => {
  it.each([
    [0, true],
    [16_999_999, true],
    [17_000_000, true],
    [17_000_001, false],
    [18_000_000, false],
  ])("with %i micros committed, a new run fits: %s", (committed, fits) => {
    expect(hasRoomForRun(committed, 1_000_000, 18_000_000)).toBe(fits);
  });

  it.each([
    [-1, 1_000_000, 18_000_000],
    [Number.NaN, 1_000_000, 18_000_000],
    [0, 0, 18_000_000],
    [0, 1_000_000, 0],
    [0, 1.5, 18_000_000],
  ])("rejects unsafe accounting: %j", (committed, reserve, limit) => {
    expect(() => hasRoomForRun(committed, reserve, limit)).toThrow();
  });
});

describe("tool admission by purpose", () => {
  const every = ["findCustomerByCnpj", "searchCustomers", "searchCatalog"];

  it.each([
    ["document_triage", "findCustomerByCnpj", true],
    ["document_triage", "searchCustomers", true],
    ["document_triage", "searchCatalog", false],
    ["order_extraction", "searchCatalog", true],
    ["order_extraction", "findCustomerByCnpj", false],
    ["order_extraction", "searchCustomers", false],
    ["contract_extraction", "findCustomerByCnpj", false],
    ["contract_extraction", "searchCustomers", false],
    ["contract_extraction", "searchCatalog", false],
    ["another_purpose", "searchCatalog", false],
  ])("in %s allows %s: %s", async (purpose, name, allowed) => {
    const guard = createToolGuard(purpose, every, () => Promise.resolve());

    await expect(guard.authorize(name, true)).resolves.toBe(allowed);
  });
});
