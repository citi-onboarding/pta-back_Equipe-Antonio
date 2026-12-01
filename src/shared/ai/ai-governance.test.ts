import { describe, expect, it, vi } from "vitest";

import {
  calculateEstimatedCostMicros,
  UnsupportedCacheUsageError,
} from "./agent-run-recorder.js";
import { createToolGuard } from "./tool-guard.js";
import { assertSpendAvailable, SpendLimitError } from "./spend-guard.js";

const prices = {
  inputPerMtokMicros: 4_000_000,
  outputPerMtokMicros: 20_000_000,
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
        { inputPerMtokMicros: 1, outputPerMtokMicros: 1 },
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
    { inputPerMtokMicros: 0, outputPerMtokMicros: 20_000_000 },
    { inputPerMtokMicros: 4_000_000, outputPerMtokMicros: 0 },
    { inputPerMtokMicros: -1, outputPerMtokMicros: 20_000_000 },
    { inputPerMtokMicros: Number.NaN, outputPerMtokMicros: 20_000_000 },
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

  it.each([
    { cacheCreationInputTokens: 1, cacheReadInputTokens: 0 },
    { cacheCreationInputTokens: 0, cacheReadInputTokens: 1 },
  ])(
    "stops on unexpected cache usage instead of assigning a free cost: %j",
    (cacheCounts) => {
      expect(() =>
        calculateEstimatedCostMicros(
          {
            inputTokens: 10,
            outputTokens: 2,
            ...cacheCounts,
          },
          prices,
        ),
      ).toThrow(UnsupportedCacheUsageError);
    },
  );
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

  it("denies an undeclared tool or undeclared call with a safe code and no execution", async () => {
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
      toolName: "unknown_tool",
      allowed: false,
    });
    expect(recordDecision).toHaveBeenNthCalledWith(2, {
      kind: "tool",
      toolName: "unknown_tool",
      allowed: false,
    });
  });
});

describe("spending admission", () => {
  it("admits below the limit and refuses exactly at the limit", () => {
    expect(() => {
      assertSpendAvailable(17_999_999, 18_000_000, false);
    }).not.toThrow();
    expect(() => {
      assertSpendAvailable(18_000_000, 18_000_000, false);
    }).toThrow(SpendLimitError);
  });

  it("blocks later admissions after unpriced cache usage", () => {
    expect(() => {
      assertSpendAvailable(10, 18_000_000, true);
    }).toThrow(UnsupportedCacheUsageError);
  });
});
