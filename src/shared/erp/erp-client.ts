import { z } from "zod";

import {
  ErpRequestError,
  ErpUnexpectedStatusError,
  failureKindForStatus,
  type ErpFailureKind,
  type ErpOrderRefusal,
} from "./erp-request-error.js";
import { int4 } from "./erp-int4.js";
import {
  createdOrderSchema,
  listedOrderSchema,
  listingRowSchema,
  matchesRequest,
  orderCreatedAtSchema,
  orderFailureKinds,
  orderRequestBody,
  refusalOf,
  type ErpCreatedOrder,
  type ErpListedOrder,
  type ErpOrderRequest,
} from "./erp-order.js";
import { invalidPageError, readAllPages } from "./erp-pages.js";
import { ERP_RECEIVABLES_START } from "./erp-receivables-start.js";

/** Why the client waited to repeat a request. */
export type ErpRetryKind = Extract<
  ErpFailureKind,
  "rate_limited" | "unavailable"
>;

function pageOf<ItemSchema extends z.ZodType>(itemSchema: ItemSchema) {
  return z.object({
    dados: z.array(itemSchema),
    pagina: int4,
    tamanho: int4,
    total: int4,
    totalPaginas: int4,
  });
}

/** Calendar dates as in the Swagger examples, such as `2021-12-20`. */
const erpDate = z.iso.date();
/** Modification times with an offset, such as `2026-11-05T09:00:00-03:00`. */
const erpDateTime = z.iso.datetime({ offset: true });

const customerSchema = z.object({
  codigo: z.string(),
  razaoSocial: z.string(),
  cnpj: z.string(),
  cidade: z.string(),
  uf: z.string(),
  segmento: z.string(),
  limiteCreditoCentavos: int4,
  vendedor: z.string(),
  dataCadastro: erpDate,
  status: z.enum(["ATIVO", "BLOQUEADO", "INATIVO"]),
  atualizadoEm: erpDateTime,
});

const customerPageSchema = pageOf(customerSchema);

export type ErpCustomer = z.output<typeof customerSchema>;

const productSchema = z.object({
  codigo: z.string(),
  descricao: z.string(),
  categoria: z.string(),
  unidade: z.string(),
  precoTabelaCentavos: int4,
  ativo: z.boolean(),
  atualizadoEm: erpDateTime,
});

const productPageSchema = pageOf(productSchema);

export type ErpProduct = z.output<typeof productSchema>;

const receivableSchema = z.object({
  numero: int4,
  cliente: z.string(),
  pedidoErp: int4,
  parcela: z.string(),
  valorCentavos: int4,
  emissao: erpDate,
  vencimento: erpDate,
  pagamento: erpDate.nullable(),
  status: z.enum(["PAGO", "EM_ABERTO", "VENCIDO"]),
  atualizadoEm: erpDateTime,
});

const receivablePageSchema = pageOf(receivableSchema);

export type ErpReceivable = z.output<typeof receivableSchema>;

const orderPageSchema = pageOf(listingRowSchema);
type OrderPage = z.output<typeof orderPageSchema>;
type ListingRow = z.output<typeof listingRowSchema>;

/** The total of the order listing changed while it was being read. */
class OrderListingChanged extends Error {
  constructor(readonly page: number) {
    super("The ERP order listing changed while it was read.");
  }
}

/** Milliseconds since the epoch, or undefined when no offset is given. */
function orderCreatedAt(row: ListingRow): number | undefined {
  const parsed = orderCreatedAtSchema.safeParse(row.criadoEm);
  return parsed.success ? Date.parse(parsed.data) : undefined;
}
// The Swagger maximum page size.
const orderSearchPageSize = 50;

const unadvertisedOutageDelayMs = 1000;
const maxClientRetryDelayMs = 5 * 60 * 1000;
// D28: the Swagger maximum page size, and at most 3 pages, so a submission
// makes at most 4 reads (the customer and the title pages).
const submissionReceivablesPageSize = 50;
const submissionReceivablesMaxPages = 3;

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fullWeekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const imfDate =
  /^(?<weekday>Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?<day>\d{2}) (?<month>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?<year>\d{4}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2}) GMT$/;
const rfc850Date =
  /^(?<weekday>Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?<day>\d{2})-(?<month>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(?<year>\d{2}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2}) GMT$/;
const asctimeDate =
  /^(?<weekday>Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?<month>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?<day> [1-9]|\d{2}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2}) (?<year>\d{4})$/;

function utcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, 0);
  return date;
}

function httpDateMs(value: string, nowMs: number): number | undefined {
  const imf = imfDate.exec(value);
  const rfc850 = imf ? null : rfc850Date.exec(value);
  const asctime = imf || rfc850 ? null : asctimeDate.exec(value);
  const match = imf ?? rfc850 ?? asctime;
  const groups = match?.groups;
  if (!groups) return undefined;

  const month = months.indexOf(groups.month ?? "");
  const day = Number(groups.day);
  const hour = Number(groups.hour);
  const minute = Number(groups.minute);
  const second = Number(groups.second);
  const leapSecond = second === 60;
  if (leapSecond && (hour !== 23 || minute !== 59)) return undefined;
  const calendarSecond = leapSecond ? 59 : second;
  const leapSecondMs = leapSecond ? 1_000 : 0;
  let year = Number(groups.year);
  if (rfc850) {
    const fiftyYearsFromNow = new Date(nowMs);
    fiftyYearsFromNow.setUTCFullYear(fiftyYearsFromNow.getUTCFullYear() + 50);
    year += Math.floor(fiftyYearsFromNow.getUTCFullYear() / 100) * 100;
    const candidate = utcDate(year, month, day, hour, minute, calendarSecond);
    if (candidate.getTime() + leapSecondMs > fiftyYearsFromNow.getTime()) {
      year -= 100;
    }
  }

  const date = utcDate(year, month, day, hour, minute, calendarSecond);
  const expectedWeekday = rfc850
    ? fullWeekdays[date.getUTCDay()]
    : weekdays[date.getUTCDay()];
  if (
    year < 1 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== calendarSecond ||
    expectedWeekday !== groups.weekday
  ) {
    return undefined;
  }
  return date.getTime() + leapSecondMs;
}

function advertisedDelayMs(
  response: Response,
  nowMs: number,
): number | undefined {
  const retryAfter = response.headers.get("Retry-After");
  if (retryAfter === null) return undefined;
  if (/^\d+$/.test(retryAfter)) {
    const delayMs = Number(retryAfter) * 1000;
    return Number.isSafeInteger(delayMs) &&
      Number.isFinite(new Date(nowMs + delayMs).getTime())
      ? delayMs
      : undefined;
  }

  const dateMs = httpDateMs(retryAfter, nowMs);
  return dateMs === undefined ? undefined : Math.max(0, dateMs - nowMs);
}

function retryDelayMs(response: Response, nowMs: number): number | undefined {
  if (response.status !== 429 && response.status !== 503) return undefined;

  if (response.headers.get("Retry-After") === null && response.status === 503) {
    return unadvertisedOutageDelayMs;
  }

  const delayMs = advertisedDelayMs(response, nowMs);
  return delayMs !== undefined && delayMs < maxClientRetryDelayMs
    ? delayMs
    : undefined;
}

interface ReadOptions {
  /** Absolute round deadline in milliseconds since the Unix epoch. */
  deadlineMs?: number;
  /** Told just before the client waits to repeat a 429 or 503 request. */
  onRetry?: (kind: ErpRetryKind) => void;
}

interface ListQuery extends ReadOptions {
  page: number;
  pageSize: number;
  updatedSince?: string;
}

export function createErpClient(options: {
  baseUrl: string;
  apiKey: string;
  fetch: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  async function readJson<Schema extends z.ZodType>(
    url: URL,
    operation: string,
    schema: Schema,
    query: ReadOptions,
    {
      expectsNotFound = false,
      submissionRead = false,
    }: {
      expectsNotFound?: boolean;
      submissionRead?: boolean;
    } = {},
  ): Promise<z.output<Schema>> {
    const controller = new AbortController();
    const timeoutError = () =>
      new ErpRequestError(`ERP ${operation} exceeded the round deadline.`, {
        kind: "timeout",
        status: undefined,
        retryAfterMs: undefined,
      });
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    if (query.deadlineMs !== undefined) {
      const remainingMs = query.deadlineMs - now();
      if (remainingMs <= 0) throw timeoutError();
      deadlineTimer = setTimeout(() => {
        controller.abort(timeoutError());
      }, remainingMs);
    }
    try {
      const checkDeadline = () => {
        controller.signal.throwIfAborted();
        if (
          submissionRead &&
          query.deadlineMs !== undefined &&
          now() >= query.deadlineMs
        ) {
          throw timeoutError();
        }
      };
      const request = async () => {
        checkDeadline();
        let response: Response;
        try {
          response = await options.fetch(url, {
            headers: { "X-Api-Key": options.apiKey },
            redirect: "error",
            signal: controller.signal,
          });
        } catch (error) {
          if (!submissionRead) throw error;
          checkDeadline();
          if (error instanceof Error && error.name === "TimeoutError") {
            throw timeoutError();
          }
          throw new ErpRequestError(`ERP ${operation} transport failed.`, {
            kind: "unavailable",
            status: undefined,
            retryAfterMs: undefined,
          });
        }
        if (submissionRead) checkDeadline();
        return response;
      };
      let response = await request();
      const delayMs = retryDelayMs(response, now());
      if (
        delayMs !== undefined &&
        (query.deadlineMs === undefined || delayMs < query.deadlineMs - now())
      ) {
        await response.body?.cancel();
        query.onRetry?.(
          response.status === 429 ? "rate_limited" : "unavailable",
        );
        await wait(delayMs);
        response = await request();
      }
      if (!response.ok) {
        const message = `ERP ${operation} failed with HTTP ${String(response.status)}.`;
        const kind =
          expectsNotFound && response.status === 404
            ? "not_found"
            : failureKindForStatus(response.status);
        if (kind !== undefined) {
          throw new ErpRequestError(message, {
            kind,
            status: response.status,
            retryAfterMs: advertisedDelayMs(response, now()),
          });
        }
        throw new ErpUnexpectedStatusError(message, response.status);
      }
      const invalidPayload = () =>
        new ErpRequestError(`ERP ${operation} returned an invalid payload.`, {
          kind: "invalid_payload",
          status: response.status,
          retryAfterMs: undefined,
        });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        checkDeadline();
        throw invalidPayload();
      }
      if (submissionRead) checkDeadline();
      const result = schema.safeParse(body);
      if (!result.success) throw invalidPayload();
      return result.data;
    } catch (error) {
      if (controller.signal.aborted) throw timeoutError();
      throw error;
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  function listPage<PageSchema extends z.ZodType>(
    path: string,
    operation: string,
    pageSchema: PageSchema,
    query: ListQuery,
    filters?: Record<string, string>,
    submissionRead = false,
  ): Promise<z.output<PageSchema>> {
    const url = new URL(path, options.baseUrl);
    url.search = new URLSearchParams(filters).toString();
    url.searchParams.set("pagina", String(query.page));
    url.searchParams.set("tamanho", String(query.pageSize));
    if (query.updatedSince !== undefined) {
      url.searchParams.set("atualizadoDesde", query.updatedSince);
    }
    return readJson(url, operation, pageSchema, query, { submissionRead });
  }

  function listOrders(query: ListQuery & { deadlineMs: number }) {
    return listPage(
      "/v1/pedidos",
      "order listing",
      orderPageSchema,
      query,
      undefined,
      true,
    );
  }

  return {
    /**
     * The ERP orders carrying the reference. The ERP has no filter by
     * reference and no documented order. An empty result is returned only
     * when the pages read prove the order does not exist; anything doubtful
     * is a failure. `pages` counts the listing pages read, so the cost of the
     * search can be watched.
     *
     * Without `notBefore`, every page is read from the first.
     *
     * `notBefore` is the earliest instant at which the ERP may have created an
     * order with this reference, with the caller's margin for clock skew
     * already taken off (ADR-0021). With it, the search reads the first page
     * for the totals, then reads back from the last page and stops after the
     * first page whose rows were all created before `notBefore`, so the
     * boundary between that page and the newer one is checked too: by the
     * order the pages showed, every page not read is older still. A page read from
     * the end must list numbers strictly increasing and creation times, with
     * an offset, never decreasing, also across the page read before it; any
     * row outside that sends the search back to every page from the first. A
     * total that changes during the search restarts it once; a second change
     * fails it.
     */
    async findOrdersByReference(
      reference: string,
      { deadlineMs, notBefore }: { deadlineMs: number; notBefore?: Date },
    ): Promise<{ orders: ErpListedOrder[]; pages: number }> {
      const operation = "order listing";
      const pageSize = orderSearchPageSize;
      let pages = 0;
      const readPage = async (page: number): Promise<OrderPage> => {
        const result = await listOrders({ page, pageSize, deadlineMs });
        if (result.pagina !== page || result.tamanho !== pageSize) {
          throw invalidPageError(operation, page);
        }
        pages += 1;
        return result;
      };
      // Only an order with the reference must describe its content (8.7).
      const withReference = (page: number, rows: ListingRow[]) =>
        rows
          .filter((row) => row.referenciaPortal === reference)
          .map((row) => {
            const order = listedOrderSchema.safeParse(row);
            if (!order.success) throw invalidPageError(operation, page);
            return order.data;
          });

      // Every page from the first. With an anchor, a changed total is told
      // apart, so the search can restart.
      const readEveryPage = async (first: OrderPage, anchored: boolean) => {
        const found: ErpListedOrder[] = [];
        const collect = (page: number, result: OrderPage) => {
          if (
            anchored &&
            (result.total !== first.total ||
              result.totalPaginas !== first.totalPaginas)
          ) {
            throw new OrderListingChanged(page);
          }
          found.push(...withReference(page, result.dados));
          return result;
        };
        await readAllPages({
          operation,
          pageSize,
          first: collect(1, first),
          readPage: async (page) => collect(page, await readPage(page)),
        });
        return found;
      };

      // From the last page back; undefined when a row leaves a doubt.
      const readFromEnd = async (
        first: OrderPage,
        anchorMs: number,
      ): Promise<ErpListedOrder[] | undefined> => {
        const { total, totalPaginas } = first;
        const pageCount = Math.ceil(total / pageSize);
        if (
          (total === 0 ? totalPaginas > 1 : totalPaginas !== pageCount) ||
          first.dados.length !== Math.min(pageSize, total)
        ) {
          throw invalidPageError(operation, 1);
        }
        const foundByPage: ErpListedOrder[][] = [];
        const numbers = new Set<number>();
        let newer: { numero: number; createdAt: number } | undefined;
        for (let page = pageCount; page >= 2; page -= 1) {
          const current = await readPage(page);
          if (
            current.total !== total ||
            current.totalPaginas !== totalPaginas
          ) {
            throw new OrderListingChanged(page);
          }
          if (
            current.dados.length !==
            Math.min(pageSize, total - pageSize * (page - 1))
          ) {
            throw invalidPageError(operation, page);
          }
          // Read from the newest row of the page back to its oldest.
          let pageNewest: number | undefined;
          for (const row of [...current.dados].reverse()) {
            const createdAt = orderCreatedAt(row);
            if (
              createdAt === undefined ||
              numbers.has(row.numero) ||
              (newer !== undefined &&
                (row.numero >= newer.numero || createdAt > newer.createdAt))
            ) {
              return undefined;
            }
            numbers.add(row.numero);
            newer = { numero: row.numero, createdAt };
            pageNewest ??= createdAt;
          }
          foundByPage.push(withReference(page, current.dados));
          // Every row of this page is older than the anchor.
          if (pageNewest !== undefined && pageNewest < anchorMs) break;
        }
        // The first page was read for the totals; it only adds what it holds.
        if (first.dados.some((row) => numbers.has(row.numero))) {
          return undefined;
        }
        return [withReference(1, first.dados), ...foundByPage.reverse()].flat();
      };

      if (notBefore === undefined) {
        return { orders: await readEveryPage(await readPage(1), false), pages };
      }
      for (let restarted = false; ; restarted = true) {
        try {
          const first = await readPage(1);
          const orders =
            (await readFromEnd(first, notBefore.getTime())) ??
            (await readEveryPage(first, true));
          return { orders, pages };
        } catch (error) {
          if (!(error instanceof OrderListingChanged)) throw error;
          if (restarted) throw invalidPageError(operation, error.page);
        }
      }
    },
    /**
     * One page of the order listing, read only to count orders (S3-19). It
     * keeps the number, whether the order carries a portal reference and its
     * creation time, never the reference or the items.
     */
    async readOrdersPage(query: ListQuery & { deadlineMs: number }) {
      const operation = "order listing";
      const result = await listOrders(query);
      if (
        result.pagina !== query.page ||
        result.tamanho !== query.pageSize ||
        result.dados.length > query.pageSize
      ) {
        throw invalidPageError(operation, query.page);
      }
      return {
        page: result.pagina,
        total: result.total,
        totalPages: result.totalPaginas,
        rows: result.dados.map((row) => {
          const createdAt = orderCreatedAtSchema.safeParse(row.criadoEm);
          return {
            numero: row.numero,
            hasPortalReference:
              typeof row.referenciaPortal === "string" &&
              row.referenciaPortal !== "",
            createdAt: createdAt.success ? new Date(createdAt.data) : null,
          };
        }),
      };
    },
    // One request per call, never repeated here: a repetition is only safe
    // after the caller checked the ERP (ADR-0003).
    async createOrder(
      request: ErpOrderRequest,
      { deadlineMs }: { deadlineMs: number },
    ): Promise<ErpCreatedOrder> {
      const failure = (
        kind: ErpFailureKind,
        status?: number,
        refusal?: ErpOrderRefusal,
        retryAfterMs?: number,
      ) =>
        new ErpRequestError(`ERP order creation failed (${kind}).`, {
          kind,
          status,
          retryAfterMs,
          ...(refusal === undefined ? {} : { refusal }),
        });
      const remainingMs = deadlineMs - now();
      if (remainingMs <= 0) throw failure("uncertain");
      const controller = new AbortController();
      const deadlineTimer = setTimeout(() => {
        controller.abort();
      }, remainingMs);
      try {
        let response: Response;
        try {
          response = await options.fetch(
            new URL("/v1/pedidos", options.baseUrl),
            {
              method: "POST",
              headers: {
                "X-Api-Key": options.apiKey,
                "Idempotency-Key": request.idempotencyKey,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(orderRequestBody(request)),
              redirect: "error",
              signal: controller.signal,
            },
          );
        } catch {
          // The cause may carry the address or the request.
          throw failure("uncertain");
        }
        const body: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
          const { status } = response;
          // S3-38-A3: the whole advertised wait of a 429, uncapped, for the
          // caller to hold the manual retry; the POST is never repeated here.
          throw failure(
            orderFailureKinds[status] ?? "uncertain",
            status,
            status === 422 ? refusalOf(body, request) : undefined,
            status === 429 ? advertisedDelayMs(response, now()) : undefined,
          );
        }
        const order = createdOrderSchema.safeParse(body);
        if (!order.success || !matchesRequest(order.data, request)) {
          throw failure("uncertain", response.status);
        }
        return order.data;
      } finally {
        clearTimeout(deadlineTimer);
      }
    },
    listCustomers: (query: ListQuery) =>
      listPage("/v1/clientes", "customer listing", customerPageSchema, query),
    listProducts: (query: ListQuery) =>
      listPage("/v1/produtos", "product listing", productPageSchema, query),
    listReceivables: (query: ListQuery) =>
      listPage(
        "/v1/titulos",
        "receivable listing",
        receivablePageSchema,
        query,
      ),
    getCustomer: (code: string, query: ReadOptions = {}) =>
      readJson(
        new URL(`/v1/clientes/${encodeURIComponent(code)}`, options.baseUrl),
        "customer detail",
        customerSchema.refine((customer) => customer.codigo === code),
        query,
        { expectsNotFound: true, submissionRead: true },
      ),
    // Every title since the coverage start, or a failure: credit is never
    // decided with a cut list.
    async listCustomerReceivables(code: string, query: ReadOptions = {}) {
      const operation = "customer receivable listing";
      const readPage = async (page: number) => {
        try {
          return await listPage(
            "/v1/titulos",
            operation,
            receivablePageSchema.refine(
              ({ dados, pagina, tamanho }) =>
                pagina === page &&
                tamanho > 0 &&
                dados.every((title) => title.cliente === code),
            ),
            { ...query, page, pageSize: submissionReceivablesPageSize },
            { cliente: code, emissaoDesde: ERP_RECEIVABLES_START },
            true,
          );
        } catch (error) {
          if (!(error instanceof ErpRequestError)) throw error;
          throw new ErpRequestError(error.message, {
            kind: error.kind,
            status: error.status,
            retryAfterMs: error.retryAfterMs,
            page,
          });
        }
      };

      const first = await readPage(1);
      const { totalPaginas } = first;
      if (totalPaginas > submissionReceivablesMaxPages) {
        throw new ErpRequestError(
          `ERP ${operation} has more than ${String(submissionReceivablesMaxPages)} pages.`,
          {
            kind: "too_many_receivables",
            status: undefined,
            retryAfterMs: undefined,
            page: 1,
            totalPages: totalPaginas,
          },
        );
      }
      return readAllPages<ErpReceivable>({
        operation,
        pageSize: submissionReceivablesPageSize,
        first,
        readPage,
      });
    },
  };
}
