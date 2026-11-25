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

export interface ErpSyncServiceOptions {
  client: ErpListingClient;
  repository: ErpSyncStore;
  now: () => number;
  maxDurationMs: number;
  /** Lease lifetime; defaults to the round budget plus 30 seconds. */
  leaseMs?: number;
  overlapMs: number;
  pageSize: number;
}

export function createErpSyncService(options: ErpSyncServiceOptions) {
  const { client, repository, now } = options;
  type Query = Parameters<typeof client.listCustomers>[0];

  async function copyResource<Item>(
    resource: SyncResource,
    list: (
      query: Query,
    ) => Promise<{ dados: Item[]; pagina: number; totalPaginas: number }>,
    save: (items: readonly Item[], checkpoint: PageCheckpoint) => Promise<void>,
    startedAt: number,
    deadlineMs: number,
  ): Promise<boolean> {
    const state = await repository.findSyncState(resource);
    let nextPage = state?.nextPage ?? 1;
    const updatedSince = state?.updatedSince ?? null;
    // Legacy checkpoints lack a start time; retaining their filter avoids
    // advancing past updates made while the interrupted scan was running.
    const scanStart =
      state?.activeStartedAt?.getTime() ??
      (nextPage > 1 ? (updatedSince?.getTime() ?? 0) : startedAt);
    while (now() < deadlineMs) {
      const query: Query = {
        page: nextPage,
        pageSize: options.pageSize,
        deadlineMs,
      };
      if (updatedSince) query.updatedSince = updatedSince.toISOString();
      const page = await list(query);
      if (page.pagina !== nextPage || page.totalPaginas < 0) {
        throw new Error("ERP pagination is inconsistent.");
      }
      if (now() >= deadlineMs) return false;
      const finished = nextPage >= page.totalPaginas;
      const boundary = new Date(Math.max(0, scanStart - options.overlapMs));
      const checkpoint: PageCheckpoint = finished
        ? {
            nextPage: 1,
            updatedSince: boundary,
            completedSince: boundary,
            activeStartedAt: null,
          }
        : {
            nextPage: nextPage + 1,
            updatedSince,
            completedSince: state?.completedSince ?? null,
            activeStartedAt: new Date(scanStart),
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

  async function copyAll(round: Round): Promise<boolean> {
    const { startedAt, deadlineMs, lease } = round;
    if (now() >= deadlineMs) return false;
    return (
      (await copyResource(
        "customers",
        client.listCustomers,
        (items, checkpoint) =>
          repository.saveCustomers(items, checkpoint, lease()),
        startedAt,
        deadlineMs,
      )) &&
      (await copyResource(
        "products",
        client.listProducts,
        (items, checkpoint) =>
          repository.saveProducts(items, checkpoint, lease()),
        startedAt,
        deadlineMs,
      )) &&
      (await copyResource(
        "receivables",
        client.listReceivables,
        (items, checkpoint) =>
          repository.saveReceivables(items, checkpoint, lease()),
        startedAt,
        deadlineMs,
      ))
    );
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
    await repository.recordOutcome(
      {
        outcome: "failed",
        at: new Date(now()),
        failureKind: kind,
        ...(retryAfterMs === undefined
          ? {}
          : { cooldownUntil: new Date(now() + retryAfterMs) }),
      },
      round.lease(),
    );
    return { status: "failed", kind };
  }

  const leaseLost: RoundResult = { status: "failed", kind: "lease_lost" };

  async function runWithLease(round: Round): Promise<RoundResult> {
    try {
      const outcome = (await copyAll(round)) ? "completed" : "interrupted";
      await repository.recordOutcome(
        { outcome, at: new Date(now()) },
        round.lease(),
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
      const status = await repository.findStatus();
      if (status?.cooldownUntil && status.cooldownUntil.getTime() > startedAt) {
        return { status: "cooling_down", until: status.cooldownUntil };
      }
      const owner = randomUUID();
      const leaseMs = options.leaseMs ?? options.maxDurationMs + 30_000;
      const acquired = await repository.acquireLease(
        owner,
        new Date(startedAt),
        new Date(startedAt + leaseMs),
      );
      if (!acquired) return { status: "already_running" };
      try {
        return await runWithLease({
          startedAt,
          deadlineMs: startedAt + options.maxDurationMs,
          lease: () => ({ owner, at: new Date(now()) }),
        });
      } finally {
        await repository.releaseLease(owner);
      }
    },
  };
}
