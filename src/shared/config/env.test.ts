import { describe, expect, it } from "vitest";

import { parseEnvironment } from "./env.js";

const validEnvironment = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
  CORS_ORIGINS: "http://localhost:5173, https://example.com ",
};

describe("parseEnvironment", () => {
  // A default here would always beat the price table of the configured model.
  it.each(["", undefined])(
    "leaves the four AI prices unset when they are %j and defaults the spending limit",
    (value) => {
      const environment = parseEnvironment({
        ...validEnvironment,
        AI_PRICE_INPUT_PER_MTOK_MICROS: value,
        AI_PRICE_OUTPUT_PER_MTOK_MICROS: value,
        AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS: value,
        AI_PRICE_CACHE_READ_PER_MTOK_MICROS: value,
      });

      expect(environment.AI_PRICE_INPUT_PER_MTOK_MICROS).toBeUndefined();
      expect(environment.AI_PRICE_OUTPUT_PER_MTOK_MICROS).toBeUndefined();
      expect(environment.AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS).toBeUndefined();
      expect(environment.AI_PRICE_CACHE_READ_PER_MTOK_MICROS).toBeUndefined();
      expect(environment.AI_SPEND_LIMIT_MICROS).toBe(18_000_000);
      expect(environment.AI_RUN_RESERVE_MICROS).toBe(1_000_000);
      expect(environment.AI_TRIAGE_USER_LIMIT_PER_HOUR).toBe(10);
    },
  );

  it("accepts a reservation just below the spending limit", () => {
    expect(
      parseEnvironment({
        ...validEnvironment,
        AI_SPEND_LIMIT_MICROS: "100",
        AI_RUN_RESERVE_MICROS: "99",
      }),
    ).toMatchObject({ AI_RUN_RESERVE_MICROS: 99 });
  });

  // Otherwise no analysis could ever start, and every upload would be refused.
  it.each([
    { AI_SPEND_LIMIT_MICROS: "100", AI_RUN_RESERVE_MICROS: "100" },
    { AI_SPEND_LIMIT_MICROS: "100", AI_RUN_RESERVE_MICROS: "101" },
    { AI_SPEND_LIMIT_MICROS: "1000000" },
  ])("refuses a reservation that is not below the limit: %j", (values) => {
    expect(() => parseEnvironment({ ...validEnvironment, ...values })).toThrow(
      /AI_RUN_RESERVE_MICROS must be lower than AI_SPEND_LIMIT_MICROS/,
    );
  });

  it.each(["0", "-1", "NaN", "9007199254740992"])(
    "rejects an unsafe AI price or limit: %s",
    (invalid) => {
      for (const key of [
        "AI_PRICE_INPUT_PER_MTOK_MICROS",
        "AI_PRICE_OUTPUT_PER_MTOK_MICROS",
        "AI_PRICE_CACHE_WRITE_PER_MTOK_MICROS",
        "AI_PRICE_CACHE_READ_PER_MTOK_MICROS",
        "AI_SPEND_LIMIT_MICROS",
        "AI_RUN_RESERVE_MICROS",
        "AI_TRIAGE_USER_LIMIT_PER_HOUR",
      ]) {
        expect(() =>
          parseEnvironment({ ...validEnvironment, [key]: invalid }),
        ).toThrow();
      }
    },
  );

  it.each([
    [undefined, false],
    ["", false],
    ["false", false],
    ["true", true],
  ])("reads the triage switch %j as %s", (value, enabled) => {
    expect(
      parseEnvironment({ ...validEnvironment, AI_TRIAGE_ENABLED: value }),
    ).toMatchObject({ AI_TRIAGE_ENABLED: enabled });
  });

  it.each(["yes", "TRUE", "False", "1", "0", " true"])(
    "refuses to start with the triage switch %j",
    (value) => {
      expect(() =>
        parseEnvironment({ ...validEnvironment, AI_TRIAGE_ENABLED: value }),
      ).toThrow(/AI_TRIAGE_ENABLED/);
    },
  );

  describe("ERP order writes switch", () => {
    const orderSettings = {
      ERP_API_URL: "https://erp.example.test",
      ERP_API_KEY: "synthetic-erp-key",
      ORDER_PRICE_QUOTE_SECRET: "synthetic-quote-secret-with-32-characters",
    };

    // The three variables alone never create orders in the ERP (D64).
    it.each(["", undefined])(
      "keeps the writes off when the switch is %j, even with the three variables",
      (value) => {
        expect(
          parseEnvironment({
            ...validEnvironment,
            ...orderSettings,
            ERP_ORDER_WRITES: value,
          }),
        ).toHaveProperty("ERP_ORDER_WRITES", "off");
      },
    );

    it.each(["on", "off"])("reads the switch %j", (value) => {
      expect(
        parseEnvironment({
          ...validEnvironment,
          ...orderSettings,
          ERP_ORDER_WRITES: value,
        }),
      ).toHaveProperty("ERP_ORDER_WRITES", value);
    });

    it.each(["ON", "true", "1", "yes", " on"])(
      "refuses to start with the switch %j",
      (value) => {
        expect(() =>
          parseEnvironment({
            ...validEnvironment,
            ...orderSettings,
            ERP_ORDER_WRITES: value,
          }),
        ).toThrow(/ERP_ORDER_WRITES/);
      },
    );

    it.each(["ERP_API_URL", "ERP_API_KEY", "ORDER_PRICE_QUOTE_SECRET"])(
      "refuses to start with the writes on and no %s, naming it without any value",
      (missing) => {
        const input: Record<string, string> = {
          ...validEnvironment,
          ...orderSettings,
          ERP_ORDER_WRITES: "on",
        };
        input[missing] = "";

        let message = "";
        try {
          parseEnvironment(input);
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain("ERP_ORDER_WRITES=on requires");
        expect(message).toContain(missing);
        for (const value of Object.values(orderSettings)) {
          expect(message).not.toContain(value);
        }
      },
    );
  });

  it("parses defaults and a comma-separated CORS allowlist", () => {
    const environment = parseEnvironment(validEnvironment);

    expect(environment.SERVER_PORT).toBe(3001);
    expect(environment.corsOrigins).toEqual([
      "http://localhost:5173",
      "https://example.com",
    ]);
  });

  it("reads ERP synchronization settings from the server environment", () => {
    const syncSettings = {
      ERP_API_URL: "https://erp.example.test",
      ERP_API_KEY: "test-erp-key",
      SYNC_CRON_SECRET: "test-scheduler-secret-with-32-chars",
    };

    const environment = parseEnvironment({
      ...validEnvironment,
      ...syncSettings,
    });

    expect(environment).toMatchObject(syncSettings);
  });

  it.each([
    "https://erp.example.test",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
  ])("accepts the ERP address %s", (url) => {
    expect(
      parseEnvironment({ ...validEnvironment, ERP_API_URL: url }),
    ).toHaveProperty("ERP_API_URL", url);
  });

  it.each(["http://erp.example.com", "http://127.0.0.1.example.com"])(
    "rejects plain http for the ERP address %s",
    (url) => {
      expect(() =>
        parseEnvironment({ ...validEnvironment, ERP_API_URL: url }),
      ).toThrow(
        "ERP_API_URL must use https; http is allowed only for localhost",
      );
    },
  );

  it.each(["https://erp.example.test/api", "https://erp.example.test/v1/"])(
    "rejects an ERP address with a path, which the client would drop: %s",
    (url) => {
      expect(() =>
        parseEnvironment({ ...validEnvironment, ERP_API_URL: url }),
      ).toThrow("ERP_API_URL must not include a path");
    },
  );

  it("rejects a scheduler secret shorter than 32 characters without echoing it", () => {
    const secret = "s".repeat(31);

    expect(() =>
      parseEnvironment({ ...validEnvironment, SYNC_CRON_SECRET: secret }),
    ).toThrow("SYNC_CRON_SECRET must have at least 32 characters");
    expect(() =>
      parseEnvironment({ ...validEnvironment, SYNC_CRON_SECRET: secret }),
    ).not.toThrow(secret);
  });

  it("accepts a scheduler secret of 32 characters", () => {
    const secret = "s".repeat(32);

    expect(
      parseEnvironment({ ...validEnvironment, SYNC_CRON_SECRET: secret }),
    ).toHaveProperty("SYNC_CRON_SECRET", secret);
  });

  it("defaults the session idle timeout to two hours", () => {
    expect(parseEnvironment(validEnvironment)).toHaveProperty(
      "SESSION_TTL_HOURS",
      2,
    );
  });

  it("defaults the trusted proxy hop count to zero", () => {
    expect(parseEnvironment(validEnvironment)).toHaveProperty(
      "TRUST_PROXY_HOPS",
      0,
    );
  });

  it("defaults the trusted proxy hop count to zero in development", () => {
    expect(
      parseEnvironment({ ...validEnvironment, NODE_ENV: "development" }),
    ).toHaveProperty("TRUST_PROXY_HOPS", 0);
  });

  it.each([
    ["absent", {}],
    ["empty", { TRUST_PROXY_HOPS: "" }],
  ])("requires trusted proxy hops in production when %s", (_case, value) => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: "production",
        ...value,
      }),
    ).toThrow(/TRUST_PROXY_HOPS/);
  });

  it("names Railway in the missing trusted proxy hops message", () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, NODE_ENV: "production" }),
    ).toThrow(/such as 1 on Railway/);
  });

  it.each([
    ["0", 0],
    ["1", 1],
  ])(
    "accepts an explicit trusted proxy hop count of %s in production",
    (value, expected) => {
      expect(
        parseEnvironment({
          ...validEnvironment,
          NODE_ENV: "production",
          TRUST_PROXY_HOPS: value,
        }),
      ).toHaveProperty("TRUST_PROXY_HOPS", expected);
    },
  );

  it("parses a trusted proxy hop count", () => {
    expect(
      parseEnvironment({ ...validEnvironment, TRUST_PROXY_HOPS: "1" }),
    ).toHaveProperty("TRUST_PROXY_HOPS", 1);
  });

  it.each(["-1", "1.5", "invalid"])(
    "rejects invalid trusted proxy hops %j",
    (value) => {
      expect(() =>
        parseEnvironment({ ...validEnvironment, TRUST_PROXY_HOPS: value }),
      ).toThrow(/TRUST_PROXY_HOPS/);
    },
  );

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

  it.each([
    ["absent", {}],
    ["empty", { DATABASE_CONNECTION_TIMEOUT_MS: "" }],
  ])(
    "defaults the database connection wait to five seconds when %s",
    (_case, value) => {
      expect(
        parseEnvironment({ ...validEnvironment, ...value }),
      ).toHaveProperty("DATABASE_CONNECTION_TIMEOUT_MS", 5_000);
    },
  );

  it("parses a database connection wait in milliseconds", () => {
    expect(
      parseEnvironment({
        ...validEnvironment,
        DATABASE_CONNECTION_TIMEOUT_MS: "250",
      }),
    ).toHaveProperty("DATABASE_CONNECTION_TIMEOUT_MS", 250);
  });

  it.each(["0", "-1", "1.5", "invalid"])(
    "rejects a database connection wait of %j",
    (value) => {
      expect(() =>
        parseEnvironment({
          ...validEnvironment,
          DATABASE_CONNECTION_TIMEOUT_MS: value,
        }),
      ).toThrow(/DATABASE_CONNECTION_TIMEOUT_MS/);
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

  it.each([{}, { CONTRACT_NOTICE_WARNING_DAYS: "" }])(
    "defaults the contract notice warning window to 30 days (%j)",
    (extra) => {
      const environment = parseEnvironment({ ...validEnvironment, ...extra });

      expect(environment.CONTRACT_NOTICE_WARNING_DAYS).toBe(30);
    },
  );

  it("reads the contract notice warning window from the environment", () => {
    const environment = parseEnvironment({
      ...validEnvironment,
      CONTRACT_NOTICE_WARNING_DAYS: "45",
    });

    expect(environment.CONTRACT_NOTICE_WARNING_DAYS).toBe(45);
  });

  it.each(["0", "-1", "abc", "366"])(
    "rejects the contract notice warning window %s",
    (value) => {
      expect(() =>
        parseEnvironment({
          ...validEnvironment,
          CONTRACT_NOTICE_WARNING_DAYS: value,
        }),
      ).toThrow();
    },
  );
});
