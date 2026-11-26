import { z } from "zod";

function emptyAsUndefined(value: unknown) {
  return value === "" ? undefined : value;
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
    z.url({ protocol: /^https?$/ }).optional(),
  ),
  ERP_API_KEY: z.preprocess(emptyAsUndefined, z.string().optional()),
  SYNC_CRON_SECRET: z.preprocess(emptyAsUndefined, z.string().optional()),
});

export type Environment = z.infer<typeof envSchema> & { corsOrigins: string[] };

export function parseEnvironment(input: NodeJS.ProcessEnv): Environment {
  const parsed = envSchema.parse(input);
  if (parsed.NODE_ENV === "production" && !input.TRUST_PROXY_HOPS?.trim()) {
    throw new Error(
      "TRUST_PROXY_HOPS is required in production. Set it to the number of trusted proxies, such as 1 on Vercel or 0 for direct connections.",
    );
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
