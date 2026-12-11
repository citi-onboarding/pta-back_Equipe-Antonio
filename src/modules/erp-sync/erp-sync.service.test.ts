import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createErpClient } from "../../shared/erp/erp-client.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
} from "../../shared/erp/erp-request-error.js";
import {
  createErpSyncRepository,
  LeaseLostError,
  type PageCheckpoint,
} from "./erp-sync.repository.js";
import {
  createErpSyncService,
  type ErpListingClient,
  type ErpSyncStore,
} from "./erp-sync.service.js";

it("does not complete when changing pages omit an older customer", async () => {
  const start = Date.now();
  const observedCustomers: string[] = [];
  let checkpoint: PageCheckpoint | null = null;
  let requests = 0;
  let recordedOutcome: string | undefined;
  const customer = {
    codigo: "C0071",
    razaoSocial: "Synthetic Customer",
    cnpj: "00000000000191",
    cidade: "Recife",
    uf: "PE",
    segmento: "Revenda",
    limiteCreditoCentavos: 10_000,
    vendedor: "V01",
    dataCadastro: "2026-10-01",
    status: "ATIVO",
    atualizadoEm: "2026-11-24T12:00:00Z",
  };
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "synthetic-key",
    fetch: (input) => {
      const url = new URL(new Request(input).url);
      if (url.pathname !== "/v1/clientes") {
        return Promise.resolve(
          Response.json({
            dados: [],
            pagina: 1,
            tamanho: 1,
            total: 0,
            totalPaginas: 0,
          }),
        );
      }
      requests += 1;
      const data = {
        ...customer,
        codigo: requests === 1 ? "C0071" : requests === 3 ? "C0072" : "C0073",
      };
      const pageNumber = Number(url.searchParams.get("pagina"));
      return Promise.resolve(
        Response.json({
          dados: [data],
          pagina: pageNumber,
          tamanho: 1,
          total: requests === 1 ? 3 : 2,
          totalPaginas: requests === 1 ? 3 : 2,
        }),
      );
    },
  });
  const repository = {
    findStatus: () => Promise.resolve(null),
    acquireLease: () => Promise.resolve(true),
    openRun: () => Promise.resolve(1),
    findRecentSessionStart: () => Promise.resolve(null),
    releaseLease: () => Promise.resolve(),
    findSyncState: () => Promise.resolve(checkpoint),
    saveCustomers: (
      items: readonly { codigo: string }[],
      next: PageCheckpoint,
    ) => {
      observedCustomers.push(...items.map((item) => item.codigo));
      checkpoint = next;
      return Promise.resolve();
    },
    saveProducts: () => Promise.resolve(),
    saveReceivables: () => Promise.resolve(),
    recordOutcome: (outcome: { outcome: string }) => {
      recordedOutcome = outcome.outcome;
      return Promise.resolve();
    },
  } as unknown as ErpSyncStore;
  const service = createErpSyncService({
    client,
    repository,
    now: () => start,
    maxDurationMs: 290_000,
    overlapMs: 1_000,
    pageSize: 1,
  });

  expect(await service.run()).toEqual({ status: "interrupted" });
  expect(requests).toBe(2);
  expect(observedCustomers).toEqual(["C0071"]);
  expect(recordedOutcome).toBe("interrupted");
  expect(checkpoint).toMatchObject({
    nextPage: 1,
    updatedSince: null,
    completedSince: null,
    scanTotal: null,
  });

  expect(await service.run()).toEqual({ status: "completed" });
  expect(observedCustomers).toEqual(["C0071", "C0072", "C0073"]);
});

function syntheticCustomer(code: string) {
  return {
    codigo: code,
    razaoSocial: "Synthetic Customer",
    cnpj: "00000000000191",
    cidade: "Recife",
    uf: "PE",
    segmento: "Revenda",
    limiteCreditoCentavos: 10_000,
    vendedor: "V01",
    dataCadastro: "2026-10-01",
    status: "ATIVO",
    atualizadoEm: "2026-11-24T12:00:00Z",
  };
}

/** An ERP that answers every request at once, except one page that never does. */
function erpStallingAt(path: string, stalledPage: number): typeof fetch {
  return (input, init) => {
    const url = new URL(new Request(input).url);
    const page = Number(url.searchParams.get("pagina"));
    if (url.pathname === path && page === stalledPage) {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason as Error);
        });
      });
    }
    return Promise.resolve(
      Response.json(
        url.pathname === "/v1/clientes"
          ? {
              ...emptyPage(page),
              dados: [syntheticCustomer(`C${String(page)}`)],
              total: 2,
              totalPaginas: 2,
            }
          : emptyPage(page),
      ),
    );
  };
}

/** Runs a round with the real ERP client and a fake clock, past its deadline. */
async function runPastDeadline(
  transport: typeof fetch,
  repository: ErpSyncStore,
) {
  vi.useFakeTimers();
  try {
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic-key",
      fetch: transport,
    });
    const result = round(client, repository).run();
    await vi.advanceTimersByTimeAsync(290_000);
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

it("reports interrupted when the deadline cuts a request after saved pages", async () => {
  let checkpoint: PageCheckpoint | undefined;
  const repository = store({
    saveCustomers: (_items: unknown, next: PageCheckpoint) => {
      checkpoint = next;
      return Promise.resolve();
    },
  });

  expect(
    await runPastDeadline(erpStallingAt("/v1/clientes", 2), repository),
  ).toEqual({ status: "interrupted" });
  expect(checkpoint?.nextPage).toBe(2);
});

it.each([
  { saved: "nothing", path: "/v1/clientes", expected: [] },
  {
    saved: "only customers",
    path: "/v1/produtos",
    expected: ["customers", "customers"],
  },
  {
    saved: "only customers and products",
    path: "/v1/titulos",
    expected: ["customers", "customers", "products"],
  },
])(
  "fails as a timeout when the first request to $path stalls with $saved saved",
  async ({ path, expected }) => {
    const saved: string[] = [];
    const save = (resource: string) => () => {
      saved.push(resource);
      return Promise.resolve();
    };
    const repository = store({
      saveCustomers: save("customers"),
      saveProducts: save("products"),
      saveReceivables: save("receivables"),
    });

    expect(await runPastDeadline(erpStallingAt(path, 1), repository)).toEqual({
      status: "failed",
      kind: "timeout",
    });
    expect(saved).toEqual(expected);
  },
);

// On Linux the abort timer can fire a millisecond before the clock reaches the
// deadline.
it("reports interrupted when the request is cut just before the clock reaches the deadline", async () => {
  const startedAt = Date.parse("2026-11-26T12:00:00Z");
  let clock = startedAt;
  const client = listingClient({
    listCustomers: (query: { page: number }) => {
      if (query.page === 1) {
        return Promise.resolve({
          ...emptyPage(query.page),
          dados: [syntheticCustomer("C0001")],
          total: 2,
          totalPaginas: 2,
        });
      }
      clock = startedAt + 289_999;
      return Promise.reject(
        new ErpRequestError("Synthetic deadline cut.", {
          kind: "timeout",
          status: undefined,
          retryAfterMs: undefined,
        }),
      );
    },
  });

  expect(await round(client, store(), () => clock).run()).toEqual({
    status: "interrupted",
  });
});

const syntheticReceivable = {
  numero: 1,
  cliente: "C0001",
  pedidoErp: 1,
  parcela: "1/1",
  valorCentavos: 10_000,
  emissao: "2026-10-01",
  vencimento: "2026-11-01",
  pagamento: null,
  status: "EM_ABERTO",
  atualizadoEm: "2026-11-24T12:00:00Z",
};

it.each([
  {
    path: "/v1/clientes",
    item: syntheticCustomer("C0001"),
    field: "limiteCreditoCentavos",
    value: 2_147_483_648,
    savedBefore: [],
  },
  {
    path: "/v1/titulos",
    item: syntheticReceivable,
    field: "valorCentavos",
    value: -2_147_483_649,
    savedBefore: ["customers", "products"],
  },
])(
  "rejects an integer outside the stored range from $path without saving or quoting it",
  async ({ path, item, field, value, savedBefore }) => {
    const saved: string[] = [];
    const outcomes: unknown[] = [];
    const entries: LogEntry[] = [];
    const save = (resource: string) => () => {
      saved.push(resource);
      return Promise.resolve();
    };
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic-key",
      fetch: (input) => {
        const url = new URL(new Request(input).url);
        const data = url.pathname === path ? [{ ...item, [field]: value }] : [];
        return Promise.resolve(
          Response.json({
            dados: data,
            pagina: 1,
            tamanho: 1,
            total: data.length,
            totalPaginas: data.length,
          }),
        );
      },
    });
    const service = createErpSyncService({
      client,
      repository: store({
        saveCustomers: save("customers"),
        saveProducts: save("products"),
        saveReceivables: save("receivables"),
        recordOutcome: (outcome: unknown) => {
          outcomes.push(outcome);
          return Promise.resolve();
        },
      }),
      now: Date.now,
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
      log: recordingLog(entries),
    });

    expect(await service.run()).toEqual({
      status: "failed",
      kind: "invalid_payload",
    });
    expect(saved).toEqual(savedBefore);
    expect(entries.map((entry) => entry.fields.event)).toEqual([
      "round_failed",
    ]);
    expect(outcomes).toHaveLength(1);
    expect(JSON.stringify({ entries, outcomes })).not.toContain(
      String(Math.abs(value)),
    );
  },
);

function emptyPage(page = 1) {
  return { dados: [], pagina: page, tamanho: 1, total: 0, totalPaginas: 0 };
}

function listingClient(
  overrides: Record<string, unknown> = {},
): ErpListingClient {
  const list = (query: { page: number }) =>
    Promise.resolve(emptyPage(query.page));
  return {
    listCustomers: list,
    listProducts: list,
    listReceivables: list,
    ...overrides,
  };
}

function store(overrides: Record<string, unknown> = {}): ErpSyncStore {
  return {
    findStatus: () => Promise.resolve(null),
    acquireLease: () => Promise.resolve(true),
    openRun: () => Promise.resolve(1),
    findRecentSessionStart: () => Promise.resolve(null),
    releaseLease: () => Promise.resolve(),
    findSyncState: () => Promise.resolve(null),
    saveCustomers: () => Promise.resolve(),
    saveProducts: () => Promise.resolve(),
    saveReceivables: () => Promise.resolve(),
    recordOutcome: () => Promise.resolve(),
    ...overrides,
  };
}

function round(
  client: ErpListingClient,
  repository: ErpSyncStore,
  now = Date.now,
) {
  return createErpSyncService({
    client,
    repository,
    now,
    maxDurationMs: 290_000,
    overlapMs: 1_000,
    pageSize: 1,
  });
}

it.each([
  { name: "a later page", nextPage: 2, scanTotal: 2 },
  { name: "page one after drift", nextPage: 1, scanTotal: null },
])(
  "resumes pending receivables from $name before new scans",
  async ({ nextPage, scanTotal }) => {
    const previous = new Date("2026-11-24T12:00:00Z");
    const requests: string[] = [];
    const client = listingClient({
      listCustomers: (query: { page: number }) => {
        requests.push(`customers:${String(query.page)}`);
        return Promise.resolve(emptyPage(query.page));
      },
      listProducts: (query: { page: number }) => {
        requests.push(`products:${String(query.page)}`);
        return Promise.resolve(emptyPage(query.page));
      },
      listReceivables: (query: { page: number; updatedSince?: string }) => {
        requests.push(
          `receivables:${String(query.page)}:${String(query.updatedSince)}`,
        );
        return Promise.resolve({
          ...emptyPage(query.page),
          total: 2,
          totalPaginas: 2,
        });
      },
    });
    const repository = store({
      findSyncState: (resource: string) =>
        Promise.resolve(
          resource === "receivables"
            ? {
                resource,
                updatedSince: previous,
                nextPage,
                completedSince: previous,
                activeStartedAt: previous,
                scanTotal,
              }
            : null,
        ),
    });

    expect(await round(client, repository).run()).toEqual({
      status: "completed",
    });
    expect(requests).toEqual([
      ...(nextPage === 1 ? [`receivables:1:${previous.toISOString()}`] : []),
      `receivables:2:${previous.toISOString()}`,
      "customers:1",
      "products:1",
    ]);
  },
);

it("reads every customer without a modification filter after a completed round", async () => {
  const previous = new Date("2026-11-24T12:00:00Z");
  const requests: string[] = [];
  const customerCheckpoints: PageCheckpoint[] = [];
  const recordingList =
    (resource: string) => (query: { page: number; updatedSince?: string }) => {
      requests.push(
        `${resource}:${String(query.page)}:${String(query.updatedSince)}`,
      );
      return Promise.resolve(emptyPage(query.page));
    };
  const client = listingClient({
    listCustomers: recordingList("customers"),
    listProducts: recordingList("products"),
    listReceivables: recordingList("receivables"),
  });
  const repository = store({
    findSyncState: (resource: string) =>
      Promise.resolve({
        resource,
        updatedSince: previous,
        nextPage: 1,
        completedSince: previous,
        activeStartedAt: null,
        scanTotal: null,
      }),
    saveCustomers: (_items: readonly unknown[], checkpoint: PageCheckpoint) => {
      customerCheckpoints.push(checkpoint);
      return Promise.resolve();
    },
  });

  expect(await round(client, repository).run()).toEqual({
    status: "completed",
  });
  expect(requests).toEqual([
    "customers:1:undefined",
    `products:1:${previous.toISOString()}`,
    `receivables:1:${previous.toISOString()}`,
  ]);
  expect(customerCheckpoints).toEqual([
    expect.objectContaining({ nextPage: 1, updatedSince: null }),
  ]);
});

it("restarts a resumed scan whose listing total changed since the saved page", async () => {
  const previous = new Date("2026-11-24T12:00:00Z");
  const requests: string[] = [];
  const saved: { codes: string[]; checkpoint: PageCheckpoint }[] = [];
  let recordedOutcome: string | undefined;
  const client = listingClient({
    listCustomers: (query: { page: number }) => {
      requests.push(`customers:${String(query.page)}`);
      return Promise.resolve({
        dados: [{ codigo: "C0073" }],
        pagina: query.page,
        tamanho: 1,
        total: 2,
        totalPaginas: 2,
      });
    },
  });
  const repository = store({
    findSyncState: (resource: string) =>
      Promise.resolve(
        resource === "customers"
          ? {
              resource,
              updatedSince: null,
              nextPage: 2,
              completedSince: previous,
              activeStartedAt: previous,
              scanTotal: 3,
            }
          : null,
      ),
    saveCustomers: (
      items: readonly { codigo: string }[],
      checkpoint: PageCheckpoint,
    ) => {
      saved.push({ codes: items.map((item) => item.codigo), checkpoint });
      return Promise.resolve();
    },
    recordOutcome: (outcome: { outcome: string }) => {
      recordedOutcome = outcome.outcome;
      return Promise.resolve();
    },
  });

  expect(await round(client, repository).run()).toEqual({
    status: "interrupted",
  });
  expect(requests).toEqual(["customers:2"]);
  expect(saved).toEqual([
    {
      codes: [],
      checkpoint: {
        nextPage: 1,
        updatedSince: null,
        completedSince: previous,
        activeStartedAt: previous,
        scanTotal: null,
      },
    },
  ]);
  expect(recordedOutcome).toBe("interrupted");
});

it("replays a legacy pending scan from page one with its original filter", async () => {
  const previous = new Date("2026-11-24T12:00:00Z");
  const queries: { page: number; updatedSince?: string }[] = [];
  const client = listingClient({
    listReceivables: (query: { page: number; updatedSince?: string }) => {
      queries.push(query);
      return Promise.resolve({
        ...emptyPage(query.page),
        total: 2,
        totalPaginas: 2,
      });
    },
  });
  const repository = store({
    findSyncState: (resource: string) =>
      Promise.resolve(
        resource === "receivables"
          ? {
              resource,
              updatedSince: previous,
              nextPage: 2,
              completedSince: previous,
              activeStartedAt: previous,
              scanTotal: null,
            }
          : null,
      ),
  });

  expect(await round(client, repository).run()).toEqual({
    status: "completed",
  });
  expect(queries.map(({ page }) => page)).toEqual([1, 2]);
  expect(queries.map(({ updatedSince }) => updatedSince)).toEqual([
    previous.toISOString(),
    previous.toISOString(),
  ]);
});

it("checks a cooldown recorded while acquiring the lease and releases the lease", async () => {
  const start = Date.now();
  const until = new Date(start + 600_000);
  let cooldown: Date | null = null;
  let requests = 0;
  let releases = 0;
  const client = listingClient({
    listCustomers: () => {
      requests += 1;
      return Promise.resolve(emptyPage());
    },
  });
  const repository = store({
    findStatus: () =>
      Promise.resolve(cooldown ? { cooldownUntil: cooldown } : null),
    acquireLease: () => {
      cooldown = until;
      return Promise.resolve(true);
    },
    releaseLease: () => {
      releases += 1;
      return Promise.resolve();
    },
  });

  expect(await round(client, repository, () => start).run()).toEqual({
    status: "cooling_down",
    until,
  });
  expect(requests).toBe(0);
  expect(releases).toBe(1);
});

it("caps the wait of a session start after a run dated in the future", async () => {
  const start = Date.now();
  let requests = 0;
  let releases = 0;
  const client = listingClient({
    listCustomers: () => {
      requests += 1;
      return Promise.resolve(emptyPage());
    },
  });
  // A session run started by an instance whose clock is 10 minutes ahead.
  const repository = store({
    findRecentSessionStart: () =>
      Promise.resolve({ startedAt: new Date(start + 600_000) }),
    releaseLease: () => {
      releases += 1;
      return Promise.resolve();
    },
  });

  expect(await round(client, repository, () => start).run(true)).toEqual({
    status: "session_rate_limited",
    retryAfter: 300,
  });
  expect(requests).toBe(0);
  expect(releases).toBe(1);
});

it.each([
  {
    name: "ERP unavailability",
    error: new ErpRequestError("ERP temporarily unavailable.", {
      kind: "unavailable",
      status: 503,
      retryAfterMs: undefined,
    }),
  },
  { name: "a transport failure", error: new TypeError("fetch failed") },
])("retries $name without saving an unsuccessful page", async ({ error }) => {
  let calls = 0;
  let savedPages = 0;
  const client = listingClient({
    listCustomers: (query: { page: number }) => {
      calls += 1;
      if (calls === 1) return Promise.reject(error);
      return Promise.resolve(emptyPage(query.page));
    },
  });
  const repository = store({
    saveCustomers: () => {
      savedPages += 1;
      return Promise.resolve();
    },
  });

  expect(await round(client, repository).run()).toEqual({
    status: "completed",
  });
  expect(calls).toBe(2);
  expect(savedPages).toBe(1);
});

it.each([502, 504])(
  "retries a listing after HTTP %i from the ERP host within the round",
  async (status) => {
    let clock = 1_000_000;
    let customerRequests = 0;
    const waits: number[] = [];
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic-key",
      now: () => clock,
      fetch: (input) => {
        const url = new URL(new Request(input).url);
        if (url.pathname === "/v1/clientes") {
          customerRequests += 1;
          if (customerRequests === 1) {
            return Promise.resolve(new Response(null, { status }));
          }
        }
        return Promise.resolve(
          Response.json(emptyPage(Number(url.searchParams.get("pagina")))),
        );
      },
    });
    const service = createErpSyncService({
      client,
      repository: store(),
      now: () => clock,
      wait: (ms: number) => {
        waits.push(ms);
        clock += ms;
        return Promise.resolve();
      },
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
    });

    expect(await service.run()).toEqual({ status: "completed" });
    expect(customerRequests).toBe(2);
    expect(waits).toEqual([1_000]);
  },
);

it("waits for an advertised transient retry delay within the round budget", async () => {
  let clock = 1_000_000;
  let calls = 0;
  const waits: number[] = [];
  const client = listingClient({
    listCustomers: (query: { page: number }) => {
      calls += 1;
      if (calls === 1) {
        return Promise.reject(
          new ErpRequestError("ERP temporarily unavailable.", {
            kind: "unavailable",
            status: 503,
            retryAfterMs: 2_000,
          }),
        );
      }
      return Promise.resolve(emptyPage(query.page));
    },
  });
  const options = {
    client,
    repository: store(),
    now: () => clock,
    wait: (ms: number) => {
      waits.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    maxDurationMs: 5_000,
    overlapMs: 1_000,
    pageSize: 1,
  };

  expect(await createErpSyncService(options).run()).toEqual({
    status: "completed",
  });
  expect(calls).toBe(2);
  expect(waits).toEqual([2_000]);
});

it("retains an HTTP-date cooldown across service invocations", async () => {
  const start = Date.parse("2026-11-25T12:00:00Z");
  const until = new Date(start + 600_000);
  let clock = start;
  let requests = 0;
  let cooldown: Date | null = null;
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    now: () => clock,
    fetch: () => {
      requests += 1;
      return Promise.resolve(
        requests === 1
          ? new Response(null, {
              status: 429,
              headers: { "Retry-After": until.toUTCString() },
            })
          : Response.json(emptyPage()),
      );
    },
  });
  const repository = store({
    findStatus: () =>
      Promise.resolve(cooldown ? { cooldownUntil: cooldown } : null),
    recordOutcome: (outcome: { cooldownUntil?: Date }) => {
      cooldown = outcome.cooldownUntil ?? null;
      return Promise.resolve();
    },
  });
  const service = round(client, repository, () => clock);

  expect(await service.run()).toEqual({
    status: "failed",
    kind: "rate_limited",
  });
  expect(cooldown).toEqual(until);
  expect(requests).toBe(1);

  clock = start + 60_000;
  expect(await service.run()).toEqual({ status: "cooling_down", until });
  expect(requests).toBe(1);

  clock = until.getTime();
  expect(await service.run()).toEqual({ status: "completed" });
  expect(requests).toBe(4);
});

it("records a rate limit without an invalid cooldown for an excessive delay", async () => {
  const start = Date.parse("2026-11-25T12:00:00Z");
  let recordedOutcome: unknown;
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    now: () => start,
    fetch: () =>
      Promise.resolve(
        new Response(null, {
          status: 429,
          headers: { "Retry-After": "9".repeat(400) },
        }),
      ),
  });
  const repository = store({
    recordOutcome: (outcome: unknown) => {
      recordedOutcome = outcome;
      return Promise.resolve();
    },
  });

  expect(await round(client, repository, () => start).run()).toEqual({
    status: "failed",
    kind: "rate_limited",
  });
  expect(recordedOutcome).toMatchObject({
    outcome: "failed",
    failureKind: "rate_limited",
  });
  expect(recordedOutcome).not.toHaveProperty("cooldownUntil");
});

it("caps an advertised cooldown at 24 hours", async () => {
  const start = Date.parse("2026-11-25T12:00:00Z");
  let recordedOutcome: unknown;
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    now: () => start,
    fetch: () =>
      Promise.resolve(
        new Response(null, {
          status: 429,
          headers: { "Retry-After": "31536000" },
        }),
      ),
  });
  const repository = store({
    recordOutcome: (outcome: unknown) => {
      recordedOutcome = outcome;
      return Promise.resolve();
    },
  });

  expect(await round(client, repository, () => start).run()).toEqual({
    status: "failed",
    kind: "rate_limited",
  });
  expect(recordedOutcome).toMatchObject({
    cooldownUntil: new Date(start + 24 * 60 * 60 * 1000),
  });
});

interface LogEntry {
  level: "info" | "warn";
  fields: Record<string, unknown>;
  message: string;
}

function recordingLog(entries: LogEntry[]) {
  return {
    info: (fields: Record<string, unknown>, message: string) => {
      entries.push({ level: "info", fields, message });
    },
    warn: (fields: Record<string, unknown>, message: string) => {
      entries.push({ level: "warn", fields, message });
    },
  };
}

/** Stands in for a Prisma error whose message quotes record data. */
class PrismaClientKnownRequestError extends Error {
  override readonly name = "PrismaClientKnownRequestError";
  readonly code = "P2002";
}

function erpAnswering(status: number, clock: () => number): ErpListingClient {
  return createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "synthetic-key",
    now: clock,
    fetch: () =>
      Promise.resolve(
        Response.json(
          { title: "Rejected", detail: "sent with synthetic-key" },
          { status },
        ),
      ),
  });
}

it.each([
  {
    name: "the ERP rejects the team key",
    client: (clock: () => number) => erpAnswering(401, clock),
    repository: () => store(),
    expected: {
      kind: "rejected_credentials",
      errorName: "ErpRequestError",
      httpStatus: 401,
      message: "ERP customer listing failed with HTTP 401.",
    },
  },
  {
    name: "the ERP answers an undocumented status",
    client: (clock: () => number) => erpAnswering(500, clock),
    repository: () => store(),
    expected: {
      kind: "unexpected",
      errorName: "ErpUnexpectedStatusError",
      httpStatus: 500,
      message: "ERP customer listing failed with HTTP 500.",
    },
  },
  {
    name: "the ERP answers another page",
    client: () =>
      listingClient({
        listCustomers: () => Promise.resolve(emptyPage(2)),
      }),
    repository: () => store(),
    expected: {
      kind: "unexpected",
      errorName: "ErpPaginationError",
      message: "ERP pagination is inconsistent.",
    },
  },
  {
    name: "the database rejects a page",
    client: () => listingClient(),
    repository: () =>
      store({
        saveCustomers: () =>
          Promise.reject(
            new PrismaClientKnownRequestError(
              "Unique constraint failed for CNPJ 12.345.678/0001-90",
            ),
          ),
      }),
    expected: {
      kind: "unexpected",
      errorName: "PrismaClientKnownRequestError",
      errorCode: "P2002",
    },
  },
  {
    name: "the connection to the ERP keeps failing",
    client: () =>
      listingClient({
        listCustomers: () =>
          Promise.reject(
            new TypeError("fetch failed", {
              cause: Object.assign(new Error("connect refused"), {
                code: "ECONNREFUSED",
              }),
            }),
          ),
      }),
    repository: () => store(),
    expected: {
      kind: "unexpected",
      errorName: "TypeError",
      causeCode: "ECONNREFUSED",
    },
  },
])(
  "logs a failed round when $name, with safe details only",
  async ({ client, repository, expected }) => {
    let clock = 1_000_000;
    const entries: LogEntry[] = [];
    const service = createErpSyncService({
      client: client(() => clock),
      repository: repository(),
      now: () => clock,
      wait: (ms: number) => {
        clock += ms;
        return Promise.resolve();
      },
      log: recordingLog(entries),
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
    });

    expect(await service.run()).toMatchObject({ status: "failed" });

    expect(entries).toEqual([
      {
        level: "warn",
        fields: {
          event: "round_failed",
          durationMs: expect.any(Number) as number,
          ...expected,
        },
        message: "ERP synchronization round failed",
      },
    ]);
    const logged = JSON.stringify(entries);
    expect(logged).not.toContain("synthetic-key");
    expect(logged).not.toContain("12.345.678/0001-90");
  },
);

it.each([
  { status: "completed", acquired: true },
  { status: "already_running", acquired: false },
])("logs a round that ends as $status", async ({ status, acquired }) => {
  const entries: LogEntry[] = [];
  const service = createErpSyncService({
    client: listingClient(),
    repository: store({ acquireLease: () => Promise.resolve(acquired) }),
    now: Date.now,
    log: recordingLog(entries),
    maxDurationMs: 290_000,
    overlapMs: 1_000,
    pageSize: 1,
  });

  expect(await service.run()).toEqual({ status });

  expect(entries).toEqual([
    {
      level: "info",
      fields: {
        event: "round_finished",
        status,
        durationMs: expect.any(Number) as number,
      },
      message: "ERP synchronization round finished",
    },
  ]);
});

it("logs and rethrows an error raised before the round has a result", async () => {
  const entries: LogEntry[] = [];
  // The repository's clock is past every deadline, so its first read fails
  // before touching the database.
  const repository = createErpSyncRepository(
    {} as never,
    () => Number.MAX_SAFE_INTEGER,
  );
  const service = createErpSyncService({
    client: listingClient(),
    repository,
    now: Date.now,
    log: recordingLog(entries),
    maxDurationMs: 290_000,
    overlapMs: 1_000,
    pageSize: 1,
  });

  await expect(service.run()).rejects.toThrow(
    "ERP sync database deadline exceeded.",
  );

  expect(entries).toEqual([
    {
      level: "warn",
      fields: {
        event: "round_error",
        durationMs: expect.any(Number) as number,
        errorName: "SyncDeadlineError",
        message: "ERP sync database deadline exceeded.",
      },
      message: "ERP synchronization round raised an error",
    },
  ]);
});

it("keeps the round result when the lease cannot be released", async () => {
  const entries: LogEntry[] = [];
  const service = createErpSyncService({
    client: listingClient(),
    repository: store({
      releaseLease: () =>
        Promise.reject(new Error("timeout exceeded when trying to connect")),
    }),
    now: Date.now,
    log: recordingLog(entries),
    maxDurationMs: 290_000,
    overlapMs: 1_000,
    pageSize: 1,
  });

  expect(await service.run()).toEqual({ status: "completed" });

  expect(entries).toContainEqual({
    level: "warn",
    fields: {
      event: "lease_release_failed",
      errorName: "Error",
      message: "timeout exceeded when trying to connect",
    },
    message: "ERP synchronization lease was not released",
  });
});

describe("synchronization run record", () => {
  const start = Date.parse("2026-11-28T14:00:00Z");

  interface Close {
    outcome: { outcome: string; failureKind?: string };
    run: unknown;
  }

  function recordingStore(
    events: string[],
    overrides: Record<string, unknown> = {},
  ) {
    const closes: Close[] = [];
    const saves: { resource: string; count: number; runId: unknown }[] = [];
    const save =
      (resource: string) =>
      (
        items: readonly unknown[],
        _checkpoint: unknown,
        _lease: unknown,
        _deadlineMs: unknown,
        runId: unknown,
      ) => {
        saves.push({ resource, count: items.length, runId });
        return Promise.resolve();
      };
    const repository = store({
      findStatus: () => {
        events.push("status");
        return Promise.resolve(null);
      },
      acquireLease: () => {
        events.push("lease");
        return Promise.resolve(true);
      },
      openRun: (startedAt: Date) => {
        events.push(`open:${startedAt.toISOString()}`);
        return Promise.resolve(41);
      },
      saveCustomers: save("customers"),
      saveProducts: save("products"),
      saveReceivables: save("receivables"),
      recordOutcome: (
        outcome: Close["outcome"],
        _lease: unknown,
        _deadlineMs: unknown,
        run: unknown,
      ) => {
        closes.push({ outcome, run });
        return Promise.resolve();
      },
      ...overrides,
    });
    return { repository, closes, saves };
  }

  function customersPage(query: { page: number }) {
    return Promise.resolve({
      dados: [syntheticCustomer("C0501")],
      pagina: query.page,
      tamanho: 1,
      total: 1,
      totalPaginas: 1,
    });
  }

  function service(
    client: ErpListingClient,
    repository: ErpSyncStore,
    clock: { now: number } = { now: start },
  ) {
    return createErpSyncService({
      client,
      repository,
      now: () => clock.now,
      wait: (ms: number) => {
        clock.now += ms;
        return Promise.resolve();
      },
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
    });
  }

  it("opens the record after the lease and the locked cooldown check, before the first ERP request", async () => {
    const events: string[] = [];
    const { repository } = recordingStore(events);
    const client = listingClient({
      listCustomers: (query: { page: number }) => {
        events.push("erp:customers");
        return customersPage(query);
      },
    });

    await service(client, repository).run();

    expect(events.slice(0, 5)).toEqual([
      "status",
      "lease",
      "status",
      `open:${new Date(start).toISOString()}`,
      "erp:customers",
    ]);
  });

  it("closes the record of a completed round and counts its pages under the record", async () => {
    const { repository, closes, saves } = recordingStore([]);
    const client = listingClient({ listCustomers: customersPage });

    expect(await service(client, repository).run()).toEqual({
      status: "completed",
    });

    expect(closes).toEqual([
      {
        outcome: { outcome: "completed", at: new Date(start) },
        run: { id: 41, rateLimitWaits: 0, outageRetries: 0 },
      },
    ]);
    expect(saves).toContainEqual({
      resource: "customers",
      count: 1,
      runId: 41,
    });
  });

  it("closes the record of a round that runs out of time", async () => {
    const clock = { now: start };
    const cutAt = start + 300_000;
    const saved: { count: number; runId: unknown }[] = [];
    const { repository, closes } = recordingStore([], {
      saveCustomers: (
        items: readonly unknown[],
        _checkpoint: unknown,
        _lease: unknown,
        _deadlineMs: unknown,
        runId: unknown,
      ) => {
        saved.push({ count: items.length, runId });
        clock.now = cutAt;
        return Promise.resolve();
      },
    });
    const client = listingClient({ listCustomers: customersPage });

    expect(await service(client, repository, clock).run()).toEqual({
      status: "interrupted",
    });
    // The page saved before the cut is counted under the record, and the
    // interrupted close carries no failure code and no HTTP status.
    expect(saved).toEqual([{ count: 1, runId: 41 }]);
    expect(closes).toEqual([
      {
        outcome: { outcome: "interrupted", at: new Date(cutAt) },
        run: { id: 41, rateLimitWaits: 0, outageRetries: 0 },
      },
    ]);
  });

  it("counts the rate-limit waits of the ERP client and of the round", async () => {
    let calls = 0;
    const { repository, closes } = recordingStore([]);
    const client = listingClient({
      listCustomers: (query: {
        page: number;
        onRetry?: (kind: string) => void;
      }) => {
        calls += 1;
        if (calls === 1) {
          query.onRetry?.("rate_limited");
          return Promise.reject(
            new ErpRequestError("ERP quota reached.", {
              kind: "rate_limited",
              status: 429,
              retryAfterMs: 1_000,
            }),
          );
        }
        return customersPage(query);
      },
    });

    expect(await service(client, repository).run()).toEqual({
      status: "completed",
    });
    expect(closes).toMatchObject([
      {
        outcome: { outcome: "completed" },
        run: { id: 41, rateLimitWaits: 2, outageRetries: 0 },
      },
    ]);
  });

  it("counts the outage retries of the ERP client and of the round", async () => {
    let calls = 0;
    const { repository, closes } = recordingStore([]);
    const client = listingClient({
      listCustomers: (query: {
        page: number;
        onRetry?: (kind: string) => void;
      }) => {
        calls += 1;
        if (calls === 1) {
          query.onRetry?.("unavailable");
          return Promise.reject(
            new ErpRequestError("ERP unavailable.", {
              kind: "unavailable",
              status: 503,
              retryAfterMs: undefined,
            }),
          );
        }
        if (calls === 2) return Promise.reject(new TypeError("fetch failed"));
        return customersPage(query);
      },
    });

    expect(await service(client, repository).run()).toEqual({
      status: "completed",
    });
    expect(closes).toMatchObject([
      {
        outcome: { outcome: "completed" },
        run: { id: 41, rateLimitWaits: 0, outageRetries: 3 },
      },
    ]);
  });

  it.each([
    {
      name: "a rate limit outlives the round",
      error: () =>
        new ErpRequestError("ERP quota reached.", {
          kind: "rate_limited",
          status: 429,
          retryAfterMs: 36_000_000,
        }),
      kind: "rate_limited",
      run: {
        id: 41,
        rateLimitWaits: 0,
        outageRetries: 0,
        failureHttpStatus: 429,
      },
    },
    {
      name: "an outage persists through every retry",
      error: () =>
        new ErpRequestError("ERP unavailable.", {
          kind: "unavailable",
          status: 503,
          retryAfterMs: undefined,
        }),
      kind: "unavailable",
      run: {
        id: 41,
        rateLimitWaits: 0,
        outageRetries: 2,
        failureHttpStatus: 503,
      },
    },
    {
      name: "the ERP answers an undocumented server error",
      error: () =>
        new ErpUnexpectedStatusError(
          "ERP customer listing failed with HTTP 500.",
          500,
        ),
      kind: "unexpected",
      run: {
        id: 41,
        rateLimitWaits: 0,
        outageRetries: 0,
        failureHttpStatus: 500,
      },
    },
    {
      name: "a page cannot be saved",
      error: undefined,
      kind: "unexpected",
      run: { id: 41, rateLimitWaits: 0, outageRetries: 0 },
    },
  ])(
    "closes the record as failed with a fixed code when $name",
    async ({ error, kind, run }) => {
      const { repository, closes } = recordingStore(
        [],
        error === undefined
          ? {
              saveCustomers: () => Promise.reject(new Error("db write failed")),
            }
          : {},
      );
      const client = listingClient({
        listCustomers: (query: { page: number }) =>
          error === undefined ? customersPage(query) : Promise.reject(error()),
      });

      expect(await service(client, repository).run()).toEqual({
        status: "failed",
        kind,
      });
      expect(closes).toHaveLength(1);
      expect(closes[0]?.outcome).toMatchObject({
        outcome: "failed",
        failureKind: kind,
      });
      expect(closes[0]?.run).toEqual(run);
    },
  );

  it("does not count the records of a page discarded on a scan restart", async () => {
    const previous = new Date("2026-11-24T12:00:00Z");
    const { repository, saves } = recordingStore([], {
      findSyncState: (resource: string) =>
        Promise.resolve(
          resource === "customers"
            ? {
                resource,
                updatedSince: null,
                nextPage: 2,
                completedSince: previous,
                activeStartedAt: previous,
                scanTotal: 3,
              }
            : null,
        ),
    });
    const client = listingClient({
      listCustomers: (query: { page: number }) =>
        Promise.resolve({
          dados: [syntheticCustomer("C0073")],
          pagina: query.page,
          tamanho: 1,
          total: 2,
          totalPaginas: 2,
        }),
    });

    expect(await service(client, repository).run()).toEqual({
      status: "interrupted",
    });
    expect(saves).toEqual([{ resource: "customers", count: 0, runId: 41 }]);
  });

  it.each([
    {
      name: "a cooldown is active before the lease",
      overrides: () => ({
        findStatus: () =>
          Promise.resolve({ cooldownUntil: new Date(start + 60_000) }),
      }),
      status: "cooling_down",
    },
    {
      name: "another round holds the lease",
      overrides: () => ({ acquireLease: () => Promise.resolve(false) }),
      status: "already_running",
    },
    {
      name: "a cooldown is recorded while the lease is acquired",
      overrides: () => {
        let reads = 0;
        return {
          findStatus: () => {
            reads += 1;
            return Promise.resolve(
              reads === 1 ? null : { cooldownUntil: new Date(start + 60_000) },
            );
          },
        };
      },
      status: "cooling_down",
    },
  ])("opens no record when $name", async ({ overrides, status }) => {
    let opened = 0;
    const { repository } = recordingStore([], {
      ...overrides(),
      openRun: () => {
        opened += 1;
        return Promise.resolve(41);
      },
    });

    expect((await service(listingClient(), repository).run()).status).toBe(
      status,
    );
    expect(opened).toBe(0);
  });

  it("makes no ERP request and fails the round when the record cannot be opened", async () => {
    let requests = 0;
    const { repository, closes } = recordingStore([], {
      openRun: () => Promise.reject(new Error("db unavailable")),
    });
    const client = listingClient({
      listCustomers: (query: { page: number }) => {
        requests += 1;
        return customersPage(query);
      },
    });

    expect(await service(client, repository).run()).toEqual({
      status: "failed",
      kind: "unexpected",
    });
    expect(requests).toBe(0);
    expect(closes).toEqual([
      {
        outcome: {
          outcome: "failed",
          at: new Date(start),
          failureKind: "unexpected",
        },
        run: undefined,
      },
    ]);
  });

  it("leaves the record open when the round loses its lease", async () => {
    const events: string[] = [];
    const { repository, closes } = recordingStore(events, {
      saveCustomers: () => Promise.reject(new LeaseLostError()),
    });
    const client = listingClient({ listCustomers: customersPage });

    expect(await service(client, repository).run()).toEqual({
      status: "failed",
      kind: "lease_lost",
    });
    expect(events).toContain(`open:${new Date(start).toISOString()}`);
    expect(closes).toEqual([]);
  });

  it("tries to close the record with both results when recording them fails", async () => {
    const closes: Close[] = [];
    const { repository } = recordingStore([], {
      recordOutcome: (
        outcome: Close["outcome"],
        _lease: unknown,
        _deadlineMs: unknown,
        run: unknown,
      ) => {
        closes.push({ outcome, run });
        return Promise.reject(new Error("db unavailable"));
      },
    });

    await expect(service(listingClient(), repository).run()).rejects.toThrow(
      "db unavailable",
    );
    expect(closes.map(({ outcome }) => outcome.outcome)).toEqual([
      "completed",
      "failed",
    ]);
    expect(closes.map(({ run }) => run)).toEqual([
      { id: 41, rateLimitWaits: 0, outageRetries: 0 },
      { id: 41, rateLimitWaits: 0, outageRetries: 0 },
    ]);
  });
});

// S3-19 (D-A): the step that counts the ERP orders at the end of a round.
describe("ERP order count step", () => {
  // The wall clock is far from the harness clock, so a client that reads
  // Date.now would see every request as past the round deadline.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const start = Date.parse("2026-12-09T12:00:00Z");
  const quiet = {
    dados: [],
    pagina: 1,
    tamanho: 1,
    total: 0,
    totalPaginas: 0,
  };

  interface CountRow {
    numero: number;
    hasPortalReference: boolean;
    createdAt: Date | null;
  }
  const row = (
    numero: number,
    createdAt: string | null = "2026-12-08T12:00:00Z",
    hasPortalReference = false,
  ): CountRow => ({
    numero,
    hasPortalReference,
    createdAt: createdAt === null ? null : new Date(createdAt),
  });
  const countPage = (
    page: number,
    totalPages: number,
    rows: CountRow[],
    total = totalPages * 50,
  ) => ({ page, total, totalPages, rows });
  /** Page `page` of 50 rows numbered from 1, created a minute apart on 12-08. */
  const fullPage = (page: number, totalPages: number) =>
    countPage(
      page,
      totalPages,
      Array.from({ length: 50 }, (_, index) =>
        row(
          (page - 1) * 50 + index + 1,
          new Date(
            Date.parse("2026-12-08T00:00:00Z") +
              ((page - 1) * 50 + index) * 60_000,
          ).toISOString(),
        ),
      ),
    );

  const savedState = {
    countingStartedAt: new Date("2026-11-15T12:00:00Z"),
    countedThrough: new Date("2026-12-09T11:00:00Z"),
    lastNumero: 100,
    lastPage: 3,
  };

  interface HarnessOptions {
    state?: typeof savedState | null;
    pages?: ReturnType<typeof countPage>[];
    maxDurationMs?: number;
    resources?: (path: string) => Response | undefined;
  }

  function harness({
    state = savedState,
    pages = [],
    maxDurationMs = 290_000,
    resources = () => undefined,
  }: HarnessOptions = {}) {
    const events: string[] = [];
    const clock = { ms: start };
    const readOrdersPage = vi
      .fn()
      .mockImplementation(({ page }: { page: number }) => {
        events.push("read");
        const found = pages.find((candidate) => candidate.page === page);
        return Promise.resolve(
          found ?? countPage(page, pages.at(-1)?.totalPages ?? 1, []),
        );
      });
    const store = {
      findOrderCountState: vi.fn().mockResolvedValue(state),
      startOrderCount: vi.fn().mockResolvedValue(undefined),
      saveOrderCountPage: vi.fn().mockResolvedValue(undefined),
      recordOrderCountProblem: vi.fn().mockResolvedValue(undefined),
    };
    const log = { info: vi.fn(), warn: vi.fn() };
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic-key",
      now: () => clock.ms,
      wait: () => Promise.resolve(),
      fetch: (input) => {
        const url = new URL(new Request(input).url);
        return Promise.resolve(resources(url.pathname) ?? Response.json(quiet));
      },
    });
    const repository = {
      findStatus: () => Promise.resolve(null),
      acquireLease: () => Promise.resolve(true),
      openRun: () => Promise.resolve(1),
      findRecentSessionStart: () => Promise.resolve(null),
      releaseLease: () => Promise.resolve(),
      findSyncState: () => Promise.resolve(null),
      saveCustomers: () => Promise.resolve(),
      saveProducts: () => Promise.resolve(),
      saveReceivables: () => {
        events.push("receivables saved");
        return Promise.resolve();
      },
      recordOutcome: () => Promise.resolve(),
    } as unknown as ErpSyncStore;
    const service = createErpSyncService({
      client,
      repository,
      now: () => clock.ms,
      maxDurationMs,
      overlapMs: 1_000,
      pageSize: 1,
      log,
      orderCount: { client: { readOrdersPage }, store },
    });
    return { service, store, readOrdersPage, log, events, clock };
  }

  const counted = (call: unknown[]) =>
    (call[0] as { counts: unknown[] }).counts;

  it("runs after the three resources and reports only counts", async () => {
    const { service, store, readOrdersPage, log, events } = harness({
      pages: [fullPage(3, 3)],
    });

    expect(await service.run()).toEqual({ status: "completed" });

    expect(events.indexOf("receivables saved")).toBeLessThan(
      events.indexOf("read"),
    );
    expect(readOrdersPage).toHaveBeenCalledWith(
      expect.objectContaining({ page: 3, pageSize: 50 }),
    );
    expect(store.saveOrderCountPage).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_ADVANCED", pages: 1, rows: 50 },
      expect.any(String),
    );
  });

  it("does not run when the resources did not finish", async () => {
    let calls = 0;
    const { store, readOrdersPage } = harness();
    const service = createErpSyncService({
      client: createErpClient({
        baseUrl: "https://erp.example.test",
        apiKey: "synthetic-key",
        fetch: () => Promise.resolve(Response.json(quiet)),
      }),
      repository: {
        findStatus: () => Promise.resolve(null),
        acquireLease: () => Promise.resolve(true),
        openRun: () => Promise.resolve(1),
        findRecentSessionStart: () => Promise.resolve(null),
        releaseLease: () => Promise.resolve(),
        findSyncState: () => Promise.resolve(null),
        saveCustomers: () => Promise.resolve(),
        saveProducts: () => Promise.resolve(),
        saveReceivables: () => Promise.resolve(),
        recordOutcome: () => Promise.resolve(),
      },
      // The budget is spent as soon as the round starts.
      now: () => (calls++ === 0 ? start : start + 400_000),
      maxDurationMs: 290_000,
      overlapMs: 1_000,
      pageSize: 1,
      orderCount: { client: { readOrdersPage }, store },
    });

    expect(await service.run()).toEqual({ status: "interrupted" });

    expect(readOrdersPage).not.toHaveBeenCalled();
    expect(store.findOrderCountState).not.toHaveBeenCalled();
  });

  it("sets the starting point on the first run and counts nothing", async () => {
    const last = countPage(3, 3, [row(101), row(102), row(103)], 103);
    const { service, store, readOrdersPage } = harness({
      state: null,
      pages: [fullPage(1, 3), last],
    });

    await service.run();

    expect(readOrdersPage.mock.calls.map(([query]) => query.page)).toEqual([
      1, 3,
    ]);
    expect(store.startOrderCount).toHaveBeenCalledWith(
      {
        countingStartedAt: new Date(start),
        lastNumero: 103,
        lastPage: 3,
      },
      expect.anything(),
      expect.any(Number),
    );
    expect(store.saveOrderCountPage).not.toHaveBeenCalled();
  });

  it("starts at the next page when the last page is full", async () => {
    const { service, store } = harness({
      state: null,
      pages: [fullPage(1, 1)],
    });

    await service.run();

    expect(store.startOrderCount).toHaveBeenCalledWith(
      expect.objectContaining({ lastNumero: 50, lastPage: 1 }),
      expect.anything(),
      expect.any(Number),
    );
  });

  it("saves each page with its counts and position, in one call", async () => {
    const page = countPage(
      3,
      3,
      [
        row(100, "2026-12-08T10:00:00Z"),
        row(101, "2026-12-08T11:00:00Z", true),
        row(102, "2026-12-09T01:30:00Z"),
      ],
      102,
    );
    const { service, store } = harness({ pages: [page] });

    await service.run();

    expect(store.saveOrderCountPage).toHaveBeenCalledWith(
      {
        counts: [{ month: "2026-12", orders: 2, withPortalReference: 1 }],
        problems: [],
        state: {
          lastNumero: 102,
          lastPage: 3,
          // The last page of the listing: counted through the round's start.
          countedThrough: new Date(start),
        },
      },
      expect.anything(),
      expect.any(Number),
    );
  });

  it("counts by the Recife month of the creation time", async () => {
    const page = countPage(
      3,
      4,
      [
        row(101, "2026-12-01T02:30:00Z"),
        row(102, "2026-12-01T03:00:00Z", true),
        ...Array.from({ length: 48 }, (_, index) =>
          row(103 + index, "2026-12-01T03:00:00Z"),
        ),
      ],
      200,
    );
    const { service, store } = harness({ pages: [page] });

    await service.run();

    const [call] = store.saveOrderCountPage.mock.calls;
    expect(counted(call ?? [])).toEqual([
      { month: "2026-11", orders: 1, withPortalReference: 0 },
      { month: "2026-12", orders: 49, withPortalReference: 1 },
    ]);
    expect(call?.[0]).toMatchObject({
      state: {
        lastNumero: 150,
        lastPage: 3,
        countedThrough: new Date("2026-12-01T03:00:00Z"),
      },
    });
  });

  it("does not count a row twice or one without a valid creation time, and flags the month", async () => {
    const page = countPage(
      3,
      3,
      [
        row(99, "2026-12-08T09:00:00Z"),
        row(101, "2026-12-08T10:00:00Z"),
        row(102, null),
        row(103, "2026-12-08T11:00:00Z"),
      ],
      103,
    );
    const { service, store } = harness({ pages: [page] });

    await service.run();

    expect(store.saveOrderCountPage).toHaveBeenCalledWith(
      expect.objectContaining({
        counts: [{ month: "2026-12", orders: 2, withPortalReference: 0 }],
        problems: [{ month: "2026-12", reason: "erp_order_date_missing" }],
        state: expect.objectContaining({ lastNumero: 103 }),
      }),
      expect.anything(),
      expect.any(Number),
    );
  });

  it("reads at most five pages in a round, moving forward", async () => {
    const pages = Array.from({ length: 10 }, (_, index) =>
      fullPage(index + 1, 10),
    ).map((page) => ({
      ...page,
      rows: page.rows.map((current) => ({ ...current })),
    }));
    const { service, store, readOrdersPage, log } = harness({
      state: { ...savedState, lastNumero: 100, lastPage: 3 },
      pages,
    });

    await service.run();

    expect(readOrdersPage.mock.calls.map(([query]) => query.page)).toEqual([
      3, 4, 5, 6, 7,
    ]);
    expect(store.saveOrderCountPage).toHaveBeenCalledTimes(5);
    const [lastSave] = store.saveOrderCountPage.mock.calls.at(-1) ?? [];
    expect(lastSave.state).toMatchObject({ lastNumero: 350, lastPage: 7 });
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_ADVANCED", pages: 5, rows: 250 },
      expect.any(String),
    );
  });

  it("stops at an empty page, the end of the listing", async () => {
    const { service, store, readOrdersPage } = harness({
      state: { ...savedState, lastNumero: 150, lastPage: 4 },
      pages: [countPage(4, 3, [])],
    });

    await service.run();

    expect(readOrdersPage).toHaveBeenCalledTimes(1);
    expect(store.saveOrderCountPage).not.toHaveBeenCalled();
  });

  it("stops after the last page the listing reports", async () => {
    const { service, readOrdersPage } = harness({
      state: { ...savedState, lastNumero: 100, lastPage: 3 },
      pages: [fullPage(3, 3)],
    });

    await service.run();

    // Page 3 is the last: its next page does not exist, so one read only.
    expect(readOrdersPage).toHaveBeenCalledTimes(1);
  });

  it("stops without saving when the numbers do not increase, and flags the open months", async () => {
    const page = countPage(3, 3, [row(101), row(103), row(102)], 102);
    const { service, store, log } = harness({ pages: [page] });

    await service.run();

    expect(store.saveOrderCountPage).not.toHaveBeenCalled();
    expect(store.recordOrderCountProblem).toHaveBeenCalledWith(
      {
        months: ["2026-12"],
        reason: "erp_order_listing_unordered",
      },
      expect.anything(),
      expect.any(Number),
    );
    expect(log.info).toHaveBeenCalledWith(
      {
        code: "ERP_ORDER_COUNT_SKIPPED",
        reason: "erp_order_listing_unordered",
      },
      expect.any(String),
    );
  });

  it("stops without saving when creation times go back", async () => {
    const page = countPage(
      3,
      3,
      [row(101, "2026-12-08T12:00:00Z"), row(102, "2026-12-08T11:59:00Z")],
      102,
    );
    const { service, store } = harness({ pages: [page] });

    await service.run();

    expect(store.saveOrderCountPage).not.toHaveBeenCalled();
    expect(store.recordOrderCountProblem).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "erp_order_listing_unordered" }),
      expect.anything(),
      expect.any(Number),
    );
  });

  it("is skipped near the deadline", async () => {
    const { service, store, readOrdersPage, log } = harness({
      maxDurationMs: 5_000,
    });

    expect(await service.run()).toEqual({ status: "completed" });

    expect(readOrdersPage).not.toHaveBeenCalled();
    expect(store.saveOrderCountPage).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_SKIPPED", reason: "deadline_near" },
      expect.any(String),
    );
  });

  it("is skipped when the round met a rate limit, without changing its result", async () => {
    let customerCalls = 0;
    const { service, readOrdersPage, log } = harness({
      pages: [fullPage(3, 3)],
      resources: (path) => {
        if (path !== "/v1/clientes") return undefined;
        customerCalls += 1;
        return customerCalls === 1
          ? new Response("{}", {
              status: 429,
              headers: {
                "Content-Type": "application/problem+json",
                "Retry-After": "1",
              },
            })
          : undefined;
      },
    });

    expect(await service.run()).toEqual({ status: "completed" });

    expect(readOrdersPage).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_SKIPPED", reason: "rate_limited" },
      expect.any(String),
    );
  });

  it("is skipped, keeping the round completed, when the ERP refuses the page", async () => {
    const { service, store, readOrdersPage, log } = harness();
    readOrdersPage.mockRejectedValue(
      new ErpRequestError("ERP order listing exceeded the round deadline.", {
        kind: "rate_limited",
        status: 429,
        retryAfterMs: undefined,
      }),
    );

    expect(await service.run()).toEqual({ status: "completed" });

    expect(store.saveOrderCountPage).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_SKIPPED", reason: "rate_limited" },
      expect.any(String),
    );
  });

  it("keeps the position on the page of the last counted order, never one the listing does not report", async () => {
    const { service, store } = harness({ pages: [fullPage(3, 3)] });

    await service.run();

    expect(store.saveOrderCountPage).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ lastNumero: 150, lastPage: 3 }),
      }),
      expect.anything(),
      expect.any(Number),
    );
  });

  it("goes on to the next page only when the listing reports it", async () => {
    const { service, store, readOrdersPage } = harness({
      pages: [fullPage(3, 4), fullPage(4, 4)],
    });

    await service.run();

    expect(readOrdersPage.mock.calls.map(([query]) => query.page)).toEqual([
      3, 4,
    ]);
    const [lastSave] = store.saveOrderCountPage.mock.calls.at(-1) ?? [];
    expect(lastSave.state).toMatchObject({ lastNumero: 200, lastPage: 4 });
  });

  it("stops when the first order of the next page is older than the last of the page before", async () => {
    const next = countPage(4, 4, [
      row(151, "2026-12-07T00:00:00Z"),
      row(152, "2026-12-07T00:01:00Z"),
    ]);
    const { service, store } = harness({ pages: [fullPage(3, 4), next] });

    await service.run();

    expect(store.saveOrderCountPage).toHaveBeenCalledTimes(1);
    expect(store.recordOrderCountProblem).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "erp_order_listing_unordered" }),
      expect.anything(),
      expect.any(Number),
    );
  });

  it("flags only the months still open after what this round counted", async () => {
    const december = countPage(
      3,
      4,
      Array.from({ length: 50 }, (_, index) =>
        row(101 + index, "2026-12-02T12:00:00Z"),
      ),
    );
    const unordered = countPage(4, 4, [row(152), row(151)]);
    const { service, store } = harness({
      state: {
        ...savedState,
        countedThrough: new Date("2026-11-20T12:00:00Z"),
      },
      pages: [december, unordered],
    });

    await service.run();

    expect(store.recordOrderCountProblem).toHaveBeenCalledWith(
      { months: ["2026-12"], reason: "erp_order_listing_unordered" },
      expect.anything(),
      expect.any(Number),
    );
  });

  it("keeps the round completed when the count read spends the budget", async () => {
    const { service, readOrdersPage, clock, log } = harness();
    readOrdersPage.mockImplementation(() => {
      clock.ms = start + 400_000;
      return Promise.reject(
        new ErpRequestError("ERP order listing exceeded the round deadline.", {
          kind: "timeout",
          status: undefined,
          retryAfterMs: undefined,
        }),
      );
    });

    expect(await service.run()).toEqual({ status: "completed" });
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_SKIPPED", reason: "deadline_near" },
      expect.any(String),
    );
  });

  it("gives the count its own deadline, before the round deadline", async () => {
    const { service, readOrdersPage } = harness({ pages: [fullPage(3, 3)] });

    await service.run();

    const [query] = readOrdersPage.mock.calls[0] ?? [];
    expect(query.deadlineMs).toBeLessThan(start + 290_000);
  });

  it("skips with a storage reason, and keeps the round completed, when the database fails", async () => {
    const { service, store, log } = harness({ pages: [fullPage(3, 3)] });
    store.saveOrderCountPage.mockRejectedValue(
      new Error("synthetic-db-secret"),
    );

    expect(await service.run()).toEqual({ status: "completed" });
    expect(log.info).toHaveBeenCalledWith(
      { code: "ERP_ORDER_COUNT_SKIPPED", reason: "storage_error" },
      expect.any(String),
    );
    expect(JSON.stringify(log.info.mock.calls)).not.toContain(
      "synthetic-db-secret",
    );
  });

  it("still fails the round when the lease is lost during the count", async () => {
    const { service, store } = harness({ pages: [fullPage(3, 3)] });
    store.saveOrderCountPage.mockRejectedValue(new LeaseLostError());

    expect(await service.run()).toEqual({
      status: "failed",
      kind: "lease_lost",
    });
  });

  it("never logs order data", async () => {
    const { service, log } = harness({
      pages: [
        countPage(
          3,
          3,
          [row(101, null, true), row(102, "2026-12-08T10:00:00Z")],
          102,
        ),
      ],
    });

    await service.run();

    const logged = JSON.stringify([
      ...log.info.mock.calls,
      ...log.warn.mock.calls,
    ]);
    expect(logged).not.toContain("101");
    expect(logged).not.toContain("2026-12-08T10");
  });
});
