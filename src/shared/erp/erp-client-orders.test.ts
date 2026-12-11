import { inspect } from "node:util";

import { assert, expect, it } from "vitest";

import { createErpClient } from "./erp-client.js";
import { ErpRequestError } from "./erp-request-error.js";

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

function recordingWait(waits: number[]) {
  return (ms: number) => {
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

const orderRequest = {
  idempotencyKey: "0b6f3f0e-3c57-4a52-9d2e-7a2b9f1c6d10",
  customerCode: "C0010",
  items: [
    { productCode: "P00012", quantity: 2 },
    { productCode: "P00099", quantity: 1 },
  ],
  portalReference: "0b6f3f0e-3c57-4a52-9d2e-7a2b9f1c6d10",
};

const acceptedOrder = {
  numero: 70001,
  cliente: "C0010",
  itens: [
    { produto: "P00012", quantidade: 2, precoUnitarioCentavos: 1890 },
    { produto: "P00099", quantidade: 1, precoUnitarioCentavos: 500 },
  ],
  valorTotalCentavos: 4280,
  referenciaPortal: orderRequest.portalReference,
};

function problem(status: number, body: object = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/problem+json",
      "Retry-After": "1",
    },
  });
}

function orderClient(answer: () => Response | Promise<Response>) {
  const requests: Request[] = [];
  const waits: number[] = [];
  const client = createTestClient((input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(answer());
  }, recordingWait(waits));
  return { client, requests, waits };
}

async function orderFailure(
  answer: () => Response | Promise<Response>,
  deadlineMs = Date.now() + 20_000,
) {
  const { client, requests, waits } = orderClient(answer);
  const error = await captureRejection(
    client.createOrder(orderRequest, { deadlineMs }),
  );
  assert.instanceOf(error, ErpRequestError);
  return { error, requests, waits };
}

it("creates an order with the idempotency key and without prices", async () => {
  const { client, requests } = orderClient(() =>
    Response.json(acceptedOrder, { status: 201 }),
  );

  const order = await client.createOrder(orderRequest, {
    deadlineMs: Date.now() + 20_000,
  });

  expect(requests).toHaveLength(1);
  const [request] = requests;
  assert.isDefined(request);
  expect(request.method).toBe("POST");
  expect(request.url).toBe("https://erp.example.test/v1/pedidos");
  expect(request.redirect).toBe("error");
  expect(request.headers.get("X-Api-Key")).toBe("test-team-key");
  expect(request.headers.get("Idempotency-Key")).toBe(
    orderRequest.idempotencyKey,
  );
  expect(request.headers.get("Content-Type")).toBe("application/json");
  expect(await request.text()).toBe(
    JSON.stringify({
      cliente: "C0010",
      itens: [
        { produto: "P00012", quantidade: 2 },
        { produto: "P00099", quantidade: 1 },
      ],
      referenciaPortal: orderRequest.portalReference,
    }),
  );
  expect(order).toEqual(acceptedOrder);
});

it("sends all 50 lines of the largest order", async () => {
  const items = Array.from({ length: 50 }, (_, index) => ({
    productCode: `P${String(index + 1).padStart(5, "0")}`,
    quantity: index === 0 ? 9999 : 1,
  }));
  const lines = items.map(({ productCode, quantity }) => ({
    produto: productCode,
    quantidade: quantity,
  }));
  const { client, requests } = orderClient(() =>
    Response.json(
      {
        ...acceptedOrder,
        itens: lines.map((line) => ({ ...line, precoUnitarioCentavos: 1 })),
      },
      { status: 201 },
    ),
  );

  await client.createOrder(
    { ...orderRequest, items },
    { deadlineMs: Date.now() + 20_000 },
  );

  const sent = (await requests[0]?.json()) as { itens: unknown };
  expect(sent.itens).toEqual(lines);
});

it("accepts any successful status with a matching order", async () => {
  const { client } = orderClient(() => Response.json(acceptedOrder));

  await expect(
    client.createOrder(orderRequest, { deadlineMs: Date.now() + 20_000 }),
  ).resolves.toEqual(acceptedOrder);
});

// S3-38-A3: the POST keeps the ERP's whole wait for the caller to store,
// without the five-minute cap of the read retries.
it.each([
  ["seconds above the read cap", 429, "3600", 3_600_000],
  ["an HTTP date", 429, "Fri, 04 Dec 2026 15:10:00 GMT", 600_000],
  ["no header", 429, undefined, undefined],
  ["an invalid header", 429, "soon", undefined],
  ["a 503", 503, "3600", undefined],
] as const)(
  "reports the Retry-After of an order answered with %s",
  async (_case, status, header, retryAfterMs) => {
    const nowMs = Date.parse("2026-12-04T15:00:00Z");
    const client = createErpClient({
      baseUrl: "https://erp.example.test",
      apiKey: "test-team-key",
      fetch: () =>
        Promise.resolve(
          new Response("{}", {
            status,
            headers: header === undefined ? {} : { "Retry-After": header },
          }),
        ),
      now: () => nowMs,
    });

    const error = await captureRejection(
      client.createOrder(orderRequest, { deadlineMs: nowMs + 20_000 }),
    );

    assert(error instanceof ErpRequestError);
    expect(error.retryAfterMs).toBe(retryAfterMs);
  },
);

it.each([
  [429, "rate_limited"],
  [401, "rejected_credentials"],
  [400, "invalid_request"],
  [409, "key_conflict"],
  [503, "uncertain"],
  [502, "uncertain"],
  [504, "uncertain"],
  [500, "uncertain"],
  [404, "uncertain"],
])(
  "classifies an order answered %i as %s without repeating it",
  async (status, kind) => {
    const { error, requests, waits } = await orderFailure(() =>
      problem(status),
    );

    expect(error).toMatchObject({ kind, status });
    expect(error.refusal).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(waits).toEqual([]);
  },
);

it.each([
  ["a dropped connection", () => Promise.reject(new TypeError("reset"))],
  [
    "a body that is not JSON",
    () => new Response("<html></html>", { status: 201 }),
  ],
  [
    "an order number that is not positive",
    () => Response.json({ ...acceptedOrder, numero: 0 }, { status: 201 }),
  ],
  [
    "another customer",
    () => Response.json({ ...acceptedOrder, cliente: "C0011" }),
  ],
  [
    "another reference",
    () => Response.json({ ...acceptedOrder, referenciaPortal: "other" }),
  ],
  [
    "a missing line",
    () =>
      Response.json({
        ...acceptedOrder,
        itens: acceptedOrder.itens.slice(1),
      }),
  ],
  [
    "another quantity",
    () =>
      Response.json({
        ...acceptedOrder,
        itens: acceptedOrder.itens.map((item) => ({ ...item, quantidade: 3 })),
      }),
  ],
  [
    "a repeated product",
    () =>
      Response.json({
        ...acceptedOrder,
        itens: [acceptedOrder.itens[0], acceptedOrder.itens[0]],
      }),
  ],
  [
    "a negative total",
    () => Response.json({ ...acceptedOrder, valorTotalCentavos: -1 }),
  ],
])("treats %s as an uncertain order", async (_case, answer) => {
  const { error, requests } = await orderFailure(answer);

  expect(error.kind).toBe("uncertain");
  expect(requests).toHaveLength(1);
});

it("aborts an order request at its deadline", async () => {
  const client = createTestClient(
    (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      }),
  );

  const error = await captureRejection(
    client.createOrder(orderRequest, { deadlineMs: Date.now() + 20 }),
  );

  assert.instanceOf(error, ErpRequestError);
  expect(error.kind).toBe("uncertain");
});

it.each([
  [
    "the item position",
    { erros: [{ campo: "itens.1.produto", mensagem: "produto não existe" }] },
    { productCodes: ["P00099"], customer: false },
  ],
  [
    "the messages and the detail",
    {
      detail: "Produto P00099 inativo; produto P77777 também.",
      erros: [{ campo: "itens", mensagem: "P00012 indisponível" }],
    },
    { productCodes: ["P00012", "P00099"], customer: false },
  ],
  [
    "the customer field",
    { erros: [{ campo: "cliente", mensagem: "cliente bloqueado" }] },
    { productCodes: [], customer: true },
  ],
  [
    "nothing the portal sent",
    {
      detail: "A requisição contém campos inválidos.",
      erros: [{ campo: "itens.7.produto", mensagem: "upstream-secret" }],
    },
    { productCodes: [], customer: false },
  ],
  [
    "an unrecognized body",
    { erros: "upstream-secret" },
    { productCodes: [], customer: false },
  ],
])(
  "reads from a refused order only what was sent: %s",
  async (_case, body, refusal) => {
    const { error, requests } = await orderFailure(() => problem(422, body));

    expect(error).toMatchObject({ kind: "invalid_request", status: 422 });
    expect(error.refusal).toEqual(refusal);
    expect(inspect(error, { depth: 5 })).not.toMatch(
      /upstream-secret|test-team-key|P77777|inválidos/,
    );
    expect(requests).toHaveLength(1);
  },
);

const searchedReference = orderRequest.portalReference;

function listedOrder(numero: number, referenciaPortal: string | null = null) {
  return {
    ...acceptedOrder,
    numero,
    status: "RECEBIDO",
    referenciaPortal,
  };
}

function orderPage(page: number, total: number, dados?: object[]) {
  const first = 70_000 + (page - 1) * 50;
  const size = Math.max(0, Math.min(50, total - (page - 1) * 50));
  return {
    dados:
      dados ??
      Array.from({ length: size }, (_, index) => listedOrder(first + index)),
    pagina: page,
    tamanho: 50,
    total,
    totalPaginas: Math.ceil(total / 50),
  };
}

function search(
  answers: (() => Response | Promise<Response>)[],
  deadlineMs = Date.now() + 15_000,
) {
  const requests: Request[] = [];
  const waits: number[] = [];
  const client = createTestClient((input, init) => {
    requests.push(new Request(input, init));
    const answer = answers[requests.length - 1];
    assert.isDefined(answer);
    return Promise.resolve(answer());
  }, recordingWait(waits));
  return {
    result: client.findOrdersByReference(searchedReference, { deadlineMs }),
    requests,
    waits,
  };
}

const pages =
  (...bodies: object[]) =>
  () =>
    bodies.map((body) => () => Response.json(body));

async function searchFailure(
  answers: (() => Response | Promise<Response>)[],
  deadlineMs?: number,
) {
  const attempt = search(answers, deadlineMs);
  const error = await captureRejection(attempt.result);
  assert.instanceOf(error, ErpRequestError);
  return { ...attempt, error };
}

it("reads every page of orders and returns all with the reference", async () => {
  const first = orderPage(1, 52);
  first.dados[3] = listedOrder(70_003, searchedReference);
  const second = orderPage(2, 52, [
    { ...listedOrder(70_050, "another"), status: "A_NEW_STATUS" },
    listedOrder(70_051, searchedReference),
  ]);
  const { result, requests } = search(pages(first, second)());

  const { orders: found, pages: read } = await result;

  expect(read).toBe(2);
  expect(found.map((order) => order.numero)).toEqual([70_003, 70_051]);
  expect(found[0]).toMatchObject({
    cliente: "C0010",
    itens: acceptedOrder.itens,
    valorTotalCentavos: 4280,
    referenciaPortal: searchedReference,
  });
  expect(
    requests.map((request) => {
      const url = new URL(request.url);
      return [request.method, url.pathname, url.search];
    }),
  ).toEqual([
    ["GET", "/v1/pedidos", "?pagina=1&tamanho=50"],
    ["GET", "/v1/pedidos", "?pagina=2&tamanho=50"],
  ]);
  expect(requests[0]?.headers.get("X-Api-Key")).toBe("test-team-key");
});

// 8.7: the reference is optional when an order is created, so an order made
// outside the portal may come without it, or without other fields; it must
// not blind the search for the portal order.
it("ignores orders of others that lack the reference, the items or the totals", async () => {
  const { referenciaPortal: _omitted, ...withoutReference } =
    listedOrder(70_001);
  const withoutContent = {
    numero: 70_002,
    status: "CANCELADO",
    referenciaPortal: "another",
  };
  const ours = listedOrder(70_003, searchedReference);
  const { result } = search(
    pages(orderPage(1, 3, [withoutReference, withoutContent, ours]))(),
  );

  await expect(result).resolves.toEqual({ orders: [ours], pages: 1 });
  expect(_omitted).toBeNull();
});

// The shape of one page of GET /v1/pedidos as the team ERP answered on
// 2026-12-05, with every value replaced by a synthetic one.
const erpListingSample = {
  dados: [
    {
      numero: 70_101,
      status: "RECEBIDO",
      cliente: "C9999",
      itens: [
        {
          produto: "P99999",
          descricao: "Synthetic product",
          quantidade: 1,
          precoUnitarioCentavos: 100,
          subtotalCentavos: 100,
        },
      ],
      valorTotalCentavos: 100,
      referenciaPortal: "synthetic-reference",
      criadoEm: "2026-12-04T00:00:00Z",
    },
    {
      numero: 70_102,
      status: "RECEBIDO",
      cliente: "C0010",
      itens: [
        {
          produto: "P00012",
          descricao: "Synthetic product",
          quantidade: 2,
          precoUnitarioCentavos: 1890,
          subtotalCentavos: 3780,
        },
        {
          produto: "P00099",
          descricao: "Synthetic product",
          quantidade: 1,
          precoUnitarioCentavos: 500,
          subtotalCentavos: 500,
        },
      ],
      valorTotalCentavos: 4280,
      referenciaPortal: searchedReference,
      criadoEm: "2026-12-05T00:00:00Z",
    },
  ],
  pagina: 1,
  tamanho: 50,
  total: 2,
  totalPaginas: 1,
};

it("reads a listing with the shape the team ERP answers", async () => {
  const { result } = search(pages(erpListingSample)());

  const { orders: found } = await result;

  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({
    numero: 70_102,
    status: "RECEBIDO",
    cliente: "C0010",
    valorTotalCentavos: 4280,
    referenciaPortal: searchedReference,
  });
});

it("tells how many pages a full search read", async () => {
  const { result, requests } = search(
    pages(orderPage(1, 120), orderPage(2, 120), orderPage(3, 120))(),
  );

  await expect(result).resolves.toEqual({ orders: [], pages: 3 });
  expect(requests).toHaveLength(3);
});

it.each([0, 1])(
  "concludes that nothing exists in an empty listing with %i pages",
  async (totalPaginas) => {
    const { result, requests } = search(
      pages({ ...orderPage(1, 0), totalPaginas })(),
    );

    await expect(result).resolves.toEqual({ orders: [], pages: 1 });
    expect(requests).toHaveLength(1);
  },
);

it.each([
  ["a changing total", [orderPage(1, 52), orderPage(2, 53)]],
  [
    "a changing page count",
    [orderPage(1, 52), { ...orderPage(2, 52), totalPaginas: 3 }],
  ],
  [
    "a page count that does not fit",
    [{ ...orderPage(1, 52), totalPaginas: 1 }],
  ],
  ["a wrong page number", [{ ...orderPage(1, 2), pagina: 2 }]],
  ["a wrong page size", [{ ...orderPage(1, 2), tamanho: 20 }]],
  [
    "a short page before the last one",
    [orderPage(1, 52, orderPage(1, 49).dados), orderPage(2, 52)],
  ],
  [
    "a short last page",
    [orderPage(1, 52), orderPage(2, 52, [listedOrder(70_050)])],
  ],
  [
    "an order repeated across pages",
    [
      orderPage(1, 52),
      orderPage(2, 52, [listedOrder(70_000), listedOrder(70_051)]),
    ],
  ],
  ["an invalid order", [orderPage(1, 1, [{ numero: "70001" }])]],
  [
    "an order with the reference but without its items",
    [
      orderPage(1, 1, [
        {
          numero: 70_001,
          status: "RECEBIDO",
          cliente: "C0010",
          referenciaPortal: searchedReference,
        },
      ]),
    ],
  ],
])("does not conclude anything from %s", async (_case, bodies) => {
  const { error } = await searchFailure(pages(...bodies)());

  expect(error.kind).toBe("invalid_payload");
});

it.each([429, 503])(
  "repeats an order page answered %i only once",
  async (status) => {
    const { result, requests, waits } = search([
      () => problem(status),
      () => Response.json(orderPage(1, 0)),
    ]);

    await expect(result).resolves.toEqual({ orders: [], pages: 1 });
    expect(requests).toHaveLength(2);
    expect(waits).toEqual([1000]);
  },
);

it.each([
  ["a persistent outage", () => problem(503), "unavailable"],
  ["a gateway failure", () => problem(502), "unavailable"],
  [
    "a dropped connection",
    () => Promise.reject(new TypeError("reset")),
    "unavailable",
  ],
])("fails the order search on %s", async (_case, answer, kind) => {
  const { error } = await searchFailure([answer, answer]);

  expect(error.kind).toBe(kind);
});

it("shares one deadline across the order pages", async () => {
  let nowMs = 0;
  let calls = 0;
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "test-team-key",
    now: () => nowMs,
    fetch: () => {
      calls += 1;
      nowMs += 15_000;
      return Promise.resolve(Response.json(orderPage(calls, 52)));
    },
  });

  const error = await captureRejection(
    client.findOrdersByReference(searchedReference, { deadlineMs: 15_000 }),
  );

  assert.instanceOf(error, ErpRequestError);
  expect(error.kind).toBe("timeout");
  expect(calls).toBe(1);
});

// 35.1(b): with `notBefore`, the search reads from the last page back and
// stops after a page whose rows were all created before that instant.
const createdBase = Date.parse("2026-12-06T12:00:00.000Z");

function createdAt(index: number): string {
  return new Date(createdBase + index * 60_000).toISOString();
}

function datedRow(index: number, referenciaPortal: string | null = null) {
  return {
    ...listedOrder(70_000 + index, referenciaPortal),
    criadoEm: createdAt(index),
  };
}

function datedPage(
  page: number,
  total: number,
  edit: (rows: object[]) => object[] = (rows) => rows,
) {
  const start = (page - 1) * 50;
  const size = Math.max(0, Math.min(50, total - start));
  return orderPage(
    page,
    total,
    edit(Array.from({ length: size }, (_, offset) => datedRow(start + offset))),
  );
}

function listing(answer: (page: number, call: number) => object) {
  const requests: Request[] = [];
  const client = createTestClient((input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    const page = Number(new URL(request.url).searchParams.get("pagina"));
    return Promise.resolve(Response.json(answer(page, requests.length)));
  });
  const pagesRead = () =>
    requests.map((request) =>
      Number(new URL(request.url).searchParams.get("pagina")),
    );
  return { client, requests, pagesRead };
}

const fromEnd = (notBefore: Date) => ({
  deadlineMs: Date.now() + 15_000,
  notBefore,
});

it("reads back past the page of the order and stops after a page older than the anchor", async () => {
  const ours = datedRow(249, searchedReference);
  const { client, pagesRead } = listing((page) =>
    datedPage(page, 250, (rows) =>
      page === 5 ? [...rows.slice(0, 49), ours] : rows,
    ),
  );

  await expect(
    client.findOrdersByReference(
      searchedReference,
      fromEnd(new Date(createdAt(240))),
    ),
  ).resolves.toEqual({
    orders: [listedOrder(70_249, searchedReference)],
    pages: 3,
  });
  expect(pagesRead()).toEqual([1, 5, 4]);
});

it("proves an absence by reading back to the first page older than the anchor", async () => {
  const { client, pagesRead } = listing((page) => datedPage(page, 250));

  await expect(
    client.findOrdersByReference(
      searchedReference,
      fromEnd(new Date(createdAt(150))),
    ),
  ).resolves.toEqual({ orders: [], pages: 4 });
  expect(pagesRead()).toEqual([1, 5, 4, 3]);
});

it("reads every page from the end when no page reaches before the anchor", async () => {
  const { client, pagesRead } = listing((page) => datedPage(page, 150));

  await expect(
    client.findOrdersByReference(
      searchedReference,
      fromEnd(new Date(createdBase - 60_000)),
    ),
  ).resolves.toEqual({ orders: [], pages: 3 });
  expect(pagesRead()).toEqual([1, 3, 2]);
});

it("reads a single page once with an anchor", async () => {
  const { client, pagesRead } = listing((page) => datedPage(page, 3));

  await expect(
    client.findOrdersByReference(
      searchedReference,
      fromEnd(new Date(createdAt(1))),
    ),
  ).resolves.toEqual({ orders: [], pages: 1 });
  expect(pagesRead()).toEqual([1]);
});

it("reads every page from the start without an anchor", async () => {
  const { client, pagesRead } = listing((page) => datedPage(page, 250));

  await expect(
    client.findOrdersByReference(searchedReference, {
      deadlineMs: Date.now() + 15_000,
    }),
  ).resolves.toEqual({ orders: [], pages: 5 });
  expect(pagesRead()).toEqual([1, 2, 3, 4, 5]);
});

const withCreatedAt = (index: number, criadoEm: unknown) => {
  const row: Record<string, unknown> = { ...datedRow(index) };
  if (criadoEm === undefined) delete row.criadoEm;
  else row.criadoEm = criadoEm;
  return row;
};

it.each([
  [
    "a number out of order in a page",
    (rows: object[]) => [rows[1], rows[0], ...rows.slice(2)] as object[],
    5,
  ],
  [
    "a creation time going back in a page",
    (rows: object[]) => [
      ...rows.slice(0, 10),
      { ...datedRow(210), criadoEm: createdAt(100) },
      ...rows.slice(11),
    ],
    5,
  ],
  [
    "a creation time going back across pages",
    (rows: object[]) => [
      ...rows.slice(0, 49),
      { ...datedRow(199), criadoEm: createdAt(230) },
    ],
    4,
  ],
  [
    "a row without its creation time",
    (rows: object[]) => [withCreatedAt(200, undefined), ...rows.slice(1)],
    5,
  ],
  [
    "a creation time without an offset",
    (rows: object[]) => [
      withCreatedAt(200, "2026-12-06T15:20:00"),
      ...rows.slice(1),
    ],
    5,
  ],
  [
    "a creation date without a time",
    (rows: object[]) => [withCreatedAt(200, "2026-12-06"), ...rows.slice(1)],
    5,
  ],
])(
  "falls back to reading every page on %s",
  async (_case, edit, editedPage) => {
    const { client, pagesRead } = listing((page) =>
      datedPage(page, 250, (rows) => (page === editedPage ? edit(rows) : rows)),
    );

    const read = editedPage === 5 ? [1, 5, 2, 3, 4, 5] : [1, 5, 4, 2, 3, 4, 5];

    await expect(
      client.findOrdersByReference(
        searchedReference,
        fromEnd(new Date(createdAt(120))),
      ),
    ).resolves.toEqual({ orders: [], pages: read.length });
    // The doubt sends the search back to every page from the first one read.
    expect(pagesRead()).toEqual(read);
  },
);

it("restarts once when the total changes during the search", async () => {
  const { client, pagesRead } = listing((page, call) =>
    datedPage(page, call === 2 ? 251 : 250),
  );

  await expect(
    client.findOrdersByReference(
      searchedReference,
      fromEnd(new Date(createdAt(160))),
    ),
  ).resolves.toEqual({ orders: [], pages: 6 });
  expect(pagesRead()).toEqual([1, 5, 1, 5, 4, 3]);
});

it("fails when the total changes again after the restart", async () => {
  const { client, pagesRead } = listing((page, call) =>
    datedPage(page, call === 2 || call === 4 ? 251 : 250),
  );

  const error = await captureRejection(
    client.findOrdersByReference(
      searchedReference,
      fromEnd(new Date(createdAt(160))),
    ),
  );

  assert.instanceOf(error, ErpRequestError);
  expect(error.kind).toBe("invalid_payload");
  expect(pagesRead()).toEqual([1, 5, 1, 5]);
});

it.each([
  [
    "a short first page",
    (page: number) =>
      datedPage(page, 120, (rows) => (page === 1 ? rows.slice(1) : rows)),
  ],
  [
    "an order with the reference but without its items",
    (page: number) =>
      datedPage(page, 120, (rows) =>
        page === 3
          ? [
              ...rows.slice(0, 19),
              {
                numero: 70_119,
                referenciaPortal: searchedReference,
                criadoEm: createdAt(119),
              },
            ]
          : rows,
      ),
  ],
])(
  "does not conclude anything from %s with an anchor",
  async (_case, answer) => {
    const { client } = listing(answer);

    const error = await captureRejection(
      client.findOrdersByReference(
        searchedReference,
        fromEnd(new Date(createdAt(110))),
      ),
    );

    assert.instanceOf(error, ErpRequestError);
    expect(error.kind).toBe("invalid_payload");
  },
);

// S3-19 (D-A): one page of the order listing, read for the monthly count.
function countingPage(
  page: number,
  dados: object[],
  { total = 120, totalPaginas = 3, tamanho = 50 } = {},
) {
  return { dados, pagina: page, tamanho, total, totalPaginas };
}

it("reads one page of orders for the count, keeping only counts and times", async () => {
  const requests: Request[] = [];
  const client = createTestClient((input, init) => {
    requests.push(new Request(input, init));
    return Promise.resolve(
      Response.json(
        countingPage(2, [
          {
            ...listedOrder(70_050, "portal-reference-secret"),
            criadoEm: "2026-12-06T12:00:00-03:00",
          },
          { ...listedOrder(70_051), criadoEm: "not-a-date" },
          listedOrder(70_052),
          { numero: 70_053, referenciaPortal: "" },
        ]),
      ),
    );
  });

  const result = await client.readOrdersPage({
    page: 2,
    pageSize: 50,
    deadlineMs: Date.now() + 15_000,
  });

  expect(requests).toHaveLength(1);
  expect(new URL(requests[0]?.url ?? "").search).toBe("?pagina=2&tamanho=50");
  expect(result).toEqual({
    page: 2,
    total: 120,
    totalPages: 3,
    rows: [
      {
        numero: 70_050,
        hasPortalReference: true,
        createdAt: new Date("2026-12-06T15:00:00.000Z"),
      },
      { numero: 70_051, hasPortalReference: false, createdAt: null },
      { numero: 70_052, hasPortalReference: false, createdAt: null },
      { numero: 70_053, hasPortalReference: false, createdAt: null },
    ],
  });
  // The reference itself never leaves the client.
  expect(JSON.stringify(result)).not.toContain("portal-reference-secret");
});

it("refuses a counted page other than the one requested", async () => {
  const { client } = orderClient(() =>
    Response.json(countingPage(1, [listedOrder(70_001)])),
  );

  const error = await captureRejection(
    client.readOrdersPage({
      page: 2,
      pageSize: 50,
      deadlineMs: Date.now() + 15_000,
    }),
  );

  assert.instanceOf(error, ErpRequestError);
  expect(error.kind).toBe("invalid_payload");
});

it("refuses a counted page of another size", async () => {
  const { client } = orderClient(() =>
    Response.json(countingPage(1, [listedOrder(70_001)], { tamanho: 20 })),
  );

  const error = await captureRejection(
    client.readOrdersPage({
      page: 1,
      pageSize: 50,
      deadlineMs: Date.now() + 15_000,
    }),
  );

  assert.instanceOf(error, ErpRequestError);
  expect(error.kind).toBe("invalid_payload");
});

it("waits for Retry-After once when counting and tells the caller", async () => {
  const waits: number[] = [];
  const retries: string[] = [];
  let calls = 0;
  const client = createTestClient(() => {
    calls += 1;
    return Promise.resolve(
      calls === 1
        ? problem(429)
        : Response.json(countingPage(1, [listedOrder(70_001)])),
    );
  }, recordingWait(waits));

  await client.readOrdersPage({
    page: 1,
    pageSize: 50,
    deadlineMs: Date.now() + 15_000,
    onRetry: (kind) => retries.push(kind),
  });

  expect(calls).toBe(2);
  expect(waits).toEqual([1000]);
  expect(retries).toEqual(["rate_limited"]);
});

it("stops counting at the round deadline", async () => {
  const { client, requests } = orderClient(() =>
    Response.json(countingPage(1, [listedOrder(70_001)])),
  );

  const error = await captureRejection(
    client.readOrdersPage({
      page: 1,
      pageSize: 50,
      deadlineMs: Date.now() - 1,
    }),
  );

  assert.instanceOf(error, ErpRequestError);
  expect(error.kind).toBe("timeout");
  expect(requests).toHaveLength(0);
});
