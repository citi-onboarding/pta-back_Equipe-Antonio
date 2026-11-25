import type { createErpClient } from "../../shared/erp/erp-client.js";
import type { SyncResource } from "../../shared/database/generated/enums.js";
import type {
  createErpSyncRepository,
  PageCheckpoint,
} from "./erp-sync.repository.js";

export interface ErpSyncServiceOptions {
  client: ReturnType<typeof createErpClient>;
  repository: ReturnType<typeof createErpSyncRepository>;
  now: () => number;
  maxDurationMs: number;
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

  return {
    async run(): Promise<{ status: "completed" | "interrupted" }> {
      const startedAt = now();
      const deadlineMs = startedAt + options.maxDurationMs;
      try {
        if (now() >= deadlineMs) return { status: "interrupted" };
        if (
          !(await copyResource(
            "customers",
            client.listCustomers,
            (items, checkpoint) => repository.saveCustomers(items, checkpoint),
            startedAt,
            deadlineMs,
          ))
        ) {
          return { status: "interrupted" };
        }
        if (
          !(await copyResource(
            "products",
            client.listProducts,
            (items, checkpoint) => repository.saveProducts(items, checkpoint),
            startedAt,
            deadlineMs,
          ))
        ) {
          return { status: "interrupted" };
        }
        if (
          !(await copyResource(
            "receivables",
            client.listReceivables,
            (items, checkpoint) =>
              repository.saveReceivables(items, checkpoint),
            startedAt,
            deadlineMs,
          ))
        ) {
          return { status: "interrupted" };
        }
        return { status: "completed" };
      } catch {
        return { status: "interrupted" };
      }
    },
  };
}
