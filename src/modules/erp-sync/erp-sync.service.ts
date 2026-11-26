import { randomUUID } from "node:crypto";

import type { createErpClient } from "../../shared/erp/erp-client.js";
import {
  ErpRequestError,
  type ErpFailureKind,
} from "../../shared/erp/erp-request-error.js";
import {
  LeaseLostError,
  type createErpSyncRepository,
  type Lease,
  type PageCheckpoint,
} from "./erp-sync.repository.js";

export type RoundResult =
  | { status: "completed" }
  | { status: "interrupted" }
  | { status: "failed"; kind: ErpFailureKind | "unexpected" | "lease_lost" }
  | { status: "cooling_down"; until: Date }
  | { status: "already_running" };

/** The ERP listings a round reads; satisfied by the shared ERP client. */
export type ErpListingClient = Pick<
  ReturnType<typeof createErpClient>,
  "listCustomers" | "listProducts" | "listReceivables"
>;

/** The persistence a round needs; satisfied by the erp-sync repository. */
export type ErpSyncStore = Pick<
  ReturnType<typeof createErpSyncRepository>,
  | "acquireLease"
  | "releaseLease"
  | "findStatus"
  | "recordOutcome"
  | "findSyncState"
  | "saveCustomers"
  | "saveProducts"
  | "saveReceivables"
>;

type SyncResource = "customers" | "products" | "receivables";
/** Incremental scans filter by `atualizadoDesde`; full scans read every record. */
type ScanMode = "incremental" | "full";
type SyncState = Awaited<ReturnType<ErpSyncStore["findSyncState"]>>;
const CLEANUP_GRACE_MS = 5_000;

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
}

export function createErpSyncService(options: ErpSyncServiceOptions) {
  const { client, repository, now } = options;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  type Query = Parameters<typeof client.listCustomers>[0];

  async function listWithRetry<Page>(
    list: (query: Query) => Promise<Page>,
    query: Query,
    deadlineMs: number,
  ): Promise<Page> {
    for (let retry = 0; ; retry += 1) {
      try {
        return await list(query);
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
    while (now() < deadlineMs) {
      const query: Query = {
        page: nextPage,
        pageSize: options.pageSize,
        deadlineMs,
      };
      if (updatedSince) query.updatedSince = updatedSince.toISOString();
      const page = await listWithRetry(list, query, deadlineMs);
      if (page.pagina !== nextPage || page.totalPaginas < 0) {
        throw new Error("ERP pagination is inconsistent.");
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
      if (finished) return now() < deadlineMs;
      nextPage += 1;
    }
    return false;
  }

  interface Round {
    startedAt: number;
    deadlineMs: number;
    lease: () => Lease;
  }

  async function copyOne(
    resource: SyncResource,
    state: SyncState,
    round: Round,
  ): Promise<boolean> {
    const { startedAt, deadlineMs, lease } = round;
    switch (resource) {
      case "customers":
        // Every round reads all customers, so a seller change is compared even
        // when the ERP keeps the customer's atualizadoEm (see design.md).
        return copyResource(
          state,
          client.listCustomers,
          (items, checkpoint) =>
            repository.saveCustomers(items, checkpoint, lease(), deadlineMs),
          (item) => item.codigo,
          startedAt,
          deadlineMs,
          "full",
        );
      case "products":
        return copyResource(
          state,
          client.listProducts,
          (items, checkpoint) =>
            repository.saveProducts(items, checkpoint, lease(), deadlineMs),
          (item) => item.codigo,
          startedAt,
          deadlineMs,
          "incremental",
        );
      case "receivables":
        return copyResource(
          state,
          client.listReceivables,
          (items, checkpoint) =>
            repository.saveReceivables(items, checkpoint, lease(), deadlineMs),
          (item) => String(item.numero),
          startedAt,
          deadlineMs,
          "incremental",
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

  async function recordFailure(
    round: Round,
    error: unknown,
  ): Promise<RoundResult> {
    const kind = error instanceof ErpRequestError ? error.kind : "unexpected";
    const retryAfterMs =
      error instanceof ErpRequestError && error.kind === "rate_limited"
        ? error.retryAfterMs
        : undefined;
    const cooldownMs =
      retryAfterMs === undefined ? undefined : now() + retryAfterMs;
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
    );
    return { status: "failed", kind };
  }

  const leaseLost: RoundResult = { status: "failed", kind: "lease_lost" };

  async function runWithLease(round: Round): Promise<RoundResult> {
    try {
      const outcome =
        (await copyAll(round)) && now() < round.deadlineMs
          ? "completed"
          : "interrupted";
      await repository.recordOutcome(
        { outcome, at: new Date(now()) },
        round.lease(),
        Math.max(round.deadlineMs, now() + CLEANUP_GRACE_MS),
      );
      return { status: outcome };
    } catch (error) {
      if (error instanceof LeaseLostError) return leaseLost;
      try {
        return await recordFailure(round, error);
      } catch (recordError) {
        if (recordError instanceof LeaseLostError) return leaseLost;
        throw recordError;
      }
    }
  }

  return {
    async run(): Promise<RoundResult> {
      const startedAt = now();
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
        return await runWithLease({
          startedAt,
          deadlineMs,
          lease: () => ({ owner, at: new Date(now()) }),
        });
      } finally {
        await repository.releaseLease(owner, now() + CLEANUP_GRACE_MS);
      }
    },
  };
}
