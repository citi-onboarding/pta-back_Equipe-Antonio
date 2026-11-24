import { describe, expect, it } from "vitest";

import { parseEnvironment } from "./env.js";

const validEnvironment = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
  CORS_ORIGINS: "http://localhost:5173, https://example.com ",
};

describe("parseEnvironment", () => {
  it("parses defaults and a comma-separated CORS allowlist", () => {
    const environment = parseEnvironment(validEnvironment);

    expect(environment.SERVER_PORT).toBe(3001);
    expect(environment.corsOrigins).toEqual([
      "http://localhost:5173",
      "https://example.com",
    ]);
  });

  it("defaults the session idle timeout to eight hours", () => {
    expect(parseEnvironment(validEnvironment)).toHaveProperty(
      "SESSION_TTL_HOURS",
      8,
    );
  });

  it("parses a positive integer session idle timeout", () => {
    expect(
      parseEnvironment({ ...validEnvironment, SESSION_TTL_HOURS: "12" }),
    ).toHaveProperty("SESSION_TTL_HOURS", 12);
  });

  it.each(["0", "-1", "1.5", "", "invalid"])(
    "rejects an invalid session idle timeout of %j",
    (value) => {
      expect(() =>
        parseEnvironment({ ...validEnvironment, SESSION_TTL_HOURS: value }),
      ).toThrow(/SESSION_TTL_HOURS/);
    },
  );

  it("rejects invalid database URLs", () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        DATABASE_URL: "mysql://localhost/test",
      }),
    ).toThrow();
  });

  it("rejects an empty CORS allowlist", () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, CORS_ORIGINS: " , " }),
    ).toThrow("CORS_ORIGINS must contain at least one origin.");
  });
});
