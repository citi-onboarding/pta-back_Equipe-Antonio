import { inspect } from "node:util";

import { assert, expect, it, vi } from "vitest";

import { createErpClient } from "./erp-client.js";

const emptyPage = {
  dados: [],
  pagina: 1,
  tamanho: 20,
  total: 0,
  totalPaginas: 0,
};

function createTestClient(
  transport: typeof fetch,
  wait?: (ms: number) => Promise<void>,
) {
  return createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    fetch: transport,
    ...(wait === undefined ? {} : { wait }),
  });
}

function recordingWait(events: string[], waits: number[] = []) {
  return (ms: number) => {
    events.push("wait");
    waits.push(ms);
    return Promise.resolve();
  };
}

function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

type TestClient = ReturnType<typeof createTestClient>;

const firstPageQuery = { page: 1, pageSize: 20 };

const listingResources = [
  {
    resource: "customer",
    path: "/v1/clientes",
    list: (client: TestClient): Promise<unknown> =>
      client.listCustomers(firstPageQuery),
  },
  {
    resource: "product",
    path: "/v1/produtos",
    list: (client: TestClient): Promise<unknown> =>
      client.listProducts(firstPageQuery),
  },
  {
    resource: "receivable",
    path: "/v1/titulos",
    list: (client: TestClient): Promise<unknown> =>
      client.listReceivables(firstPageQuery),
  },
];

it("reads an incremental customer page using the team key", async () => {
  const updatedSince = "2026-11-05T09:00:00-03:00";
  const page = {
    dados: [
      {
        codigo: "C0002",
        razaoSocial: "Example Customer",
        cnpj: "00000000000191",
        cidade: "Recife",
        uf: "PE",
        segmento: "Comercial",
        limiteCreditoCentavos: 12345,
        vendedor: "V01",
        dataCadastro: "2026-10-01",
        status: "ATIVO",
        atualizadoEm: "2026-11-05T10:00:00-03:00",
      },
    ],
    pagina: 2,
    tamanho: 1,
    total: 3,
    totalPaginas: 3,
  };
  const requests: Request[] = [];
  const transport: typeof fetch = (input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(page));
  };
  const client = createTestClient(transport);

  const result = await client.listCustomers({
    page: 2,
    pageSize: 1,
    updatedSince,
  });

  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  const url = new URL(request.url);
  expect(request.method).toBe("GET");
  expect(url.origin).toBe("https://erp.example.test");
  expect(url.pathname).toBe("/v1/clientes");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    pagina: "2",
    tamanho: "1",
    atualizadoDesde: updatedSince,
  });
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
  expect(result).toEqual(page);
});

it.each([503, 429])(
  "retries the same customer page after the %i Retry-After delay",
  async (status) => {
    vi.useFakeTimers();
    try {
      const requests: Request[] = [];
      const transport: typeof fetch = (input, init) => {
        requests.push(new Request(input, init));
        return Promise.resolve(
          requests.length === 1
            ? new Response(null, { status, headers: { "Retry-After": "2" } })
            : Response.json(emptyPage),
        );
      };
      const client = createTestClient(transport);
      const outcome = Promise.allSettled([
        client.listCustomers({
          page: 1,
          pageSize: 20,
          updatedSince: "2026-11-05T09:00:00-03:00",
        }),
      ]);

      await vi.advanceTimersByTimeAsync(1999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(requests).toHaveLength(2);

      const [first, retry] = requests;
      assert.isDefined(first);
      assert.isDefined(retry);
      expect(retry.method).toBe(first.method);
      expect(retry.url).toBe(first.url);
      expect(retry.headers.get("X-Api-Key")).toBe("test-team-key");
      expect(await outcome).toEqual([
        { status: "fulfilled", value: emptyPage },
      ]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  {
    format: "IMF-fixdate",
    header: "Wed, 25 Nov 2026 12:00:02 GMT",
  },
  {
    format: "RFC 850 date",
    header: "Wednesday, 25-Nov-26 12:00:02 GMT",
  },
  {
    format: "asctime date",
    header: "Wed Nov 25 12:00:02 2026",
  },
])("retries after an HTTP-date in $format", async ({ header }) => {
  const start = Date.parse("2026-11-25T12:00:00Z");
  const events: string[] = [];
  const waits: number[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(
      events.length === 1
        ? new Response(null, {
            status: 429,
            headers: { "Retry-After": header },
          })
        : Response.json(emptyPage),
    );
  };
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    fetch: transport,
    now: () => start,
    wait: recordingWait(events, waits),
  });

  expect(await client.listCustomers(firstPageQuery)).toEqual(emptyPage);
  expect(events).toEqual(["request", "wait", "request"]);
  expect(waits).toEqual([2_000]);
});

it.each([
  {
    format: "IMF-fixdate",
    header: "Sat, 31 Dec 2016 23:59:60 GMT",
  },
  {
    format: "RFC 850 date",
    header: "Saturday, 31-Dec-16 23:59:60 GMT",
  },
  {
    format: "asctime date",
    header: "Sat Dec 31 23:59:60 2016",
  },
])("retries after a leap second in $format", async ({ header }) => {
  const start = Date.parse("2016-12-31T23:59:59Z");
  const events: string[] = [];
  const waits: number[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(
      events.length === 1
        ? new Response(null, {
            status: 429,
            headers: { "Retry-After": header },
          })
        : Response.json(emptyPage),
    );
  };
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    fetch: transport,
    now: () => start,
    wait: recordingWait(events, waits),
  });

  expect(await client.listCustomers(firstPageQuery)).toEqual(emptyPage);
  expect(events).toEqual(["request", "wait", "request"]);
  expect(waits).toEqual([1_000]);
});

it("retains a future HTTP-date as a retry delay beyond the round deadline", async () => {
  const start = Date.parse("2026-11-25T12:00:00Z");
  const events: string[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "Wed, 25 Nov 2026 12:10:00 GMT" },
      }),
    );
  };
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    fetch: transport,
    now: () => start,
    wait: recordingWait(events),
  });

  await expect(
    client.listCustomers({ ...firstPageQuery, deadlineMs: start + 290_000 }),
  ).rejects.toMatchObject({
    kind: "rate_limited",
    retryAfterMs: 600_000,
  });
  expect(events).toEqual(["request"]);
});

it("interprets an RFC 850 two-digit year within fifty years as future", async () => {
  const start = Date.parse("2026-11-26T12:00:00Z");
  const target = Date.parse("2076-11-25T12:00:00Z");
  const transport: typeof fetch = () =>
    Promise.resolve(
      new Response(null, {
        status: 429,
        headers: {
          "Retry-After": "Wednesday, 25-Nov-76 12:00:00 GMT",
        },
      }),
    );
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    fetch: transport,
    now: () => start,
  });

  await expect(client.listCustomers(firstPageQuery)).rejects.toMatchObject({
    kind: "rate_limited",
    retryAfterMs: target - start,
  });
});

it.each([429, 503])(
  "retries immediately when HTTP %i advertises an elapsed HTTP-date",
  async (status) => {
    const start = Date.parse("2026-11-25T12:00:00Z");
    const events: string[] = [];
    const waits: number[] = [];
    const transport: typeof fetch = () => {
      events.push("request");
      return Promise.resolve(
        events.length === 1
          ? new Response(null, {
              status,
              headers: { "Retry-After": "Wed, 25 Nov 2026 11:59:59 GMT" },
            })
          : Response.json(emptyPage),
      );
    };
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "test-team-key",
      fetch: transport,
      now: () => start,
      wait: recordingWait(events, waits),
    });

    expect(await client.listCustomers(firstPageQuery)).toEqual(emptyPage);
    expect(events).toEqual(["request", "wait", "request"]);
    expect(waits).toEqual([0]);
  },
);

it.each([
  { status: 429, header: "not-a-date" },
  { status: 429, header: "2026-11-25T12:00:02Z" },
  { status: 429, header: "-1" },
  { status: 429, header: "Thu, 25 Nov 2026 12:00:02 GMT" },
  { status: 429, header: "Mon, 30 Feb 2026 12:00:02 GMT" },
  { status: 429, header: "Wed, 25 Nov 2026 12:00:60 GMT" },
  { status: 503, header: "Wed, 25 Nov 2026 12:00:02 PST" },
])(
  "does not invent a delay for malformed Retry-After $header on HTTP $status",
  async ({ status, header }) => {
    const events: string[] = [];
    const transport: typeof fetch = () => {
      events.push("request");
      return Promise.resolve(
        new Response(null, { status, headers: { "Retry-After": header } }),
      );
    };
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "test-team-key",
      fetch: transport,
      now: () => Date.parse("2026-11-25T12:00:00Z"),
      wait: recordingWait(events),
    });

    await expect(client.listCustomers(firstPageQuery)).rejects.toMatchObject({
      kind: status === 429 ? "rate_limited" : "unavailable",
      retryAfterMs: undefined,
    });
    expect(events).toEqual(["request"]);
  },
);

it.each(listingResources)(
  "backs off and retries a $resource page when 503 has no Retry-After",
  async ({ path, list }) => {
    const events: string[] = [];
    const requests: Request[] = [];
    const waits: number[] = [];
    const transport: typeof fetch = (input, init) => {
      events.push("request");
      requests.push(new Request(input, init));
      return Promise.resolve(
        requests.length === 1
          ? new Response(null, { status: 503 })
          : Response.json(emptyPage),
      );
    };
    const wait = recordingWait(events, waits);
    const client = createTestClient(transport, wait);

    const outcome = await Promise.allSettled([list(client)]);

    expect(events).toEqual(["request", "wait", "request"]);
    expect(waits).toHaveLength(1);
    const [delayMs] = waits;
    assert.isDefined(delayMs);
    expect(Number.isFinite(delayMs)).toBe(true);
    expect(delayMs).toBeGreaterThan(0);
    const [first, retry] = requests;
    assert.isDefined(first);
    assert.isDefined(retry);
    expect(new URL(first.url).pathname).toBe(path);
    expect(retry.method).toBe(first.method);
    expect(retry.url).toBe(first.url);
    expect(retry.headers.get("X-Api-Key")).toBe("test-team-key");
    expect(outcome).toEqual([{ status: "fulfilled", value: emptyPage }]);
  },
);

it.each([
  {
    failure: "a 429 with Retry-After",
    response: () =>
      new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
    kind: "rate_limited",
  },
  {
    failure: "a 503 without Retry-After",
    response: () => new Response(null, { status: 503 }),
    kind: "unavailable",
  },
])(
  "reports its own retry after $failure before waiting",
  async ({ response, kind }) => {
    const events: string[] = [];
    let calls = 0;
    const transport: typeof fetch = () => {
      calls += 1;
      return Promise.resolve(
        calls === 1 ? response() : Response.json(emptyPage),
      );
    };
    const client = createTestClient(transport, recordingWait(events));

    const page = await client.listCustomers({
      page: 1,
      pageSize: 20,
      onRetry: (retryKind: string) => events.push(`onRetry:${retryKind}`),
    });

    expect(page).toEqual(emptyPage);
    expect(events).toEqual([`onRetry:${kind}`, "wait"]);
  },
);

it("stops after one backoff retry when the ERP stays unavailable", async () => {
  const events: string[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(new Response(null, { status: 503 }));
  };
  const wait = recordingWait(events);
  const client = createTestClient(transport, wait);

  await expect(client.listCustomers({ page: 1, pageSize: 20 })).rejects.toThrow(
    "HTTP 503",
  );
  expect(events).toEqual(["request", "wait", "request"]);
});

it("reports a quota delay longer than the round instead of waiting", async () => {
  const events: string[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(
      new Response(null, { status: 429, headers: { "Retry-After": "600" } }),
    );
  };
  const wait = recordingWait(events);
  const client = createTestClient(transport, wait);

  const error = await captureRejection(
    client.listCustomers({ page: 1, pageSize: 20 }),
  );

  expect(events).toEqual(["request"]);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    name: "ErpRequestError",
    kind: "rate_limited",
    status: 429,
    retryAfterMs: 600_000,
  });
  expect((error as Error).message).not.toContain("test-team-key");
});

it("cancels a stalled request when the round deadline expires", async () => {
  vi.useFakeTimers();
  let releaseRequest: (() => void) | undefined;
  try {
    const start = Date.parse("2026-11-25T12:00:00Z");
    vi.setSystemTime(start);
    const requests: Request[] = [];
    const transport: typeof fetch = (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      return new Promise<Response>((resolve, reject) => {
        releaseRequest = () => {
          resolve(Response.json(emptyPage));
        };
        request.signal.addEventListener(
          "abort",
          () => {
            const reason: unknown = request.signal.reason;
            reject(
              reason instanceof Error ? reason : new Error("Request aborted."),
            );
          },
          { once: true },
        );
      });
    };
    const client = createTestClient(transport);
    let settled = false;
    const outcome = captureRejection(
      client.listCustomers({ ...firstPageQuery, deadlineMs: start + 10_000 }),
    ).then((error) => {
      settled = true;
      return error;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(requests[0]?.signal.aborted).toBe(true);
    expect(settled).toBe(true);
    const error = await outcome;
    expect(error).toMatchObject({ name: "ErpRequestError", kind: "timeout" });
    expect((error as Error).message).not.toContain("test-team-key");
    expect(requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    releaseRequest?.();
    vi.useRealTimers();
  }
});

it("cancels a stalled response body at the round deadline", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.now();
    const transport: typeof fetch = (input, init) => {
      const request = new Request(input, init);
      const body = new ReadableStream({
        start(controller) {
          request.signal.addEventListener(
            "abort",
            () => {
              controller.error(request.signal.reason);
            },
            { once: true },
          );
        },
      });
      return Promise.resolve(new Response(body));
    };
    const outcome = captureRejection(
      createTestClient(transport).listCustomers({
        ...firstPageQuery,
        deadlineMs: start + 1_000,
      }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await outcome).toMatchObject({
      name: "ErpRequestError",
      kind: "timeout",
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects an expired deadline before contacting the ERP", async () => {
  let calls = 0;
  const transport: typeof fetch = () => {
    calls += 1;
    return Promise.resolve(Response.json(emptyPage));
  };
  await expect(
    createTestClient(transport).listCustomers({
      ...firstPageQuery,
      deadlineMs: Date.now() - 1,
    }),
  ).rejects.toMatchObject({ name: "ErpRequestError", kind: "timeout" });
  expect(calls).toBe(0);
});

it("reports a quota delay beyond the remaining round time without retrying", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.parse("2026-11-25T12:00:00Z");
    const deadlineMs = start + 300_000;
    vi.setSystemTime(start);
    const events: string[] = [];
    const transport: typeof fetch = () => {
      events.push("request");
      vi.setSystemTime(deadlineMs - 10_000);
      return Promise.resolve(
        new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
      );
    };
    const client = createTestClient(transport, recordingWait(events));
    const query = { ...firstPageQuery, deadlineMs };
    const error = await captureRejection(client.listCustomers(query));

    expect(events).toEqual(["request"]);
    expect(error).toMatchObject({
      kind: "rate_limited",
      status: 429,
      retryAfterMs: 30_000,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("retries a quota delay just below five minutes", async () => {
  const events: string[] = [];
  const waits: number[] = [];
  let calls = 0;
  const transport: typeof fetch = () => {
    events.push("request");
    calls += 1;
    return Promise.resolve(
      calls === 1
        ? new Response(null, { status: 429, headers: { "Retry-After": "299" } })
        : Response.json(emptyPage),
    );
  };
  const wait = recordingWait(events, waits);
  const client = createTestClient(transport, wait);

  const result = await client.listCustomers({ page: 1, pageSize: 20 });

  expect(events).toEqual(["request", "wait", "request"]);
  expect(waits).toEqual([299_000]);
  expect(result).toEqual(emptyPage);
});

it("reports a quota delay of exactly five minutes without waiting", async () => {
  const events: string[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(
      new Response(null, { status: 429, headers: { "Retry-After": "300" } }),
    );
  };
  const wait = recordingWait(events);
  const client = createTestClient(transport, wait);

  await expect(
    client.listCustomers({ page: 1, pageSize: 20 }),
  ).rejects.toMatchObject({
    name: "ErpRequestError",
    kind: "rate_limited",
    status: 429,
    retryAfterMs: 300_000,
  });
  expect(events).toEqual(["request"]);
});

it.each([
  { caseName: "an overflowing decimal", header: "9".repeat(400) },
  { caseName: "a delay beyond the Date range", header: "9007199254740991" },
])("does not use $caseName as a Retry-After delay", async ({ header }) => {
  const events: string[] = [];
  const transport: typeof fetch = () => {
    events.push("request");
    return Promise.resolve(
      new Response(null, { status: 429, headers: { "Retry-After": header } }),
    );
  };
  const client = createTestClient(transport, recordingWait(events));

  await expect(client.listCustomers(firstPageQuery)).rejects.toMatchObject({
    kind: "rate_limited",
    retryAfterMs: undefined,
  });
  expect(events).toEqual(["request"]);
});

it.each([
  {
    scenario: "a sustained outage without Retry-After",
    headers: {},
    expectedEvents: ["request", "wait", "request"],
    retryAfterMs: undefined,
  },
  {
    scenario: "an outage longer than the round",
    headers: { "Retry-After": "600" },
    expectedEvents: ["request"],
    retryAfterMs: 600_000,
  },
])(
  "reports $scenario as an unavailable ERP",
  async ({ headers, expectedEvents, retryAfterMs }) => {
    const events: string[] = [];
    const transport: typeof fetch = () => {
      events.push("request");
      return Promise.resolve(new Response(null, { status: 503, headers }));
    };
    const wait = recordingWait(events);
    const client = createTestClient(transport, wait);

    const error = await captureRejection(
      client.listCustomers({ page: 1, pageSize: 20 }),
    );

    expect(events).toEqual(expectedEvents);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "ErpRequestError",
      kind: "unavailable",
      status: 503,
      retryAfterMs,
    });
    expect((error as Error).message).not.toContain("test-team-key");
  },
);

it.each([
  { status: 401, kind: "rejected_credentials" },
  { status: 422, kind: "invalid_request" },
  { status: 502, kind: "unavailable" },
  { status: 504, kind: "unavailable" },
])(
  "reports HTTP $status as $kind without retrying",
  async ({ status, kind }) => {
    const erpDetail = "Rejected request sent with key test-team-key";
    const events: string[] = [];
    const transport: typeof fetch = () => {
      events.push("request");
      return Promise.resolve(
        new Response(
          JSON.stringify({
            title: "Request rejected",
            status,
            detail: erpDetail,
          }),
          {
            status,
            headers: { "Content-Type": "application/problem+json" },
          },
        ),
      );
    };
    const wait = recordingWait(events);
    const client = createTestClient(transport, wait);

    const error = await captureRejection(
      client.listCustomers({ page: 1, pageSize: 20 }),
    );

    expect(events).toEqual(["request"]);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "ErpRequestError",
      kind,
      status,
      retryAfterMs: undefined,
    });
    const { message } = error as Error;
    expect(message).not.toContain("test-team-key");
    expect(message).not.toContain(erpDetail);
  },
);

const invalidCustomerPage = {
  dados: [
    {
      codigo: "C0099",
      razaoSocial: "Synthetic Private Customer",
      cnpj: "11222333000181",
      cidade: "Recife",
      uf: "PE",
      segmento: "Comercial",
      limiteCreditoCentavos: "12345",
      vendedor: "V01",
      dataCadastro: "2026-10-01",
      status: "ATIVO",
      atualizadoEm: "2026-11-05T10:00:00-03:00",
    },
  ],
  pagina: 1,
  tamanho: 20,
  total: 1,
  totalPaginas: 1,
};

const invalidProductPage = {
  dados: [
    {
      codigo: "P00099",
      descricao: "Synthetic Private Product",
      categoria: "Cabos",
      unidade: "RL",
      precoTabelaCentavos: 18990,
      ativo: "sim",
      atualizadoEm: "2026-11-05T10:00:00-03:00",
    },
  ],
  pagina: 1,
  tamanho: 20,
  total: 1,
  totalPaginas: 1,
};

const invalidReceivablePage = {
  dados: [
    {
      numero: 900998,
      cliente: "C0099",
      pedidoErp: 41002,
      parcela: "2/3",
      valorCentavos: 654321,
      emissao: "2026-10-05",
      vencimento: "2026-12-04",
      pagamento: null,
      status: "QUITADO",
      atualizadoEm: "2026-11-05T06:00:00-03:00",
    },
  ],
  pagina: 1,
  tamanho: 20,
  total: 1,
  totalPaginas: 1,
};

const [customerListing, productListing, receivableListing] = listingResources;
assert.isDefined(customerListing);
assert.isDefined(productListing);
assert.isDefined(receivableListing);
const htmlBody = "<html>gateway page</html>";

it.each([
  {
    ...customerListing,
    scenario: "a page outside the contract",
    body: JSON.stringify(invalidCustomerPage),
    contentType: "application/json",
    bodyFragments: ["Synthetic Private Customer", "11222333000181"],
  },
  {
    ...customerListing,
    scenario: "a body that is not JSON",
    body: htmlBody,
    contentType: "text/html",
    bodyFragments: ["<html"],
  },
  {
    ...productListing,
    scenario: "a page outside the contract",
    body: JSON.stringify(invalidProductPage),
    contentType: "application/json",
    bodyFragments: ["Synthetic Private Product", "sim"],
  },
  {
    ...productListing,
    scenario: "a body that is not JSON",
    body: htmlBody,
    contentType: "text/html",
    bodyFragments: ["<html"],
  },
  {
    ...receivableListing,
    scenario: "a page outside the contract",
    body: JSON.stringify(invalidReceivablePage),
    contentType: "application/json",
    bodyFragments: ["QUITADO", "654321", "C0099"],
  },
  {
    ...receivableListing,
    scenario: "a body that is not JSON",
    body: htmlBody,
    contentType: "text/html",
    bodyFragments: ["<html"],
  },
  {
    ...customerListing,
    scenario: "a malformed modification time",
    body: JSON.stringify({
      ...invalidCustomerPage,
      dados: [
        {
          ...invalidCustomerPage.dados[0],
          limiteCreditoCentavos: 12_345,
          atualizadoEm: "yesterday",
        },
      ],
    }),
    contentType: "application/json",
    bodyFragments: ["yesterday", "Synthetic Private Customer"],
  },
  {
    ...productListing,
    scenario: "a modification time without an offset",
    body: JSON.stringify({
      ...invalidProductPage,
      dados: [
        {
          ...invalidProductPage.dados[0],
          ativo: true,
          atualizadoEm: "2026-11-10 09:00",
        },
      ],
    }),
    contentType: "application/json",
    bodyFragments: ["2026-11-10 09:00", "Synthetic Private Product"],
  },
  {
    ...receivableListing,
    scenario: "a due date in day/month/year form",
    body: JSON.stringify({
      ...invalidReceivablePage,
      dados: [
        {
          ...invalidReceivablePage.dados[0],
          status: "EM_ABERTO",
          vencimento: "04/12/2026",
        },
      ],
    }),
    contentType: "application/json",
    bodyFragments: ["04/12/2026", "654321"],
  },
])(
  "reports $scenario from the $resource listing as an invalid payload",
  async ({ body, contentType, list, bodyFragments }) => {
    const events: string[] = [];
    const transport: typeof fetch = () => {
      events.push("request");
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "Content-Type": contentType },
        }),
      );
    };
    const wait = recordingWait(events);
    const client = createTestClient(transport, wait);

    const error = await captureRejection(list(client));

    expect(events).toEqual(["request"]);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "ErpRequestError",
      kind: "invalid_payload",
      status: 200,
      retryAfterMs: undefined,
    });
    const { message } = error as Error;
    expect(message).not.toContain("test-team-key");
    for (const fragment of bodyFragments) {
      expect(message).not.toContain(fragment);
    }
  },
);

it("reads an incremental product page using the team key", async () => {
  const updatedSince = "2026-11-05T09:00:00-03:00";
  const page = {
    dados: [
      {
        codigo: "P00042",
        descricao: "Synthetic cable 2.5 mm",
        categoria: "Cabos",
        unidade: "RL",
        precoTabelaCentavos: 18990,
        ativo: false,
        atualizadoEm: "2026-11-05T10:00:00-03:00",
      },
    ],
    pagina: 2,
    tamanho: 1,
    total: 3,
    totalPaginas: 3,
  };
  const requests: Request[] = [];
  const transport: typeof fetch = (input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(page));
  };
  const client = createTestClient(transport);

  const result = await client.listProducts({
    page: 2,
    pageSize: 1,
    updatedSince,
  });

  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  const url = new URL(request.url);
  expect(request.method).toBe("GET");
  expect(url.origin).toBe("https://erp.example.test");
  expect(url.pathname).toBe("/v1/produtos");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    pagina: "2",
    tamanho: "1",
    atualizadoDesde: updatedSince,
  });
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
  expect(result).toEqual(page);
});

it("reads an incremental receivable page using the team key", async () => {
  const updatedSince = "2026-11-05T09:00:00-03:00";
  const page = {
    dados: [
      {
        numero: 900999,
        cliente: "C0099",
        pedidoErp: 41001,
        parcela: "1/3",
        valorCentavos: 123456,
        emissao: "2026-10-05",
        vencimento: "2026-11-04",
        pagamento: null,
        status: "EM_ABERTO",
        atualizadoEm: "2026-11-05T06:00:00-03:00",
      },
    ],
    pagina: 2,
    tamanho: 1,
    total: 3,
    totalPaginas: 3,
  };
  const requests: Request[] = [];
  const transport: typeof fetch = (input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(page));
  };
  const client = createTestClient(transport);

  const result = await client.listReceivables({
    page: 2,
    pageSize: 1,
    updatedSince,
  });

  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  const url = new URL(request.url);
  expect(request.method).toBe("GET");
  expect(url.origin).toBe("https://erp.example.test");
  expect(url.pathname).toBe("/v1/titulos");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    pagina: "2",
    tamanho: "1",
    atualizadoDesde: updatedSince,
  });
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
  expect(result).toEqual(page);
});

it("reads a paid receivable with its payment date", async () => {
  const page = {
    dados: [
      {
        numero: 900997,
        cliente: "C0099",
        pedidoErp: 41003,
        parcela: "3/3",
        valorCentavos: 50000,
        emissao: "2026-10-05",
        vencimento: "2026-11-04",
        pagamento: "2026-11-03",
        status: "PAGO",
        atualizadoEm: "2026-11-03T15:00:00-03:00",
      },
    ],
    pagina: 1,
    tamanho: 20,
    total: 1,
    totalPaginas: 1,
  };
  const client = createTestClient(() => Promise.resolve(Response.json(page)));

  await expect(client.listReceivables(firstPageQuery)).resolves.toEqual(page);
});

it("decides on a retry wait with the injected clock instead of the wall clock", async () => {
  vi.useFakeTimers();
  try {
    const roundStart = Date.parse("2026-11-25T12:00:00Z");
    vi.setSystemTime(roundStart + 3_600_000);
    const events: string[] = [];
    let calls = 0;
    const transport: typeof fetch = () => {
      calls += 1;
      events.push("request");
      return Promise.resolve(
        calls === 1
          ? new Response(null, { status: 503, headers: { "Retry-After": "2" } })
          : Response.json(emptyPage),
      );
    };
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "test-team-key",
      fetch: transport,
      wait: recordingWait(events),
      now: () => roundStart,
    });

    await expect(
      client.listCustomers({
        ...firstPageQuery,
        deadlineMs: roundStart + 10_000,
      }),
    ).resolves.toEqual(emptyPage);
    expect(events).toEqual(["request", "wait", "request"]);
  } finally {
    vi.useRealTimers();
  }
});

const storedCustomer = {
  codigo: "C0001",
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
const storedProduct = {
  codigo: "P0001",
  descricao: "Synthetic Product",
  categoria: "Cabos",
  unidade: "UN",
  precoTabelaCentavos: 100,
  ativo: true,
  atualizadoEm: "2026-11-24T12:00:00Z",
};
const storedReceivable = {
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

/** The nine integers of the ERP listings, each in a response that carries it. */
const integerFields = [
  ...["pagina", "tamanho", "total", "totalPaginas"].map((field) => ({
    field,
    list: (client: TestClient): Promise<unknown> =>
      client.listCustomers(firstPageQuery),
    body: (value: number): object => ({ ...emptyPage, [field]: value }),
  })),
  ...[
    {
      field: "limiteCreditoCentavos",
      item: storedCustomer,
      list: (client: TestClient): Promise<unknown> =>
        client.listCustomers(firstPageQuery),
    },
    {
      field: "precoTabelaCentavos",
      item: storedProduct,
      list: (client: TestClient): Promise<unknown> =>
        client.listProducts(firstPageQuery),
    },
    ...["numero", "pedidoErp", "valorCentavos"].map((field) => ({
      field,
      item: storedReceivable,
      list: (client: TestClient): Promise<unknown> =>
        client.listReceivables(firstPageQuery),
    })),
  ].map(({ field, item, list }) => ({
    field,
    list,
    body: (value: number): object => ({
      ...emptyPage,
      dados: [{ ...item, [field]: value }],
    }),
  })),
];

it.each(integerFields)(
  "accepts $field at both limits of a PostgreSQL integer",
  async ({ list, body }) => {
    for (const value of [-2_147_483_648, 2_147_483_647]) {
      const client = createTestClient(() =>
        Promise.resolve(Response.json(body(value))),
      );

      await expect(list(client)).resolves.toEqual(body(value));
    }
  },
);

it.each(integerFields)(
  "rejects $field one past either limit without quoting the value",
  async ({ list, body }) => {
    for (const value of [-2_147_483_649, 2_147_483_648]) {
      const client = createTestClient(() =>
        Promise.resolve(Response.json(body(value))),
      );

      const error = await captureRejection(list(client));

      expect(error).toMatchObject({
        name: "ErpRequestError",
        kind: "invalid_payload",
      });
      expect(inspect(error, { depth: Infinity })).not.toContain(
        String(Math.abs(value)),
      );
    }
  },
);

const submissionCustomerCode = "C/ +?1";
const submissionCustomer = {
  ...storedCustomer,
  codigo: submissionCustomerCode,
};
const submissionReceivable = {
  ...storedReceivable,
  cliente: submissionCustomerCode,
};
const completeSubmissionPage = {
  ...emptyPage,
  dados: [submissionReceivable],
  total: 1,
  totalPaginas: 1,
};

it("order submission: reads the direct customer using an encoded path", async () => {
  const requests: Request[] = [];
  const client = createTestClient((input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(submissionCustomer));
  });

  await expect(client.getCustomer(submissionCustomerCode)).resolves.toEqual(
    submissionCustomer,
  );
  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  expect(request.method).toBe("GET");
  expect(request.url).toBe(
    "https://erp.example.test/v1/clientes/C%2F%20%2B%3F1",
  );
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
});

it("order submission: reads a single complete filtered titles page", async () => {
  const requests: Request[] = [];
  const client = createTestClient((input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(Response.json(completeSubmissionPage));
  });

  await expect(
    client.listCustomerReceivables(submissionCustomerCode),
  ).resolves.toEqual([submissionReceivable]);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  expect(request.method).toBe("GET");
  const url = new URL(request.url);
  expect(url.pathname).toBe("/v1/titulos");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    cliente: submissionCustomerCode,
    emissaoDesde: "2026-10-01",
    pagina: "1",
    // 27.4 (D28): 50 titles per page, the Swagger maximum.
    tamanho: "50",
  });
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
});

it("order submission: accepts a complete empty titles page", async () => {
  const client = createTestClient(() =>
    Promise.resolve(Response.json(emptyPage)),
  );
  await expect(
    client.listCustomerReceivables(submissionCustomerCode),
  ).resolves.toEqual([]);
});

it.each([
  {
    case: "a different customer",
    body: { ...submissionCustomer, codigo: "other" },
  },
  {
    case: "an invalid customer status",
    body: { ...submissionCustomer, status: "UNKNOWN" },
  },
])("order submission: rejects $case without a retry", async ({ body }) => {
  const transport = vi.fn<typeof fetch>(() =>
    Promise.resolve(Response.json(body)),
  );
  const client = createTestClient(transport);

  await expect(
    client.getCustomer(submissionCustomerCode),
  ).rejects.toMatchObject({
    name: "ErpRequestError",
    kind: "invalid_payload",
  });
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each([
  {
    // 27.4 (D28): a first page short of 50 cannot be followed by another.
    case: "a first page short of 50 followed by another",
    body: { ...completeSubmissionPage, total: 21, totalPaginas: 2 },
  },
  {
    case: "a page count that does not match the total",
    body: { ...completeSubmissionPage, total: 1, totalPaginas: 2 },
  },
  { case: "a truncated page", body: { ...completeSubmissionPage, total: 2 } },
  {
    case: "a page with duplicate title identifiers",
    body: {
      ...completeSubmissionPage,
      total: 2,
      dados: [submissionReceivable, submissionReceivable],
    },
  },
  {
    case: "the wrong page number",
    body: { ...completeSubmissionPage, pagina: 2 },
  },
  {
    case: "a title for another customer",
    body: {
      ...completeSubmissionPage,
      dados: [{ ...submissionReceivable, cliente: "other" }],
    },
  },
  {
    case: "an invalid payment date",
    body: {
      ...completeSubmissionPage,
      dados: [{ ...submissionReceivable, pagamento: "invalid" }],
    },
  },
])(
  "order submission: rejects $case without reading another page",
  async ({ body }) => {
    const transport = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json(body)),
    );
    const client = createTestClient(transport);

    await expect(
      client.listCustomerReceivables(submissionCustomerCode),
    ).rejects.toMatchObject({
      name: "ErpRequestError",
      kind: "invalid_payload",
    });
    expect(transport).toHaveBeenCalledTimes(1);
  },
);

it("order submission: distinguishes a missing customer from unavailability", async () => {
  const transport = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response("synthetic private ERP body", { status: 404 }),
    ),
  );
  const client = createTestClient(transport);

  const error = await captureRejection(
    client.getCustomer(submissionCustomerCode),
  );
  expect(error).toMatchObject({
    name: "ErpRequestError",
    kind: "not_found",
    status: 404,
  });
  expect(inspect(error, { depth: Infinity })).not.toMatch(
    /synthetic private ERP body|test-team-key/,
  );
  expect(transport).toHaveBeenCalledTimes(1);
});

const submissionReads = [
  { method: "getCustomer", response: submissionCustomer },
  { method: "listCustomerReceivables", response: completeSubmissionPage },
] as const;

it.each(submissionReads)(
  "order submission: $method retries an eligible 429 and a 503 without Retry-After",
  async ({ method, response }) => {
    for (const status of [429, 503]) {
      const waits: number[] = [];
      const transport = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(() =>
          Promise.resolve(
            new Response(null, {
              status,
              ...(status === 429 ? { headers: { "Retry-After": "2" } } : {}),
            }),
          ),
        )
        .mockImplementationOnce(() => Promise.resolve(Response.json(response)));
      const client = createTestClient(transport, recordingWait([], waits));

      await expect(
        client[method](submissionCustomerCode, {
          deadlineMs: Date.now() + 10_000,
        }),
      ).resolves.toBeDefined();
      expect(waits).toEqual([status === 429 ? 2_000 : 1_000]);
      expect(transport).toHaveBeenCalledTimes(2);
      const [first, second] = transport.mock.calls;
      assert.isDefined(first);
      assert.isDefined(second);
      expect(new Request(...first).url).toBe(new Request(...second).url);
    }
  },
);

it.each(submissionReads)(
  "order submission: $method never retries twice or when policy forbids a retry",
  async ({ method }) => {
    const failures = [
      { status: 401, delay: "1", kind: "rejected_credentials", calls: 1 },
      { status: 429, delay: "30", kind: "rate_limited", calls: 1 },
      { status: 502, delay: "1", kind: "unavailable", calls: 1 },
      { status: 503, delay: "1", kind: "unavailable", calls: 2 },
      { status: 503, delay: "30", kind: "unavailable", calls: 1 },
      { status: 504, delay: "1", kind: "unavailable", calls: 1 },
    ];
    for (const { status, delay, kind, calls } of failures) {
      const transport = vi.fn<typeof fetch>(() =>
        Promise.resolve(
          new Response(null, { status, headers: { "Retry-After": delay } }),
        ),
      );
      const client = createTestClient(transport, recordingWait([]));

      await expect(
        client[method](submissionCustomerCode, {
          deadlineMs: Date.now() + 10_000,
        }),
      ).rejects.toMatchObject({ name: "ErpRequestError", kind, status });
      expect(transport).toHaveBeenCalledTimes(calls);
    }
  },
);

it.each(submissionReads)(
  "order submission: $method honors the caller's expired deadline before fetching",
  async ({ method }) => {
    const transport = vi.fn<typeof fetch>();
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "test-team-key",
      fetch: transport,
      now: () => 10_000,
    });

    await expect(
      client[method](submissionCustomerCode, { deadlineMs: 10_000 }),
    ).rejects.toMatchObject({ name: "ErpRequestError", kind: "timeout" });
    expect(transport).not.toHaveBeenCalled();
  },
);

it.each(submissionReads)(
  "order submission: $method sanitizes transport errors",
  async ({ method }) => {
    for (const [error, kind] of [
      [new TypeError("private transport detail"), "unavailable"],
      [new DOMException("private transport detail", "TimeoutError"), "timeout"],
    ] as const) {
      const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(error);
      await expect(
        createTestClient(fetch)[method](submissionCustomerCode),
      ).rejects.toMatchObject({
        name: "ErpRequestError",
        kind,
        message: expect.not.stringContaining("private transport detail"),
      });
      expect(fetch).toHaveBeenCalledOnce();
    }
  },
);

it.each(submissionReads)(
  "order submission: $method stops after a wait consumes its deadline",
  async ({ method }) => {
    let now = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "synthetic",
      fetch,
      now: () => now,
      wait: () => {
        now = 2_000;
        return Promise.resolve();
      },
    });
    await expect(
      client[method](submissionCustomerCode, { deadlineMs: 1_500 }),
    ).rejects.toMatchObject({
      name: "ErpRequestError",
      kind: "timeout",
    });
    expect(fetch).toHaveBeenCalledOnce();
  },
);

// Submission titles are checked for completeness across all pages.
function submissionTitles(count: number, first = 1) {
  return Array.from({ length: count }, (_, index) => ({
    ...submissionReceivable,
    numero: first + index,
  }));
}

function submissionPage(
  pagina: number,
  dados: object[],
  total: number,
  totalPaginas: number,
) {
  return { dados, pagina, tamanho: 50, total, totalPaginas };
}

function pagedClient(pages: object[]) {
  const requests: URL[] = [];
  const transport = vi.fn<typeof fetch>((input, init) => {
    requests.push(new URL(new Request(input, init).url));
    const body = pages[requests.length - 1];
    return Promise.resolve(
      body === undefined
        ? new Response(null, { status: 500 })
        : Response.json(body),
    );
  });
  return { client: createTestClient(transport), requests, transport };
}

it.each([
  { case: "one full page", counts: [50] },
  { case: "two pages", counts: [50, 3] },
  { case: "three pages", counts: [50, 50, 1] },
  { case: "three full pages", counts: [50, 50, 50] },
  { case: "four pages", counts: [50, 50, 50, 10] },
  { case: "five pages", counts: [50, 50, 50, 50, 1] },
])(
  "order submission: reads $case of titles, 50 per page",
  async ({ counts }) => {
    const total = counts.reduce((sum, count) => sum + count, 0);
    let first = 1;
    const pages = counts.map((count, index) => {
      const page = submissionPage(
        index + 1,
        submissionTitles(count, first),
        total,
        counts.length,
      );
      first += count;
      return page;
    });
    const { client, requests } = pagedClient(pages);

    const titles = await client.listCustomerReceivables(submissionCustomerCode);

    expect(titles).toHaveLength(total);
    expect(new Set(titles.map((title) => title.numero)).size).toBe(total);
    expect(requests).toHaveLength(counts.length);
    expect(requests.map((url) => Object.fromEntries(url.searchParams))).toEqual(
      counts.map((_, index) => ({
        cliente: submissionCustomerCode,
        emissaoDesde: "2026-10-01",
        pagina: String(index + 1),
        tamanho: "50",
      })),
    );
  },
);

it.each([
  {
    case: "a total that changes between pages",
    second: submissionPage(2, submissionTitles(3, 51), 54, 2),
  },
  {
    case: "a page count that changes between pages",
    second: submissionPage(2, submissionTitles(3, 51), 53, 3),
  },
  {
    case: "a title number repeated between pages",
    second: submissionPage(
      2,
      [...submissionTitles(2, 51), ...submissionTitles(1, 1)],
      53,
      2,
    ),
  },
  {
    case: "the wrong page number",
    second: submissionPage(1, submissionTitles(3, 51), 53, 2),
  },
  {
    case: "pages that do not add up to the total",
    second: submissionPage(2, submissionTitles(2, 51), 53, 2),
  },
  {
    case: "a title of another customer on a later page",
    second: submissionPage(
      2,
      [
        ...submissionTitles(2, 51),
        { ...submissionReceivable, numero: 99, cliente: "other" },
      ],
      53,
      2,
    ),
  },
])("order submission: rejects $case on the second page", async ({ second }) => {
  const { client, transport } = pagedClient([
    submissionPage(1, submissionTitles(50), 53, 2),
    second,
  ]);

  const error = await captureRejection(
    client.listCustomerReceivables(submissionCustomerCode),
  );

  expect(error).toMatchObject({
    name: "ErpRequestError",
    kind: "invalid_payload",
    page: 2,
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it("order submission: tells which title page failed", async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(submissionPage(1, submissionTitles(50), 53, 2)),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }));

  const error = await captureRejection(
    createTestClient(transport).listCustomerReceivables(submissionCustomerCode),
  );

  expect(error).toMatchObject({
    name: "ErpRequestError",
    kind: "rejected_credentials",
    status: 401,
    page: 2,
  });
});

it("order submission: reads every title page within the same deadline", async () => {
  let now = 0;
  const pages = [
    submissionPage(1, submissionTitles(50), 160, 4),
    submissionPage(2, submissionTitles(50, 51), 160, 4),
    submissionPage(3, submissionTitles(50, 101), 160, 4),
    submissionPage(4, submissionTitles(10, 151), 160, 4),
  ];
  let reads = 0;
  const transport = vi.fn<typeof fetch>(() => {
    const page = pages[reads];
    reads += 1;
    // The third page ends just before the deadline, the fourth one after it.
    now = reads === 4 ? 1_500 : reads * 300;
    return Promise.resolve(Response.json(page));
  });
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "synthetic",
    fetch: transport,
    now: () => now,
  });

  await expect(
    client.listCustomerReceivables(submissionCustomerCode, {
      deadlineMs: 1_000,
    }),
  ).rejects.toMatchObject({
    name: "ErpRequestError",
    kind: "timeout",
    page: 4,
  });
  expect(transport).toHaveBeenCalledTimes(4);
});

it("order submission: rejects a repeated title on the fourth page", async () => {
  const { client, transport } = pagedClient([
    submissionPage(1, submissionTitles(50), 160, 4),
    submissionPage(2, submissionTitles(50, 51), 160, 4),
    submissionPage(3, submissionTitles(50, 101), 160, 4),
    submissionPage(
      4,
      [...submissionTitles(9, 151), ...submissionTitles(1, 1)],
      160,
      4,
    ),
  ]);

  await expect(
    client.listCustomerReceivables(submissionCustomerCode),
  ).rejects.toMatchObject({
    name: "ErpRequestError",
    kind: "invalid_payload",
  });
  expect(transport).toHaveBeenCalledTimes(4);
});
