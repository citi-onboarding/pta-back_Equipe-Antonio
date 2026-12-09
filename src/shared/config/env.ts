import { z } from "zod";

import { optionalAiPrice } from "../ai/model-prices.js";

function emptyAsUndefined(value: unknown) {
  return value === "" ? undefined : value;
}

/** Hosts that may use plain http, compared with `URL.hostname` (IPv6 keeps brackets). */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The ERP key travels in a header, so only the local machine may skip TLS. */
function isHttpsOrLocal(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" || LOCAL_HOSTS.has(url.hostname);
}

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  SERVER_HOST: z.string().min(1).default("0.0.0.0"),
  SERVER_PORT: z.coerce.number().int().positive().max(65_535).default(3001),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(2),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.url().startsWith("postgresql://"),
  // Bounds every wait for a pooled connection, including callers queued
  // behind a full pool. Zero is rejected: the driver reads it as "wait forever".
  DATABASE_CONNECTION_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().default(5_000),
  ),
  ERP_API_URL: z.preprocess(
    emptyAsUndefined,
    z
      .url({ protocol: /^https?$/ })
      .refine(isHttpsOrLocal, {
        error: "ERP_API_URL must use https; http is allowed only for localhost",
      })
      // The ERP client resolves absolute paths such as "/v1/clientes", which
      // would silently drop a base path.
      .refine((value) => new URL(value).pathname === "/", {
        error: "ERP_API_URL must not include a path",
      })
      .optional(),
  ),
  // Days before the notice deadline when a contract with a monthly minimum up to
  // BRL 50,000.00 turns "notify_by" (1-365, default 30). Contracts above
  // BRL 50,000.00 always use 60 days, even when this value is higher.
  CONTRACT_NOTICE_WARNING_DAYS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().max(365).default(30),
  ),
  ERP_API_KEY: z.preprocess(emptyAsUndefined, z.string().optional()),
  ORDER_PRICE_QUOTE_SECRET: z.preprocess(
    emptyAsUndefined,
    z.string().min(32).optional(),
  ),
  // D64: "on" makes every submitted order a real order in the ERP at
  // ERP_API_URL. The three variables alone never write to the ERP.
  ERP_ORDER_WRITES: z.preprocess(
    emptyAsUndefined,
    z.enum(["off", "on"]).default("off"),
  ),
  AI_PRICE_INPUT_PER_MTOK_MICROS: optionalAiPrice,
  AI_PRICE_OUTPUT_PER_MTOK_MICROS: optionalAiPrice,
  AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS: optionalAiPrice,
  AI_PRICE_CACHE_READ_PER_MTOK_MICROS: optionalAiPrice,
  AI_SPEND_LIMIT_MICROS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number()
      .int()
      .positive()
      .refine(Number.isSafeInteger)
      .default(18_000_000),
  ),
  // Held for each run while it is open, so that simultaneous runs cannot all
  // pass the limit. A run stops before the next call once it has spent this.
  AI_RUN_RESERVE_MICROS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number()
      .int()
      .positive()
      .refine(Number.isSafeInteger)
      .default(1_000_000),
  ),
  // So that one user cannot spend the whole AI budget and lock the others out.
  AI_TRIAGE_USER_LIMIT_PER_HOUR: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().refine(Number.isSafeInteger).default(10),
  ),
  ANTHROPIC_API_KEY: z.preprocess(emptyAsUndefined, z.string().optional()),
  // The key alone never sends a PDF to the provider. Not z.coerce.boolean(),
  // which reads the string "false" as true.
  AI_TRIAGE_ENABLED: z
    .preprocess(emptyAsUndefined, z.enum(["true", "false"]).default("false"))
    .transform((value) => value === "true"),
  AI_MODEL: z.preprocess(emptyAsUndefined, z.string().optional()),
  AI_EFFORT: z.preprocess(
    emptyAsUndefined,
    z.enum(["low", "medium"]).optional(),
  ),
  AI_REQUEST_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().max(300_000).optional(),
  ),
  SYNC_CRON_SECRET: z.preprocess(
    emptyAsUndefined,
    z
      .string()
      .min(32, { error: "SYNC_CRON_SECRET must have at least 32 characters" })
      .optional(),
  ),
});

export type Environment = z.infer<typeof envSchema> & { corsOrigins: string[] };

export function parseEnvironment(input: NodeJS.ProcessEnv): Environment {
  const parsed = envSchema.parse(input);
  if (parsed.NODE_ENV === "production" && !input.TRUST_PROXY_HOPS?.trim()) {
    throw new Error(
      "TRUST_PROXY_HOPS is required in production. Set it to the number of trusted proxies, such as 1 on Railway or 0 for direct connections.",
    );
  }
  if (parsed.AI_RUN_RESERVE_MICROS >= parsed.AI_SPEND_LIMIT_MICROS) {
    throw new Error(
      "AI_RUN_RESERVE_MICROS must be lower than AI_SPEND_LIMIT_MICROS, or no analysis could ever start.",
    );
  }
  if (parsed.ERP_ORDER_WRITES === "on") {
    // Only the names: the values may be secrets.
    const missing = (
      ["ERP_API_URL", "ERP_API_KEY", "ORDER_PRICE_QUOTE_SECRET"] as const
    ).filter((name) => parsed[name] === undefined);
    if (missing.length > 0) {
      throw new Error(
        `ERP_ORDER_WRITES=on requires ${missing.join(", ")}. Set them, or set ERP_ORDER_WRITES=off.`,
      );
    }
  }
  const corsOrigins = parsed.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (corsOrigins.length === 0) {
    throw new Error("CORS_ORIGINS must contain at least one origin.");
  }

  return { ...parsed, corsOrigins };
}

export const env = parseEnvironment(process.env);
