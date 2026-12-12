import { randomUUID } from "node:crypto";

import type {
  createErpClient,
  ErpRetryKind,
} from "../../shared/erp/erp-client.js";
import {
  ErpRequestError,
  ErpUnexpectedStatusError,
  type ErpFailureKind,
} from "../../shared/erp/erp-request-error.js";
import {
  createOrderCounter,
  type OrderCountClient,
  type OrderCountStore,
} from "./erp-order-count.js";
import {
  LeaseLostError,
  SyncDeadlineError,
  type createErpSyncRepository,
  type Lease,
  type PageCheckpoint,
  type RunClose,
} from "./erp-sync.repository.js";

/** Where a round reports what happened; a pino logger satisfies it. */
export interface RoundLog {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
}

const silentLog: RoundLog = { info: () => undefined, warn: () => undefined };

/** The ERP answered a page other than the one requested. */
export class ErpPaginationError extends Error {
  override readonly name = "ErpPaginationError";

  constructor() {
    super("ERP pagination is inconsistent.");
  }
}

/** Connection failures from pg and pg-pool; their fixed messages carry no data. */
const DRIVER_CONNECTION_MESSAGES = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
  "Connection terminated unexpectedly",
]);
const SAFE_CODE = /^[A-Z0-9_]+$/;

function safeCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_CODE.test(value) ? value : undefined;
}

/**
 * The parts of an error that are safe to log: its class, its codes and HTTP
 * status, and its message only when this code wrote it. A database error's
 * message can quote record data, so it keeps only its name and code.
 */
function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { errorName: typeof error };
  const fields: Record<string, unknown> = { errorName: error.name };
  const code = safeCode((error as { code?: unknown }).code);
  if (code !== undefined) fields.errorCode = code;
  if (error instanceof TypeError) {
    const causeCode = safeCode(
      (error.cause as { code?: unknown } | undefined)?.code,
    );
    if (causeCode !== undefined) fields.causeCode = causeCode;
  }
  if (
    (error instanceof ErpRequestError ||
      error instanceof ErpUnexpectedStatusError) &&
    error.status !== undefined
  ) {
    fields.httpStatus = error.status;
  }
  if (
    error instanceof ErpRequestError ||
    error instanceof ErpUnexpectedStatusError ||
    error instanceof ErpPaginationError ||
    error instanceof SyncDeadlineError ||
    error instanceof LeaseLostError ||
    DRIVER_CONNECTION_MESSAGES.has(error.message)
  ) {
    fields.message = error.message;
  }
  return fields;
}

export type RoundResult =
  | { status: "completed" }
  | { status: "interrupted" }
  | { status: "failed"; kind: ErpFailureKind | "unexpected" | "lease_lost" }
  | { status: "cooling_down"; until: Date }
  | { status: "already_running" }
  | { status: "session_rate_limited"; retryAfter: number };

/** The ERP listings a round reads; satisfied by the shared ERP client. */
export type ErpListingClient = Pick<
  ReturnType<typeof createErpClient>,
  "listCustomers" | "listProducts" | "listReceivables"
>;

/** The persistence a round needs; satisfied by the erp-sync repository. */
export type ErpSyncStore = Pick<
  ReturnType<typeof createErpSyncRepository>,
  | "acquireLease"
  | "openRun"
  | "findRecentSessionStart"
  | "releaseLease"
  | "findStatus"
  | "recordOutcome"
  | "findSyncState"
  | "saveCustomers"
  | "saveProducts"
  | "saveReceivables"
>;

type SyncResource = "customers" | "products" | "receivables";

/** Waits a round performed before repeating an ERP request. */
interface RetryCounts {
  rateLimitWaits: number;
  outageRetries: number;
}

function countRetry(retries: RetryCounts, kind: ErpRetryKind): void {
  if (kind === "rate_limited") retries.rateLimitWaits += 1;
  else retries.outageRetries += 1;
}

/** The HTTP status the ERP answered, when the error carries one. */
function erpStatus(error: unknown): number | undefined {
  return error instanceof ErpRequestError ||
    error instanceof ErpUnexpectedStatusError
    ? error.status
    : undefined;
}

/** Incremental scans filter by `atualizadoDesde`; full scans read every record. */
type ScanMode = "incremental" | "full";
type SyncState = Awaited<ReturnType<ErpSyncStore["findSyncState"]>>;
const SESSION_INTERVAL_MS = 5 * 60_000;
const CLEANUP_GRACE_MS = 5_000;
/** The order count stops this long before the round deadline. */
const ORDER_COUNT_MARGIN_MS = 5_000;
/** A wrong Retry-After (years, or milliseconds sent as seconds) must not stop the sync for longer than a day. */
const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export interface ErpSyncServiceOptions {
  client: ErpListingClient;
  repository: ErpSyncStore;
  now: () => number;
  maxDurationMs: number;
  /** Lease lifetime; defaults to the round budget plus 30 seconds. */
  leaseMs?: number;
  overlapMs: number;
  pageSize: number;
  wait?: (ms: number) => Promise<void>;
  /** Receives every round result; silent by default. */
  log?: RoundLog;
  /** S3-19: counts the ERP orders at the end of a finished round. */
  orderCount?: { client: OrderCountClient; store: OrderCountStore };
}

export function createErpSyncService(options: ErpSyncServiceOptions) {
  const { client, repository, now } = options;
  const log = options.log ?? silentLog;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  type Query = Parameters<typeof client.listCustomers>[0];
  const orderCounter =
    options.orderCount === undefined
      ? undefined
      : createOrderCounter({ ...options.orderCount, now, log });

  async function listWithRetry<Page>(
    list: (query: Query) => Promise<Page>,
    query: Query,
    deadlineMs: number,
    retries: RetryCounts,
  ): Promise<Page> {
    const counted: Query = {
      ...query,
      onRetry: (kind) => {
        countRetry(retries, kind);
      },
    };
    for (let retry = 0; ; retry += 1) {
      try {
        return await list(counted);
      } catch (error) {
        const transient =
          error instanceof TypeError ||
          (error instanceof ErpRequestError &&
            (error.kind === "unavailable" ||
              (error.kind === "rate_limited" &&
                error.retryAfterMs !== undefined)));
        if (!transient || retry >= 2) throw error;
        const delayMs =
          error instanceof ErpRequestError && error.retryAfterMs !== undefined
            ? error.retryAfterMs
            : 1_000 * (retry + 1);
        if (delayMs >= deadlineMs - now()) throw error;
        countRetry(
          retries,
          error instanceof ErpRequestError && error.kind === "rate_limited"
            ? "rate_limited"
            : "unavailable",
        );
        await wait(delayMs);
        if (now() >= deadlineMs) throw error;
      }
    }
  }

  async function copyResource<Item>(
    state: SyncState,
    list: (query: Query) => Promise<{
      dados: Item[];
      pagina: number;
      total: number;
      totalPaginas: number;
    }>,
    save: (items: readonly Item[], checkpoint: PageCheckpoint) => Promise<void>,
    identifier: (item: Item) => string,
    startedAt: number,
    deadlineMs: number,
    scan: ScanMode,
    retries: RetryCounts,
  ): Promise<boolean> {
    let nextPage = state?.nextPage ?? 1;
    if (nextPage > 1 && state?.scanTotal === null) nextPage = 1;
    const updatedSince =
      scan === "incremental" ? (state?.updatedSince ?? null) : null;
    let expectedTotal = state?.scanTotal ?? null;
    const seenInRun = new Set<string>();
    // Legacy checkpoints lack a start time; retaining their filter avoids
    // advancing past updates made while the interrupted scan was running.
    const scanStart =
      state?.activeStartedAt?.getTime() ??
      (nextPage > 1 ? (state?.updatedSince?.getTime() ?? 0) : startedAt);
    // A round copies each resource once, so this covers the resource's round.
    let savedPage = false;
    while (now() < deadlineMs) {
      const query: Query = {
        page: nextPage,
        pageSize: options.pageSize,
        deadlineMs,
      };
      if (updatedSince) query.updatedSince = updatedSince.toISOString();
      let page: Awaited<ReturnType<typeof list>>;
      try {
        page = await listWithRetry(list, query, deadlineMs, retries);
      } catch (error) {
        // Only the round deadline produces a timeout: the client aborts the
        // request in flight. After saved pages of this resource that is an
        // interrupted round; with none, the listing may be stalled, even if
        // other resources saved pages. The clock is not checked again because
        // the abort timer can fire before it reaches the deadline.
        const cutByDeadline =
          error instanceof ErpRequestError && error.kind === "timeout";
        if (cutByDeadline && savedPage) return false;
        throw error;
      }
      if (page.pagina !== nextPage || page.totalPaginas < 0) {
        throw new ErpPaginationError();
      }
      if (now() >= deadlineMs) return false;
      const pageIds = page.dados.map(identifier);
      const totalChanged =
        expectedTotal !== null && page.total !== expectedTotal;
      const repeatedId =
        pageIds.some((id) => seenInRun.has(id)) ||
        new Set(pageIds).size !== pageIds.length;
      if (totalChanged || repeatedId) {
        await save([], {
          nextPage: 1,
          updatedSince,
          completedSince: state?.completedSince ?? null,
          activeStartedAt: new Date(scanStart),
          scanTotal: null,
        });
        return false;
      }
      for (const id of pageIds) seenInRun.add(id);
      expectedTotal = page.total;
      const finished = nextPage >= page.totalPaginas;
      const boundary = new Date(Math.max(0, scanStart - options.overlapMs));
      const checkpoint: PageCheckpoint = finished
        ? {
            nextPage: 1,
            updatedSince: scan === "incremental" ? boundary : null,
            completedSince: boundary,
            activeStartedAt: null,
            scanTotal: null,
          }
        : {
            nextPage: nextPage + 1,
            updatedSince,
            completedSince: state?.completedSince ?? null,
            activeStartedAt: new Date(scanStart),
            scanTotal: expectedTotal,
          };
      await save(page.dados, checkpoint);
      savedPage = true;
      if (finished) return now() < deadlineMs;
      nextPage += 1;
    }
    return false;
  }

  interface Round {
    startedAt: number;
    deadlineMs: number;
    lease: () => Lease;
    /** Set once the run record is open. */
    runId?: number;
    retries: RetryCounts;
  }

  async function copyOne(
    resource: SyncResource,
    state: SyncState,
    round: Round,
  ): Promise<boolean> {
    const { startedAt, deadlineMs, lease, runId, retries } = round;
    switch (resource) {
      case "customers":
        // Every round reads all customers, so a seller change is compared even
        // when the ERP keeps the customer's atualizadoEm (see design.md).
        return copyResource(
          state,
          client.listCustomers,
          (items, checkpoint) =>
            repository.saveCustomers(
              items,
              checkpoint,
              lease(),
              deadlineMs,
              runId,
            ),
          (item) => item.codigo,
          startedAt,
          deadlineMs,
          "full",
          retries,
        );
      case "products":
        return copyResource(
          state,
          client.listProducts,
          (items, checkpoint) =>
            repository.saveProducts(
              items,
              checkpoint,
              lease(),
              deadlineMs,
              runId,
            ),
          (item) => item.codigo,
          startedAt,
          deadlineMs,
          "incremental",
          retries,
        );
      case "receivables":
        return copyResource(
          state,
          client.listReceivables,
          (items, checkpoint) =>
            repository.saveReceivables(
              items,
              checkpoint,
              lease(),
              deadlineMs,
              runId,
            ),
          (item) => String(item.numero),
          startedAt,
          deadlineMs,
          "incremental",
          retries,
        );
    }
  }

  async function copyAll(round: Round): Promise<boolean> {
    const { deadlineMs } = round;
    if (now() >= deadlineMs) return false;
    const resources: SyncResource[] = ["customers", "products", "receivables"];
    const [customers, products, receivables] = await Promise.all([
      repository.findSyncState("customers", deadlineMs),
      repository.findSyncState("products", deadlineMs),
      repository.findSyncState("receivables", deadlineMs),
    ]);
    const states = { customers, products, receivables };
    const pending = resources.filter((resource) => {
      const state = states[resource];
      return (
        state !== null && (state.nextPage > 1 || state.activeStartedAt !== null)
      );
    });
    const ordered = [
      ...pending,
      ...resources.filter((resource) => !pending.includes(resource)),
    ];
    for (const resource of ordered) {
      if (now() >= deadlineMs) return false;
      const finished = await copyOne(resource, states[resource], round);
      if (!finished) return false;
    }
    return true;
  }

  function logFailure(
    round: Round,
    kind: ErpFailureKind | "unexpected" | "lease_lost",
    error: unknown,
  ): void {
    log.warn(
      {
        event: "round_failed",
        kind,
        durationMs: now() - round.startedAt,
        ...describeError(error),
      },
      "ERP synchronization round failed",
    );
  }

  async function recordFailure(
    round: Round,
    error: unknown,
  ): Promise<RoundResult> {
    const kind = error instanceof ErpRequestError ? error.kind : "unexpected";
    logFailure(round, kind, error);
    const retryAfterMs =
      error instanceof ErpRequestError && error.kind === "rate_limited"
        ? error.retryAfterMs
        : undefined;
    const cooldownMs =
      retryAfterMs === undefined
        ? undefined
        : now() + Math.min(retryAfterMs, MAX_COOLDOWN_MS);
    await repository.recordOutcome(
      {
        outcome: "failed",
        at: new Date(now()),
        failureKind: kind,
        ...(cooldownMs === undefined ||
        !Number.isFinite(new Date(cooldownMs).getTime())
          ? {}
          : { cooldownUntil: new Date(cooldownMs) }),
      },
      round.lease(),
      Math.max(round.deadlineMs, now() + CLEANUP_GRACE_MS),
      runClose(round, erpStatus(error)),
    );
    return { status: "failed", kind };
  }

  const leaseLost: RoundResult = { status: "failed", kind: "lease_lost" };

  /** What closes the run record, or nothing when the record never opened. */
  function runClose(
    round: Round,
    failureHttpStatus?: number,
  ): RunClose | undefined {
    if (round.runId === undefined) return undefined;
    return {
      id: round.runId,
      ...round.retries,
      ...(failureHttpStatus === undefined ? {} : { failureHttpStatus }),
    };
  }

  async function runWithLease(
    round: Round,
    startedBySession: boolean,
  ): Promise<RoundResult> {
    try {
      // Like the outcome, the record opens even when the budget is spent, so
      // such a round still ends interrupted rather than failing to open it.
      round.runId = await repository.openRun(
        new Date(round.startedAt),
        round.lease(),
        Math.max(round.deadlineMs, now() + CLEANUP_GRACE_MS),
        startedBySession,
      );
      const outcome =
        (await copyAll(round)) && now() < round.deadlineMs
          ? "completed"
          : "interrupted";
      // S3-19: only a finished round counts orders, and the count can never
      // change its outcome: the outcome is decided before and the count has
      // its own, earlier deadline.
      if (outcome === "completed") {
        await orderCounter?.run({
          deadlineMs: round.deadlineMs - ORDER_COUNT_MARGIN_MS,
          lease: round.lease,
          rateLimited: round.retries.rateLimitWaits > 0,
          onRetry: (kind) => {
            countRetry(round.retries, kind);
          },
        });
      }
      await repository.recordOutcome(
        { outcome, at: new Date(now()) },
        round.lease(),
        Math.max(round.deadlineMs, now() + CLEANUP_GRACE_MS),
        runClose(round),
      );
      return { status: outcome };
    } catch (error) {
      if (error instanceof LeaseLostError) {
        logFailure(round, "lease_lost", error);
        return leaseLost;
      }
      try {
        return await recordFailure(round, error);
      } catch (recordError) {
        if (recordError instanceof LeaseLostError) {
          logFailure(round, "lease_lost", recordError);
          return leaseLost;
        }
        throw recordError;
      }
    }
  }

  async function runRound(
    startedAt: number,
    startedBySession: boolean,
  ): Promise<RoundResult> {
    const deadlineMs = startedAt + options.maxDurationMs;
    const status = await repository.findStatus(deadlineMs);
    if (status?.cooldownUntil && status.cooldownUntil.getTime() > startedAt) {
      return { status: "cooling_down", until: status.cooldownUntil };
    }
    const owner = randomUUID();
    const leaseMs = options.leaseMs ?? options.maxDurationMs + 30_000;
    const acquired = await repository.acquireLease(
      owner,
      new Date(startedAt),
      new Date(startedAt + leaseMs),
      deadlineMs,
    );
    if (!acquired) return { status: "already_running" };
    try {
      const lockedStatus = await repository.findStatus(deadlineMs);
      if (
        lockedStatus?.cooldownUntil &&
        lockedStatus.cooldownUntil.getTime() > now()
      ) {
        return { status: "cooling_down", until: lockedStatus.cooldownUntil };
      }
      const lease = () => ({ owner, at: new Date(now()) });
      if (startedBySession) {
        const recent = await repository.findRecentSessionStart(
          new Date(startedAt - SESSION_INTERVAL_MS),
          lease(),
          deadlineMs,
        );
        if (recent) {
          const remainingMs =
            recent.startedAt.getTime() + SESSION_INTERVAL_MS - startedAt;
          return {
            status: "session_rate_limited",
            // A run dated ahead by another clock never asks for more than
            // the interval itself, like the per-user refresh limit.
            retryAfter: Math.min(
              300,
              Math.max(1, Math.ceil(remainingMs / 1_000)),
            ),
          };
        }
      }
      return await runWithLease(
        {
          startedAt,
          deadlineMs,
          lease,
          retries: { rateLimitWaits: 0, outageRetries: 0 },
        },
        startedBySession,
      );
    } finally {
      await releaseLease(owner);
    }
  }

  /** The outcome is already recorded, and an unreleased lease expires on its own. */
  async function releaseLease(owner: string): Promise<void> {
    try {
      await repository.releaseLease(owner, now() + CLEANUP_GRACE_MS);
    } catch (error) {
      log.warn(
        { event: "lease_release_failed", ...describeError(error) },
        "ERP synchronization lease was not released",
      );
    }
  }

  return {
    async run(startedBySession = false): Promise<RoundResult> {
      const startedAt = now();
      try {
        const result = await runRound(startedAt, startedBySession);
        if (result.status !== "failed") {
          log.info(
            {
              event: "round_finished",
              status: result.status,
              durationMs: now() - startedAt,
              ...(result.status === "cooling_down"
                ? { until: result.until.toISOString() }
                : {}),
            },
            "ERP synchronization round finished",
          );
        }
        return result;
      } catch (error) {
        log.warn(
          {
            event: "round_error",
            durationMs: now() - startedAt,
            ...describeError(error),
          },
          "ERP synchronization round raised an error",
        );
        throw error;
      }
    },
  };
}
