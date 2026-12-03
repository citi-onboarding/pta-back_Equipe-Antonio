import { z } from "zod";

import type { AiPrices } from "./agent-run-recorder.js";

/**
 * A price read from the environment. Empty means the table below; anything else
 * must be a positive integer. It lives here, away from the service environment,
 * so that the provider smoke can read it too.
 */
export const optionalAiPrice = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.coerce.number().int().positive().refine(Number.isSafeInteger).optional(),
);

/*
 * Micro-dollars per million tokens, from
 * https://platform.claude.com/docs/en/about-claude/pricing, checked on
 * 2026-12-01 and 2026-12-02 (the page carries no update date). The key is a
 * prefix of the model name, so a dated name matches. See ADR-0016.
 */
const MODEL_PRICES: readonly (readonly [prefix: string, prices: AiPrices])[] = [
  [
    "claude-opus-5-5",
    {
      inputPerMtokMicros: 4_000_000,
      outputPerMtokMicros: 20_000_000,
      cacheWritePerMtokMicros: 5_000_000,
      cacheReadPerMtokMicros: 200_000,
    },
  ],
  [
    "claude-sonnet-5-5",
    {
      inputPerMtokMicros: 2_000_000,
      outputPerMtokMicros: 10_000_000,
      cacheWritePerMtokMicros: 2_500_000,
      cacheReadPerMtokMicros: 100_000,
    },
  ],
];

export type AiPriceOverrides = {
  [Price in keyof AiPrices]: number | undefined;
};

/**
 * The prices of the configured model: the table row, with each configured price
 * on top of it. `undefined` means the model has no price, and a model without a
 * price must not be called.
 */
export function resolveModelPrices(
  model: string,
  overrides: AiPriceOverrides,
): AiPrices | undefined {
  const listed = MODEL_PRICES.find(([prefix]) => model.startsWith(prefix))?.[1];
  const inputPerMtokMicros =
    overrides.inputPerMtokMicros ?? listed?.inputPerMtokMicros;
  const outputPerMtokMicros =
    overrides.outputPerMtokMicros ?? listed?.outputPerMtokMicros;
  const cacheWritePerMtokMicros =
    overrides.cacheWritePerMtokMicros ?? listed?.cacheWritePerMtokMicros;
  const cacheReadPerMtokMicros =
    overrides.cacheReadPerMtokMicros ?? listed?.cacheReadPerMtokMicros;
  if (
    inputPerMtokMicros === undefined ||
    outputPerMtokMicros === undefined ||
    cacheWritePerMtokMicros === undefined ||
    cacheReadPerMtokMicros === undefined
  ) {
    return undefined;
  }
  return {
    inputPerMtokMicros,
    outputPerMtokMicros,
    cacheWritePerMtokMicros,
    cacheReadPerMtokMicros,
  };
}
