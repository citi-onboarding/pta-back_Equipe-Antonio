// The ERP of the order tests, faked at `fetch`.

export interface ErpCall {
  method: string;
  path: string;
  idempotencyKey: string | null;
  body: string;
}

export interface SentBody {
  cliente: string;
  itens: { produto: string; quantidade: number }[];
  referenciaPortal: string;
}

export function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

export function upstreamProblem(
  status: number,
  extra: object = {},
  headers: Record<string, string> = {},
) {
  return new Response(
    JSON.stringify({ detail: "synthetic-upstream-secret", ...extra }),
    {
      status,
      headers: { "Content-Type": "application/problem+json", ...headers },
    },
  );
}

/** An ERP that keeps the orders it created, by idempotency key. */
export function fakeErp() {
  const calls: ErpCall[] = [];
  const orders = new Map<string, Record<string, unknown>>();
  let price = 1_890;
  let next = 70_001;
  let customerStatus = "ATIVO";
  let creditLimitCents = 1_000_000;
  let customerSeller = "Patrícia Lins";
  let customerFailure: number | undefined;
  let hangCustomerRead = false;
  let titles: Record<string, unknown>[] = [];

  function create(key: string, body: SentBody) {
    const existing = orders.get(key);
    if (existing) return existing;
    const itens = body.itens.map((item) => ({
      ...item,
      precoUnitarioCentavos: price,
    }));
    const order = {
      numero: next++,
      status: "RECEBIDO",
      cliente: body.cliente,
      itens,
      valorTotalCentavos: itens.reduce(
        (sum, item) => sum + item.quantidade * price,
        0,
      ),
      referenciaPortal: body.referenciaPortal,
    };
    orders.set(key, order);
    return order;
  }

  const posts: ((
    accept: () => Response,
    create_: () => void,
  ) => Response | Promise<Response>)[] = [];
  const listings: (() => Response | Promise<Response>)[] = [];
  let beforeTitles = () => Promise.resolve();

  const transport: typeof fetch = async (input, init) => {
    const message = new Request(input, init);
    const url = new URL(message.url);
    const body = await message.text();
    calls.push({
      method: message.method,
      path: url.pathname,
      idempotencyKey: message.headers.get("Idempotency-Key"),
      body,
    });
    if (url.pathname === "/v1/clientes/C0010") {
      if (hangCustomerRead) {
        // Listen on the caller's signal: the copy made by `new Request`
        // follows it only through a weak reference, so after a garbage
        // collection it may never abort and the read would hang.
        const signal = init?.signal ?? message.signal;
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            reject(
              new DOMException("Synthetic ERP read aborted", "AbortError"),
            );
          };
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        });
      }
      if (customerFailure !== undefined) {
        return upstreamProblem(customerFailure);
      }
      return Response.json({
        codigo: "C0010",
        razaoSocial: "Synthetic customer",
        cnpj: "00000000000191",
        cidade: "Recife",
        uf: "PE",
        segmento: "Construtoras",
        limiteCreditoCentavos: creditLimitCents,
        vendedor: customerSeller,
        dataCadastro: "2026-10-01",
        status: customerStatus,
        atualizadoEm: "2026-12-01T00:00:00Z",
      });
    }
    if (url.pathname === "/v1/titulos") {
      await beforeTitles();
      const page = Number(url.searchParams.get("pagina") ?? "1");
      const size = Number(url.searchParams.get("tamanho") ?? "50");
      return Response.json({
        dados: titles.slice((page - 1) * size, page * size),
        pagina: page,
        tamanho: size,
        total: titles.length,
        totalPaginas: Math.ceil(titles.length / size),
      });
    }
    if (message.method === "POST") {
      const key = message.headers.get("Idempotency-Key") ?? "";
      const parsed = JSON.parse(body) as SentBody;
      const accept = () => Response.json(create(key, parsed), { status: 201 });
      const scripted = posts.shift();
      return scripted ? scripted(accept, () => create(key, parsed)) : accept();
    }
    const scripted = listings.shift();
    if (scripted) return scripted();
    const dados = [...orders.values()];
    return Response.json({
      dados,
      pagina: 1,
      tamanho: 50,
      total: dados.length,
      totalPaginas: dados.length === 0 ? 0 : 1,
    });
  };

  const count = (method: string, path: string) =>
    calls.filter((call) => call.method === method && call.path === path).length;

  return {
    transport,
    calls,
    orders,
    posts,
    listings,
    create,
    postCalls: () => calls.filter((call) => call.method === "POST"),
    postCount: () => count("POST", "/v1/pedidos"),
    holdTitles: (hold: () => Promise<void>) => {
      beforeTitles = hold;
    },
    setPrice: (cents: number) => {
      price = cents;
    },
    setCustomerSeller: (name: string) => {
      customerSeller = name;
    },
    /** Every customer read answers this status from now on. */
    failCustomerReads: (status: number) => {
      customerFailure = status;
    },
    setCreditLimit: (cents: number) => {
      creditLimitCents = cents;
    },
    addTitle: (title: {
      numero: number;
      valorCentavos: number;
      vencimento: string;
      emissao: string;
      pedidoErp: number;
      pagamento: string | null;
    }) => {
      titles.push({
        cliente: "C0010",
        parcela: "1/1",
        status: title.vencimento < "2026-12-04" ? "VENCIDO" : "EM_ABERTO",
        atualizadoEm: "2026-12-01T00:00:00Z",
        ...title,
      });
    },
    hangCustomerReads: () => {
      hangCustomerRead = true;
    },
    /** One unpaid title of the customer, in the receivables coverage. */
    addUnpaidTitle: (amountCents: number, dueOn: string) => {
      titles = [
        ...titles,
        {
          numero: titles.length + 1,
          cliente: "C0010",
          pedidoErp: 1,
          parcela: "1/1",
          valorCentavos: amountCents,
          emissao: "2026-10-01",
          vencimento: dueOn,
          pagamento: null,
          status: dueOn < "2026-12-04" ? "VENCIDO" : "EM_ABERTO",
          atualizadoEm: "2026-12-01T00:00:00Z",
        },
      ];
    },
    setCustomerStatus: (status: string) => {
      customerStatus = status;
    },
  };
}
