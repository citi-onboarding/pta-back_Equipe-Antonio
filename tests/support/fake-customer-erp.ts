// The ERP of the customer refresh tests, faked at `fetch`.

export interface ErpTitle {
  numero: number;
  cliente: string;
  pedidoErp: number;
  parcela: string;
  valorCentavos: number;
  emissao: string;
  vencimento: string;
  pagamento: string | null;
  status: "PAGO" | "EM_ABERTO" | "VENCIDO";
  atualizadoEm: string;
}

/** An ERP that knows every customer code; it has no titles until told. */
export function fakeCustomerErp(seller: string) {
  const calls: string[] = [];
  const requests: { method: string; url: URL; apiKey: string | null }[] = [];
  let titles: ErpTitle[] = [];
  let changes: Record<string, unknown> = {};
  let script: (url: URL) => Response | undefined = () => undefined;
  let beforeAnswer: (url: URL) => Promise<void> = () => Promise.resolve();
  const answer = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const message = new Request(input, init);
    const url = new URL(message.url);
    calls.push(url.pathname);
    requests.push({
      method: message.method,
      url,
      apiKey: message.headers.get("X-Api-Key"),
    });
    const scripted = script(url);
    if (scripted) return Promise.resolve(scripted);
    if (url.pathname === "/v1/titulos") {
      const page = Number(url.searchParams.get("pagina"));
      return Promise.resolve(
        Response.json({
          dados: titles.slice((page - 1) * 50, page * 50),
          pagina: page,
          tamanho: 50,
          total: titles.length,
          totalPaginas: Math.ceil(titles.length / 50),
        }),
      );
    }
    return Promise.resolve(
      Response.json({
        codigo: url.pathname.split("/").at(-1),
        razaoSocial: "Comercial Surubim",
        cnpj: "12.345.678/0001-90",
        cidade: "Surubim",
        uf: "PE",
        segmento: "Revendas",
        limiteCreditoCentavos: 5_000_000,
        vendedor: seller,
        dataCadastro: "2026-10-01",
        status: "ATIVO",
        atualizadoEm: "2026-12-07T10:00:00-03:00",
        ...changes,
      }),
    );
  };
  const transport: typeof fetch = async (input, init) => {
    await beforeAnswer(new URL(new Request(input, init).url));
    return answer(input, init);
  };
  return {
    transport,
    /** Holds a request until the returned promise settles. */
    holdBefore: (hold: (url: URL) => Promise<void>) => {
      beforeAnswer = hold;
    },
    calls,
    requests,
    /** Answers in place of the ERP when it returns a response. */
    answerWith: (next: (url: URL) => Response | undefined) => {
      script = next;
    },
    setTitles: (next: ErpTitle[]) => {
      titles = next;
    },
    /** Fields the ERP now has for the customer, over the defaults. */
    changeCustomer: (fields: Record<string, unknown>) => {
      changes = fields;
    },
  };
}
