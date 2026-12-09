import type { createErpClient } from "../../shared/erp/erp-client.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
} from "../../shared/erp/erp-request-error.js";
import {
  addMonths,
  monthOf,
  todayInRecife,
} from "../../shared/time/business-date.js";
import {
  LeaseLostError,
  SyncDeadlineError,
  type createErpSyncRepository,
  type Lease,
  type OrderCountProblemReason,
} from "./erp-sync.repository.js";

/** The ERP read the count needs; satisfied by the shared ERP client. */
export type OrderCountClient = Pick<
  ReturnType<typeof createErpClient>,
  "readOrdersPage"
>;

/** The persistence the count needs; satisfied by the erp-sync repository. */
export type OrderCountStore = Pick<
  ReturnType<typeof createErpSyncRepository>,
  | "findOrderCountState"
  | "startOrderCount"
  | "saveOrderCountPage"
  | "recordOrderCountProblem"
>;

interface CountLog {
  info: (fields: Record<string, unknown>, message: string) => void;
}

/** The Swagger maximum page size. */
const PAGE_SIZE = 50;
/** S3-19 (D-A): the extra reads one round may spend on the count. */
const MAX_PAGES_PER_ROUND = 5;
/** The step does not start, or go on, with less budget than this. */
const MIN_REMAINING_MS = 20_000;

type SkipReason =
  | "rate_limited"
  | "deadline_near"
  | "erp_error"
  | "storage_error"
  | OrderCountProblemReason;

/** Why an error only skips the step. The lease is the one thing it never hides. */
function skipReasonOf(error: unknown): SkipReason {
  if (error instanceof SyncDeadlineError) return "deadline_near";
  if (error instanceof ErpRequestError) {
    if (error.kind === "rate_limited") return "rate_limited";
    return error.kind === "timeout" ? "deadline_near" : "erp_error";
  }
  if (error instanceof ErpUnexpectedStatusError) return "erp_error";
  return "storage_error";
}

function recifeMonth(at: Date): string {
  return monthOf(todayInRecife(at));
}

/** The Recife months from one instant to another, both included. */
function monthsBetween(from: Date, to: Date): string[] {
  const last = recifeMonth(to);
  const months: string[] = [];
  for (
    let month = recifeMonth(from);
    month <= last && months.length < 24;
    month = addMonths(month, 1)
  ) {
    months.push(month);
  }
  return months;
}

interface PageRow {
  numero: number;
  createdAt: Date | null;
}

interface LastRow {
  numero: number;
  time: Date | undefined;
}

/**
 * Order numbers must strictly increase and valid creation times must not go
 * back, from the last row of the page before (when there is one) through the
 * whole page, including the rows already counted.
 */
function checkOrder(
  rows: readonly PageRow[],
  before: LastRow | undefined,
): { ordered: boolean; last: LastRow } {
  let numero = before?.numero;
  let time = before?.time;
  let ordered = true;
  for (const row of rows) {
    if (numero !== undefined && row.numero <= numero) ordered = false;
    numero = row.numero;
    if (row.createdAt !== null) {
      if (time !== undefined && row.createdAt < time) ordered = false;
      time = row.createdAt;
    }
  }
  return { ordered, last: { numero: numero ?? 0, time } };
}

export interface OrderCountRound {
  deadlineMs: number;
  lease: () => Lease;
  /** The round already waited for a 429: the ERP asked to slow down. */
  rateLimited: boolean;
  onRetry: (kind: "rate_limited" | "unavailable") => void;
}

/**
 * Counts the orders the ERP lists, per Recife month, going forward from the
 * point where counting started (S3-19, D-A). It reads at most five pages per
 * round, after the listings, and never changes the result of a round: a read
 * it cannot make is skipped with a fixed code and no order data.
 */
export function createOrderCounter(options: {
  client: OrderCountClient;
  store: OrderCountStore;
  now: () => number;
  log: CountLog;
}) {
  const { client, store, now, log } = options;

  function skipped(reason: SkipReason): void {
    log.info(
      { code: "ERP_ORDER_COUNT_SKIPPED", reason },
      "ERP order count skipped",
    );
  }

  function readPage(round: OrderCountRound, page: number) {
    return client.readOrdersPage({
      page,
      pageSize: PAGE_SIZE,
      deadlineMs: round.deadlineMs,
      onRetry: round.onRetry,
    });
  }

  async function start(round: OrderCountRound): Promise<void> {
    const read = (page: number) => readPage(round, page);
    const countingStartedAt = new Date(now());
    const first = await read(1);
    const last = first.totalPages > 1 ? await read(first.totalPages) : first;
    const lastNumero = Math.max(0, ...last.rows.map((row) => row.numero));
    // The position is the page that holds the last order, never a page the
    // listing does not report.
    const lastPage = Math.max(first.totalPages, 1);
    await store.startOrderCount(
      { countingStartedAt, lastNumero, lastPage },
      round.lease(),
      round.deadlineMs,
    );
  }

  async function advance(
    round: OrderCountRound,
    state: NonNullable<
      Awaited<ReturnType<OrderCountStore["findOrderCountState"]>>
    >,
  ): Promise<void> {
    let { lastNumero, lastPage, countedThrough } = state;
    let page = lastPage;
    let reads = 0;
    let saves = 0;
    let rows = 0;
    // The last row of the page before, for the order check across the boundary.
    let before: LastRow | undefined;
    try {
      while (
        reads < MAX_PAGES_PER_ROUND &&
        round.deadlineMs - now() >= MIN_REMAINING_MS
      ) {
        const readAt = new Date(now());
        const result = await readPage(round, page);
        reads += 1;
        if (result.rows.length === 0) break;

        const order = checkOrder(result.rows, before);
        const unordered = !order.ordered;
        if (unordered) {
          await store.recordOrderCountProblem(
            {
              months: monthsBetween(countedThrough, new Date(now())),
              reason: "erp_order_listing_unordered",
            },
            round.lease(),
            round.deadlineMs,
          );
          skipped("erp_order_listing_unordered");
          return;
        }
        before = order.last;

        const counts = new Map<
          string,
          { orders: number; withPortalReference: number }
        >();
        const problems = new Set<string>();
        let month = recifeMonth(countedThrough);
        let newest = lastNumero;
        let datedThrough: Date | undefined;
        let fresh = 0;
        for (const row of result.rows) {
          if (row.numero <= lastNumero) continue;
          fresh += 1;
          newest = Math.max(newest, row.numero);
          if (row.createdAt === null) {
            problems.add(month);
            continue;
          }
          month = recifeMonth(row.createdAt);
          datedThrough = row.createdAt;
          const count = counts.get(month) ?? {
            orders: 0,
            withPortalReference: 0,
          };
          count.orders += 1;
          if (row.hasPortalReference) count.withPortalReference += 1;
          counts.set(month, count);
        }
        const isLast = result.page >= result.totalPages;
        if (fresh > 0 || isLast) {
          const nextThrough = isLast
            ? readAt
            : (datedThrough ?? countedThrough);
          const nextPage = fresh > 0 ? page : lastPage;
          await store.saveOrderCountPage(
            {
              counts: [...counts.entries()]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, value]) => ({ month: key, ...value })),
              problems: [...problems].sort().map((key) => ({
                month: key,
                reason: "erp_order_date_missing" as const,
              })),
              state: {
                lastNumero: newest,
                lastPage: nextPage,
                countedThrough: nextThrough,
              },
            },
            round.lease(),
            round.deadlineMs,
          );
          lastNumero = newest;
          lastPage = nextPage;
          countedThrough = nextThrough;
          saves += 1;
          rows += fresh;
        }
        // Only a page the listing reports is read next.
        if (isLast || result.rows.length < PAGE_SIZE) break;
        page += 1;
      }
    } finally {
      if (saves > 0) {
        log.info(
          { code: "ERP_ORDER_COUNT_ADVANCED", pages: saves, rows },
          "ERP order count advanced",
        );
      }
    }
  }

  return {
    async run(round: OrderCountRound): Promise<void> {
      if (round.rateLimited) {
        skipped("rate_limited");
        return;
      }
      if (round.deadlineMs - now() < MIN_REMAINING_MS) {
        skipped("deadline_near");
        return;
      }
      try {
        const state = await store.findOrderCountState(round.deadlineMs);
        if (state === null) await start(round);
        else await advance(round, state);
      } catch (error) {
        if (error instanceof LeaseLostError) throw error;
        skipped(skipReasonOf(error));
      }
    },
  };
}
